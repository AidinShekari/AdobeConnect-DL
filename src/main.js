'use strict';

const { app, BrowserWindow, WebContentsView, Menu, Notification, dialog, ipcMain, nativeTheme, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Account } = require('./account');
const { Downloads } = require('./downloads');
const { fileName, isPortalUrl, isPortalPage, mayNavigate, modeFor, asksForSignIn, isSignInPage, signInPlace } = require('./rules');
const { stylesFor } = require('./site-style');
const { Updates } = require('./updates');

const HOME = 'https://pooya.um.ac.ir/';
const CREDIT = 'https://shekari.me'; // the maker of this app
const CONTACT = 'https://t.me/shekariaidin';
const SIGN_IN_HOST = 'oauth.um.ac.ir';
const PORTAL_PARTITION = 'persist:portal';

// Each host of the app:// scheme serves exactly one folder, plus the shared fonts.
const APP_ROOTS = {
  shell: path.join(__dirname, 'shell'),
  converter: path.join(__dirname, 'converter'),
};
const FONTS = path.join(__dirname, 'fonts');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

// A real secure origin is needed: from file:// the ffmpeg worker cannot load its core and wasm.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Adobe Connect servers look for "AdobeConnect/x.y" in the user agent to detect Adobe's own desktop app.
// Electron would add "AdobeConnectDownloader/1.0.0" there, so that one token is removed.
app.userAgentFallback = app.userAgentFallback
  .split(' ')
  .filter((token) => !/^adobe-?connect-?downloader\//i.test(token))
  .join(' ');

let main = null; // the app's window: { win, site, command() }
let sendState = () => {};
let account = null; // the saved sign-in, see account.js
const downloads = new Downloads({ onChange: () => { sendState(); updates.wake(); }, signIn: signInByItself });
const updates = new Updates({
  onChange: () => sendState(),
  busy: () => downloads.active.some((job) => job.state !== 'paused'),
  tell: tellAboutUpdate,
  close: () => main?.win.close(),
});

// ---------------------------------------------------------------- app:// scheme and network bridge

function serveAppFile(url) {
  const inFonts = url.pathname.startsWith('/fonts/');
  const root = inFonts ? FONTS : APP_ROOTS[url.hostname];
  if (!root) return new Response('not found', { status: 404 });
  const file = path.normalize(path.join(root, decodeURIComponent(inFonts ? url.pathname.slice(6) : url.pathname)));
  if (!file.startsWith(root + path.sep)) return new Response('not found', { status: 404 });
  try {
    return new Response(fs.readFileSync(file), {
      headers: {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

/**
 * Fetches a recording file with the portal's sign-in cookies.
 * net.request is used instead of session.fetch because every redirect must be checked before it is followed.
 */
function fetchRemote(target, { signal, method = 'GET', range = '' } = {}) {
  if (!isPortalUrl(target)) return Promise.resolve(new Response('address not allowed', { status: 403 }));

  return new Promise((resolve) => {
    const request = net.request({
      method: method === 'HEAD' ? 'HEAD' : 'GET',
      url: target,
      session: session.fromPartition(PORTAL_PARTITION),
      credentials: 'include',
      useSessionCookies: true,
      redirect: 'manual',
      cache: 'no-store', // otherwise it waits up to 20 s for another request of the same file, and large files are written twice
    });
    if (/^bytes=\d+-\d*$/.test(range)) request.setHeader('Range', range);
    let refused = false;

    request.on('redirect', (_status, _method, nextUrl) => {
      if (isPortalUrl(nextUrl)) {
        request.followRedirect();
      } else {
        refused = true;
        resolve(new Response('redirect not allowed', { status: 403 }));
        request.abort();
      }
    });
    request.on('response', (incoming) => {
      // A page that lets go of the answer does not reach the signal. The connection would stay open, and a server gets only six.
      incoming.once('close', () => request.abort());
      const type = incoming.headers['content-type'];
      const encoded = incoming.headers['content-encoding'];
      const size = incoming.headers['content-length'];
      const [, from, whole] = /^bytes (\d+)-\d*\/(\d*)/.exec(String(incoming.headers['content-range'] || '')) || [];
      const noBody = method === 'HEAD' || [204, 205, 304].includes(incoming.statusCode);
      resolve(new Response(noBody ? null : Readable.toWeb(incoming), {
        status: incoming.statusCode,
        headers: {
          'content-type': String(type || 'application/octet-stream'),
          // For the progress bar. The length of a compressed answer says nothing about what arrives here.
          ...(size && !encoded ? { 'x-size': String(size) } : {}),
          ...(from ? { 'x-from': from } : {}), // where the rest of a file begins, see download() in converter.js
          ...(whole ? { 'x-whole': whole } : {}), // the size of the file this is a part of
        },
      }));
    });
    // Response.error() makes fetch() reject in the page, which is what its retry logic waits for.
    request.on('error', () => { if (!refused) resolve(Response.error()); });
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.end();
  });
}

function handleAppRequest(request) {
  const url = new URL(request.url);
  if (url.hostname === 'converter' && url.pathname === '/remote') {
    return fetchRemote(url.searchParams.get('url') || '', { signal: request.signal, method: request.method, range: request.headers.get('range') || '' });
  }
  return serveAppFile(url);
}

// ---------------------------------------------------------------- windows

// Light, dark or like the system. It holds for the app's own pages and for those of the university, which ask for the same thing.
const LOOKS = ['light', 'dark', 'system'];
const lookFile = () => path.join(app.getPath('userData'), 'look');
function readLook() {
  try {
    const look = fs.readFileSync(lookFile(), 'utf8');
    if (LOOKS.includes(look)) nativeTheme.themeSource = look;
  } catch { /* never chosen */ }
}
function setLook(look) {
  if (!LOOKS.includes(look)) return;
  nativeTheme.themeSource = look;
  try { fs.writeFileSync(lookFile(), look); } catch { /* it then holds until the app is closed */ }
}

const background = () => (nativeTheme.shouldUseDarkColors ? '#060607' : '#f5f5f5');

/** A notification of the system, for a window that is behind others. In the window itself a dialog says the same. */
let notification = null; // kept, because a collected one no longer answers a click
function tellAboutUpdate(version, ready) {
  if (!main || main.win.isFocused() || !Notification.isSupported()) return;
  const number = version.replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[digit]);
  notification = new Notification({
    title: ready ? `نسخهٔ ${number} آمادهٔ نصب است` : `نسخهٔ ${number} منتشر شد`,
    body: ready ? 'برای نصب، برنامه را باز کنید.' : 'برای دریافت، برنامه را باز کنید.',
  });
  notification.on('click', () => {
    updates.remind(); // the dialog comes back, also after «بعداً»
    sendState();
    showMain();
  });
  notification.show();
}

function showMain() {
  if (!main) return;
  if (main.win.isMinimized()) main.win.restore();
  main.win.show();
  main.win.focus();
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

const sitePreferences = () => ({
  preload: path.join(__dirname, 'preload-site.js'),
  partition: PORTAL_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  // Only makes the preload run in frames too, as the extension did (all_frames). Node stays off.
  nodeIntegrationInSubFrames: true,
});

/** Rules for pages of the university site, in the main window and in its popups. */
function guardSite(contents) {
  contents.on('will-navigate', (event) => {
    if (mayNavigate(contents.getURL(), event.url)) return;
    event.preventDefault();
    openExternal(event.url);
  });
  contents.on('did-stop-loading', () => continueWaiting(contents.getURL()));
  contents.setWindowOpenHandler(({ url, referrer, features }) => {
    // The portal opens a course's sessions in a new window. Here they belong in the app's own list.
    if (main && isPortalPage(url) && /\/VClassRecords\.php$/i.test(new URL(url).pathname)) {
      main.open(url, referrer.url);
      return { action: 'deny' };
    }
    if (!isPortalPage(url) && url !== 'about:blank' && url !== '') {
      openExternal(url);
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        // Small windows, like the sign-in page's on-screen keyboard, keep the size the page asked for.
        ...(/\bwidth=/.test(features) ? {} : { width: 1200, height: 800 }),
        useContentSize: true, // a page means the size without the window's borders, which Windows has at the sides too
        autoHideMenuBar: true,
        webPreferences: sitePreferences(),
      },
    };
  });
  contents.on('did-create-window', (child) => guardSite(child.webContents));
}

function playSession(url) {
  const win = new BrowserWindow({ width: 1200, height: 800, autoHideMenuBar: true, webPreferences: sitePreferences() });
  guardSite(win.webContents);
  win.loadURL(url).catch(() => {});
}

/**
 * Every recording server has its own sign-in. The window shows whose page it is, because a password is typed there.
 * A silent one is only shown if the server does not take the saved password.
 */
const signInWindows = new Map();
function signInToServer(url, silent = false) {
  const { host } = new URL(url);
  const open = signInWindows.get(host);
  if (open) {
    if (silent) continueWaiting(url); // the sign-in may have been done just before this download asked for it
    else open.show();
    return;
  }
  const win = new BrowserWindow({ show: !silent, width: 440, height: 520, minWidth: 360, autoHideMenuBar: true, backgroundColor: background(), title: `ورود به سرور ضبط - ${host}`, webPreferences: sitePreferences() });
  const timer = setTimeout(() => win.show(), 30000);
  signInWindows.set(host, win);
  win.webContents.setAudioMuted(true); // behind the sign-in there may be a film
  win.on('closed', () => {
    clearTimeout(timer);
    signInWindows.delete(host);
    downloads.askForSignIn(host);
  });
  win.on('page-title-updated', (event) => event.preventDefault());
  win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !win.isVisible()) win.close(); // no connection: the row in the list says so
  });
  guardSite(win.webContents);
  win.loadURL(url).catch(() => {});
}

/** Behind the sign-in there can be a file, such as a film. The window gets no other page then, and the file is not wanted there. */
function fileBehindSignIn(event, item, contents) {
  const { host } = new URL(item.getURL());
  if (!contents || signInWindows.get(host)?.webContents !== contents) return;
  event.preventDefault();
  account.accept(host, contents.id);
  serverOpened.add(contents.id);
  continueWaiting(item.getURL());
}

function signInByItself(url) {
  if (!account.ready(new URL(url).host)) return false;
  signInToServer(url, true);
  return true;
}

/** After any page of a recording server: if the server knows the user now, the downloads that waited for it go on. */
const asking = new Map(); // host → has there been another reason to ask since the question was sent?
async function continueWaiting(address) {
  if (!isPortalUrl(address)) return;
  const { host } = new URL(address);
  if (asking.has(host)) {
    asking.set(host, true); // the answer on its way may be older than the sign-in
    return;
  }
  do {
    asking.set(host, false);
    try { await wakeWaiting(host); } catch { /* no connection: the row keeps its buttons */ }
  } while (asking.get(host));
  asking.delete(host);
}
async function wakeWaiting(host) {
  for (const job of downloads.waitingFor(host)) {
    if (await isRefused(job)) return;
    downloads.retry(job.id, true);
  }
  const win = signInWindows.get(host);
  if (win && serverOpened.has(win.webContents.id)) win.close();
}
/** Does the server still want a sign-in for what this download asked for? */
async function isRefused({ url, door }) {
  if (door === url) {
    const { origin, pathname } = new URL(url);
    const answer = await fetchRemote(origin + pathname.replace(/\/?$/, '/') + 'output/indexstream.xml');
    return asksForSignIn(answer.status, await answer.text());
  }
  const rest = new AbortController(); // the door can also be the film itself
  const answer = await fetchRemote(door, { signal: rest.signal });
  const refused = /html/i.test(answer.headers.get('content-type')) && isSignInPage(await answer.text());
  rest.abort();
  return refused;
}
const serverOpened = new Set(); // windows in which a recording server has shown something else than its sign-in

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 880,
    minHeight: 600,
    title: 'دانلودر کلاس‌های ضبط‌شده',
    backgroundColor: background(),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload-shell.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const view = new WebContentsView({ webPreferences: sitePreferences() });
  const site = view.webContents;
  guardSite(site);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('page-title-updated', (event) => event.preventDefault());
  view.setVisible(false);
  view.setBounds({ x: 0, y: 0, width: 352, height: 640 }); // as wide as the sign-in card, so that the form is measured right before it is shown
  win.contentView.addChildView(view);

  const state = {
    mode: 'start', // start, login, step or main: see modeFor()
    host: '',
    title: '',
    loading: true,
    canGoBack: false,
    error: null,
    login: null, // { found, height } once the sign-in page has been looked at
    plainLogin: true, // the app's plain form, or the university's full page
    signingIn: false, // with the saved password, so there is no form to show
    courses: noCourses(),
    opened: null, // { id, count }: a course the user has just opened on the portal
    encrypted: true, // where the password would be kept
    known: false, // is there a saved password?
  };
  // What is still to be read, as soon as a portal page is there: "latest", "earlier" (which terms were before it), or a term.
  const toRead = new Set(['latest']);
  const asked = new Set(); // what of it the page at hand is busy with
  let allTerms = false; // are the earlier terms known?
  let renewed = false; // one new sign-in if the portal has forgotten this one
  let savedAt = -1;
  const files = new Map(); // address of a session → its files on this computer, for playing and showing them
  const markSaved = () => {
    for (const course of state.courses.items) {
      const find = downloads.saved(course.title);
      for (const item of course.sessions || []) {
        const { video, sound, ...rest } = find(item.title);
        files.set(item.url, video || sound);
        item.saved = { ...rest, video: Boolean(video), sound: Boolean(sound) };
      }
    }
  };
  sendState = () => {
    if (win.isDestroyed() || site.isDestroyed()) return;
    const finished = downloads.jobs.filter((job) => job.state === 'done' && job.kind !== 'report').length;
    if (finished !== savedAt) markSaved();
    savedAt = finished;
    state.courses.reading = state.error ? [] : [...toRead];
    win.webContents.send('shell:state', {
      ...state,
      look: nativeTheme.themeSource,
      loading: site.isLoadingMainFrame(),
      canGoBack: site.navigationHistory.canGoBack(),
      title: site.getTitle(),
      jobs: downloads.list(),
      reports: downloads.reports(),
      update: updates.state,
    });
    showInDock();
  };
  /** The progress of everything together, on the app's icon in the Dock or the taskbar. */
  const showInDock = () => {
    const { active } = downloads;
    const share = active.reduce((sum, job) => sum + (job.progress?.percent || 0), 0) / active.length / 100;
    const paused = active.length > 0 && active.every((job) => job.state === 'paused');
    win.setProgressBar(active.length ? Math.max(0.01, share) : -1, { mode: paused ? 'paused' : 'normal' });
  };

  // Failures are reported by did-fail-load; the promise only repeats them.
  const load = (url) => { site.loadURL(url).catch(() => {}); };
  const showLoginStyle = () => site.mainFrame.send('site:login-style', state.plainLogin);
  const onPortal = () => state.mode === 'main' && !state.error && site.getURL().startsWith(HOME) && !site.isLoadingMainFrame();
  /** Has the page at hand read what is still missing. */
  const ask = () => {
    if (!onPortal()) return;
    for (const what of toRead) {
      if (asked.has(what)) continue;
      asked.add(what);
      if (what === 'latest') state.courses.failed = false;
      const [year, part] = (what === 'earlier' ? state.courses.latest : what).split('-').map(Number);
      site.mainFrame.send('site:read', { what, year, part });
    }
  };
  /** The page at hand can do it, unless it is lost or the last try has failed. */
  const read = (what) => {
    toRead.add(what);
    if (onPortal() && !state.courses.failed && !renewed) return ask();
    state.courses.failed = false;
    load(HOME);
  };

  site.on('did-navigate', (_event, url) => {
    asked.clear(); // the page that was reading is gone
    state.error = null;
    state.login = null;
    const mode = modeFor(url);
    if (mode === 'login') {
      if (state.mode !== 'login') state.plainLogin = true;
      state.signingIn = account.ready(new URL(url).host);
      if (state.signingIn) {
        setTimeout(() => { // the page does not answer: show it as it is
          if (state.signingIn && state.mode === 'login' && !state.login) state.login = { found: false, height: 0 };
          state.signingIn = false;
          sendState();
        }, 20000);
      }
      state.encrypted = account.encrypted;
      toRead.add('latest');
    } else {
      state.signingIn = false;
      if (url.startsWith(HOME)) {
        account.accept(SIGN_IN_HOST, site.id);
        account.keepTyped();
      } else if (!isPortalPage(url)) account.typed = null;
    }
    state.mode = mode;
    state.host = new URL(url).hostname;
    state.known = account.known;
    sendState();
  });
  site.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: replaced by another navigation
    state.error = { url, code: description || String(code) };
    state.signingIn = false;
    asked.clear();
    if (toRead.has('latest')) state.courses.failed = true;
    sendState();
  });
  site.on('did-stop-loading', () => {
    // The page did not report a form: show it as it is instead of waiting forever.
    if (state.mode === 'login' && !state.login && !state.signingIn) state.login = { found: false, height: 0 };
    ask();
    sendState();
  });
  for (const name of ['did-start-loading', 'did-navigate-in-page', 'page-title-updated']) site.on(name, () => sendState());

  main = {
    win,
    /** The shell page says where the site page belongs; null hides it. Nothing of the shell may lie under it. */
    setSlot(slot) {
      const numbers = slot && ['x', 'y', 'width', 'height'].map((key) => Math.round(Number(slot[key])));
      const usable = numbers && numbers.every((n) => Number.isFinite(n) && n >= 0);
      if (usable) {
        const [x, y, width, height] = numbers;
        view.setBounds({ x, y, width, height });
      }
      const wasVisible = view.getVisible();
      if (!usable && site.isFocused()) win.webContents.focus(); // or the keyboard would still write into the hidden page
      view.setVisible(Boolean(usable));
      if (usable && !wasVisible) site.focus();
    },
    loginSeen(found, height) {
      state.signingIn = false;
      state.known = account.known;
      state.login = { found, height: Math.min(900, Math.max(0, Math.round(height) || 0)) };
      sendState();
    },
    /** News from read() in the portal page: the courses of a term, then the sessions of one after the other. */
    coursesSeen(message) {
      const { courses } = state;
      const { what } = message;
      if (!toRead.has(what)) return;
      if (Array.isArray(message.courses)) {
        const term = termOf(message.term);
        if (what === 'latest') courses.latest = term;
        const known = new Map(courses.items.map((course) => [course.id, course]));
        const found = message.courses.slice(0, 200)
          .map((course) => ({ id: text(course?.id, 40), title: text(course?.title, 120), term, failed: false }))
          .filter(({ id }) => what === 'latest' || !known.has(id) || known.get(id).visited || known.get(id).term === term);
        for (const course of found) course.sessions = known.get(course.id)?.sessions ?? null;
        const ids = new Set(found.map((course) => course.id));
        const others = courses.items.filter((old) => !ids.has(old.id) && (old.visited || old.term !== term));
        const age = (course) => course.term || courses.latest;
        courses.items = [...found, ...others].sort((a, b) => age(b).localeCompare(age(a)));
      }
      const course = message.id && courses.items.find((item) => item.id === message.id);
      if (course) Object.assign(course, message.failed ? { failed: true } : { sessions: cleanSessions(message.sessions, course.id), failed: false });
      if (message.done && message.failed && !renewed && what !== 'earlier') {
        renewed = true;
        load(HOME); // it stays in toRead
      } else if (message.done) {
        toRead.delete(what);
        asked.delete(what);
        if (what === 'latest') courses.failed = Boolean(message.failed);
        if (what === 'earlier') allTerms = !message.failed;
        if (!message.failed) renewed = false;
        // One after the other: the portal answers the requests of one user in turn, and this term comes first.
        if (what === 'latest' && !message.failed && !allTerms && courses.latest) toRead.add('earlier');
        ask();
      }
      markSaved();
      sendState();
    },
    /** The user has opened a course's own page on the portal. */
    sessionsSeen({ id, title, sessions, fresh }) {
      const { items } = state.courses;
      const name = text(title, 120).replace(/^جلسات درس\s*/, '');
      const key = text(id, 40) || name;
      let course = items.find((item) => item.id === key);
      if (!course) items.push(course = { id: key, title: name || 'درس', term: '', visited: true });
      Object.assign(course, { sessions: cleanSessions(sessions, key), failed: false });
      if (fresh) state.opened = { id: key, count: (state.opened?.count || 0) + 1 };
      markSaved();
      sendState();
    },
    isSite: (contents) => contents === site,
    courseOf: (url) => state.courses.items.find((course) => course.sessions?.some((item) => item.url === url)),
    open: (url, httpReferrer) => { site.loadURL(url, { httpReferrer }).catch(() => {}); },
    command(name, value) {
      const { items } = state.courses;
      const isEarlier = (term) => term !== state.courses.latest && items.some((course) => course.term && course.term === term);
      const download = (course, { url, title, closed }, kind) => { if (!closed) downloads.add({ url, title, kind, course: course.title }); };
      switch (name) {
        case 'ready': break;
        case 'back': if (site.navigationHistory.canGoBack()) site.navigationHistory.goBack(); break;
        case 'reload': state.error ? load(state.error.url) : site.reload(); break;
        case 'sign-in': load(HOME); break;
        case 'plain-login': state.plainLogin = Boolean(value); showLoginStyle(); break;
        case 'refresh':
          // Between two terms the latest one is empty, and an earlier one is shown: then the new one may have begun.
          if (isEarlier(value) && !items.some((course) => course.term === state.courses.latest)) toRead.add('latest');
          read(isEarlier(value) ? value : 'latest');
          break;
        case 'term': // an earlier term is looked at: its sessions are read the first time
          if (isEarlier(value) && !toRead.has(value) && items.some((course) => course.term === value && !course.sessions)) read(value);
          break;
        case 'sign-out': return signOut();
        case 'download':
        case 'download-sound': {
          const course = this.courseOf(value);
          if (course) download(course, course.sessions.find((item) => item.url === value), name === 'download' ? 'video' : 'sound');
          break;
        }
        case 'download-all': {
          const course = items.find((item) => item.id === value);
          course?.sessions?.filter((item) => !item.saved.video).forEach((item) => download(course, item, 'video'));
          break;
        }
        case 'play': if (this.courseOf(value)?.sessions.some((item) => item.url === value && !item.closed)) playSession(value); break;
        case 'report': { // for the maker of the app; the user sends it
          const course = this.courseOf(value);
          const item = course?.sessions.find((one) => one.url === value);
          if (item && !item.closed) downloads.report({ url: item.url, title: item.title, course: course.title });
          break;
        }
        case 'report-close': downloads.closeReport(value); break;
        case 'report-show': { const file = downloads.reportOf(value); if (file) shell.showItemInFolder(file); break; }
        case 'pause': downloads.pause(value); break;
        case 'resume': downloads.resume(value); break;
        case 'cancel': downloads.cancel(value); break;
        case 'retry': downloads.retry(value); break;
        case 'server-sign-in': if (downloads.find(value)?.signIn) signInToServer(downloads.find(value).door); break;
        // Saved files, by the address of their session: the page never names a file itself.
        case 'open-file':
        case 'show': {
          const file = files.get(value) || downloads.fileOf(value);
          if (file) name === 'show' ? shell.showItemInFolder(file) : shell.openPath(file);
          break;
        }
        case 'delete': return removeSaved(value);
        case 'folder': shell.openPath(app.getPath('downloads')); break;
        case 'log': return downloads.find(value)?.log.join('\n') ?? '';
        case 'look': setLook(value); break;
        case 'update-check': updates.check(true); break;
        case 'update-auto': updates.setAuto(Boolean(value)); break;
        case 'update-install': updates.install(); break;
        case 'update-later': updates.postpone(); break;
        case 'credit': openExternal(CREDIT); break;
        case 'contact': openExternal(CONTACT); break;
        default: return false;
      }
      sendState();
      return true;
    },
  };

  /** Moves what was saved of some sessions to the trash, after asking. again: they are then downloaded once more. */
  async function removeSaved({ urls, again } = {}) {
    const chosen = (Array.isArray(urls) ? urls.slice(0, 500) : []).flatMap((url) => {
      if (downloads.active.some((job) => job.url === url)) return [];
      const course = main.courseOf(url);
      const item = course?.sessions.find((one) => one.url === url);
      const job = downloads.jobs.find((one) => one.url === url && one.state === 'done' && one.kind !== 'report');
      if ((!item && !job) || (again && item?.closed)) return [];
      const from = item ? { url, title: item.title, course: course.title } : { url, title: job.title, course: job.course };
      const taken = new Set(course?.sessions.filter((one) => one !== item).map((one) => fileName(one.title)));
      const files = downloads.filesOf({ ...from, taken, listed: Boolean(item) });
      const kind = files.some((file) => file.endsWith('.mp4')) ? 'video' : 'sound';
      // What is not downloaded again stays: a sound file next to the video.
      return files.length ? [{ ...from, kind, name: item?.name || job.title, files: files.filter((file) => !again || kind === 'sound' || !file.endsWith('.mp3')) }] : [];
    });
    if (!chosen.length) return true;
    const fa = (number) => new Intl.NumberFormat('fa-IR').format(number);
    const lines = (files) => [...files.slice(0, 6).map((file) => path.basename(file)), ...(files.length > 6 ? [`و ${fa(files.length - 6)} فایل دیگر`] : [])].join('\n');
    const what = chosen.length === 1 ? `«${chosen[0].name}»` : `${fa(chosen.length)} جلسه`;
    const trash = process.platform === 'win32' ? 'سطل بازیافت (Recycle Bin)' : 'سطل زباله (Trash)';
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      message: again ? `${what} حذف و دوباره دانلود شود؟` : `${what} حذف شود؟`,
      detail: `${lines(chosen.flatMap((one) => one.files))}\n\nفایل‌ها به ${trash} می‌روند و از آنجا برمی‌گردند.`,
      buttons: ['انصراف', again ? 'حذف و دانلود دوباره' : 'حذف'],
      defaultId: 1,
      cancelId: 0,
    });
    if (choice !== 1) return false;
    const left = [];
    for (const { url, title, course, kind, files } of chosen) {
      const before = left.length;
      for (const file of files) {
        try { await shell.trashItem(file); } catch { if (fs.existsSync(file)) left.push(file); }
      }
      if (left.length > before) continue;
      downloads.forget(url);
      if (again) downloads.add({ url, title, kind, course });
    }
    markSaved();
    sendState();
    if (left.length && !win.isDestroyed()) {
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        message: `${fa(left.length)} فایل حذف نشد`,
        detail: `${lines(left)}\n\nشاید در برنامهٔ دیگری باز است. آن را ببندید و دوباره حذف کنید.`,
        buttons: ['باشد'],
      });
    }
    return true;
  }

  /** Asks before unfinished downloads are lost. */
  const mayStopDownloads = (detail, stop) => {
    const count = downloads.active.length;
    if (!count) return true;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      message: `${new Intl.NumberFormat('fa-IR').format(count)} دانلود هنوز تمام نشده است`,
      detail,
      buttons: ['ادامهٔ دانلود', stop],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) return false;
    downloads.cancelAll();
    return true;
  };

  async function signOut() {
    if (!mayStopDownloads('با خروج از حساب این دانلودها لغو می‌شوند.', 'لغو و خروج')) return true;
    account.forget();
    for (const window of signInWindows.values()) window.close();
    Object.assign(state, { mode: 'start', courses: noCourses(), opened: null, known: false });
    toRead.clear();
    toRead.add('latest');
    allTerms = false;
    sendState();
    await session.fromPartition(PORTAL_PARTITION).clearStorageData();
    load(HOME);
    return true;
  }

  win.on('focus', () => { markSaved(); sendState(); }); // files may have been moved or deleted meanwhile
  win.on('close', (event) => {
    if (mayStopDownloads('با بستن برنامه این دانلودها لغو می‌شوند.', 'لغو و بستن برنامه')) return;
    event.preventDefault();
    updates.restart = false;
  });
  // One window is the whole app: hidden conversions must not keep it running.
  win.on('closed', () => {
    main = null;
    sendState = () => {};
    if (!site.isDestroyed()) site.close();
    app.quit();
  });

  win.loadURL('app://shell/shell.html');
  load(HOME);
}

