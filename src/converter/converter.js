// Converts one recorded class to MP4 (or its sound to MP3), or writes a report about it (report.js). Runs in a hidden window; the main window shows its progress.
// recording.js reads the recording. Here is the work itself:
// everything that can run at the same time does, and a picture that does not change is encoded only once.

const params = new URLSearchParams(location.search);
const recordingUrl = params.get('url');
const title = params.get('title') || 'session';
const kind = params.get('kind');
const soundOnly = kind === 'sound';
const entered = params.has('entered'); // the sign-in this class asked for has just been done
const asset = (name) => new URL(name, location.href).href;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => window.converterApp.log(message);
/** For things missing from the finished video, shown next to it. */
const warn = (message) => { log('هشدار: ' + message); window.converterApp.warn(message); };

// ---- pausing --------------------------------------------------------------------------------------

// Everything that takes long asks here before its next piece. A piece that has begun is finished first.
let go = null; // set while the user has paused this class
let running = Promise.resolve();
let pausedSince = 0;
let pausedTime = 0;
window.converterApp.onPause((pause) => {
  if (pause === Boolean(go)) return;
  if (pause) {
    pausedSince = performance.now();
    running = new Promise((resolve) => { go = resolve; });
  } else {
    pausedTime += performance.now() - pausedSince;
    go();
    go = null;
  }
});
/** Seconds of work so far, without the pauses. */
const worked = () => ((go ? pausedSince : performance.now()) - pausedTime) / 1000;
/** For the pieces: an encoder that has begun goes on during a pause, to its end. */
const clock = () => performance.now() / 1000;

// ---- progress -------------------------------------------------------------------------------------

// The bar shows time: how much of the whole time has passed. What is left is the bytes still missing at the speed of
// the connection, and the encoding still to do at the speed of this computer.
const incoming = new Map(); // every file of this class: { got, size }, size 0 while it is not known
const encoding = { sound: { minutes: 0, done: 0, busy: 0 }, screen: { minutes: 0, done: 0, busy: 0 }, slides: { minutes: 0, done: 0, busy: 0 }, camera: { minutes: 0, done: 0, busy: 0 } }; // busy: seconds of one encoder
const inWork = new Set(); // pieces that are being encoded now: { kind, minutes, share, began }
const JOINING = 0.4; // seconds for putting the parts together and saving
let stage = 'start'; // then "download", then "build"
let shownShare = 0;
let speeds = []; // [seconds, bytes so far] of the last moments

// Seconds one encoder needs for a minute of sound, of shared screen, of slides that are not a repetition, and of anything
// with a camera. They are measured again with every class, because computers differ.
const PACE = { sound: 0.12, screen: 2.4, slides: 1.3, camera: 5.5 };
try {
  for (const [kind, value] of Object.entries(JSON.parse(localStorage.getItem('pace')) || {})) if (kind in PACE && value > 0.01 && value < 200) PACE[kind] = value;
} catch { /* the numbers above will do */ }
function learnPace() {
  for (const [kind, { done, busy }] of Object.entries(encoding)) {
    if (!done) continue;
    log(`${kind}: ${done.toFixed(1)} دقیقه، ${busy.toFixed(1)} ثانیه کار، هر دقیقه ${(busy / done).toFixed(2)} ثانیه`);
    if (done > 1) PACE[kind] = busy / done; // less than that would say little
  }
  localStorage.setItem('pace', JSON.stringify(PACE));
}

/** Follows one piece of encoding. share is how much of it is done; end() closes it. */
function encodingOf(kind, minutes) {
  const piece = { kind, minutes, share: 0, began: clock() };
  inWork.add(piece);
  return {
    at: (share) => {
      if (!piece.first && share > 0) piece.first = { share, at: clock() }; // starting an encoder takes about a second
      piece.share = Math.max(piece.share, Math.min(1, share));
    },
    end: () => {
      inWork.delete(piece);
      encoding[kind].done += minutes;
      encoding[kind].busy += clock() - piece.began;
    },
  };
}

/** Seconds of one encoder that are left for this kind. What was measured counts more, the more of it there is. */
function encodingLeft(kind) {
  const { minutes, done, busy } = encoding[kind];
  const pieces = [...inWork].filter((piece) => piece.kind === kind);
  if (kind === 'sound') { // one long piece, which tells how far it is
    const [{ share, first } = {}] = pieces;
    if (done) return 0;
    if (!(share > first?.share)) return minutes * PACE.sound;
    const measured = (clock() - first.at) / (share - first.share);
    const trust = Math.min(1, (share - first.share) * 5);
    return (1 - share) * (measured * trust + minutes * PACE.sound * (1 - trust));
  }
  const trust = Math.min(1, done * PACE[kind] / 4);
  const pace = trust ? busy / done * trust + PACE[kind] * (1 - trust) : PACE[kind];
  const begun = sum(pieces.map((piece) => Math.min(0.95 * piece.minutes, (clock() - piece.began) / pace)));
  return Math.max(0, minutes - done - begun) * pace;
}

const received = () => sum([...incoming.values()].map((file) => file.got));
function expected() {
  const sizes = [...incoming.values()].map((file) => Math.max(file.size, file.got));
  const known = sizes.filter(Boolean);
  return sum(sizes) + (sizes.length - known.length) * (sum(known) / known.length || 0);
}

/** Seconds that are still needed, or null as long as there is nothing to tell it from. */
function secondsLeft() {
  if (stage === 'start') return null;
  const now = worked();
  const missing = expected() - received();
  let loading = 0;
  if (stage === 'download' && missing > 0) {
    const [since, bytes] = speeds[0] || [now, 0];
    if (now - since < 1 || received() === bytes) return null;
    loading = missing / ((received() - bytes) / (now - since));
  }
  return loading + Math.max(encodingLeft('sound'), (encodingLeft('screen') + encodingLeft('slides') + encodingLeft('camera')) / ENCODERS) + JOINING;
}

function report() {
  if (go) return;
  const now = worked();
  if (stage === 'download') speeds = [...speeds, [now, received()]].filter(([at]) => at > now - 10);
  const left = secondsLeft();
  if (left !== null) shownShare = Math.max(shownShare, now / (now + left));
  window.converterApp.progress({ percent: shownShare ? 100 * shownShare : null, left, stage, got: received(), size: expected() });
}
setInterval(report, 250);

// ---- downloading ----------------------------------------------------------------------------------

const MEGABYTE = 1048576;
const SILENCE = 60000; // a connection that sends nothing for this long is dead

const remote = (url) => '/remote?url=' + encodeURIComponent(String(url));

/**
 * Gets a file through the app, with the sign-in cookies. A broken connection goes on where it stopped, if the server
 * can do that. It is given up after three tries that brought nothing new.
 */
async function download(url, file = null) {
  let chunks = [];
  let got = 0;
  let size = 0;
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), SILENCE); };
    const before = got;
    try {
      await running;
      alive();
      const res = await fetch(remote(url), { signal: controller.signal, headers: got ? { range: `bytes=${got}-` } : {} });
      const goesOn = res.status === 206 && res.headers.get('x-from') === String(got);
      if (!res.ok || (res.status === 206 && !goesOn)) {
        if (got) { // it does not know how to go on: from the beginning
          chunks = [];
          got = 0;
        }
        if (attempt < 3 && (res.status >= 500 || res.status === 206 || res.status === 416)) throw new Error('HTTP ' + res.status);
        return { status: res.status, data: null };
      }
      if (!goesOn) {
        chunks = [];
        got = 0;
        size = Number(res.headers.get('x-size')) || 0;
      }
      if (file) Object.assign(file, { got, size: size || file.size });
      for (const reader = res.body.getReader(); ;) {
        if (go) { // paused: the server waits, and may hang up
          clearTimeout(timer);
          await running;
          alive();
        }
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        if (file) file.got = got;
        alive();
      }
      if (got < size) throw new Error('incomplete');
      if (file) file.size = got;
      return { status: 200, data: join(chunks) };
    } catch (e) {
      if (got > before && before) attempt = 0; // going on works, so this connection is worth more tries
      if (attempt === 3) {
        throw new Error('ارتباط با سرور دانشگاه هنگام دانلود قطع شد. اینترنت یا فیلترشکن را بررسی کنید و دوباره تلاش کنید.');
      }
      log('قطع ارتباط هنگام دانلود (' + e.message + ')؛ ادامه از ' + (got / MEGABYTE).toFixed(1) + ' مگابایت');
      await wait(Math.max(1, attempt) * 1500);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The beginning of a file, without the rest of it: { status, type, size, bytes }, at most 2000 bytes. */
async function startOf(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(remote(url), { signal: controller.signal, headers: { range: 'bytes=0-1999' } });
    const chunks = [];
    for (const reader = res.body?.getReader(); reader && sum(chunks.map((chunk) => chunk.length)) < 2000;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return { status: res.status, type: res.headers.get('content-type'), size: Number(res.headers.get('x-whole') || res.headers.get('x-size')) || 0, bytes: join(chunks).slice(0, 2000) };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Puts the files on the list of what is to come. Their sizes are asked for first, so that the bar knows the whole way. */
async function expectFiles(urls) {
  const list = urls.map((url) => {
    const file = { got: 0, size: 0 };
    incoming.set(String(url), file);
    return file;
  });
  const signal = AbortSignal.timeout(5000); // without the sizes it works too
  await parallel(urls, 6, async (url, i) => {
    const res = await fetch(remote(url), { method: 'HEAD', signal }).catch(() => null);
    if (res?.ok) list[i].size ||= Number(res.headers.get('x-size')) || 0;
  });
}

function join(chunks) {
  const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
  return all;
}

/** Runs work(item, index) for all items, a few at a time, and keeps the order of the results. */
async function parallel(items, limit, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index], index);
    }
  }));
  return results;
}

