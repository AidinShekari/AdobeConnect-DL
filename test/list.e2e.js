'use strict';
// The list of classes, the portal behind it, and a session whose server never answers.
const assert = require('node:assert/strict');
const { suite, until } = require('./harness');

suite('list', async ({ start, check, server, running }) => {
  const started = await start();
  const { app, site, ui, page, placement, shot, resize, fontOf, course, session, choose, chips, open, state, openPortal, openClasses, converters } = started;
  await started.enter();

  await check('courses and sessions are there by themselves after signing in, the portal stays hidden', async () => {
    await until('sessions', async () => (await ui.locator('.filter[data-filter="all"]').innerText()).replace(/\s+/g, ' ') === 'همه ۱۲');
    assert.deepEqual(await ui.locator('.toggle .title').allTextContents(), ['ریاضی عمومی ۱', 'فیزیک ۲: موج/نور', 'کارگاه عمومی']);
    assert.deepEqual(await ui.locator('.toggle .chips').allInnerTexts(), ['۳ جلسه', '۹ جلسه', 'جلسهٔ ضبط‌شده ندارد']);
    assert.equal(await session('جلسه ۱').locator('.title').textContent(), 'جلسه ۱ - اسلاید و تخته: مقدمه/معرفی');
    assert.deepEqual(await chips('جلسه ۱'), ['۱۴۰۵/۰۷/۰۱', '۹۰ دقیقه']);
    assert.equal((await placement()).site, null);
    assert.equal(app.windows().filter((p) => !p.isClosed()).length, 2, 'no extra window');
  });
  await check('text from the portal is shown as text', async () => {
    await open('فیزیک');
    assert.equal(await session('جلسه ۴').locator('.title').textContent(), 'جلسه ۴ - تمرین <img src=x>');
    assert.equal(await ui.locator('#classes img').count(), 0);
  });
  await shot('classes');
  await resize(880, 600);
  await shot('classes-small');
  await check('smallest window: nothing is cut off or overlaps in a session', async () => {
    const [[left, right], about, actions] = await session('جلسه ۱').locator('.session__line').evaluate((row) => [row, ...row.children].map((el) => { const b = el.getBoundingClientRect(); return [b.left, b.right]; }));
    assert.ok(actions[0] >= left - 0.5 && about[1] <= right + 0.5 && actions[1] <= about[0], 'from right to left: title, buttons');
    assert.ok(about[1] - about[0] > 400, 'the title keeps some room');
  });
  await check('every icon names itself: on hover, by keyboard and for a screen reader', async () => {
    const unnamed = await ui.evaluate(() => [...document.querySelectorAll('button')].filter((el) => el.offsetParent && !el.innerText.trim() && !(el.dataset.tip && el.getAttribute('aria-label') === el.dataset.tip)).map((el) => el.outerHTML.slice(0, 80)));
    assert.deepEqual(unnamed, []);
    const tip = ui.locator('.tooltip');
    await session('جلسه ۱').locator('.sound').hover();
    await until('tooltip', () => tip.isVisible());
    assert.equal(await tip.textContent(), 'دانلود فقط صدا');
    const box = await tip.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 880);
    await ui.mouse.move(400, 5);
    await until('no tooltip', async () => !await tip.isVisible());
    await ui.locator('.filter[data-filter="all"]').focus();
    const tips = [];
    for (let i = 0; i < 10; i++) {
      await ui.keyboard.press('Tab');
      if (await tip.isVisible()) tips.push(await tip.textContent());
    }
    assert.deepEqual(tips.slice(0, 8), ['به‌روزرسانی فهرست', 'پوشهٔ دانلودها', 'ظاهر', 'حساب', 'دانلود همهٔ جلسه‌های این درس', 'پخش آنلاین', 'دانلود فقط صدا', 'دانلود']);
  });
  await check('the menu works with the keyboard and gives the focus back', async () => {
    await ui.locator('#account').focus();
    await ui.keyboard.press('Enter');
    const focused = () => ui.evaluate(() => document.activeElement.innerText);
    assert.equal(await focused(), 'پرتال دانشگاه');
    await ui.keyboard.press('ArrowUp');
    assert.match(await focused(), /خروج/);
    await ui.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'پرتال دانشگاه');
    await ui.keyboard.press('Escape');
    assert.equal(await ui.evaluate(() => document.activeElement.id), 'account');
    assert.equal(await ui.locator('.popover').isVisible(), false);
  });
  await resize(1180, 780);
  await check('the live class buttons of the portal were never touched', () => {
    assert.ok(server.requests.every((r) => !/VClassJoin|\/live/.test(r.pathname)));
  });
  await check('the portal is still there, with its own download buttons; a course opened in it joins the list', async () => {
    await openPortal();
    await until('placement', async () => { const p = await placement(); return p.site && JSON.stringify(p.site) === JSON.stringify(p.slot); }, 5000);
    const head = await ui.locator('#portal header').boundingBox();
    assert.ok((await placement()).site.y >= head.y + head.height - 1, 'the way back stays free');
    assert.match(await fontOf(site, 'h1'), /Vazirmatn/);
    await shot('portal');
    await site.locator('#course').click();
    await until('late row', async () => await session('دیرآمده').count() === 1);
    assert.ok(await ui.locator('#classes').isVisible());
    assert.equal(await course('ریاضی').locator('.toggle .chips').innerText(), '۴ جلسه');
    await openPortal();
    await until('buttons', async () => await site.locator('.ac-dl').count() === 4);
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(await ui.locator('#portal').isVisible(), 'does not jump back');
    await ui.locator('#site-back').click();
    await site.locator('#framed').click(); // a course page inside a frame
    await until('list', async () => await ui.locator('#classes').isVisible());
  });
  await check('refresh reads the list again', async () => {
    const count = () => server.requests.filter((r) => r.pathname.endsWith('IssueAck.php')).length;
    const before = count();
    await ui.locator('#refresh').click();
    await until('new list', async () => count() === before + 1 && !await ui.locator('#refresh').isDisabled());
    assert.equal(await course('ریاضی').locator('.toggle .chips').innerText(), '۳ جلسه');
  });
  await check('a list that cannot be read says so, tries a new sign-in once, and offers the portal', async () => {
    server.control.noCourses = true;
    const count = () => server.requests.filter((r) => r.pathname.endsWith('IssueAck.php')).length;
    const before = count();
    await ui.locator('#refresh').click();
    await until('second try', async () => count() === before + 2 && !await ui.locator('#refresh').isDisabled());
    assert.equal(await course('ریاضی').count(), 1, 'the known courses stay');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(count(), before + 2);
    server.control.noCourses = false;
    await ui.locator('#refresh').click();
    await until('list', async () => count() === before + 3 && !await ui.locator('#refresh').isDisabled());
  });
  await check('user agent does not look like Adobe Connect\'s own app', () => {
    const { agent } = server.requests.find((r) => r.host === 'pooya.um.ac.ir');
    assert.match(agent, /Chrome\/\d+/);
    assert.doesNotMatch(agent, /connect/i);
  });
  await check('page scripts get no Node or Electron access', async () => {
    for (const p of [site, ui]) assert.deepEqual(await p.evaluate(() => [typeof require, typeof process]), ['undefined', 'undefined']);
  });

  // ---- a session whose server never answers ----
  const startSlow = async () => {
    await open('فیزیک');
    await session('جلسه ۴').locator('.get').click();
    await until('running', async () => converters().length === 1);
    return converters()[0];
  };
  await session('جلسه ۳').locator('.sound').click(); // signs in to the recording server
  await check('sound only of a class without a video: it is saved, and the video can still be downloaded', async () => {
    await state('جلسه ۳', 'done', 60000);
    await until('closed', () => converters().length === 0);
    assert.match((await chips('جلسه ۳'))[0], /^صدا، /);
    assert.ok(await session('جلسه ۳').locator('.get').isVisible());
  });
  const worker = await startSlow();
  await check('until the sizes are known the bar runs without a number', async () => {
    const bar = session('جلسه ۴').locator('.progress-bar');
    await until('bar', () => bar.isVisible());
    assert.equal(await bar.getAttribute('aria-valuenow'), null);
    assert.equal((await chips('جلسه ۴'))[0], 'در حال شروع');
    assert.notEqual(await bar.locator('.progress-bar__fill').evaluate((el) => getComputedStyle(el).animationName), 'none');
  });
  await check('a session that leaves the list stays visible while it is being downloaded', async () => {
    server.control.hidden = 'pslow';
    await ui.locator('#refresh').click();
    await until('new list', async () => await ui.evaluate(() => !state.courses.loading && state.courses.items.find((c) => c.id === '102').sessions.length === 8));
    assert.equal(await session('جلسه ۴').getAttribute('data-status'), 'running');
    assert.equal(await course('فیزیک').locator('.session').count(), 9);
    server.control.hidden = '';
    await ui.locator('#refresh').click();
    await until('old list', async () => await ui.evaluate(() => !state.courses.loading && state.courses.items.find((c) => c.id === '102').sessions.length === 9));
    assert.equal(await course('فیزیک').locator('.session').count(), 9);
  });
  await check('a closed course says how many of its sessions are being downloaded', async () => {
    await course('فیزیک').locator('.toggle').click();
    assert.match(await course('فیزیک').locator('.toggle .chips').innerText(), /۱ در حال دانلود/);
    await course('فیزیک').locator('.toggle').click();
  });
  await check('bridge: allows only https um.ac.ir, also after redirects', async () => {
    const ask = (url) => worker.evaluate((u) => fetch('/remote?url=' + encodeURIComponent(u)).then((r) => r.status, () => 'rejected'), url);
    assert.equal(await ask('https://evil.example.com/steal'), 403);
    assert.equal(await ask('https://um.ac.ir.evil.example.com/'), 403);
    assert.equal(await ask('http://webinar1.um.ac.ir/pswf/output/indexstream.xml'), 403);
    assert.equal(await ask('file:///etc/hosts'), 403);
    assert.equal(await ask('https://webinar1.um.ac.ir/redirect-out'), 403);
    assert.equal(await ask('https://webinar1.um.ac.ir/redirect-in'), 200);
  });
  await check('app files outside the converter folder are not served', async () => {
    const ask = (p) => worker.evaluate((u) => fetch(u).then((r) => r.status, () => 'rejected'), p);
    assert.equal(await ask('/..%2fmain.js'), 404);
    assert.equal(await ask('/fonts/..%2fmain.js'), 404);
    assert.equal(await ask('/lib/ffmpeg.js'), 200);
  });
  await check('converter page cannot contact other sites directly', async () => {
    assert.equal(await worker.evaluate(() => fetch('https://evil.example.com/direct').then(() => 'sent', () => 'blocked')), 'blocked');
  });
  await check('cancel stops the hidden window', async () => {
    await session('جلسه ۴').locator('.cancel').click();
    await state('جلسه ۴', 'cancelled');
    await until('closed', () => converters().length === 0);
    assert.equal(await session('جلسه ۴').getAttribute('data-status'), 'none');
  });
  await check('a crashed conversion is reported, frees its place, and can be taken off the list', async () => {
    await session('جلسه ۴').locator('.get').click();
    await until('running', () => converters().length === 1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://converter')).webContents.forcefullyCrashRenderer());
    await state('جلسه ۴', 'failed');
    assert.equal((await chips('جلسه ۴'))[0], 'ناموفق');
    await shot('failed');
    await session('جلسه ۴').locator('.cancel').click();
    await until('gone', async () => await session('جلسه ۴').getAttribute('data-status') === 'none');
  });
  await check('lost connection: message in the portal part only, the classes stay in reach', async () => {
    await openPortal();
    await ui.evaluate(() => window.shellApp.run('sign-in')); // already signed in: the portal's first page
    await until('first page', () => site.locator('#course').isVisible());
    server.control.down = true;
    await until('reload to fail', async () => { await ui.evaluate(() => window.shellApp.run('reload')); return ui.locator('#problem').isVisible(); });
    assert.equal((await placement()).site, null);
    await shot('problem');
    await openClasses();
    assert.ok(await session('جلسه ۱').isVisible());
    await openPortal();
    server.control.down = false;
    await ui.locator('#problem .button').click();
    await until('portal is back', async () => (await placement()).site && !await ui.locator('#problem').isVisible());
    await openClasses();
  });

  await check('closing while a download runs asks first', async () => {
    await startSlow();
    const close = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell')).close(); });
    await close();
    assert.deepEqual(await app.evaluate(() => global.asked), ['۱ دانلود هنوز تمام نشده است']);
    assert.equal(converters().length, 1);
  });
  // Last, because Playwright keeps waiting for the navigation that the app cancels here.
  await check('outside links open in the normal browser, and the portal stays usable', async () => {
    const inPortal = (code) => app.evaluate(({ webContents }, js) => webContents.getAllWebContents()
      .find((w) => w.getURL().startsWith('https://pooya.um.ac.ir/')).executeJavaScript(js, true), code);
    await inPortal("location.href = 'https://evil.example.com/page'; 0");
    await until('external link', () => app.evaluate(() => global.opened.includes('https://evil.example.com/page')));
    assert.match(await inPortal('location.host'), /^pooya/);
  });
  await check('the maker is named at the end of the page, and the name opens their site', async () => {
    assert.equal(await ui.locator('footer .credit').innerText(), 'Powered by Shekari.me © 2026');
    await ui.locator('footer .credit').click();
    await until('site', () => app.evaluate(() => global.opened.includes('https://shekari.me')));
  });
  await check('the contact link opens the maker\'s Telegram', async () => {
    await choose(ui.locator('#account'), 'ارتباط با سازنده');
    await until('contact', () => app.evaluate(() => global.opened.includes('https://t.me/shekariaidin')));
  });
  await check('nothing was sent to an outside host', () => {
    assert.deepEqual([...new Set(server.requests.map((r) => r.host))].sort(), ['oauth.um.ac.ir', 'pooya.um.ac.ir', 'webinar1.um.ac.ir']);
  });
  await check('confirming the question cancels the download and ends the app', async () => {
    await app.evaluate(({ BrowserWindow }) => {
      global.answer = 1;
      setTimeout(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell')).close(), 50);
    });
    await until('exit', () => running.closed, 8000);
  });
});
