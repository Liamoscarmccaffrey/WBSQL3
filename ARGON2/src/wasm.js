// wasm.js — load dist/argon2.wasm and expose argon2_ctx as a JS function.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomFillSync } = require('node:crypto');

// argon2_context struct layout (see node_modules/argon2/argon2/include/argon2.h).
// All on wasm32 → 32-bit pointers. uint32_t fields are 4 bytes.
// Pointers and uint32_t alternate; we lay out manually.
//
//   uint8_t  *out;       // 0
//   uint32_t outlen;     // 4
//   uint8_t  *pwd;       // 8
//   uint32_t pwdlen;     // 12
//   uint8_t  *salt;      // 16
//   uint32_t saltlen;    // 20
//   uint8_t  *secret;    // 24
//   uint32_t secretlen;  // 28
//   uint8_t  *ad;        // 32
//   uint32_t adlen;      // 36
//   uint32_t t_cost;     // 40
//   uint32_t m_cost;     // 44
//   uint32_t lanes;      // 48
//   uint32_t threads;    // 52
//   uint32_t version;    // 56
//   void    *allocate_cbk; // 60
//   void    *free_cbk;     // 64
//   uint32_t flags;      // 68
// total: 72 bytes.
const ARGON2_CONTEXT_SIZE = 72;
const ARGON2_FLAG_CLEAR_PASSWORD = 1 << 0;
const ARGON2_FLAG_CLEAR_SECRET   = 1 << 1;

function resolveWasmPath() {
  return process.env.ARGON2_WASM_PATH || path.join(__dirname, '..', 'dist', 'argon2.wasm');
}

async function loadWasm({ wasmPath = resolveWasmPath(), initialPages = 32, maxPages = 8192 } = {}) {
  const bytes = fs.readFileSync(wasmPath);
  const memory = new WebAssembly.Memory({ initial: initialPages, maximum: maxPages });

  let HEAPU8, HEAPU32;
  function refreshHeap() {
    HEAPU8  = new Uint8Array(memory.buffer);
    HEAPU32 = new Uint32Array(memory.buffer);
  }
  refreshHeap();

  const imports = {
    env: {
      memory,
      js_random(buf, n) {
        if (memory.buffer !== HEAPU8.buffer) refreshHeap();
        randomFillSync(HEAPU8, buf, n);
      },
    },
  };

  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const exp = instance.exports;
  refreshHeap();

  function malloc(n)  { const p = exp.malloc(n); refreshHeap(); return p; }
  function free(p)    { return exp.free(p); }

  function writeBytes(src) {
    if (memory.buffer !== HEAPU8.buffer) refreshHeap();
    const p = malloc(src.length || 1);
    HEAPU8.set(src, p);
    return p;
  }
  function readBytes(ptr, len) {
    if (memory.buffer !== HEAPU8.buffer) refreshHeap();
    return Buffer.from(HEAPU8.subarray(ptr, ptr + len));
  }
  function readCString(ptr) {
    if (!ptr) return '';
    if (memory.buffer !== HEAPU8.buffer) refreshHeap();
    let end = ptr;
    while (HEAPU8[end] !== 0) end++;
    return new TextDecoder().decode(HEAPU8.subarray(ptr, end));
  }

  // Build argon2_context, call argon2_ctx, return the output buffer or throw.
  function argon2_ctx({ password, salt, secret, data, hashLength, m, t, p, version, type }) {
    const outPtr     = malloc(hashLength);
    const pwdPtr     = writeBytes(password);
    const saltPtr    = writeBytes(salt);
    const secretPtr  = secret.length ? writeBytes(secret) : 0;
    const adPtr      = data.length   ? writeBytes(data)   : 0;
    const ctxPtr     = malloc(ARGON2_CONTEXT_SIZE);

    // refreshHeap one more time — every malloc may have grown memory.
    if (memory.buffer !== HEAPU32.buffer) refreshHeap();

    const u32 = HEAPU32;
    u32[(ctxPtr +  0) >> 2] = outPtr;
    u32[(ctxPtr +  4) >> 2] = hashLength;
    u32[(ctxPtr +  8) >> 2] = pwdPtr;
    u32[(ctxPtr + 12) >> 2] = password.length;
    u32[(ctxPtr + 16) >> 2] = saltPtr;
    u32[(ctxPtr + 20) >> 2] = salt.length;
    u32[(ctxPtr + 24) >> 2] = secretPtr;
    u32[(ctxPtr + 28) >> 2] = secret.length;
    u32[(ctxPtr + 32) >> 2] = adPtr;
    u32[(ctxPtr + 36) >> 2] = data.length;
    u32[(ctxPtr + 40) >> 2] = t;
    u32[(ctxPtr + 44) >> 2] = m;
    u32[(ctxPtr + 48) >> 2] = p;
    u32[(ctxPtr + 52) >> 2] = p; // threads = lanes
    u32[(ctxPtr + 56) >> 2] = version;
    u32[(ctxPtr + 60) >> 2] = 0; // allocate_cbk
    u32[(ctxPtr + 64) >> 2] = 0; // free_cbk
    u32[(ctxPtr + 68) >> 2] = ARGON2_FLAG_CLEAR_PASSWORD | ARGON2_FLAG_CLEAR_SECRET;

    const rc = exp.argon2_ctx(ctxPtr, type);
    let result;
    if (rc !== 0) {
      const msgPtr = exp.argon2_error_message(rc);
      const msg = readCString(msgPtr);
      result = new Error(msg || `argon2 error code ${rc}`);
    } else {
      result = readBytes(outPtr, hashLength);
    }

    free(outPtr); free(pwdPtr); free(saltPtr);
    if (secretPtr) free(secretPtr);
    if (adPtr)     free(adPtr);
    free(ctxPtr);

    if (result instanceof Error) throw result;
    return result;
  }

  return { argon2_ctx };
}

module.exports = { loadWasm };
