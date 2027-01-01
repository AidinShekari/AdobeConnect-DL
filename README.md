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

### به‌روزرسانی

از نسخهٔ ۱.۵.۰ به بعد، برنامه نسخهٔ تازه را خودش پیدا می‌کند و تا وقتی نصب نشده، با هر بار باز شدن خبر می‌دهد. با یک کلیک دریافت و نصب می‌شود. نسخه‌های قدیمی‌تر را یک بار باید از همین صفحه به‌روز کنید. نسخهٔ ZIP ویندوز فقط خبر می‌دهد.

### نیمسال‌های قبل

برنامه آخرین نیمسال را نشان می‌دهد. نیمسال‌های قبل، چیپ‌های بالای فهرست‌اند. پرتال معمولاً برای نیمسالی که تمام شده لینک ضبط نمی‌گذارد: نام و تاریخ جلسه‌ها دیده می‌شود ولی دانلود نمی‌شوند. پس جلسه‌ها را تا نیمسال تمام نشده دانلود کنید.

### دانلود دوبارهٔ یک جلسه

در منوی «⋯» هر جلسه، «حذف از این دستگاه» را بزنید. برای چند جلسه با هم، دکمهٔ انتخاب بالای فهرست را بزنید. فایل‌ها به سطل زباله می‌روند.

### اگر جلسه‌ای درست دانلود نشد

در منوی «⋯» همان جلسه، «ذخیرهٔ گزارش جلسه» را بزنید و فایل متنی‌اش را در تلگرام برای سازنده بفرستید. برنامه خودش چیزی نمی‌فرستد.

در گزارش هست: نسخهٔ برنامه، عنوان جلسه، نام فایل‌های استاد، و این‌که جلسه چطور ضبط شده. در گزارش نیست: نام شرکت‌کننده‌ها، شناسه‌ها، گفت‌وگوها، نوشته‌های روی تخته، صدا، تصویر و رمز. فایل، متن ساده است و می‌توانید قبل از فرستادن بخوانیدش.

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
- `npm test` drives it against a local imitation of the site (needs `ffmpeg` and `openssl`). Eight suites run at the same time;
  each can also be started alone, such as `node test/downloads.e2e.js`.
  To test a packaged copy: `node test/run.js "<path to the executable>"`.
- `test/updates.e2e.js` replaces a copy of the packaged app for real if it gets an installer of a higher version in `E2E_NEXT`. Build one with
  `npx electron-builder --mac dmg --arm64 --publish never -c.extraMetadata.version=99.0.0 -c.directories.output=<folder>`.
- `npm run dist` builds the Windows installer, the Windows ZIP, both Mac disk images and `latest.json` into `dist/`. Works on macOS
  without Wine. All five belong to every release: without `latest.json` nobody hears of the new version. It takes the news from
  `CHANGELOG.md`, which are shown to the users.
- `.github/workflows/windows.yml` takes the Windows files of a release (also of a draft), scans them with Microsoft Defender,
  installs the app on a real Windows, runs `npm test` against it and lets it update itself. Start it with
  `gh workflow run windows.yml -f tag=v1.8.0`.

## How the real site behaves (seen on 2026-12-29)

- The courses of the term are on `IssueAck.php`, the sessions of a course on `VClassRecords.php?id=`. The app reads both in
  the hidden portal page. It never presses «وبینار», which would enter a live class.
- `IssueAck.php` shows earlier terms too, but without the numbers of their courses. These are only in the weekly plan,
  `ShowStSchedule.php`, asked by POST with `EduYear`, `semester` (3 is the summer) and `IsNextPrev=Yes`; without the last one it
  answers with the current term. A course without a time in the plan is not found there. There is no list of terms: the app walks
  back until five in a row are empty (seen on 2026-12-31).
- The sessions of a finished term are still named, with date and length, but the cell of the link is empty. The app lists them as
  "closed", without buttons.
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
- `src/updates.js`: new versions of the app. `build/latest.js` writes the list it reads.
- `src/converter/recording.js`: reads recordings (index, events, slides). `converter.js`: the conversion. `pdf.js`: slides to PDF.
  `report.js`: the report about a class.

## The report about a class

- «ذخیرهٔ گزارش جلسه» writes how a recording is built into a text file, for classes that the app cannot convert yet. It reads the
  index and the event files, and asks for the first bytes of slides, PDFs and films. It fetches no sound, picture or chat.
- It is a job of its own kind in `src/downloads.js`: it waits for no download, and changes nothing about the state of the session.
- `plain()` decides what may be written: fields on a list, addresses without what follows «?», file names, times and short numbers.
  Any other text becomes its length, and a long number under an unknown name is rounded. What is new in a recording is so never
  written out by accident. `test/report.e2e.js` looks for made-up names, numbers and passwords in it. Add a case there with every
  field that is added to the lists.

