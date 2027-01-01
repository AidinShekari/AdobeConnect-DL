const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const run = (command, value) => window.shellApp.run(command, value);

/** Persian digits, except inside Latin names such as MP4 or CH-03.pdf. */
const toFa = (text) => String(text).replace(/(?<![A-Za-z][\w.-]*)\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const number = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
const clock = (seconds) => {
  const s = Math.round(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  return toFa((parts[0] ? parts : parts.slice(1)).map((n) => String(n).padStart(2, '0')).join(':'));
};
const size = (bytes) => number.format(bytes < 10485760 ? Math.max(0.1, bytes / 1048576) : Math.round(bytes / 1048576));

let state = null;
let tab = 'classes';
let filter = 'all';
let term = ''; // the semester the user has chosen; without a choice it is the latest one
let shownTerm = '';
let seenOpened = 0;
let chosen = false; // has a course been opened, by the user or for them?
const openCourses = new Set();
const openDetails = new Map(); // address of a session → "details" or "log"
let picked = null; // addresses of the sessions chosen for deleting, while the user is choosing
let seenSignIns = new Set(); // downloads whose need for a sign-in has been shown

// ---- small helpers ----

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}
const button = (className, text, onClick) => {
  const el = make('button', className, text);
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
};
const SVG = 'http://www.w3.org/2000/svg';
function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
/** Sets a text only if it has changed: a selection in it survives, and a screen reader is not told again. */
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** Keeps one element per item, so focus, scrolling and open details survive an update. */
function syncList(list, items, key, create, update) {
  const old = new Map([...list.children].map((el) => [el.dataset.key, el]));
  const focused = list.contains(document.activeElement);
  items.forEach((item, index) => {
    const id = String(key(item));
    let el = old.get(id);
    if (!el) {
      el = create(item);
      el.dataset.key = id;
    }
    old.delete(id);
    if (list.children[index] !== el) list.insertBefore(el, list.children[index] || null);
    update(el, item);
  });
  for (const el of old.values()) el.remove();
  return focused && !list.contains(document.activeElement); // the element with the focus is gone
}

// ---- tooltips: every button that is only an icon names itself ----

const tooltip = make('div', 'tooltip');
tooltip.hidden = true;
tooltip.setAttribute('aria-hidden', 'true'); // the same words are the button's aria-label
document.body.append(tooltip);
let tipTimer;
let tipOwner = null;
let tipClosed = 0;
function showTip(el) {
  tipOwner = el;
  tooltip.textContent = el.dataset.tip;
  tooltip.hidden = false;
  const at = el.getBoundingClientRect();
  const { width, height } = tooltip.getBoundingClientRect();
  const below = at.top - height - 6 < 0; // above, where it does not cover the number of the progress bar
  tooltip.style.left = `${Math.min(innerWidth - width - 8, Math.max(8, at.left + at.width / 2 - width / 2))}px`;
  tooltip.style.top = `${below ? at.bottom + 6 : at.top - height - 6}px`;
  tooltip.dataset.placement = below ? 'bottom' : 'top';
  tooltip.dataset.entering = 'true';
}
function hideTip() {
  clearTimeout(tipTimer);
  if (!tipOwner) return;
  tipOwner = null;
  tipClosed = Date.now();
  tooltip.hidden = true;
}
document.addEventListener('pointerover', (event) => {
  const el = event.target.closest('[data-tip]');
  if (el === tipOwner) return;
  hideTip();
  if (el) tipTimer = setTimeout(showTip, Date.now() - tipClosed < 300 ? 0 : 400, el);
});
document.addEventListener('focusin', (event) => {
  hideTip();
  const el = event.target.closest('[data-tip]');
  if (el?.matches(':focus-visible')) showTip(el);
});
for (const name of ['focusout', 'pointerdown', 'scroll', 'keydown']) document.addEventListener(name, hideTip, true);

function setTip(el, text) {
  el.dataset.tip = text;
  el.setAttribute('aria-label', text);
}
$$('[data-tip]').forEach((el) => setTip(el, el.dataset.tip));

// ---- the menu ----

const popover = make('div', 'popover');
popover.popover = 'auto';
const menu = make('div', 'menu');
menu.setAttribute('role', 'menu');
popover.append(menu);
document.body.append(popover);
let menuOwner = null;

/**
 * entries: { icon, text, note, run, danger, chosen, checked }, or null for a line between two groups.
 * chosen: true or false where one of several holds. checked: true or false for something that is on or off.
 */
function openMenu(owner, entries) {
  menuOwner = owner;
  menu.replaceChildren(...entries.map((entry) => {
    if (!entry) return make('hr');
    const el = button('menu-item' + (entry.danger ? ' menu-item--danger' : ''), null, () => {
      popover.hidePopover();
      entry.run();
    });
    const on = entry.chosen ?? entry.checked;
    el.setAttribute('role', on === undefined ? 'menuitem' : entry.chosen === undefined ? 'menuitemcheckbox' : 'menuitemradio');
    el.tabIndex = -1;
    el.append(icon(entry.icon), make('span', '', entry.text));
    if (entry.note) el.append(make('span', 'menu-note', entry.note));
    if (on !== undefined) el.setAttribute('aria-checked', String(on));
    if (on) {
      const check = icon('check');
      check.classList.add('check');
      el.append(check);
    }
    return el;
  }));
  popover.showPopover();
  const at = owner.getBoundingClientRect();
  const { width, height } = popover.getBoundingClientRect();
  popover.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.left))}px`;
  popover.style.top = `${at.bottom + 4 + height < innerHeight ? at.bottom + 4 : Math.max(8, at.top - height - 4)}px`;
  ($('[role="menuitemradio"][aria-checked="true"]', menu) || $('.menu-item', menu)).focus();
}
popover.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  menuOwner?.setAttribute('aria-expanded', String(open));
  if (!open && (!document.activeElement || document.activeElement === document.body)) menuOwner?.focus();
});
menu.addEventListener('keydown', (event) => {
  const items = $$('.menu-item', menu);
  const now = items.indexOf(document.activeElement);
  const next = { ArrowDown: (now + 1) % items.length, ArrowUp: (now - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
  if (event.key === 'Tab') popover.hidePopover();
  if (next === undefined) return;
  event.preventDefault();
  items[next].focus();
});
function menuButton(el, entries) {
  el.setAttribute('aria-haspopup', 'menu');
  el.setAttribute('aria-expanded', 'false');
  el.addEventListener('click', () => openMenu(el, entries()));
}

// ---- the class timeline ----

function drawStrip(strip, timeline) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 1000 28');
  svg.setAttribute('preserveAspectRatio', 'none');
  // Time runs from right to left, like the text around it.
  const bar = (kind, from, to, y, height) => {
    const rect = document.createElementNS(SVG, 'rect');
    const width = Math.max(1.5, (to - from) * 1000 - 2);
    Object.entries({ class: kind, x: 1000 - from * 1000 - width, y, width, height, rx: 1 }).forEach(([k, v]) => rect.setAttribute(k, v));
    svg.append(rect);
  };
  const { duration, slides, pen, audio, screen } = timeline;
  slides.forEach(([from, to]) => bar('slide', from / duration, to / duration, 0, 18));
  screen.forEach(([from, to]) => bar('screen', from / duration, to / duration, 0, 18));
  pen.forEach((slot) => bar('pen', slot / 200, (slot + 1) / 200, 12, 6));
  audio.forEach(([from, to]) => bar('audio', from / duration, to / duration, 22, 4));
  strip.replaceChildren(svg);
}

// What is known about a saved video, kept for the next start of the app: { address: { timeline, warnings } }.
const notes = (() => { try { return JSON.parse(localStorage.getItem('notes')) || {}; } catch { return {}; } })();
function keepNotes() {
  let changed = false;
  for (const job of state.jobs) {
    if (job.state !== 'done' || job.kind !== 'video' || !job.timeline || notes[job.url]?.id === job.id) continue;
    if (state.jobs.some((other) => other.url === job.url && other.kind === 'video' && other.state === 'done' && other.id > job.id)) continue;
    notes[job.url] = { id: job.id, timeline: job.timeline, warnings: job.warnings };
    changed = true;
  }
  if (changed) localStorage.setItem('notes', JSON.stringify(notes));
}
for (const note of Object.values(notes)) delete note.id; // numbers of an earlier run mean nothing now

// ---- which screen ----

function currentView() {
  if (!state || (state.mode === 'start' && !state.error) || (state.signingIn && !state.login)) return 'start';
  if (state.error && state.mode !== 'main') return 'problem';
  if (state.mode !== 'login') return state.mode;
  if (!state.login) return 'login'; // still looking at the page
  return state.login.found && state.plainLogin ? 'login' : 'step';
}

let sentSlot = '';
/** Tells the app where the university page goes. It is drawn over this page, so it only ever gets an empty box. */
function placeSite() {
  const view = document.body.dataset.view;
  const waiting = view === 'login' && !state?.login;
  const slot = waiting || $('#new-version').open ? null : $$('.slot').find((el) => el.offsetParent && el.offsetHeight);
  const box = slot?.getBoundingClientRect();
  const value = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
  if (JSON.stringify(value) === sentSlot) return;
  sentSlot = JSON.stringify(value);
  window.shellApp.setSlot(value);
}
const watcher = new ResizeObserver(placeSite);
$$('.slot').forEach((slot) => watcher.observe(slot));
window.addEventListener('resize', placeSite);

function openTab(name) {
  if (tab === name) return;
  tab = name;
  render();
}

// ---- what a session is doing ----

const ACTIVE = ['queued', 'paused', 'signing-in', 'running', 'saving'];

/** The download to show for a session: the one that is under way, or the last one if it failed. */
function jobOf(item) {
  const jobs = state.jobs.filter((job) => job.url === item.url);
  return jobs.find((job) => ACTIVE.includes(job.state)) || (jobs[0]?.state === 'failed' ? jobs[0] : null);
}
/** none, saved, sound (only the sound is saved), failed, sign-in, or the state of the download under way. */
function statusOf(item) {
  const job = jobOf(item);
  if (job) return job.state === 'failed' && job.signIn ? 'sign-in' : job.state;
  return item.saved?.video ? 'saved' : item.saved?.sound ? 'sound' : 'none';
}
const FILTERS = {
  all: ['همه', () => true],
  active: ['در حال دانلود', (item) => ACTIVE.includes(statusOf(item))],
  saved: ['ذخیره‌شده', (item) => Boolean(item.saved?.video || item.saved?.sound)],
  failed: ['ناموفق', (item) => ['failed', 'sign-in'].includes(statusOf(item))],
};

/** Can the saved files of this session be deleted now? */
const canPick = (item) => FILTERS.saved[1](item) && !ACTIVE.includes(statusOf(item));

function stageOf(job) {
  const { stage, got, size: whole } = job.progress || {};
  switch (job.state) {
    case 'queued': return 'در صف';
    case 'paused': return 'مکث';
    case 'signing-in': return 'در حال ورود';
    case 'saving': return 'در حال ذخیره';
    default:
      if (stage === 'download') return whole ? `دانلود، ${size(got)} از ${size(whole)} مگابایت` : 'دانلود';
      if (stage === 'build') return job.kind === 'sound' ? 'ساخت فایل صوتی' : 'ساخت ویدیو';
      return 'در حال شروع';
  }
}
function timeLeft(seconds) {
  if (seconds < 10) return 'چند ثانیه مانده';
  if (seconds < 55) return `حدود ${number.format(Math.ceil(seconds / 10) * 10)} ثانیه مانده`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `حدود ${number.format(minutes)} دقیقه مانده`;
  return `حدود ${number.format(Math.floor(minutes / 60))} ساعت${minutes % 60 ? ` و ${number.format(minutes % 60)} دقیقه` : ''} مانده`;
}

/** Less than half of the class was recorded with sound, and several minutes of it are missing. */
const isPartial = ({ whole, sound }) => whole - sound > 120 && sound < whole / 2;

function toggleDetails(item, what) {
  openDetails.get(item.url) === what ? openDetails.delete(item.url) : openDetails.set(item.url, what);
  render();
}

/** Small facts under the title: { key, text, tone, icon, run }. With run it is a button that opens the details. */
function chipsOf(item, status, job) {
  const minutes = toFa(item.minutes || '');
  const chips = [];
  if (status === 'sign-in') chips.push({ key: 'state', text: `ورود به ${new URL(item.url).host}`, tone: 'warning', icon: 'lock' });
  else if (status === 'failed') chips.push({ key: 'state', text: 'ناموفق', tone: 'danger', icon: 'alert' });
  else if (job) chips.push({ key: 'state', text: stageOf(job), tone: status === 'paused' ? 'warning' : status === 'queued' ? 'default' : 'accent' });
  if (job && job.kind === 'sound') chips.push({ key: 'kind', text: 'فقط صدا', tone: 'default' });
  if (item.saved?.video) {
    chips.push({ key: 'video', text: `${size(item.saved.videoSize)} مگابایت`, tone: 'success', icon: 'check', label: 'ذخیره شد' });
    if (item.saved.pdf) chips.push({ key: 'pdf', text: 'PDF', tone: 'default' });
  }
  if (item.saved?.sound) chips.push({ key: 'sound', text: `صدا، ${size(item.saved.soundSize)} مگابایت`, tone: 'success', icon: 'check', label: 'ذخیره شد' });
  const note = item.saved?.video ? notes[item.url] : null;
  const open = () => toggleDetails(item, 'details');
  if (note && isPartial(note.timeline)) {
    chips.push({ key: 'partial', text: `ضبط ناقص، صدا ${clock(note.timeline.sound)} از ${clock(note.timeline.whole)}`, tone: 'warning', icon: 'alert', run: open });
  }
  if (note?.warnings.length) chips.push({ key: 'notes', text: `${number.format(note.warnings.length)} نکته`, tone: 'default', icon: 'info', run: open });
  if (item.closed && status === 'none' && !termClosed) chips.push({ key: 'closed', text: 'بدون لینک ضبط', tone: 'default' });
  if (item.date) chips.push({ key: 'date', text: toFa(item.date), tone: 'default' });
  if (/^[\d۰-۹]+$/.test(item.minutes || '')) chips.push({ key: 'minutes', text: `${minutes} دقیقه`, tone: 'default' });
  return chips;
}
function createChip(chip) {
  const el = chip.run ? button('', null, () => el.run()) : make('span');
  if (chip.icon) el.append(icon(chip.icon));
  if (chip.label) el.append(make('span', 'sr-only', chip.label));
  el.append(make('bdi'));
  return el;
}
function updateChip(el, chip) {
  el.className = `chip chip--soft chip--${chip.tone}${chip.run ? ' chip--button' : ''}`;
  el.run = chip.run;
  setText($('bdi', el), chip.text);
}

/** The buttons of a session. The first one is what most people want next. */
function actionsOf(item, status, job) {
  if (item.closed && status === 'none') return [];
  const get = { key: 'get', icon: 'download', tip: 'دانلود', run: () => run('download', item.url), main: true };
  switch (status) {
    case 'none': return [
      { key: 'play', icon: 'online', tip: 'پخش آنلاین', run: () => run('play', item.url) },
      { key: 'sound', icon: 'sound', tip: 'دانلود فقط صدا', run: () => run('download-sound', item.url) }, get];
    case 'saved':
    case 'sound': return [
      { key: 'show', icon: 'folder', tip: 'نمایش در پوشه', run: () => run('show', item.url) },
      { key: 'open', icon: 'play', tip: status === 'saved' ? 'پخش ویدیو' : 'پخش صدا', run: () => run('open-file', item.url), main: status === 'saved' },
      ...(status === 'sound' && !item.closed ? [{ ...get, tip: 'دانلود ویدیو' }] : [])];
    case 'failed': return [
      { key: 'cancel', icon: 'close', tip: 'برداشتن از فهرست', run: () => run('cancel', job.id) },
      { key: 'retry', icon: 'retry', tip: 'تلاش دوباره', run: () => run('retry', job.id), main: true }];
    case 'sign-in': return [
      { key: 'cancel', icon: 'close', tip: 'لغو', run: () => run('cancel', job.id) },
      { key: 'server', icon: 'enter', tip: 'ورود به سرور ضبط', run: () => run('server-sign-in', job.id), primary: true }];
    case 'saving': return [];
    default: return [
      { key: 'cancel', icon: 'close', tip: 'لغو', run: () => run('cancel', job.id) },
      ...(status === 'paused' ? [{ key: 'resume', icon: 'play', tip: 'ادامه', run: () => run('resume', job.id), main: true }] : []),
      ...(['queued', 'running'].includes(status) ? [{ key: 'pause', icon: 'pause', tip: 'مکث', run: () => run('pause', job.id), main: true }] : [])];
  }
}
function createAction(action) {
  const el = button('', null, () => el.run());
  el.append(icon(action.icon));
  return el;
}
function updateAction(el, action) {
  el.className = `button button--icon-only button--sm ${action.key} ${action.primary ? 'button--primary' : action.main ? 'button--tertiary' : 'button--ghost button--quiet'}`;
  el.run = action.run;
  if (el.dataset.tip !== action.tip) setTip(el, action.tip);
}

/** What the "more" menu of a session has beyond its buttons. */
function menuOf(item) {
  const status = statusOf(item);
  const active = ACTIVE.includes(status);
  const job = state.jobs.find((one) => one.url === item.url && one.state !== 'queued');
  const again = !active && status !== 'none' && !item.closed;
  return [
    ...(again && item.saved?.video ? [{ icon: 'download', text: 'دانلود دوباره', run: () => run('download', item.url) }] : []),
    ...(again ? [{ icon: 'sound', text: 'دانلود فقط صدا', run: () => run('download-sound', item.url) }] : []),
    ...(status !== 'none' && !item.closed ? [{ icon: 'online', text: 'پخش آنلاین', run: () => run('play', item.url) }] : []),
    ...(item.saved?.video && notes[item.url] ? [{ icon: 'time', text: 'نمای زمان کلاس', run: () => toggleDetails(item, 'details') }] : []),
    ...(job ? [{ icon: 'log', text: 'گزارش دانلود', run: () => toggleDetails(item, 'log') }] : []),
    ...(!item.closed ? [{ icon: 'flag', text: 'ذخیرهٔ گزارش جلسه', run: () => run('report', item.url) }] : []),
    ...(canPick(item) ? [null, { icon: 'trash', text: 'حذف از این دستگاه', run: () => run('delete', { urls: [item.url] }), danger: true }] : []),
  ];
}

/**
 * Lines under a session: why its download failed, and the report about it for the maker of the app, which is only saved
 * here. Sending it is up to the user.
 */
function linesOf(item, job) {
  const report = state.reports[item.url];
  const again = { key: 'report', icon: 'flag', tip: 'ذخیرهٔ گزارش جلسه', run: () => run('report', item.url) };
  const close = { key: 'close', icon: 'close', tip: 'بستن', run: () => run('report-close', item.url) };
  const lines = [];
  if (job?.state === 'failed') lines.push({ key: 'reason', text: toFa(job.message), actions: report || job.signIn || item.closed ? [] : [again] });
  if (report?.state === 'done') {
    lines.push({ key: 'report', text: 'گزارش ذخیره شد. فایلش را در تلگرام برای سازنده بفرستید.', actions: [
      { key: 'folder', icon: 'folder', tip: 'نمایش گزارش در پوشه', run: () => run('report-show', item.url) },
      { key: 'send', icon: 'send', tip: 'تلگرام سازنده', run: () => run('contact') }, close] });
  } else if (report?.state === 'failed') {
    lines.push({ key: 'report', text: `گزارش ساخته نشد. ${toFa(report.message)}`, actions: [
      report.signIn ? { key: 'server', icon: 'enter', tip: 'ورود به سرور ضبط', run: () => run('server-sign-in', report.id) } : { ...again, icon: 'retry', tip: 'تلاش دوباره' }, close] });
  } else if (report) lines.push({ key: 'report', text: 'در حال ساخت گزارش…', actions: [] });
  return lines;
}
function createLine(line) {
  const el = make('div');
  const text = make('p', line.key);
  text.setAttribute('role', 'status');
  el.append(text, make('div', 'actions'));
  return el;
}
function updateLine(el, line) {
  setText($('p', el), line.text);
  if (syncList($('.actions', el), line.actions, (action) => action.key, createAction, updateAction)) $('.actions', el).lastElementChild?.focus();
}

// ---- choosing several sessions ----

/** checked: true, false or "mixed". */
function setCheck(el, checked) { el.setAttribute('aria-checked', String(checked)); }
function checkbox(label, onClick) {
  const el = button('checkbox checkbox--secondary', null, onClick); // secondary: grey, to be seen on a white card
  el.setAttribute('role', 'checkbox');
  el.setAttribute('aria-label', label);
  const control = make('span', 'checkbox__control');
  control.append(icon('check'));
  el.append(control);
  return el;
}
/** All of them, or none if all of them are chosen already. */
function pickAll(items) {
  const all = items.every((item) => picked.has(item.url));
  for (const { url } of items) all ? picked.delete(url) : picked.add(url);
  render();
}
const checkOf = (items) => {
  const count = items.filter((item) => picked.has(item.url)).length;
  return count === 0 ? false : count === items.length || 'mixed';
};
function setPicking(on) {
  if (Boolean(picked) === on) return;
  picked = on ? new Set() : null;
  render();
  $(on ? '#pick-end' : '#pick').focus();
}

// ---- rows ----

function createSession(item) {
  const row = make('li', 'session');
  const line = make('div', 'session__line');
  const about = make('div', 'about');
  about.append(make('bdi', 'title'), make('div', 'chips'));
  const more = button('button button--icon-only button--sm button--ghost button--quiet more', null, () => {});
  more.append(icon('more'));
  setTip(more, 'بیشتر');
  menuButton(more, () => menuOf(row.item));
  const actions = make('div', 'actions');
  const own = make('div', 'actions own');
  actions.append(more, own); // the main button of every session is the last one, so they stand in one column
  const check = checkbox('انتخاب ' + item.name, () => {});
  line.append(check, about, actions);
  line.addEventListener('click', () => { // the whole row is the box
    if (picked) pickAll([row.item]);
  });

  const bar = make('div', 'progress-bar progress-bar--sm');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'پیشرفت دانلود ' + item.name);
  const track = make('div', 'progress-bar__track');
  track.append(make('div', 'progress-bar__fill'));
  const label = make('span');
  label.dataset.slot = 'label';
  bar.append(track, label, make('span', 'progress-bar__output'));

  const details = make('div', 'details');
  const strip = make('div', 'strip');
  const times = make('div', 'strip__times');
  times.append(make('span'), make('span'));
  details.append(strip, times, make('p', 'facts'), make('ul', 'warnings'), make('pre', 'log'));
  row.append(line, bar, make('div', 'lines'), details);
  return row;
}

function updateSession(row, item) {
  row.item = item;
  const status = statusOf(item);
  const job = jobOf(item);
  row.dataset.status = status;
  setCheck($('.checkbox', row), Boolean(picked?.has(item.url)));
  const title = $('.title', row);
  setText(title, item.name);
  title.title = item.name;
  syncList($('.chips', row), chipsOf(item, status, job), (chip) => chip.key + (chip.icon || ''), createChip, updateChip);
  const own = $('.own', row);
  if (syncList(own, actionsOf(item, status, job), (action) => action.key, createAction, updateAction)) (own.lastElementChild || $('.more', row)).focus();
  $('.more', row).hidden = !menuOf(item).length;

  const bar = $('.progress-bar', row);
  bar.hidden = !ACTIVE.includes(status) || status === 'queued';
  if (!bar.hidden) {
    const { percent = null, left = null } = job.progress || {};
    const shown = status === 'saving' ? 100 : percent === null ? null : Math.floor(percent);
    // Without a number HeroUI's bar runs back and forth. The number and the width are always the same.
    shown === null ? bar.removeAttribute('aria-valuenow') : bar.setAttribute('aria-valuenow', String(shown));
    $('.progress-bar__fill', bar).style.width = shown === null ? '' : `${shown}%`;
    bar.toggleAttribute('data-paused', status === 'paused');
    setText($('.progress-bar__output', bar), shown === null ? '' : `${number.format(shown)}٪`);
    setText($('[data-slot="label"]', bar), status === 'running' && left !== null && shown !== null ? timeLeft(left) : '');
  }

  syncList($('.lines', row), linesOf(item, job), (one) => one.key, createLine, updateLine);
  updateDetails(row, item);
}

function updateDetails(row, item) {
  const what = openDetails.get(item.url);
  const note = item.saved?.video ? notes[item.url] : null;
  const job = state.jobs.find((one) => one.url === item.url && one.state !== 'queued');
  const details = $('.details', row);
  const showNote = what === 'details' && note;
  const showLog = what === 'log' && job;
  details.hidden = !showNote && !showLog;
  for (const name of ['.strip', '.strip__times', '.facts', '.warnings']) $(name, details).hidden = !showNote;
  $('.log', details).hidden = !showLog;
  $$('.chip--button', row).forEach((el) => el.setAttribute('aria-expanded', String(Boolean(showNote))));
  if (showNote) {
    const { timeline } = note;
    const strip = $('.strip', details);
    if (strip.drawn !== timeline) {
      strip.drawn = timeline;
      drawStrip(strip, timeline);
    }
    const [from, to] = $('.strip__times', details).children;
    setText(from, clock(0));
    setText(to, clock(timeline.duration));
    const facts = [`طول ویدیو ${clock(timeline.duration)}`];
    if (timeline.slideCount > 1) facts.push(`${number.format(timeline.slideCount)} اسلاید`);
    if (timeline.camera >= 1) facts.push(`وب‌کم ${clock(timeline.camera)}`);
    if (timeline.strokes) facts.push(`${number.format(timeline.strokes)} خط قلم`);
    if (timeline.cut > 1) facts.push(`${clock(timeline.cut)} بخش خالی از ابتدا و انتها بریده شد`);
    setText($('.facts', details), facts.join('، '));
    const list = [...(isPartial(timeline) ? [`این جلسه روی سرور ناقص ضبط شده است: از ${clock(timeline.whole)} فقط ${clock(timeline.sound)} صدا دارد`] : []), ...note.warnings];
    syncList($('.warnings', details), list, (text) => text, (text) => make('li', '', toFa(text)), () => {});
    $('.warnings', details).hidden = !list.length;
  }
  if (showLog) run('log', job.id).then((text) => setText($('.log', details), text));
}

function createCourse(course) {
  const row = make('li', 'card card--default course');
  const line = make('div', 'course__line');
  const toggle = button('toggle', null, () => {
    openCourses.has(course.id) ? openCourses.delete(course.id) : openCourses.add(course.id);
    chosen = true;
    render();
  });
  toggle.append(icon('open'), make('bdi', 'title'), make('span', 'chips'));
  const all = button('button button--icon-only button--sm button--ghost button--quiet all', null, () => run('download-all', course.id));
  all.append(icon('all'));
  setTip(all, 'دانلود همهٔ جلسه‌های این درس');
  const check = checkbox('انتخاب همهٔ جلسه‌های ' + toFa(course.title), () => pickAll(row.sessions));
  line.append(check, toggle, all);
  row.append(line, make('ul', 'sessions'));
  return row;
}

function updateCourse(row, course) {
  const filtered = picked || filter !== 'all';
  const sessions = (course.sessions || []).filter(picked ? canPick : FILTERS[filter][1]);
  row.sessions = sessions;
  if (picked) setCheck($('.course__line .checkbox', row), checkOf(sessions));
  const open = sessions.length > 0 && (filtered || openCourses.has(course.id)); // what was asked for is not hidden
  const title = $('.title', row);
  setText(title, toFa(course.title));
  title.title = title.textContent;
  const count = (name) => sessions.filter(FILTERS[name][1]).length;
  const [active, failed] = [count('active'), count('failed')];
  const chips = [{ key: 'count', tone: 'default', text: sessions.length ? `${number.format(sessions.length)} جلسه`
    : course.sessions ? 'جلسهٔ ضبط‌شده ندارد' : (course.failed || !isReading(shownTerm) ? 'خوانده نشد' : 'در حال خواندن') }];
  if (!open && active) chips.push({ key: 'active', tone: 'accent', text: `${number.format(active)} در حال دانلود` });
  if (!open && failed) chips.push({ key: 'failed', tone: 'danger', text: `${number.format(failed)} ناموفق` });
  syncList($('.toggle .chips', row), chips, (chip) => chip.key, createChip, updateChip);
  const toggle = $('.toggle', row);
  toggle.disabled = !sessions.length || filtered;
  row.toggleAttribute('data-filtered', Boolean(filtered));
  toggle.setAttribute('aria-expanded', String(open));
  const all = $('.all', row);
  all.hidden = filtered || course.loose || !sessions.some((item) => !item.closed && !item.saved?.video && !ACTIVE.includes(statusOf(item)));
  $('.sessions', row).hidden = !open;
  syncList($('.sessions', row), open ? sessions : [], (item) => item.url, createSession, updateSession);
}

/** The courses of the portal, plus the downloads whose session is not in the list any more or was never in it. */
function allCourses() {
  const courses = state.courses.items.map((course) => ({ ...course, sessions: course.sessions && [...course.sessions] }));
  const listed = new Set(courses.flatMap((course) => (course.sessions || []).map((item) => item.url)));
  for (const job of state.jobs) {
    if (listed.has(job.url) || job.state === 'cancelled') continue;
    listed.add(job.url);
    const name = job.course || 'جلسه‌های دیگر';
    let course = courses.find((one) => one.title === name);
    if (!course) courses.push(course = { id: 'loose ' + name, title: name, sessions: [], loose: true });
    const done = state.jobs.filter((one) => one.url === job.url && one.state === 'done');
    const [video, sound] = ['video', 'sound'].map((kind) => done.find((one) => one.kind === kind));
    course.sessions = [...(course.sessions || []), { url: job.url, name: job.title, date: '', minutes: '', saved: {
      video: Boolean(video), sound: Boolean(sound), videoSize: video?.size || 0, soundSize: sound?.size || 0, pdf: Boolean(video?.names.some((file) => file.endsWith('.pdf'))),
    } }];
  }
  return courses;
}

const filters = $('.filters');
for (const [name, [text]] of Object.entries(FILTERS)) {
  const el = button('chip filter', null, () => { filter = name; render(); });
  el.dataset.filter = name;
  el.append(make('span', '', text), make('span', 'count'));
  filters.append(el);
}

// ---- semesters ----

const PARTS = { 1: 'نیمسال اول', 2: 'نیمسال دوم', 3: 'تابستان' };
let terms = []; // the semesters with courses, the latest first; empty if the portal does not say which one it is
let termClosed = false; // does the portal give no link to any recording of the semester that is shown?

/** What is in no semester, such as a course opened on the portal, stands with the latest one. */
const inTerm = (course, wanted) => (course.term || terms[0] || '') === wanted;
const isReading = (wanted) => state.courses.reading.includes(!wanted || wanted === state.courses.latest ? 'latest' : wanted);

function createTerm(id) {
  const [year, part] = id.split('-').map(Number);
  const el = button('chip filter', null, () => { term = id; render(); $('.courses').scrollTop = 0; });
  el.append(make('span', '', `${PARTS[part]} ${toFa(part === 3 ? year + 1 : year)}`), make('span', 'count')); // the summer that ends the year
  return el;
}

function renderTerms(items) {
  $('.terms').hidden = terms.length < 2 || Boolean(picked);
  syncList($('.terms'), terms, (id) => id, createTerm, (el, id) => {
    el.setAttribute('aria-pressed', String(id === shownTerm));
    const active = id === shownTerm ? 0 : items.filter((course) => inTerm(course, id)).flatMap((course) => course.sessions || []).filter(FILTERS.active[1]).length;
    setText($('.count', el), active ? `${number.format(active)} در حال دانلود` : '');
  });
}

/** Shows the chosen semester, or the latest one. The sessions of an earlier one are read when it is first looked at. */
function settleTerm() {
  terms = [...new Set(state.courses.items.map((course) => course.term).filter(Boolean))].sort().reverse();
  if (!state.courses.items.length) term = ''; // signed out
  const next = terms.includes(term) ? term : terms[0] || '';
  if (next === shownTerm) return;
  shownTerm = next;
  if (next !== state.courses.latest) run('term', next);
}

function renderClasses() {
  const { failed } = state.courses;
  if (state.opened && state.opened.count !== seenOpened) { // just opened on the portal
    seenOpened = state.opened.count;
    openCourses.add(state.opened.id);
    term = state.courses.items.find((course) => course.id === state.opened.id)?.term || '';
    chosen = true;
    tab = 'classes';
    filter = 'all';
  }
  const everything = allCourses();
  // A download that needs the user must not wait unseen in a closed course or behind the portal.
  const signIns = new Set(state.jobs.filter((job) => job.state === 'failed' && job.signIn).map((job) => job.id));
  for (const job of state.jobs) {
    if (!signIns.has(job.id) || seenSignIns.has(job.id)) continue;
    const course = everything.find((one) => one.sessions?.some((item) => item.url === job.url));
    if (course) openCourses.add(course.id);
    term = course?.term || '';
    chosen = true;
    tab = 'classes';
    if (filter !== 'failed') filter = 'all';
  }
  seenSignIns = signIns;
  settleTerm();
  const items = everything.filter((course) => inTerm(course, shownTerm));
  const loading = isReading(shownTerm) || (!items.length && state.courses.reading.includes('earlier'));
  const first = items.find((course) => course.sessions?.length);
  if (!chosen && !loading && first) {
    openCourses.add(first.id);
    chosen = true;
  }

  const sessions = items.flatMap((course) => course.sessions || []);
  termClosed = shownTerm !== state.courses.latest && sessions.every((item) => item.closed) && sessions.some((item) => statusOf(item) === 'none');
  $$('.filters .filter').forEach((el) => {
    const count = sessions.filter(FILTERS[el.dataset.filter][1]).length;
    setText($('.count', el), number.format(count));
    el.hidden = !sessions.length;
    el.disabled = !count && el.dataset.filter !== filter;
    el.setAttribute('aria-pressed', String(el.dataset.filter === filter));
  });
  const saved = sessions.filter(canPick);
  if (picked) {
    for (const url of picked) if (!saved.some((item) => item.url === url)) picked.delete(url);
    if (!saved.length) picked = null; // nothing is left to choose
  }
  const chosenOnes = saved.filter((item) => picked?.has(item.url));
  $('#classes').toggleAttribute('data-picking', Boolean(picked));
  $('#picking').hidden = !picked;
  $('#term-note').hidden = !termClosed || Boolean(picked);
  $('#browsing').hidden = Boolean(picked);
  $('#pick').hidden = !saved.length;
  if (picked) {
    setCheck($('#pick-all'), checkOf(saved));
    setText($('#pick-count'), chosenOnes.length ? `${number.format(chosenOnes.length)} جلسه، ${size(chosenOnes.reduce((sum, { saved: { videoSize, soundSize } }) => sum + videoSize + soundSize, 0))} مگابایت` : 'جلسه‌هایی را که می‌خواهید حذف کنید انتخاب کنید');
    $('#pick-delete').disabled = !chosenOnes.length;
    $('#pick-again').disabled = !chosenOnes.some((item) => !item.closed);
  }

  const shown = picked ? items.filter((course) => course.sessions?.some(canPick)) : filter === 'all' ? items : items.filter((course) => course.sessions?.some(FILTERS[filter][1]));
  const refresh = $('#refresh');
  refresh.setAttribute('aria-busy', String(loading));
  refresh.disabled = loading;

  const [head, words] = filter !== 'all' ? ['جلسه‌ای در این دسته نیست', '']
    : loading ? ['در حال خواندن کلاس‌ها', 'درس‌های این ترم و جلسه‌های ضبط‌شدهٔ آن‌ها از پرتال خوانده می‌شود.']
      : failed ? ['فهرست کلاس‌ها خوانده نشد', 'پرتال پاسخ درستی نداد. دوباره تلاش کنید، یا در پرتال صفحهٔ «جلسات درس» را باز کنید تا جلسه‌ها اینجا بیایند.']
        : ['درسی پیدا نشد', 'در صفحهٔ «تائیدیه ترم» پرتال درسی نیست. اگر در پرتال صفحهٔ «جلسات درس» را باز کنید، جلسه‌ها اینجا می‌آیند.'];
  setText($('#classes .empty h2'), head);
  setText($('#classes .empty p'), words);
  $('#classes .choices').hidden = loading || filter !== 'all';
  $('#show-all').hidden = filter === 'all';
  syncList($('.courses'), shown, (course) => course.id, createCourse, updateCourse);
  renderTerms(everything);
  const active = everything.flatMap((course) => course.sessions || []).filter(FILTERS.active[1]).length;
  $('#portal-count').hidden = !active;
  setText($('#portal-count'), `${number.format(active)} در حال دانلود`);
}

// ---- a new version of the app ----

let closedCard = ''; // what the card said when the user closed it
let postponed = 0; // the news about the new version that the user has answered with "later"

const newsList = (ul, notes) => {
  syncList(ul, notes, (note) => note, (note) => make('li', '', toFa(note)), () => {});
  ul.hidden = !notes.length;
};

/** The card above the list, for all that needs no answer: { key, title, text, notes, retry }, or null. */
function updateCard() {
  const { phase, asked, current, updated } = state.update;
  if (phase === 'checking') return { key: phase, title: 'در حال بررسی نسخهٔ تازه' };
  if (phase === 'unchecked' && asked) return { key: phase, title: 'نسخهٔ تازه بررسی نشد', text: 'اتصال به GitHub برقرار نشد. اینترنت یا فیلترشکن را بررسی کنید.', retry: true };
  if (phase === 'current' && asked) return { key: phase, title: `آخرین نسخه را دارید، ${toFa(current)}` };
  if (updated) return { key: 'updated', title: `برنامه به نسخهٔ ${toFa(updated.version)} به‌روز شد`, notes: updated.notes };
  return null;
}
function renderCard() {
  const card = updateCard();
  const box = $('#update');
  box.hidden = !card || Boolean(picked) || closedCard === card.key;
  if (box.hidden) return;
  box.dataset.key = card.key;
  setText($('h2', box), card.title);
  setText($('p', box), card.text || '');
  $('p', box).hidden = !card.text;
  newsList($('ul', box), card.notes || []);
  $('#update-go').hidden = !card.retry;
}
function checkForUpdate() {
  closedCard = '';
  run('update-check');
}
$('#update-go').addEventListener('click', checkForUpdate);
$('#update-close').addEventListener('click', () => {
  closedCard = $('#update').dataset.key;
  render();
});

/** The new version itself is a dialog. It comes at every start until the version is installed. */
function renderNewVersion() {
  const { phase, version, notes, size: bytes, percent, news, wanted, page, byHand, atQuit, auto } = state.update;
  const box = $('#new-version');
  const { view } = document.body.dataset;
  const waits = ['available', 'loading', 'ready', 'failed'].includes(phase) && news > postponed
    && !picked && view !== 'step' && !(view === 'main' && tab === 'portal'); // not in the middle of something else
  if (!waits) {
    if (box.open) box.close('for now');
    return;
  }
  setText($('h2', box), `نسخهٔ ${toFa(version)} منتشر شد`);
  newsList($('ul', box), notes);
  const by = page ? 'این نسخه را از صفحهٔ دانلود بگیرید و نصب کنید.'
    : byHand ? 'فایل نصب باز می‌شود. برنامه را ببندید و نسخهٔ تازه را نصب کنید.'
      : 'برنامه بسته می‌شود و نسخهٔ تازه باز می‌شود.' + (auto && atQuit ? ' اگر الان نه، با بستن برنامه خودش نصب می‌شود.' : '');
  setText($('p', box), phase === 'failed' ? 'دریافت نشد. اینترنت یا فیلترشکن را بررسی کنید. ادامه از همان جا گرفته می‌شود.'
    : !wanted ? by
      : percent < 100 ? `در حال دریافت، ${number.format(percent)}٪ از ${size(bytes)} مگابایت` : 'در حال آماده‌سازی');
  const bar = $('.progress-bar', box);
  bar.hidden = !wanted;
  bar.setAttribute('aria-valuenow', String(percent));
  $('.progress-bar__fill', bar).style.width = `${percent}%`;
  const go = $('#new-version-go');
  setText(go, page ? 'صفحهٔ دانلود' : phase === 'failed' ? 'تلاش دوباره' : phase === 'ready' || !bytes ? 'به‌روزرسانی' : `به‌روزرسانی، ${size(bytes)} مگابایت`);
  go.disabled = wanted;
  if (box.open) return;
  if (popover.matches(':popover-open')) popover.hidePopover();
  box.showModal();
}
function postpone() {
  postponed = state.update.news;
  $('#new-version').close('for now');
  run('update-later');
}
$('#new-version-go').addEventListener('click', () => {
  if (state.update.page) postpone(); // the browser is in front now
  run('update-install');
});
$('#new-version-later').addEventListener('click', postpone);
$('#new-version').addEventListener('cancel', (event) => { // the Escape key
  event.preventDefault();
  postpone();
});
$('#new-version').addEventListener('close', ({ target: box }) => { // comes later: it may be open again by then
  if (box.returnValue !== 'for now' && !box.open) postpone();
  box.returnValue = '';
});

// ---- drawing the whole state ----

function render() {
  const view = currentView();
  document.body.dataset.view = view;
  if (!state) return;

  // After signing in, a lost connection only replaces the portal page; the classes stay in reach.
  const problem = $('#problem');
  const place = view === 'main' ? $('#portal') : document.body;
  if (problem.parentElement !== place) place.append(problem);
  problem.classList.toggle('open', Boolean(state.error));
  $('#portal .slot').hidden = Boolean(state.error);
  $('#problem .code').textContent = state.error?.code || '';
  if (view === 'login' && state.login) $('#login .slot').style.height = `${Math.max(120, state.login.height)}px`;
  $$('.host').forEach((el) => { el.textContent = state.host; });
  setText($('#start-text'), state.signingIn ? 'در حال ورود با رمز ذخیره‌شده' : 'در حال اتصال به پرتال دانشگاه');
  setText($('#keeps'), state.encrypted ? 'رمزنگاری‌شده در همین دستگاه می‌ماند' : 'با بستن برنامه پاک می‌شود');
  setText($('#step-back span'), state.mode === 'login' ? 'نمایش سادهٔ ورود' : 'بازگشت به ورود');
  $('#step-back').hidden = state.mode === 'login' && !state.login?.found;

  keepNotes();
  renderClasses();
  renderCard();
  if (view !== 'main') tab = 'classes';
  renderNewVersion();
  $$('.tab').forEach((el) => el.classList.toggle('open', el.id === tab));
  setText($('#page-title'), state.error ? 'پرتال دانشگاه' : state.title);
  $('#site-back').hidden = !state.canGoBack;
  placeSite();
}

menuButton($('#account'), () => [
  { icon: 'page', text: 'پرتال دانشگاه', run: () => openTab('portal') },
  { icon: 'send', text: 'ارتباط با سازنده', run: () => run('contact') },
  null,
  { icon: 'update', text: 'بررسی نسخهٔ تازه', note: toFa(state.update.current), run: checkForUpdate },
  { icon: 'refresh', text: 'به‌روزرسانی خودکار', checked: state.update.auto, run: () => run('update-auto', !state.update.auto) },
  null,
  { icon: 'leave', text: state.known ? 'خروج و پاک‌کردن رمز' : 'خروج از حساب', run: () => run('sign-out'), danger: true },
]);
$$('.look').forEach((el) => menuButton(el, () => [['light', 'sun', 'روشن'], ['dark', 'moon', 'تیره'], ['system', 'system', 'مطابق سیستم']]
  .map(([look, name, text]) => ({ icon: name, text, chosen: state.look === look, run: () => run('look', look) }))));
$$('[data-tab]').forEach((el) => el.addEventListener('click', () => openTab(el.dataset.tab)));
$$('[data-run]').forEach((el) => el.addEventListener('click', () => run(el.dataset.run, el.dataset.run === 'refresh' ? shownTerm : false)));
$('#pick').addEventListener('click', () => setPicking(true));
$('#pick-end').addEventListener('click', () => setPicking(false));
$('#pick-all').addEventListener('click', () => pickAll(allCourses().filter((course) => inTerm(course, shownTerm)).flatMap((course) => course.sessions || []).filter(canPick)));
for (const [name, again] of [['#pick-delete', false], ['#pick-again', true]]) {
  $(name).addEventListener('click', async () => { if (await run('delete', { urls: [...picked], again })) setPicking(false); });
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && picked && !popover.matches(':popover-open')) setPicking(false); });
$('#show-all').addEventListener('click', () => { filter = 'all'; render(); });
$('#site-back').addEventListener('click', () => run('back'));
$('#step-back').addEventListener('click', () => (state.mode === 'login' ? run('plain-login', true) : run('sign-in')));

window.shellApp.onState((next) => {
  state = next;
  render();
});
run('ready');
