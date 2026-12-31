'use strict';

// Runs in university pages. Began as a port of the extension's content.js.
// ۱) پورتال: خواندن فهرست درس‌ها و جلسه‌ها در پس‌زمینه، و دکمهٔ دانلود کنار هر جلسه در صفحهٔ «جلسات درس».
// ۲) صفحهٔ ضبط Adobe Connect: دکمهٔ دانلود و سرعت پخش.
// ۳) صفحهٔ ورود پرتال و سرورهای ضبط: جا دادن فرم در برنامه، و پر کردن آن با نام کاربری و رمز خود کاربر.
const { ipcRenderer, webFrame } = require('electron');

const BUTTON = 'background:#167abc;color:#fff;border:0;border-radius:8px;cursor:pointer;font:500 13px/20px Vazirmatn,Tahoma,sans-serif;';

const styles = ipcRenderer.invoke('site:style').catch(() => null);
styles.then((css) => { if (css) webFrame.insertCSS(css.base, { cssOrigin: 'user' }); });

async function requestDownload(url, title, btn) {
  const old = btn.textContent;
  btn.disabled = true;
  let message;
  try {
    const r = await ipcRenderer.invoke('site:download-session', { url, title });
    message = r.ok ? 'به دانلودها اضافه شد' : r.error;
  } catch (e) {
    message = 'خطا: ' + e.message;
  }
  btn.disabled = false;
  btn.textContent = message;
  setTimeout(() => { btn.textContent = old; }, 4000);
}

// ---- courses and sessions ----

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The cells of a row by the heads of their columns. */
function columns(row) {
  const table = row.closest('table');
  const heads = [...((table.tHead?.rows[0] || [...table.rows].find((r) => r.querySelector('th')))?.cells || [])].map((cell) => clean(cell.innerText));
  return (wanted) => {
    const at = heads.findIndex((head) => wanted.test(head));
    return at === -1 ? '' : clean(row.cells[at]?.innerText);
  };
}

/** What a row of a «جلسات درس» page says about its session. title is also the name of the file. el is one of listedSessions(). */
function describeSession(el) {
  const row = el.closest('tr');
  const url = el.href || null;
  if (!row) return { url, title: clean(el.ownerDocument.title).slice(0, 80) };
  const column = columns(row);
  const name = column(/^عنوان جلسه/);
  const date = column(/^تاریخ جلسه/);
  if (name || date) return { url, name: name || 'جلسه', date, minutes: column(/^مدت جلسه/), title: [name || 'جلسه', date].filter(Boolean).join(' - ').slice(0, 80) };
  // Another kind of table. A bare "play" word in the link says nothing about the session, so it is left out.
  const label = clean(el.innerText);
  const words = clean(row.innerText);
  const bare = /^(پخش|مشاهده|نمایش|ورود|لینک|play|view)$/i.test(label) ? clean(words.replace(label, '')) : words;
  return { url, title: (bare || words).slice(0, 80) };
}
const sessionLinks = (page) => [...page.querySelectorAll('a[href*="webinar"][href*=".um.ac.ir/"]')];