// ---------------------------------------------------------------- messages from pages

const frameUrl = (event) => event.senderFrame?.url || '';
const isAppPage = (event, host) => frameUrl(event).startsWith(`app://${host}/`);
const text = (value, length) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, length);

/** latest: the term the portal is in, such as "1405-1", or "" if it does not say. Items without a term belong to it. */
const noCourses = () => ({ items: [], latest: '', reading: ['latest'], failed: false });
const termOf = ({ year, part } = {}) => (Number.isInteger(year) && year > 1300 && year < 1600 && [1, 2, 3].includes(part) ? `${year}-${part}` : '');

/**
 * Sessions from a page of the portal. Their titles become file names, so no two may be the same.
 * The portal gives no link for some: they are "closed", and get a made-up address, which only says which one it is.
 */
function cleanSessions(list, course) {
  const titles = new Set();
  return (Array.isArray(list) ? list : []).slice(0, 500).flatMap((item) => {
    const closed = item?.url === null;
    const link = recordingUrl(item?.url);
    const full = text(item?.title, 200);
    if (!(link || closed) || !full) return [];
    let title = full;
    for (let n = 2; titles.has(title); n++) title = `${full} - ${n}`;
    titles.add(title);
    const url = closed ? `closed:${course}/${title}` : link;
    return [{ url, closed, title, name: text(item.name, 200) || title, date: text(item.date, 40), minutes: text(item.minutes, 10), saved: { video: false, sound: false } }];
  });
}

