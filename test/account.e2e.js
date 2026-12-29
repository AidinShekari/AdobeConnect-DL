'use strict';
// Signing in: the form in the app's own page, the saved password, and the recording server's own sign-in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');
const { ACCOUNT } = require('./fixture-server');

suite('account', async ({ start, check, server, profile, tmp, shots, running }) => {
  let { app, site, ui, view, page, placement, shot, resize, fontOf, signIn, session, choose, chips, open, state, openPortal, converters } = await start();
  const posts = (host) => server.requests.filter((r) => r.host === host && r.method === 'POST').length;
  const inPortal = () => until('portal', async () => await view() === 'main');
  const form = () => until('sign-in form', async () => await view() === 'login' && (await placement()).site);
  const account = path.join(profile, 'account');

  await form();
  await check('sign-in: the university form sits in the app\'s own page, nothing covers anything', async () => {
    await until('placement', async () => { const p = await placement(); return JSON.stringify(p.site) === JSON.stringify(p.slot); }, 5000);
    assert.equal(await site.locator('.left-side').isVisible(), false);
    for (const s of ['#UserID', '#password', '.btn-primary', '.btn-outline-primary', '.forget-pass a']) assert.ok(await site.locator(s).isVisible(), s);
    await until('the whole form to fit', async () => { // it grows a little when its font arrives
      const last = await site.locator('.btn-outline-primary').boundingBox();
      return last.y + last.height <= (await placement()).slot.height + 1;
    }, 5000);
    assert.match(await ui.locator('#login .note').textContent(), /oauth\.um\.ac\.ir می‌رود و رمزنگاری‌شده در همین دستگاه می‌ماند/);
  });
  await check('fields and buttons have one width, and no text touches a border', async () => {
    const boxes = await site.evaluate(() => ['.input-group:has(#UserID)', '.input-group:has(#password)', '.btn-primary', '.btn-outline-primary'].map((s) => {
      const el = document.querySelector(s);
      const range = document.createRange();
      range.selectNodeContents(el);
      const [box, words] = [el.getBoundingClientRect(), range.getBoundingClientRect()];
      return { left: Math.round(box.left), width: Math.round(box.width), page: innerWidth, room: Math.min(words.left - box.left, box.right - words.right) };
    }));
    assert.equal(new Set(boxes.map((b) => `${b.left} ${b.width}`)).size, 1, JSON.stringify(boxes));
    assert.equal(await site.evaluate(() => document.documentElement.clientWidth), boxes[0].page, 'no scroll bar beside the form');
    assert.ok(boxes[0].width >= boxes[0].page - 4 && boxes.every((b) => b.room >= 10), JSON.stringify(boxes));
  });
  await check('four lines with icons say what the app does, and below them who made it', async () => {
    assert.ok(await ui.locator('.intro .credit').isVisible());
    assert.equal(await ui.locator('.intro li').count(), 4);
    assert.equal(await ui.locator('.intro li .icon').count(), 4);
  });
  const colours = async () => [await ui.evaluate(() => document.documentElement.dataset.theme), await site.evaluate(() => getComputedStyle(document.body).backgroundColor)].join(' ');
  await check('light and dark can be chosen, for the app and the university form alike', async () => {
    for (const [name, wanted] of [['تیره', 'dark rgb(24, 24, 27)'], ['روشن', 'light rgb(255, 255, 255)']]) {
      await choose(ui.locator('#login .look'), name);
      await until(wanted, async () => await colours() === wanted, 5000);
      await ui.locator('#login .look').click();
      assert.equal(await ui.locator('.menu-item[aria-checked="true"]').innerText(), name);
      await ui.keyboard.press('Escape');
    }
  });
  const plainHeight = (await placement()).slot.height;
  await check('no browser parts are left', async () => {
    assert.equal(await ui.locator('input').count(), 0);
    assert.equal(await ui.getByText('برو', { exact: true }).count(), 0);
  });
  await check('Vazirmatn everywhere, and icon fonts keep their icons', async () => {
    assert.match(await fontOf(ui, 'body'), /Vazirmatn/);
    assert.match(await fontOf(site, '#UserID'), /Vazirmatn/);
    assert.match(await fontOf(site, '.fa'), /FontAwesome/);
    assert.ok(await ui.evaluate(() => document.fonts.ready.then(() => [...document.fonts].some((f) => /Vazirmatn/.test(f.family) && f.status === 'loaded'))), 'font file loaded');
    const width = (family) => site.evaluate((f) => { const c = document.createElement('canvas').getContext('2d'); c.font = `40px ${f}`; return c.measureText('کلاس‌های ضبط‌شده').width; }, family);
    assert.notEqual(await width('Vazirmatn, monospace'), await width('NoSuchFont, monospace'));
  });
  await shot('login');
  await resize(880, 600);
  await shot('login-small');
  await resize(1180, 780);
  await check('on-screen keyboard keeps its own small window', async () => {
    await site.locator('.fa-keyboard').first().click();
    const size = await until('keyboard', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /keyboard/.test(w.webContents.getURL()))?.getContentBounds()));
    assert.equal(size.width, 430);
    await (await page('keyboard page', (u) => u.includes('keyboard.php'))).close();
  });
  await check('full university page and back', async () => {
    await ui.locator('[data-run="plain-login"]').click();
    await site.locator('.left-side').waitFor({ state: 'visible' });
    assert.equal(await view(), 'step');
    await ui.locator('#step-back').click();
    await site.locator('.left-side').waitFor({ state: 'hidden' });
    assert.equal(await view(), 'login');
  });
  await check('wrong password: the message and captcha fit, and nothing is kept', async () => {
    await signIn('wrong');
    await site.locator('#captcha').waitFor();
    await until('taller form', async () => (await placement()).slot?.height > plainHeight + 60, 5000);
    await until('the whole form to fit', async () => { // it grows a little when its font arrives
      const last = await site.locator('.btn-outline-primary').boundingBox();
      return last.y + last.height <= (await placement()).slot.height + 1;
    }, 5000);
    assert.ok(!fs.existsSync(account));
  });
  await shot('login-wrong');
  await check('forgotten password opens in the app, with a way back', async () => {
    await site.locator('.forget-pass a').click();
    await until('recovery', async () => await view() === 'step' && site.url().includes('UserRecoveryPassForm'));
    await ui.locator('#step-back').click();
    await until('sign-in view', async () => await view() === 'login');
  });
  await check('national sign-in stays in the app, names the site, and returns; there is no password to keep', async () => {
    await until('form', async () => (await placement()).site);
    await site.locator('.btn-outline-primary').click();
    await site.locator('#next').waitFor();
    await until('host name', async () => await view() === 'step' && (await ui.locator('#step .host').textContent()) === 'sso.gov.example');
    await site.locator('#next').click();
    await inPortal();
    assert.deepEqual(await app.evaluate(() => global.opened), []);
    assert.ok(!fs.existsSync(account));
    await ui.locator('#account').click();
    assert.equal(await ui.locator('.menu-item--danger').innerText(), 'خروج از حساب');
    await ui.keyboard.press('Escape');
  });

  // ---- without a saved password: the recording server's form, as before ----
  await check('recording server asks for its own sign-in: said at once, no window comes up by itself', async () => {
    await open('ریاضی');
    await session('جلسه ۲').locator('.get').click();
    await state('جلسه ۲', 'sign-in');
    assert.match((await chips('جلسه ۲'))[0], /ورود به webinar1\.um\.ac\.ir/);
    assert.equal(await ui.locator('.filter[data-filter="failed"] .count').textContent(), '۱');
    assert.equal(converters().length, 0, 'the hidden windows are closed');
    assert.equal(posts('webinar1.um.ac.ir'), 0);
  });
  await shot('needs-sign-in');
  await check('after that sign-in its window closes and the waiting download goes on by itself', async () => {
    await session('جلسه ۲').locator('.server').click();
    const server1 = await page('sign-in window', (u) => u.startsWith('https://webinar1.um.ac.ir/ppdf/'));
    const signInThere = async (password) => {
      await server1.locator('#pwd').fill(password);
      await server1.locator('#login-button').click();
    };
    await server1.locator('#pwd').waitFor({ state: 'visible' });
    assert.equal(await server1.locator('[data-rate]').count(), 0, 'no download box on a sign-in page');
    assert.match((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).join(), /ورود به سرور ضبط - webinar1\.um\.ac\.ir/);
    assert.match(await fontOf(server1, '#name'), /Vazirmatn/);
    assert.equal(await server1.locator('.side-logo').isVisible(), false);
    const fits = await server1.locator('#login-button').evaluate((el) => { const b = el.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; });
    assert.ok(fits, 'the whole form is in the window');
    await signInThere('wrong');
    await server1.waitForURL(/system\/login/);
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(!server1.isClosed() && converters().length === 0, 'a wrong password changes nothing');
    await signInThere(ACCOUNT.password);
    await until('closed window', () => server1.isClosed());
    await state('جلسه ۲', 'done', 60000);
  });

  // ---- with a password ----
  await check('signing out clears the cookies and shows the form again', async () => {
    await choose(ui.locator('#account'), 'خروج');
    await form();
    assert.deepEqual(await app.evaluate(({ session: s }) => s.fromPartition('persist:portal').cookies.get({}).then((all) => all.map((c) => c.name))), []);
  });
  await check('password sign-in reaches the portal, and only then the password is kept, encrypted', async () => {
    await signIn(ACCOUNT.password);
    await inPortal();
    const saved = await until('saved sign-in', () => fs.existsSync(account) && fs.readFileSync(account));
    assert.ok(!saved.includes(ACCOUNT.password) && !saved.includes(ACCOUNT.user));
    if (process.platform !== 'win32') assert.equal(fs.statSync(account).mode & 0o077, 0, 'no other user of the computer can read the file'); // Windows has no such modes
    assert.ok(!(await ui.content()).includes(ACCOUNT.password));
    await ui.locator('#account').click();
    assert.equal(await ui.locator('.menu-item--danger').innerText(), 'خروج و پاک‌کردن رمز');
    await ui.keyboard.press('Escape');
  });
  await check('recording server: signed in by itself, once, without any window', async () => {
    const before = posts('webinar1.um.ac.ir');
    await open('ریاضی');
    await session('جلسه ۳').locator('.get').click();
    const visible = [];
    await until('saved', async () => {
      visible.push(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length));
      return await session('جلسه ۳').getAttribute('data-status') === 'saved';
    }, 60000);
    assert.ok(visible.every((n) => n === 1), 'only the app itself is on the screen');
    assert.equal(posts('webinar1.um.ac.ir') - before, 1);
    await until('no window left', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 1));
  });
  const clearCookies = (host) => app.evaluate(async ({ session: s }, h) => {
    const { cookies } = s.fromPartition('persist:portal');
    for (const c of await cookies.get({})) if (c.domain.includes(h)) await cookies.remove(`https://${c.domain.replace(/^\./, '')}${c.path}`, c.name);
  }, host);
  await check('playing a class signs in by itself too', async () => {
    await clearCookies('webinar1');
    const before = posts('webinar1.um.ac.ir');
    await session('جلسه ۱').locator('.play').click();
    const recording = await page('recording window', (u) => u.startsWith('https://webinar1.um.ac.ir/pswf/'));
    await recording.locator('[data-rate="1.5"]').click();
    assert.equal(await recording.evaluate(() => document.getElementById('v').playbackRate), 1.5);
    assert.equal(await recording.locator('[data-rate="1.25"]').textContent(), '۱٫۲۵');
    assert.match(await fontOf(recording, '#ac-dl'), /Vazirmatn/);
    if (shots) await recording.screenshot({ path: path.join(shots, 'recording.png') });
    await recording.close();
    assert.equal(posts('webinar1.um.ac.ir') - before, 1);
  });
  await check('after a restart the app signs in by itself, without showing the form', async () => {
    await app.close();
    await until('closed', () => running.closed);
    const before = posts('oauth.um.ac.ir');
    ({ app, site, ui, view, page, placement, shot, resize, fontOf, signIn, session, choose, chips, open, state, openPortal, converters } = await start());
    const seen = new Set();
    await until('portal', async () => { seen.add(await view()); return seen.has('main'); });
    assert.ok(!seen.has('login') && !seen.has('step'), [...seen].join());
    assert.equal(posts('oauth.um.ac.ir') - before, 1);
    assert.deepEqual(await ui.evaluate(() => [state.look, document.documentElement.dataset.theme]), ['light', 'light'], 'the chosen look is kept');
    await open('ریاضی');
  });
  await check('a recording server that refuses the password gets it once; then its form comes up', async () => {
    server.control.serverPassword = 'another';
    const before = posts('webinar1.um.ac.ir');
    await session('جلسه ۱').locator('.get').click();
    const server1 = await page('sign-in window', (u) => u.startsWith('https://webinar1.um.ac.ir/'));
    await until('visible form', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => /webinar1/.test(w.getTitle()) && w.isVisible())));
    await server1.locator('#pwd').waitFor({ state: 'visible' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(posts('webinar1.um.ac.ir') - before, 1);
    assert.equal(await server1.locator('#pwd').inputValue(), '');
    await server1.close();
    await state('جلسه ۱', 'sign-in');
    await session('جلسه ۱').locator('.server').click();
    const again = await page('sign-in window', (u) => u.startsWith('https://webinar1.um.ac.ir/'));
    await again.locator('#pwd').waitFor({ state: 'visible' });
    assert.equal(posts('webinar1.um.ac.ir') - before, 1, 'no second try');
    await again.close();
    server.control.serverPassword = ACCOUNT.password;
  });
  await check('a captcha in the portal\'s form: filled in, but the user sends it', async () => {
    server.control.captcha = true;
    const before = posts('oauth.um.ac.ir');
    await clearCookies('pooya');
    await ui.evaluate(() => window.shellApp.run('sign-in'));
    await form();
    assert.equal(await site.locator('#UserID').inputValue(), ACCOUNT.user);
    assert.equal(await site.locator('#password').inputValue(), ACCOUNT.password);
    assert.equal(posts('oauth.um.ac.ir'), before);
    await site.locator('#code').fill('1234');
    await site.locator('.btn-primary').click();
    await inPortal();
    server.control.captcha = false;
  });
  await check('a password that the portal refuses is tried once and then forgotten', async () => {
    await app.close();
    await until('closed', () => running.closed);
    server.control.password = 'changed';
    const before = posts('oauth.um.ac.ir');
    const cookies = path.join(profile, 'Partitions', 'portal'); // the old sign-in is over
    fs.rmSync(cookies, { recursive: true, force: true });
    ({ app, site, ui, view, page, placement, shot, resize, fontOf, signIn, session, choose, chips, open, state, openPortal, converters } = await start());
    await form();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(posts('oauth.um.ac.ir') - before, 1);
    assert.ok(!fs.existsSync(account));
    assert.equal(await site.locator('#password').inputValue(), '');
  });
  await check('the password is in no file and in no address', async () => {
    await signIn('changed');
    await inPortal();
    await app.close();
    await until('closed', () => running.closed);
    const files = fs.readdirSync(tmp, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
    assert.ok(files.some((f) => f.endsWith('account')));
    for (const word of [ACCOUNT.password, 'changed']) {
      for (const encoding of ['utf8', 'utf16le']) assert.deepEqual(files.filter((f) => fs.readFileSync(f).includes(Buffer.from(word, encoding))).map((f) => path.relative(tmp, f)).filter((f) => !/downloads/.test(f)), []);
      assert.ok(server.requests.every((r) => !r.url.includes(word)));
    }
  });
});
