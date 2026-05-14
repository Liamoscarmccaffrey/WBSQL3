// argon2-wasm-override — same surface as the npm `argon2` package, wasm
// underneath. Mirrors node_modules/argon2/argon2.cjs.
'use strict';
const { randomFillSync, timingSafeEqual } = require('node:crypto');
const { deserialize, serialize } = require('@phc/format');
const { loadWasm } = require('./wasm');

const argon2d  = 0;
const argon2i  = 1;
const argon2id = 2;

const types = Object.freeze({ argon2d, argon2i, argon2id });
const names = Object.freeze({
  [argon2d]:  'argon2d',
  [argon2i]:  'argon2i',
  [argon2id]: 'argon2id',
});

const defaults = {
  hashLength: 32,
  timeCost: 3,
  memoryCost: 1 << 16,
  parallelism: 4,
  type: argon2id,
  version: 0x13,
};

let wasmPromise = null;
function loadOnce(options) {
  if (!wasmPromise) wasmPromise = loadWasm(options || {});
  return wasmPromise;
}

async function hash(password, options) {
  const merged = { ...defaults, ...options };
  let { raw, salt, ...rest } = merged;

  if (rest.hashLength  > 2 ** 32 - 1) throw new RangeError('Hash length is too large');
  if (rest.memoryCost  > 2 ** 32 - 1) throw new RangeError('Memory cost is too large');
  if (rest.timeCost    > 2 ** 32 - 1) throw new RangeError('Time cost is too large');
  if (rest.parallelism > 2 ** 24 - 1) throw new RangeError('Parallelism is too large');

  if (!salt) {
    salt = Buffer.alloc(16);
    randomFillSync(salt);
  }

  const {
    hashLength,
    secret = Buffer.alloc(0),
    type,
    version,
    memoryCost: m,
    timeCost: t,
    parallelism: p,
    associatedData: data = Buffer.alloc(0),
  } = rest;

  const { argon2_ctx } = await loadOnce();
  const hashBuf = argon2_ctx({
    password: Buffer.from(password),
    salt: Buffer.from(salt),
    secret: Buffer.from(secret),
    data:   Buffer.from(data),
    hashLength, m, t, p, version, type,
  });

  if (raw) return hashBuf;

  return serialize({
    id: names[type],
    version,
    params: { m, t, p, ...(data.byteLength > 0 ? { data } : {}) },
    salt,
    hash: hashBuf,
  });
}

function needsRehash(digest, options = {}) {
  const { memoryCost, timeCost, parallelism, version } = { ...defaults, ...options };
  const { version: v, params: { m, t, p } } = deserialize(digest);
  return +v !== +version || +m !== +memoryCost || +t !== +timeCost || +p !== +parallelism;
}

async function verify(digest, password, options = {}) {
  const { id, ...rest } = deserialize(digest);
  if (!(id in types)) return false;

  const {
    version = 0x10,
    params: { m, t, p, data = '' },
    salt,
    hash,
  } = rest;
  const { secret = Buffer.alloc(0) } = options;

  const { argon2_ctx } = await loadOnce();
  const computed = argon2_ctx({
    password: Buffer.from(password),
    salt: Buffer.from(salt),
    secret: Buffer.from(secret),
    data: Buffer.from(data, 'base64'),
    hashLength: hash.byteLength,
    m: +m, t: +t, p: +p,
    version: +version,
    type: types[id],
  });

  if (computed.byteLength !== hash.byteLength) return false;
  return timingSafeEqual(computed, hash);
}

module.exports = { hash, verify, needsRehash, argon2d, argon2i, argon2id };