/** A recording address from a page, or null. Always https, like the extension. */
function recordingUrl(raw) {
  try {
    const url = new URL(String(raw));
    url.protocol = 'https:';
    return isPortalUrl(url.href) ? url.href : null;
  } catch {
    return null;
  }
}

ipcMain.handle('site:style', (event) => (isPortalPage(frameUrl(event)) ? stylesFor(frameUrl(event)) : null));

ipcMain.handle('site:download-session', (event, message) => {
  if (!isPortalUrl(frameUrl(event))) return { ok: false, error: 'صفحه مجاز نیست' };
  const url = recordingUrl(message?.url);
  if (!url) return { ok: false, error: 'نشانی جلسه مجاز نیست' };
  downloads.add({ url, title: text(message.title, 200) || 'session', course: main?.courseOf(url)?.title });
  return { ok: true };
});

ipcMain.on('site:sessions', (event, message) => {
  if (main?.isSite(event.sender) && isPortalUrl(frameUrl(event)) && message) main.sessionsSeen(message);
});
ipcMain.on('site:courses', (event, message) => {
  if (main?.isSite(event.sender) && frameUrl(event).startsWith(HOME) && message) main.coursesSeen(message);
});

ipcMain.on('site:login', (event, message) => {
  if (main?.isSite(event.sender) && modeFor(frameUrl(event)) === 'login') main.loginSeen(Boolean(message?.found), Number(message?.height));
});

