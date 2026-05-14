// Copy the WBSQL3 build artifacts (and the upstream better-sqlite3 JS layer
// it needs at runtime) into ./public/wbsql3/ so the test page can fetch them
// and stage them into the browserpod guest.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const wbsql3 = path.resolve(root, '..', 'WBSQL3');
const out = path.join(root, 'public', 'wbsql3');

const files = [
  // override package
  'package.json',
  'src/index.js',
  'src/addon.js',
  'src/wasm.js',
  'dist/sqlite3.wasm',
  // upstream better-sqlite3 pure-JS layer (the override slots in beneath this)
  'node_modules/better-sqlite3/package.json',
  'node_modules/better-sqlite3/lib/index.js',
  'node_modules/better-sqlite3/lib/database.js',
  'node_modules/better-sqlite3/lib/util.js',
  'node_modules/better-sqlite3/lib/sqlite-error.js',
  'node_modules/better-sqlite3/lib/methods/wrappers.js',
  'node_modules/better-sqlite3/lib/methods/transaction.js',
  'node_modules/better-sqlite3/lib/methods/pragma.js',
  'node_modules/better-sqlite3/lib/methods/backup.js',
  'node_modules/better-sqlite3/lib/methods/serialize.js',
  'node_modules/better-sqlite3/lib/methods/function.js',
  'node_modules/better-sqlite3/lib/methods/aggregate.js',
  'node_modules/better-sqlite3/lib/methods/table.js',
  'node_modules/better-sqlite3/lib/methods/inspect.js',
  // bindings shim used by lib/database.js's require('bindings') path
  'node_modules/bindings/package.json',
  'node_modules/bindings/bindings.js',
];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const rel of files) {
  const src = path.join(wbsql3, rel);
  const dst = path.join(out, rel);
  if (!fs.existsSync(src)) {
    console.error(`MISSING: ${rel} — did you run \`npm run build\` in WBSQL3?`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Guest scripts. Three of them:
//   smoke.js  — in-memory, proves the wasm + shim work at all
//   write.js  — opens /home/user/wbsql3-data.db on the pod's ext2, inserts a row
//   read.js   — opens the same path, asserts the row is still there
const smoke = `
'use strict';
const Database = require('better-sqlite3');
const { createAddon } = require('./src/index.js');

(async () => {
  const nativeBinding = await createAddon();
  const db = new Database(':memory:', { nativeBinding });
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
  db.prepare('INSERT INTO t (name) VALUES (?)').run('alice');
  db.prepare('INSERT INTO t (name) VALUES (?)').run('bob');
  const rows = db.prepare('SELECT name FROM t ORDER BY id').all();
  if (JSON.stringify(rows) !== JSON.stringify([{name:'alice'},{name:'bob'}])) {
    console.error('FAIL: ' + JSON.stringify(rows)); process.exit(1);
  }
  console.log('OK — wbsql3 ran inside browserpod.');
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'smoke.js'), smoke);

// Persistence: use createNodeFsHost so reads/writes hit the pod's ext2.
// The DB file lives at /home/user/wbsql3-data.db — that path is on the
// browserpod user overlay, which is persisted in OPFS (or IDB fallback)
// keyed by storagePrefix. Same apiKey + same storageKey = same overlay
// = the DB survives a pod reboot.
const persistWrite = `
'use strict';
const Database = require('better-sqlite3');
const { createAddon, createNodeFsHost } = require('./src/index.js');

(async () => {
  const nativeBinding = await createAddon({ host: createNodeFsHost({ baseDir: '/home/user' }) });
  const db = new Database('wbsql3-data.db', { nativeBinding });
  db.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
  const token = process.argv[2] || 'no-token';
  db.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run('marker', token);
  const all = db.prepare('SELECT * FROM kv ORDER BY k').all();
  db.close();
  console.log('WROTE ' + JSON.stringify(all));
  console.log('OK — persisted ' + token);
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'write.js'), persistWrite);

const persistRead = `
'use strict';
const Database = require('better-sqlite3');
const { createAddon, createNodeFsHost } = require('./src/index.js');

(async () => {
  const nativeBinding = await createAddon({ host: createNodeFsHost({ baseDir: '/home/user' }) });
  const db = new Database('wbsql3-data.db', { nativeBinding, fileMustExist: true });
  const row = db.prepare("SELECT v FROM kv WHERE k = 'marker'").get();
  db.close();
  if (!row) { console.error('FAIL — no marker row'); process.exit(1); }
  const want = process.argv[2];
  if (want && row.v !== want) {
    console.error('FAIL — marker is ' + JSON.stringify(row.v) + ', wanted ' + JSON.stringify(want));
    process.exit(1);
  }
  console.log('READ ' + JSON.stringify(row));
  console.log('OK — persistence verified across pod boots');
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'read.js'), persistRead);

// Interactive SQL shell. Reads SQL from stdin line by line; multi-line
// statements are terminated by ';'. Special commands start with '.':
//   .tables           list tables
//   .schema [name]    print schema
//   .quit / .exit     leave
// Everything else is exec'd / queried against the persisted DB.
const replJs = `
'use strict';
const readline = require('readline');
const Database = require('better-sqlite3');
const { createAddon, createNodeFsHost } = require('./src/index.js');

(async () => {
  const nativeBinding = await createAddon({ host: createNodeFsHost({ baseDir: '/home/user' }) });
  const db = new Database('wbsql3-data.db', { nativeBinding });
  console.log('wbsql3 sql shell — sqlite ' + db.pragma('user_version'));
  console.log('Type SQL ending with ;  or  .tables / .schema / .quit');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true, prompt: 'sql> ' });
  let buf = '';
  function setPrompt() { rl.setPrompt(buf ? '...> ' : 'sql> '); }

  function printTable(rows) {
    if (!rows.length) { console.log('(empty)'); return; }
    const cols = Object.keys(rows[0]);
    const widths = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c] === null ? 'NULL' : r[c]).length)));
    const pad = (s, w) => String(s).padEnd(w, ' ');
    console.log(cols.map((c, i) => pad(c, widths[i])).join(' | '));
    console.log(widths.map(w => '-'.repeat(w)).join('-+-'));
    for (const r of rows) console.log(cols.map((c, i) => pad(r[c] === null ? 'NULL' : r[c], widths[i])).join(' | '));
  }

  function run(sql) {
    sql = sql.trim();
    if (!sql) return;
    if (sql === '.quit' || sql === '.exit') { db.close(); process.exit(0); }
    if (sql === '.tables') {
      printTable(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all());
      return;
    }
    if (sql.startsWith('.schema')) {
      const arg = sql.slice('.schema'.length).trim();
      const q = arg
        ? db.prepare("SELECT sql FROM sqlite_master WHERE name=? AND sql IS NOT NULL").all(arg)
        : db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all();
      for (const r of q) console.log(r.sql + ';');
      return;
    }
    try {
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        printTable(stmt.all());
      } else {
        const r = stmt.run();
        console.log('changes=' + r.changes + ' lastInsertRowid=' + r.lastInsertRowid);
      }
    } catch (e) {
      console.error(String(e && e.message || e));
    }
  }

  rl.on('line', (line) => {
    buf += (buf ? '\\n' : '') + line;
    // Allow . dot-commands and SQL terminated by ;
    if (buf.trimStart().startsWith('.') || buf.trimEnd().endsWith(';')) {
      const sql = buf;
      buf = '';
      run(sql);
    }
    setPrompt(); rl.prompt();
  });
  rl.on('close', () => { db.close(); process.exit(0); });
  setPrompt(); rl.prompt();
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'repl.js'), replJs);

const manifest = files.concat(['smoke.js', 'write.js', 'read.js', 'repl.js']);
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));

console.log(`Staged ${manifest.length} files into ${path.relative(root, out)}/`);