/** The sessions of a page in their order: the link of each, or its row where the portal gives no link, as once a term is over. */
function listedSessions(page) {
  const links = sessionLinks(page);
  const bare = [...page.querySelectorAll('tr')].filter((row) => !row.querySelector('th') && !links.some((link) => row.contains(link)) && columns(row)(/^عنوان جلسه/));
  return [...links, ...bare].sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** A page of the portal, read with the sign-in of this page but without opening it. fields: what a button of it would send. */
async function readPage(address, fields) {
  const answer = await fetch(address, { signal: AbortSignal.timeout(30000), ...(fields && { method: 'POST', body: new URLSearchParams(fields) }) });
  if (!answer.ok) throw new Error('HTTP ' + answer.status);
  const bytes = await answer.arrayBuffer();
  const start = new TextDecoder('latin1').decode(bytes.slice(0, 2000));
  const charset = /charset=["']?([\w-]+)/i.exec((answer.headers.get('content-type') || '') + start)?.[1] || 'utf-8';
  return new DOMParser().parseFromString(new TextDecoder(charset).decode(bytes), 'text/html');
}

const fieldOf = (page, name) => page.querySelector(`input[name="${name}"]`)?.value;

/**
 * The courses of the latest term are on the page «تائیدیه ترم», and each has a page of its recorded sessions. Both are only read.
 * The «وبینار» buttons next to them open a live class, so nothing here goes near them.
 */
async function readLatest() {
  const page = await readPage('/educ/educfac/IssueAck.php');
  const courses = new Map();
  for (const link of page.querySelectorAll('.btn-view-records[data-courseid]')) {
    const row = link.closest('tr');
    const id = link.dataset.courseid;
    if (courses.has(id)) continue;
    const named = row && (columns(row)(/^(نام|عنوان)\s*(درس|دوره)/) || columns(row)(/درس/));
    // No column with the name: the longest text of the row that is no button.
    const longest = () => [...row?.cells || []].filter((cell) => !cell.querySelector('a, button, input'))
      .map((cell) => clean(cell.innerText)).sort((x, y) => y.length - x.length)[0];
    courses.set(id, { id, title: named || longest() || 'درس ' + id });
  }
  // No course can be right (between terms), but a page without any table is not the page we know.
  if (!courses.size && !page.querySelector('table')) throw new Error('unknown page');
  return { term: { year: Number(fieldOf(page, 'EduYear')), part: Number(fieldOf(page, 'EduSemester')) }, courses: [...courses.values()] };
}

/**
 * The courses of an earlier term. «تائیدیه ترم» names them too, but only the weekly plan still says which number a course has.
 * It is asked in the way of its own button «ترم قبل».
 */
async function readTerm({ year, part }) {
  const page = await readPage('/educ/educfac/ShowStSchedule.php', { EduYear: year, semester: part, IsNextPrev: 'Yes' });
  if (Number(fieldOf(page, 'EduYear')) !== year || Number(fieldOf(page, 'semester')) !== part) throw new Error('not this term');
  const courses = new Map();
  const seen = new Map(); // a cell can hold two classes: how much of its text belongs to the ones before
  for (const el of page.querySelectorAll('[onclick*="ShowCourseSyllabus"]')) {
    const id = /ShowCourseSyllabus\(\s*["']\d+["']\s*,\s*["'](\d+)["']/.exec(el.getAttribute('onclick'))?.[1];
    const cell = el.closest('td');
    if (!id || !cell) continue;
    const range = page.createRange();
    range.setStart(cell, 0);
    range.setEndBefore(el);
    const text = range.toString();
    const about = clean(text.slice(seen.get(cell) || 0)); // name(units), teacher, (room)
    seen.set(cell, text.length);
    if (!courses.has(id)) courses.set(id, { id, title: clean(/^(.*?)\(\s*[\d.]+\s*\)\s*,/.exec(about)?.[1]) || 'درس ' + id });
  }
  return { term: { year, part }, courses: [...courses.values()] };
}

/** Looks for the terms before this one. The portal has no list of them: five without a course, more than a year, are the end. */
async function readEarlier({ year, part }, send) {
  for (let empty = 0, count = 0; empty < 5 && count < 36; count++) {
    [year, part] = part > 1 ? [year, part - 1] : [year - 1, 3];
    const found = await readTerm({ year, part });
    empty = found.courses.length ? 0 : empty + 1;
    if (!empty) send(found);
  }
}

async function readSessions(courses, send) {
  const waiting = courses.map((course) => course.id);
  await Promise.all([1, 2, 3].map(async () => {
    while (waiting.length) {
      const id = waiting.shift();
      try {
        const records = await readPage('/educ/educfac/VClassRecords.php?id=' + encodeURIComponent(id));
        send({ id, sessions: listedSessions(records).map(describeSession) });
      } catch { send({ id, failed: true }); }
    }
  }));
}

/** what: "latest", "earlier" for the terms before the given one, or anything else for the given one. */
async function read(_event, { what, year, part }) {
  const send = (message) => ipcRenderer.send('site:courses', { what, ...message });
  try {
    if (what === 'earlier') await readEarlier({ year, part }, send);
    else {
      const found = what === 'latest' ? await readLatest() : await readTerm({ year, part });
      send(found);
      await readSessions(found.courses, send);
    }
    send({ done: true });
  } catch { send({ failed: true, done: true }); }
}

if (window === window.top && location.origin === 'https://pooya.um.ac.ir') ipcRenderer.on('site:read', read);

const sessions = new WeakMap();
let sentSessions = '';

function scanSessions(fresh) {
  const links = sessionLinks(document);
  for (const a of links) {
    if (a.dataset.acDl) continue;
    a.dataset.acDl = '1';
    const session = describeSession(a);
    sessions.set(a, session);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ac-dl';
    btn.textContent = 'دانلود جلسه';
    btn.style.cssText = BUTTON + 'margin-inline-start:8px;padding:6px 12px;';
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); requestDownload(a.href, session.title, btn); });
    a.after(btn);
  }
  const items = listedSessions(document).map((el) => sessions.get(el) || describeSession(el));
  const key = JSON.stringify(items);
  if (!items.length || key === sentSessions) return;
  sentSessions = key;
  ipcRenderer.send('site:sessions', { id: new URLSearchParams(location.search).get('id'), title: document.title, sessions: items, fresh });
}

function watchSessions() {
  scanSessions(true);
  let timer = null;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => scanSessions(!sentSessions), 150);
  }).observe(document.body, { childList: true, subtree: true });
}