const sum = (list) => list.reduce((a, b) => a + b, 0);

/** Downloads the FLV files of some streams together. Streams without usable content are left out. */
async function downloadStreams(base, names, streamMap, what, usable) {
  const files = await parallel(names, 4, async (name) => {
    const url = streamUrl(base, name);
    const { status, data } = await download(url, incoming.get(url));
    if (!data) incoming.delete(url);
    if (!data && status !== 404) warn('یک بخش از ' + what + ' دریافت نشد (کد ' + status + ')');
    return isFlv(data) && data.length > 1000 && usable(flvStreamTypes(data)) ? { name, start: streamMap[name] || 0, data } : null;
  });
  return files.filter(Boolean);
}
const streamUrl = (base, name) => base + 'output/' + name + '.flv';

// ---- FFmpeg ---------------------------------------------------------------------------------------

const CORES = navigator.hardwareConcurrency || 2;
const ENCODERS = Math.min(4, Math.max(1, Math.floor(CORES / 2))); // more than four gained almost nothing

async function createFfmpeg() {
  const ffmpeg = new FFmpegWASM.FFmpeg();
  const tail = [];
  let onSeconds = null;
  ffmpeg.on('log', ({ message }) => {
    tail.push(message);
    if (tail.length > 60) tail.shift();
  });
  ffmpeg.on('progress', ({ time }) => { if (time > 0) onSeconds?.(time / 1e6); });
  await ffmpeg.load({ coreURL: asset('lib/ffmpeg-core.js'), wasmURL: asset('lib/ffmpeg-core.wasm') });
  return {
    write: (name, data) => ffmpeg.writeFile(name, data),
    read: (name) => ffmpeg.readFile(name),
    remove: (name) => ffmpeg.deleteFile(name),
    close: () => ffmpeg.terminate(),
    async run(args, seconds) {
      onSeconds = seconds;
      const code = await ffmpeg.exec(args);
      if (code !== 0) throw new Error('خطا در اجرای FFmpeg (کد ' + code + '): ' + (tail.slice(-3).join(' | ') || 'نامشخص'));
    },
    /** What FFmpeg says about a file. Asking without an output always "fails", which is fine here. */
    async inspect(name) {
      tail.length = 0;
      await ffmpeg.exec(['-hide_banner', '-i', name]);
      return tail.join('\n');
    },
  };
}

/** Runs the tasks on several encoders at once, each on its own processor core. */
async function encodeAll(tasks, work) {
  await Promise.all(Array.from({ length: Math.min(ENCODERS, tasks.length) }, async () => {
    const ffmpeg = await createFfmpeg();
    try {
      while (tasks.length) {
        await running;
        if (tasks.length) await work(ffmpeg, tasks.shift());
      }
    } finally {
      ffmpeg.close();
    }
  }));
}

/** All sound parts, each at its own time, as one track: AAC for the video, or an MP3 file of its own. */
async function encodeSound(audios, total) {
  if (!audios.length) return null;
  encoding.sound.minutes = total / 60;
  const encoded = encodingOf('sound', total / 60);
  const ffmpeg = await createFfmpeg();
  try {
    for (let i = 0; i < audios.length; i++) await ffmpeg.write('audio' + i + '.flv', audios[i].data.slice());
    const { aInputs, aFilter } = buildAudioFilter(audios);
    const file = soundOnly ? 'sound.mp3' : 'sound.m4a';
    const format = soundOnly ? ['-c:a', 'libmp3lame', '-b:a', '64k', '-ac', '1', '-metadata', 'title=' + title] : ['-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '64k']; // for speech as good as the slow coder
    // -copyts: otherwise FFmpeg moves the first sound of a file to its beginning.
    await ffmpeg.run(['-copyts', ...aInputs, '-filter_complex', aFilter, '-map', '[aout]', ...format, file],
      (seconds) => encoded.at(seconds / total));
    encoded.end();
    return await ffmpeg.read(file);
  } finally {
    ffmpeg.close();
  }
}

// The picture is encoded in pieces that start with a complete picture and need nothing from each other, so they can be
// made in any order on any core. All of them use the same settings, because one MP4 file describes its picture only once.
// smpte170m is how Flash stores colours. So a shared screen needs no conversion, which was slow and made white grey.
const x264 = (starts, more = '') => ['-vsync', 'vfr', '-c:v', 'libx264', '-preset', 'veryfast', '-bf', '0', '-g', '1000', '-sc_threshold', '0', '-x264-params', 'force-cfr=1' + more,
  '-force_key_frames', starts, '-colorspace', 'smpte170m', '-color_primaries', 'bt709', '-color_trc', 'bt709', 'out.flv'];

// Around a camera nothing moves. Looking less closely there halves the work and changes neither size nor quality.
const QUICK = ':me=dia:subme=0:trellis=0:partitions=none';

/** What the encoder made: { header, frames: [{ time, key, data }] }. */
function readEncoded(file) {
  const body = (tag) => file.slice(tag.from + 16, tag.to - 4);
  const tags = flvVideoTags(file);
  return { header: body(tags.find((tag) => tag.config)), frames: tags.filter((tag) => !tag.config).map((tag) => ({ time: tag.time, key: tag.key, data: body(tag) })) };
}

/**
 * Puts the encoded picture and sound into one MP4 file. The pictures travel in an FLV file, where each has its own
 * time: a slide that stays needs few of them, and a change is still shown at the right moment.
 */
async function joinVideo(pictures, sound) {
  const { header } = pictures[0];
  const number = (value, size) => Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** (size - 1 - i)) & 255);
  const parts = [new Uint8Array([70, 76, 86, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0])];
  const tag = (ms, kind, ...data) => {
    const size = kind.length + sum(data.map((piece) => piece.length));
    parts.push(new Uint8Array([9, ...number(size, 3), ...number(ms % 2 ** 24, 3), Math.floor(ms / 2 ** 24), 0, 0, 0, ...kind]), ...data, new Uint8Array(number(size + 11, 4)));
  };
  tag(0, [0x17, 0, 0, 0, 0], header);
  if (pictures.some((picture) => picture.header !== header && picture.header.join() !== header.join())) throw new Error('بخش‌های تصویر با هم نمی‌خوانند');
  for (const { ms, key, data } of pictures) tag(ms, [key ? 0x17 : 0x27, 1, 0, 0, 0], data);

  const ffmpeg = await createFfmpeg();
  try {
    await ffmpeg.write('picture.flv', join(parts));
    if (sound) await ffmpeg.write('sound.m4a', sound);
    await ffmpeg.run(['-i', 'picture.flv', ...(sound ? ['-i', 'sound.m4a'] : []),
      '-map', '0:v', ...(sound ? ['-map', '1:a'] : []), '-c', 'copy', '-video_track_timescale', '1000', '-movflags', '+faststart', 'out.mp4']);
    return await ffmpeg.read('out.mp4');
  } finally {
    ffmpeg.close();
  }
}

/** Hands the finished files to the app, which names them after the class: [{ ending, data, type }]. */
function saveFiles(files) {
  const links = files.map(({ data, type }, i) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([data], { type }));
    link.download = 'file-' + i; // the app knows the real name
    return link;
  });
  const save = () => {
    window.converterApp.files(files.map((file) => file.ending));
    links.forEach((link) => link.click());
  };
  // If saving fails the finished files are still here, so trying again does not convert again.
  window.converterApp.onSaveAgain(save);
  save();
}

// ---- what is on the stage, and when ---------------------------------------------------------------

const [WIDTH, HEIGHT] = [1280, 720];
const COLUMN = 0.2; // of the width, for the camera beside what is shown. So it never covers what the teacher writes.
const SECONDS = 10; // from one complete picture to the next: players can jump to these at once
const SCREEN_PIECE = 60; // a shared screen is encoded in pieces of a minute

