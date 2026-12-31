'use strict';

// New versions of the app. It looks for one on the release page, fetches it while no class is being downloaded, and puts
// it in place when the app closes. latest.json lies next to the files of every release; build/latest.js makes it.
const { app, net, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('original-fs'); // Electron's own fs takes the app.asar in a new version for a folder
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');

const RELEASES = 'https://github.com/AidinShekari/AdobeConnect-DL/releases';
const FIRST = 1500;
const NEXT = 6 * 3600000;
const AFTER_FAILURE = 30 * 60000;
const SILENCE = 60000; // no data for so long: the connection is dead

const runTool = promisify(execFile);
const isVersion = (text) => /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(text);
/** Is version a newer than version b? */
function isNewer(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  const at = left.findIndex((part, i) => part !== right[i]);
  return at !== -1 && left[at] > right[at];
}

/** The app's folder on macOS, which is replaced as a whole. */
const bundle = path.resolve(process.execPath, '../../..');

function canWrite(folder) {
  try {
    fs.rmdirSync(fs.mkdtempSync(path.join(folder, '.write-'))); // on Windows only trying tells
    return true;
  } catch { return false; }
}

/**
 * How this copy of the app can be replaced.
 * setup: the Windows installer does it. bundle: the app does it itself. image: the user drags it from the disk image.
 * page: not at all, so the release page is opened (the Windows ZIP, or the app started from its source).
 */
function wayToInstall() {
  if (!app.isPackaged) return 'page';
  if (process.platform === 'win32') {
    const { dir, name } = path.parse(process.execPath);
    return fs.existsSync(path.join(dir, `Uninstall ${name}.exe`)) ? 'setup' : 'page';
  }
  if (process.platform !== 'darwin') return 'page';
  // Started from the disk image, or from the read-only place where macOS runs an app that was never moved.
  const fixed = bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/');
  return !fixed && canWrite(path.dirname(bundle)) && canWrite(bundle) ? 'bundle' : 'image';
}

class Updates {
  /** @param {{ onChange: () => void, busy: () => boolean, tell: (version: string, ready: boolean) => void, close: () => void }} options */
  constructor({ onChange, busy, tell, close }) {
    Object.assign(this, { onChange, busy, tell, close });
    this.phase = 'none'; // checking, unchecked (that failed), current, available, loading, failed (loading did) or ready
    this.asked = false; // did the user ask for this check? Otherwise only good news is shown
    this.wanted = false; // the user has said yes: install it as soon as it is here
    this.restart = false; // open the app again after the update
    this.news = 0; // goes up whenever the window has to tell about the new version: at every start, until it is installed
    this.newsAt = 0;
    this.percent = 0;
    this.latest = null; // { version, notes, file: { name, size, sha512 } }
    this.updated = null; // { version, notes }: this start is the first one of a new version
  }

  get file() { return path.join(this.folder, this.latest.file.name); }

  get state() {
    const { phase, asked, wanted, news, percent, latest, updated, way, byHand, atQuit } = this;
    return {
      phase, asked, wanted, news, percent, updated, byHand, atQuit, current: app.getVersion(), auto: this.kept?.auto !== false,
      version: latest?.version ?? '', notes: latest?.notes ?? [], size: latest?.file?.size ?? 0, page: way === 'page' || Boolean(latest && !latest.file),
    };
  }

  start() {
    this.folder = path.join(app.getPath('userData'), 'updates');
    this.store = path.join(app.getPath('userData'), 'update.json');
    try { this.kept = JSON.parse(fs.readFileSync(this.store, 'utf8')); } catch { /* the first start */ }
    // auto: update without being asked. told: the version of the last notification. installing: what the last run left to
    // be installed. stuck: a version that did not get installed, which must not be tried again at every closing.
    // latest: the new version of the last check, so that the next start tells about it at once, also without a connection.
    this.kept = this.kept && typeof this.kept === 'object' ? this.kept : {};
    this.way = wayToInstall();
    // A copy for all users of a Windows computer asks for the administrator. That must not come out of nothing.
    this.atQuit = this.way === 'bundle' || (this.way === 'setup' && canWrite(path.dirname(process.execPath)));
    const { installing } = this.kept;
    if (installing) {
      if (installing.version === app.getVersion()) {
        this.updated = installing;
        this.keep({ stuck: undefined });
      } else if (isNewer(installing.version, app.getVersion())) this.keep({ stuck: installing.version });
      this.keep({ installing: undefined });
    }
    if (this.updated) this.clear();
    const { latest } = this.kept;
    if (isVersion(latest?.version) && isNewer(latest.version, app.getVersion())) {
      Object.assign(this, { latest, phase: 'available' });
      this.remind();
    }
    this.checkIn(FIRST);
  }

  keep(values) {
    Object.assign(this.kept, values);
    try { fs.writeFileSync(this.store, JSON.stringify(this.kept)); } catch { /* it then holds until the app is closed */ }
  }

  /** This version did not install itself, so the user sees the installer or the disk image. */
  get byHand() { return this.way === 'image' || Boolean(this.latest && this.kept?.stuck === this.latest.version); }

  set(phase) {
    this.phase = phase;
    this.onChange();
  }

  setAuto(auto) {
    this.keep({ auto });
    this.wake();
  }

  async check(asked = false) {
    this.asked = asked;
    const fetching = () => ['loading', 'ready'].includes(this.phase); // nothing newer is looked for then
    const due = () => asked || Date.now() - this.newsAt >= NEXT - 60000; // an app that stays open is reminded too
    if (this.looking || fetching()) {
      if (fetching() && due()) this.remind();
      if (!this.looking) this.checkIn(NEXT);
      return this.onChange();
    }
    this.looking = true;
    if (asked) this.set('checking');
    let wait = NEXT;
    try {
      const latest = await this.readLatest();
      if (!fetching()) { // otherwise the user has said yes meanwhile
        const known = this.latest?.version;
        this.latest = latest;
        this.keep({ latest: latest ?? undefined });
        this.tried = false;
        if (!latest) this.clear();
        else if (latest.version !== known || due()) this.remind();
        this.phase = latest ? 'available' : 'current';
      }
    } catch {
      wait = AFTER_FAILURE;
      if (!fetching() && (!this.latest || asked)) this.phase = 'unchecked'; // otherwise what was found earlier still holds
    }
    this.looking = false;
    this.checkIn(wait);
    this.onChange();
    this.wake();
    if (this.phase === 'available') this.announce(false);
  }

  checkIn(time) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), time);
  }

  remind() {
    this.news++;
    this.newsAt = Date.now();
  }

  clear() { fs.rm(this.folder, { recursive: true, force: true }, () => {}); }

  /** The newest release, or null if this is it. */
  async readLatest() {
    const answer = await net.fetch(`${RELEASES}/latest/download/latest.json`, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (!answer.ok) throw new Error('status ' + answer.status);
    const { version, notes, files } = await answer.json();
    if (!isVersion(version)) throw new Error('no version');
    if (!isNewer(version, app.getVersion())) return null;
    const { name, size, sha512 } = files?.[`${process.platform}-${process.arch}`] ?? {};
    const usable = /^[\w-][\w.-]*\.(exe|dmg)$/.test(name) && Number.isSafeInteger(size) && size > 0 && size < 1e9 && /^[0-9a-f]{128}$/.test(sha512);
    return {
      version,
      notes: (Array.isArray(notes) ? notes : []).slice(0, 6).map((note) => String(note).replace(/\s+/g, ' ').slice(0, 240)),
      file: usable ? { name, size, sha512 } : null,
    };
  }

  /** Called whenever something has changed: fetches the new version once nothing else needs the connection. */
  wake() {
    if (this.phase !== 'available' || this.tried || this.kept.auto === false || this.state.page || this.busy()) return;
    this.load();
  }

  async load() {
    if (!['available', 'failed'].includes(this.phase) || !this.latest?.file || this.state.page) return;
    this.tried = true;
    this.percent = 0;
    this.set('loading');
    try {
      fs.mkdirSync(this.folder, { recursive: true });
      await this.closeImage(); // still open if the app was killed while it unpacked
      for (const name of fs.readdirSync(this.folder)) {
        if (![this.latest.file.name, this.latest.file.name + '.part'].includes(name)) fs.rmSync(path.join(this.folder, name), { recursive: true, force: true });
      }
      if (!await this.isWhole(this.file)) await this.download();
      if (this.way === 'bundle' && !this.byHand) await this.unpack();
      this.set('ready');
      if (this.wanted) this.apply();
      else this.announce(true);
    } catch (error) {
      console.error('update:', error.message);
      const phase = this.wanted ? 'failed' : 'available'; // what arrived so far is kept, and the next try goes on from there
      this.wanted = false;
      this.set(phase);
      this.checkIn(AFTER_FAILURE);
    }
  }

  async isWhole(file) {
    const { size, sha512 } = this.latest.file;
    try { if (fs.statSync(file).size !== size) return false; } catch { return false; }
    const hash = crypto.createHash('sha512');
    for await (const data of fs.createReadStream(file)) hash.update(data);
    return hash.digest('hex') === sha512;
  }

  async download() {
    const { version, file: { name, size } } = this.latest;
    const part = this.file + '.part';
    let got = 0;
    try { got = fs.statSync(part).size; } catch { /* nothing yet */ }
    if (got >= size) got = 0;
    const stop = new AbortController();
    let timer = setTimeout(() => stop.abort(), SILENCE);
    // The address is put together here, so the list can only name a file of this project's own release.
    const answer = await net.fetch(`${RELEASES}/download/v${version}/${name}`, { credentials: 'omit', cache: 'no-store', signal: stop.signal, headers: got ? { Range: `bytes=${got}-` } : {} });
    if (!answer.ok || !answer.body) throw new Error('status ' + answer.status);
    if (answer.status !== 206) got = 0;
    const show = () => {
      const percent = Math.floor(100 * got / size);
      if (percent === this.percent) return;
      this.percent = percent;
      this.onChange();
    };
    try {
      await pipeline(answer.body, async function* (source) {
        for await (const data of source) {
          clearTimeout(timer);
          timer = setTimeout(() => stop.abort(), SILENCE);
          got += data.length;
          if (got > size) throw new Error('too long');
          show();
          yield data;
        }
      }, fs.createWriteStream(part, { flags: got ? 'a' : 'w', mode: 0o600 }));
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
    if (got < size) throw new Error('too short');
    if (!await this.isWhole(part)) {
      fs.rmSync(part, { force: true });
      throw new Error('not the file of the release');
    }
    fs.renameSync(part, this.file);
  }

  get image() { return path.join(this.folder, 'image'); }

  async closeImage() {
    if (fs.existsSync(this.image)) await runTool('/usr/bin/hdiutil', ['detach', this.image, '-force']).catch(() => {});
  }

  /** macOS: takes the new app out of its disk image, so that closing only has to swap two folders. */
  async unpack() {
    const { image } = this;
    const fresh = path.join(this.folder, 'new.app');
    await runTool('/usr/bin/hdiutil', ['attach', this.file, '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', image]);
    try {
      const name = fs.readdirSync(image).find((entry) => entry.endsWith('.app'));
      await runTool('/usr/bin/ditto', [path.join(image, name), fresh]);
    } finally {
      await this.closeImage();
    }
    await runTool('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
    const read = async (key, app) => (await runTool('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents/Info.plist')])).stdout.trim();
    if (await read('CFBundleShortVersionString', fresh) !== this.latest.version) throw new Error('another version in the image');
    if (await read('CFBundleIdentifier', fresh) !== await read('CFBundleIdentifier', bundle)) throw new Error('another app in the image');
  }

  announce(ready) {
    const { version } = this.latest;
    const later = !ready && !this.tried && !this.state.page && this.kept.auto !== false; // it waits for a class: told once it is there
    if (later || this.phase === 'loading' || this.kept.told === version) return;
    this.keep({ told: version });
    this.tell(version, ready);
  }

  /** The user says yes: one click fetches the new version, closes the app and opens the new one. */
  install() {
    if (this.state.page) return shell.openExternal(RELEASES + '/latest');
    this.wanted = true;
    if (this.phase === 'ready') return this.apply();
    this.onChange();
    return this.load(); // does nothing if it is on its way already
  }

  /** The user says later. */
  postpone() {
    this.wanted = false;
    this.onChange();
  }

  apply() {
    this.wanted = false;
    this.onChange();
    if (this.byHand && this.way !== 'setup') return shell.openPath(this.file);
    this.restart = true;
    return this.close(); // asks about unfinished downloads
  }

  /** The app is closing: the new version takes its place. */
  finish() {
    if (this.phase !== 'ready' || !(this.restart || (this.atQuit && !this.byHand))) return;
    const { version, notes } = this.latest;
    this.keep({ installing: { version, notes } });
    try {
      if (this.way === 'setup') this.runSetup();
      else if (this.way === 'bundle') this.swap();
    } catch (error) {
      console.error('update:', error.message);
    }
  }

  runSetup() {
    const { size, sha512 } = this.latest.file;
    const data = fs.readFileSync(this.file);
    if (data.length !== size || crypto.createHash('sha512').update(data).digest('hex') !== sha512) throw new Error('the file has changed');
    // The words of electron-builder's installer: /S shows nothing, --updated keeps the folder and the shortcuts.
    const words = this.byHand ? ['--updated'] : ['/S', '--updated', ...(this.restart ? ['--force-run'] : [])];
    spawn(this.file, words, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  }

  swap() {
    const old = path.join(this.folder, 'old.app'); // still in use by this run; the next one removes it
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(bundle, old);
    try {
      fs.renameSync(path.join(this.folder, 'new.app'), bundle);
    } catch (error) {
      fs.renameSync(old, bundle);
      throw error;
    } finally {
      if (this.restart) {
        spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; app="$1"; shift; exec /usr/bin/open "$app" --args "$@"', String(process.pid), bundle, ...process.argv.slice(1)],
          { detached: true, stdio: 'ignore' }).unref();
      }
    }
  }
}

module.exports = { Updates };