// ---- recording page ----

function addRecordingBox() {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:999999';
  const root = host.attachShadow({ mode: 'open' }); // keeps Adobe Connect's styles out
  const style = document.createElement('style');
  style.textContent = `
    .box { --card: #fff; --raised: #f4f4f5; --line: #17171714; --text: #171717; --muted: #525252;
      background: var(--card); color: var(--text); border: 1px solid var(--line); border-radius: 14px; padding: 12px; width: 264px; box-sizing: border-box;
      box-shadow: 0 8px 24px rgba(0,0,0,.12); font: 400 13px/20px Vazirmatn, Tahoma, sans-serif; }
    @media (prefers-color-scheme: dark) { .box { --card: #19191b; --raised: #232325; --line: #ededed14; --text: #ededed; --muted: #a1a1a6; } }
    button { ${BUTTON} transition: background-color .15s; }
    #ac-dl { width: 100%; height: 40px; font-size: 14px; } #ac-dl:hover { background: #12659c; }
    p { margin: 12px 0 8px; color: var(--muted); }
    .rates { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; }
    .rates button { height: 32px; background: var(--raised); color: var(--text); font-variant-numeric: tabular-nums; }
    .rates button[aria-pressed="true"] { background: #167abc; color: #fff; }
    button:focus-visible { outline: 2px solid #167abc; outline-offset: 2px; }`;

  const box = document.createElement('div');
  box.className = 'box';
  box.dir = 'rtl';
  box.lang = 'fa';
  const download = document.createElement('button');
  download.id = 'ac-dl';
  download.textContent = 'دانلود جلسه';
  download.addEventListener('click', () => requestDownload(location.href, document.title, download));
  const label = document.createElement('p');
  label.textContent = 'سرعت پخش';
  const rates = document.createElement('div');
  rates.className = 'rates';
  const rateButtons = [1, 1.25, 1.5, 2, 3].map((rate) => {
    const b = document.createElement('button');
    b.dataset.rate = String(rate);
    b.setAttribute('aria-pressed', 'false');
    b.textContent = new Intl.NumberFormat('fa-IR').format(rate);
    b.addEventListener('click', () => {
      const apply = (doc) => { if (doc) doc.querySelectorAll('video, audio').forEach((v) => { v.playbackRate = rate; }); };
      apply(document);
      document.querySelectorAll('iframe').forEach((f) => { try { apply(f.contentDocument); } catch (_) {} });
      rateButtons.forEach((other) => other.setAttribute('aria-pressed', String(other === b)));
    });
    return b;
  });
  rates.append(...rateButtons);
  box.append(download, label, rates);
  root.append(style, box);
  document.body.appendChild(host);
}