/** Whose sign-in page has sent this message? Only the page of a window itself counts, never a frame in it. */
const signInPage = (event) => (event.senderFrame === event.sender.mainFrame ? signInPlace(frameUrl(event)) : null);

// What the user has just sent to the portal. It is kept only once the portal has opened.
ipcMain.on('site:typed', (event, message) => {
  if (signInPage(event) !== 'portal' || !main?.isSite(event.sender)) return;
  const [user, password] = [message?.user, message?.password].map((value) => String(value ?? '').slice(0, 200));
  account.typed = user && password ? { user, password } : null;
});

// A sign-in page is open and asks whether the app can fill it in.
ipcMain.handle('site:account', (event, needsMore) => {
  const place = signInPage(event);
  if (!place || (place === 'portal' && !main?.isSite(event.sender))) return null;
  const { host } = new URL(frameUrl(event));
  const answer = account.request(host, event.sender.id, needsMore === true);
  if (place === 'portal') {
    account.typed = null; // the form is back, so that was not accepted
    if (account.refused.has(host)) account.forget();
  } else if (!answer?.send) {
    const win = signInWindows.get(host);
    if (win?.webContents === event.sender) win.show();
  }
  return answer;
});
ipcMain.on('site:server-open', (event) => {
  if (signInPage(event) !== 'server') return;
  account.accept(new URL(frameUrl(event)).host, event.sender.id);
  serverOpened.add(event.sender.id);
});