/** Ten pictures a second, or five if the class was recorded with no more than that: half the work, same result. */
function screenRate(screens) {
  const perSecond = new Map();
  screens.forEach((screen, i) => screen.tags.forEach((tag) => {
    const second = i + ':' + Math.floor(tag.time / 1000);
    perSecond.set(second, (perSecond.get(second) || 0) + 1);
  }));
  const counts = [...perSecond.values()].sort((a, b) => a - b);
  return counts[Math.floor(counts.length * 0.95)] > 6 ? 10 : 5;
}

/** One person is seen at a time: the teacher, if the teacher ever had a camera on. Otherwise who had it on for longest. */
function chooseCameras(parts, roles) {
  const cameras = parts.flatMap((part) => cameraClips(part).map((clip) => ({ ...clip, rank: { owner: 0, presenter: 1 }[roles[part.name]] ?? 2 })));
  const best = Math.min(...cameras.map((camera) => camera.rank));
  return cameras.filter((camera) => camera.rank === best).sort((a, b) => (a.end - a.start) - (b.end - b.start));
}

/** The number of the visible camera at every tick, or -1. Of two at the same time the longer one, which is the last here. */
function planCameras(cameras, ticks, fps) {
  const faces = new Int16Array(ticks).fill(-1);
  cameras.forEach(({ start, end }, i) => faces.fill(i, Math.round(start * fps), Math.round(end * fps)));
  return faces;
}

/** The files the teacher really showed, and which content number belongs to which of them. */
function listDocuments({ presId, pdfUrl, contents }, { contentChanges, pdfUrl: laterPdf }) {
  const files = [];
  const fileOf = new Map();
  for (const { ctID } of contentChanges) {
    const content = contents[ctID];
    if (content?.type !== 'document' || fileOf.has(ctID) || !(content.presId || content.pdfUrl)) continue;
    const known = files.findIndex((other) => (content.pdfUrl ? other.pdfUrl === content.pdfUrl : other.presId === content.presId));
    fileOf.set(ctID, known === -1 ? files.push(content) - 1 : known);
  }
  // The events do not say what was shown: take the file the index names, as the extension did.
  const unknown = !contentChanges.some(({ ctID }) => contents[ctID]);
  if (!files.length && unknown && (presId || pdfUrl || laterPdf)) files.push({ presId, pdfUrl: pdfUrl || laterPdf });
  return { files, fileOf };
}

/**
 * What the video shows at every moment. Each tick holds the number of a drawn picture (a slide or whiteboard page
 * with everything written on it so far), or -1, -2, … for the first, second, … part of a shared screen.
 */
function planStage(events, { ticks: length, faces, fps, decks, files, fileOf, contents, screens }) {
  const tickOf = (seconds) => Math.round(seconds * fps);
  const firstPicture = (part) => part.start + part.tags[0].time / 1000;
  const of = (kind, list) => list.map((event) => ({ ...event, kind }));
  const typeOf = (ctID) => contents[ctID]?.type;
  const partsOf = (ctID) => (typeOf(ctID) === 'screen' ? screens.filter(({ name }) => name === contents[ctID].stream || name.startsWith(contents[ctID].stream + '_')) : []);
  const canShow = (ctID) => !contents[ctID] || typeOf(ctID) === 'wb' || fileOf.has(ctID) || partsOf(ctID).length > 0;
  const shown = events.contentChanges.filter(({ ctID }) => canShow(ctID)); // for a photo or film, what was shown last stays
  // The first picture of a shared screen comes seconds after the sharing has started. Until then, what was there stays.
  const changes = shown.flatMap((event, i) => {
    const part = partsOf(event.ctID).find(({ end }) => end >= event.t);
    const t = Math.max(event.t, part ? firstPicture(part) : 0);
    return t < (shown[i + 1]?.t ?? Infinity) || t === event.t ? [{ ...event, t }] : [];
  });
  // Of events at the same moment, the change of content comes first: the others belong to the new content.
  const queue = [...of('content', changes), ...of('slide', events.slideChanges), ...of('board', events.wbPageChanges), ...of('shape', events.shapes), ...of('pointer', events.pointers)]
    .sort((a, b) => a.t - b.t);

  // Without events about it, a screen is visible while it was recorded; in a class of nothing else, all the time.
  const byTime = screens.length > 0 && !shown.some(({ ctID }) => partsOf(ctID).length);
  const nothingElse = !files.length && !events.shapes.length;

  const layers = new Map(); // what is written on each slide and whiteboard page
  const layer = (name) => layers.get(name) || layers.set(name, { shapes: new Map(), version: 0 }).get(name);
  const boardPages = new Map();
  const sights = new Map(); // what the teacher sees of each PDF
  const pointers = new Map(); // where it was put last in each content, and on which page
  const pageOf = (ctID) => (typeOf(ctID) === 'wb' ? boardPages.get(ctID) ?? 0 : slides[fileOf.get(ctID) ?? file]);
  const slides = decks.map((deck) => deck.first); // every file remembers its own slide
  let content = shown[0]?.ctID ?? null; // before the first event the stage looks like right after it
  let file = fileOf.get(content) ?? 0;

  const apply = {
    content({ ctID }) {
      content = ctID;
      file = fileOf.get(ctID) ?? file;
    },
    slide({ ctID, index, view }) {
      slides[fileOf.get(ctID) ?? file] = index;
      sights.set(fileOf.get(ctID) ?? file, view);
    },
    board({ ctID, page }) { boardPages.set(ctID, page); },
    pointer({ ctID, place }) { pointers.set(ctID, place && { ...place, page: pageOf(ctID) }); },
    shape({ ctID, page, id, shape }) {
      const target = layer(typeOf(ctID) === 'wb' ? `board ${ctID} ${page}` : `slide ${fileOf.get(ctID) ?? file} ${page}`);
      const key = ctID + ':' + id;
      // Everything is sent again when a file comes back. Only real changes need a new picture.
      if (JSON.stringify(target.shapes.get(key) ?? null) === JSON.stringify(shape)) return;
      shape ? target.shapes.set(key, shape) : target.shapes.delete(key);
      target.version++;
    },
  };
  const visibleScreen = (tick) => {
    const parts = byTime ? screens : partsOf(content);
    if (!parts.length) return null;
    const screen = parts.findLast((part) => tickOf(firstPicture(part)) <= tick) || parts[0];
    return !byTime || (nothingElse && faces[tick] < 0) || (tick >= tickOf(screen.start) && tick <= tickOf(screen.end)) ? screen : null;
  };

  const ticks = new Int32Array(length);
  const pictures = new Map();
  const views = []; // every change of slide, board or screen: { at, name }
  for (let tick = 0, next = 0; tick < ticks.length; tick++) {
    for (; next < queue.length && tickOf(queue[next].t) <= tick; next++) apply[queue[next].kind](queue[next]);
    const screen = visibleScreen(tick);
    const board = typeOf(content) === 'wb';
    const name = screen ? 'screen' : (board ? `board ${content} ${boardPages.get(content) ?? 0}` : `slide ${file} ${slides[file]}`);
    if (views.at(-1)?.name !== name) views.push({ at: tick / fps, name });
    if (screen) {
      ticks[tick] = -1 - screens.indexOf(screen);
      continue;
    }
    const { shapes, version } = layer(name);
    // On the next page it would point at something by chance. It comes back when the teacher moves it.
    const placed = pointers.get(content);
    const view = board ? null : sights.get(file) ?? null;
    const turned = view?.rotn % 360 > 0; // the page itself is drawn upright
    const pointer = placed && !turned && placed.page === pageOf(content) ? { ...placed, view } : null;
    const key = [name, version, pointer && JSON.stringify(pointer)].join(' ');
    if (!pictures.has(key)) {
      const { first, count } = decks[file];
      pictures.set(key, {
        number: pictures.size,
        empty: !board && decks[file] === titleCard && !shapes.size && !pointer, // then a camera gets the whole picture
        shapes: [...shapes.values()],
        pointer,
        slide: board ? null : { file, index: Math.max(0, Math.min(count - 1, slides[file] - first)) },
        // The units of the strokes. PDF files give 100×100 there, which says nothing.
        size: board ? events.boardSizes.findLast((size) => size.ctID === content) || { width: 800, height: 600 }
          : (files[file]?.width > 100 && files[file].height > 100 ? files[file] : null),
      });
    }
    ticks[tick] = pictures.get(key).number;
  }
  return { ticks, pictures: [...pictures.values()], views, missing: events.contentChanges.some(({ ctID }) => !canShow(ctID) && !contents[ctID].film) };
}

