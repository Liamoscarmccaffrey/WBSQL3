# better-sqlite3-wasm-override

A WebAssembly-backed `nativeBinding` for the [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) npm package, so code that depends on `better-sqlite3` can run in environments that can't load the package's prebuilt native `.node` binary — sandboxed runtimes, browser-based environments (e.g. [browserpod](https://browserpod.io)), or any constrained host without N-API support.

This is **not a new SQLite library** and **not a fork of better-sqlite3**. The better-sqlite3 package on npm is unmodified. We supply a different *backend* for it.

---

## What this is, exactly

`better-sqlite3` is two things stacked:

1. **A JavaScript layer** (`lib/database.js`, `lib/methods/*.js`) that exposes a clean, synchronous API: `db.prepare(...).run(...)`, `db.transaction(...)`, `db.pragma(...)`, etc.
2. **A native C++ addon** (`build/Release/better_sqlite3.node`) that links against SQLite and does the actual database work. Loaded via `require('bindings')('better_sqlite3.node')` in [`lib/database.js`](node_modules/better-sqlite3/lib/database.js).

The native addon is the part that doesn't work in environments without `.node` support. The JavaScript layer is fine — it's just JS.

**This package replaces only the native addon, with a WebAssembly build of SQLite plus a JavaScript adapter that exposes the same object shape the JS layer expects.** Everything you call on `db` still runs through better-sqlite3's own JS code; only the C++ underneath has been swapped for wasm.

It's wired in via better-sqlite3's documented `nativeBinding` option ([source](node_modules/better-sqlite3/lib/database.js#L36-L43), L36, L55). No monkey-patching, no module-resolution tricks, no fork. better-sqlite3 explicitly supports being handed a custom addon object.

### What this means in practice

The consumer-facing API is **identical** to vanilla better-sqlite3:

```js
const Database = require('better-sqlite3');
const { createAddon } = require('better-sqlite3-wasm-override');

// The only difference vs. normal better-sqlite3 usage: pass `nativeBinding`.
const nativeBinding = await createAddon();
const db = new Database(':memory:', { nativeBinding });

// From here, everything is normal better-sqlite3.
db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)');
const insert = db.prepare('INSERT INTO users (name) VALUES (?)');
insert.run('alice');
insert.run('bob');

const all = db.prepare('SELECT * FROM users').all();
// → [{ id: 1, name: 'alice' }, { id: 2, name: 'bob' }]

// Transactions, pragmas, prepared statements, named params, BigInt, FTS5,
// JSON1, RTree — all of it works identically.
const tx = db.transaction((names) => {
  for (const n of names) insert.run(n);
});
tx(['carol', 'dave']);
```

Existing code that imports `better-sqlite3` doesn't change shape. Drizzle, Kysely, `connect-better-sqlite3`, anything sitting on better-sqlite3 — they all keep working, because the API surface they see is exactly the better-sqlite3 they already know.

### What this is *not*

- **Not a faster SQLite.** wasm SQLite is roughly 2–4× slower than the native binary on typical workloads. The point isn't speed; it's portability.
- **Not a new query API.** No new methods, no extra features, no "improved" anything. If you're looking for a different sqlite library, this isn't it — try [`sql.js`](https://github.com/sql-js/sql.js) or [`@sqlite.org/sqlite-wasm`](https://www.npmjs.com/package/@sqlite.org/sqlite-wasm), which have their own APIs.
- **Not a fork of better-sqlite3.** We never modify `node_modules/better-sqlite3/`. The package on npm stays as-is.
- **Not a polyfill.** It doesn't activate automatically — you opt in by passing `nativeBinding` to the `Database` constructor.

---

## When you'd use this

1. **Browserpod / browser-based Node.** You want to run an npm package that uses better-sqlite3 (an ORM-backed app, a session store, a job queue) inside a browser-hosted Node runtime where loading a `.node` binary is impossible. The override replaces the binary; everything else runs unchanged.
2. **Sandboxed CI/test environments** that disallow native modules. Same story.
3. **Edge runtimes / WASM-only deployments** where you want better-sqlite3's API but can't ship the native binary.

If your environment can load `.node` files (regular Node on Linux/macOS/Windows), **use vanilla better-sqlite3** — it's faster and battle-tested. This package exists for environments where the native binary doesn't work.

---

## How it works (internals)

```text
┌─────────────────────────────────────────────────────────┐
│  Your code:  require('better-sqlite3')                  │
└──────────────────────────┬──────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────┐
│  better-sqlite3 JS layer (unmodified, from npm)         │
│  lib/database.js, lib/methods/{wrappers,transaction,    │
│  pragma,inspect}.js                                     │
│                                                         │
│  Asks for an `addon` object via:                        │
│    require('bindings')('better_sqlite3.node')   ← skip  │
│    OR                                                   │
│    options.nativeBinding                        ← USE   │
└──────────────────────────┬──────────────────────────────┘
                           │  options.nativeBinding
┌──────────────────────────▼──────────────────────────────┐
│  This package: src/addon.js                             │
│  Returns { Database, Statement, setErrorConstructor }   │
│  shaped exactly like the C++ addon's exports.           │
│  Database/Statement methods marshal args into the wasm  │
│  C API and unmarshal results back into JS values.       │
└──────────────────────────┬──────────────────────────────┘
                           │  C API calls
┌──────────────────────────▼──────────────────────────────┐
│  src/wasm.js — instantiates dist/sqlite3.wasm,          │
│  provides string/buffer marshaling helpers, owns        │
│  the WebAssembly.Memory.                                │
└──────────────────────────┬──────────────────────────────┘
                           │  imports (env.*)
┌──────────────────────────▼──────────────────────────────┐
│  dist/sqlite3.wasm  (≈1.4 MB)                           │
│  - SQLite 3.46.1 amalgamation compiled to wasm32        │
│  - native/shim.c provides libc primitives + the "js"    │
│    VFS, which forwards every I/O call back out to JS    │
│    via env.js_file_open / read / write / etc.           │
└──────────────────────────┬──────────────────────────────┘
                           │  file I/O
┌──────────────────────────▼──────────────────────────────┐
│  Host (your code or the default):                       │
│  createMemoryHost()   — JS-Map-backed, no persistence   │
│  createNodeFsHost()   — node fs syscalls (persists in   │
│                          the surrounding filesystem)    │
│  custom host          — anything implementing the       │
│                          file-API protocol              │
└─────────────────────────────────────────────────────────┘
```

The wasm side has **zero hidden dependencies**: it imports memory plus 11 functions you control (`js_file_open`, `js_file_close`, `js_file_read`, `js_file_write`, `js_file_truncate`, `js_file_sync`, `js_file_size`, `js_file_access`, `js_file_delete`, `js_random`, `js_now_ms`). That's the entire wasm/host boundary.

---

## Persistence

By default, files live in an in-memory `Map` (`createMemoryHost()` in [src/wasm.js](src/wasm.js)). When the process exits, the DB is gone.

For a real DB file on disk (or on a browserpod-mounted ext2 filesystem, or any node-fs-like backend), pass `createNodeFsHost()`:

```js
const { createAddon, createNodeFsHost } = require('better-sqlite3-wasm-override');

const nativeBinding = await createAddon({
  host: createNodeFsHost({ baseDir: '/home/user' }),
});
const db = new Database('app.db', { nativeBinding });
// Reads/writes go through node's fs.openSync/readSync/writeSync/etc.
// The DB lives at /home/user/app.db and survives process restarts.
```

For a custom backend (OPFS, IndexedDB, S3-backed file shim, whatever) pass your own `host`:

```js
const nativeBinding = await createAddon({
  host: {
    open(name, flags)         { /* return fd >= 0, or -1 on failure */ },
    close(fd)                 { /* return 0 or -1 */ },
    read(fd, dst, n, off)     { /* dst is a Uint8Array view into wasm linear
                                   memory; fill it; return bytes read */ },
    write(fd, src, n, off)    { /* src is a Uint8Array view; persist it; 0/-1 */ },
    truncate(fd, size)        { /* 0/-1 */ },
    sync(fd)                  { /* 0/-1 */ },
    fileSize(fd)              { /* return BigInt size, or -1n */ },
    access(name, flags)       { /* 1 if exists, 0 otherwise */ },
    delete(name)              { /* 0/-1 */ },
  },
});
```

See [`createMemoryHost`](src/wasm.js) and [`createNodeFsHost`](src/wasm.js) for reference implementations.

---

## What's not implemented

A small number of better-sqlite3 APIs are stubbed and throw immediately (with a clear error) rather than silently misbehaving:

| API | Why stubbed |
| --- | --- |
| `db.function(name, fn)` | User-defined SQL functions need to route SQLite's C callback into JS. Implementable; not in v1. |
| `db.aggregate(name, opts)` | Same callback-routing problem as `function`. |
| `db.table(name, factory)` | Virtual tables; same problem, larger surface. |
| `db.backup(destination)` | Async by nature in better-sqlite3; sync emulation needs extra wasm exports. |
| `db.serialize()` | Needs `sqlite3_serialize` exported from wasm. Small fix; not in v1. |
| `db.loadExtension(...)` | SQLite is compiled with `SQLITE_OMIT_LOAD_EXTENSION` — wasm has no dynamic linker. |

Everything else from better-sqlite3 works as-is, including:

- Full statement API: `prepare`, `run`, `get`, `all`, `iterate`, `pluck`, `expand`, `raw`, `bind`, `safeIntegers`, `columns`, `busy`, `reader`, `readonly`, `source`, `database`
- Transactions: `db.transaction()`, plus `.deferred`, `.immediate`, `.exclusive`, rollback-on-throw, nested savepoints
- `db.exec`, `db.pragma`, `db.close`, `db.defaultSafeIntegers`, `db.unsafeMode`
- Named parameters (`:name`, `@name`, `$name`)
- BigInt for INTEGER columns (via `safeIntegers()`)
- Buffer/Uint8Array for BLOB
- Error mapping to `SqliteError` with `SQLITE_*` codes
- `SqliteError`, `db.inTransaction`, `db.open`, `db.readonly`, `db.memory`, `db.name`

---

## Build / install

**Prerequisites.** A wasm-capable LLVM. On macOS, current Homebrew ships clang and wasm-ld in *two* formulae:

```sh
brew install llvm lld
```

(`llvm` provides `clang`, which has a `wasm32` target; `lld` provides `wasm-ld`, the linker.)

On Linux, a recent distro-provided `clang` + `lld` should work.

**Build the package.**

```sh
npm install            # installs better-sqlite3 (we use its JS layer)
npm run fetch:sqlite   # downloads + extracts the SQLite amalgamation (~3.5 MB)
npm run build:wasm     # compiles dist/sqlite3.wasm
npm test               # exercises better-sqlite3's JS layer against the wasm
```

Or in one shot:

```sh
npm run build && npm test
```

A successful build produces `dist/sqlite3.wasm` (about 1.4 MB). This is the only artifact you need to ship along with `src/`.

---

## SQLite build configuration

Compiled from the official [SQLite amalgamation](https://www.sqlite.org/amalgamation.html), pinned in [`scripts/fetch-sqlite.js`](scripts/fetch-sqlite.js). Current version: **3.46.1**.

Compile flags (see [`scripts/build-wasm.js`](scripts/build-wasm.js)):

| Flag | Effect |
| --- | --- |
| `--target=wasm32 -nostdlib -nostdinc` | Freestanding wasm32. No emscripten, no system libc. |
| `-O3 -flto -ffunction-sections -fdata-sections` | Optimized; unused symbols stripped at link. |
| `SQLITE_OS_OTHER=1` | Skip SQLite's bundled VFS code; we register our own JS-backed VFS in `native/shim.c`. |
| `SQLITE_THREADSAFE=0` | Single-threaded. |
| `SQLITE_OMIT_LOAD_EXTENSION` | No `sqlite3_load_extension` — wasm has no dynamic linker. |
| `SQLITE_OMIT_DEPRECATED`, `SQLITE_OMIT_SHARED_CACHE`, `SQLITE_OMIT_DECLTYPE`, `SQLITE_OMIT_PROGRESS_CALLBACK`, `SQLITE_USE_ALLOCA`, `SQLITE_OMIT_AUTOINIT`, `SQLITE_DEFAULT_MEMSTATUS=0`, `SQLITE_DQS=0` | Trim unused features for size. |
| `SQLITE_ENABLE_FTS5` | Full-text search. |
| `SQLITE_ENABLE_JSON1` | JSON SQL functions. |
| `SQLITE_ENABLE_RTREE` | R*Tree spatial index. |
| `SQLITE_ENABLE_MATH_FUNCTIONS` | `sin`, `cos`, `log`, `pow`, etc. |
| `LONGDOUBLE_TYPE=double` | wasm32's `long double` is 128-bit binary128, which would require linking compiler-rt softfloat helpers. Disabling avoids a chunk of dependency surface. Loses precision *only* for SQL functions that internally widen to long double; for normal queries against REAL columns this is invisible. |

Wasm linear memory starts at 2 MB (32 pages) and grows on demand up to 512 MB. Override via `createAddon({ initialPages, maxPages })`.

---

## Layout

```text
WBSQL3/
  package.json              # name, scripts, only runtime dep is better-sqlite3
  README.md                 # this file
  scripts/
    fetch-sqlite.js         # downloads pinned SQLite amalgamation
    build-wasm.js           # compiles dist/sqlite3.wasm with clang + wasm-ld
  native/
    shim.c                  # libc primitives (memcpy, malloc, math, etc.)
                            # + the "js" VFS that forwards I/O to JS imports
                            # + softfloat helpers (__extenddftf2, __trunctfdf2 …)
    include/                # minimal stub headers (stdio.h, stdlib.h, math.h, …)
                            # supplied because we build with -nostdinc
  src/
    index.js                # public entry: createAddon, createMemoryHost,
                            #               createNodeFsHost
    wasm.js                 # WebAssembly instantiation, memory management,
                            # string/buffer marshaling, default hosts
    addon.js                # Builds the object better-sqlite3 expects via
                            # `nativeBinding`. Defines Database, Statement.
  vendor/sqlite/            # SQLite amalgamation source (gitignored)
  dist/sqlite3.wasm         # compiled artifact (~1.4 MB)
  test/
    smoke.js                # exercises better-sqlite3's JS layer through
                            # this package end-to-end
```

---

## Verifying it works

The included smoke test runs better-sqlite3's real JS layer against the wasm backend and covers:

- `exec` / `prepare` / `run` / `get` / `all` / `iterate`
- `pluck`, `raw`, named parameters
- Transactions (commit + rollback-on-throw)
- `pragma`
- Error mapping to `SqliteError` with `SQLITE_*` codes
- BigInt via `safeIntegers()`

```sh
npm test
```

Expected output: `OK — smoke test passed.`

For real-world integration testing — proving the package runs inside a target environment like browserpod, surviving process restarts via host-backed persistence — see the sibling [`bp-test/`](../bp-test/) directory.
