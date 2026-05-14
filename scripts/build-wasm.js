// Compile SQLite to a freestanding wasm32 module.
// No emscripten, no libc — the C side links against a tiny shim (shim.c) that
// provides the handful of libc symbols SQLite actually needs (memcpy, memcmp,
// memset, strlen, strcmp, malloc/free via a bump-arena, and time/random
// callbacks that are imported from JS).
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const sqliteDir = path.join(root, 'vendor', 'sqlite');
const shimDir = path.join(root, 'native');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

if (!fs.existsSync(path.join(sqliteDir, 'sqlite3.c'))) {
  console.error('vendor/sqlite/sqlite3.c not found — run `npm run fetch:sqlite` first.');
  process.exit(1);
}

function which(bin) {
  try {
    return execSync(`command -v ${bin}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch { return null; }
}

// Pick a clang that targets wasm32 and a matching wasm-ld.
const clangCandidates = [
  '/opt/homebrew/opt/llvm/bin/clang',
  '/usr/local/opt/llvm/bin/clang',
  'clang',
];
const ldCandidates = [
  '/opt/homebrew/opt/lld/bin/wasm-ld',
  '/opt/homebrew/opt/llvm/bin/wasm-ld',
  '/usr/local/opt/lld/bin/wasm-ld',
  '/usr/local/opt/llvm/bin/wasm-ld',
  'wasm-ld',
];
const clang = clangCandidates.map(which).find(Boolean);
const wasmld = ldCandidates.map(which).find(Boolean);

if (!clang || !wasmld) {
  console.error(`Missing required tools:`);
  if (!clang)  console.error(`  - clang (looked in: ${clangCandidates.join(', ')})`);
  if (!wasmld) console.error(`  - wasm-ld (looked in: ${ldCandidates.join(', ')})`);
  console.error('');
  console.error('On macOS, install both:');
  console.error('  brew install llvm lld');
  console.error('Then re-run `npm run build:wasm`.');
  process.exit(1);
}

// Verify clang has wasm32 target.
const targets = execSync(`${clang} --print-targets`).toString();
if (!/wasm32/.test(targets)) {
  console.error(`${clang} does not support wasm32 target. Install full LLVM (e.g. brew install llvm).`);
  process.exit(1);
}

const sqliteDefines = [
  // Disable everything we won't expose, to keep the wasm small.
  '-DSQLITE_OS_OTHER=1',          // We provide our own VFS in JS via imports.
  '-DSQLITE_THREADSAFE=0',        // Single-threaded.
  '-DSQLITE_OMIT_LOAD_EXTENSION', // No dynamic linking in wasm anyway.
  '-DSQLITE_DEFAULT_MEMSTATUS=0',
  '-DSQLITE_DEFAULT_WAL_SYNCHRONOUS=1',
  '-DSQLITE_LIKE_DOESNT_MATCH_BLOBS',
  '-DSQLITE_MAX_EXPR_DEPTH=0',
  '-DSQLITE_OMIT_DECLTYPE',
  '-DSQLITE_OMIT_DEPRECATED',
  '-DSQLITE_OMIT_PROGRESS_CALLBACK',
  '-DSQLITE_OMIT_SHARED_CACHE',
  '-DSQLITE_USE_ALLOCA',
  '-DSQLITE_OMIT_AUTOINIT',
  // Features we DO want.
  '-DSQLITE_ENABLE_FTS5',
  '-DSQLITE_ENABLE_JSON1',
  '-DSQLITE_ENABLE_RTREE',
  '-DSQLITE_ENABLE_MATH_FUNCTIONS',
  '-DSQLITE_DQS=0',
  '-DLONGDOUBLE_TYPE=double',     // avoid 128-bit softfloat on wasm32
];

const stubIncludeDir = path.join(root, 'native', 'include');
const clangResourceDir = execSync(`${JSON.stringify(clang)} --print-resource-dir`).toString().trim();
const clangBuiltinIncludes = path.join(clangResourceDir, 'include');

const cflags = [
  '--target=wasm32',
  '-nostdlib',
  '-nostdinc',                              // suppress all default system includes
  '-isystem', stubIncludeDir,               // our minimal stub headers
  '-isystem', clangBuiltinIncludes,         // clang builtins (stdint, stddef, etc)
  '-fvisibility=hidden',
  '-O3',
  '-flto',
  '-ffunction-sections',
  '-fdata-sections',
  '-DNDEBUG',
  ...sqliteDefines,
];

console.log('Compiling sqlite3.c...');
execSync([
  clang, ...cflags, '-c',
  '-o', path.join(distDir, 'sqlite3.o'),
  path.join(sqliteDir, 'sqlite3.c'),
].map((x) => JSON.stringify(x)).join(' '), { stdio: 'inherit' });

console.log('Compiling shim.c...');
execSync([
  clang, ...cflags,
  '-I', sqliteDir,
  '-c',
  '-o', path.join(distDir, 'shim.o'),
  path.join(shimDir, 'shim.c'),
].map((x) => JSON.stringify(x)).join(' '), { stdio: 'inherit' });

// Names of every symbol we want exported (= callable from JS).
// Anything not in this list gets DCE'd by wasm-ld --gc-sections.
const wasmExports = [
  // Memory management (from shim).
  '__heap_base',
  'malloc', 'free', 'realloc',
  // SQLite C API — minimum surface for better-sqlite3 semantics.
  'sqlite3_open_v2', 'sqlite3_close_v2',
  'sqlite3_prepare_v3', 'sqlite3_finalize',
  'sqlite3_step', 'sqlite3_reset', 'sqlite3_clear_bindings',
  'sqlite3_column_count', 'sqlite3_data_count',
  'sqlite3_column_type', 'sqlite3_column_int64', 'sqlite3_column_double',
  'sqlite3_column_text', 'sqlite3_column_bytes', 'sqlite3_column_blob',
  'sqlite3_column_name', 'sqlite3_column_decltype',
  'sqlite3_column_database_name', 'sqlite3_column_table_name', 'sqlite3_column_origin_name',
  'sqlite3_bind_parameter_count', 'sqlite3_bind_parameter_name', 'sqlite3_bind_parameter_index',
  'sqlite3_bind_int64', 'sqlite3_bind_double', 'sqlite3_bind_text', 'sqlite3_bind_blob', 'sqlite3_bind_null',
  'sqlite3_exec',
  'sqlite3_errmsg', 'sqlite3_errcode', 'sqlite3_extended_errcode',
  'sqlite3_changes', 'sqlite3_total_changes', 'sqlite3_last_insert_rowid',
  'sqlite3_busy_timeout',
  'sqlite3_get_autocommit',
  'sqlite3_db_readonly',
  'sqlite3_libversion',
  'sqlite3_sql', 'sqlite3_expanded_sql',
  'sqlite3_stmt_busy', 'sqlite3_stmt_readonly',
  'sqlite3_initialize',
];

const exportFlags = wasmExports.map((s) => `--export=${s}`);

console.log('Linking wasm...');
execSync([
  wasmld,
  '--no-entry',
  '--gc-sections',
  '--lto-O3',
  '--allow-undefined',          // Imports resolved by JS host.
  '--import-memory',
  '--initial-memory=2097152',   // 32 pages = 2 MB to start. Grows on demand.
  '--max-memory=536870912',     // 512 MB ceiling. (Override at instantiate time if needed.)
  ...exportFlags,
  '-o', path.join(distDir, 'sqlite3.wasm'),
  path.join(distDir, 'sqlite3.o'),
  path.join(distDir, 'shim.o'),
].map((x) => JSON.stringify(x)).join(' '), { stdio: 'inherit' });

const wasmBytes = fs.statSync(path.join(distDir, 'sqlite3.wasm')).size;
console.log(`Built dist/sqlite3.wasm (${(wasmBytes / 1024).toFixed(1)} KB)`);

// Clean intermediates.
for (const f of ['sqlite3.o', 'shim.o']) {
  try { fs.unlinkSync(path.join(distDir, f)); } catch {}
}