// ---- drawing slides and whiteboards ---------------------------------------------------------------

/** The PDF pages or SWF slides of one file. draw(i) draws one only when it is needed. */
async function loadSlides({ origin, base, presId, pdfUrl }) {
  if (pdfUrl) {
    try {
      const { pdf, data } = await loadPdf(pdfUrl, base);
      log('PDF خوانده شد: ' + pdf.numPages + ' صفحه');
      return {
        source: 'pdf', first: 0, count: pdf.numPages, original: data,
        async draw(index, wide = WIDTH) {
          const page = await pdf.getPage(index + 1);
          const { width, height } = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(wide / width, 2 * HEIGHT / height) });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          return Object.assign(canvas, { stage: { width, height } }); // strokes on a PDF are in points of their page
        },
      };
    } catch (e) { log('PDF خوانده نشد: ' + e.message); }
  }
  if (presId) {
    const slide = async (n) => {
      const url = origin + '/_a7/' + presId + '/default/data/slide' + n + '.swf';
      const file = { got: 0, size: 0 };
      incoming.set(url, file);
      const { data } = await download(url, file);
      if (isSwf(data)) return data;
      incoming.delete(url); // the end of the presentation
      return null;
    };
    const files = [];
    let first = 0;
    for (let n = 0, more = true; more && n < 300; n += 6) {
      const batch = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => slide(n + i)));
      if (n === 0 && !batch[0]) { first = 1; batch.shift(); } // some presentations start at slide1.swf
      const end = batch.findIndex((file) => !file);
      more = end === -1;
      files.push(...(more ? batch : batch.slice(0, end)));
    }
    if (files.length) return { source: 'swf', first, count: files.length, draw: (index) => slideSwfToCanvas(files[index]) };
  }
  return null;
}

const DARK = '#111827';
/** For a class without any picture: its name on a plain page. */
const titleCard = {
  source: 'none', first: 0, count: 1,
  async draw(_index, wide = WIDTH) {
    const canvas = document.createElement('canvas'); canvas.width = wide; canvas.height = Math.round(HEIGHT * wide / WIDTH);
    const g = canvas.getContext('2d');
    g.scale(wide / WIDTH, wide / WIDTH);
    g.fillStyle = DARK; g.fillRect(0, 0, WIDTH, HEIGHT);
    await document.fonts.load('36px Vazirmatn', title);
    g.fillStyle = '#fff'; g.font = '36px Vazirmatn'; g.textAlign = 'center';
    g.fillText(title, WIDTH / 2, HEIGHT / 2, WIDTH - 120);
    return canvas;
  },
};

async function loadPdf(pdfUrl, base) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = asset('lib/pdf.worker.min.js');
  for (const candidate of downloadAddresses(pdfUrl)) {
    const file = { got: 0, size: 0 };
    incoming.set(candidate, file);
    const { status, data } = await download(new URL(candidate, base), file);
    if (!data) incoming.delete(candidate);
    if (!data) { log('دریافت PDF ناموفق (' + status + '): ' + candidate); continue; }
    // pdf.js takes the bytes it gets for itself, and the file is still needed for saving.
    if (new TextDecoder().decode(data.subarray(0, 4)) === '%PDF') return { pdf: await pdfjsLib.getDocument({ data: data.slice(), isEvalSupported: false }).promise, data };
    log('پاسخ دریافتی PDF نبود: ' + candidate);
  }
  throw new Error('فایل دریافت‌شده PDF معتبر نیست');
}

/** Keeps the last few results, so nearby work does not repeat them and long classes do not fill the memory. */
function remember(limit, make) {
  const kept = new Map();
  return (key) => {
    if (!kept.has(key)) {
      kept.set(key, make(key));
      if (kept.size > limit) kept.delete(kept.keys().next().value);
    }
    return kept.get(key);
  };
}

/** room is how much of the width is for the slide. The rest, on the right, stays free for the camera. */
function drawPicture({ shapes, size, empty, pointer }, image, canvasWidth, canvasHeight, room) {
  const canvas = document.createElement('canvas'); canvas.width = canvasWidth; canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = empty ? DARK : '#fff'; ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  if (image) {
    const scale = Math.min(room / image.width, canvasHeight / image.height);
    const dw = image.width * scale, dh = image.height * scale;
    ctx.drawImage(image, (room - dw) / 2, (canvasHeight - dh) / 2, dw, dh);
  }
  // The strokes lie on the slide exactly as the slide lies on the picture. Only a page that could not be read has no
  // size. Then it is taken for a usual PDF of slides.
  const { width, height } = [size, image?.stage].find((known) => known?.width > 100 && known.height > 100) || { width: 960, height: 540 };
  const scale = Math.min(room / width, canvasHeight / height);
  ctx.setTransform(scale, 0, 0, scale, (room - width * scale) / 2, (canvasHeight - height * scale) / 2);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const shape of shapes) drawShape(ctx, shape, 2 / scale);
  const place = pointer?.view && image?.stage ? pointerOnPage(pointer, image.stage) : pointer;
  if (place && place.page === pointer.page) drawPointer(ctx, place.x * width, place.y * height, canvasHeight / 720 / scale);
  return bitmap(ctx.getImageData(0, 0, canvasWidth, canvasHeight));
}

/** A BMP file of the plain pixels. Packing and unpacking PNG files took longer than encoding the video. */
function bitmap({ width, height, data }) {
  const head = 14 + 40 + 12;
  const file = new Uint8Array(head + data.length);
  const view = new DataView(file.buffer);
  file.set([66, 77]); // "BM"
  view.setUint32(2, file.length, true);
  view.setUint32(10, head, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true); // negative: the first row is the top one
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true); // bits per pixel
  view.setUint32(30, 3, true); // the order of the colours follows:
  [0xff, 0xff00, 0xff0000].forEach((mask, i) => view.setUint32(54 + 4 * i, mask, true));
  file.set(data, head);
  return file;
}

/** The teacher's pointer: a red point with a white edge, so that it is seen on every slide and covers little of it. */
function drawPointer(ctx, x, y, unit) {
  const disc = (radius, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius * unit, 0, 2 * Math.PI);
    ctx.fill();
  };
  disc(15, 'rgba(229, 20, 46, 0.25)');
  disc(8, '#fff');
  disc(6, '#e5142e');
}

function drawShape(ctx, shape, thinnest) {
  const { x = 0, y = 0, width: w = 0, height: h = 0 } = shape;
  const color = (value) => '#' + (value & 0xffffff).toString(16).padStart(6, '0');
  ctx.save();
  ctx.globalAlpha = shape.alpha ?? 1;
  ctx.strokeStyle = color(shape.strokeCol || 0);
  ctx.lineWidth = Math.max(thinnest, shape.strokeWeight || 2);
  if (shape.rotation) {
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(shape.rotation * Math.PI / 180);
    ctx.translate(-x - w / 2, -y - h / 2);
  }
  ctx.beginPath();
  if (shape.type === 'pencil') shape.pts.forEach((point, i) => ctx[i ? 'lineTo' : 'moveTo'](x + point.x * w, y + point.y * h));
  else if (shape.type === 'rectangle') ctx.rect(x, y, w, h);
  else if (shape.type === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, 2 * Math.PI);
  else if (shape.type === 'line') {
    ctx.moveTo(x + shape.basePercentX * w, y + shape.basePercentY * h);
    ctx.lineTo(x + shape.headPercentX * w, y + shape.headPercentY * h);
  }
  // Numbers above white, like 268435454, mean "not filled".
  if (/rectangle|ellipse/.test(shape.type) && shape.fillCol >= 0 && shape.fillCol <= 0xffffff) {
    ctx.fillStyle = color(shape.fillCol);
    ctx.fill();
  }
  ctx.stroke();
  ctx.restore();
}

// ---- encoding -------------------------------------------------------------------------------------

/** One FLV with the shared screen between two seconds of the class. What was already visible starts at 0. */
function sliceScreen(screen, from, to) {
  const at = (tag) => screen.start + tag.time / 1000;
  let first = 0;
  screen.tags.forEach((tag, i) => { if (tag.key && !tag.config && at(tag) <= from) first = i; });
  const chosen = [...screen.tags.slice(0, first).filter((tag) => tag.config), ...screen.tags.slice(first).filter((tag, i) => !i || at(tag) <= to)];
  const pieces = [screen.data.subarray(0, 13)];
  chosen.forEach((tag, i) => {
    const copy = screen.data.slice(tag.from, tag.to);
    const ms = i ? Math.max(0, Math.round((at(tag) - from) * 1000)) : 0;
    copy.set([ms >> 16 & 255, ms >> 8 & 255, ms & 255, ms >>> 24], 4);
    pieces.push(copy);
  });
  return join(pieces);
}

