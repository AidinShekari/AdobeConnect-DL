'use strict';

// Styles added to university pages: the Vazirmatn font everywhere, and a plain form for the sign-in page.
// They are inserted as user styles, so "!important" here also wins over Bootstrap's own "!important".
const fs = require('node:fs');
const path = require('node:path');

const font = fs.readFileSync(path.join(__dirname, 'fonts', 'Vazirmatn.woff2')).toString('base64');

const FONT_FACE = `@font-face {
  font-family: "Vazirmatn"; font-weight: 100 900; font-display: swap;
  src: url(data:font/woff2;base64,${font}) format("woff2");
}`;

// Icon fonts draw their icons through font-family, so those elements keep theirs.
const NOT_ICON = ['.fa', '.fas', '.far', '.fab', '.fal', '.glyphicon', '.material-icons', '[class^="fa-"]', '[class*=" fa-"]',
  '[class^="icon-"]', '[class*=" icon-"]'].map((s) => `:not(${s})`).join('');
const PORTAL_FONT = `body, body *${NOT_ICON} { font-family: "Vazirmatn", Tahoma, sans-serif !important; }`;

// The form lies in a card of the app's page, so it has the card's colours: HeroUI's surface and fields.
const LOGIN_FORM = `
:root { --page: #ffffff; --field: #ebebec; --line: #dedee0; --text: #18181b; --muted: #6b6b73; --link: #12659c; color-scheme: light dark; }
@media (prefers-color-scheme: dark) {
  :root { --page: #18181b; --field: #27272a; --line: #3f3f46; --text: #fcfcfc; --muted: #9f9fa9; --link: #7cbbe6; }
}
html, body { background: var(--page) !important; color: var(--text) !important; overflow-x: hidden !important; }
/* The app makes room for the whole form. Until it has, a scroll bar would push the fields together for a moment. */
html { scrollbar-width: none !important; }
main { display: block !important; min-height: 0 !important; padding: 0 !important; }
/* Every box around the fields is as wide as the page: the site's columns would make the fields narrower than the button. */
main > .container, main > .container > .row, main > .container > .row > div, .login-card, .login-card > div:first-child,
.login-form, .login-form .form-group, .login-form .form-group > div {
  display: block !important; box-sizing: border-box !important; width: 100% !important; max-width: none !important; margin: 0 !important; padding: 0 !important;
}
.login-card { background: none !important; box-shadow: none !important; border: 0 !important; }
.login-card > .left-side, .login-card h1, .login-card h2 { display: none !important; }
.login-card > div:first-child { padding: 2px !important; }
.login-form .form-group { margin: 0 0 12px !important; }
.login-form .form-group:last-of-type { margin: 0 !important; }
.login-form .input-group {
  box-sizing: border-box !important; display: flex !important; align-items: center !important; flex-wrap: nowrap !important; gap: 12px !important;
  width: 100% !important; height: 44px !important; margin: 0 !important; padding: 0 12px !important;
  background: var(--field) !important; border: 0 !important; border-radius: 12px !important;
}
.login-form .input-group:focus-within { box-shadow: 0 0 0 2px #167abc !important; }
.login-form input.form-control {
  flex: 1 !important; min-width: 0 !important; height: 40px !important; padding: 0 !important; font-size: 15px !important;
  background: none !important; color: var(--text) !important; box-shadow: none !important;
}
.login-form input::placeholder { color: var(--muted) !important; opacity: 1 !important; }
.login-form input:-webkit-autofill { -webkit-text-fill-color: var(--text) !important; box-shadow: 0 0 0 40px var(--field) inset !important; }
.login-form .input-group i { color: var(--muted) !important; font-size: 16px !important; }
.login-form .btn {
  /* Without this, macOS draws its own grey button: only the page's styles turn that off by themselves, not user styles. */
  appearance: none !important;
  box-sizing: border-box !important; display: flex !important; align-items: center !important; justify-content: center !important; width: 100% !important; min-height: 44px !important;
  margin: 0 !important; padding: 8px 16px !important; border-radius: 22px !important; font-size: 15px !important; line-height: 24px !important; font-weight: 500 !important;
  text-align: center !important; text-decoration: none !important; white-space: normal !important; box-shadow: none !important; cursor: pointer !important;
}
.login-form .btn-primary { background: #167abc !important; border: 0 !important; color: #fff !important; }
.login-form .btn-primary:hover { background: #12659c !important; }
.login-form .btn-outline-primary { background: none !important; border: 1px solid var(--line) !important; color: var(--text) !important; font-size: 14px !important; }
.login-form .btn-outline-primary:hover { background: var(--field) !important; }
/* the last part of the selector above would win otherwise */
.login-form .form-group > .forget-pass { text-align: start !important; padding: 12px 0 0 !important; }
.login-form a:not(.btn) { color: var(--link) !important; font-size: 14px !important; text-decoration: none !important; }
.login-form a:not(.btn):hover { text-decoration: underline !important; }
.login-form a:focus-visible, .login-form .btn:focus-visible { outline: 2px solid #167abc !important; outline-offset: 2px !important; }
`;