## Films

- A film that was played as a file is known by the ending of its name. The index names a stream (`theUrl`:
  `mp4:7/913463-1/output/NAME`) and two folders (`playbackFileNameHTMLClient` and `registerContentUrl`, such as `/pp4flcdiykvt/`).
  The file is at `/pp4flcdiykvt/output/NAME`. Seen in one real class on 2027-01-01. `filmAddresses` lists the addresses, `locateFilms`
  looks at the first bytes of each and takes only an MP4.
- A recording can be open to everyone while its films are not. `locateFilms` then gets the sign-in page (with status 200) and asks
  the app for a sign-in with the folder of the film, as that of the recording would open without one. This is tried once.
  After the sign-in the server hands the film to the window as a download, so the window gets no other page: `fileBehindSignIn` in
  `main.js` takes that as the sign-in being done. Without it the system asks where to save the film.
- `fetchRemote` uses `no-store` and lets go of the connection when the page does. The film was asked for at several addresses, each
  answer held one of the six connections to the server, and a second request of the same address waited 20 s for the cache.
- What happened to the film is in the events of its pod: `load` with the address, and `seek` with its position in seconds, whether it
  stands still, and the time of the class in milliseconds. `seek [6.6, true]`, then `seek [6.6, false, 3105]`: it stood at 6.6 and
  was started 3.1 seconds into the class. The app does not use them yet: that class had no pause or jump to check it with.
- A class that is nothing but a film is saved as that film, as it is. Beside slides or a microphone it is saved as a file of its own.
  Pauses and jumps of the class are not in it.

## How the video is made

- `planStage` replays the events of the recording and decides what is on the stage in every tenth or fifth of a second.
- The picture is encoded in independent pieces on up to four processor cores. Every picture keeps its own time, so only changes
  are encoded: most pictures of a shared screen are exactly like the one before.
- Pen strokes on a PDF are in points of the page they are on, so every page is drawn with its own size. On slides the size comes
  from the index or the SWF file, on a whiteboard from its own events.
- The pointer (`setPointerSo`) is recorded in percent of the teacher's view. On a PDF that view can be a part of a page or reach over
  several, so `pointerOnPage` works out the place on the page from the `memento` of the PDF. It is drawn once the teacher has moved
  it, and goes away on the next page until it is moved again. The server records only where it stopped, not the way there.
- The mouse on a shared screen (`handleRecordingCursorDataMessage`) is not in the recorded picture. Its place is in pixels of the
  teacher's screen, whose size is in `setCamSo`. Both follow what Adobe's own player does (`/common/meetinghtml/0.client.min.js`).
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

## New versions of the app

- At the start and every six hours the app reads `latest.json` of the newest release on GitHub. A version it has heard of is kept in
  `update.json` in the app's data folder, so the dialog comes at every start until it is installed, also without a connection.
- The file is fetched while no class is being downloaded, goes on where it stopped, and is checked against the SHA-512 in
  `latest.json`. It is installed by the button of the dialog, or when the app closes. The menu of the account can switch that off.
- Windows: the installer runs silently with `/S --updated`. A copy for all users needs the administrator, so there only the button
  installs. The ZIP opens the release page.
- macOS: the app takes the new one out of the disk image, checks its signature and its version, and changes places with it when it
  quits. Electron's own updater needs a paid certificate for that. Where the app may not write, it opens the disk image.
- What could not install itself is not tried again by itself: the button then opens the installer.

## Known limits

- If only a part of a class was recorded, the rest cannot be recovered. The session is then marked «ضبط ناقص».
- Where the teacher let everyone turn the pages of a PDF, the recording does not say which page was shown. The video then keeps
  one page; the whole PDF is saved beside it and the download says so.
- One camera is shown at a time. While it is beside slides or screen, the video has five pictures a second: the camera changes
  all the time, so every picture has to be encoded, and that takes the longest.
- The camera was tested with made-up recordings (Sorenson H.263 and H.264). None of the real classes at hand had a camera on.
- A photo the teacher opened as a separate file is not in the video, and a film is saved beside it. The download says so.
- Text written with the whiteboard's text tool is not drawn. The log of each download names what was left out.
- Whoever signs in through the government's «دولت هوشمند» has no university password in the app, so each recording server asks once.
- The builds are not signed with a paid certificate, so Windows and macOS warn on first launch. For macOS every version is then
  another app, so it may ask for the keychain and for the Downloads folder again after an update.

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
