'use strict';
// Imitates the portal (pooya) and a recording server (webinar1) with short generated sessions.
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

// ---- FLV + AMF0 -------------------------------------------------------------------------------
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (s) => { const b = Buffer.from(s); return Buffer.concat([u16(b.length), b]); };
function amf(v) {
  if (v === null) return Buffer.from([5]);
  if (typeof v === 'boolean') return Buffer.from([1, Number(v)]);
  if (typeof v === 'number') { const b = Buffer.alloc(9); b.writeDoubleBE(v, 1); return b; }
  if (typeof v === 'string') return Buffer.concat([Buffer.from([2]), str(v)]);
  if (Array.isArray(v)) return Buffer.concat([Buffer.from([10]), u32(v.length), ...v.map(amf)]);
  return Buffer.concat([Buffer.from([3]), ...Object.entries(v).flatMap(([k, x]) => [str(k), amf(x)]), Buffer.from([0, 0, 9])]);
}
function ftContent(events) {
  const parts = [Buffer.from('FLV\x01\x00\x00\x00\x00\x09\x00\x00\x00\x00', 'latin1')];
  for (const [seconds, event, changes] of events) {
    const data = Buffer.concat(['playEvent', { id: 1, name: 'playEvent', time: Math.round(seconds * 1000) }, event, changes].map(amf));
    const ms = Math.round(seconds * 1000) + 400; // the server writes events down a little later than they happen
    const head = Buffer.from([18, data.length >> 16, data.length >> 8, data.length, ms >> 16, ms >> 8, ms, ms >>> 24, 0, 0, 0]);
    parts.push(head, data, u32(data.length + 11));
  }
  return Buffer.concat(parts);
}
const change = (name, newValue) => [{ code: newValue === null ? 'delete' : 'change', name, newValue, oldValue: null }];
const shape = (type, col, x, y, width, height, more = {}) => ({ type, strokeCol: col, strokeWeight: 10, alpha: 1, rotation: 0, x, y, width, height, ...more });
const pencil = (col, x, y, width, height) => shape('pencil', col, x, y, width, height, { pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] });
const NO_FILL = 268435454;
/** Where the reader is in a PDF: from page `top` (scrolled by topPart) to page `bottom` (visible up to bottomPart). */
const memento = (top, topPart, bottom, bottomPart) => `|rotn-0|tPgNum-${top}|bPgNum-${bottom}|tPgPct-${topPart}|tLOff-41|tROff-57|bPgPct-${bottomPart}|AR-1.3333333333333333|zmSt-NaN|zmR-0.7322`;

// ---- PDF --------------------------------------------------------------------------------------
/** A PDF of coloured pages in different sizes: [[width, height, [red, green, blue]]], in points. */
function pdfOfPages(pages) {
  const fills = pages.map(([w, h, rgb]) => `${rgb.map((v) => v / 255).join(' ')} rg 0 0 ${w} ${h} re f`);
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => 3 + 2 * i + ' 0 R').join(' ')}]>>`,
    ...pages.flatMap(([w, h], i) => [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Contents ${4 + 2 * i} 0 R>>`, `<</Length ${fills[i].length}>>stream\n${fills[i]}\nendstream`])];
  let text = '%PDF-1.4\n';
  const at = objects.map((object, i) => { const start = text.length; text += `${i + 1} 0 obj${object}endobj\n`; return start; });
  return Buffer.from(`${text}xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${at.length + 1}/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF\n`);
}

// ---- SWF slides -------------------------------------------------------------------------------
const le16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function swf(tagCode, tagData, compressed) {
  const body = Buffer.concat([
    // RECT (four numbers of 16 bits after 5 bits for the 16): 0, 1280, 0, 720 in twentieths. Then frame rate and count.
    Buffer.from(('10000' + [0, 1280, 0, 720].map((n) => (n * 20).toString(2).padStart(16, '0')).join('')).padEnd(72, '0').match(/.{8}/g).map((b) => parseInt(b, 2))), le16(256), le16(1),
    le16((tagCode << 6) | 63), le32(tagData.length), tagData, le16(0),
  ]);
  const head = Buffer.concat([Buffer.from(compressed ? 'CWS\x09' : 'FWS\x09', 'latin1'), le32(body.length + 8)]);
  return Buffer.concat([head, compressed ? zlib.deflateSync(body) : body]);
}
function lossless(argb, w = 640, h = 360) {
  return Buffer.concat([le16(1), Buffer.from([5]), le16(w), le16(h), zlib.deflateSync(Buffer.alloc(w * h * 4, Buffer.from(argb)))]);
}

const cdata = (s) => `<![CDATA[${s}]]>`;
const tags = (values) => Object.entries(values).map(([name, value]) => `<${name}>${typeof value === 'object' ? tags(value) : cdata(value)}</${name}>`).join('');
/** One entry of the room's list of contents, as the index holds it. */
const entry = (ct, newValue) => `<Message time="0" type="data"><Method>${cdata('playEvent')}</Method><Object><id>${cdata(24)}</id><name>${cdata('ContentManagerId_Mainstream')}</name></Object><String>${cdata('setContentSo')}</String>
<Array><Object><code>${cdata('change')}</code><name>${cdata(ct)}</name><newValue>${newValue}</newValue><oldValue>${cdata('')}</oldValue></Object></Array></Message>`;
const slidesOf = (ct, id) => entry(ct, tags({ ctID: ct, documentDescriptor: { contentH: 720, contentW: 1280, downloadUrl: '', playbackFileName: '', theType: 'producer-hybrid', theUrl: `/_a7/${id}/default/viewer.swf` }, shareType: 'document' }));
const pdfOf = (ct, id, name) => entry(ct, tags({ ctID: ct, documentDescriptor: { contentH: 100, contentW: 100, downloadUrl: `/system/download?download-url=/_a7/${id}/source/&name=${name}`, playbackFileName: `/_a7/${id}/output/`, theType: 'pdf2swf', theUrl: `/_a7/${id}/output/` }, shareType: 'document' }));
/** A film that was played as a file, as a real server writes it: a stream, and two folders that lead to the file. */
const filmOf = (ct, name, id) => entry(ct, tags({ breakoutRoomID: 0, ctID: ct, documentDescriptor: { contentH: 480, contentOutputPath: '', contentW: 640, customData: '', downloadUrl: '', fileSize: 138969390,
  originatingSco: 1200211, parameters: '', playbackFileName: '/common/players/flvplayer.swf', playbackFileNameHTMLClient: `/${id}html/`, registerContentUrl: `/${id}reg/`, scoID: 1200211, scoPath: `7/1200211-1/output/${name}`,
  theName: name, theSuffix: 1, theType: 'mp4', theUrl: `mp4:7/1200211-1/output/${name}`, version: 8 }, phase: 'ready', shareType: 'document', whoStartedIt: 1 }));
