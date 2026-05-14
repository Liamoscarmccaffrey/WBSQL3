// Build argon2 to a freestanding wasm32 module.
//
// We compile the argon2 C source that ships in node_modules/argon2/argon2/src/
// — no download needed, that's the official reference implementation.
// Linked against native/shim.c which provides a tiny libc (memcpy, memset,
// malloc/free via bump arena). The wasm imports one function from JS:
//   js_random(buf, n)  — fills `n` bytes at `buf` with crypto-strong randomness
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const argonSrcDir = path.join(root, 'node_modules', 'argon2', 'argon2', 'src');
const argonIncludeDir = path.join(root, 'node_modules', 'argon2', 'argon2', 'include');
const shimDir = path.join(root, 'native');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

if (!fs.existsSync(path.join(argonSrcDir, 'argon2.c'))) {
  console.error('argon2 C source not found — run `npm install` first.');
  process.exit(1);
}

function which(bin) {
  try { return execSync(`command -v ${bin}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
  catch { return null; }
}

const clangCandidates = ['/opt/homebrew/opt/llvm/bin/clang', '/usr/local/opt/llvm/bin/clang', 'clang'];
const ldCandidates    = ['/opt/homebrew/opt/lld/bin/wasm-ld', '/opt/homebrew/opt/llvm/bin/wasm-ld', '/usr/local/opt/lld/bin/wasm-ld', '/usr/local/opt/llvm/bin/wasm-ld', 'wasm-ld'];
const clang  = clangCandidates.map(which).find(Boolean);
const wasmld = ldCandidates.map(which).find(Boolean);

if (!clang || !wasmld) {
  console.error('Missing clang or wasm-ld:');
  if (!clang)  console.error(`  - clang: ${clangCandidates.join(', ')}`);
  if (!wasmld) console.error(`  - wasm-ld: ${ldCandidates.join(', ')}`);
  console.error('On macOS: brew install llvm lld');
  process.exit(1);
}

if (!/wasm32/.test(execSync(`${clang} --print-targets`).toString())) {
  console.error(`${clang} does not support wasm32. Install full LLVM (brew install llvm).`);
  process.exit(1);
}

const clangResourceDir = execSync(`${JSON.stringify(clang)} --print-resource-dir`).toString().trim();
const clangBuiltinIncludes = path.join(clangResourceDir, 'include');
const stubIncludeDir = path.join(shimDir, 'include');

const cflags = [
  '--target=wasm32',
  '-nostdlib',
  '-nostdinc',
  '-isystem', stubIncludeDir,
  '-isystem', clangBuiltinIncludes,
  '-I', argonIncludeDir,
  '-I', argonSrcDir,
  '-fvisibility=hidden',
  '-O3', '-flto',
  '-ffunction-sections', '-fdata-sections',
  '-DNDEBUG',
  '-DARGON2_NO_THREADS',     // no pthread; thread.c will compile out
];

const sources = [
  path.join(argonSrcDir, 'argon2.c'),
  path.join(argonSrcDir, 'core.c'),
  path.join(argonSrcDir, 'encoding.c'),
  path.join(argonSrcDir, 'ref.c'),         // reference impl; opt.c is x86 SSE
  path.join(argonSrcDir, 'thread.c'),
  path.join(argonSrcDir, 'blake2', 'blake2b.c'),
  path.join(shimDir, 'shim.c'),
];

const objs = [];
for (const src of sources) {
  const obj = path.join(distDir, path.basename(src).replace(/\.c$/, '.o'));
  console.log(`cc ${path.relative(root, src)}`);
  execSync([clang, ...cflags, '-c', '-o', obj, src].map((x) => JSON.stringify(x)).join(' '), { stdio: 'inherit' });
  objs.push(obj);
}

// Only export what the JS shim actually calls.
const wasmExports = [
  '__heap_base',
  'malloc', 'free',
  'argon2_ctx',
  'argon2_error_message',
];
const exportFlags = wasmExports.map((s) => `--export=${s}`);

console.log('Linking wasm...');
execSync([
  wasmld,
  '--no-entry',
  '--gc-sections',
  '--lto-O3',
  '--allow-undefined',
  '--import-memory',
  '--initial-memory=2097152',
  '--max-memory=536870912',
  ...exportFlags,
  '-o', path.join(distDir, 'argon2.wasm'),
  ...objs,
].map((x) => JSON.stringify(x)).join(' '), { stdio: 'inherit' });

const sz = fs.statSync(path.join(distDir, 'argon2.wasm')).size;
console.log(`Built dist/argon2.wasm (${(sz / 1024).toFixed(1)} KB)`);

// Clean intermediates.
for (const o of objs) { try { fs.unlinkSync(o); } catch {} }
