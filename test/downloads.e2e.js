'use strict';
// A whole course: everything that is saved from it, pausing, and trouble with the folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until, SLOW } = require('./harness');
const { probe, pixel, near, volume } = require('./media');

suite('downloads', async ({ start, check, noOthers, server, downloads, math, file, newest, tmp, shots }) => {
  const started = await start();
  const { app, ui, page, shot, course, session, choose, chips, open, state, converters } = started;
  await started.enter();

  let most = 0;
  const bars = new Map(); // what the progress bar of each session showed over time
  let queued = false;
  let awake = false;
  const keptAwake = () => app.evaluate(({ powerSaveBlocker }) => Array.from({ length: 50 }, (_, id) => id).some((id) => powerSaveBlocker.isStarted(id)));
  const dock = [];
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://shell'));
    global.dock = [];
    const set = win.setProgressBar.bind(win);
    win.setProgressBar = (value, options) => { global.dock.push(value); set(value, options); };
  });
  const sampleBars = async () => {
    const now = await ui.evaluate(() => [...[...document.querySelectorAll('.course')].find((el) => el.textContent.includes('ریاضی')).querySelectorAll('.session')].map((el) => {
      const bar = el.querySelector('.progress-bar');
      const value = bar.getAttribute('aria-valuenow');
      return { id: el.dataset.key, status: el.dataset.status, bar: bar.offsetHeight, value: value === null ? null : Number(value), chip: el.querySelector('.chips').innerText,
        width: el.querySelector('.progress-bar__fill').style.width, text: el.querySelector('.progress-bar__output').textContent };
    }));
    for (const item of now) bars.set(item.id, [...bars.get(item.id) || [], item]);
    return now;
  };
  await open('ریاضی');
  await course('ریاضی').locator('.all').click();
  await check('"download all" puts the whole course in the queue, two conversions at once', async () => {
    let pictured = !shots;
    await until('all saved', async () => {
      const now = await sampleBars();
      most = Math.max(most, converters().length);
      queued ||= now.some((item) => item.status === 'queued');
      awake ||= await keptAwake();
      if (!pictured && now.some((item) => item.value > 30)) { pictured = true; await shot('downloading'); }
      if (now.some((item) => item.status === 'failed')) throw new Error(await ui.locator('.reason').allTextContents().then((all) => all.join()));
      return now.length === 3 && now.every((item) => item.status === 'saved');
    }, 90000);
    assert.equal(most, 2);
    assert.ok(queued);
    assert.ok(awake, 'the computer does not fall asleep meanwhile');
    await until('sleep allowed', async () => !await keptAwake(), 3000);
  });
  await check('progress bar: number, width and time agree, it never goes back, and it says "starting" before it knows', () => {
    assert.equal(bars.size, 3);
    for (const seen of bars.values()) {
      const active = seen.filter((s) => ['running', 'saving'].includes(s.status));
      assert.ok(active.length && active.every((s) => s.bar > 4), 'visible in every active state');
      const values = active.map((s) => s.value).filter((v) => v !== null);
      assert.ok(values.every((v, i) => !i || v >= values[i - 1]), 'went back: ' + values);
      for (const s of active) {
        assert.equal(s.width, s.value === null ? '' : `${s.value}%`);
        assert.equal(s.text, s.value === null ? '' : `${new Intl.NumberFormat('fa-IR').format(s.value)}٪`);
      }
      assert.equal(seen.at(-1).bar, 0, 'gone when finished');
    }
    const slow = [...bars.values()].map((seen) => new Set(seen.map((s) => s.value)).size); // one class has a slow connection
    assert.ok(Math.max(...slow) >= 5, 'too few steps: ' + slow);
    assert.ok([...bars.values()].flat().some((s) => /دانلود، [۰-۹٫]+ از [۰-۹٫]+ مگابایت/.test(s.chip)), 'the size is told');
  });
  await check('the progress is on the app\'s icon too, and goes away', async () => {
    dock.push(...await app.evaluate(() => global.dock));
    assert.ok(dock.some((v) => v > 0.05 && v < 1));
    assert.equal(dock.at(-1), -1);
  });
  await shot('saved');
  await check('everything is in the course\'s own folder, the slides next to the video', async () => {
    assert.deepEqual(fs.readdirSync(downloads), ['ریاضی عمومی 1']);
    assert.deepEqual(fs.readdirSync(math).sort(), [
      'جلسه ۱ - اسلاید و تخته_ مقدمه_معرفی - ۱۴۰۵_۰۷_۰۱.mp4', 'جلسه ۱ - اسلاید و تخته_ مقدمه_معرفی - ۱۴۰۵_۰۷_۰۱.pdf',
      'جلسه ۲ - PDF - ۱۴۰۵_۰۷_۰۲.mp4', 'جلسه ۲ - PDF - ۱۴۰۵_۰۷_۰۲.pdf', 'جلسه ۳ - اشتراک صفحه - ۱۴۰۵_۰۷_۰۳.mp4'].sort());
    assert.match((await chips('جلسه ۱')).join('|'), /^[۰-۹٫]+ مگابایت\|PDF\|/);
    assert.doesNotMatch((await chips('جلسه ۳')).join('|'), /PDF/);
  });
  await check('the list knows what is saved, and there is nothing left to download', async () => {
    assert.deepEqual(await course('ریاضی').locator('.session').evaluateAll((all) => all.map((el) => el.dataset.status)), ['saved', 'saved', 'saved']);
    assert.equal(await course('ریاضی').locator('.all').isVisible(), false);
    assert.equal(await ui.locator('.filter[data-filter="saved"] .count').textContent(), '۳');
  });
  await check('filters show only what they name, and count it', async () => {
    await ui.locator('.filter[data-filter="saved"]').click();
    assert.equal(await ui.locator('.course').count(), 1);
    assert.equal(await ui.locator('.session').count(), 3);
    assert.ok(await ui.locator('.filter[data-filter="failed"]').isDisabled());
    await ui.locator('.filter[data-filter="all"]').click();
    assert.equal(await ui.locator('.course').count(), 3);
  });

  await check('SWF session: length, slides, pen strokes, whiteboard and both audio parts', async () => {
    const f = file('جلسه ۱');
    const p = probe(f);
    assert.equal(p.kinds, 'aac+h264');
    assert.ok(Math.abs(p.seconds - 20) < 1.5, 'length ' + p.seconds);
    near(pixel(f, 2, 640, 100), [255, 0, 0], 'first slide');
    near(pixel(f, 3.9, 640, 100), [255, 0, 0], 'still the first slide');
    near(pixel(f, 4.05, 640, 100), [0, 255, 0], 'second slide at the right moment');
    near(pixel(f, 5, 640, 199), [0, 255, 0], 'no stroke yet');
    near(pixel(f, 8, 640, 199), [255, 0, 255], 'stroke on the second slide, where the teacher drew it');
    near(pixel(f, 8, 1230, 199), [0, 255, 0], 'and not longer than that');
    near(pixel(f, 12, 640, 199), [0, 0, 255], 'third slide (missing in slideIndex) without the stroke');
    near(pixel(f, 15, 640, 359), [255, 255, 255], 'empty whiteboard');
    near(pixel(f, 18, 640, 359), [0, 0, 0], 'whiteboard line');
    near(pixel(f, 17.1, 640, 539), [255, 255, 255], 'before the second line');
    near(pixel(f, 17.3, 640, 539), [255, 0, 0], 'line drawn just after');
    near(pixel(f, 19.6, 640, 359), [255, 0, 0], 'first slide again, without the whiteboard lines');
    assert.ok(volume(f, 1, 3) > -40, 'first audio part is audible');
    assert.ok(volume(f, 8, 3) < -60, 'silence between the parts');
    assert.ok(volume(f, 12.2, 1.5) > -40, 'second audio part starts at 12 s');
    assert.ok(volume(f, 14.3, 1.4) < -60, 'a pause in the recording stays a pause');
    assert.ok(volume(f, 16.2, 1.5) > -40, 'and speech after it comes at the right time');
  });
  await check('the slides as a PDF: one page for each, also those never shown for long', async () => {
    const pdf = file('جلسه ۱', '.pdf');
    const bytes = fs.readFileSync(pdf);
    assert.equal(bytes.toString('latin1').match(/\/Type\/Page\//g).length, 3);
    assert.match(bytes.subarray(-8).toString(), /%%EOF/);
    const start = Number(/startxref\n(\d+)/.exec(bytes.toString('latin1'))[1]);
    assert.equal(bytes.subarray(start, start + 4).toString(), 'xref');
  });
  await check('PDF session: pages change on time, broken download was retried, the teacher\'s own file is kept', async () => {
    const f = file('جلسه ۲');
    const p = probe(f);
    assert.equal(p.kinds, 'aac+h264');
    assert.ok(Math.abs(p.seconds - 15) < 1.5, 'length ' + p.seconds);
    near(pixel(f, 2, 640, 600), [255, 128, 0], 'page 1');
    near(pixel(f, 7, 640, 600), [128, 0, 255], 'page 2');
    near(pixel(f, 13, 640, 600), [0, 128, 128], 'page 3, of which most is on the screen');
    assert.deepEqual(server.requests.filter((r) => r.method === 'GET' && r.pathname === '/ppdf/output/cameraVoip_2_2.flv').map((r) => Boolean(r.range)), [false, true], 'the second time only the rest');
    assert.deepEqual(fs.readFileSync(file('جلسه ۲', '.pdf')), fs.readFileSync(path.join(__dirname, 'fixtures', 'slides.pdf')));
  });
  await check('screen share session: picture and delayed audio', async () => {
    const f = file('جلسه ۳');
    const p = probe(f);
    assert.equal(p.kinds, 'aac+h264');
    assert.deepEqual([p.video.width, p.video.height], [800, 600], 'as large as it was recorded');
    near(pixel(f, 10, 400, 300), [0, 0, 255], 'second shared screen');
    near(pixel(f, 11.6, 400, 300), [255, 255, 255], 'a part of a single picture');
    assert.ok(pixel(f, 6, 400, 300).some((v, i) => Math.abs(v - [0, 0, 255][i]) > 60), 'first shared screen before it');
    assert.ok(Math.abs(p.seconds - 12) < 1.5, 'length ' + p.seconds);
    assert.ok(volume(f, 0.5, 2) < -60, 'silent before 3 s');
    assert.ok(volume(f, 4, 3) > -40, 'audio after 3 s');
  });
  await check('the class timeline opens in the session and shows the real class', async () => {
    assert.equal(await session('جلسه ۱').locator('.strip').isVisible(), false);
    await choose(session('جلسه ۱').locator('.more'), 'نمای زمان کلاس');
    const strip = session('جلسه ۱').locator('.strip');
    assert.ok(await strip.isVisible());
    const count = (kind) => strip.locator('.' + kind).count();
    assert.deepEqual([await count('slide'), await count('pen'), await count('audio')], [5, 3, 2]);
    // Time runs right to left: the first audio part starts at the right edge, the second one at 12 of 20 s.
    const [first, second] = await strip.locator('.audio').evaluateAll((all) => all.map((b) => Number(b.getAttribute('x')) + Number(b.getAttribute('width'))));
    assert.ok(first > 990 && Math.abs(second - 400) < 10, `${first} ${second}`);
    assert.match(await session('جلسه ۱').locator('.facts').textContent(), /۰۰:۲۰.*۳ اسلاید.*۳ خط قلم/);
    await shot('details');
    await choose(session('جلسه ۱').locator('.more'), 'نمای زمان کلاس');
    assert.equal(await strip.isVisible(), false);
  });
  await check('"show in folder" and "play" use the saved file', async () => {
    const f = file('جلسه ۲');
    await session('جلسه ۲').locator('.show').click();
    await until('folder', () => app.evaluate((_, x) => global.opened.includes(x), f));
    await session('جلسه ۲').locator('.open').click();
    await until('player', () => app.evaluate((_, x) => global.opened.includes('open ' + x), f));
  });

  await check('sound only: an MP3 with every part at its time, and no picture is fetched', async () => {
    const before = server.requests.length;
    await choose(session('جلسه ۱').locator('.more'), 'دانلود فقط صدا');
    await state('جلسه ۱', 'running');
    await state('جلسه ۱', 'done', 60000);
    const f = file('جلسه ۱', '.mp3');
    const p = probe(f);
    assert.equal(p.kinds, 'mp3');
    assert.ok(Math.abs(p.seconds - 18) < 1.5, 'length ' + p.seconds); // the last sound ends at 18 s
    assert.ok(volume(f, 1, 3) > -40 && volume(f, 8, 3) < -60 && volume(f, 12.2, 1.5) > -40);
    assert.ok(server.requests.slice(before).every((r) => !/_a7|FtContent/.test(r.pathname)));
  });
  await check('downloading again keeps the first file', async () => {
    const first = file('جلسه ۳');
    const { size } = fs.statSync(first);
    await choose(session('جلسه ۳').locator('.more'), 'دانلود دوباره');
    await until('second file', () => fs.existsSync(path.join(math, 'جلسه ۳ - اشتراک صفحه - ۱۴۰۵_۰۷_۰۳ (1).mp4')), 60000);
    await state('جلسه ۳', 'done');
    assert.ok(fs.existsSync(path.join(math, 'جلسه ۳ - اشتراک صفحه - ۱۴۰۵_۰۷_۰۳ (1).mp4')));
    assert.equal(fs.statSync(first).size, size);
  });
  await check('pause: the bar stands still, the next one in the queue goes on, and the finished file is the same, even if the server hangs up', async () => {
    const first = file('جلسه ۱');
    server.control.step = 200 * SLOW; // so that the file is still on its way when the connection is cut
    await choose(session('جلسه ۱').locator('.more'), 'دانلود دوباره');
    await until('some of it', async () => await session('جلسه ۱').locator('.progress-bar').getAttribute('aria-valuenow') > 5);
    await session('جلسه ۱').locator('.pause').click();
    await state('جلسه ۱', 'paused');
    assert.equal((await chips('جلسه ۱'))[0], 'مکث');
    await new Promise((r) => setTimeout(r, 500));
    const look = () => session('جلسه ۱').locator('.progress-bar').evaluate((el) => {
      const [track, fill] = [el.querySelector('.progress-bar__track'), el.querySelector('.progress-bar__fill')].map((x) => x.getBoundingClientRect());
      return { value: Number(el.getAttribute('aria-valuenow')), share: 100 * fill.width / track.width, right: Math.abs(track.right - fill.right) };
    });
    const before = await look();
    assert.ok(Math.abs(before.share - before.value) < 0.6 && before.right < 1, 'drawn as wide as the number, from the right: ' + JSON.stringify(before));
    assert.equal(await keptAwake(), false, 'the computer may sleep');
    server.drop();
    await shot('paused');
    const asked = server.requests.length;
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual(await look(), before);
    assert.equal(server.requests.length, asked, 'nothing is fetched meanwhile');
    server.control.step = 100;
    await session('جلسه ۱').locator('.resume').click();
    await state('جلسه ۱', 'done', 60000);
    assert.ok(server.requests.slice(asked).some((r) => /^bytes=\d+-$/.test(r.range) && r.pathname.endsWith('cameraVoip_1_2.flv')), 'it goes on where it stopped');
    const second = newest('جلسه ۱');
    assert.notEqual(second, first);
    assert.ok(fs.readFileSync(second).equals(fs.readFileSync(first)), 'the same bytes');
  });
  await check('a paused download gives its place away, and a server that cannot go on sends the file again', async () => {
    server.control.range = false;
    const before = server.requests.length;
    await choose(session('جلسه ۱').locator('.more'), 'دانلود دوباره');
    await until('some of it', async () => await session('جلسه ۱').locator('.progress-bar').getAttribute('aria-valuenow') > 5);
    await session('جلسه ۱').locator('.pause').click();
    await state('جلسه ۱', 'paused');
    await session('جلسه ۱').locator('.resume').click(); // at once, with the connection still there
    await state('جلسه ۱', 'running');
    await session('جلسه ۱').locator('.pause').click();
    server.drop();
    await choose(session('جلسه ۲').locator('.more'), 'دانلود دوباره');
    await choose(session('جلسه ۳').locator('.more'), 'دانلود دوباره');
    await Promise.all([state('جلسه ۲', 'done', 60000), state('جلسه ۳', 'done', 60000)]);
    await session('جلسه ۱').locator('.resume').click();
    await state('جلسه ۱', 'done', 60000);
    server.control.range = true;
    assert.ok(server.requests.slice(before).filter((r) => r.method === 'GET' && r.pathname.endsWith('cameraVoip_1_2.flv')).length >= 2);
    const [first, last] = [file('جلسه ۱'), newest('جلسه ۱')];
    assert.notEqual(first, last);
    assert.ok(fs.readFileSync(last).equals(fs.readFileSync(first)));
  });
  await check('full or missing folder: trying again saves without converting again, and leaves no half of a class', async () => {
    const blocked = path.join(tmp, 'not-a-folder');
    fs.writeFileSync(blocked, '');
    const setFolder = (dir) => app.evaluate(({ app: a }, d) => a.setPath('downloads', d), dir);
    await setFolder(path.join(blocked, 'x'));
    const pdfs = () => fs.readdirSync(math).filter((f) => f.startsWith('جلسه ۲')).length;
    const had = pdfs();
    await choose(session('جلسه ۲').locator('.more'), 'دانلود دوباره');
    await state('جلسه ۲', 'failed', 60000);
    assert.ok((await session('جلسه ۲').locator('.reason').textContent()).length > 10);
    const asked = server.requests.length;
    await setFolder(downloads);
    await session('جلسه ۲').locator('.retry').click();
    await state('جلسه ۲', 'done');
    assert.equal(server.requests.length, asked, 'nothing was fetched again');
    assert.equal(pdfs(), had + 2);
  });

  const trashed = () => app.evaluate(() => global.trashed);
  const answer = (value) => app.evaluate((_, v) => { global.answer = v; global.asked = []; }, value);
  const asked = () => app.evaluate(() => global.asked);
  const filesOf = (text) => fs.readdirSync(math).filter((f) => f.startsWith(text));
  await check('deleting a class asks first, takes every copy of it, and it can be downloaded again', async () => {
    const [all, others] = [filesOf('جلسه ۲'), filesOf('جلسه').filter((f) => !f.startsWith('جلسه ۲'))];
    assert.ok(all.length >= 6, 'copies and PDFs: ' + all.length);
    await answer(0);
    await choose(session('جلسه ۲').locator('.more'), 'حذف از این دستگاه');
    await until('question', async () => (await asked()).length);
    assert.deepEqual(filesOf('جلسه ۲'), all);
    await answer(1);
    await choose(session('جلسه ۲').locator('.more'), 'حذف از این دستگاه');
    await until('no longer saved', async () => await session('جلسه ۲').getAttribute('data-status') === 'none');
    assert.deepEqual(filesOf('جلسه ۲'), []);
    assert.deepEqual((await trashed()).map((f) => path.basename(f)).sort(), all.sort());
    assert.deepEqual(filesOf('جلسه'), others);
    assert.ok(await session('جلسه ۲').locator('.get').isVisible());
    await session('جلسه ۲').locator('.more').click();
    assert.deepEqual(await ui.locator('.menu-item').allInnerTexts(), ['ذخیرهٔ گزارش جلسه'], 'there is nothing left to delete');
    await ui.keyboard.press('Escape');
  });
  await check('several at once: only saved ones can be chosen, by row, by course or all', async () => {
    const checks = (selector) => ui.locator(selector).evaluateAll((els) => els.map((el) => el.getAttribute('aria-checked')));
    await ui.locator('#pick').click();
    assert.equal(await session('جلسه').count(), 2);
    assert.ok(await ui.locator('#pick-delete').isDisabled() && await ui.locator('#pick-again').isDisabled());
    await session('جلسه ۱').locator('.title').click();
    assert.deepEqual(await checks('#classes .session .checkbox'), ['true', 'false']);
    assert.deepEqual([await checks('#pick-all'), await checks('.course__line .checkbox')], [['mixed'], ['mixed']]);
    assert.match(await ui.locator('#pick-count').textContent(), /^۱ جلسه، [۰-۹٫]+ مگابایت$/);
    await shot('picking');
    await course('ریاضی').locator('.course__line .checkbox').click();
    assert.deepEqual([await checks('#pick-all'), await checks('#classes .session .checkbox')], [['true'], ['true', 'true']]);
    await ui.locator('#pick-all').click();
    assert.deepEqual(await checks('#classes .session .checkbox'), ['false', 'false']);
    await session('جلسه ۳').locator('.checkbox').focus();
    await ui.keyboard.press('Space');
    assert.deepEqual(await checks('#classes .session .checkbox'), ['false', 'true']);
    await ui.keyboard.press('Escape');
    assert.ok(await ui.locator('#browsing').isVisible());
    assert.equal(await ui.evaluate(() => document.activeElement.id), 'pick');
  });
  await check('a file that is in use stays, and the user is told', async () => {
    await answer(1);
    const locked = file('جلسه ۳');
    await app.evaluate((_, f) => { global.locked = f; }, locked);
    await choose(session('جلسه ۳').locator('.more'), 'حذف از این دستگاه');
    await until('both messages', async () => (await asked()).length === 2);
    assert.match((await asked())[1], /حذف نشد/);
    assert.deepEqual(filesOf('جلسه ۳'), [path.basename(locked)]);
    assert.equal(await session('جلسه ۳').getAttribute('data-status'), 'saved');
    await app.evaluate(() => { global.locked = null; });
  });
  await check('delete and download again: one fresh copy of each, and the sound file stays', async () => {
    await answer(1);
    await ui.locator('#pick').click();
    await ui.locator('#pick-all').click();
    await ui.locator('#pick-again').click();
    await until('list again', () => ui.locator('#browsing').isVisible());
    await Promise.all([state('جلسه ۱', 'done', 90000), state('جلسه ۳', 'done', 90000)]);
    assert.equal((await asked()).length, 1);
    const name = 'جلسه ۱ - اسلاید و تخته_ مقدمه_معرفی - ۱۴۰۵_۰۷_۰۱';
    assert.deepEqual(filesOf('جلسه ۱').sort(), [name + '.mp3', name + '.mp4', name + '.pdf'].sort());
    assert.deepEqual(filesOf('جلسه ۳'), ['جلسه ۳ - اشتراک صفحه - ۱۴۰۵_۰۷_۰۳.mp4']);
    assert.equal(probe(file('جلسه ۱')).kinds, 'aac+h264');
  });

  await noOthers();
});
