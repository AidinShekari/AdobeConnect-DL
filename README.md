# Adobe Connect Downloader

<div dir="rtl">

کلاس‌های ضبط‌شدهٔ پرتال دانشگاه فردوسی مشهد را به ویدیوی MP4 (با PDF اسلایدها) یا فایل صوتی تبدیل می‌کند. با حساب پرتال وارد می‌شوید و فهرست کلاس‌ها خودش می‌آید.

### دانلود

[آخرین نسخه](https://github.com/AidinShekari/AdobeConnect-DL/releases/latest)

- ویندوز: فایل `Setup` با پسوند `exe`، یا فایل `win-x64.zip` که نصب نمی‌خواهد
- مک با پردازندهٔ اپل (M1 به بعد): `arm64.dmg`
- مک با پردازندهٔ اینتل: `x64.dmg`

### اولین اجرا

برنامه گواهی امضای پولی ندارد، برای همین ویندوز و مک بار اول هشدار می‌دهند.

- ویندوز، پیام «Windows protected your PC»: روی **More info** و بعد **Run anyway** بزنید
- مک: یک بار برنامه را باز کنید، بعد در **System Settings › Privacy & Security** روی **Open Anyway** بزنید

### ارتباط با سازنده

[t.me/shekariaidin](https://t.me/shekariaidin) · [Shekari.me](https://shekari.me)

</div>

## For developers

Electron version of the Chrome extension v0.5.11 for recorded classes on `pooya.um.ac.ir`. The user signs in on the
university's own form. The app then lists the courses and their recorded sessions by itself, and saves a session as MP4
(with the slides as PDF beside it) or as MP3 in the Downloads folder. A download can be paused and continued.

- `npm install`, then `npm start` runs the app.
- `npm run css` builds `src/shell/shell.css` from `styles/shell.css`. Run it after every change to that file, or to the class
  names in `src/shell/`. The built file is what the app uses; HeroUI and Tailwind are not part of the app.
- `npm test` drives it against a local imitation of the site (needs `ffmpeg` and `openssl`). Four suites run at the same time;
  each can also be started alone, such as `node test/downloads.e2e.js`.
  To test a packaged copy: `node test/run.js "<path to the executable>"`.
- `npm run dist` builds the Windows installer, the Windows ZIP and both Mac disk images into `dist/`. Works on macOS without Wine.
- `.github/workflows/windows.yml` takes the Windows files of a release (also of a draft), scans them with Microsoft Defender,
  installs the app on a real Windows and runs `npm test` against it. Start it with `gh workflow run windows.yml -f tag=v1.4.0`.

## How the real site behaves (seen on 2026-12-29)

- The courses of the term are on `IssueAck.php`, the sessions of a course on `VClassRecords.php?id=`. The app reads both in
  the hidden portal page. It never presses «وبینار», which would enter a live class.
- Recording links are plain `http://webinarN.um.ac.ir/<id>/`, without a sign-in. Each recording server has Adobe Connect's own
  sign-in, and it answers strangers with its sign-in page and status 200.
- For a file that does not exist the server also answers with a web page and status 200. So every file is checked for what it is.

## The user's password

Kept only after a sign-in that worked, encrypted by the system (`safeStorage`), in `account` in the app's data folder. Where the
system offers no encryption it stays in memory. It is typed in two places only: `https://oauth.um.ac.ir` and the sign-in page of
`https://webinarN.um.ac.ir`. Each gets one automatic try; after a refusal the user sees the form. «خروج» deletes it.

## Where things are

- `src/main.js`: the window, the university page inside it, and the bridge that fetches recordings with the sign-in cookies.
- The look (light, dark, like the system) is Electron's `nativeTheme`, kept in `look` in the app's data folder.
- `src/account.js`: the kept password, and where and how often it may be used.
- `src/shell/`: the app's own screens. One list holds the classes and their downloads; every session shows one state. `src/site-style.js` and `src/preload-site.js`: what is added to and read from university pages.
- `src/downloads.js`: the queue; two classes at a time, each in a hidden window that runs `src/converter/`.
- `src/converter/recording.js`: reads recordings (index, events, slides). `converter.js`: the conversion. `pdf.js`: slides to PDF.

## How the video is made

- `planStage` replays the events of the recording and decides what is on the stage in every tenth or fifth of a second.
- The picture is encoded in independent pieces on up to four processor cores. Every picture keeps its own time, so only changes
  are encoded: most pictures of a shared screen are exactly like the one before.
- Pen strokes on a PDF are in points of the page they are on, so every page is drawn with its own size. On slides the size comes
  from the index or the SWF file, on a whiteboard from its own events.
- The teacher's camera has the whole picture while nothing else is shown, and a column on the right of slides or screen otherwise.
  The video is then larger, so that nothing is covered or loses its sharpness. Who is the teacher comes from the roles in the
  index. A student's camera is only shown in a class where the teacher never had one on. `chooseCameras`, `encodeCamera`.
- Sound: the hum of the mains is removed, then loud and quiet speakers are brought closer together.
- `cutEmptyEnds` removes the beginning and the end of a class if nothing happens there for more than 20 seconds: no sound, no
  shared screen, no camera, no pen, no new slide. Five seconds stay. Silence in the middle is never touched.

## Progress and pausing

- The bar shows time, not steps: time so far, divided by time so far plus what is still needed. That is the missing bytes at the
  speed of the last ten seconds, plus the encoding still to do. `PACE` holds how fast this computer encodes; it is measured again
  with every class. The bar never goes back, and has no number until the sizes of the files are known.
- A pause lets the pieces that are being encoded finish, starts nothing new, and gives the place to the next class in the queue.
  A download goes on with `Range` where it stopped, or from its beginning if the server cannot do that. A pause ends with the app.

## Known limits

- If only a part of a class was recorded, the rest cannot be recovered. The session is then marked «ضبط ناقص».
- Where the teacher let everyone turn the pages of a PDF, the recording does not say which page was shown. The video then keeps
  one page; the whole PDF is saved beside it and the download says so.
- One camera is shown at a time. While it is beside slides or screen, the video has five pictures a second: the camera changes
  all the time, so every picture has to be encoded, and that takes the longest.
- The camera was tested with made-up recordings (Sorenson H.263 and H.264). None of the real classes at hand had a camera on.
- A photo or film the teacher opened as a separate file is not in the video. The download says so.
- Text written with the whiteboard's text tool is not drawn. The log of each download names what was left out.
- Whoever signs in through the government's «دولت هوشمند» has no university password in the app, so each recording server asks once.
- The builds are not signed with a paid certificate, so Windows and macOS warn on first launch.

## Copyright and licences

Copyright © 2026 Shekari.me for this app. It began as a remake of the Chrome extension «دانلودر کلاس‌های ضبط‌شده فردوسی» v0.5.11;
parts of `src/converter/recording.js` and `converter.js` come from it and belong to its author.

| Part | Licence |
| --- | --- |
| [FFmpeg](https://ffmpeg.org) with x264 and x265, as built by [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), where its source is (`ffmpeg-core.*`) | GPL 2.0 or later, `src/licenses/ffmpeg-gpl-2.0.txt` |
| ffmpeg.wasm's own scripts (`ffmpeg.js`, `814.ffmpeg.js`) | MIT, `src/licenses/ffmpeg-wasm.txt` |
| [PDF.js](https://github.com/mozilla/pdf.js) | Apache 2.0, in the files themselves |
| HeroUI's styles | Apache 2.0, `src/licenses/heroui-styles.txt` |
| Lucide's icons | ISC, `src/licenses/lucide.txt` |
| Vazirmatn font | SIL Open Font License, `src/fonts/OFL.txt` |
