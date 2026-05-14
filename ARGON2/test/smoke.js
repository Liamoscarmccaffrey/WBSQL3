// smoke.js — verify the wasm override against the real argon2 native binding.
'use strict';
const assert = require('node:assert');

const ours   = require('..');
const native = require('argon2');

(async () => {
  // 1. Our hash() produces a PHC string that argon2 (native) can verify.
  const digest = await ours.hash('correct horse battery staple');
  assert.ok(digest.startsWith('$argon2id$'), 'expected argon2id PHC string');
  assert.equal(await native.verify(digest, 'correct horse battery staple'), true);
  assert.equal(await native.verify(digest, 'wrong'), false);

  // 2. We can verify a PHC string produced by the native binding.
  const nativeDigest = await native.hash('hunter2');
  assert.equal(await ours.verify(nativeDigest, 'hunter2'), true);
  assert.equal(await ours.verify(nativeDigest, 'nope'), false);

  // 3. raw: true returns a Buffer of the requested hashLength.
  const raw = await ours.hash('pw', { raw: true, hashLength: 24 });
  assert.ok(Buffer.isBuffer(raw));
  assert.equal(raw.byteLength, 24);

  // 4. Argon2i and Argon2d still work.
  for (const t of [ours.argon2i, ours.argon2d, ours.argon2id]) {
    const d = await ours.hash('pw', { type: t });
    assert.equal(await ours.verify(d, 'pw'), true);
    assert.equal(await ours.verify(d, 'bad'), false);
  }

  // 5. needsRehash detects parameter drift.
  const d = await ours.hash('x', { memoryCost: 1 << 12, timeCost: 2 });
  assert.equal(ours.needsRehash(d, { memoryCost: 1 << 12, timeCost: 2 }), false);
  assert.equal(ours.needsRehash(d, { memoryCost: 1 << 12, timeCost: 3 }), true);

  console.log('OK — argon2-wasm-override smoke test passed.');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
