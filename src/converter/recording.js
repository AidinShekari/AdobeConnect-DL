// Reads Adobe Connect recordings: the session index, FLV files, SWF slides, slide changes and pen strokes.
// Started as the extension's code; the meaning of the events was checked against real classes.

function isFlv(bytes) {
  return bytes && bytes.length >= 13 && bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56;
}

function flvStreamTypes(buf) {
  let hasAudio = false, hasVideo = false;
  let off = 13;
  while (off + 11 <= buf.length) {
    const type = buf[off];
    const size = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
    if (off + 11 + size > buf.length) break;
    if (type === 8 && size > 0) hasAudio = true;
    if (type === 9 && size > 0) hasVideo = true;
    if (hasAudio && hasVideo) break;
    off += 11 + size + 4;
  }
  return { hasAudio, hasVideo };
}

/** The video packets of an FLV file. "key" ones hold a complete picture, "config" ones only decoder settings. */
function flvVideoTags(buf) {
  const tags = [];
  for (let off = 13; off + 11 <= buf.length;) {
    const size = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
    if (off + 11 + size > buf.length) break;
    if (buf[off] === 9 && size > 0 && buf[off + 11] >> 4 !== 5) {
      tags.push({
        from: off, to: Math.min(buf.length, off + 11 + size + 4),
        time: ((buf[off + 4] << 16) | (buf[off + 5] << 8) | buf[off + 6]) + buf[off + 7] * 16777216,
        key: buf[off + 11] >> 4 === 1,
        config: (buf[off + 11] & 15) === 7 && buf[off + 12] === 0,
      });
    }
    off += 11 + size + 4;
  }
  return tags;
}

// زمان آخرین بستهٔ فایل FLV به ثانیه

/**
 * The second at which a stream ends. The last tags of a stream can carry a time long after its last sound, and single
 * tags carry nonsense, so sound counts only up to its last packet. A shared screen can stand still for minutes before
 * it ends, and then only the empty tags at its end tell: they count as long as they are within the class.
 */
