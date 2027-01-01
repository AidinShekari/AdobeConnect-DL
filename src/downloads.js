'use strict';

// The download queue. Each running job is converted in its own hidden window, which is closed afterwards.
const { app, BrowserWindow, powerSaveBlocker } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileName, uniqueFiles } = require('./rules');

const MAX_RUNNING = 2; // each conversion can need more than a gigabyte of memory
const WORKING = new Set(['running', 'saving']);
const ACTIVE = new Set(['queued', 'paused', 'signing-in', ...WORKING]);

class Downloads {
  /** @param {{ onChange: () => void, signIn: (url: string) => boolean }} options signIn starts a sign-in by itself, if it can */
  constructor({ onChange, signIn }) {
    this.jobs = [];
    this.onChange = onChange;
    this.signIn = signIn;
    this.nextId = 1;
    this.reserved = new Set(); // names promised to files that are still being written
  }

  /** Downloads that are not finished. A report about a class takes only seconds and never counts as one. */
  get active() { return this.jobs.filter((job) => job.kind !== 'report' && ACTIVE.has(job.state)); }

  list() {
    return this.jobs.filter((job) => job.kind !== 'report').map(({ id, url, title, kind, course, state, message, warnings, progress, timeline, files, size, signIn }) => ({
      id, url, title, kind, course, state, message, warnings, progress, timeline, size, signIn, names: files.map((file) => path.basename(file)),
    }));
  }

  /** The reports that were asked for, one for each class: { address: { id, state, message, signIn } }. */
  reports() {
    return Object.fromEntries(this.jobs.filter((job) => job.kind === 'report').map(({ url, id, state, message, signIn }) => [url, { id, state, message, signIn }]));
  }

  /** Writes a report about a class for the maker of the app. It waits for no download. */
  report({ url, title, course = '' }) {
    const before = this.jobs.find((job) => job.kind === 'report' && job.url === url);
    if (before && ACTIVE.has(before.state)) return;
    this.closeReport(url);
    const job = { id: this.nextId++, url, title, kind: 'report', course };
    this.jobs.push(job);
    this.enqueue(job);
  }
  closeReport(url) {
    const job = this.jobs.find((one) => one.kind === 'report' && one.url === url);
    if (!job) return;
    job.state = 'cancelled';
    this.stop(job);
    this.jobs = this.jobs.filter((one) => one !== job);
    this.onChange();
  }
  reportOf(url) { return this.jobs.find((job) => job.kind === 'report' && job.url === url && job.state === 'done')?.files[0]; }

  /** What a report says about the app itself. */
  factsFor(contents) {
    const report = this.jobs.find((job) => job.worker?.webContents === contents);
    const last = this.jobs.find((job) => job.kind !== 'report' && job.url === report?.url);
    return { version: app.getVersion(), system: `${process.platform} ${process.arch}، ${os.release()}`, log: last ? [`${last.kind}، ${last.state}`, ...last.log].map((line) => line.replaceAll(os.homedir(), '~')) : [] };
  }

  /** kind is "video" (with the slides next to it) or "sound". course, if known, is the folder it goes to. */
  add({ url, title, kind = 'video', course = '' }) {
    if (this.active.some((job) => job.url === url)) return;
    this.jobs.unshift({ id: this.nextId++, url, title, kind, course });
    this.enqueue(this.jobs[0]);
  }

  /** What is already in a course's folder. Gives a function that finds the newest files of one of its sessions. */
  saved(course) {
    const folder = this.folder(course);
    let names = [];
    try { names = fs.readdirSync(folder); } catch { /* nothing was saved there yet */ }
    const all = new Set(names);
    const find = (name, ending) => {
      let newest = null;
      for (let n = 0; n === 0 || all.has(`${name} (${n})${ending}`); n++) {
        const file = path.join(folder, name + (n ? ` (${n})` : '') + ending);
        if (all.has(path.basename(file)) && !this.reserved.has(file)) newest = file;
      }
      return newest;
    };
    return (title) => {
      const name = fileName(title);
      const [video, sound] = [find(name, '.mp4'), find(name, '.mp3')];
      const size = (file) => { try { return file ? fs.statSync(file).size : 0; } catch { return 0; } };
      return { video, sound, videoSize: size(video), soundSize: size(sound), pdf: Boolean(video) && all.has(path.basename(video, '.mp4') + '.pdf') };
    };
  }

