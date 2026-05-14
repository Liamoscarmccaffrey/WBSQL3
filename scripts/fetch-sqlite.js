// Fetch the SQLite amalgamation source. One file in, one file out.
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const SQLITE_VERSION = '3460100'; // 3.46.1 — pin so builds are reproducible
const SQLITE_YEAR = '2024';
const URL = `https://www.sqlite.org/${SQLITE_YEAR}/sqlite-amalgamation-${SQLITE_VERSION}.zip`;

const vendorDir = path.join(__dirname, '..', 'vendor');
const zipPath = path.join(vendorDir, 'sqlite.zip');
const targetDir = path.join(vendorDir, 'sqlite');
const sentinel = path.join(targetDir, 'sqlite3.c');

if (fs.existsSync(sentinel)) {
  console.log(`SQLite ${SQLITE_VERSION} already present.`);
  process.exit(0);
}

fs.mkdirSync(vendorDir, { recursive: true });

console.log(`Downloading ${URL}`);
const file = fs.createWriteStream(zipPath);
https.get(URL, (res) => {
  if (res.statusCode !== 200) {
    console.error(`Download failed: ${res.statusCode}`);
    process.exit(1);
  }
  res.pipe(file);
  file.on('finish', () => {
    file.close();
    execSync(`unzip -o ${JSON.stringify(zipPath)} -d ${JSON.stringify(vendorDir)}`, { stdio: 'inherit' });
    const extractedDir = path.join(vendorDir, `sqlite-amalgamation-${SQLITE_VERSION}`);
    if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true });
    fs.renameSync(extractedDir, targetDir);
    fs.unlinkSync(zipPath);
    console.log(`SQLite ${SQLITE_VERSION} extracted to ${targetDir}`);
  });
}).on('error', (err) => {
  console.error(err);
  process.exit(1);
});