const boardOf = (ct) => entry(ct, `<Number>${cdata(ct)}</Number><String>${cdata('wb')}</String><Array><String>${cdata('Whiteboard')}</String></Array>`);
const screenOf = (ct, stream) => entry(ct, tags({ ctID: ct, screenDescriptor: { pubUserID: 56, streamID: stream }, shareType: 'screen' }));

const PEOPLE = { 1: 'استاد نمونه‌پور', 9: 'Student Examplezadeh' };
/** Two people in the room: number 1 is the teacher, number 9 a student. As in real recordings, the streams only name the number. */
const ROOM = `<Message time="0" type="data"><Method>${cdata('playEvent')}</Method><Object><id>${cdata(17)}</id></Object><Object><users>${[[1, 'owner'], [9, 'viewer']]
  .map(([id, role]) => `<Object><fullName>${cdata(PEOPLE[id])}</fullName><originalName>${cdata(PEOPLE[id])}</originalName><id>${cdata(id)}</id><pID>${cdata(5000 + id)}</pID><role>${cdata(role)}</role></Object>`).join('')}</users></Object></Message>`;

/** streams: [name, second of the start, number of the person] */
function indexXml({ streams, duration, contents = '', files = [] }) {
  // The message about a stream is up to half a second away from its real start, which is in startTime.
  return `<root>${ROOM}${streams.map(([name, t, who = 1]) => `<Message time="${Math.max(0, t * 1000 - 400)}" type="data"><Method>${cdata('playEvent')}</Method><String>${cdata('streamAdded')}</String><Object><startTime>${cdata(t * 1000)}</startTime><streamName>${cdata('/' + name)}</streamName><streamPublisherID>${cdata(who)}</streamPublisherID></Object></Message>`).join('')}
<Message time="0"><Method>${cdata('onMetaData')}</Method><Number>${cdata(duration.toFixed(1))}</Number></Message>${files.map((name) => `<fileName>${cdata(name)}</fileName>`).join('')}${contents}
<Message time="${duration * 1000}"></Message></root>`;
}