// Adobe Connect's own sign-in page. Only its body has the class loginClass, so recordings are not touched.
// The Persian words are drawn over the English ones: the form itself, and what it sends, stays the server's.
// The page has no doctype. Chromium then compares class names and ids in lower case, so they are written that way here.
const CONNECT_LOGIN = `
body.loginclass { --page: #f5f5f5; --field: #ffffff; --line: #17171724; --text: #18181b; --muted: #6b6b73; --link: #12659c; color-scheme: light dark; }
@media (prefers-color-scheme: dark) {
  body.loginclass { --page: #060607; --field: #18181b; --line: #ffffff24; --text: #fcfcfc; --muted: #9f9fa9; --link: #7cbbe6; }
}
body.loginclass, body.loginclass * { font-family: "Vazirmatn", Tahoma, sans-serif !important; font-style: normal !important; box-sizing: border-box !important; }
body.loginclass { background: var(--page) !important; color: var(--text) !important; direction: rtl !important; margin: 0 !important; overflow-x: hidden !important; }
body.loginclass :is(#systemcontainer, #loginbgcolorx, #loginformx, .main-login-form, #loginsection, #formcontainer, .login-page-footer) {
  display: block !important; position: static !important; float: none !important; width: 100% !important; min-width: 0 !important; max-width: none !important;
  height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; background: none !important; text-align: start !important; color: var(--text) !important; overflow: visible !important;
}
body.loginclass #loginbgcolorx { max-width: 400px !important; margin: 0 auto !important; padding: 32px 24px 24px !important; }
body.loginclass :is(.side-logo, .login-page-header, .horizontal-line, #loginlogo, #breadcrumb, .login-form-remember-me, .loginhelp, .copy-right, .login-page-footer img) { display: none !important; }
body.loginclass #loginsection::before { content: "ورود به سرور ضبط"; display: block; font-size: 20px; line-height: 32px; font-weight: 600; }
body.loginclass #formcontainer::before { content: "نام کاربری و رمز عبور همان پرتال است"; display: block; margin: 4px 0 24px; font-size: 14px; line-height: 24px; color: var(--muted); }
body.loginclass :is(label#username, label#password) { display: block !important; position: static !important; width: auto !important; margin: 0 0 8px !important; padding: 0 !important; font-size: 0 !important; line-height: 0 !important; }
body.loginclass label#username::before { content: "نام کاربری"; }
body.loginclass label#password::before { content: "رمز عبور"; }
body.loginclass :is(label#username, label#password)::before { font-size: 14px; line-height: 24px; color: var(--text); }
body.loginclass input.login-textfield {
  appearance: none !important; display: block !important; position: static !important; width: 100% !important; height: 44px !important; margin: 0 0 16px !important; padding: 0 12px !important;
  background: var(--field) !important; color: var(--text) !important; border: 1px solid var(--line) !important; border-radius: 12px !important; box-shadow: none !important; outline: 0 !important; font-size: 15px !important;
}
body.loginclass input.login-textfield:focus { border-color: #167abc !important; box-shadow: 0 0 0 1px #167abc !important; }
body.loginclass input.login-textfield::placeholder { color: transparent !important; }
body.loginclass input.login-textfield:-webkit-autofill { -webkit-text-fill-color: var(--text) !important; box-shadow: 0 0 0 40px var(--field) inset !important; }
body.loginclass .login-form-placeholder { position: relative !important; width: 100% !important; height: 44px !important; margin: 16px 0 0 !important; padding: 0 !important; }
body.loginclass #login-button {
  appearance: none !important; display: block !important; position: static !important; width: 100% !important; height: 44px !important; margin: 0 !important; padding: 0 !important; float: none !important;
  background: #167abc !important; border: 0 !important; border-radius: 22px !important; font-size: 0 !important; cursor: pointer !important;
}
body.loginclass #login-button:hover { background: #12659c !important; }
body.loginclass .login-form-placeholder::after {
  content: "ورود"; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 15px; font-weight: 500; pointer-events: none;
}
body.loginclass .login-form-remember-me-placeholder { display: block !important; width: 100% !important; height: auto !important; margin: 0 0 16px !important; padding: 0 !important; }
body.loginclass .login-form-forgot-password { position: static !important; float: none !important; width: auto !important; margin: 0 !important; padding: 0 !important; }
body.loginclass .login-form-forgot-password a { position: static !important; font-size: 0 !important; color: var(--link) !important; }
body.loginclass .login-form-forgot-password a::before { content: "فراموشی رمز عبور"; font-size: 14px; line-height: 24px; }
body.loginclass :is(#login-button, a):focus-visible { outline: 2px solid #167abc !important; outline-offset: 2px !important; }
body.loginclass #loginbgcolorx .login-page-footer { margin-top: 24px !important; }
body.loginclass #toudiv, body.loginclass #toudiv * { direction: ltr !important; text-align: start !important; font-size: 12px !important; line-height: 20px !important; color: var(--muted) !important; }
`;

/** Styles for one page of the site, chosen by its address. */
function stylesFor(raw) {
  const { hostname } = new URL(raw);
  // On recordings only the app's own box uses the font; Adobe Connect's player keeps its look.
  if (/^webinar\d*\./.test(hostname)) return { base: FONT_FACE + CONNECT_LOGIN };
  const base = FONT_FACE + PORTAL_FONT;
  return hostname === 'oauth.um.ac.ir' ? { base, login: LOGIN_FORM } : { base };
}

module.exports = { stylesFor };
