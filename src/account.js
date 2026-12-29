'use strict';

// The user's own name and password, for signing in again by itself: to the portal, and once to each recording server.
// Encrypted by the system (Keychain on macOS, DPAPI on Windows). Without that they stay in memory only.
const { safeStorage } = require('electron');
const fs = require('node:fs');

const PAUSE = 60000; // a page that keeps coming back must not start a sign-in every time

class Account {
  /** @param {string} file where the encrypted sign-in is kept */
  constructor(file) {
    this.file = file;
    this.typed = null; // sent to the university just now, not accepted yet
    this.value = undefined; // undefined: the file has not been read yet
    this.tries = new Map(); // host and page → { at, accepted }
    this.refused = new Set(); // hosts that did not accept it
  }

  read() {
    if (this.value !== undefined) return this.value;
    this.value = null;
    try {
      const { user, password } = JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file)));
      if (user && password) this.value = { user, password };
    } catch { /* never saved, or the system does not hand out its key */ }
    return this.value;
  }

  get known() { return Boolean(this.read()); }
  get encrypted() { return safeStorage.isEncryptionAvailable(); }

  /** May this server still be tried? */
  ready(host) { return this.known && !this.refused.has(host); }

  /**
   * What to fill in on a sign-in page of this host, or null if the user has to do it. The same page asking again
   * means it was refused. There is no second try, because the university locks accounts.
   */
  request(host, page, needsMore) {
    const key = host + ' ' + page;
    const last = this.tries.get(key);
    if (last && !last.accepted) {
      this.tries.delete(key);
      this.refused.add(host);
    }
    if (!this.ready(host)) return null;
    // With a captcha in the form, or right after another sign-in, it is filled in but the user has to send it.
    const send = !needsMore && !(last && Date.now() - last.at < PAUSE);
    if (send) this.tries.set(key, { at: Date.now(), accepted: false });
    return { ...this.read(), send };
  }

  /** The page behind the sign-in has opened. */
  accept(host, page) {
    const last = this.tries.get(host + ' ' + page);
    if (last) last.accepted = true;
  }

  /** Only a password that has just opened the portal is worth keeping. */
  keepTyped() {
    if (!this.typed) return;
    const before = this.read();
    const same = before?.user === this.typed.user && before.password === this.typed.password;
    this.value = this.typed;
    this.typed = null;
    if (same) return;
    this.refused.clear();
    try {
      if (this.encrypted) fs.writeFileSync(this.file, safeStorage.encryptString(JSON.stringify(this.value)), { mode: 0o600 });
    } catch { /* it stays in memory */ }
  }

  forget() {
    this.typed = null;
    this.value = null;
    this.tries.clear();
    this.refused.clear();
    fs.rmSync(this.file, { force: true });
  }
}

module.exports = { Account };
