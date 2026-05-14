# argon2-wasm-override

A WebAssembly-backed drop-in replacement for the [`argon2`](https://www.npmjs.com/package/argon2) npm package, so code that depends on `argon2` can run in environments that can't load the package's native `.node` addon — sandboxed runtimes, browser-hosted Node (e.g. [browserpod](https://browserpod.io)), or any restricted host without N-API support.

This is **not a fork of `argon2`** and **not a new password-hashing library**. The npm `argon2` package is unmodified — we just expose the same public API and call into a wasm build of the official [P-H-C/phc-winner-argon2](https://github.com/P-H-C/phc-winner-argon2) reference implementation.

---

## What this is, exactly

The npm `argon2` package is structured as:

1. **A JavaScript layer** ([`argon2.cjs`](node_modules/argon2/argon2.cjs)) exposing `hash`, `verify`, `needsRehash`, plus constants `argon2i`/`argon2d`/`argon2id`. Handles defaults, PHC string formatting via [`@phc/format`](https://www.npmjs.com/package/@phc/format), and timing-safe verification.
2. **A native C++ addon** ([`argon2.cpp`](node_modules/argon2/argon2.cpp)) that bridges JS to the C `argon2_ctx` function and ships the C reference source under `argon2/src/`.

The native addon is what breaks in sandboxed runtimes.

This package provides:

- **Same API as `argon2.cjs`** — `hash`, `verify`, `needsRehash`, and the three type constants.
- **Same C engine** — we compile the exact C reference source that ships with `node_modules/argon2/argon2/src/` to wasm32, freestanding.
- **No native addon** — the `.wasm` file is the only platform-specific artifact, loaded with `WebAssembly.instantiate`.

The override is wired in by **import path**: `require('argon2-wasm-override')` instead of `require('argon2')`. Same function signatures, same return shapes, same defaults. Existing code switches with a one-line import change.

### Cross-validation with the upstream `argon2` package

The smoke test ([test/smoke.js](test/smoke.js)) verifies *both directions* against the native `argon2`:

- A PHC digest produced by **our** `hash()` is accepted by **native** `argon2.verify()`.
- A PHC digest produced by **native** `argon2.hash()` is accepted by **our** `verify()`.

Byte-for-byte identical output for the same inputs.

---

## Use

```js
const argon2 = require('argon2-wasm-override');

// Identical to the npm argon2 package.
const digest = await argon2.hash('correct horse battery staple');
// '$argon2id$v=19$m=65536,t=3,p=4$...$...'

await argon2.verify(digest, 'correct horse battery staple');  // true
await argon2.verify(digest, 'wrong');                          // false

// Custom options.
const d2 = await argon2.hash('pw', {
  type: argon2.argon2id,
  memoryCost: 1 << 14,
  timeCost: 2,
  parallelism: 1,
  hashLength: 32,
});

// Detect outdated parameters (e.g. after raising cost).
argon2.needsRehash(d2, { memoryCost: 1 << 16, timeCost: 3 });  // true
```

All `argon2`-package options are supported: `hashLength`, `timeCost`, `memoryCost`, `parallelism`, `type`, `version`, `salt`, `secret`, `associatedData`, `raw`. Defaults match upstream exactly (`argon2id`, m=65536, t=3, p=4, hashLength=32).

---

## How it works

```text
require('argon2-wasm-override')
  └─ src/index.js
       hash(password, options)
        ├─ apply defaults, normalize options
        ├─ generate 16-byte salt (Node's crypto.randomFillSync)
        ├─ call argon2_ctx via the wasm
        └─ serialize the raw hash into a PHC string (@phc/format)
       verify(digest, password, options)
        ├─ deserialize the PHC string
        ├─ call argon2_ctx with the same params
        └─ crypto.timingSafeEqual against the stored hash
  └─ src/wasm.js
       ├─ instantiate dist/argon2.wasm with a single import (memory)
       ├─ argon2_ctx(args):
       │   ├─ malloc inside wasm for password, salt, secret, ad, output
       │   ├─ build the 72-byte argon2_context struct via HEAPU32
       │   ├─ call exports.argon2_ctx(ctxPtr, type)
       │   ├─ on non-zero RC: read C string from argon2_error_message → throw
       │   └─ on success: copy out bytes from wasm heap, free, return Buffer
  └─ dist/argon2.wasm  (~16 KB)
       ├─ argon2/src/{argon2,core,encoding,ref,thread}.c   (compiled)
       ├─ argon2/src/blake2/blake2b.c                       (compiled)
       └─ native/shim.c — tiny libc (memcpy/memset/strlen/strncmp,
                          bump-arena malloc that grows linear memory
                          on demand via __builtin_wasm_memory_grow)
```

The wasm has **one import**: `env.memory`. No syscalls, no time, no random (the salt is supplied from JS).

---

## What this is *not*

- **Not a fork of `argon2`.** We don't modify `node_modules/argon2/`.
- **Not a new library.** Same algorithm, same parameters, same PHC strings.
- **Not faster.** wasm argon2 runs about 2–3× slower than the native binding. The point is portability, not speed.
- **Not async-on-a-worker.** The native `argon2` package runs `argon2_ctx` on a libuv worker thread to avoid blocking. The wasm override runs synchronously in the calling thread (wrapped in `async` for API compatibility). For server-side hashing with high `memoryCost`, this will block the event loop for the duration of the hash — same as `crypto.pbkdf2Sync`. Acceptable for sandboxed environments where you can't load the native binding anyway; not recommended on a production Node server (use the native package there).

---

## Build / install

Same toolchain as the WBSQL3 sibling — wasm-capable LLVM. On macOS:

```sh
brew install llvm lld
```

Then:

```sh
npm install        # installs argon2 (for its C source + cross-validation tests)
npm run build      # compiles dist/argon2.wasm
npm test           # validates against the real argon2 package
```

Build flags (see [`scripts/build-wasm.js`](scripts/build-wasm.js)):

- `--target=wasm32 -nostdlib -nostdinc` — freestanding wasm32
- `-O3 -flto -ffunction-sections -fdata-sections`
- `-DARGON2_NO_THREADS` — single-threaded; `thread.c` compiles down to nothing
- `-DNDEBUG` — strips debug `fprintf`s

The C source comes from `node_modules/argon2/argon2/src/` — we don't fetch from upstream because the `argon2` npm package already ships the reference source. Bumping the version of `argon2` automatically bumps the wasm.

---

## Layout

```text
ARGON2/
  package.json
  README.md
  scripts/
    build-wasm.js          # compiles dist/argon2.wasm with clang + wasm-ld
  native/
    shim.c                 # libc primitives + bump-arena malloc that grows
                           # linear memory via __builtin_wasm_memory_grow
    include/               # minimal stub headers (-nostdinc build)
  src/
    index.js               # public API — hash, verify, needsRehash, types
    wasm.js                # wasm instantiation + argon2_ctx wrapper
  dist/argon2.wasm         # compiled artifact (~16 KB)
  test/smoke.js            # cross-validates against the real argon2 package
```

---

## What's not implemented

Everything in `argon2.cjs`'s public surface is implemented. The only thing missing relative to the native package is the worker-thread offload — we run synchronously inside the calling JS thread.
