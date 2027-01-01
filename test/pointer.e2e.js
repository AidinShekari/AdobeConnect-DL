'use strict';
// What the teacher points at: recorded apart from the picture, in percent of the teacher's view.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');
const { pixel, near } = require('./media');

// A video keeps colours at half the size, so what is around something this small shines through a little, on each system differently.
// What it must not be mistaken for is 200 and more away.
const mark = (actual, wanted, message) => near(actual, wanted, message, 60);

suite('pointer', async ({ start, check, noOthers, server, downloads }) => {
  server.control.pointer = true;
  const started = await start();
  const { open, session, state, choose } = started;
  const file = (text) => { const folder = path.join(downloads, 'هندسه'); return path.join(folder, fs.readdirSync(folder).find((name) => name.startsWith(text) && name.endsWith('.mp4'))); };
  const RED = [229, 20, 46], WHITE = [255, 255, 255], GREEN = [0, 255, 0], BLUE = [0, 0, 255], DARK_GREEN = [0, 128, 0];
  await started.enter();
  await open('هندسه');

  await check('the pointer is where it was on slides, a PDF and a whiteboard', async () => {
    await session('نشانگر استاد').locator('.get').click();
    await state('نشانگر استاد', 'done', 60000);
    const f = file('نشانگر استاد');
    near(pixel(f, 1, 640, 360), GREEN, 'nothing in the middle before the teacher takes it');
    mark(pixel(f, 3, 319, 539), RED, 'a quarter from the left, three quarters down');
    mark(pixel(f, 3, 319, 532), WHITE, 'its white edge');
    near(pixel(f, 3, 319, 520), GREEN, 'the slide beside it');
    near(pixel(f, 5, 319, 539), GREEN, 'it has left that place');
    mark(pixel(f, 5, 959, 539), RED, 'and is where it was moved to');
    near(pixel(f, 6.5, 959, 539), BLUE, 'the next slide, before it is moved');
    mark(pixel(f, 7.5, 639, 359), RED, 'the middle counts too once it was moved there');
    near(pixel(f, 8.5, 639, 359), BLUE, 'the teacher has put it away');
    mark(pixel(f, 11, 639, 109), RED, 'PDF: a tenth of the view is 15 percent of the page');
    near(pixel(f, 12.5, 639, 109), DARK_GREEN, 'PDF: it is on the other page now');
    mark(pixel(f, 15, 639, 401), RED, 'PDF: a view that starts in the middle of a page');
    near(pixel(f, 15.8, 639, 401), BLUE, 'PDF: the teacher has turned the page, and the video shows it upright');
    mark(pixel(f, 18, 351, 215), RED, 'the whiteboard of 800 by 600 in the middle of the picture');
  });
  await check('the mouse is where it was on a shared screen, alone and beside a camera', async () => {
    await session('ماوس استاد').locator('.get').click();
    await state('ماوس استاد', 'done', 60000);
    const f = file('ماوس استاد');
    const YELLOW = [255, 255, 0], INK = [17, 24, 39];
    const inside = [8, 17]; // from the tip of the arrow to its middle
    const at = (x, y) => [x + inside[0], y + inside[1]];
    near(pixel(f, 3.2, ...at(400, 225)), YELLOW, 'before the mouse is moved');
    mark(pixel(f, 4, ...at(400, 225)), INK, 'a screen of 640 by 360 in a video of 1600 by 900');
    near(pixel(f, 4, 380, 225), YELLOW, 'nothing beside it');
    near(pixel(f, 5, ...at(400, 225)), YELLOW, 'it has left that place');
    mark(pixel(f, 5, ...at(800, 450)), INK, 'and is where it was moved to');
    mark(pixel(f, 6.9, 960 + 7, 90 + 180 + 13), INK, 'beside a camera, where it was before');
    mark(pixel(f, 7.7, 960 + 7, 90 + 540 + 13), INK, 'and after it was moved');
    near(pixel(f, 7.7, 960 + 7, 90 + 180 + 13), YELLOW, 'only there');
    near(pixel(f, 10, 960 + 7, 90 + 540 + 13), [0, 0, 255], 'not on the slide after it');
  });
  await check('a report holds both, to see where they were', async () => {
    await choose(session('ماوس استاد').locator('.more'), 'ذخیرهٔ گزارش جلسه');
    const folder = path.join(downloads, 'هندسه');
    const name = await until('report', () => fs.readdirSync(folder).find((one) => one.startsWith('ماوس استاد') && one.endsWith('گزارش.txt')), 20000);
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    assert.match(text, /3\.500 handleRecordingCursorDataMessage \{"btn":false,"cursor":1,"windowInteractable":true,"x":320,"y":180\}/);
    assert.ok(text.includes('screenshare_18_4 640×360، اندازهٔ صفحه 1280×720، دورترین نقطه 960،540'));
  });
  await noOthers();
});