const DRAWINGS = 24; // that an encoder holds at a time: each takes 4 to 6 MB of memory

/**
 * Cuts the class into pieces that need nothing from each other: slides into groups of ten seconds, a shared screen
 * and everything with a camera into minutes. A group of slides that looks exactly like an earlier one is that one, so
 * it is encoded only once.
 */
function planGroups({ ticks, pictures }, { screens, cameras, faces, fps }) {
  const known = new Map();
  const order = [];
  for (let at = 0; at < ticks.length;) {
    const number = ticks[at] < 0 ? -1 - ticks[at] : null;
    const camera = cameras[faces[at]];
    const alone = (tick) => ticks[tick] >= 0 && pictures[ticks[tick]].empty;
    const longest = fps * (number === null && !camera ? SECONDS : SCREEN_PIECE);
    const drawings = new Set();
    let length = 1;
    for (; length < longest && at + length < ticks.length; length++) {
      const tick = at + length;
      if (faces[tick] !== faces[at] || (number === null ? ticks[tick] < 0 : ticks[tick] !== ticks[at])) break;
      if (camera && (alone(tick) !== alone(at) || drawings.add(ticks[tick]).size === DRAWINGS)) break;
    }
    let group;
    if (camera) {
      group = { camera, alone: alone(at), screen: screens[number], pictures: number === null ? [...ticks.subarray(at, at + length)] : [], at, length, work: length };
    } else if (number === null) {
      const own = [...ticks.subarray(at, at + length)];
      const key = own.join();
      group = known.get(key);
      if (!group) {
        // A picture at every change, and one a second in between: players jump to pictures, not to times between them.
        const frames = own.flatMap((picture, tick) => (tick % fps === 0 || picture !== own[tick - 1] ? [tick] : []));
        known.set(key, group = { frames, pictures: frames.map((tick) => own[tick]), work: frames.length });
      }
    } else {
      group = { screen: screens[number], at, length, work: length };
    }
    order.push({ at, group });
    at += length;
  }
  return order;
}

/** A mouse pointer as a PNG file, with its tip in the corner. */
async function mouseImage(tall) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(tall * 0.75); canvas.height = tall;
  const ctx = canvas.getContext('2d');
  ctx.scale(tall / 24, tall / 24);
  ctx.lineJoin = 'round'; ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#111827';
  const arrow = new Path2D('M1.5 1.5V18.5L5.6 14.9L8.3 21.3L11.2 20.1L8.5 13.8H14Z');
  ctx.stroke(arrow); ctx.fill(arrow);
  return new Uint8Array(await (await new Promise((done) => canvas.toBlob(done))).arrayBuffer());
}

/** Of the moves on one screen, those during a piece of it, with the seconds from its start. It starts where it was before. */
function mouseDuring(moves, from, to) {
  const before = moves.findLastIndex(({ t }) => t <= from);
  return moves.slice(Math.max(0, before)).filter(({ t }) => t < to).map((move) => ({ ...move, after: Math.max(0, move.t - from) }));
}

/** Encodes the whole picture and returns its single pictures in order: [{ ms, key, data, header }]. */
async function encodePicture(plan, { fps, cameraRate, width, height, decks, screens, cameras, faces, mouse }) {
  const { pictures } = plan;
  const order = planGroups(plan, { screens, cameras, faces, fps });
  const groups = [...new Set(order.map(({ group }) => group))];
  log(`تصویر: ${pictures.length} تصویر متفاوت، ${screens.length} بخش اشتراک صفحه، ${groups.length} گروه از ${order.length}`);

  // One encoder makes several groups of slides at a time. In a short class they are fewer, so that every encoder gets some.
  const moves = (group) => Boolean(group.screen || group.camera);
  const most = Math.min(12, Math.ceil(groups.length / ENCODERS / 2));
  const tasks = [];
  const drawings = (task) => new Set(task.flatMap((group) => group.pictures)).size;
  for (const group of groups) {
    const task = tasks.at(-1);
    !moves(group) && task && !moves(task[0]) && task.length < most && drawings([...task, group]) <= DRAWINGS ? task.push(group) : tasks.push([group]);
  }

  const unreadable = new Set();
  const slideImage = remember(6, (key) => Promise.resolve().then(() => {
    const [file, index] = key.split(' ').map(Number);
    return decks[file].draw(index, width);
  }).catch((e) => {
    unreadable.add(key);
    log('فایل و اسلاید ' + key + ' خوانده نشد: ' + e.message);
    return null;
  }));
  const beside = Math.round(width * (1 - COLUMN) / 2) * 2; // what is left for slide or screen beside a camera
  const drawn = remember(4, async (key) => {
    const [number, room] = key.split(' ').map(Number);
    const { slide } = pictures[number];
    return drawPicture(pictures[number], slide && await slideImage(slide.file + ' ' + slide.index), width, height, room);
  });
  /** Gives an encoder the pictures of these ticks as list.txt. Returns what removes them again. */
  const writeDrawings = async (ffmpeg, shown, room) => {
    const used = [...new Set(shown)];
    for (const number of used) await ffmpeg.write(`p${number}.bmp`, (await drawn(number + ' ' + room)).slice());
    let list = '';
    for (let i = 0; i < shown.length;) {
      let same = 1;
      while (shown[i + same] === shown[i]) same++;
      list += `file 'p${shown[i]}.bmp'\nduration ${same / fps}\n`;
      i += same;
    }
    await ffmpeg.write('list.txt', new TextEncoder().encode(list + `file 'p${shown.at(-1)}.bmp'\n`));
    return () => Promise.all(used.map((number) => ffmpeg.remove(`p${number}.bmp`)));
  };
  const DRAWN = `scale=${width}:${height}:flags=bicubic+accurate_rnd+full_chroma_int:out_color_matrix=smpte170m:out_range=tv,format=yuv420p,setsar=1,fps=${fps}`;
  // The first tpad gives the last picture some length: without it, a piece of a single picture comes out empty.
  const steady = (length) => `tpad=stop_mode=clone:stop_duration=1,fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=-1,trim=end_frame=${length}`;
  const fitted = (room) => `scale=${room}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(${room}-iw)/2:(oh-ih)/2,format=yuv420p,setsar=1`;

  const mice = new Set(); // for the log: on which screens there was a mouse, and how far it went
  /** Writes screen.flv, and returns the filters that draw the teacher's mouse on it: a recording keeps it apart from the picture. */
  const writeScreen = async (ffmpeg, { screen, at, length }) => {
    await ffmpeg.write('screen.flv', sliceScreen(screen, at / fps, (at + length) / fps));
    const next = Math.min(...screens.map(({ start }) => start).filter((start) => start > screen.start)); // its last picture can stay until then
    const all = mouse.filter(({ t }) => t >= screen.start && t < next);
    const moves = mouseDuring(all, at / fps, (at + length) / fps);
    if (!moves.length) return '';
    const [, wide, high] = (/Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(await ffmpeg.inspect('screen.flv')) || []).map(Number);
    const [farX, farY] = ['x', 'y'].map((axis) => Math.max(...all.map((move) => move[axis])));
    // The screen can be larger than what was recorded of it. Without its size, the mouse has to fit into the picture.
    const sized = all.every(({ w, h }) => w && h);
    const drawn = sized || (farX <= wide && farY <= high);
    mice.add(`${screen.name} ${wide}×${high}، اندازهٔ صفحه ${sized ? [...new Set(all.map(({ w, h }) => w + '×' + h))].join(' و ') : 'نامعلوم'}، دورترین نقطه ${farX}،${farY}${drawn ? '' : '، کشیده نشد'}`);
    if (!drawn) return '';
    await ffmpeg.write('mouse.png', await mouseImage(Math.max(16, Math.round(high / 27))));
    await ffmpeg.write('mouse.txt', new TextEncoder().encode(moves.map(({ after, x, y, w, h }) => `${after.toFixed(3)} overlay@mouse x ${Math.round(sized ? x * wide / w : x)}, overlay@mouse y ${Math.round(sized ? y * high / h : y)};\n`).join('')));
    return `,sendcmd=f=mouse.txt[bare];movie=mouse.png[mouse];[bare][mouse]overlay@mouse=x=-W:y=-H`;
  };

  let unseen = 0;
  /** A piece with a camera: alone on the whole picture, or on the right of slide or screen. Beside them five pictures a second are enough. */
  const encodeCamera = async (ffmpeg, piece, seconds) => {
    const { camera, alone, screen, pictures: shown, at, length } = piece;
    let wide, high;
    if (camera) {
      await ffmpeg.write('camera.flv', sliceScreen(camera, at / fps, (at + length) / fps));
      [, wide, high] = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(await ffmpeg.inspect('camera.flv')) || [];
      if (!wide) throw new Error('ابعاد تصویر مشخص نیست');
    }
    const fewer = `select=not(mod(n\\,${Math.round(fps / cameraRate)}))`; // before the scaling, and without telling the encoder: its header would change
    const encode = (inputs, filter) => ffmpeg.run([...inputs, '-filter_complex', filter + '[out]', '-map', '[out]', '-an', ...x264(`expr:gte(t,n_forced*${SECONDS})`, QUICK)], seconds);
    // The size of a camera's picture changes in the middle of a class. That must not start the filters again.
    const face = ['-reinit_filter', '0', '-i', 'camera.flv'];
    const box = (boxWidth, boxHeight) => {
      const scale = Math.min(boxWidth / wide, boxHeight / high);
      return [wide, high].map((side) => 2 * Math.round(side * scale / 2));
    };
    if (alone && camera) {
      const [w, h] = box(width, height);
      return encode(face, `[0:v]${steady(length)},${fewer},scale=${w}:${h},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p,setsar=1`);
    }
    const clean = screen ? null : await writeDrawings(ffmpeg, shown, alone ? width : beside);
    const pointed = screen && await writeScreen(ffmpeg, piece);
    const below = screen ? `[0:v]${steady(length)}${pointed},${fewer},${fitted(beside)}` : `[0:v]${DRAWN},tpad=stop_mode=clone:stop=-1,trim=end_frame=${length},${fewer}`;
    const inputs = screen ? ['-i', 'screen.flv'] : ['-f', 'concat', '-safe', '0', '-i', 'list.txt'];
    if (camera) {
      const gap = 2 * Math.round(width / 400);
      const [w, h] = box(width - beside - 2 * gap, height / 2);
      await encode([...inputs, ...face], `${below}[below];[1:v]${steady(length)},${fewer},scale=${w}:${h},format=yuv420p,setsar=1[face];[below][face]overlay=${beside + gap}:${2 * Math.round(height / 20)}`);
    } else await encode(inputs, below);
    await clean?.();
  };

  const minutes = (all) => sum(all.map((group) => (moves(group) ? group.length / fps : group.work))) / 60;
  const kindOf = (group) => (group.camera ? 'camera' : group.screen ? 'screen' : 'slides');
  for (const kind of ['camera', 'screen', 'slides']) encoding[kind].minutes = minutes(groups.filter((group) => kindOf(group) === kind));
  // The long pieces come first. At the end the encoders get the small ones, so that all of them finish together.
  tasks.sort(([a], [b]) => moves(b) - moves(a));
  await encodeAll(tasks, async (ffmpeg, task) => {
    const work = sum(task.map((group) => group.work));
    const [{ screen, camera, at, length }] = task;
    const encoded = encodingOf(kindOf(task[0]), minutes(task));
    const seconds = (done) => encoded.at(done * fps / work);
    const whole = async () => {
      const result = readEncoded(await ffmpeg.read('out.flv'));
      if (!result.frames[0]?.key) throw new Error('ساخت تصویر ناقص ماند');
      return result;
    };
    if (camera) {
      task[0].result = await encodeCamera(ffmpeg, task[0], seconds).then(whole).catch((e) => { // a camera that cannot be read must not cost the class
        unseen++;
        log('وب‌کم در ثانیهٔ ' + Math.round(at / fps) + ' خوانده نشد: ' + e.message);
        return encodeCamera(ffmpeg, { ...task[0], camera: null }, seconds).then(whole);
      });
    } else if (screen) {
      // Most pictures of a shared screen are exactly like the one before. Only the changes are encoded, and one a second.
      const pointed = await writeScreen(ffmpeg, task[0]);
      await ffmpeg.run(['-i', 'screen.flv', '-an', '-vf', `${steady(length)}${pointed},mpdecimate=hi=256:lo=128:frac=0.002:max=${fps - 1},${fitted(width)}`,
      ...x264(`expr:gte(t,n_forced*${SECONDS})`)], seconds);
      task[0].result = await whole();
    } else {
      const shown = task.flatMap((group) => group.pictures);
      const clean = await writeDrawings(ffmpeg, shown, width);
      const starts = task.map((_group, i) => (sum(task.slice(0, i).map((group) => group.work)) / fps).toFixed(3));
      await ffmpeg.run(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-vf', DRAWN,
        '-frames:v', String(work), ...x264(starts.join())], seconds);
      await clean();
      const { header, frames } = readEncoded(await ffmpeg.read('out.flv'));
      for (const group of task) {
        // Here a picture has the time of its tick in the group, not the one from the encoder.
        const own = frames.splice(0, group.work).map((frame, i) => ({ ...frame, time: group.frames[i] * 1000 / fps }));
        if (own.length !== group.work || !own[0].key) throw new Error('ساخت تصویر ناقص ماند');
        group.result = { header, frames: own };
      }
    }
    encoded.end();
  });
  if (mice.size) log('ماوس روی صفحهٔ مشترک: ' + [...mice].join(' | '));
  if (unseen) warn('بخشی از وب‌کم خوانده نشد و در ویدیو نیست');
  if (unreadable.size) warn(unreadable.size + ' اسلاید خوانده نشد و در ویدیو سفید است');
  return order.flatMap(({ at, group: { result: { header, frames } } }) => frames.map(({ time, key, data }) => ({
    ms: Math.round(at * 1000 / fps + time), key, data, header,
  })));
}

