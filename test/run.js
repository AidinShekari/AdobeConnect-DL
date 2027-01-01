'use strict';
// All suites at the same time: each has its own server, profile and folder. Usage: node test/run.js [path to the app's executable]
const { spawn } = require('node:child_process');
const path = require('node:path');

let failed = 0;
const suites = ['account.e2e.js', 'list.e2e.js', 'terms.e2e.js', 'downloads.e2e.js', 'unusual.e2e.js', 'report.e2e.js', 'films.e2e.js', 'pointer.e2e.js', 'updates.e2e.js'].map((name) => new Promise((done) => {
  spawn(process.execPath, [path.join(__dirname, name), ...process.argv.slice(2)], { stdio: 'inherit' }).on('exit', (code) => { failed ||= code || 0; done(); });
}));
Promise.all(suites).then(() => process.exit(failed));
