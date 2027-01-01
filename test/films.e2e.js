'use strict';
// A recording that is open to everyone, with films in it that are not. So was the first real class with a film.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite, until } = require('./harness');
const { FILM_NAME } = require('./fixture-server');

suite('films', async ({ start, check, noOthers, server, downloads }) => {
  Object.assign(server.control, { films: true, open: true });
  const started = await start();
  const { ui, app, session, open, state } = started;
  const folder = path.join(downloads, 'رئولوژی');
  const saved = (text) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.startsWith(text)).sort();
  const signIns = () => server.requests.filter((r) => r.pathname === '/system/login' && r.method === 'POST').length;
  const details = async (text) => (await session(text).locator('.lines p').allTextContents()).join(' ').replace(/[\u2068\u2069]/g, '');
  await started.enter();
  await open('رئولوژی');

  await check('the film is the only thing that needs a sign-in: it is done by itself, and the film is saved', async () => {
    const shown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length);
    await session('فقط فیلم').locator('.get').click();
    await state('فقط فیلم', 'done', 12000); // it does not wait until the film behind the sign-in has been played
    assert.equal(await shown(), 1);
    assert.equal(signIns(), 1);
    assert.ok(fs.readFileSync(path.join(folder, saved('فقط فیلم')[0])).equals(server.files[`/pfilm1html/output/${encodeURIComponent(FILM_NAME)}`]));
    await until('window closed', async () => await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length) === 1);
  });
  await check('a large film at many addresses is only looked at: the connections are free again for what comes next', async () => {
    const film = server.files[`/pfilm1html/output/${encodeURIComponent(FILM_NAME)}`];
    const rest = Buffer.alloc(40_000_000); // a box that players skip
    rest.writeUInt32BE(rest.length, 0);
    rest.write('free', 4, 'latin1');
    const large = Buffer.concat([film, rest]);
    for (const folder_ of ['pfilm1html', 'pfilm1reg']) for (const start_ of ['', '/_a7']) server.files[`${start_}/${folder_}/output/${encodeURIComponent(FILM_NAME)}`] = large;
    server.files['/pfilm1reg/'] = large;
    for (const _time of [1, 2]) { // a browser has six connections to a server
      await started.choose(session('فقط فیلم').locator('.more'), 'ذخیرهٔ گزارش جلسه');
      await until('report', async () => await session('فقط فیلم').locator('.lines .report').count() && /ذخیره شد/.test(await session('فقط فیلم').locator('.lines .report').textContent()), 15000);
      await session('فقط فیلم').locator('.lines .close').click();
    }
    const reports = saved('فقط فیلم').filter((name) => name.endsWith('.txt')).map((name) => fs.readFileSync(path.join(folder, name), 'utf8'));
    assert.equal(reports.length, 2, 'the second one gets a name of its own');
    for (const text of reports) assert.equal(text.match(/ftyp/g)?.length, 6, 'every address has answered');
    await started.choose(session('فقط فیلم').locator('.more'), 'دانلود فقط صدا');
    await state('فقط فیلم', 'done', 20000);
    assert.ok(saved('فقط فیلم').some((name) => name.endsWith('.mp3')));
  });
  const signInWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('/pfilm') && w.isVisible()));
  await check('a film that stays closed after the sign-in: the user is asked, and without an answer the class is saved without it', async () => {
    server.control.locked = true;
    const before = signIns();
    await session('فیلم کنار درس').locator('.get').click();
    await until('the sign-in page is shown', signInWindow);
    assert.ok(signIns() - before <= 1, 'the password is sent once, as the university locks accounts');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/pfilm')).close());
    await state('فیلم کنار درس', 'done', 60000);
    assert.deepEqual(saved('فیلم کنار درس').map((name) => path.extname(name)), ['.mp4', '.pdf']);
    assert.match(await ui.evaluate(() => state.jobs.find((one) => one.title.includes('فیلم کنار درس')).warnings.join()), /part\.mp4.*گرفته نشد/);
  });
  await check('a class that is only such a film waits for a sign-in by the user', async () => {
    const before = signIns();
    await session('فیلم گم‌شده').locator('.get').click();
    await state('فیلم گم‌شده', 'sign-in', 20000);
    assert.match(await details('فیلم گم‌شده'), /ورود جداگانه/);
    assert.equal(signIns(), before, 'the password was not accepted before, so it is not sent again');
    assert.deepEqual(saved('فیلم گم‌شده'), []);
  });
  await noOthers();
});