/** A larger picture for a class with a camera, so that slides and screens keep their size beside it. */
function makeRoom(size) {
  const more = Math.max(1, Math.min(1 / (1 - COLUMN), 1920 / size.width, 1080 / size.height));
  size.width = Math.round(size.width * more / 2) * 2;
  size.height = Math.round(size.height * more / 2) * 2;
}

/** For classes that show nothing but the screen, or a camera: the size most of it was recorded in. Text stays as sharp as it was. */
async function recordedSize(screens, least = 0) {
  const probe = await createFfmpeg();
  const seconds = new Map();
  for (const screen of screens) {
    await probe.write('screen.flv', sliceScreen(screen, screen.start, screen.start));
    const [, size] = /Video:.*?\b(\d{2,5}x\d{2,5})\b/.exec(await probe.inspect('screen.flv')) || [];
    if (size) seconds.set(size, (seconds.get(size) || 0) + screen.end - screen.start);
  }
  probe.close();
  const [best = WIDTH + 'x' + HEIGHT] = [...seconds].sort((a, b) => b[1] - a[1])[0] || [];
  const [width, height] = best.split('x').map(Number);
  const scale = Math.min(Math.max(1, least / width), 1920 / width, 1080 / height);
  const even = (value) => Math.round(value * scale / 2) * 2;
  return { width: even(width), height: even(height) };
}

// ---- the slides as a file of their own ------------------------------------------------------------

/** The teacher's own PDF, or a PDF made of the slides. */
async function slidesFile(deck) {
  if (deck.original) return deck.original;
  const pages = [];
  for (let i = 0; i < deck.count; i++) {
    const canvas = await deck.draw(i).catch(() => null);
    if (!canvas) continue;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    pages.push({ width: canvas.width, height: canvas.height, jpeg: new Uint8Array(await blob.arrayBuffer()) });
  }
  return pages.length ? picturesToPdf(pages) : null;
}

// ---- films the teacher played as a file ------------------------------------------------------------

// The film is saved as it is. When it was played is in the events "load" and "seek" (see the README), but the one real class
// at hand played it from beginning to end, so a pause or a jump could not be checked.

/** The films among these contents, each once. */
const filmsAmong = (contents) => [...new Map(contents.filter((content) => content?.film).map((content) => [content.film.join(), content])).values()];

/**
 * Finds the address of each film that really has it. A recording can be open to everyone while its films are not: then
 * this gives the page that asks for the sign-in, and otherwise null.
 */
async function locateFilms(films, base) {
  let door = null;
  await parallel(films, 2, async (one) => {
    one.file = null;
    let asked = null;
    for (const address of one.film) {
      const url = new URL(address, base);
      const start = await startOf(url).catch(() => null);
      if (isMp4(start?.bytes)) { one.file = { url, size: start.size }; return; }
      const login = isLoginPage(start?.bytes);
      if (login) asked ||= one.film.find((folder) => /^\/\w+\/$/.test(folder)) || address; // a page, not the film itself: it is opened in a window
      log(`فیلم در این نشانی نبود (${login ? 'صفحهٔ ورود' : `کد ${start?.status ?? 'ندارد'}، ${start?.type ?? 'بی‌پاسخ'}`}): ${url.pathname}`);
    }
    door ||= asked;
  });
  return entered ? null : door && new URL(door, base).href;
}

