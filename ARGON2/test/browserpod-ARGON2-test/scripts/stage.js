// Copy argon2-wasm-override + the npm `argon2` JS layer + @phc/format
// into ./public/argon2/ so the test page can fetch them and stage them
// into the browserpod guest filesystem.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const argonRoot = path.resolve(root, '..', '..');         // ARGON2/
const out = path.join(root, 'public', 'argon2');

const files = [
  // override package
  'package.json',
  'src/index.js',
  'src/wasm.js',
  'dist/argon2.wasm',
  // @phc/format (required by src/index.js for PHC string encoding)
  'node_modules/@phc/format/package.json',
  'node_modules/@phc/format/index.js',
];

// Pull in @phc/format's transitive deps so require() resolves them.
function collectDeps(rootPkgDir) {
  const seen = new Set();
  function walk(pkgDir) {
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) return;
    if (seen.has(pkgDir)) return;
    seen.add(pkgDir);
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    for (const d of Object.keys(pkg.dependencies || {})) {
      walk(path.join(argonRoot, 'node_modules', d));
    }
  }
  walk(rootPkgDir);
  return [...seen];
}

function collectFiles(dir, prefix) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;     // collected separately
    const abs = path.join(dir, entry.name);
    const rel = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(abs, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const explicit = new Set(files);
for (const rel of files) {
  const src = path.join(argonRoot, rel);
  if (!fs.existsSync(src)) {
    console.error(`MISSING: ${rel}`);
    process.exit(1);
  }
  const dst = path.join(out, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Pull in @phc/format's transitive deps.
const depPkgDirs = collectDeps(path.join(argonRoot, 'node_modules', '@phc', 'format'));
const allFiles = new Set(files);
for (const pkgDir of depPkgDirs) {
  const rel = path.posix.relative(argonRoot, pkgDir);   // node_modules/foo
  const list = collectFiles(pkgDir, rel);
  for (const f of list) {
    if (explicit.has(f)) continue;
    const src = path.join(argonRoot, f);
    const dst = path.join(out, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    allFiles.add(f);
  }
}

// Guest smoke script. Cross-validation against the *native* argon2 package
// can't run inside the pod (it loads a .node binary that browserpod can't
// open — that's the whole reason this override exists). So the in-pod test
// is self-consistency: hash, verify, verify-reject across all three variants.
// Byte-exact correctness vs. the upstream argon2 is verified outside the pod
// by ../smoke.js, where the native binding does load.
const smoke = `
'use strict';
const argon2 = require('./src/index.js');

(async () => {
  // 1. Hash + verify with defaults (argon2id).
  const digest = await argon2.hash('correct horse battery staple');
  if (!digest.startsWith('$argon2id$')) { console.error('FAIL: not a PHC string: ' + digest); process.exit(1); }
  if (!(await argon2.verify(digest, 'correct horse battery staple'))) { console.error('FAIL: verify rejected matching password'); process.exit(1); }
  if (   await argon2.verify(digest, 'wrong')) { console.error('FAIL: verify accepted wrong password'); process.exit(1); }

  // 2. raw mode.
  const raw = await argon2.hash('pw', { raw: true, hashLength: 24 });
  if (!Buffer.isBuffer(raw) || raw.byteLength !== 24) { console.error('FAIL: raw mode'); process.exit(1); }

  // 3. All three variants.
  for (const t of [argon2.argon2i, argon2.argon2d, argon2.argon2id]) {
    const d = await argon2.hash('pw', { type: t });
    if (!(await argon2.verify(d, 'pw')))  { console.error('FAIL: verify type ' + t); process.exit(1); }
    if (   await argon2.verify(d, 'bad')) { console.error('FAIL: false accept type ' + t); process.exit(1); }
  }

  // 4. needsRehash detects parameter drift.
  const d = await argon2.hash('x', { memoryCost: 1 << 12, timeCost: 2 });
  if (argon2.needsRehash(d, { memoryCost: 1 << 12, timeCost: 2 })) { console.error('FAIL: needsRehash false positive'); process.exit(1); }
  if (!argon2.needsRehash(d, { memoryCost: 1 << 12, timeCost: 3 })) { console.error('FAIL: needsRehash false negative'); process.exit(1); }

  console.log('OK — argon2-wasm-override ran inside browserpod.');
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
`;
fs.writeFileSync(path.join(out, 'smoke.js'), smoke);

const manifest = [...allFiles, 'smoke.js'];
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));

console.log(`Staged ${manifest.length} files into ${path.relative(root, out)}/`);
