'use strict';
// What the app asks for to find a new version: dist/latest.json, with the size and the checksum of every installer and
// the news from CHANGELOG.md. It belongs to every release, next to the installers.
//   node build/latest.js [folder]           writes it (npm run dist does this)
//   node build/latest.js --check <folder>   compares it with the files that are in the folder
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const check = process.argv[2] === '--check';
const folder = path.resolve(process.argv[check ? 3 : 2] || path.join(__dirname, '../dist'));
const file = path.join(folder, 'latest.json');

const describe = (name) => {
  const data = fs.readFileSync(path.join(folder, name));
  return { name, size: data.length, sha512: crypto.createHash('sha512').update(data).digest('hex') };
};

if (check) {
  const { version, notes, files } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(notes.length, 'no news');
  const here = Object.values(files).filter(({ name }) => fs.existsSync(path.join(folder, name)));
  assert.ok(here.length, 'none of its files is here');
  for (const one of here) {
    assert.ok(one.name.includes(version), `${one.name} is not of version ${version}`);
    assert.deepEqual(describe(one.name), one);
  }
  console.log(`latest.json ${version} is right about ${here.map(({ name }) => name).join(', ')}`);
} else {
  const { version } = require('../package.json');
  const text = fs.readFileSync(path.join(__dirname, '../CHANGELOG.md'), 'utf8');
  const part = text.split(/^## /m).find((one) => one.startsWith(version + '\n')) || '';
  const notes = [...part.matchAll(/^- (.+)$/gm)].map(([, note]) => note);
  if (!notes.length) throw new Error(`CHANGELOG.md says nothing about ${version}`);
  const files = Object.fromEntries(Object.entries({
    'win32-x64': `Adobe-Connect-Downloader-Setup-${version}.exe`,
    'darwin-arm64': `Adobe-Connect-Downloader-${version}-arm64.dmg`,
    'darwin-x64': `Adobe-Connect-Downloader-${version}-x64.dmg`,
  }).map(([system, name]) => [system, describe(name)]));
  fs.writeFileSync(file, JSON.stringify({ version, notes, files }, null, 2) + '\n');
  console.log(`latest.json for ${version}: ${notes.length} news, ${Object.keys(files).length} files`);
}