function buildFiles(dir) {
  const make = (name, args) => {
    const file = path.join(dir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file]);
    return fs.readFileSync(file);
  };
  // Nellymoser audio and Flash screen video: the codecs Adobe Connect itself records with.
  const tone = (hz, s, volume = 1) => make(`tone${hz}.flv`, ['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${s}`, '-af', `volume=${volume}`, '-ar', '22050', '-ac', '1', '-c:a', 'nellymoser']);
  /** Moves the packets from a second on: nobody spoke before them, so nothing was recorded. */
  const pause = (file, from, seconds, kind = 8) => { // 8: sound, 9: picture
    for (let off = 13; off + 11 <= file.length; off += 15 + file.readUIntBE(off + 1, 3)) {
      const ms = file.readUIntBE(off + 4, 3);
      if (file[off] === kind && ms >= from * 1000) file.writeUIntBE(ms + seconds * 1000, off + 4, 3);
    }
    return file;
  };
  const early = tone(440, 6);
  const late = pause(tone(880, 4), 2, 2); // four seconds of tone with a pause of two seconds in the middle
  const loud = pause(tone(500, 4, 4), 0, 1); // starts with a second of silence that is not in the file
  const quiet = tone(600, 4, 0.8);
  const hum = tone(50, 4, 0.18); // the mains, as loud as in a real class: about -37 dB
  const screen = make('screen.flv', ['-f', 'lavfi', '-i', 'testsrc=size=800x600:rate=5:duration=12', '-c:v', 'flashsv']);
  const screen2 = make('screen2.flv', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=5:duration=4', '-c:v', 'flashsv']);
  // As in real classes, the first picture comes some time after the sharing has started.
  const screen3 = pause(make('screen3.flv', ['-f', 'lavfi', '-i', 'color=c=yellow:size=640x360:rate=5:duration=3', '-c:v', 'flashsv']), 0, 1, 9);
  const one = make('one.flv', ['-f', 'lavfi', '-i', 'color=c=white:size=640x360:rate=5', '-frames:v', '1', '-c:v', 'flashsv']);
  // Cameras are recorded together with the microphone. The size of the picture may change on the way.
  const camera = (name, color, size, seconds, codec = 'flv', sound = 0) => make(name + '.flv', ['-f', 'lavfi', '-i', `color=c=${color}:size=${size}:rate=10:duration=${seconds}`,
    ...(sound ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${sound}`, '-ar', '22050', '-ac', '1', '-c:a', 'nellymoser'] : []), '-pix_fmt', 'yuv420p', '-c:v', codec]);
  const follow = (file, next, seconds) => Buffer.concat([file, pause(next, 0, seconds, 9).subarray(13)]);
  const teacher = pause(camera('teacher', 'purple', '320x240', 2, 'flv', 7), 0, 2, 9); // two seconds of sound before the camera goes on
  /** Spoils every picture of a camera. */
  const spoil = (file, how) => {
    for (let off = 13; off + 11 <= file.length; off += 15 + file.readUIntBE(off + 1, 3)) if (file[off] === 9) how(file.subarray(off + 11, off + 11 + file.readUIntBE(off + 1, 3)));
    return file;
  };
  const unknown = spoil(camera('unknown', 'white', '320x240', 3), (picture) => { picture[0] |= 15; }); // a format that nobody knows
  const broken = spoil(camera('broken', 'white', '320x240', 3, 'libx264'), (picture) => { if (picture[1]) picture.fill(0, 5); }); // its size is known, but nothing can be seen
  const film = make('film.mp4', ['-f', 'lavfi', '-i', 'color=c=purple:size=640x360:rate=10:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const jpeg = make('blue.jpg', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360', '-frames:v', '1', '-update', '1']);
  const pdf = fs.readFileSync(path.join(__dirname, 'fixtures', 'slides.pdf'));

  const slides = [
    swf(36, lossless([255, 255, 0, 0]), true),                    // red, DefineBitsLossless2, compressed file
    swf(20, lossless([0, 0, 255, 0]), false),                     // green, DefineBitsLossless, plain file
    swf(21, Buffer.concat([le16(1), jpeg]), true),                // blue, DefineBitsJPEG2
  ];
  // 640×360 points of colour 1 in a list of two colours, as real slides with few colours are.
  const listed = (rgb) => swf(20, Buffer.concat([le16(1), Buffer.from([3]), le16(640), le16(360), Buffer.from([1]), zlib.deflateSync(Buffer.concat([Buffer.from([0, 0, 0, ...rgb]), Buffer.alloc(640 * 360, 1)]))]), true);
  const page = (n) => change('anyChangeSlideIndex', n);
  const files = {
    // Slides and the room's whiteboard. An older file is still in the room; it was never shown.
    '/pswf/output/indexstream.xml': indexXml({
      streams: [['cameraVoip_1_2', 0], ['cameraVoip_1_5', 12]], duration: 20, files: ['FtContent1'],
      contents: slidesOf(5, 111) + slidesOf(3, 666) + boardOf(7),
    }),
    '/pswf/output/cameraVoip_1_2.flv': early,
    '/pswf/output/cameraVoip_1_5.flv': late,
    '/pswf/output/FtContent1.flv': ftContent([
      [0, 'setContentSo', change('ctID', 5)],
      [0, 'setPptLoaderSo', page(0)],
      [4, 'setPptLoaderSo', [...change('slideIndex', 1), ...page(1)]],
      [6, 'set_WB_So_1', change('s1', pencil(0xff00ff, 200, 200, 1000, 0))],   // magenta line on the second slide
      [10, 'setPptLoaderSo', page(2)],                                          // this one is not in slideIndex
      [14, 'setContentSo', change('ctID', 7)],                                  // switch to an empty whiteboard
      [14, 'setWBSo', change('currentPage', 1)],
      [16, 'set_WB_So_1', change('s2', pencil(0x000000, 100, 300, 600, 0))],   // black line on the whiteboard
      [17.2, 'set_WB_So_1', change('s3', pencil(0xff0000, 100, 450, 600, 0))], // red line, just after a half second
      [19, 'setContentSo', change('ctID', 5)],                                  // back to the slides, on the first
      [19, 'setPptLoaderSo', page(0)],
    ]),
    // The teacher opens two files, each with its own second slide, and comes back to the first.
    '/ptwo/output/indexstream.xml': indexXml({ streams: [['cameraVoip_6_2', 0]], duration: 10, files: ['FtContent6'], contents: slidesOf(11, 111) + slidesOf(12, 666) }),
    '/ptwo/output/cameraVoip_6_2.flv': early,
    '/ptwo/output/FtContent6.flv': ftContent([
      [0, 'setContentSo', change('ctID', 11)],
      [2, 'setPptLoaderSo', page(1)],
      [3, 'set_WB_So_1', change('s1', pencil(0xff00ff, 200, 200, 1000, 0))], // a line on the second slide of the first file
      [4, 'setContentSo', change('ctID', 12)],
      [4, 'setPptLoaderSo', page(1)],
      [6, 'setContentSo', change('ctID', 11)],
      [8, 'setPptLoaderSo', page(2)],
    ]),
    // Slides with shapes, the teacher's own screen in the middle of the class, a moment with nothing shared.
    '/pmixed/output/indexstream.xml': indexXml({
      streams: [['cameraVoip_7_2', 2], ['screenshare_7_4', 6], ['cameraVoip_7_5', 10], ['cameraVoip_7_9', 14.5]], duration: 19, files: ['FtContent7'],
      contents: slidesOf(21, 111) + screenOf(22, 'screenshare_7') + boardOf(24),
    }),
    '/pmixed/output/cameraVoip_7_2.flv': loud,
    '/pmixed/output/cameraVoip_7_5.flv': quiet,
    '/pmixed/output/cameraVoip_7_9.flv': hum,
    '/pmixed/output/screenshare_7_4.flv': screen3,
    '/pmixed/output/FtContent7.flv': ftContent([
      [0, 'setContentSo', change('ctID', 21)],
      [2, 'setPptLoaderSo', page(1)],
      [2.3, 'set_WB_So_1', change('r', shape('rectangle', 0x0000ff, 100, 100, 400, 200, { fillCol: NO_FILL }))],
      [2.3, 'set_WB_So_1', change('l', shape('line', 0xff0000, 700, 100, 400, 200, { basePercentX: 0, basePercentY: 0.5, headPercentX: 1, headPercentY: 0.5 }))],
      [4.3, 'set_WB_So_1', change('r', null)],                                   // the rectangle is rubbed out
      [6, 'setContentSo', change('ctID', 22)],
      [10, 'setContentSo', change('ctID', -1)],
      [11, 'setContentSo', change('ctID', 21)],
      [11, 'setPptLoaderSo', page(2)],
      [13, 'setContentSo', change('ctID', 24)],
      [13, 'setWBSo', change('currentPage', 0)],
      [13, 'set_WB_So_0', change('e', shape('ellipse', 0x000000, 300, 200, 200, 200, { fillCol: 0xff8000 }))],
    ]),
    // Three short slides that start with number 1; the second one holds no picture.
    '/pbroken/output/indexstream.xml': indexXml({ streams: [['cameraVoip_5_2', 0]], duration: 8, files: ['FtContent5'], contents: slidesOf(9, 555) }),
    '/pbroken/output/cameraVoip_5_2.flv': early,
    '/pbroken/output/FtContent5.flv': ftContent([[0, 'setContentSo', change('ctID', 9)], [2, 'setPptLoaderSo', page(2)], [4, 'setPptLoaderSo', page(3)]]),
    '/ppdf/output/indexstream.xml': indexXml({ streams: [['cameraVoip_2_2', 0]], duration: 15, files: ['FtContent2'], contents: pdfOf(8, 222, 'slides.pdf') }),
    '/ppdf/output/cameraVoip_2_2.flv': early,
    '/ppdf/output/FtContent2.flv': ftContent([
      [0, 'setContentSo', change('ctID', 8)],
      [0, 'setPdfContentSo', change('memento', memento(0, 0, 1, 0.4))],
      [5, 'setPdfContentSo', change('memento', memento(1, 0, 2, 0.4))],
      [10, 'setPdfContentSo', change('memento', memento(1, 0.8, 2, 0.9))], // most of the screen shows the third page
    ]),
    // Everyone may turn the pages for themselves. Then the recording knows only the first one.
    '/pfree/output/indexstream.xml': indexXml({ streams: [['cameraVoip_8_2', 0]], duration: 8, files: ['FtContent8'], contents: slidesOf(5, 111) + pdfOf(8, 222, 'slides.pdf') }),
    '/pfree/output/cameraVoip_8_2.flv': early,
    '/pfree/output/FtContent8.flv': ftContent([
      [0, 'setContentSo', change('ctID', 8)],
      [0, 'setPdfContentSo', [...change('individualControl', true), ...change('memento', memento(0, 0, 1, 0.49))]],
    ]),
    // Five minutes long, but only four seconds of it were recorded. The slide and a line are there from the beginning.
    '/pcut/output/indexstream.xml': indexXml({ streams: [['cameraVoip_9_2', 40]], duration: 300, files: ['FtContent9'], contents: slidesOf(5, 111) }),
    '/pcut/output/cameraVoip_9_2.flv': quiet,
    '/pcut/output/FtContent9.flv': ftContent([
      [0, 'setContentSo', change('ctID', 5)],
      [0, 'setPptLoaderSo', page(1)],
      [1, 'set_WB_So_1', change('s1', pencil(0xff00ff, 200, 200, 1000, 0))],
      [42, 'setPptLoaderSo', page(2)],
    ]),
    // The teacher's camera beside slides and beside a shared screen. A student has the camera on all the time.
    '/pcam/output/indexstream.xml': indexXml({
      streams: [['cameraVoip_10_2', 1], ['cameraVoip_11_3', 0, 9], ['screenshare_10_4', 8], ['cameraVoip_10_5', 9]], duration: 15, files: ['FtContent10'],
      contents: slidesOf(5, 111) + screenOf(22, 'screenshare_10'),
    }),
    '/pcam/output/cameraVoip_10_2.flv': follow(teacher, camera('smaller', 'purple', '160x120', 2), 4),
    '/pcam/output/cameraVoip_11_3.flv': camera('student', 'magenta', '320x240', 15),
    '/pcam/output/screenshare_10_4.flv': screen3,
    '/pcam/output/cameraVoip_10_5.flv': follow(camera('sharp', '0x0080ff', '640x480', 1.5, 'libx264'), camera('sharper', '0x0080ff', '320x240', 1.5, 'libx264'), 1.5),
    '/pcam/output/FtContent10.flv': ftContent([
      [0, 'setContentSo', change('ctID', 5)],
      [0, 'setPptLoaderSo', page(0)],
      [5, 'setPptLoaderSo', page(1)],
      [8, 'setContentSo', change('ctID', 22)],
      [9.2, 'handleRecordingCursorDataMessage', { btn: false, cursor: 1, windowInteractable: true, x: 1273, y: 175 }], // not within the recorded picture
      [12.5, 'setContentSo', change('ctID', 5)],
      [12.5, 'setPptLoaderSo', page(2)],
    ]),
    // Nothing but the teacher's camera, and at the end two that cannot be read.
    '/pface/output/indexstream.xml': indexXml({ streams: [['cameraVoip_12_2', 0], ['cameraVoip_12_3', 6], ['cameraVoip_12_4', 9]], duration: 12, files: ['FtContent12'] }),
    '/pface/output/cameraVoip_12_2.flv': camera('face', 'green', '320x240', 5, 'flv', 9),
    '/pface/output/cameraVoip_12_3.flv': unknown,
    '/pface/output/cameraVoip_12_4.flv': broken,
    '/pface/output/FtContent12.flv': ftContent([]),
    // The teacher writes on PDF pages of three sizes. The strokes are in points of the page they are on.
    '/ppen/output/indexstream.xml': indexXml({ streams: [['cameraVoip_13_2', 0]], duration: 12, files: ['FtContent13'], contents: pdfOf(8, 333, 'sizes.pdf') }),
    '/ppen/output/cameraVoip_13_2.flv': early,
    '/ppen/output/FtContent13.flv': ftContent([
      [0, 'setContentSo', change('ctID', 8)],
      [0, 'setPdfContentSo', change('memento', memento(0, 0, 1, 0.1))],
      [2, 'set_WB_So_0', change('0', pencil(0xffffff, 100, 300, 400, 0))],
      [4, 'setPdfContentSo', change('memento', memento(1, 0, 2, 0.1))],
      [5, 'set_WB_So_1', change('0', pencil(0xffffff, 100, 600, 400, 0))],
      [8, 'setPdfContentSo', change('memento', memento(2, 0, 2, 1))],
      [9, 'set_WB_So_2', change('0', pencil(0xffffff, 700, 500, 200, 0))],
    ]),
    // Nothing but a film, and among the events some that nobody knows.
    '/pfilm/output/indexstream.xml': indexXml({ streams: [], duration: 12, files: ['FtContent14', 'FtChat14'], contents: filmOf(31, FILM_NAME, 'pfilm1')
      + `<Message time="3000" type="data"><Method>${cdata('playEvent')}</Method><String>${cdata('سلام استاد، شمارهٔ من 09120000000 است')}</String><Number>${cdata('4040001.0')}</Number><Object><name>${cdata('examplereza')}</name><theName>${cdata('example.reza')}</theName></Object></Message>` }),
    '/pfilm/output/FtContent14.flv': ftContent([
      [0, 'setContentSo', change('ctID', 31)],
      [0.2, 'load', `mp4:7/1200211-1/output/${FILM_NAME}`],
      [0.3, 'seek', [1.5, true]],
      [0.6, 'somethingNobodyKnows', 31],
      [0.9, 'seek', [1.5, false, 900]],
      [1, 'setMovieSo', [...change('isPlaying', true), ...change('headTime', 0), ...change('startedBy', PEOPLE[1]), ...change('userID', 4040001),
        ...change('4040002', { name: 'examplereza', by: 4040003, 'guest@example.com': true }), ...change('startsAt', 1234567), ...change('xyz', 2345678), ...change('big', 9120000001)]],
      [4.5, 'setMovieSo', [...change('isPlaying', false), ...change('headTime', 3.25), ...change('label', PEOPLE[9]), ...change('playState', 'paused')]],
      [5, 'set_WB_So_0', change('1', shape('text', 0, 10, 10, 90, 20, { text: 'نوشتهٔ تخته' }))],
    ]),
    [`/pfilm1html/output/${encodeURIComponent(FILM_NAME)}`]: film,
    // The teacher points at things: on slides, on a PDF that shows one page and a half at a time, on a whiteboard.
    '/pdot/output/indexstream.xml': indexXml({ streams: [['cameraVoip_17_2', 0], ['cameraVoip_17_3', 14]], duration: 20, files: ['FtContent17'], contents: slidesOf(41, 111) + pdfOf(42, 444, 'wide.pdf') + boardOf(43) }),
    '/pdot/output/cameraVoip_17_2.flv': early,
    '/pdot/output/cameraVoip_17_3.flv': early,
    '/pdot/output/FtContent17.flv': ftContent([
      [0, 'setPointerSo', [...change('visible', true), ...change('x', 50), ...change('y', 50)]], // it was never taken
      [0, 'setContentSo', change('ctID', 41)],
      [0, 'setPptLoaderSo', page(1)],
      [2, 'setPointerSo', [...change('x', 25), ...change('y', 75), ...change('tID', 9)]],
      [4, 'setPointerSo', [...change('x', 75), ...change('tID', 9)]], // only what has changed
      [6, 'setPptLoaderSo', page(2)],
      [7, 'setPointerSo', [...change('x', 50), ...change('y', 50), ...change('tID', 9)]],
      [8, 'setPointerSo', change('visible', false)],
      [9, 'setContentSo', change('ctID', 42)],
      [9, 'setPdfContentSo', change('memento', memento(0, 0, 1, 0.4936708860759494))],
      [10, 'setPointerSo', [...change('visible', true), ...change('x', 49), ...change('y', 10)]],
      [12, 'setPointerSo', change('y', 90)], // on the half of the next page that is not in the video
      [13, 'setPdfContentSo', change('memento', memento(1, 0.25, 2, 0.7436708860759494))],
      [14, 'setPointerSo', change('y', 20)],
      [15.5, 'setPdfContentSo', change('memento', memento(1, 0.25, 2, 0.7436708860759494).replace('rotn-0', 'rotn-90'))],
      [16, 'setContentSo', change('ctID', 43)],
      [16, 'setWBSo', change('currentPage', 0)],
      [17, 'setPointerSo', [...change('x', 20), ...change('y', 30)]],
    ]),
    // The mouse while the teacher's screen is shared: first alone, then beside a camera.
    '/pmouse/output/indexstream.xml': indexXml({ streams: [['cameraVoip_18_2', 0], ['screenshare_18_4', 2], ['cameraVoip_18_5', 6.5]], duration: 11, files: ['FtContent18'], contents: slidesOf(51, 111) + screenOf(52, 'screenshare_18') }),
    '/pmouse/output/cameraVoip_18_2.flv': early,
    '/pmouse/output/screenshare_18_4.flv': screen3,
    '/pmouse/output/cameraVoip_18_5.flv': camera('mate', '0x0080ff', '640x480', 2.5, 'libx264'),
    '/pmouse/output/FtContent18.flv': ftContent([
      [0, 'setContentSo', change('ctID', 51)],
      [0, 'setPptLoaderSo', page(0)],
      [2, 'setContentSo', change('ctID', 52)],
      [2, 'setCamSo', [...change('pubId', 4040001), ...change('w', 1280), ...change('h', 720)]], // the screen, recorded in half its size
      ...[[3.5, 320, 180], [4.5, 640, 360], [6, 960, 180], [7.2, 960, 540]].map(([t, x, y]) => [t, 'handleRecordingCursorDataMessage', { btn: false, cursor: 1, windowInteractable: true, x, y }]),
      [9, 'setContentSo', change('ctID', 51)],
      [9, 'setPptLoaderSo', page(2)],
    ]),
    '/444/source/wide.pdf': pdfOfPages([[960, 540, [0, 128, 0]], [960, 540, [0, 0, 255]], [960, 540, [0, 128, 0]]]),
    // A film in the middle of a class with slides and a microphone.
    '/pboth/output/indexstream.xml': indexXml({ streams: [['cameraVoip_15_2', 0]], duration: 10, files: ['FtContent15'], contents: slidesOf(5, 111) + filmOf(32, 'part.mp4', 'pfilm2') }),
    '/pboth/output/cameraVoip_15_2.flv': early,
    '/pboth/output/FtContent15.flv': ftContent([[0, 'setContentSo', change('ctID', 5)], [0, 'setPptLoaderSo', page(0)], [3, 'setContentSo', change('ctID', 32)], [7, 'setContentSo', change('ctID', 5)], [7, 'setPptLoaderSo', page(1)]]),
    '/pfilm2reg/': film,
    // A film that is nowhere: the server answers every address with a web page.
    '/pgone/output/indexstream.xml': indexXml({ streams: [], duration: 2520, files: ['FtContent16'], contents: filmOf(33, FILM_NAME, 'pfilm3') }),
    '/pgone/output/FtContent16.flv': ftContent([[0, 'setContentSo', change('ctID', 33)]]),
    '/333/source/sizes.pdf': pdfOfPages([[720, 540, [255, 0, 0]], [595, 842, [0, 128, 0]], [960, 540, [0, 0, 255]]]),
    '/222/source/slides.pdf': pdf,
    '/pscreen/output/indexstream.xml': indexXml({ streams: [['screenshare_3_1', 0], ['cameraVoip_3_2', 3], ['screenshare_3_3', 7], ['screenshare_3_4', 8], ['screenshare_3_5', 11]], duration: 12 }),
    '/pscreen/output/screenshare_3_1.flv': screen,
    '/pscreen/output/screenshare_3_3.flv': screen.subarray(0, 13), // shared for a moment, nothing was recorded
    '/pscreen/output/screenshare_3_4.flv': screen2,
    '/pscreen/output/screenshare_3_5.flv': one, // a single picture
    '/pscreen/output/cameraVoip_3_2.flv': early,
  };
  [listed([255, 255, 0]), swf(36, lossless([255, 0, 255, 255]), true)].forEach((s, i) => { files[`/_a7/666/default/data/slide${i}.swf`] = s; }); // yellow, cyan
  slides.forEach((s, i) => { files[`/_a7/111/default/data/slide${i}.swf`] = s; });
  [slides[0], swf(9, Buffer.from([255, 255, 255]), false), slides[2]].forEach((s, i) => { files[`/_a7/555/default/data/slide${i + 1}.swf`] = s; });
  for (const name of Object.keys(files)) if (name.startsWith('/pfree/')) files[name.replace('pfree', 'pterm')] = files[name];
  return files;
}

const SESSIONS = [['pswf', 'جلسه ۱ - اسلاید و تخته: مقدمه/معرفی'], ['ppdf', 'جلسه ۲ - PDF'], ['pscreen', 'جلسه ۳ - اشتراک صفحه']];

// The courses of the term. SESSIONS belongs to the first one.
const COURSES = [
  { id: '101', title: 'ریاضی عمومی 1', sessions: SESSIONS },
  { id: '102', title: 'فیزیک 2: موج/نور', sessions: [['pslow', 'جلسه ۴ - تمرین <b>&lt;img src=x&gt;</b>'], ['pbroken', 'جلسه ۵'], ['ptwo', 'جلسه ۶'], ['pmixed', 'جلسه ۷'], ['pfree', 'جلسه ۸'], ['pcut', 'جلسه ۹'], ['pcam', 'وب‌کم کنار اسلاید'], ['pface', 'فقط وب‌کم'], ['ppen', 'نوشتن روی PDF']] },
  { id: '103', title: 'کارگاه عمومی', sessions: [] },
];

// One more course, for control.films: the teacher plays films.
const FILM_NAME = 'FP-94-SOLID RHEOLOGY-S3.MP4';
/** And one for control.pointer. */
const POINTER = { id: '105', title: 'هندسه', sessions: [['pdot', 'نشانگر استاد'], ['pmouse', 'ماوس استاد']] };
const FILMS = { id: '104', title: 'رئولوژی', sessions: [['pfilm', 'فقط فیلم'], ['pboth', 'فیلم کنار درس'], ['pgone', 'فیلم گم‌شده']] };

// Earlier terms, by year and semester. closed: the portal names the session without a link. The first two courses share a cell of the plan.
const EARLIER = {
  '1404-3': [{ id: '251', title: 'زبان تخصصی', sessions: [] }],
  '1404-2': [
    { id: '201', title: 'ریاضی عمومی 2 (1)', sessions: [['old1', 'مرور فصل ۱', 'closed'], ['old2', 'مرور فصل ۲', 'closed']] },
    { id: '202', title: 'اندیشه اسلامی 1', sessions: [['old3', 'جلسهٔ آغاز', 'closed'], ['pterm', 'جلسهٔ پایان']] },
    { id: '203', title: 'آزمایشگاه', sessions: [] },
  ],
  '1403-1': [{ id: '301', title: 'فارسی عمومی', sessions: [['old4', 'نگارش', 'closed']] }],
};

const ACCOUNT = { user: 'student', password: 'fixture-only' }; // exists only in this fixture

// Same structure and class names as the university's page, including rules that must be overridden.
const loginPage = (wrong, captcha = wrong) => `<!doctype html><html dir="rtl"><title>پرتال جامع اعضاء</title><style>
  body { font-family: IRANSans; margin: 0 } .fa { font-family: FontAwesome } .d-flex { display: flex !important } .min-vh-100 { min-height: 100vh !important }
  .row { display: flex; flex-wrap: wrap; margin: 0 -15px } .container { max-width: 960px; margin: auto; padding: 0 15px } .col-md-9 { flex: 0 0 75%; max-width: 75% } .mx-auto { margin: 0 auto !important }
  .col-md-7 { flex: 0 0 58%; max-width: 58% } .col-md-5 { flex: 0 0 41%; max-width: 41% } .p-4 { padding: 24px !important } .bg-light { background-color: #f8f9fa !important }
  .left-side { background: #167abc; color: #fff } .input-group { display: flex; background: #fff; border: 1px solid #c2cad8 } input { border: 0; flex: 1 } .btn { display: inline-block; border: 1px solid } .btn-primary { background: #167abc }
  * { box-sizing: border-box }</style>
<main class="d-flex align-items-center min-vh-100 py-3"><div class="container"><div class="row"><div class="col-md-9 mx-auto"><div class="login-card row bg-light shadow mx-2">
<div class="col-md-7 p-4 pt-5"><h1><a href="https://www.um.ac.ir">logo</a></h1><h2><span>پرتال ورود یکپارچه اعضا</span></h2>
<form class="login-form px-md-4" name="LoginForm" method="POST">
${['UserID:text:نام کاربری:fa-user-circle', 'password:password:رمز عبور:fa-lock'].map((f) => f.split(':')).map(([name, type, label, icon]) => `<div class="form-group row"><div class="col"><div class="input-group pr-1 rounded"><input class="form-control border-0" id="${name}" name="${name}" type="${type}" placeholder="${label}" required><a href="javascript:void window.open('https://pooya.um.ac.ir/shares/keyboard.php','kbwin','width=430, height=200')"><i class="fa text-secondary fa-keyboard">k</i></a><i class="fa text-secondary ${icon}">i</i></div></div></div>`).join('')}
${captcha ? `<div class="form-group row" id="captcha"><div class="col">${wrong ? '<p class="text-danger">نام کاربری یا رمز عبور اشتباه است</p>' : ''}<img alt="captcha" width="200" height="60"><input type="text" name="captcha" id="code"></div></div>` : ''}
<div class="form-group row align-items-center"><div class="col-md-6"><button class="btn btn-primary btn-block" type="submit">ورود</button></div><div class="col-md-6 text-right forget-pass"><a href="https://pooya.um.ac.ir/framework/UserRecoveryPassForm.php">فراموشی رمز ورود</a></div></div>
<div class="form-group row align-items-center"><div class="col-md-12"><a class="btn btn-outline-primary font-weight-bold w-100" href="https://pooya.um.ac.ir/gateway/auth/redirect.php" target="_self">ورود از طریق پنجره ملی خدمات دولت هوشمند</a></div></div>
</form></div><div class="col-md-5 pt-5 p-4 left-side">اطلاعیه‌ها</div></div></div></div></div></main></html>`;

// Adobe Connect's own sign-in page. Like the real server it answers every request of a stranger, with status 200.
const connectLogin = (next) => `<html lang="en"><head><title>Adobe Connect Central Login</title></head><body class="loginClass">
<form id="contentForm" method="post" action="/system/login?next=${encodeURIComponent(next)}"><div id="systemContainer" style="min-width:950px"><div id="loginBgColorX"><div id="loginFormX"><div class="main-login-form">
<div class="login-page-header">logo</div><hr class="horizontal-line"><div id="loginSection"><div id="formContainer"><div><label for="login" id="username">Username</label><input class="login-textfield" type="text" name="login" id="name" placeholder="Type here">
<label for="password" id="password">Password</label><input class="login-textfield" type="password" name="password" id="pwd" placeholder="Type here">
<div class="login-form-remember-me-placeholder"><div class="login-form-forgot-password"><a href="/system/login-content/reset">Forgot password?</a></div></div></div>
<div class="login-form-placeholder"><input type="submit" value="Login" id="login-button"></div></div></div></div></div><div class="side-logo"><img width="700" height="600"></div></div></div></form></body></html>`;

async function startServer(dir) {
  // hidden: a session that the portal does not list any more.
  // range: can the recording server send the rest of a file? speed: bytes a second for its larger files together, 0 for all at once.
  // late: milliseconds until the recording server refuses a stranger who asks for a recording.
  // step: milliseconds between the 24 pieces of the one file that always comes slowly.
  // release: the newest version of the app on GitHub, { latest, files: { name: Buffer } }. cut: bytes after which its download breaks once.
  // password: what the servers accept now. captcha: the portal's form asks for one from the start.
  // films: is there a fourth course, with films?
  // open: recordings can be read without a sign-in, but not the films in them. locked: nobody gets the films.
  const control = { films: false, pointer: false, open: false, locked: false, down: false, captcha: false, noCourses: false, noPlan: false, betweenTerms: false, hidden: '', range: true, speed: 0, step: 100, late: 0, release: null, cut: 0, password: ACCOUNT.password, serverPassword: ACCOUNT.password };
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=um.ac.ir',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  const files = buildFiles(dir);
  const requests = [];
  const plans = []; // the terms whose weekly plan was asked for
  let dropped = false;
  const sharing = new Set(); // answers that share the slow connection

  const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    const host = req.headers.host;
    const { pathname, searchParams } = new URL(req.url, 'https://x');
    const signedIn = /BREEZESESSION=ok/.test(req.headers.cookie || '');
    requests.push({ host, method: req.method, pathname, url: req.url, range: req.headers.range, cookie: req.headers.cookie, signedIn, agent: req.headers['user-agent'] });
    const html = (body, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body); };

    const go = (location, headers = {}) => { res.writeHead(302, { location, ...headers }); res.end(); };
    const portalCookie = { 'set-cookie': 'PUYA=ok; Path=/; Secure; HttpOnly; SameSite=Lax' };
    if (host === 'oauth.um.ac.ir') {
      if (req.method !== 'POST') return html(loginPage(false, control.captcha));
      let body = '';
      req.on('data', (d) => { body += d; }).on('end', () => {
        const form = new URLSearchParams(body);
        const right = form.get('UserID') === ACCOUNT.user && form.get('password') === control.password;
        right ? go('https://pooya.um.ac.ir/gateway/OAuthPuyaAuthenticate.php') : html(loginPage(true));
      });
      return;
    }
    if (host === 'sso.gov.example') { // the national identity service: a form on that site, then back
      if (pathname === '/start') return html('<h1>national</h1><form method="post" action="/check"><button id="next">next</button></form>');
      return go('https://pooya.um.ac.ir/gateway/OAuthPuyaAuthenticate.php');
    }
    if (host === 'pooya.um.ac.ir') {
      if (control.down) return req.socket.destroy();
      if (pathname === '/gateway/auth/redirect.php') return go('https://sso.gov.example/start');
      if (pathname === '/gateway/OAuthPuyaAuthenticate.php') return go('/', portalCookie);
      if (pathname === '/shares/keyboard.php') return html('<title>keyboard</title>');
      if (pathname === '/framework/UserRecoveryPassForm.php') return html('<title>recovery</title><h1>recovery</h1>');
      if (!/PUYA=ok/.test(req.headers.cookie || '')) return go('https://oauth.um.ac.ir/openapi-oauth/login?client_id=pooya');
      if (pathname === '/') return html('<title>پورتال پویا</title><h1>pooya</h1><i class="fa">x</i> <a id="course" target="_blank" href="/educ/educfac/VClassRecords.php?id=101">جلسات درس</a> <a id="framed" href="/framed">قاب</a> <a id="out" href="https://evil.example.com/page">out</a>');
      if (pathname === '/framed') return html('<title>قاب</title><iframe src="/educ/educfac/VClassRecords.php?id=102" width="900" height="300"></iframe>');
      if (pathname === '/educ/educfac/IssueAck.php') {
        if (control.noCourses) return html('<h1>خطا</h1>');
        const now = '<title>تائیدیه ترم</title><input type="hidden" name="EduYear" value="1405"><input type="hidden" name="EduSemester" value="1">';
        if (control.betweenTerms) return html(now + '<table><tr><td>درسی نیست</td></tr></table>');
        // The links get their addresses from a script on click, so only data-courseid says which course it is.
        return html(now + '<table><tr>' + ['ردیف', 'کد درس', 'نام درس', 'واحد', 'عملیات'].map((h) => `<th>${h}</th>`).join('') + '</tr>'
          + [...COURSES, ...(control.films ? [FILMS] : []), ...(control.pointer ? [POINTER] : [])].map(({ id, title }, i) => `<tr><td>${i + 1}</td><td>22${id}</td><td>${title}</td><td>3</td><td><a class="btn btn-join" data-id="${id}" href="#">وبینار</a> <a class="btn btn-view-records" data-courseid="${id}" href="#">جلسات درس</a> <a href="https://webinar1.um.ac.ir/live${id}/">لینک مستقیم وبینار</a></td></tr>`).join('') + '</table>');
      }
      if (pathname === '/educ/educfac/ShowStSchedule.php') {
        if (control.noPlan) return html('<h1>خطا</h1>');
        let body = '';
        req.on('data', (d) => { body += d; }).on('end', () => {
          // As in the portal: without IsNextPrev it is the plan of this term, whatever else was asked for.
          const sent = new URLSearchParams(body);
          const [year, part] = sent.get('IsNextPrev') === 'Yes' ? [sent.get('EduYear'), sent.get('semester')] : ['1405', '1'];
          plans.push(`${year}-${part}`);
          const one = ({ id, title }) => `${title}(2), نام استاد, (کلاس 12)<span title=""><i></i></span><span onclick="javascript:ShowCourseSyllabus(&quot;9${id}&quot;,&quot;${id}&quot;)" title="طرح درس"><i></i></span>`;
          const [first, second, ...others] = EARLIER[`${year}-${part}`] || [];
          const cells = [[first, second], ...others.map((course) => [course]), [first]].map((cell) => cell.filter(Boolean).map(one).join(' '));
          html(`<title>برنامه کلاسی</title><form name="main_form" method="post"><input type="submit" name="btn_prev" value=" ترم قبل"><input type="hidden" name="EduYear" value="${year}"><input type="hidden" name="semester" value="${part}"><input type="hidden" name="IsNextPrev"></form><table><tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr></table>`);
        });
        return undefined;
      }
      if (pathname === '/educ/educfac/VClassRecords.php') {
        const found = [...COURSES, FILMS, POINTER, ...Object.values(EARLIER).flat()].find((c) => c.id === searchParams.get('id'));
        const course = { ...found, sessions: found.sessions.filter(([id]) => id !== control.hidden) };
        // Columns and links as in the portal: the link is an icon, plain http, and carries no sign-in.
        return html(`<title>جلسات درس ${course.title}</title><table><thead><tr>` + ['#', 'سرور', 'عنوان جلسه', 'تاریخ جلسه', 'مدت جلسه (دقیقه)', 'عملیات'].map((h) => `<th>${h}</th>`).join('') + '</tr></thead>'
          + course.sessions.map(([id, title, closed], i) => `<tr><td>${i + 1}</td><td>webinar1</td><td>${title}</td><td>۱۴۰۵/۰۷/۰${'۱۲۳۴۵۶۷۸۹'[i]}</td><td>90</td><td>${closed ? '' : `<a target="_blank" href="http://webinar1.um.ac.ir/${id}/"><i class="fa">p</i></a>`}</td></tr>`).join('') + '</table>'
          // One more row that the first course's page adds later by itself.
          + (course.id === '101' ? `<script>document.addEventListener('DOMContentLoaded', () => setTimeout(() => document.querySelector('table').insertAdjacentHTML('beforeend',
            '<tr><td>4</td><td>webinar1</td><td>جلسهٔ دیرآمده</td><td></td><td>90</td><td><a href="https://webinar1.um.ac.ir/plate/">پخش</a></td></tr>'), 600))</script>` : ''));
      }
    }
    if (host === 'github.com') {
      const { latest, files: assets = {} } = control.release || {};
      const [, name] = /^\/AidinShekari\/AdobeConnect-DL\/releases\/(?:latest\/download|download\/v[\d.]+)\/([\w.-]+)$/.exec(pathname) || [];
      const whole = latest && (name === 'latest.json' ? Buffer.from(JSON.stringify(latest)) : assets[name]);
      if (!whole) { res.writeHead(404); return res.end(); }
      if (!searchParams.has('file')) return go(`${pathname}?file`); // GitHub hands over to another address
      const from = Number((/^bytes=(\d+)-$/.exec(req.headers.range || '') || [])[1]) || 0;
      res.writeHead(from ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': whole.length - from });
      if (!control.cut || name === 'latest.json') return res.end(whole.subarray(from));
      const { cut } = control;
      control.cut = 0;
      return res.write(whole.subarray(from, from + cut), () => setTimeout(() => res.destroy(), 300));
    }
    if (host === 'webinar1.um.ac.ir') {
      if (pathname === '/system/login') {
        let body = '';
        req.on('data', (d) => { body += d; }).on('end', () => {
          const next = searchParams.get('next');
          const right = new URLSearchParams(body).get('password') === control.serverPassword;
          right ? go(next, { 'set-cookie': 'BREEZESESSION=ok; Path=/; Secure; HttpOnly' }) : html(connectLogin(next));
        });
        return;
      }
      const filmFolder = /^\/pfilm\d/.test(pathname);
      if (filmFolder && control.locked) return html(connectLogin(pathname));
      if (!signedIn && !(control.open && !filmFolder) && !pathname.startsWith('/redirect')) return setTimeout(() => html(connectLogin(pathname)), pathname.endsWith('.xml') ? control.late : 0);
      if (/^\/pfilm1html\/$/.test(pathname)) return go(`/pfilm1html/output/${encodeURIComponent(FILM_NAME)}`);
      if (filmFolder && files[pathname] && req.headers['sec-fetch-dest'] === 'document') { // a window gets it as a download, which takes its time
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-disposition': 'attachment', 'content-length': 50_000_000, 'last-modified': 'Thu, 17 Dec 2026 08:00:00 GMT' });
        return res.write(files[pathname]);
      }
      if (/^\/p\w+\/$/.test(pathname) && !files[pathname]) return html('<title>ضبط کلاس</title><h1>recording</h1><video id="v"></video>');
      if (pathname === '/redirect-out') { res.writeHead(302, { location: 'https://evil.example.com/steal' }); return res.end(); }
      if (pathname === '/redirect-in') { res.writeHead(302, { location: '/pswf/output/indexstream.xml' }); return res.end(); }
      if (pathname.startsWith('/pslow/')) return; // never answers
      const whole = files[pathname] && Buffer.from(files[pathname]);
      if (whole) {
        const from = control.range ? Number((/^bytes=(\d+)-$/.exec(req.headers.range || '') || [])[1]) || 0 : 0;
        const file = whole.subarray(from);
        res.writeHead(from ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': file.length, ...(from ? { 'content-range': `bytes ${from}-${whole.length - 1}/${whole.length}` } : {}) });
        if (req.method === 'HEAD') return res.end();
        if (pathname === '/ppdf/output/cameraVoip_2_2.flv' && !dropped) { // first try breaks half way; the app must go on from there
          dropped = true;
          return res.write(file.subarray(0, file.length >> 1), () => setTimeout(() => res.destroy(), 100));
        }
        // A slow connection, so that progress can be watched.
        const slow = control.speed && file.length > 100000;
        if (!slow && !pathname.endsWith('cameraVoip_1_2.flv')) return res.end(file);
        if (slow) sharing.add(res);
        res.on('close', () => sharing.delete(res));
        const send = (at) => {
          if (at >= file.length || res.destroyed) return res.end();
          const piece = Math.ceil(slow ? control.speed / 10 / sharing.size : whole.length / 24);
          return res.write(file.subarray(at, at + piece), () => setTimeout(send, slow ? 100 : control.step, at + piece));
        };
        return send(0);
      }
    }
    if (pathname.startsWith('/_a7/')) return html('<html><title>not found</title></html>'); // as the real server does, with status 200
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, requests, plans, files, control, drop: () => server.closeAllConnections(), close: () => { server.closeAllConnections(); server.close(); } };
}

module.exports = { startServer, SESSIONS, COURSES, ACCOUNT, PEOPLE, FILM_NAME };
