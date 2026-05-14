// Stage files for the auth demo:
//   - argon2-wasm-override (../../..)
//   - WBSQL3 wasm sqlite override (../../../../WBSQL3)
//   - @phc/format (from ARGON2's node_modules)
//   - better-sqlite3 JS layer + bindings shim (from WBSQL3's node_modules)
//   - generated auth.js — a tiny signup/login CLI driven by stdin
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const argonRoot  = path.resolve(root, '..', '..');                  // ARGON2/
const wbsql3Root = path.resolve(argonRoot, '..', 'WBSQL3');         // WBSQL3/
const out = path.join(root, 'public', 'app');

const argonFiles = [
  ['argon2/package.json',    path.join(argonRoot, 'package.json')],
  ['argon2/src/index.js',    path.join(argonRoot, 'src/index.js')],
  ['argon2/src/wasm.js',     path.join(argonRoot, 'src/wasm.js')],
  ['argon2/dist/argon2.wasm', path.join(argonRoot, 'dist/argon2.wasm')],
];
const phcFiles = [
  ['node_modules/@phc/format/package.json', path.join(argonRoot, 'node_modules/@phc/format/package.json')],
  ['node_modules/@phc/format/index.js',     path.join(argonRoot, 'node_modules/@phc/format/index.js')],
];

const wbsql3Files = [
  ['wbsql3/package.json',   path.join(wbsql3Root, 'package.json')],
  ['wbsql3/src/index.js',   path.join(wbsql3Root, 'src/index.js')],
  ['wbsql3/src/addon.js',   path.join(wbsql3Root, 'src/addon.js')],
  ['wbsql3/src/wasm.js',    path.join(wbsql3Root, 'src/wasm.js')],
  ['wbsql3/dist/sqlite3.wasm', path.join(wbsql3Root, 'dist/sqlite3.wasm')],
];

// better-sqlite3 JS layer + its `bindings` shim live in WBSQL3's node_modules.
const betterSqliteSrc = path.join(wbsql3Root, 'node_modules', 'better-sqlite3');
const bindingsSrc     = path.join(wbsql3Root, 'node_modules', 'bindings');
const betterSqliteFiles = [];
function collect(rootDir, prefix) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'build' ||
        entry.name === 'src' || entry.name === 'deps' || entry.name === 'prebuilds') continue;
    const abs = path.join(rootDir, entry.name);
    const rel = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) collect(abs, rel);
    else if (entry.isFile()) betterSqliteFiles.push([rel, abs]);
  }
}
collect(betterSqliteSrc, 'node_modules/better-sqlite3');
collect(bindingsSrc,     'node_modules/bindings');
// 'bindings' depends on 'file-uri-to-path'
const fileUriDir = path.join(wbsql3Root, 'node_modules', 'file-uri-to-path');
if (fs.existsSync(fileUriDir)) collect(fileUriDir, 'node_modules/file-uri-to-path');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const allFiles = [...argonFiles, ...phcFiles, ...wbsql3Files, ...betterSqliteFiles];
for (const [rel, src] of allFiles) {
  if (!fs.existsSync(src)) {
    console.error(`MISSING: ${src}`);
    process.exit(1);
  }
  const dst = path.join(out, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Guest auth script. Reads "signup <user> <password>" / "login <user> <password>"
// / "list" / "quit" from stdin. Persists users to /home/user/auth.db via WBSQL3's
// node-fs host. Hashes passwords via argon2-wasm-override.
const authJs = `
'use strict';
function step(s) { console.log('[step] ' + s); }
step('booting auth service...');
const readline = require('readline');
step('readline required');

step('requiring argon2 override...');
const argon2 = require('./argon2/src/index.js');
step('argon2 required: ' + Object.keys(argon2).join(','));

step('requiring better-sqlite3...');
const Database = require('better-sqlite3');
step('Database type: ' + typeof Database);

step('requiring wbsql3...');
const wbsql3 = require('./wbsql3/src/index.js');
step('wbsql3 keys: ' + Object.keys(wbsql3).join(','));
const { createAddon, createNodeFsHost } = wbsql3;

(async () => {
  step('calling createAddon...');
  const nativeBinding = await createAddon({
    host: createNodeFsHost({ baseDir: '/home/user' }),
  });
  step('createAddon resolved; addon keys: ' + Object.keys(nativeBinding || {}).join(','));
  step('constructing Database...');
  const db = new Database('auth.db', { nativeBinding });
  step('Database constructed.');
  step('running CREATE TABLE...');
  try {
    db.exec(\`
      CREATE TABLE IF NOT EXISTS users (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      )
    \`);
    step('CREATE TABLE OK.');
  } catch (e) {
    console.log('[exec error] name=' + (e && e.name) + ' message=' + (e && e.message) + ' code=' + (e && e.code));
    if (e && e.stack && typeof e.stack === 'string') console.log('[exec stack] ' + e.stack);
    throw e;
  }

  function safePrepare(label, sql) {
    step('prepare ' + label + '...');
    try {
      const s = db.prepare(sql);
      step('prepare ' + label + ' OK');
      return s;
    } catch (e) {
      console.log('[prepare error ' + label + '] name=' + (e && e.name) + ' message=' + (e && e.message) + ' code=' + (e && e.code));
      if (e && typeof e.stack === 'string') console.log('[prepare stack] ' + e.stack);
      throw e;
    }
  }
  const findUser   = safePrepare('findUser',   'SELECT * FROM users WHERE username = ?');
  const insertUser = safePrepare('insertUser', 'INSERT INTO users (username, password_hash) VALUES (?, ?)');
  const listUsers  = safePrepare('listUsers',  "SELECT username, datetime(created_at, 'unixepoch') AS created FROM users ORDER BY created_at");
  const dumpUsers  = safePrepare('dumpUsers',  "SELECT username, password_hash FROM users ORDER BY username");

  async function signup(username, password) {
    if (findUser.get(username)) { console.log('USER_EXISTS ' + username); return; }
    const hash = await argon2.hash(password);
    insertUser.run(username, hash);
    console.log('SIGNUP_OK ' + username);
  }
  async function login(username, password) {
    const row = findUser.get(username);
    if (!row) { console.log('NO_SUCH_USER ' + username); return; }
    const ok = await argon2.verify(row.password_hash, password);
    console.log(ok ? 'LOGIN_OK ' + username : 'LOGIN_FAIL ' + username);
  }
  function list() {
    const rows = listUsers.all();
    console.log('USERS ' + JSON.stringify(rows));
  }
  function dump() {
    const rows = dumpUsers.all();
    console.log('DUMP ' + JSON.stringify(rows));
  }

  console.log('READY');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', async (line) => {
    const parts = line.trim().split(/\\s+/);
    const cmd = parts[0];
    try {
      if (cmd === 'signup') await signup(parts[1], parts.slice(2).join(' '));
      else if (cmd === 'login') await login(parts[1], parts.slice(2).join(' '));
      else if (cmd === 'list') list();
      else if (cmd === 'dump') dump();
      else if (cmd === 'quit' || cmd === 'exit') { db.close(); process.exit(0); }
      else if (cmd) console.log('UNKNOWN ' + cmd);
    } catch (e) {
      console.log('ERROR ' + (e && e.message || e));
    }
  });
  rl.on('close', () => { try { db.close(); } catch {} process.exit(0); });
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'auth.js'), authJs);

const manifest = [...allFiles.map(([rel]) => rel), 'auth.js'];
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`Staged ${manifest.length} files into ${path.relative(root, out)}/`);
