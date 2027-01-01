'use strict';

const path = require('node:path');

const SIGN_IN_HOST = 'oauth.um.ac.ir';

function portalHost(raw) {
  try {
    const url = new URL(raw);
    const inside = url.hostname === 'um.ac.ir' || url.hostname.endsWith('.um.ac.ir');
    return inside && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Addresses that may receive the sign-in cookies through the bridge: https only, like the extension. */
const isPortalUrl = (raw) => portalHost(raw)?.protocol === 'https:';

/** Pages that may open inside the app. Plain http is allowed because the portal still links to it. */
const isPortalPage = (raw) => ['https:', 'http:'].includes(portalHost(raw)?.protocol);

/**
 * May a page at `from` move to `to` inside the app?
 * The sign-in page can hand over to an outside identity service (the national e-government portal), which then
 * walks through its own pages and returns. Those steps must stay in the app or the sign-in is lost.
 */
function mayNavigate(from, to) {
  if (isPortalPage(to) || to === 'about:blank') return true;
  if (!/^https:\/\//i.test(to) || !/^https:\/\//i.test(from)) return false;
  const page = portalHost(from);
  return !page || page.hostname === SIGN_IN_HOST;
}

/**
 * Which screen of the app a site page belongs to.
 * login: the university's sign-in form. step: another page on the way in. main: the portal itself.
 */
function modeFor(raw) {
  const page = portalHost(raw);
  if (!page) return 'step';
  if (page.hostname === SIGN_IN_HOST) return 'login';
  return /UserRecoveryPass/i.test(page.pathname) ? 'step' : 'main';
}

/** Did the recording server answer with its sign-in page (or refuse) where a recording's index was expected? */
const asksForSignIn = (status, body) => status === 401 || status === 403 || /<html[\s>]/i.test(body.slice(0, 2000));

/** The sign-in page of a recording server, where other pages are possible too. */
const isSignInPage = (body) => /<title>[^<]*\blogin\s*</i.test(body.slice(0, 2000));

/**
 * Whose sign-in page may get the user's password: the portal's ("portal") or a recording server's ("server").
 * Exact names only: a page elsewhere under um.ac.ir has nothing to do with it.
 */
function signInPlace(raw) {
  const page = portalHost(raw);
  if (page?.protocol !== 'https:' || page.port) return null;
  if (page.hostname === SIGN_IN_HOST) return 'portal';
  return /^webinar\d*\.um\.ac\.ir$/.test(page.hostname) ? 'server' : null;
}

/** Text from the university as a file or folder name that Windows and macOS both accept. */
function fileName(text) {
  const name = String(text).replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) || !name ? 'class ' + name : name;
}

/** First free name for files that belong together: "class.mp4" and "class.pdf", then "class (1).mp4" and "class (1).pdf", … */
function uniqueFiles(folder, name, endings, taken) {
  for (let n = 0; ; n++) {
    const files = endings.map((ending) => path.join(folder, name + (n ? ` (${n})` : '') + ending));
    if (!files.some(taken)) return files;
  }
}

module.exports = { isPortalUrl, isPortalPage, mayNavigate, modeFor, asksForSignIn, isSignInPage, signInPlace, fileName, uniqueFiles };
