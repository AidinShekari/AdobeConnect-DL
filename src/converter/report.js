// A report about a class for the maker of the app: how the recording is built, without what people said or who they are.
// Users save it and send it themselves. Nothing but names and values on the lists below is written out; every other text
// is replaced by its length, so that something unknown in a recording can never give a person away.

/** Fields whose text says how a recording works. */
const PLAIN = new Set(('ctID maxCTID wbCTID shareType theType theSuffix contentH contentW fileSize phase version code type state status mode '
  + 'fileName streamName streamID streamId streamType startTime endTime time duration currentTime position memento soEventName soName soPersist role '
  + 'swfASVersion targetFlashPlayer capi_player isSourcePresent isSupported isOverLayed isOfTypeOverLayed isRemoteControl method event').split(' '));
/** Fields with the address of a file. */
const ADDRESS = /^(theUrl|downloadUrl|playbackFileName\w*|playbackContentOutputPath|contentOutputPath|registerContentUrl|url|src|path)$/i;
/** Numbers under these names say who somebody is. */
const PERSON = /user|owner|who|principal|changedBy|publisher|pub|pID|sco|account|login|mail|phone|myID/i;
/** Numbers under these names are times and sizes, and are needed to the last digit. */
const MEASURE = /time|pos|dur|head|seek|offset|stamp|size|length|width|height|^[xywht]$|^content[HW]$|start|end/i;
const DOCUMENT = /\.(pdf|pp[st]x?|docx?|xlsx?|jpe?g|png|gif|bmp|svg|swf|zip|html?|txt|mp4|m4v|mov|avi|wmv|mkv|flv|f4v|webm|mp3|m4a|wav)$/i;
const EVENT = /^(\w+So|set\w*So\w*|\w*(Added|Removed|Ready|Changed|Message)|on[A-Z]\w*|handle\w+|play\w*|__\w+__|\[\w+\]|wb|document|screen)$/;
/** The name of a field: a word of a program, or a short number. */
const FIELD = /^([A-Za-z_#][\w#]{0,40}|\d{1,4})$/;
const WORD = /^(true|false|on|off|none|null|undefined|NaN|idle|ready|ended|open|(play|paus|stopp?|seek|buffer|start|load|clos)(e|s|ed|ing)?)$/i;
const LIMIT = 2_000_000; // characters
const KNOWN = new Set(['setContentSo', 'setWBSo', 'setPdfContentSo', 'setPptLoaderSo', 'setPointerSo', 'setControlsSo', 'setCamSo', 'setMainVideoFeedSo', 'recordingScoReady', '__start__', '__stop__']);
const COUNTED = /^(set_WB_So_\d+|handleRecordingCursorDataMessage)$/; // pen strokes and the pointer: only how many there are

/** An address without its host and without anything after "?", except which file it is about. */
function plainAddress(text) {
  const [path, query = ''] = String(text).replace(/^https?:\/\/[^/]*/i, '').split('?');
  const kept = query.split('&').filter((part) => /^(download-url|name)=/.test(part)).join('&');
  return path.replace(/\d{5,}(?=[^/]*\/)/g, '…') + (kept ? '?' + kept : ''); // the number of a folder on the server is no help
}

/** A long number may be a student's or a phone's. As a time it is still of use when it is rounded. */
function plainNumber(key, value) {
  if (PERSON.test(key)) return '(عدد)';
  if (Math.abs(value) < 10000 || MEASURE.test(key)) return value;
  return Math.abs(value) < 1e8 ? `(حدود ${Math.round(value / 1000) * 1000})` : `(عدد، ${String(Math.trunc(value)).length} رقم)`;
}

function plainText(key, text) {
  if (!text) return '';
  const hidden = `(متن، ${text.length} نویسه)`;
  if (key === 'memento' && !/^-?\d+$/.test(text)) return text.match(/\b[A-Za-z]{1,12}-(-?[\d.]+)/g)?.join(' ') || hidden; // where a PDF is scrolled to
  if (ADDRESS.test(key) || /^(mp[34]|flv):|^(https?:\/\/[^/]+)?\/_a7\//i.test(text)) return plainAddress(text);
  if (key === 'theName') return DOCUMENT.test(text) || /^Whiteboard( \d+)?$/i.test(text) ? text : hidden; // the name of a file, not of a person's screen
  if (PERSON.test(key)) return hidden;
  if (PLAIN.has(key) && /^[\w./:,+-]{1,80}$/.test(text)) return text;
  if (/^-?\d{1,15}(\.\d+)?$/.test(text)) return /^0\d/.test(text) ? hidden : String(plainNumber(key, Number(text)));
  if (WORD.test(text) || (/^(String|Method)$/.test(key) && EVENT.test(text))) return text;
  return hidden;
}

/** The same value without anything personal. Objects and lists keep their form. */
function plain(value, key = '') {
  if (value === null || value === undefined || typeof value === 'boolean') return value ?? null;
  if (typeof value === 'number') return plainNumber(key, value);
  if (typeof value === 'string') return plainText(key, value);
  if (key === 'users') return `(${[value.Object ?? value].flat().length} نفر)`;
  if (Array.isArray(value)) return value.map((one) => plain(one, key));
  if ('fullName' in value || 'originalName' in value) return '(یک نفر)';
  const own = {};
  // A field and its value can be written side by side: { code: "change", name: "isPlaying", newValue: true }. In any other object "name" may be a person's.
  const field = 'code' in value && typeof value.name === 'string' ? value.name : null;
  Object.entries(value).forEach(([name, one], i) => {
    if (field && name === 'name') own.name = FIELD.test(field) ? field : plainText('', field);
    else own[FIELD.test(name) ? name : `(نام ${i + 1}، ${name.length} نویسه)`] = plain(one, field && /^(newValue|oldValue|value)$/.test(name) ? field : name);
  });
  return own;
}

/** An XML element as plain objects: { tag: text or object }, with a list where a tag comes several times. */
function xmlValue(el) {
  if (!el.children.length) return el.textContent.trim();
  const own = {};
  for (const child of el.children) {
    const value = xmlValue(child);
    const name = child.tagName;
    if (!(name in own)) own[name] = value;
    else if (Array.isArray(own[name])) own[name].push(value);
    else own[name] = [own[name], value];
  }
  return own;
}

const short = (text, most = 4000) => (text.length > most ? text.slice(0, most) + ` … (${text.length} نویسه)` : text);

/** What the index says, one message a line. */
function plainIndex(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) return ['(XML خوانده نشد)'];
  return [...doc.documentElement.children].map((el) => {
    const { time, type } = Object.fromEntries([...el.attributes].map(({ name, value }) => [name, value]));
    return [time, type].map((text) => plainText('time', text || '')).filter(Boolean).concat(short(JSON.stringify(plain(xmlValue(el), el.tagName)))).join(' ');
  });
}

/** The events of one file: how often each kind comes, and what the ones say that are not only counted. */
function plainEvents(data) {
  const counts = {};
  const lines = { known: [], unknown: [] };
  for (const { ts, data: message } of ftMessages(data)) {
    let values;
    try { values = amfValues(message); } catch (e) { counts['(خوانده نشد: ' + e.message + ')'] = (counts['(خوانده نشد: ' + e.message + ')'] || 0) + 1; continue; }
    const at = [2, 1, 0].find((i) => typeof values[i] === 'string') ?? 0; // usually "playEvent", { time, … }, the name, the changes
    // The name of an event is a word of the program, so a new one can be written out.
    const name = values[0] === 'playEvent' && at === 2 && FIELD.test(values[2]) ? values[2] : plainText('String', String(values[at]));
    const about = values[1];
    const rest = values.slice(at + 1);
    counts[name] = (counts[name] || 0) + 1;
    if (COUNTED.test(name)) continue;
    const list = KNOWN.has(name) ? lines.known : lines.unknown;
    const own = counts[name];
    if (own > (list === lines.known ? 200 : 2000)) continue; // enough to see how it works
    const t = typeof about?.time === 'number' ? about.time : ts;
    list.push(`${(t / 1000).toFixed(3)} ${name} ${short(JSON.stringify(plain(rest.length === 1 ? rest[0] : rest)), 3000)}`);
  }
  return { counts, ...lines };
}

const firstBytes = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ') + ' ' + String.fromCharCode(...bytes.map((byte) => (byte > 32 && byte < 127 ? byte : 46)));

async function writeReport() {
  const index = await openRecording();
  if (!index) return undefined;
  const { base, xml, contents, streamMap, streamEnds, duration, ftNames } = index;
  const facts = await window.converterApp.facts();
  stage = 'build';

  const events = await parallel(ftNames, 4, async (name) => {
    const { status, data } = await download(streamUrl(base, name)).catch((e) => ({ status: e.message, data: null }));
    return { name, status, size: data?.length || 0, ...(isFlv(data) ? plainEvents(data) : { counts: {}, known: [], unknown: [] }) };
  });
  // Films first: nobody knows yet where they are. Only the beginning of a file is asked for.
  const documents = Object.values(contents).filter(({ paths }) => paths).sort((a, b) => Boolean(b.film) - Boolean(a.film));
  const addresses = [...new Set(documents.flatMap(({ film, pdfUrl, paths }) => film || (pdfUrl ? downloadAddresses(pdfUrl) : paths)))].slice(0, 40);
  const door = await locateFilms(filmsAmong(documents), base); // without a sign-in the answers below would say nothing
  if (door) return window.converterApp.signIn({ door, optional: true });
  const answers = await parallel(addresses, 4, async (address) => {
    const answer = await startOf(new URL(address, base)).catch((e) => ({ error: e.message }));
    return `${plainAddress(address)}\n    ${answer.error || `کد ${answer.status}، ${answer.type}، ${answer.size} بایت، ${firstBytes(answer.bytes.slice(0, 16))}${isLoginPage(answer.bytes) ? '، صفحهٔ ورود' : ''}`}`;
  });

  const parts = [
    ['برنامه', [`نسخهٔ ${facts.version}، ${facts.system}`, `سرور: ${new URL(base).host}`, `جلسه: ${title}`, `طول: ${clockOf(duration)}`]],
    ['محتواهای جلسه', Object.entries(contents).map(([ctID, { type, name, presId, pdfUrl, film, width, height, stream }]) => `${ctID} ${JSON.stringify(plain({
      shareType: type, theName: name, path: presId && `/_a7/${presId}/`, downloadUrl: pdfUrl, film: Boolean(film), contentW: width, contentH: height, streamID: stream }))}`)],
    ['صدا و تصویر (شروع و پایان به ثانیه)', Object.entries(streamMap).map(([name, start]) => `${plainText('streamName', name)} ${start} ${streamEnds[name] ?? ''}`)],
    ['فایل‌ها: پاسخ سرور به هر نشانی', answers],
    ['تعداد رویدادها', events.map(({ name, status, size, counts }) => `${name} (کد ${status}، ${size} بایت) ${JSON.stringify(counts)}`)],
    ['رویدادهایی که برنامه نمی‌شناسد', events.flatMap((file) => file.unknown)],
    ['رویدادهای دیگر', events.flatMap((file) => file.known)],
    ['آخرین دانلود همین جلسه', facts.log.map((line) => line.replace(/\?\S*/g, ''))],
    ['فهرست ضبط (indexstream.xml)', plainIndex(xml)],
  ];
  const head = `گزارش جلسه، برای سازندهٔ برنامه (t.me/shekariaidin)
عنوان جلسه و نام فایل‌های استاد در آن هست. نام شرکت‌کننده‌ها، شناسه‌ها، گفت‌وگوها، نوشته‌های روی تخته و رمز نیست.
`;
  let text = head + parts.map(([name, lines]) => `\n== ${name} ==\n${lines.join('\n') || '-'}\n`).join('');
  if (text.length > LIMIT) text = text.slice(0, LIMIT) + '\n(بقیه جا نشد)\n';
  return saveFiles([{ ending: ' - گزارش.txt', data: new TextEncoder().encode('\ufeff' + text), type: 'text/plain' }]);
}
const clockOf = (seconds) => new Date(Math.round(seconds || 0) * 1000).toISOString().slice(11, 19);