function flvEnd(buf, { sound = false, longest = Infinity } = {}) {
  let last = 0;
  let end = 0;
  for (let off = 13; off + 11 <= buf.length;) {
    const size = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
    if (off + 11 + size > buf.length) break;
    const time = ((buf[off + 7] << 24) | (buf[off + 4] << 16) | (buf[off + 5] << 8) | buf[off + 6]) / 1000; // below 0 in some tags
    if (size > 1 && buf[off] === (sound ? 8 : 9)) last = Math.max(last, time);
    if (time <= longest) end = Math.max(end, time);
    off += 11 + size + 4;
  }
  return sound ? last : Math.max(last, end);
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The server answers a missing slide with a web page and status 200, so the file itself has to be looked at. */
const isSwf = (bytes) => Boolean(bytes) && bytes.length > 8 && 'FCZ'.includes(String.fromCharCode(bytes[0])) && bytes[1] === 0x57 && bytes[2] === 0x53;

/** The picture of a DefineBitsLossless tag, on white. Format 3 has a list of colours, 4 has 15-bit and 5 full colours. */
async function losslessPixels(data, hasAlpha) {
  const format = data[2];
  const w = data[3] | (data[4] << 8), h = data[5] | (data[6] << 8);
  if (![3, 4, 5].includes(format)) throw new Error('قالب تصویر اسلاید پشتیبانی نمی‌شود: ' + format);
  const raw = await inflate(data.slice(format === 3 ? 8 : 7));
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  // Transparent colours are already multiplied by their alpha, so white only has to fill up what is missing.
  const put = (to, r, g, b, a) => { rgba[to] = r + 255 - a; rgba[to + 1] = g + 255 - a; rgba[to + 2] = b + 255 - a; };
  if (format === 5) {
    for (let i = 0; i < w * h * 4; i += 4) put(i, raw[i + 1], raw[i + 2], raw[i + 3], hasAlpha ? raw[i] : 255);
  } else if (format === 3) {
    const colors = data[7] + 1;
    const size = hasAlpha ? 4 : 3;
    const line = Math.ceil(w / 4) * 4; // lines are filled up to four bytes
    for (let y = 0, to = 0; y < h; y++) {
      for (let x = 0, from = colors * size + y * line; x < w; x++, from++, to += 4) {
        const color = Math.min(raw[from], colors - 1) * size;
        put(to, raw[color], raw[color + 1], raw[color + 2], hasAlpha ? raw[color + 3] : 255);
      }
    }
  } else {
    const line = Math.ceil(w / 2) * 4;
    for (let y = 0, to = 0; y < h; y++) {
      for (let x = 0, from = y * line; x < w; x++, from += 2, to += 4) {
        const color = (raw[from] << 8) | raw[from + 1];
        put(to, (color >> 10 & 31) * 255 / 31, (color >> 5 & 31) * 255 / 31, (color & 31) * 255 / 31, 255);
      }
    }
  }
  return new ImageData(rgba, w, h);
}

// استخراج تصویر اسلاید از فایل SWF (DefineBitsLossless / Lossless2 / JPEG2 / JPEG3)
async function slideSwfToCanvas(buf) {
  let body = new Uint8Array(buf);
  if (!isSwf(body)) throw new Error('فرمت SWF نامعتبر است');
  if (body[0] === 0x43) body = await inflate(body.slice(8)); // CWS
  else if (body[0] === 0x46) body = body.slice(8); // FWS
  else throw new Error('فشرده‌سازی SWF پشتیبانی نمی‌شود');

  const nbits = body[0] >> 3;
  // The size of the slide in the units of the pen strokes. The picture in it can have more or fewer pixels.
  const bits = [...body.subarray(0, 17)].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  const [left, right, top, bottom] = [0, 1, 2, 3].map((i) => parseInt(bits.slice(5 + i * nbits, 5 + (i + 1) * nbits), 2) / 20);
  const stage = { width: right - left, height: bottom - top };
  let off = Math.ceil((5 + 4 * nbits) / 8) + 4;
  while (off + 2 <= body.length) {
    const cl = body[off] | (body[off + 1] << 8); off += 2;
    const code = cl >> 6; let len = cl & 63;
    if (len === 63) {
      if (off + 4 > body.length) break;
      len = new DataView(body.buffer, body.byteOffset + off).getUint32(0, true);
      off += 4;
    }
    if (off + len > body.length) break;
    const data = body.slice(off, off + len); off += len;

    if (code === 36 || code === 20) {
      const image = await losslessPixels(data, code === 36);
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      canvas.getContext('2d').putImageData(image, 0, 0);
      return Object.assign(canvas, { stage });
    }

    if (code === 21 || code === 35) {
      let imgBytes;
      if (code === 21) {
        imgBytes = data.slice(2);
      } else {
        const alphaOff = new DataView(data.buffer, data.byteOffset + 2).getUint32(0, true);
        imgBytes = data.slice(6, 6 + alphaOff);
      }
      // حذف هدر قدیمی 0xFF 0xD9 0xFF 0xD8 در برخی فایل‌های فلش
      if (imgBytes.length > 4 && imgBytes[0] === 0xff && imgBytes[1] === 0xd9 && imgBytes[2] === 0xff && imgBytes[3] === 0xd8) {
        imgBytes = imgBytes.slice(4);
      }
      const bmp = await createImageBitmap(new Blob([imgBytes]));
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width; canvas.height = bmp.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, bmp.width, bmp.height);
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return Object.assign(canvas, { stage });
    }

    if (code === 0) break;
  }
  throw new Error('تصویری در فایل اسلاید پیدا نشد');
}

/**
 * When each sound and screen part starts, on the clock of the recording. The time of the message itself can be
 * half a second away from the start it reports, so that one is only used when there is nothing better.
 */
