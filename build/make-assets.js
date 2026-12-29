// Renders build/icon.png and the PDF used by the tests. Run: npx electron build/make-assets.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const png = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)});
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: 1024, height: 1024 });
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/png').split(',')[1];
  })()`);
  fs.writeFileSync(path.join(__dirname, 'icon.png'), Buffer.from(png, 'base64'));

  const page = (color, text) => `<section style="background:${color}"><h1>${text}</h1></section>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<style>
    @page { size: 1280px 720px; margin: 0 } body { margin: 0; -webkit-print-color-adjust: exact }
    section { height: 720px; page-break-after: always; text-align: center } h1 { margin: 0; padding-top: 40px; font: 60px Tahoma; color: #fff }
  </style>` + page('#ff8000', 'صفحه یک Page 1') + page('#8000ff', 'صفحه دو Page 2') + page('#008080', 'صفحه سه Page 3')));
  const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'slides.pdf'), pdf);
  app.quit();
});