/** The film as an MP4 file, or null. */
async function getFilm({ name, file }) {
  if (!file) return null;
  const progress = { got: 0, size: file.size };
  incoming.set(file.url.href, progress);
  const { data } = await download(file.url, progress);
  if (isMp4(data)) return { name, data, length: mp4Length(data) };
  incoming.delete(file.url.href);
  return null;
}

const quoted = (name) => (name ? `«\u2068${name}\u2069»` : 'یک فیلم'); // the marks keep a Latin name in one piece

/** A class that is nothing but films: the teacher spoke in them, so they are the class. */
async function saveFilms(films) {
  stage = 'download';
  const got = [];
  for (const film of films) {
    await running;
    got.push(await getFilm(film));
  }
  const files = got.filter(Boolean);
  const lost = films.find((_film, i) => !got[i]);
  if (!files.length) throw new Error(`استاد در این جلسه ${quoted(lost.name)} را پخش کرده و برنامه نتوانست فایلش را بگیرد. گزارش جلسه را برای سازنده بفرستید تا پشتیبانی شود.`);
  if (lost) warn(`${quoted(lost.name)} گرفته نشد`);
  const total = sum(files.map((film) => film.length));
  log(`جلسه فقط فیلم است: ${files.length} فایل، ${Math.round(total / 60)} دقیقه`);
  stage = 'build';
  if (soundOnly) {
    let start = 0;
    const audios = files.map(({ data, length }) => ({ data, start: (start += length) - length, end: start }));
    const data = await encodeSound(audios, total || 1).catch((e) => { log(e.message); throw new Error('در فیلم این جلسه صدایی نیست'); });
    await running;
    return saveFiles([{ ending: '.mp3', data, type: 'audio/mpeg' }]);
  }
  warn('این ویدیو خودِ فایلی است که استاد پخش کرد. مکث‌ها و جلو زدن‌های کلاس در آن نیست.');
  if (total) {
    const [{ length }] = files;
    window.converterApp.timeline({ duration: length, whole: length, cut: 0, sound: length, audio: [[0, length]], screen: [[0, length]], slides: [], slideCount: 0, camera: 0, pen: [], strokes: 0 });
  }
  await running;
  return saveFiles(files.map(({ data }, i) => ({ ending: i ? filmEnding(i + 1) : '.mp4', data, type: 'video/mp4' })));
}
const filmEnding = (number) => (number > 1 ? ` - فیلم ${number}.mp4` : ' - فیلم.mp4');

// ---- the whole conversion -------------------------------------------------------------------------

/** Slide changes, whiteboard pages and drawings of the class. */
async function loadEvents(base, ftNames) {
  const all = { slideChanges: [], contentChanges: [], wbPageChanges: [], shapes: [], boardSizes: [], pointers: [], mouse: [], free: [], pdfUrl: null, otherShapeTypes: {} };
  const files = await parallel(ftNames, 4, async (name) => {
    const url = streamUrl(base, name);
    const file = await download(url, incoming.get(url));
    if (!file.data) incoming.delete(url);
    return file;
  });
  files.forEach(({ data }, i) => {
    if (!isFlv(data)) return;
    try {
      const parsed = parseFtContent(data);
      for (const [name, value] of Object.entries(parsed)) if (Array.isArray(value)) all[name].push(...value);
      if (parsed.pdfUrl) all.pdfUrl = parsed.pdfUrl;
      for (const [type, count] of Object.entries(parsed.otherShapeTypes)) all.otherShapeTypes[type] = (all.otherShapeTypes[type] || 0) + count;
    } catch (e) { log('تخته (' + ftNames[i] + ') خوانده نشد: ' + e.message); }
  });
  for (const list of Object.values(all)) if (Array.isArray(list) && list[0]?.t !== undefined) list.sort((a, b) => a.t - b.t);
  return all;
}

/** Data for the class timeline in the main window. */
function sendTimeline(duration, audios, { whole, cut }, { ticks = [], views = [], fps = 1, shapes = [], slideCount = 0, faces = [] } = {}) {
  const spans = (wanted) => views.flatMap(({ at, name }, i) => ((name === 'screen') === wanted ? [[at, views[i + 1]?.at ?? ticks.length / fps]] : []));
  const drawn = shapes.filter(({ shape }) => shape);
  window.converterApp.timeline({
    duration,
    whole, // the length of the recording on the server
    cut, // seconds without anything that were left out at its start and end
    sound: covered(audios),
    audio: audios.map((part) => [part.start, Math.min(duration, part.end)]),
    screen: spans(true),
    slides: spans(false),
    slideCount,
    camera: faces.filter((face) => face >= 0).length / fps,
    pen: [...new Set(drawn.map(({ t }) => Math.floor(t / duration * 200)))],
    strokes: new Set(drawn.map(({ ctID, page, id }) => [ctID, page, id].join())).size,
  });
}

/** Seconds in which at least one part was recorded. */
function covered(parts) {
  let end = 0;
  return [...parts].sort((a, b) => a.start - b.start).reduce((seconds, part) => {
    const more = Math.max(0, part.end - Math.max(end, part.start));
    end = Math.max(end, part.end);
    return seconds + more;
  }, 0);
}

const EMPTY = 20; // seconds without anything at the start or end of a class that may stay
const MARGIN = 5; // seconds that stay before the first and after the last thing

/**
 * Leaves out the empty start and end of a recording: some run for minutes before the first word and after the last.
 * Everything moves by the same time, so sound and picture stay together. A pause in the middle is part of the class.
 */
function cutEmptyEnds(total, parts, events = {}) {
  const timed = Object.values(events).filter((list) => Array.isArray(list) && list[0]?.t !== undefined);
  // What happens in the first two seconds is only the state in which the room was.
  const moments = timed.flat().map(({ t }) => t).filter((t) => t > 2);
  const first = Math.min(...parts.map((part) => part.start), ...moments);
  const last = Math.max(...parts.map((part) => part.end), ...moments);
  if (!Number.isFinite(first)) return { total, whole: total, cut: 0 };
  const from = first > EMPTY ? first - MARGIN : 0;
  const to = total - last > EMPTY ? last + MARGIN : total;
  for (const part of parts) {
    part.start -= from;
    part.end -= from;
  }
  for (const event of timed.flat()) event.t = Math.max(0, event.t - from);
  if (total - to + from) log(`بخش خالی بریده شد: ${from.toFixed(0)} ثانیه از ابتدا، ${(total - to).toFixed(0)} ثانیه از انتها`);
  return { total: to - from, whole: total, cut: total - to + from };
}

/** Reads what the recording holds: { base, origin, xml, … }, see parseIndex(). null: the server wants a sign-in first, and the app has been told. */
async function openRecording() {
  if (!recordingUrl) throw new Error('آدرس جلسه مشخص نیست');
  const u = new URL(recordingUrl);
  u.protocol = 'https:';
  const base = u.origin + u.pathname.replace(/\/[^/]+\.html?$/i, '/').replace(/\/?$/, '/');

  const readIndex = async () => {
    const { status, data } = await download(base + 'output/indexstream.xml');
    const xml = data ? new TextDecoder().decode(data) : '';
    // Without a sign-in the server answers with its own sign-in page, not with an error.
    const refused = status === 401 || status === 403 || /<html[\s>]/i.test(xml.slice(0, 2000));
    return { status, refused, xml, base, origin: u.origin, ...parseIndex(xml) };
  };
  let index = await readIndex();
  if (!index.allStreams.length) {
    // Some recordings are open to everyone who comes through their own link.
    await download(u);
    index = await readIndex();
  }
  if (index.refused) {
    window.converterApp.signIn({ door: recordingUrl });
    return null;
  }
  if (index.status !== 200) throw new Error('فهرست جلسه دریافت نشد (کد ' + index.status + ')');
  return index;
}