function parseStreams(xml) {
  const streamMap = {};
  for (const [, at, body] of xml.matchAll(/<Message time="(\d+)"[^>]*>([\s\S]*?)<\/Message>/g)) {
    for (const match of body.matchAll(/<streamName>(?:<!\[CDATA\[)?\/?([^\]<\s]+)(?:\]\]>)?<\/streamName>/g)) {
      if (match[1] in streamMap) continue;
      const before = body.slice(0, match.index);
      const own = before.slice(before.lastIndexOf('<Object>') + 1);
      const reported = Number((/<startTime>(?:<!\[CDATA\[)?(\d+)/.exec(own) || [])[1]);
      streamMap[match[1]] = (Math.abs(reported - at) < 3000 ? reported : Number(at)) / 1000;
    }
  }
  return streamMap;
}

/** Whose streams they are: { stream: role }, "owner" for the teacher. Whoever comes back into the room gets a new number. */
function parseRoles(xml) {
  const roles = {};
  const people = new Map();
  for (const [, body] of xml.replace(/<!\[CDATA\[|\]\]>/g, '').matchAll(/<Message time="\d+"[^>]*>([\s\S]*?)<\/Message>/g)) {
    for (const [, id, role] of body.matchAll(/<id>(\d+)<\/id>(?:(?!<id>)[\s\S])*?<role>(\w+)<\/role>/g)) people.set(id, role);
    for (const [, name, id] of body.matchAll(/<streamName>\/?([^<\s]+)<\/streamName>\s*<streamPublisherID>(\d+)</g)) roles[name] ??= people.get(id);
  }
  return roles;
}

/**
 * The times in which a camera was on: [{ start, end, data, tags }], on the clock of the class, with the times of the
 * tags counted from start. The camera shares its stream with the microphone, which can be on for much longer.
 */
function cameraClips({ data, start }) {
  const clips = [];
  let config = null;
  for (const tag of flvVideoTags(data)) {
    const size = tag.to - tag.from - 15;
    if (tag.config) config = tag;
    if (tag.config || size < 6) continue; // a few bytes are not a picture: they say that the camera went off
    let clip = clips.at(-1);
    if (!clip || Math.abs(tag.time - clip.last) > 5000) {
      if (!tag.key) continue; // nothing can be seen before the first complete picture
      clips.push(clip = { data, first: tag.time, tags: [], config: null });
    }
    if (config !== clip.config) clip.tags.push({ ...config, time: tag.time - clip.first });
    clip.config = config;
    clip.last = tag.time;
    clip.tags.push({ ...tag, time: tag.time - clip.first });
  }
  return clips.filter(({ first, last }) => last - first >= 2000)
    .map(({ first, last, tags }) => ({ data, tags, start: start + first / 1000, end: start + last / 1000 }));
}

function parseIndex(xml) {
  const streamMap = parseStreams(xml);
  const allStreams = Object.keys(streamMap);
  const streamEnds = {}; // only for the first guess of how long everything takes
  for (const [, time, message] of xml.matchAll(/<Message time="(\d+)"[^>]*>([\s\S]*?)<\/Message>/g)) {
    const [, name] = (message.includes('[streamRemoved]') && /<streamName><!\[CDATA\[\/([^\]]+)\]/.exec(message)) || [];
    if (name) streamEnds[name] = time / 1000;
  }
  const maxTime = Math.max(0, ...[...xml.matchAll(/<Message time="(\d+)"/g)].map(m => parseInt(m[1], 10) / 1000));
  const metaDurations = [...xml.matchAll(/onMetaData[\s\S]{0,200}?<Number><!\[CDATA\[([\d.]+)\]\]>/g)].map(m => parseFloat(m[1]) || 0);
  const maxMetaDuration = metaDurations.length ? Math.max(...metaDurations) : 0;
  const playback = (xml.match(/<playbackFileName><!\[CDATA\[\/_a7\/([^/]+)\//) || [])[1];
  const content = (xml.match(/<theUrl><!\[CDATA\[\/_a7\/([^/]+)\//) || [])[1];
  const directPdfUrls = [
    ...xml.matchAll(/<downloadUrl>(?:<!\[CDATA\[)?([^\]<]*\.pdf[^\]<]*)(?:\]\]>)?<\/downloadUrl>/gi),
    ...xml.matchAll(/<theUrl>(?:<!\[CDATA\[)?([^\]<]*\.pdf[^\]<]*)(?:\]\]>)?<\/theUrl>/gi)
  ].map(m => m[1].replace(/&amp;/g, '&'));
  const fallbackPdfUrls = directPdfUrls.length ? [] :
    [...xml.matchAll(/(\/_a7\/[^\s\]<"']+\.pdf(?:\?[^\s\]<"']*)?)/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  const allDownloadUrls = [...xml.matchAll(/<downloadUrl>(?:<!\[CDATA\[)?([^\]<]+)(?:\]\]>)?<\/downloadUrl>/gi)]
    .map(m => m[1].replace(/&amp;/g, '&').trim());
  const pdfUrls = directPdfUrls.length ? directPdfUrls : (fallbackPdfUrls.length ? fallbackPdfUrls : allDownloadUrls);
  const ftMatches = [...xml.matchAll(/<fileName><!\[CDATA\[(FtContent\d+)\]\]>/g)].map(m => m[1]);
  const ftNames = ftMatches.length ? [...new Set(ftMatches)] : ['FtContent1'];
  return {
    allStreams,
    streamMap,
    streamEnds,
    presId: playback || content,
    duration: Math.max(maxMetaDuration, maxTime),
    pdfUrl: pdfUrls[pdfUrls.length - 1] || null,
    ftNames, contents: parseContents(xml), roles: parseRoles(xml)
  };
}

const FILM = /\.(mp4|m4v|mov|flv|f4v|webm|mp3|m4a|wav)(?![\w.])/i;

/** A file the room names as a download can also be had from its own folder: that address needs no help from the server. */
function downloadAddresses(url) {
  let direct = (url.match(/download-url=([^&]+)/) || [])[1] || url;
  try { direct = decodeURIComponent(direct); } catch { /* a name with a percent sign */ }
  const [, folder, name] = url.match(/download-url=\/_a7\/([^/]+)\/source\/?&name=([^&]+)/) || [];
  return [...new Set([folder && '/' + folder + '/source/' + name + '?download=true', direct, url].filter(Boolean))];
}

/**
 * Where a film may be. The room gives the address of a stream ("mp4:7/913463-1/output/NAME") and two folders, such as
 * "/pp4flcdiykvt/": one holds a page with a player, the other answers with the film. The file is in "output" of both.
 */
function filmAddresses(name, paths) {
  const streams = paths.filter((path) => /^\w+:(?!\/\/)/.test(path));
  const names = [...streams.map((path) => path.split('/').at(-1)), name].filter((text) => FILM.test(text));
  const named = paths.filter((path) => !streams.includes(path)).flatMap(downloadAddresses).filter((url) => FILM.test(url));
  const folders = paths.flatMap((path) => /^\/(?:_a7\/)?(\w+)\/(?:$|output|source|default)/.exec(path)?.[1] || []);
  const inFolder = (folder) => [...new Set(names)].map(encodeURIComponent)
    .flatMap((file) => [`/${folder}/output/${file}`, `/_a7/${folder}/output/${file}`, `/${folder}/source/${file}?download=true`]);
  return [...new Set([...named, ...folders.flatMap(inFolder), ...folders.map((folder) => `/${folder}/`)])];
}

const isMp4 = (bytes) => Boolean(bytes) && bytes.length > 11 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';

/** The server answers a stranger with its sign-in page, not with an error. */
const isLoginPage = (bytes) => Boolean(bytes) && /<title>[^<]*\blogin\s*</i.test(new TextDecoder().decode(bytes));

/** How many seconds an MP4 file is long, or 0. It is in the box "mvhd" of the box "moov". */
function mp4Length(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const find = (wanted, from, to) => {
    for (let off = from; off + 8 <= to;) {
      let size = view.getUint32(off);
      let head = 8;
      if (size === 1 && off + 16 <= to) { size = Number(view.getBigUint64(off + 8)); head = 16; }
      if (size === 0) size = to - off; // up to the end
      if (size < head) return null;
      if (String.fromCharCode(...bytes.subarray(off + 4, off + 8)) === wanted) return [off + head, Math.min(to, off + size)];
      off += size;
    }
    return null;
  };
  const moov = find('moov', 0, bytes.length);
  const [at, end] = (moov && find('mvhd', ...moov)) || [0, 0];
  const long = bytes[at] === 1;
  if (!at || at + (long ? 32 : 20) > end) return 0;
  const scale = view.getUint32(at + (long ? 20 : 12));
  const length = long ? Number(view.getBigUint64(at + 24)) : view.getUint32(at + 16);
  return scale ? length / scale : 0;
}

/**
 * Everything the teacher put on the stage, by its content number: { ctID: { type, name, presId, pdfUrl, film, paths, width, height, stream } }.
 * type is "document", "wb" (whiteboard) or "screen". paths: every address the room
 * knows for it. film: where the file may be, if it is a film or sound. Files of earlier weeks stay in the room and in this list, so
 * only the content number in the events says which one was shown.
 */
function parseContents(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const contents = {};
  if (doc.querySelector('parsererror')) return contents;
  for (const id of doc.getElementsByTagName('ctID')) {
    if (id.closest('oldValue')) continue;
    const ctID = id.textContent.trim();
    // The smallest part of the index that describes this content. If it describes another one too, there is no
    // telling which of them the rest belongs to.
    let box = id.parentElement;
    while (box && !box.querySelector('shareType, playbackFileName, theUrl, downloadUrl')) box = box.parentElement;
    if (!box || [...box.getElementsByTagName('ctID')].some((other) => other.textContent.trim() !== ctID)) continue;
    const texts = (name) => [...box.getElementsByTagName(name)].map((el) => el.textContent.trim()).filter(Boolean);
    const folder = [...texts('playbackFileName'), ...texts('theUrl')].map((path) => /^\/_a7\/([^/]+)\//.exec(path)?.[1]).find(Boolean);
    const files = [...texts('downloadUrl'), ...texts('theUrl')];
    const name = texts('theName')[0] || '';
    const paths = [...new Set([...files, ...texts('playbackFileName'), ...texts('playbackFileNameHTMLClient'), ...texts('registerContentUrl')])];
    const film = [name, ...paths].some((text) => FILM.test(text)) || /^(mp[34]|flv|video|audio)/i.test(texts('theType')[0] || '');
    const other = /\.(pptx?|docx?|swf|mp[34]|flv|jpe?g|png|gif|zip)\b/i; // never a PDF, and possibly very large
    contents[ctID] = {
      type: texts('shareType')[0] || 'document',
      name,
      paths,
      film: film ? filmAddresses(name, paths) : null,
      presId: (!film && folder) || null,
      pdfUrl: film ? null : files.find((url) => /\.pdf\b/i.test(url)) || files.find((url) => !other.test(url) && !url.endsWith('/output/')) || null,
      width: Number(texts('contentW')[0]) || 0,
      height: Number(texts('contentH')[0]) || 0,
      stream: texts('streamID')[0] || null,
    };
  }
  // The room's own whiteboards are written in short: <name>4</name><newValue><Number>4</Number><String>wb</String>…
  for (const value of doc.querySelectorAll('newValue > Number:first-child')) {
    const ctID = value.textContent.trim();
    const type = value.nextElementSibling?.textContent.trim();
    if (value.closest('Object')?.querySelector(':scope > name')?.textContent.trim() !== ctID || !['wb', 'document', 'screen'].includes(type)) continue;
    contents[ctID] ??= { type, name: '', film: null, presId: null, pdfUrl: null, width: 0, height: 0, stream: null };
  }
  return contents;
}

// A pause inside a sound part has to stay a pause, also the one before its first word. Without this, everything
// after the pause is heard too early.
const KEEP_PAUSES = 'aresample=async=1:first_pts=0';
// The hum of the mains goes first: some microphones record it all the time, and the next filter would make it as loud
// as the speech. The teacher and the students speak at very different volumes; dynaudnorm brings them together. What
// stays under t is silence and is left alone. b=1: otherwise it spares the first seconds of a part, and a short
// question as a whole.
const EVEN_VOLUME = 'highpass=f=120,highpass=f=120,dynaudnorm=p=0.9:f=200:g=7:m=8:t=0.02:b=1';

/** Every sound part at its own time, all of them mixed into one. */
function buildAudioFilter(audios) {
  const part = ({ start }, i) => {
    const ms = Math.round(start * 1000);
    return `[${i}:a]${KEEP_PAUSES},${EVEN_VOLUME}${ms > 0 ? `,adelay=${ms}:all=1` : ''}[a${i}]`;
  };
  const mix = audios.length > 1 ? `amix=inputs=${audios.length}:duration=longest:normalize=0,` : '';
  return {
    aInputs: audios.flatMap((_audio, i) => ['-i', 'audio' + i + '.flv']),
    aFilter: `${audios.map(part).join(';')};${audios.map((_audio, i) => `[a${i}]`).join('')}${mix}alimiter=limit=0.9:level=0[aout]`,
  };
}

// --- AMF0 + FtContent (زمان‌بندی اسلاید و تخته سفید) ---
function amfReader(buf) {
  let i = 0;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dec = new TextDecoder();
  function val() {
    if (i >= buf.length) return null;
    const t = buf[i++];
    if (t === 0) { const v = dv.getFloat64(i); i += 8; return v; }
    if (t === 1) return !!buf[i++];
    if (t === 2) { const n = dv.getUint16(i); i += 2; const v = dec.decode(buf.slice(i, i + n)); i += n; return v; }
    if (t === 12) { const n = dv.getUint32(i); i += 4; const v = dec.decode(buf.slice(i, i + n)); i += n; return v; }
    if (t === 5 || t === 6 || t === 13) return null;
    if (t === 7) { i += 2; return null; }
    if (t === 3 || t === 8) {
      if (t === 8) i += 4;
      const o = {};
      while (i + 2 <= buf.length) {
        const n = dv.getUint16(i); i += 2;
        if (!n) { i++; break; }
        const k = dec.decode(buf.slice(i, i + n)); i += n;
        o[k] = val();
      }
      return o;
    }
    if (t === 10) { const n = dv.getUint32(i); i += 4; return Array.from({ length: n }, val); }
    if (t === 11) { i += 10; return null; }
    throw new Error('AMF type ' + t);
  }
  return { val, done: () => i >= buf.length };
}

/** The messages of an event file: { ts, data }, with the time in milliseconds at which the server wrote them down. */
function* ftMessages(buf) {
  for (let off = 13; off + 11 <= buf.length;) {
    const size = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
    if (off + 11 + size > buf.length) return;
    const ts = ((buf[off + 4] << 16) | (buf[off + 5] << 8) | buf[off + 6]) + buf[off + 7] * 16777216;
    if (buf[off] === 18) yield { ts, data: buf.slice(off + 11, off + 11 + size) };
    off += 11 + size + 4;
  }
}
/** What such a message says: usually ["playEvent", { id, name, time }, name of the event, changes]. */
function amfValues(data) {
  const reader = amfReader(data);
  const values = [];
  while (!reader.done()) values.push(reader.val());
  return values;
}

/** The page of which most is on the screen. The teacher scrolls, so the view can reach over several pages. */
function visiblePage(memento) {
  const value = (name) => Number((new RegExp('\\b' + name + '-(-?[\\d.]+)').exec(memento) || [])[1]);
  const top = value('tPgNum');
  if (!Number.isInteger(top)) return null;
  const bottom = value('bPgNum');
  const topShare = 1 - (value('tPgPct') || 0);
  if (!(bottom > top)) return top;
  if (bottom > top + 1) return topShare >= 1 ? top : top + 1; // a page in between is visible as a whole
  return (value('bPgPct') || 0) > topShare ? bottom : top;
}

/** What the teacher sees of a PDF, as numbers: from tPgPct of page tPgNum to bPgPct of page bPgNum, and how large. */
function pdfView(memento) {
  const view = Object.fromEntries([...memento.matchAll(/(?:^|\|)([A-Za-z]\w*)-(-?[\d.]+(?:e-?\d+)?)(?=\||$)/g)].map(([, name, value]) => [name, Number(value)]));
  return ['tPgNum', 'bPgNum'].every((name) => Number.isInteger(view[name])) && view.bPgNum >= view.tPgNum && view.AR > 0 ? view : null;
}

const PAGE_GAP = 10 / 700; // between two pages: ten pixels in a window of usual height

/**
 * The pointer is recorded in percent of the teacher's view, which can be part of a page or reach over several ones. This is where it
 * is on a page: { page, x, y }, with 0 to 1 for its width and height. Adobe's own player calculates the same way: the view starts
 * tPgPct below the top of its first page and ends bPgPct below the top of its last. A page wider than the view is cut off at tLPct
 * and tRPct, beside a narrower one tLOff and tROff pixels are free. AR is the width of the view divided by its height. Lengths here are in such heights.
 */
function pointerOnPage({ x, y, view }, { width, height }) {
  const { tPgNum: first, bPgNum: last, tPgPct: top = 0, bPgPct = 0, tLPct = 0, tRPct = 0, tLOff = 0, tROff = 0, AR } = view;
  const bottom = first === last && !bPgPct ? 1 : bPgPct;
  const high = Math.max(0.01, 1 - (last - first) * PAGE_GAP) / Math.max(0.01, last - first + bottom - top);
  const wide = tLPct || tRPct ? AR / Math.max(0.01, (tRPct || 1) - tLPct) : high * width / height;
  const left = tLPct || tRPct ? -tLPct * wide : (AR - wide) * (tLOff + tROff > 0 ? tLOff / (tLOff + tROff) : 0.5);
  let down = y + top * high;
  let page = first;
  for (; page < last && down > high + PAGE_GAP / 2; page++) down -= high + PAGE_GAP;
  return { page, x: (x * AR - left) / wide, y: Math.max(0, down / high) };
}

const DRAWN = new Set(['pencil', 'line', 'rectangle', 'ellipse']);

/**
 * What happened on the stage, with the times of the recording's own clock.
 * Page and slide numbers are the server's: the first PDF page is 0, and slide n is the file slide<n>.swf.
 */
function parseFtContent(buf) {
  const events = { slideChanges: [], contentChanges: [], wbPageChanges: [], shapes: [], boardSizes: [], pointers: [], mouse: [], free: [], pdfUrl: null, otherShapeTypes: {} };
  let ctID = null;
  const shared = {}; // the size of the teacher's screen
  const pointer = { x: 50, y: 50, visible: true, moved: false }; // it waits in the middle until the teacher takes it
  for (const { ts, data } of ftMessages(buf)) {
    try {
      const vals = amfValues(data);
      const [, about, event] = vals;
      const changes = Array.isArray(vals[3]) ? vals[3].filter(Boolean) : [];
      // The time inside the event is exact. The one of its packet is when the server wrote it down.
      const t = (typeof about?.time === 'number' ? about.time : ts) / 1000;
      const find = (name) => changes.find((change) => change.name === name)?.newValue;

      if (event === 'setContentSo') {
        // -1 and -2 mean that nothing is shared for a moment. What was shown last then stays in the video.
        const shown = find('ctID');
        if (typeof shown === 'number' && shown >= 0) events.contentChanges.push({ t, ctID: ctID = shown });
      } else if (event === 'setWBSo') {
        if (typeof find('currentPage') === 'number') events.wbPageChanges.push({ t, ctID, page: find('currentPage') });
        if (find('nativeWidth') > 0 && find('nativeHeight') > 0) events.boardSizes.push({ t, ctID, width: find('nativeWidth'), height: find('nativeHeight') });
      } else if (event === 'setPdfContentSo') {
        if (find('individualControl') === true) events.free.push(ctID);
        const page = typeof find('memento') === 'string' ? visiblePage(find('memento')) : null;
        if (page !== null) events.slideChanges.push({ t, index: page, ctID, view: pdfView(find('memento')) });
        for (const { name, newValue } of changes) {
          if (typeof newValue !== 'string' || !/^(\/|https?:)/i.test(newValue)) continue;
          if (/\.pdf(\?|$)/i.test(newValue) || name === 'downloadUrl' || name === 'theUrl') events.pdfUrl = newValue;
        }
      } else if (event === 'setPptLoaderSo') {
        if (find('individualControl') === true) events.free.push(ctID);
        // slideIndex leaves out some of the changes, anyChangeSlideIndex has them all.
        const slide = find('anyChangeSlideIndex') ?? find('slideIndex');
        if (typeof slide === 'number') events.slideChanges.push({ t, index: slide, ctID });
      } else if (event === 'handleRecordingCursorDataMessage') { // the mouse while a screen is shared
        const { x, y } = vals[3] || {};
        if (Number.isFinite(x) && Number.isFinite(y)) events.mouse.push({ t, x, y, ...shared });
      } else if (event === 'setCamSo') {
        for (const name of ['w', 'h']) if (find(name) > 1) shared[name] = find(name);
      } else if (event === 'setPointerSo') {
        for (const name of ['x', 'y']) if (typeof find(name) === 'number') pointer[name] = find(name);
        if (typeof find('visible') === 'boolean') pointer.visible = find('visible');
        pointer.moved ||= pointer.x !== 50 || pointer.y !== 50;
        events.pointers.push({ t, ctID, place: pointer.visible && pointer.moved ? { x: pointer.x / 100, y: pointer.y / 100 } : null });
      } else if (typeof event === 'string' && event.startsWith('set_WB_So_')) {
        const page = parseInt(event.slice(10), 10);
        for (const { code, name, newValue: shape } of changes) {
          if (DRAWN.has(shape?.type) && (shape.type !== 'pencil' || Array.isArray(shape.pts))) {
            events.shapes.push({ t, page, ctID, id: String(name), shape });
          } else if (typeof shape?.type === 'string') {
            events.otherShapeTypes[shape.type] = (events.otherShapeTypes[shape.type] || 0) + 1;
          } else if (code === 'delete' || (shape === null && /^\d+$/.test(name))) {
            events.shapes.push({ t, page, ctID, id: String(name), shape: null });
          }
        }
      }
    } catch (_) {}
  }
  return events;
}
