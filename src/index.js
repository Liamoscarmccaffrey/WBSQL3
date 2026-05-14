// index.js — public entry point.
//
// Usage:
//
//   const Database = require('better-sqlite3');
//   const { createAddon } = require('better-sqlite3-wasm-override');
//
//   const nativeBinding = await createAddon();
//   const db = new Database(':memory:', { nativeBinding });
//   db.prepare('SELECT ? AS x').get(42); // { x: 42 }
//
// `createAddon(options?)` returns a thenable that resolves to the object
// better-sqlite3 expects via its `nativeBinding` option.
//
// Options:
//   wasmPath:     path to sqlite3.wasm (defaults to dist/sqlite3.wasm)
//   host:         host object implementing the file API (see src/wasm.js).
//                 Defaults to an in-memory store.
//   initialPages: wasm initial memory pages (default 32 = 2 MB)
//   maxPages:     wasm max memory pages (default 8192 = 512 MB)

'use strict';
const { loadWasm, createMemoryHost, createNodeFsHost } = require('./wasm');
const { makeAddon } = require('./addon');

async function createAddon(options = {}) {
  const api = await loadWasm(options);
  return makeAddon(api);
}

module.exports = { createAddon, createMemoryHost, createNodeFsHost };
