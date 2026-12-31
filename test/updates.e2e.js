'use strict';
// A new version of the app: the notice, the notification, and with E2E_NEXT also the update itself.
//   node test/updates.e2e.js [path to the executable]
//   E2E_NEXT=<installer of a higher version>       replaces the app by it, twice. On macOS that is a copy of the app.
//   E2E_OLD=<installer of the version under test>  Windows only, needed with E2E_NEXT: installs it again in between
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { suite, until, executable, SLOW } = require('./harness');

const { E2E_NEXT: next, E2E_OLD: old } = process.env;
const windows = process.platform === 'win32';
const system = `${process.platform}-${process.arch}`;
const NOTES = ['نخستین خبر، با 2 عدد', 'خبر دوم'];
const describe = (name, data) => ({ name, size: data.length, sha512: crypto.createHash('sha512').update(data).digest('hex') });

suite('updates', async ({ start, check, noOthers, server, profile, tmp, running }) => {
  let one = null;
  const card = () => one.ui.locator('#update');
  const title = (text) => until('card: ' + text, async () => await card().isVisible() && (await card().locator('h2').textContent()).includes(text));
  const dialog = () => one.ui.locator('#new-version');
  const go = () => dialog().locator('#new-version-go');
  const shown = (text = 'منتشر شد', ms) => until('dialog: ' + text, async () => await dialog().isVisible() && (await dialog().textContent()).includes(text), ms);
  const later = () => dialog().locator('#new-version-later').click();
  const phase = () => one.ui.evaluate(() => state.update.phase);
  const lookAgain = () => one.choose(one.ui.locator('#account'), 'بررسی نسخهٔ تازه');
  const asks = () => server.requests.filter((r) => r.host === 'github.com' && r.url.endsWith('/latest.json')).length;
  const close = async () => {
    await one.app.evaluate(({ BrowserWindow }) => setTimeout(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell')).close(), 50));
    await until('exit', () => running.closed, 20000);
  };
  /** The window is behind others, or in front. */
  const setFocused = (focused) => one.app.evaluate(({ BrowserWindow }, value) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell'));
    Object.assign(win, { isFocused: () => value, show: () => {}, focus: () => {} }); // never in front of what somebody is typing
  }, focused);

  one = await start();
  await setFocused(false);
  await one.enter();
  await check('no release list, or no connection: nobody is bothered', async () => {
    await until('first look', async () => await phase() === 'unchecked');
    assert.equal(await card().isVisible(), false);
    assert.deepEqual(await one.app.evaluate(() => global.notified), []);
  });
  await check('who asks is told so, and can try again', async () => {
    await lookAgain();
    await title('بررسی نشد');
    await one.shot('update-failed');
    server.control.release = { latest: { version: '0.9.0', notes: NOTES, files: {} } };
    await card().locator('#update-go').click();
    await title('آخرین نسخه را دارید');
    await card().locator('#update-close').click();
    assert.equal(await card().isVisible(), false);
  });
  await check('a new version is told in a dialog, with its news, and one notification of the system', async () => {
    server.control.release.latest.version = '99.0.0';
    await lookAgain();
    await shown('نسخهٔ ۹۹.۰.۰ منتشر شد');
    assert.deepEqual(await dialog().locator('li').allTextContents(), ['نخستین خبر، با ۲ عدد', 'خبر دوم']);
    assert.equal(await one.ui.evaluate(() => document.activeElement.id), 'new-version-go');
    await one.shot('update-page');
    await go().click();
    await until('release page', () => one.app.evaluate(() => global.opened.includes('https://github.com/AidinShekari/AdobeConnect-DL/releases/latest')));
    assert.equal(await dialog().isVisible(), false);
    const seen = asks();
    await lookAgain();
    await until('another look', () => asks() > seen);
    await shown();
    await one.ui.keyboard.press('Escape');
    await until('closed', async () => !await dialog().isVisible());
    assert.equal((await one.app.evaluate(() => global.notified)).length, 1, 'only once for each version');
    await one.app.evaluate(() => { global.notification.emit('click'); });
    await shown();
    await later();
  });
  await check('it comes again at every start, also without a connection, and does not cover the portal', async () => {
    const { release } = server.control;
    for (const connected of [true, false]) {
      await close();
      server.control.release = connected ? release : null;
      const seen = asks();
      one = await start();
      await shown();
      assert.equal((await one.placement()).site, null, 'the university page does not lie over it');
      await until('look', () => asks() > seen);
      await later();
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(await dialog().isVisible(), false, 'once at each start');
    }
    server.control.release = release;
    await until('list', async () => await one.view() === 'main');
  });
  await check('it waits while the portal is open or sessions are chosen', async () => {
    await one.openPortal();
    await until('portal', async () => (await one.placement()).site);
    await one.ui.evaluate(() => window.shellApp.run('update-check'));
    await until('found', async () => await phase() === 'available' && await one.ui.evaluate(() => state.update.news > postponed));
    assert.equal(await dialog().isVisible(), false);
    await one.openClasses();
    await shown();
    await later();
  });
  await check('the user signs in below it', async () => {
    await one.choose(one.ui.locator('#account'), 'خروج');
    await until('sign-in form', async () => await one.view() === 'login' && (await one.placement()).site);
    await one.ui.evaluate(() => window.shellApp.run('update-check'));
    await shown();
    assert.equal((await one.placement()).site, null);
    await one.shot('update-login');
    await later();
    await until('form again', async () => (await one.placement()).site);
    await one.enter();
  });
  await check('the list decides nothing but the version: a strange one is no news', async () => {
    for (const version of ['99.0', '99.0.0-beta', '../99.0.0', 99, null]) {
      server.control.release.latest.version = version;
      await lookAgain();
      await title('بررسی نشد');
      assert.equal(await dialog().isVisible(), false);
      await card().locator('#update-close').click();
    }
    server.control.release.latest.version = '1.0.0';
    await lookAgain();
    await title('آخرین نسخه را دارید');
  });
  await check('automatic updates can be switched off, and that is remembered', async () => {
    const auto = () => one.ui.evaluate(() => state.update.auto);
    assert.equal(await auto(), true);
    await one.ui.locator('#account').click();
    await one.shot('update-menu');
    await one.ui.keyboard.press('Escape');
    await one.choose(one.ui.locator('#account'), 'به‌روزرسانی خودکار');
    await until('off', async () => !await auto());
    await close();
    one = await start();
    assert.equal(await auto(), false);
    await one.choose(one.ui.locator('#account'), 'به‌روزرسانی خودکار');
    await until('on', auto);
  });
  await noOthers();
  if (!next) return;

  // ---- the update itself, with a real installer ----
  const data = fs.readFileSync(next);
  const name = path.basename(next);
  const version = /-(\d+\.\d+\.\d+)[-.]/.exec(name)[1];
  const latest = { version, notes: NOTES, files: { [system]: describe(name, data) } };
  const folder = path.join(profile, 'updates');
  const inFolder = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
  const program = windows ? executable : path.join(tmp, 'app', path.basename(path.resolve(executable, '../../..')), path.relative(path.resolve(executable, '../../..'), executable));
  const installed = () => {
    try {
      return windows
        ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${program}').VersionInfo.ProductVersion`]).toString().trim().split('.').slice(0, 3).join('.')
        : execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.resolve(program, '../../Info.plist')], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch { return ''; } // just being replaced
  };
  /** The main process of the app that this test has installed. */
  const runs = () => (windows
    ? execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${program}' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object ProcessId`]).toString()
    : execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((line) => line.includes(program) && !line.includes('--type=')).map((line) => line.trim().split(' ')[0]).join('\n')
  ).split(/\s+/).filter(Boolean).map(Number);
  /** Windows: is the installer still at work? */
  const installing = () => windows && execFileSync('powershell', ['-NoProfile', '-Command', "@(Get-Process | Where-Object Path -like '*\\updates\\*').Count"]).toString().trim() !== '0';
  const bringOld = () => {
    if (windows) execFileSync(old, ['/S', '/currentuser', `/D=${path.dirname(program)}`]);
    else {
      fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true });
      execFileSync('ditto', [path.resolve(executable, '../../..'), path.resolve(program, '../../..')]);
    }
  };
  await close();
  if (!windows) bringOld();
  const before = installed();
  assert.notEqual(before, version);
  const open = async () => { one = await start(program); await setFocused(false); };

  const spoiled = Buffer.from(data);
  spoiled[spoiled.length >> 1] ^= 1;
  server.control.release = { latest, files: { [name]: spoiled } };
  await open();
  await check('a file that is not the one of the release is thrown away, silently', async () => {
    await until('download', () => server.requests.some((r) => r.url.endsWith(name + '?file')), 20000);
    await until('refused', async () => await phase() === 'available', 60000);
    await shown(); // it is told, but not that something went wrong
    assert.doesNotMatch(await dialog().textContent(), /دریافت نشد/);
    assert.ok(!inFolder().some((file) => file.startsWith(name)), inFolder().join());
  });
  await check('a broken download goes on where it stopped', async () => {
    server.control.release.files[name] = data;
    server.control.cut = 5e6;
    await one.shot('update-offered');
    await go().click();
    await shown('دریافت نشد', 60000);
    await one.shot('update-broken');
    const at = server.requests.length;
    await go().click();
    await shown('در حال دریافت');
    await later(); // the rest comes without the user, and nothing closes under their hands
    await until('ready', async () => await phase() === 'ready', 120000);
    assert.equal(running.closed, false);
    assert.match(server.requests.slice(at).find((r) => r.url.endsWith(name + '?file')).range, /^bytes=[1-9]\d+-$/);
    assert.deepEqual(await one.app.evaluate(() => global.notified), [], 'this version was announced in an earlier run');
  });
  await check('closing the app puts the new version in its place, without opening it', async () => {
    await close();
    await until('new version', () => installed() === version && !installing(), 120000);
    await new Promise((r) => setTimeout(r, 3000 * SLOW));
    assert.deepEqual(runs(), []);
  });
  await open();
  await check('the new version says what is new, still knows the user, and cleans up', async () => {
    assert.equal(await one.app.evaluate(({ app }) => app.getVersion()), version);
    await until('list', async () => await one.view() === 'main', 40000);
    await title('به‌روز شد');
    assert.deepEqual(await card().locator('li').allTextContents(), ['نخستین خبر، با ۲ عدد', 'خبر دوم']);
    await one.shot('updated');
    await until('clean', () => !inFolder().length);
  });
  await close();
  bringOld();
  assert.equal(installed(), before);
  await open();
  await check('one click updates and opens the new version, but asks about unfinished downloads first', async () => {
    await shown();
    await later();
    await until('ready', async () => await phase() === 'ready', 120000);
    server.control.step = 400 * SLOW;
    await one.open('ریاضی');
    await one.session('جلسه ۱').locator('.get').click();
    await one.state('جلسه ۱', 'running');
    await lookAgain();
    await shown();
    await one.shot('update-ready');
    await go().click();
    await until('question', () => one.app.evaluate(() => global.asked.length));
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(running.closed, false);
    await one.app.evaluate(() => { global.answer = 1; });
    await go().click();
    await until('exit', () => running.closed, 20000);
    const [pid] = await until('the new version to open', () => installed() === version && !installing() && runs().length && runs(), 120000);
    process.kill(pid);
    await until('its end', () => !runs().length);
  });
});