// ---- sign-in pages ----

/** Fills in the user's own name and password, and sends them unless the page wants more. The app decides whether to. */
async function signInByItself({ user, password, button, needsMore }) {
  const account = await ipcRenderer.invoke('site:account', needsMore).catch(() => null);
  if (!account) return false;
  for (const [field, value] of [[user, account.user], [password, account.password]]) {
    field.value = value;
    for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
  }
  if (account.send) button.click();
  return account.send;
}

let loginStyle = null;

async function showLoginStyle(plain) {
  const css = await styles;
  if (plain && !loginStyle && css?.login) loginStyle = webFrame.insertCSS(css.login, { cssOrigin: 'user' });
  else if (!plain && loginStyle) {
    webFrame.removeInsertedCSS(loginStyle);
    loginStyle = null;
  }
}

/** The portal's own form. */
async function portalLogin() {
  const column = document.querySelector('.login-card > div:first-child');
  const form = column?.querySelector('form.login-form');
  const [user, password, button] = ['#UserID', '#password[type="password"]', '[type="submit"]'].map((s) => form?.querySelector(s));
  if (!user || !password || !button) return ipcRenderer.send('site:login', { found: false });

  // The app keeps what is sent here only if it opens the portal. This runs before the page's own scripts can change it.
  document.addEventListener('submit', (event) => {
    if (event.target === form) ipcRenderer.send('site:typed', { user: user.value, password: password.value });
  }, true);
  await showLoginStyle(true);
  const needsMore = [...form.querySelectorAll('input')].some((field) => ![user, password].includes(field) && field.getClientRects().length && !/submit|button|checkbox/.test(field.type));
  if (await signInByItself({ user, password, button, needsMore })) return;
  // The form grows when the university adds a captcha or an error message.
  const send = () => ipcRenderer.send('site:login', { found: true, height: column.scrollHeight });
  new ResizeObserver(send).observe(column);
  send();
}

if (window === window.top && location.hostname === 'oauth.um.ac.ir') {
  ipcRenderer.on('site:login-style', (_event, plain) => showLoginStyle(plain));
  window.addEventListener('DOMContentLoaded', portalLogin, { once: true });
}

/** A recording server's form. It stays unseen until it is clear that the user is needed. */
async function serverLogin(veil) {
  const [user, password, button] = ['input[name="login"]', 'input[type="password"]', '#login-button'].map((s) => document.querySelector(s));
  if (!password) ipcRenderer.send('site:server-open');
  else if (user && button && await signInByItself({ user, password, button, needsMore: false })) return;
  webFrame.removeInsertedCSS(veil);
}

const onServer = window === window.top && /^webinar\d*\.um\.ac\.ir$/.test(location.hostname);
if (onServer && location.protocol === 'https:') {
  const veil = webFrame.insertCSS('body.loginclass { visibility: hidden !important; }', { cssOrigin: 'user' });
  window.addEventListener('DOMContentLoaded', () => serverLogin(veil), { once: true });
}

// ---- when to start ----

function addControls() {
  if (location.protocol !== 'https:') return;
  if (location.hostname === 'pooya.um.ac.ir' && location.pathname.includes('VClassRecords.php')) {
    watchSessions();
  } else if (onServer) {
    if (!document.querySelector('input[type="password"]')) addRecordingBox(); // not on the server's sign-in page
  }
}

// Like the extension's "document_idle": after the page's own start-up scripts, which may still be filling
// the session table, but without waiting long for slow images.
window.addEventListener('DOMContentLoaded', () => {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    addControls();
  };
  window.addEventListener('load', () => setTimeout(run), { once: true });
  setTimeout(run, 200);
}, { once: true });