ipcMain.handle('shell:command', (event, name, value) => (isAppPage(event, 'shell') && main ? main.command(name, value) : false));
ipcMain.on('shell:slot', (event, slot) => { if (isAppPage(event, 'shell')) main?.setSlot(slot); });
ipcMain.handle('converter:facts', (event) => (isAppPage(event, 'converter') ? downloads.factsFor(event.sender) : null));
ipcMain.on('converter:message', (event, type, value) => {
  if (isAppPage(event, 'converter')) downloads.receive(event.sender, type, value);
});

// ---------------------------------------------------------------- menu

function buildMenu() {
  const onSite = (action) => (_item, win) => {
    if (win && win === main?.win) main.command(action);
    else if (win && action === 'reload') win.webContents.reload();
    else if (win?.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
  };
  return Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [
        { role: 'about', label: 'دربارهٔ برنامه' }, { type: 'separator' },
        { role: 'hide', label: 'پنهان کردن' }, { role: 'hideOthers', label: 'پنهان کردن بقیه' }, { type: 'separator' },
        { role: 'quit', label: 'خروج' },
      ],
    }] : []),
    {
      label: 'ویرایش',
      submenu: [
        { role: 'undo', label: 'واگرد' }, { role: 'redo', label: 'از نو' }, { type: 'separator' },
        { role: 'cut', label: 'برش' }, { role: 'copy', label: 'کپی' }, { role: 'paste', label: 'چسباندن' }, { role: 'selectAll', label: 'انتخاب همه' },
      ],
    },
    {
      label: 'نمایش',
      submenu: [
        { label: 'بازگشت', accelerator: 'CmdOrCtrl+[', click: onSite('back') },
        { label: 'بارگذاری دوباره', accelerator: 'CmdOrCtrl+R', click: onSite('reload') },
        { type: 'separator' }, { role: 'togglefullscreen', label: 'تمام‌صفحه' },
      ],
    },
    { label: 'پنجره', submenu: [{ role: 'minimize', label: 'کوچک کردن' }, { role: 'close', label: 'بستن' }] },
  ]);
}

// ---------------------------------------------------------------- start

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showMain);
  app.on('will-quit', () => updates.finish());
  if (process.platform === 'win32') app.setAppUserModelId('ir.adobeconnect.downloader'); // as in the shortcuts: notifications need it

  app.whenReady().then(() => {
    readLook();
    account = new Account(path.join(app.getPath('userData'), 'account'));
    // Registered on the default session only, so university pages cannot reach app:// at all.
    session.defaultSession.protocol.handle('app', handleAppRequest);
    session.defaultSession.on('will-download', (_event, item, contents) => downloads.save(item, contents));
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    const portal = session.fromPartition(PORTAL_PARTITION);
    portal.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'fullscreen'));
    portal.on('will-download', fileBehindSignIn);
    Menu.setApplicationMenu(buildMenu());
    nativeTheme.on('updated', () => main?.win.setBackgroundColor(background()));
    updates.start();
    createMainWindow();
  });
}
