'use strict';
// The second course: classes with something unusual in them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');
const { probe, pixel, near, volume, peak } = require('./media');

suite('unusual', async ({ start, check, server, physics, file }) => {
  const started = await start();
  const { ui, page, shot, session, choose, chips, open, state } = started;
  await started.enter();

  await open('فیزیک');
  const unusual = ['جلسه ۵', 'جلسه ۶', 'جلسه ۷', 'جلسه ۸', 'جلسه ۹', 'وب‌کم کنار', 'فقط وب‌کم', 'نوشتن روی PDF'];
  // The first two find out at the same time that the recording server wants its own sign-in. Its refusals come so late
  // that the sign-in is already done when the last of them arrives.
  server.control.late = 1500;
  for (const text of unusual) await session(text).locator('.get').click();
  await check('two downloads that wait for the same sign-in both go on after it, also with a slow server', async () => {
    await until('both', async () => await ui.evaluate(() => !state.jobs.some((job) => job.signIn) && state.jobs.filter((job) => job.state === 'done').length >= 2), 20000);
    assert.equal(server.requests.filter((r) => r.pathname === '/system/login').length, 1);
  });
  await Promise.all(unusual.map((text) => check(text + ' is saved', () => state(text, 'done', 60000))));
  const details = async (text) => {
    await session(text).locator('.chip--button').first().click();
    return (await session(text).locator('.warnings li').allTextContents()).join('|');
  };
  await check('a slide that cannot be read is named next to the video, the others stay right', async () => {
    assert.match(await details('جلسه ۵'), /۱ اسلاید خوانده نشد/);
    assert.equal(await session('جلسه ۶').locator('.chip--button').count(), 0);
    const f = file('جلسه ۵');
    near(pixel(f, 1, 640, 100), [255, 0, 0], 'slide 1');
    near(pixel(f, 3, 640, 100), [255, 255, 255], 'slide 2 is empty');
    near(pixel(f, 6, 640, 100), [0, 0, 255], 'slide 3');
  });
  await check('two files in one class: each keeps its own slides and lines, and both are saved', async () => {
    const f = file('جلسه ۶');
    near(pixel(f, 1, 640, 100), [255, 0, 0], 'first file, slide 1');
    near(pixel(f, 3.2, 640, 100), [0, 255, 0], 'first file, slide 2');
    near(pixel(f, 3.2, 640, 199), [255, 0, 255], 'its line');
    near(pixel(f, 5, 640, 100), [0, 255, 255], 'second file, its own slide 2');
    near(pixel(f, 5, 640, 199), [0, 255, 255], 'without the line of the first file');
    near(pixel(f, 7, 640, 100), [0, 255, 0], 'back where the teacher left the first file');
    near(pixel(f, 9, 640, 100), [0, 0, 255], 'first file, slide 3');
    await choose(session('جلسه ۶').locator('.more'), 'نمای زمان کلاس');
    assert.match(await session('جلسه ۶').locator('.facts').textContent(), /۴ اسلاید/);
    assert.equal(fs.readdirSync(physics).filter((name) => name.includes('جلسه ۶') && name.endsWith('.pdf')).length, 2);
  });
  await check('slides, shapes, rubbed out shapes and a shared screen in one video', async () => {
    const f = file('جلسه ۷');
    near(pixel(f, 1, 640, 400), [255, 0, 0], 'slide 1');
    near(pixel(f, 2.2, 300, 99), [0, 255, 0], 'no shape yet');
    near(pixel(f, 3, 300, 99), [0, 0, 255], 'edge of the rectangle');
    near(pixel(f, 3, 300, 200), [0, 255, 0], 'it is not filled');
    near(pixel(f, 3, 900, 199), [255, 0, 0], 'the straight line');
    near(pixel(f, 5, 300, 99), [0, 255, 0], 'the rectangle is rubbed out');
    near(pixel(f, 5, 900, 199), [255, 0, 0], 'the line is not');
    near(pixel(f, 6.7, 640, 400), [0, 255, 0], 'slide until the first picture of the shared screen');
    near(pixel(f, 7.3, 640, 400), [255, 255, 0], 'the shared screen');
    near(pixel(f, 9.8, 640, 400), [255, 255, 0], 'to its end');
    near(pixel(f, 10.5, 640, 400), [255, 255, 0], 'nothing shared: the last picture stays');
    near(pixel(f, 11.5, 640, 400), [0, 0, 255], 'slide 3');
    near(pixel(f, 14, 640, 359), [255, 128, 0], 'filled circle on the whiteboard');
    near(pixel(f, 14, 700, 600), [255, 255, 255], 'white around it');
    await choose(session('جلسه ۷').locator('.more'), 'نمای زمان کلاس');
    assert.equal(await session('جلسه ۷').locator('.strip .screen').count(), 1);
  });
  await check('sound: silence at the start of a part stays, loud and quiet speakers come closer', async () => {
    const f = file('جلسه ۷');
    assert.ok(volume(f, 2.1, 0.7) < -60, 'the first word comes a second after the part starts');
    const [loud, quiet] = [volume(f, 3.5, 3), volume(f, 10.5, 3)];
    assert.ok(loud > -30 && quiet > -30 && Math.abs(loud - quiet) < 6, `${loud} dB and ${quiet} dB`); // 14 dB apart in the recording
    assert.ok(peak(f) <= 0, 'nothing is cut off');
    assert.ok(volume(f, 15.5, 2) < -45, 'the hum of a microphone does not become as loud as speech: ' + volume(f, 15.5, 2) + ' dB');
  });
  await check('a PDF whose pages everyone could turn: the full file is there, and the reason is said', async () => {
    assert.match(await details('جلسه ۸'), /ورق‌زدن.*آزاد.*کنار ویدیو/);
    near(pixel(file('جلسه ۸'), 4, 640, 600), [255, 128, 0], 'page 1 of the file that was shown, not of the older one');
    assert.deepEqual(fs.readFileSync(file('جلسه ۸', '.pdf')), fs.readFileSync(path.join(__dirname, 'fixtures', 'slides.pdf')));
  });
  await check('a class of which only a moment was recorded: the empty start and end are cut, everything else stays together', async () => {
    const f = file('جلسه ۹');
    const p = probe(f);
    assert.ok(Math.abs(p.seconds - 14) < 1, 'length ' + p.seconds); // 5 s before the first word, 4 s of sound, 5 s after
    assert.ok(volume(f, 0.5, 4) < -60, 'silence before the first word');
    assert.ok(volume(f, 5.3, 3) > -40, 'the first word');
    near(pixel(f, 1, 640, 100), [0, 255, 0], 'the slide that was there from the beginning');
    near(pixel(f, 1, 640, 199), [255, 0, 255], 'and the line on it');
    near(pixel(f, 6.8, 640, 100), [0, 255, 0], 'still the same slide');
    near(pixel(f, 7.2, 640, 100), [0, 0, 255], 'the next one two seconds after the first word');
    assert.match((await chips('جلسه ۹')).join('|'), /ضبط ناقص، صدا ۰۰:۰۴ از ۰۵:۰۰/);
    assert.match(await details('جلسه ۹'), /ناقص ضبط شده/);
    assert.match(await session('جلسه ۹').locator('.facts').textContent(), /۰۴:۴۶ بخش خالی/);
    assert.doesNotMatch((await chips('جلسه ۷')).join('|'), /ناقص/);
  });
  await check("the teacher's camera is beside slides and screen, never over them, and a student's camera is not shown", async () => {
    const f = file('وب‌کم کنار');
    const { video, seconds } = probe(f);
    assert.deepEqual([video.width, video.height], [1600, 900]);
    assert.ok(Math.abs(seconds - 15) < 1, 'length ' + seconds);
    const face = [1440, 204];
    near(pixel(f, 1.5, 1500, 450), [255, 0, 0], 'camera off: the slide has the whole width');
    near(pixel(f, 4, 640, 450), [255, 0, 0], 'slide 1 beside the camera');
    near(pixel(f, 4, ...face), [128, 0, 128], 'the camera');
    near(pixel(f, 4, 1440, 40), [255, 255, 255], 'free space above it');
    near(pixel(f, 5.7, 640, 450), [0, 255, 0], 'slide 2, at its own time');
    near(pixel(f, 6.5, ...face), [128, 0, 128], 'the camera after it became smaller');
    near(pixel(f, 6.5, 1300, 100), [128, 0, 128], 'at the same place, in the same size');
    near(pixel(f, 7.7, ...face), [0, 255, 0], 'camera off again');
    near(pixel(f, 10.7, 640, 450), [255, 255, 0], 'the shared screen');
    near(pixel(f, 10.2, ...face), [0, 128, 255], 'with the camera beside it');
    near(pixel(f, 11.7, ...face), [0, 128, 255], 'also after its size has changed');
    near(pixel(f, 14, ...face), [0, 0, 255], 'slide 3 without a camera');
    await choose(session('وب‌کم کنار').locator('.more'), 'نمای زمان کلاس');
    assert.match(await session('وب‌کم کنار').locator('.facts').textContent(), /وب‌کم ۰۰:۰۷/);
  });
  await check('a class with nothing but a camera has the size of the camera; one that cannot be read does not cost the class', async () => {
    const f = file('فقط وب‌کم');
    const { video, kinds } = probe(f);
    assert.deepEqual([video.width, video.height, kinds], [640, 480, 'aac+h264']);
    near(pixel(f, 2, 4, 4), [0, 128, 0], 'the camera fills the picture');
    for (const t of [7.5, 10.5]) near(pixel(f, t, 4, 4), [17, 24, 39], 'then the name of the class');
    assert.match(await details('فقط وب‌کم'), /وب‌کم خوانده نشد/);
  });
  await check('what the teacher writes on a PDF is where it was written, on pages of every size', async () => {
    const f = file('نوشتن روی PDF');
    const white = [255, 255, 255];
    near(pixel(f, 1, 560, 399), [255, 0, 0], 'page 1, 720×540, before the line');
    near(pixel(f, 3, 560, 399), white, 'the line');
    near(pixel(f, 3, 225, 225), [255, 0, 0], 'nothing nearer to the corner');
    near(pixel(f, 4.6, 640, 512), [0, 128, 0], 'page 2, 595×842, without the line of page 1');
    near(pixel(f, 6.5, 640, 512), white, 'its own line');
    near(pixel(f, 6.5, 430, 512), [0, 128, 0], 'which starts where it should');
    near(pixel(f, 10.5, 1060, 666), white, 'page 3, 960×540');
    near(pixel(f, 10.5, 600, 375), [0, 0, 255], 'and nothing else on it');
  });
  await shot('notes');
  await check('what is known about a saved class survives a restart of the page', async () => {
    await ui.reload();
    await open('فیزیک');
    await until('chips', async () => /ضبط ناقص/.test((await chips('جلسه ۹')).join()));
  });

  await check('nothing was sent to an outside host', () => {
    assert.deepEqual([...new Set(server.requests.map((r) => r.host))].sort(), ['oauth.um.ac.ir', 'pooya.um.ac.ir', 'webinar1.um.ac.ir']);
  });
});
