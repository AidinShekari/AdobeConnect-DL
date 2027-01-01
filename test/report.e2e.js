'use strict';
// Classes in which the teacher played a film as a file, and the report about a class that users can send to the maker.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');
const { ACCOUNT, PEOPLE, FILM_NAME } = require('./fixture-server');
const { probe, pixel, near, volume } = require('./media');

suite('report', async ({ start, check, noOthers, server, downloads, shots }) => {
  Object.assign(server.control, { films: true, open: true });
  const started = await start();
  const { app, ui, session, course, choose, chips, open, state, shot, resize } = started;
  const folder = path.join(downloads, 'رئولوژی');
  const saved = (text) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.startsWith(text)).sort();
  const read = (name) => fs.readFileSync(path.join(folder, name));
  const line = (text, kind) => session(text).locator('.lines > div', { has: ui.locator(`p.${kind}`) });
  const reported = (text) => until('report of ' + text, async () => /ذخیره شد/.test((await line(text, 'report').locator('p').allTextContents()).join()), 20000);
  const status = (text) => session(text).getAttribute('data-status');
  const since = (from) => server.requests.slice(from).map((r) => r.pathname);
  const NAME = ' - گزارش.txt';
  await started.enter();
  await open('رئولوژی');

  let report = '';
  await check('a report can be saved of a class that was never downloaded, and the recording server lets it in by itself', async () => {
    await choose(session('فقط فیلم').locator('.more'), 'ذخیرهٔ گزارش جلسه');
    await reported('فقط فیلم');
    assert.equal(await status('فقط فیلم'), 'none', 'it is no download');
    assert.equal(server.requests.filter((r) => r.pathname === '/system/login').length, 1, 'for the film, as the recording itself is open to everyone');
    const [name] = saved('فقط فیلم');
    assert.ok(name.endsWith(NAME), name);
    report = read(name).toString('utf8');
    if (shots) fs.writeFileSync(path.join(shots, 'report.txt'), report);
  });
  await check('it says what happened to the film, also in events nobody knows yet, and where the file is', () => {
    const wanted = ['"theType":"mp4"', FILM_NAME, `0.200 load "mp4:7/…-1/output/${FILM_NAME}"`, '0.300 seek [1.5,true]', '0.900 seek [1.5,false,900]', '0.600 somethingNobodyKnows 31', '1.000 setMovieSo', '4.500 setMovieSo', '"name":"headTime","newValue":3.25', '"name":"isPlaying","newValue":false', '"newValue":"paused"',
      '"name":"startsAt","newValue":1234567', '"name":"xyz","newValue":"(حدود 2346000)"', // a time to the last digit, an unknown number only about
      '"setMovieSo":2', '"set_WB_So_0":1', 'ftyp', require('../package.json').version, 'webinar1.um.ac.ir', 'کد 200'];
    for (const text of wanted) assert.ok(report.includes(text), 'missing: ' + text);
  });
  await check('nobody can be found in it: no name, number, chat, writing, password or cookie', () => {
    const private_ = [...Object.values(PEOPLE), 'نمونه‌پور', 'Examplezadeh', '4040001', '4040002', '4040003', '9120000', 'examplereza', 'example.reza', 'guest@',  'سلام', 'نوشتهٔ تخته', '1200211', '5001', ACCOUNT.user, ACCOUNT.password, 'BREEZESESSION', 'PUYA'];
    for (const text of private_) assert.ok(!report.includes(text), 'found: ' + text);
  });
  await check('"show in folder" and the maker\'s Telegram are next to it; nothing is sent', async () => {
    await app.evaluate(() => { global.opened = []; });
    for (const key of ['folder', 'send']) await line('فقط فیلم', 'report').locator('.' + key).click();
    const opened = await until('both', async () => { const all = await app.evaluate(() => global.opened); return all.length === 2 && all; });
    assert.equal(opened[0], path.join(folder, saved('فقط فیلم')[0]));
    assert.equal(opened[1], 'https://t.me/shekariaidin');
    await line('فقط فیلم', 'report').locator('.close').click();
    await until('gone', async () => !await line('فقط فیلم', 'report').count());
    assert.equal(saved('فقط فیلم').length, 1, 'the file stays');
  });

  await check('a class that is only a film: the film is saved as it is, with a note, and can be played', async () => {
    await session('فقط فیلم').locator('.get').click();
    await state('فقط فیلم', 'done', 30000);
    const [video] = saved('فقط فیلم').filter((name) => name.endsWith('.mp4'));
    assert.ok(read(video).equals(server.files[`/pfilm1html/output/${encodeURIComponent(FILM_NAME)}`]));
    await until('saved', async () => await status('فقط فیلم') === 'saved');
    assert.ok((await chips('فقط فیلم')).includes('۱ نکته'));
    await session('فقط فیلم').locator('.chip--button').click();
    assert.match(await session('فقط فیلم').locator('.warnings').textContent(), /خودِ فایلی است که استاد پخش کرد/);
    assert.match(await session('فقط فیلم').locator('.facts').textContent(), /طول ویدیو ۰۰:۰۶/);
    await session('فقط فیلم').locator('.open').click();
    await until('opened', () => app.evaluate((_, name) => global.opened.some((one) => one.startsWith('open ') && one.endsWith(name)), video));
  });
  await check('sound only of such a class', async () => {
    await choose(session('فقط فیلم').locator('.more'), 'دانلود فقط صدا');
    await state('فقط فیلم', 'done', 30000);
    const file = path.join(folder, saved('فقط فیلم').find((name) => name.endsWith('.mp3')));
    assert.ok(Math.abs(probe(file).seconds - 6) < 0.3, 'length ' + probe(file).seconds);
    assert.ok(volume(file, 1, 4) > -30);
  });
  await check('a film in the middle of a class is saved next to the video, which stays as it was', async () => {
    await session('فیلم کنار درس').locator('.get').click();
    await state('فیلم کنار درس', 'done', 60000);
    const names = saved('فیلم کنار درس');
    assert.deepEqual(names.map((name) => name.replace(/^.*۰۲/, '')), [' - فیلم.mp4', '.mp4', '.pdf']);
    assert.ok(read(names[0]).equals(server.files['/pfilm2reg/']));
    const video = path.join(folder, names[1]);
    assert.equal(probe(video).kinds, 'aac+h264');
    near(pixel(video, 4, 640, 100), [255, 0, 0], 'the slide stays during the film');
    near(pixel(video, 8, 640, 100), [0, 255, 0], 'the next slide after it');
    await session('فیلم کنار درس').locator('.chip--button').first().click();
    assert.match(await session('فیلم کنار درس').locator('.warnings').textContent(), /جدا کنار آن ذخیره شد/);
  });
  await check('a film that cannot be had: its name is said, nothing is saved, and a report is offered', async () => {
    await session('فیلم گم‌شده').locator('.get').click();
    await state('فیلم گم‌شده', 'failed', 30000);
    assert.match((await line('فیلم گم‌شده', 'reason').locator('p').textContent()).replace(/[\u2068\u2069]/g, ''), /«FP-94-SOLID RHEOLOGY-S3\.MP4»/);
    assert.deepEqual(saved('فیلم گم‌شده'), []);
  });
  await shot('film-failed');
  await check('the report of a failed class leaves it failed, and tells how the download went', async () => {
    await line('فیلم گم‌شده', 'reason').locator('button').click();
    await reported('فیلم گم‌شده');
    assert.equal(await status('فیلم گم‌شده'), 'failed');
    const text = read(saved('فیلم گم‌شده')[0]).toString('utf8');
    assert.match(text, /آخرین دانلود همین جلسه ==\nvideo، failed\n/);
    assert.match(text, /فیلم در این نشانی نبود \(کد 200، text\/html/);
  });
  await shot('report-saved');

  await check('while two downloads fill the queue a report is still written at once, without fetching sound or picture', async () => {
    await open('ریاضی');
    server.control.speed = 60000;
    for (const text of ['جلسه ۱', 'جلسه ۳']) await session(text).locator('.get').click();
    await until('both running', () => ui.evaluate(() => state.jobs.filter((job) => job.state === 'running').length === 2));
    await until('files on the list', () => server.requests.some((r) => r.method === 'GET' && r.pathname.endsWith('screenshare_3_1.flv')));
    const from = server.requests.length;
    await choose(session('فیلم کنار درس').locator('.more'), 'ذخیرهٔ گزارش جلسه');
    await reported('فیلم کنار درس');
    assert.equal(await ui.evaluate(() => state.jobs.filter((job) => job.state === 'running').length), 2, 'the downloads go on');
    const asked = since(from).filter((name) => name.startsWith('/pboth/'));
    assert.deepEqual(asked.sort(), ['/pboth/output/FtContent15.flv', '/pboth/output/indexstream.xml']);
    for (const text of ['جلسه ۱', 'جلسه ۳']) await session(text).locator('.cancel').click();
  });
  await check('deleting a class takes its film, and leaves the report', async () => {
    await app.evaluate(() => { global.answer = 1; });
    await choose(session('فیلم کنار درس').locator('.more'), 'حذف از این دستگاه');
    await until('deleted', async () => await status('فیلم کنار درس') === 'none');
    assert.deepEqual(saved('فیلم کنار درس').map((name) => name.slice(-NAME.length)), [NAME]);
  });
  await check('smallest window: a line under a session has its buttons beside it and inside the row', async () => {
    await resize(880, 600);
    await session('فیلم گم‌شده').scrollIntoViewIfNeeded();
    for (const kind of ['reason', 'report']) {
      const [row, text, buttons] = await Promise.all([session('فیلم گم‌شده'), line('فیلم گم‌شده', kind).locator('p'), line('فیلم گم‌شده', kind).locator('.actions')].map((one) => one.boundingBox()));
      assert.ok(text.width > 200 && text.x >= row.x && text.x + text.width <= row.x + row.width, kind + ' is inside');
      if (buttons) assert.ok(buttons.x >= row.x && buttons.x + buttons.width <= text.x + 1, kind + ': buttons beside the text');
    }
    await shot('report-small');
  });
  assert.equal(await course('رئولوژی').count(), 1);
  await noOthers();
});