async function convert() {
  const index = await openRecording();
  if (!index) return undefined;
  const { base, origin, allStreams, streamMap, duration, ftNames, contents } = index;
  if (!allStreams.length) {
    const { contentChanges } = await loadEvents(base, ftNames);
    const shown = filmsAmong(contentChanges.map(({ ctID }) => contents[ctID]));
    const films = shown.length ? shown : filmsAmong(Object.values(contents)); // the events may name none of them
    const door = await locateFilms(films, base);
    if (door) return window.converterApp.signIn({ door });
    if (films.length) return saveFilms(films);
    throw new Error('در این جلسه صدا یا تصویری پیدا نشد. اگر هنگام پخش آنلاین چیزی می‌بینید، گزارش جلسه را برای سازنده بفرستید.');
  }
  log('مدت جلسه: ' + Math.round(duration / 60) + ' دقیقه');

  const voip = allStreams.filter((name) => name.includes('cameraVoip'));
  const shares = soundOnly ? [] : allStreams.filter((name) => name.includes('screenshare'));
  const withEnd = (sound) => (part) => ({ ...part, end: part.start + flvEnd(part.data, { sound, longest: duration ? duration - part.start : Infinity }) });
  const soundNames = voip.length ? voip : (shares.length ? [] : [allStreams[0]]);
  encoding.sound.minutes = duration / 60;
  // A first guess. How many different pictures there are is known only once the slides are there.
  if (!soundOnly) {
    encoding.screen.minutes = sum(shares.map((name) => (index.streamEnds[name] || duration) - (streamMap[name] || 0))) / 60;
    encoding.slides.minutes = 0.2 * Math.max(0, duration / 60 - encoding.screen.minutes);
  }

  await expectFiles([...(soundOnly ? [] : ftNames), ...soundNames, ...shares].map((name) => streamUrl(base, name)));
  stage = 'download';
  // A camera is recorded in the same file as the microphone beside it. One without the other is possible too.
  const partsReady = downloadStreams(base, soundNames, streamMap, 'صدا', (types) => types.hasAudio || (types.hasVideo && !soundOnly));
  const audiosReady = partsReady.then((parts) => parts.filter(({ data }) => flvStreamTypes(data).hasAudio).map(withEnd(true)));
  audiosReady.catch(() => {}); // reported where it is awaited
  const lastEnd = (parts) => Math.max(0, ...parts.map((part) => part.end));
  const logSound = (audios) => log('صدا: ' + audios.length + ' بخش، ' + (sum(audios.map((a) => a.data.length)) / MEGABYTE).toFixed(1) + ' مگابایت، شروع بخش‌ها (ثانیه): ' +
    audios.map((a) => a.start.toFixed(1)).join('، '));
  if (soundOnly) {
    const audios = await audiosReady;
    if (!audios.length) throw new Error('در این جلسه صدایی ضبط نشده است');
    const span = cutEmptyEnds(lastEnd(audios), audios);
    span.whole = Math.max(duration, span.whole);
    logSound(audios);
    sendTimeline(span.total, audios, span);
    stage = 'build';
    const data = await encodeSound(audios, span.total);
    learnPace();
    await running;
    return saveFiles([{ ending: '.mp3', data, type: 'audio/mpeg' }]);
  }

  const events = await loadEvents(base, ftNames);
  // Every stretch of ten seconds in which something changes is a picture of its own to encode.
  const lively = new Set([...events.slideChanges, ...events.contentChanges, ...events.shapes, ...events.pointers].map(({ t }) => Math.floor(t / SECONDS))).size;
  encoding.slides.minutes = Math.min(encoding.slides.minutes * 5, lively * SECONDS / 60);
  const { files, fileOf } = listDocuments(index, events);
  // Beside the class itself, a film that cannot be had is not worth losing the class.
  const films = filmsAmong(events.contentChanges.map(({ ctID }) => contents[ctID]));
  const door = await locateFilms(films, base);
  if (door) return window.converterApp.signIn({ door, optional: true });
  const filmsReady = parallel(films, 1, (film) => getFilm(film).catch(() => null));
  const [screens, loaded] = await Promise.all([
    downloadStreams(base, shares, streamMap, 'تصویر', (types) => types.hasVideo)
      .then((parts) => parts.sort((a, b) => a.start - b.start).map((screen) => ({ ...withEnd(false)(screen), tags: flvVideoTags(screen.data) })))
      .then((parts) => parts.filter((screen) => screen.tags.length)),
    parallel(files, 2, (file) => loadSlides({ origin, base, presId: file.presId, pdfUrl: file.pdfUrl })),
  ]);
  if (loaded.includes(null)) warn('فایل اسلاید این جلسه از سرور گرفته نشد');
  const decks = files.length ? loaded.map((deck) => deck || titleCard) : [titleCard];

  let audios = await audiosReady;
  if (!audios.length) audios = screens.filter((screen) => flvStreamTypes(screen.data).hasAudio);
  const cameras = chooseCameras(await partsReady, index.roles);
  stage = 'build';
  const span = cutEmptyEnds(Math.max(duration, screens.length ? lastEnd(screens) : 0) || Math.max(lastEnd(audios), lastEnd(cameras), events.slideChanges.at(-1)?.t || 0, events.shapes.at(-1)?.t || 0) || 1,
    [...new Set([...audios, ...screens, ...cameras])], events);
  const { total } = span;
  logSound(audios);
  const fps = screens.length || cameras.length ? screenRate([...screens, ...cameras]) : 10; // for slides only the changes use this, see planGroups
  const ticks = Math.max(1, Math.round(total * fps));
  const faces = planCameras(cameras, ticks, fps);
  const plan = planStage(events, { ticks, faces, fps, decks, files, fileOf, contents, screens });
  const drawings = plan.pictures.some(({ empty }) => !empty);
  const more = drawings || screens.length > 0; // than a camera
  const size = drawings || !(screens.length || cameras.length) ? { width: WIDTH, height: HEIGHT } : more ? await recordedSize(screens) : await recordedSize(cameras, 640);
  if (faces.some((face, tick) => face >= 0 && !plan.pictures[plan.ticks[tick]]?.empty)) makeRoom(size);
  if (cameras.length) log(`وب‌کم: ${cameras.length} بخش، ${(faces.filter((face) => face >= 0).length / fps / 60).toFixed(1)} دقیقه، ابعاد ویدیو ${size.width}×${size.height}`);
  const slidesShown = new Set(plan.pictures.filter(({ slide }) => slide).map(({ slide }) => slide.file + ' ' + slide.index)).size;
  sendTimeline(total, audios, span, { ...plan, fps, shapes: events.shapes, slideCount: slidesShown, faces });
  log('فایل‌های اسلاید: ' + (files.length ? decks.map((deck) => `${deck.source} با ${deck.count} اسلاید از شمارهٔ ${deck.first}`).join(' | ') : 'ندارد') +
    '، تغییر اسلاید: ' + events.slideChanges.length + '، تغییر محتوا: ' + events.contentChanges.length + '، نوشته و شکل: ' + events.shapes.length + '، حرکت نشانگر: ' + events.pointers.length + '، حرکت ماوس روی صفحهٔ مشترک: ' + events.mouse.length);
  log('نمای ویدیو (ثانیه): ' + plan.views.map(({ at, name }) => at.toFixed(1) + ' ' + name).join('، '));
  if (Object.keys(events.otherShapeTypes).length) {
    log('ابزارهای تخته که رسم نمی‌شوند: ' + Object.entries(events.otherShapeTypes).map(([k, v]) => k + '×' + v).join('، '));
  }
  if (plan.missing) warn('بخشی از محتوای کلاس (مثل عکس) در ویدیو نمی‌آید');
  const unrecorded = files.some((_file, number) => decks[number].count > 1
    && events.free.some((ctID) => (fileOf.get(ctID) ?? 0) === number)
    && new Set(events.slideChanges.filter(({ ctID }) => (fileOf.get(ctID) ?? 0) === number).map(({ index: slide }) => slide)).size < 2);
  if (unrecorded) warn('ورق‌زدن اسلایدها برای همه آزاد بوده و در ضبط نیست، برای همین اسلاید در ویدیو عوض نمی‌شود. فایل کامل اسلایدها کنار ویدیو ذخیره شد');

  const [pictures, sound, filmFiles, ...slideFiles] = await Promise.all([
    encodePicture(plan, { fps, cameraRate: more ? 5 : fps, ...size, decks, screens, cameras, faces, mouse: events.mouse }),
    encodeSound(audios, total),
    filmsReady,
    ...decks.filter((deck) => deck !== titleCard).map(slidesFile),
  ]);
  const pdfs = slideFiles.filter(Boolean).map((data, i) => ({ ending: i ? ` - اسلاید ${i + 1}.pdf` : '.pdf', data, type: 'application/pdf' }));
  const saved = filmFiles.filter(Boolean);
  if (saved.length) warn('فیلمی که استاد در کلاس پخش کرد داخل ویدیو نیست و جدا کنار آن ذخیره شد');
  films.forEach(({ name }, i) => {
    if (!filmFiles[i]) warn(`${quoted(name)} که استاد در کلاس پخش کرد گرفته نشد و در ویدیو نیست. گزارش جلسه را برای سازنده بفرستید تا پشتیبانی شود.`);
  });
  const video = await joinVideo(pictures, sound);
  learnPace();
  await running;
  return saveFiles([{ ending: '.mp4', data: video, type: 'video/mp4' }, ...pdfs, ...saved.map(({ data }, i) => ({ ending: filmEnding(i + 1), data, type: 'video/mp4' }))]);
}

(kind === 'report' ? writeReport() : convert()).catch((e) => window.converterApp.failed(e?.message || String(e)));