  /**
   * Every file that was saved of one session: all copies, with their slides. taken holds the names of the other sessions
   * of the course, because «class (1)» can also be a session of its own. listed: false knows only what this run has saved.
   */
  filesOf({ url, title, course, taken = new Set(), listed = true }) {
    const own = this.jobs.filter((job) => job.url === url && job.state === 'done' && job.kind !== 'report').flatMap((job) => job.files);
    const folder = this.folder(course);
    const name = fileName(title);
    let names = [];
    try { if (listed) names = fs.readdirSync(folder); } catch { /* nothing was saved there yet */ }
    const found = names.filter((file) => {
      const [, copy = ''] = (file.startsWith(name) && /^( \(\d+\))?(\.mp4|\.mp3|\.pdf| - اسلاید \d+\.pdf| - فیلم(?: \d+)?\.mp4)$/.exec(file.slice(name.length))) || [null, null];
      return copy !== null && !(copy && taken.has(name + copy));
    });
    return [...new Set([...own, ...found.map((file) => path.join(folder, file))])].filter((file) => !this.reserved.has(file) && fs.existsSync(file));
  }

  /** The files of this session are gone, so its finished downloads say nothing any more. */
  forget(url) { this.jobs = this.jobs.filter((job) => job.url !== url || job.state !== 'done' || job.kind === 'report'); }

  /** The file of a download from this run of the app, also if its session is in no list. */
  fileOf(url) { return this.jobs.find((job) => job.url === url && job.state === 'done' && job.kind !== 'report')?.files[0]; }

  folder(course) { return course ? path.join(app.getPath('downloads'), fileName(course)) : app.getPath('downloads'); }

  /** entered: the recording server knows the user since a moment ago. What it still refuses is not asked for again. */
  enqueue(job, entered = false) {
    Object.assign(job, { entered, door: job.url, optional: false, state: 'queued', message: '', warnings: [], progress: null, timeline: null, files: [], size: 0, log: [], signIn: false });
    this.pump();
  }

  pump() {
    for (const job of this.jobs) if (job.kind === 'report' && job.state === 'queued') this.start(job);
    while (this.active.filter((job) => WORKING.has(job.state)).length < MAX_RUNNING) {
      const next = this.active.findLast((job) => job.state === 'queued');
      if (!next) break;
      if (next.worker) { // it was paused
        next.state = 'running';
        next.worker.webContents.send('converter:pause', false);
      } else {
        this.start(next);
      }
    }
    this.keepAwake();
    this.onChange();
  }

