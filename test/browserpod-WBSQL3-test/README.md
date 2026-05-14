# bp-test

Boots a real browserpod instance in a browser tab, stages the WBSQL3 wasm override into the pod's guest filesystem, runs `node smoke.js` inside the guest, and reports pass/fail.

This is *not* a unit test of WBSQL3 — it's the integration test that proves the override actually loads and runs under browserpod's WebAssembly polyfill, ext2 filesystem, and node guest.

## Run it

Prerequisite: WBSQL3 has been built (`cd ../WBSQL3 && npm install && npm run build`), so `dist/sqlite3.wasm` exists.

```sh
npm install        # installs browserpod
npm run stage      # copies WBSQL3 artifacts into ./public/wbsql3/
npm run serve      # serves on http://localhost:8127
```

Open `http://localhost:8127/`, paste a browserpod API key, pick a storage key.

The page exposes three buttons:

1. **Smoke (in-memory)** — boots a pod, stages files, runs `smoke.js` (`new Database(':memory:', { nativeBinding })`, a couple of inserts, asserts). Proves the wasm runs end-to-end inside browserpod.
2. **Persist: write** — boots a pod, runs `write.js` which uses `createNodeFsHost({ baseDir: '/home/user' })` so SQLite's file I/O hits the pod's real ext2. Opens `/home/user/wbsql3-data.db`, inserts a `marker` row with a fresh token, closes.
3. **Persist: read back** — boots a *new* pod with the same `storageKey` (same overlay), runs `read.js` which opens the same DB path and asserts the marker is still there.

Step 3 only passes if (a) `createNodeFsHost` correctly proxies SQLite I/O to node's `fs`, (b) node's writes to `/home/user/*.db` land on the pod's ext2 user overlay, and (c) the overlay persists across pod boots via browserpod's OPFS/IDB store keyed by `storageKey`.

## Why it serves on a custom port with COOP/COEP headers

browserpod uses SharedArrayBuffer for its sync RPC. Browsers only expose `SharedArrayBuffer` on cross-origin-isolated pages, which requires:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

`scripts/serve.js` sets both.

## What gets staged

See `scripts/stage.js`. In short: the wasm override (`src/`, `dist/sqlite3.wasm`), the upstream better-sqlite3 pure-JS layer (`lib/`), and the `bindings` shim it `require`s. Plus a tiny generated `smoke.js` that calls `createAddon()` and runs a few queries.
