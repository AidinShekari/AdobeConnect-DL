'use strict';
// What is really in a saved file: length, colours of the picture, loudness.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');

const probe = (file) => {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', file]));
  return { seconds: Number(info.format.duration), kinds: info.streams.map((s) => s.codec_name).sort().join('+'), video: info.streams.find((s) => s.codec_type === 'video') };
};
/** The colour at a place at a time. A picture stays until the next one, so the last one up to that time counts. */
const pixel = (file, t, x, y) => [...execFileSync('ffmpeg', ['-v', 'error', '-copyts', '-ss', String(Math.max(0, t - 6)), '-i', file, '-an', '-fps_mode', 'passthrough',
  '-vf', `select='lte(t,${t + 0.001})',format=rgb24,crop=2:2:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-'])].slice(-3);
const near = (actual, wanted, message, allowed = 24) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]) <= allowed), `${message}: got ${actual}, wanted ${wanted}`);
const loudness = (file, what, ...cut) => Number(new RegExp(`${what}_volume: (-?[\\d.]+)`).exec(
  spawnSync('ffmpeg', ['-hide_banner', ...cut, '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-']).stderr.toString())[1]);
const volume = (file, from, seconds) => loudness(file, 'mean', '-ss', String(from), '-t', String(seconds));
const peak = (file) => loudness(file, 'max');

module.exports = { probe, pixel, near, volume, peak };
