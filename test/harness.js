'use strict';
// Starts a packaged (or development) app against the fixture server, with the helpers all suites need.
// The app itself has no test mode: Chromium's own switches point every host name at the local server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');
const { startServer, ACCOUNT } = require('./fixture-server');

const executable = process.argv[2];
const shots = process.env.E2E_SHOTS;

// An Intel build on an Apple processor runs about five times slower: E2E_SLOW=6 gives every step more time.
const SLOW = Number(process.env.E2E_SLOW) || 1;

const until = async (what, test, ms = 15000) => {
  for (const end = Date.now() + ms * SLOW; Date.now() < end;) {
    const value = await test();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out waiting for ' + what);
};

/** Runs one suite: body gets everything below. Ends the process with 1 if a check has failed. */
async function suite(name, body) {
  const failures = [];
  const started = Date.now();
  const say = (text) => console.log(`${name.padEnd(8)} ${text}`);
  const check = async (what, run) => {
    try { await run(); say('ok   ' + what); }
    catch (e) { failures.push(what); say('FAIL ' + what + '\n     ' + String(e.message).split('\n').filter((_, i, all) => i < 12 || i > all.length - 8).join('\n     ')); }
  };
  const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'acd-e2e-'));
  const downloads = path.join(tmp, 'downloads');
  const profile = path.join(tmp, 'profile');
  fs.mkdirSync(downloads);
  const server = await startServer(tmp);
  const running = { app: null, closed: true };

  // The two courses of the fixture that have sessions, and the files that were saved from them.
  const math = path.join(downloads, 'ریاضی عمومی 1');
  const physics = path.join(downloads, 'فیزیک 2_ موج_نور');
  const saved = (text, ending) => [math, physics].flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.includes(text) && f.endsWith(ending)).map((f) => path.join(dir, f)));
  const file = (text, ending = '.mp4') => saved(text, ending).sort().at(-1);
  const newest = (text) => saved(text, '.mp4').sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs).at(-1);

  const start = async (program = executable) => {
    const app = await _electron.launch({
      executablePath: program,
      args: [...(program ? [] : [path.join(__dirname, '..')]),
        `--user-data-dir=${profile}`,
        `--host-resolver-rules=MAP * 127.0.0.1:${server.port}`,
        '--no-proxy-server', // the machine may have a system proxy, which could not see the local server
        '--use-mock-keychain', // the test's password must not end up in the user's own keychain
        '--ignore-certificate-errors'],
      colorScheme: null, // otherwise the test tool forces the light theme
      timeout: 40000 * SLOW,
    });
    app.context().setDefaultTimeout(10000 * SLOW);
    Object.assign(running, { app, closed: false });
    app.on('close', () => { running.closed = true; });
    // Windows of a test never come in front: whoever works on this computer would suddenly type into them.
    await app.evaluate(({ app: a, BrowserWindow, webContents }) => {
      a.setActivationPolicy?.('accessory');
      BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive;
      BrowserWindow.prototype.focus = () => {};
      const quiet = (contents) => { contents.focus = () => {}; };
      webContents.getAllWebContents().forEach(quiet);
      a.on('web-contents-created', (_event, contents) => quiet(contents));
    });
    // Keep test files out of the real Downloads folder, and never open the user's browser or Finder.
    await app.evaluate(({ app: a, shell: s, dialog, Notification }, dir) => {
      a.setPath('downloads', dir);
      global.opened = [];
      global.trashed = [];
      global.asked = [];
      global.notified = [];
      global.answer = 0;
      s.openExternal = async (url) => { global.opened.push(url); };
      s.showItemInFolder = (file) => { global.opened.push(file); };
      s.openPath = async (file) => { global.opened.push('open ' + file); return ''; };
      s.trashItem = async (file) => { // not into the real trash
        if (file === global.locked) throw new Error('in use');
        global.trashed.push(file);
        process.getBuiltinModule('node:fs').rmSync(file);
      };
      Notification.prototype.show = function () { global.notified.push(this.title); global.notification = this; };
      dialog.showMessageBoxSync = (_win, options) => { global.asked.push(options.message); return global.answer; };
    }, downloads);

    const page = (what, test) => until(what, () => app.windows().find((p) => !p.isClosed() && test(p.url())));
    const site = await page('site page', (u) => /^https:/.test(u));
    const ui = await page('app page', (u) => u.startsWith('app://shell'));
    const view = () => ui.locator('body').getAttribute('data-view');
    /** Where the university page is drawn, and the empty box the app page keeps for it. */
    const placement = async () => ({
      site: await app.evaluate(({ BrowserWindow }) => {
        const v = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell')).contentView.children.at(-1);
        return v.getVisible() ? v.getBounds() : null;
      }),
      slot: await ui.evaluate(() => {
        const el = [...document.querySelectorAll('.slot')].find((s) => s.offsetParent);
        const b = el?.getBoundingClientRect();
        return b ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null;
      }),
    });
    const shot = async (label) => {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive: true });
      for (const theme of ['light', 'dark']) {
        await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t; }, theme);
        await new Promise((r) => setTimeout(r, 350));
        const parts = await app.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell'));
          const v = win.contentView.children.at(-1);
          return { ui: (await win.webContents.capturePage()).toPNG().toString('base64'), width: win.getContentBounds().width,
            site: v.getVisible() ? { png: (await v.webContents.capturePage()).toPNG().toString('base64'), ...v.getBounds() } : null };
        });
        const file = path.join(shots, `${label}-${theme}.png`);
        fs.writeFileSync(path.join(tmp, 'a.png'), Buffer.from(parts.ui, 'base64'));
        if (!parts.site) { fs.copyFileSync(path.join(tmp, 'a.png'), file); continue; }
        fs.writeFileSync(path.join(tmp, 'b.png'), Buffer.from(parts.site.png, 'base64'));
        const scale = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', path.join(tmp, 'a.png')])).streams[0].width / parts.width;
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(tmp, 'a.png'), '-i', path.join(tmp, 'b.png'), '-filter_complex',
          `[0][1]overlay=${Math.round(parts.site.x * scale)}:${Math.round(parts.site.y * scale)}`, file]);
      }
      await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });
    };
    const course = (text) => ui.locator('#classes .course', { hasText: text });
    const session = (text) => ui.locator('#classes .session', { hasText: text });
    /** Chooses something from the menu that a button opens. */
    const choose = async (owner, text) => {
      await owner.click();
      await ui.locator('.menu-item', { hasText: text }).click();
    };
    return {
      app, site, ui, view, page, placement, shot, course, session, choose,
      converters: () => app.windows().filter((p) => !p.isClosed() && p.url().startsWith('app://converter')),
      fontOf: (target, selector) => target.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily),
      resize: (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()
        .find((b) => b.webContents.getURL().startsWith('app://shell')).setContentSize(w, h), [width, height]),
      signIn: async (password, user = ACCOUNT.user) => {
        await site.locator('#UserID').fill(user);
        await site.locator('#password').fill(password);
        await site.locator('.btn-primary').click();
      },
      openPortal: () => choose(ui.locator('#account'), 'پرتال دانشگاه'),
      openClasses: () => ui.locator('#portal [data-tab="classes"]').click(),
      chips: (text) => session(text).locator('.chips bdi').allTextContents(),
      /** Signs in for the first time and waits for the list. */
      enter: async function () {
        await until('sign-in form', async () => await view() === 'login' && (await placement()).site);
        await this.signIn(ACCOUNT.password);
        await until('list', async () => await view() === 'main');
      },
      /** Opens a course in the list, if it is not open yet. */
      open: async (text) => {
        const toggle = course(text).locator('.toggle');
        await until('course ' + text, async () => await toggle.count() && !await toggle.isDisabled());
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      },
      /** Waits until the newest download with this name is in this state: queued, running, paused, done, failed, cancelled or sign-in. */
      state: (text, wanted, ms) => until(`${text}: ${wanted}`, async () => {
        const job = await ui.evaluate((t) => { const found = state.jobs.find((one) => one.title.includes(t)); return found && { state: found.state, signIn: found.signIn, message: found.message }; }, text);
        const now = job?.state === 'failed' && job.signIn ? 'sign-in' : job?.state;
        if (now === 'failed' && wanted !== 'failed') throw new Error(job.message);
        return now === wanted;
      }, ms),
    };
  };

  const noOthers = () => check('nothing was sent to an outside host, and GitHub is only asked for a new version', () => {
    const known = ['oauth.um.ac.ir', 'pooya.um.ac.ir', 'webinar1.um.ac.ir', 'github.com'];
    assert.deepEqual([...new Set(server.requests.map((r) => r.host))].filter((host) => !known.includes(host)), []);
    const github = server.requests.filter((r) => r.host === 'github.com');
    assert.ok(github.every((r) => r.pathname.startsWith('/AidinShekari/AdobeConnect-DL/releases/') && !r.cookie), 'without cookies');
  });

  try {
    await body({ start, check, noOthers, until, server, downloads, math, physics, file, newest, profile, tmp, shots, running });
  } catch (e) {
    failures.push('run');
    say('FAIL run stopped: ' + e.stack);
  } finally {
    if (!running.closed) await running.app.close().catch(() => {});
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  say(`${failures.length ? failures.length + ' failed' : 'all passed'} in ${Math.round((Date.now() - started) / 1000)}s`);
  process.exit(failures.length ? 1 : 0);
}

module.exports = { suite, until, executable, SLOW };