  /** The computer must not fall asleep in the middle of a long queue. The screen may go dark. */
  keepAwake() {
    const busy = this.active.some((job) => job.state !== 'paused');
    if (busy && this.blocker === undefined) this.blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!busy && this.blocker !== undefined) {
      powerSaveBlocker.stop(this.blocker);
      this.blocker = undefined;
    }
  }

  start(job) {
    job.state = 'running';
    job.worker = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload-converter.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const { webContents } = job.worker;
    webContents.on('will-navigate', (event) => event.preventDefault());
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    webContents.on('render-process-gone', () => this.fail(job, 'تبدیل متوقف شد؛ احتمالاً حافظهٔ دستگاه کافی نبود'));
    job.worker.loadURL('app://converter/converter.html?' + new URLSearchParams({ url: job.url, title: job.title, kind: job.kind, ...(job.entered ? { entered: '1' } : {}) }));
  }

  stop(job) {
    const { worker, saving } = job;
    job.worker = null;
    job.saving = null;
    this.drop(saving);
    if (worker && !worker.isDestroyed()) worker.destroy();
  }

  fail(job, message) {
    if (!ACTIVE.has(job.state)) return;
    job.log.push(message);
    Object.assign(job, { state: 'failed', message });
    this.stop(job);
    this.pump();
  }

  /** Downloads that stopped because this recording server does not know the user yet. */
  waitingFor(host) { return this.jobs.filter((job) => job.signIn && ['failed', 'signing-in'].includes(job.state) && new URL(job.url).host === host); }

  /** The automatic sign-in has ended without success: from here on the user decides. */
  askForSignIn(host) {
    for (const job of this.waitingFor(host)) {
      if (job.optional) { this.enqueue(job, true); continue; }
      Object.assign(job, { state: 'failed', message: `سرور ضبط (${host}) ورود جداگانه می‌خواهد، با همان نام کاربری و رمز پرتال. وارد آن شوید تا ${job.kind === 'report' ? 'گزارش خودش ساخته شود' : 'دانلود خودش ادامه پیدا کند'}.` });
    }
    this.onChange();
  }

  find(id) { return this.jobs.find((job) => job.id === id); }

  /** Holds a download and gives its place to the next one. What it has so far stays in its hidden window. */
  pause(id) {
    const job = this.find(id);
    if (!['queued', 'running'].includes(job?.state)) return;
    job.state = 'paused';
    job.worker?.webContents.send('converter:pause', true);
    this.pump();
  }

  resume(id) {
    const job = this.find(id);
    if (job?.state !== 'paused') return;
    job.state = 'queued';
    this.pump();
  }

  /** Stops a download, or takes one that has failed off the list. */
  cancel(id) {
    const job = this.find(id);
    if (!job || !(ACTIVE.has(job.state) || job.state === 'failed')) return;
    job.state = 'cancelled';
    this.stop(job);
    this.pump();
  }

  cancelAll() {
    for (const job of this.jobs.filter((one) => ACTIVE.has(one.state))) { job.state = 'cancelled'; this.stop(job); }
    this.keepAwake();
  }

  retry(id, entered = false) {
    const job = this.find(id);
    if (!job || (ACTIVE.has(job.state) && job.state !== 'signing-in')) return;
    if (job.state === 'failed' && job.worker) { // converted, but the file could not be written
      job.state = 'saving';
      job.worker.webContents.send('converter:save-again');
      this.onChange();
    } else {
      this.enqueue(job, entered);
    }
  }

  /** Messages from a converter page. */
  receive(contents, type, value) {
    const job = this.jobs.find((j) => j.worker?.webContents === contents);
    if (!job) return;
    if (type === 'log') job.log.push(String(value));
    else if (type === 'warning') job.warnings.push(String(value));
    else if (type === 'failed') this.fail(job, String(value));
    else if (type === 'sign-in') {
      const { host } = new URL(job.url);
      // The page that asked: usually the recording itself, otherwise something in it. Never one of another server.
      job.door = String(value?.door).startsWith(`https://${host}/`) ? value.door : job.url;
      job.optional = value?.optional === true; // it can be done without, if there is no sign-in
      job.log.push(`سرور ضبط (${host}) ورود جداگانه خواست`);
      Object.assign(job, { state: 'signing-in', signIn: true, message: `ورود به سرور ضبط (${host})` });
      this.stop(job);
      if (!this.signIn(job.door)) this.askForSignIn(host);
      this.pump();
    }
    else if (type === 'files') job.saving = { endings: value.map(String), items: [], targets: null, left: value.length };
    else if (type === 'timeline') { job.timeline = value; this.onChange(); }
    else if (type === 'progress') {
      const number = (n) => (Number.isFinite(n) ? Math.max(0, n) : null);
      // 100 only once the file is on the disk.
      const percent = number(value.percent) === null ? null : Math.min(99, value.percent);
      job.progress = { percent, left: number(value.left), stage: String(value.stage), got: number(value.got), size: number(value.size) };
      // Paused before its page was there to hear it.
      if (job.state === 'paused') contents.send('converter:pause', true);
      this.onChange();
    }
  }

  /** The converter page hands over its finished files as normal downloads named file-0, file-1, … */
  save(item, contents) {
    const job = this.jobs.find((j) => j.worker?.webContents === contents);
    const number = Number((/^file-(\d+)/.exec(item.getFilename()) || [])[1]);
    const saving = job?.saving;
    if (!(number < saving?.endings.length)) return item.cancel();
    try {
      if (!saving.targets) {
        const folder = this.folder(job.course);
        fs.mkdirSync(folder, { recursive: true });
        saving.targets = uniqueFiles(folder, fileName(job.title), saving.endings, (file) => this.reserved.has(file) || fs.existsSync(file));
        saving.targets.forEach((file) => this.reserved.add(file));
      }
    } catch {
      item.cancel();
      return this.saveFailed(job);
    }
    item.setSavePath(saving.targets[number]);
    saving.items.push(item);
    job.state = 'saving';
    this.onChange();
    item.once('done', (_event, result) => {
      this.reserved.delete(saving.targets[number]);
      if (job.saving !== saving) return; // cancelled, or another file of this class has failed
      if (result !== 'completed') return this.saveFailed(job);
      job.size += item.getReceivedBytes();
      if (--saving.left) return;
      job.saving = null;
      Object.assign(job, { state: 'done', files: saving.targets });
      this.stop(job); // frees the memory of the conversion
      this.pump();
    });
  }

  /** Files of one class are kept together or not at all. The targets were free names, so only our own files go. */
  drop(saving) {
    saving?.items.forEach((item) => item.cancel());
    saving?.targets?.forEach((file) => {
      this.reserved.delete(file);
      fs.rmSync(file, { force: true });
    });
  }

  saveFailed(job) {
    const { saving } = job;
    job.saving = null;
    this.drop(saving);
    // The worker stays open, so trying again does not repeat the conversion.
    Object.assign(job, { state: 'failed', size: 0, message: 'فایل ذخیره نشد؛ فضای خالی دیسک و پوشهٔ دانلودها را بررسی کنید' });
    this.pump();
  }
}

module.exports = { Downloads };
