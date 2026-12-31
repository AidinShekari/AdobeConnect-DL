'use strict';
// The semesters: chips above the list, the latest one first, and earlier ones whose recordings the portal may not link any more.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');

const [NOW, SUMMER, SECOND, FIRST] = ['نیمسال اول ۱۴۰۵', 'تابستان ۱۴۰۵', 'نیمسال دوم ۱۴۰۴', 'نیمسال اول ۱۴۰۳'];

suite('terms', async ({ start, check, noOthers, server, downloads, running }) => {
  // Downloaded while that term was still running: named after the session, in the folder of the course.
  const old = path.join(downloads, 'فارسی عمومی', 'نگارش - ۱۴۰۵_۰۷_۰۱.mp4');
  fs.mkdirSync(path.dirname(old));
  fs.writeFileSync(old, 'x'.repeat(3000000));

  let started = await start();
  let { app, ui, course, session, chips, open, state, shot, resize, converters, choose, view } = started;
  const terms = () => ui.locator('.terms .filter');
  const names = () => ui.locator('.terms .filter:visible span:first-child').allTextContents();
  const chosen = () => ui.locator('.terms [aria-pressed="true"] span:first-child').textContent();
  const pick = (name) => ui.locator('.terms .filter', { hasText: name }).click();
  const courses = () => ui.locator('.toggle .title').allTextContents();
  const count = (name) => server.requests.filter((r) => r.pathname.endsWith(name)).length;
  const asked = (id) => server.requests.filter((r) => r.url.endsWith('VClassRecords.php?id=' + id)).length;
  const idle = () => until('all is read', () => ui.evaluate(() => state.courses.reading.length === 0));
  await started.enter();

  await check('the latest semester is shown, and the earlier ones with courses become chips by themselves', async () => {
    await until('chips', async () => (await names()).length === 4);
    await idle();
    assert.deepEqual(await names(), [NOW, SUMMER, SECOND, FIRST]);
    assert.equal(await chosen(), NOW);
    assert.deepEqual(await courses(), ['ریاضی عمومی ۱', 'فیزیک ۲: موج/نور', 'کارگاه عمومی']);
    assert.equal((await ui.locator('.filters [data-filter="all"]').innerText()).replace(/\s+/g, ' '), 'همه ۱۲');
  });
  await check('the portal is asked only for what is needed: each term once, and no sessions of terms nobody looks at', () => {
    assert.deepEqual(server.plans, ['1404-3', '1404-2', '1404-1', '1403-3', '1403-2', '1403-1', '1402-3', '1402-2', '1402-1', '1401-3', '1401-2']);
    assert.deepEqual(['201', '202', '203', '301'].map(asked), [0, 0, 0, 0]);
  });
  await shot('terms');

  await check('a chip shows the courses of its semester, also two classes in one cell of the plan', async () => {
    await pick(SECOND);
    await idle();
    assert.equal(await chosen(), SECOND);
    assert.deepEqual(await courses(), ['ریاضی عمومی ۲ (۱)', 'اندیشه اسلامی ۱', 'آزمایشگاه']);
    assert.deepEqual(await ui.locator('.toggle .chips').allInnerTexts(), ['۲ جلسه', '۲ جلسه', 'جلسهٔ ضبط‌شده ندارد']);
    assert.equal((await ui.locator('.filters [data-filter="all"]').innerText()).replace(/\s+/g, ' '), 'همه ۴');
  });
  await check('a session without a link is named and says so, but cannot be downloaded', async () => {
    await open('اندیشه');
    assert.deepEqual(await chips('جلسهٔ آغاز'), ['بدون لینک ضبط', '۱۴۰۵/۰۷/۰۱', '۹۰ دقیقه']);
    assert.equal(await session('جلسهٔ آغاز').locator('.actions button:visible').count(), 0);
    assert.equal(await session('جلسهٔ پایان').locator('.get').count(), 1);
    await open('ریاضی');
    assert.equal(await course('ریاضی').locator('.all').isVisible(), false);
    const url = await ui.evaluate(() => state.courses.items.find((c) => c.id === '202').sessions[0].url);
    for (const name of ['download', 'download-sound', 'play']) await ui.evaluate(([n, u]) => window.shellApp.run(n, u), [name, url]);
    await ui.evaluate(() => window.shellApp.run('download-all', '201'));
    assert.equal(await ui.evaluate(() => state.jobs.length), 0);
    assert.equal(app.windows().filter((p) => !p.isClosed()).length, 2);
  });
  await shot('terms-earlier');
  await check('it is read only once, and refresh reads only the semester that is shown', async () => {
    const [latest, plans] = [count('IssueAck.php'), server.plans.length];
    await pick(NOW);
    await pick(SECOND);
    await idle();
    assert.equal(asked('201'), 1);
    await ui.locator('#refresh').click();
    await until('read again', async () => asked('201') === 2 && !await ui.locator('#refresh').isDisabled());
    assert.equal(count('IssueAck.php'), latest);
    assert.deepEqual(server.plans.slice(plans), ['1404-2']);
    assert.equal(await chosen(), SECOND);
  });

  await check('what was downloaded while the term was running can still be played and deleted, but not fetched again', async () => {
    await pick(FIRST);
    await idle();
    await open('فارسی');
    assert.equal(await ui.locator('#term-note').isVisible(), false, 'nothing is missing here');
    assert.equal((await chips('نگارش'))[0], '۲٫۹ مگابایت');
    await session('نگارش').locator('.open').click();
    assert.equal(await app.evaluate(() => global.opened.at(-1)), 'open ' + old);
    await session('نگارش').locator('.more').click();
    assert.deepEqual(await ui.locator('.menu-item').allInnerTexts(), ['حذف از این دستگاه']);
    await ui.keyboard.press('Escape');
    await ui.locator('#pick').click();
    assert.equal(await ui.locator('.terms').isVisible(), false);
    await session('نگارش').locator('.session__line').click();
    assert.equal(await ui.locator('#pick-again').isDisabled(), true);
    await app.evaluate(() => { global.answer = 1; });
    await ui.locator('#pick-delete').click();
    await until('deleted', () => !fs.existsSync(old));
    await app.evaluate(() => { global.answer = 0; });
  });
  await check('a semester without any link says it once, above the list', async () => {
    await until('note', () => ui.locator('#term-note').isVisible());
    assert.deepEqual(await chips('نگارش'), ['۱۴۰۵/۰۷/۰۱', '۹۰ دقیقه']);
    await shot('terms-closed');
    await pick(NOW);
    assert.equal(await ui.locator('#term-note').isVisible(), false);
  });

  await check('a session of an earlier semester that has a link is downloaded into the folder of its course', async () => {
    await pick(SECOND);
    await open('اندیشه');
    await session('جلسهٔ پایان').locator('.sound').click();
    await state('جلسهٔ پایان', 'done', 60000);
    assert.equal(fs.readdirSync(path.join(downloads, 'اندیشه اسلامی 1')).length, 1);
    assert.equal(await ui.locator('#term-note').isVisible(), false, 'one of its sessions has a link');
    assert.equal((await chips('جلسهٔ آغاز'))[0], 'بدون لینک ضبط');
    assert.equal(await chosen(), SECOND);
  });
  await check('a download goes on while another semester is shown, and the chip of its own says so', async () => {
    await pick(NOW);
    await open('فیزیک');
    await session('جلسه ۴').locator('.get').click();
    await until('running', () => converters().length === 1);
    await pick(SECOND);
    assert.equal((await terms().first().innerText()).replace(/\s+/g, ' '), NOW + ' ۱ در حال دانلود');
    assert.equal(await session('جلسه ۴').count(), 0);
    await shot('terms-busy');
    await pick(NOW);
    assert.equal(await terms().first().innerText(), NOW);
    await session('جلسه ۴').locator('.cancel').click();
    await until('closed', () => converters().length === 0);
    await pick(SECOND);
  });
  await check('smallest window: the chips fit and nothing overlaps', async () => {
    await resize(880, 600);
    const boxes = await ui.evaluate(() => ['#browsing', '.terms', '.courses'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.top, b.bottom, b.left, b.right]; }));
    assert.ok(boxes[0][1] <= boxes[1][0] + 0.5 && boxes[1][1] <= boxes[2][0] + 0.5);
    assert.equal(await ui.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await shot('terms-small');
    await resize(1180, 780);
  });

  await check('a semester that cannot be read tries a new sign-in once, stays chosen, and can be read again', async () => {
    server.control.noPlan = true;
    const before = count('ShowStSchedule.php');
    await ui.locator('#refresh').click();
    await until('second try', async () => count('ShowStSchedule.php') === before + 2 && !await ui.locator('#refresh').isDisabled());
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(count('ShowStSchedule.php'), before + 2);
    assert.equal(await chosen(), SECOND);
    assert.equal(await course('ریاضی').count(), 1, 'the known courses stay');
    server.control.noPlan = false;
    await ui.locator('#refresh').click();
    await until('read', async () => server.plans.at(-1) === '1404-2' && !await ui.locator('#refresh').isDisabled());
  });
  await check('signing out forgets the semesters', async () => {
    await choose(ui.locator('#account'), 'خروج');
    await until('sign-in form', async () => await view() === 'login');
    assert.equal(await ui.evaluate(() => state.courses.items.length), 0);
    await started.enter();
    await until('chips', async () => (await names()).length === 4);
    assert.equal(await chosen(), NOW);
  });

  await app.close();
  await until('exit', () => running.closed);
  server.control.betweenTerms = true;
  started = await start();
  ({ app, ui, course, session, chips, open, state, shot, resize, converters, choose, view } = started);
  await check('between two terms the latest one with courses is shown, and read', async () => {
    await until('list', async () => await view() === 'main');
    await until('chips', async () => (await names()).length === 3);
    await idle();
    assert.deepEqual(await names(), [SUMMER, SECOND, FIRST]);
    assert.equal(await chosen(), SUMMER);
    assert.deepEqual(await ui.locator('.toggle .chips').allInnerTexts(), ['جلسهٔ ضبط‌شده ندارد']);
  });
  await check('and refresh finds the new one as soon as it has courses', async () => {
    server.control.betweenTerms = false;
    await ui.locator('#refresh').click();
    await until('new semester', async () => (await names()).length === 4);
    await idle();
    assert.equal(await chosen(), NOW);
    assert.equal((await courses()).length, 3);
  });
  await app.close();
  await until('exit', () => running.closed);
  server.control.noPlan = true;
  started = await start();
  ({ app, ui, course, session, chips, open, state, shot, resize, converters, choose, view } = started);
  await check('without the plan page the list is as it was before: this term, no chips', async () => {
    await until('list', async () => await view() === 'main' && (await courses()).length === 3);
    await idle();
    assert.equal(await ui.locator('.terms').isVisible(), false);
    assert.ok(await session('جلسه ۱').isVisible());
  });
  await noOthers();
});
