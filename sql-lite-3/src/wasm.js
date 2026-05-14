// wasm.js — instantiates dist/sqlite3.wasm and exposes the C API as a JS object.
'use strict';
const fs = require('fs');
const path = require('path');

// SQLite open flags (sqlite3.h).
const SQLITE_OPEN_READONLY    = 0x00000001;
const SQLITE_OPEN_READWRITE   = 0x00000002;
const SQLITE_OPEN_CREATE      = 0x00000004;
const SQLITE_OPEN_URI         = 0x00000040;
const SQLITE_OPEN_MEMORY      = 0x00000080;
const SQLITE_OPEN_FULLMUTEX   = 0x00010000;

// Return codes.
const SQLITE_OK   = 0;
const SQLITE_ROW  = 100;
const SQLITE_DONE = 101;

// Column type codes.
const SQLITE_INTEGER = 1;
const SQLITE_FLOAT   = 2;
const SQLITE_TEXT    = 3;
const SQLITE_BLOB    = 4;
const SQLITE_NULL    = 5;

// Destructor markers for bind_text / bind_blob.
const SQLITE_TRANSIENT = -1;

// Resolve the wasm file. By default look in dist/ relative to this module.
function resolveWasmPath() {
  const env = process.env.BSQL3_WASM_PATH;
  if (env) return env;
  return path.join(__dirname, '..', 'dist', 'sqlite3.wasm');
}

// Host backed by node's fs module — SQLite reads/writes hit a real path on
// the host filesystem. Inside a browserpod guest, the guest's ext2 is the
// host filesystem from node's perspective, so writes persist across pod
// restarts (the overlay is stored in OPFS or IDB).
//
// Options:
//   baseDir: prefix prepended to every non-absolute filename SQLite asks for.
//            Defaults to '/home/user'. Pass '/' to use SQLite's filenames
//            verbatim.
function createNodeFsHost({ baseDir = '/home/user' } = {}) {
  // SQLite open flags we care about (mirror src/wasm.js constants).
  const SQLITE_OPEN_READONLY  = 0x01;
  const SQLITE_OPEN_READWRITE = 0x02;
  const SQLITE_OPEN_CREATE    = 0x04;
  // POSIX flag bits (node maps these onto its platform under the hood).
  const O_RDONLY = 0, O_RDWR = 2, O_CREAT = 64;

  function resolve(name) {
    if (!name) return null;                          // anonymous temp file
    if (name.startsWith('/')) return name;
    return baseDir.replace(/\/$/, '') + '/' + name;
  }

  return {
    open(name, flags) {
      try {
        if (!name) {
          // Anonymous temp file: open a unique path under baseDir + unlink-on-close.
          const tmp = `${baseDir.replace(/\/$/, '')}/.sqlite-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          const fd = fs.openSync(tmp, 'w+');
          // Stash the temp path on the fd for cleanup at close.
          tempPaths.set(fd, tmp);
          return fd;
        }
        const p = resolve(name);
        let f = O_RDONLY;
        if (flags & SQLITE_OPEN_READWRITE) f = O_RDWR;
        if (flags & SQLITE_OPEN_CREATE)    f |= O_CREAT;
        return fs.openSync(p, f, 0o644);
      } catch { return -1; }
    },
    close(fd) {
      try {
        fs.closeSync(fd);
        const tmp = tempPaths.get(fd);
        if (tmp) { try { fs.unlinkSync(tmp); } catch {} tempPaths.delete(fd); }
        return 0;
      } catch { return -1; }
    },
    read(fd, dst, n, off) {
      try { return fs.readSync(fd, dst, 0, n, off); }
      catch { return -1; }
    },
    write(fd, src, n, off) {
      try {
        let written = 0;
        while (written < n) {
          const k = fs.writeSync(fd, src, written, n - written, off + written);
          if (k <= 0) return -1;
          written += k;
        }
        return 0;
      } catch { return -1; }
    },
    truncate(fd, size) {
      try { fs.ftruncateSync(fd, Number(size)); return 0; }
      catch { return -1; }
    },
    sync(fd) {
      try { fs.fsyncSync(fd); return 0; }
      catch { return -1; }
    },
    fileSize(fd) {
      try { return BigInt(fs.fstatSync(fd).size); }
      catch { return -1n; }
    },
    access(name) {
      try { fs.accessSync(resolve(name)); return 1; }
      catch { return 0; }
    },
    delete(name) {
      try { fs.unlinkSync(resolve(name)); return 0; }
      catch { return -1; }
    },
  };
}
const tempPaths = new Map();

// Default host-side file table. The host (or a custom loader) can swap this
// out for one backed by OPFS, a host filesystem, etc. The default
// keeps everything in memory.
function createMemoryHost() {
  const files = new Map(); // name -> { data: Uint8Array, size: number }
  let nextFd = 1;
  const open = new Map(); // fd -> { name, ref: { data, size } }

  function getOrCreate(name) {
    let f = files.get(name);
    if (!f) { f = { data: new Uint8Array(0), size: 0 }; files.set(name, f); }
    return f;
  }
  function grow(f, atLeast) {
    if (f.data.length >= atLeast) return;
    let cap = f.data.length || 4096;
    while (cap < atLeast) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(f.data);
    f.data = next;
  }

  return {
    open(name, flags) {
      if (!name) {                              // anonymous temp file
        const ref = { data: new Uint8Array(0), size: 0 };
        const fd = nextFd++;
        open.set(fd, { name: null, ref });
        return fd;
      }
      const ref = getOrCreate(name);
      const fd = nextFd++;
      open.set(fd, { name, ref });
      return fd;
    },
    close(fd) { return open.delete(fd) ? 0 : -1; },
    read(fd, dst, n, off) {
      const e = open.get(fd); if (!e) return -1;
      const avail = Math.max(0, e.ref.size - off);
      const k = Math.min(n, avail);
      if (k > 0) dst.set(e.ref.data.subarray(off, off + k));
      return k;
    },
    write(fd, src, n, off) {
      const e = open.get(fd); if (!e) return -1;
      grow(e.ref, off + n);
      e.ref.data.set(src.subarray(0, n), off);
      if (off + n > e.ref.size) e.ref.size = off + n;
      return 0;
    },
    truncate(fd, size) {
      const e = open.get(fd); if (!e) return -1;
      e.ref.size = Number(size);
      return 0;
    },
    sync(fd)     { return open.has(fd) ? 0 : -1; },
    fileSize(fd) { const e = open.get(fd); return e ? BigInt(e.ref.size) : -1n; },
    access(name) { return files.has(name) ? 1 : 0; },
    delete(name) { files.delete(name); return 0; },
    files, // exposed for serialize/backup helpers
  };
}

async function loadWasm({ wasmPath = resolveWasmPath(), host = createMemoryHost(), initialPages = 32, maxPages = 8192 } = {}) {
  const bytes = fs.readFileSync(wasmPath);
  const memory = new WebAssembly.Memory({ initial: initialPages, maximum: maxPages });

  // String helpers — need `instance` so we late-bind.
  let HEAP8, HEAPU8, HEAP32;
  function refreshHeap() {
    HEAP8  = new Int8Array(memory.buffer);
    HEAPU8 = new Uint8Array(memory.buffer);
    HEAP32 = new Int32Array(memory.buffer);
  }
  refreshHeap();

  function readCString(ptr, maxLen) {
    if (!ptr) return null;
    const buf = HEAPU8;
    if (memory.buffer !== buf.buffer) refreshHeap();
    const end = maxLen != null ? ptr + maxLen : HEAPU8.length;
    let p = ptr;
    while (p < end && HEAPU8[p] !== 0) p++;
    return new TextDecoder('utf-8').decode(HEAPU8.subarray(ptr, p));
  }
  function readString(ptr, len) {
    if (!ptr) return null;
    if (memory.buffer !== HEAPU8.buffer) refreshHeap();
    return new TextDecoder('utf-8').decode(HEAPU8.subarray(ptr, ptr + len));
  }
  function readBytes(ptr, len) {
    if (!ptr) return new Uint8Array(0);
    if (memory.buffer !== HEAPU8.buffer) refreshHeap();
    return HEAPU8.slice(ptr, ptr + len);
  }

  const imports = {
    env: {
      memory,
      js_log(level, msg, len) { /* swallow by default */ void level; void msg; void len; },
      js_now_ms() { return Date.now(); },
      js_random(buf, n) {
        if (memory.buffer !== HEAPU8.buffer) refreshHeap();
        crypto.getRandomValues(HEAPU8.subarray(buf, buf + n));
      },
      js_file_open(pathPtr, len, flags) {
        const name = len > 0 ? readString(pathPtr, len) : null;
        return host.open(name, flags);
      },
      js_file_close(fd) { return host.close(fd); },
      js_file_read(fd, buf, n, off) {
        if (memory.buffer !== HEAPU8.buffer) refreshHeap();
        return host.read(fd, HEAPU8.subarray(buf, buf + n), n, Number(off));
      },
      js_file_write(fd, buf, n, off) {
        if (memory.buffer !== HEAPU8.buffer) refreshHeap();
        return host.write(fd, HEAPU8.subarray(buf, buf + n), n, Number(off));
      },
      js_file_truncate(fd, size) { return host.truncate(fd, size); },
      js_file_sync(fd) { return host.sync(fd); },
      js_file_size(fd) { return host.fileSize(fd); },
      js_file_access(pathPtr, len, flags) {
        const name = readString(pathPtr, len);
        return host.access(name, flags);
      },
      js_file_delete(pathPtr, len) {
        const name = readString(pathPtr, len);
        return host.delete(name);
      },
    },
  };

  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const exp = instance.exports;
  refreshHeap();

  // Wasm exports return i64 as BigInt under standard bindings. Wrap convenience.
  const x = {
    memory,
    HEAPU8, HEAP32,
    readCString, readString, readBytes,
    refreshHeap,

    malloc(n) { return exp.malloc(n); },
    free(p)   { return exp.free(p); },

    init: () => exp.sqlite3_initialize(),

    open_v2(name, flags) {
      const nameBuf = encodeCStr(name);
      const namePtr = exp.malloc(nameBuf.length);
      HEAPU8.set(nameBuf, namePtr);
      const ppDb = exp.malloc(4);
      const rc = exp.sqlite3_open_v2(namePtr, ppDb, flags, 0);
      const db = HEAP32[ppDb >> 2];
      exp.free(namePtr); exp.free(ppDb);
      return { rc, db };
    },
    close_v2: (db) => exp.sqlite3_close_v2(db),

    prepare_v3(db, sql, flags) {
      const buf = encodeUtf8(sql); // no trailing NUL needed; we pass length
      const sqlPtr = exp.malloc(buf.length + 1);
      HEAPU8.set(buf, sqlPtr); HEAPU8[sqlPtr + buf.length] = 0;
      const ppStmt = exp.malloc(4);
      const ppTail = exp.malloc(4);
      const rc = exp.sqlite3_prepare_v3(db, sqlPtr, buf.length + 1, flags, ppStmt, ppTail);
      const stmt = HEAP32[ppStmt >> 2];
      const tail = HEAP32[ppTail >> 2];
      const used = tail - sqlPtr;
      const tailStr = used < buf.length ? new TextDecoder().decode(buf.subarray(used)) : '';
      exp.free(sqlPtr); exp.free(ppStmt); exp.free(ppTail);
      return { rc, stmt, tail: tailStr };
    },
    finalize:   (s) => exp.sqlite3_finalize(s),
    step:       (s) => exp.sqlite3_step(s),
    reset:      (s) => exp.sqlite3_reset(s),
    clear_bindings: (s) => exp.sqlite3_clear_bindings(s),

    column_count: (s)    => exp.sqlite3_column_count(s),
    data_count:   (s)    => exp.sqlite3_data_count(s),
    column_type:  (s, i) => exp.sqlite3_column_type(s, i),
    column_int64: (s, i) => exp.sqlite3_column_int64(s, i),
    column_double:(s, i) => exp.sqlite3_column_double(s, i),
    column_text(s, i) {
      const ptr = exp.sqlite3_column_text(s, i);
      const n   = exp.sqlite3_column_bytes(s, i);
      return readString(ptr, n);
    },
    column_blob(s, i) {
      const ptr = exp.sqlite3_column_blob(s, i);
      const n   = exp.sqlite3_column_bytes(s, i);
      return readBytes(ptr, n);
    },
    column_name(s, i) { return readCString(exp.sqlite3_column_name(s, i)); },
    column_decltype(s, i) {
      const p = exp.sqlite3_column_decltype(s, i);
      return p ? readCString(p) : null;
    },
    column_database_name(s, i) { const p = exp.sqlite3_column_database_name(s, i); return p ? readCString(p) : null; },
    column_table_name(s, i)    { const p = exp.sqlite3_column_table_name(s, i);    return p ? readCString(p) : null; },
    column_origin_name(s, i)   { const p = exp.sqlite3_column_origin_name(s, i);   return p ? readCString(p) : null; },

    bind_parameter_count: (s)    => exp.sqlite3_bind_parameter_count(s),
    bind_parameter_index(s, name) {
      const buf = encodeCStr(name);
      const p = exp.malloc(buf.length);
      HEAPU8.set(buf, p);
      const idx = exp.sqlite3_bind_parameter_index(s, p);
      exp.free(p);
      return idx;
    },
    bind_int64:  (s, i, v) => exp.sqlite3_bind_int64(s, i, v),
    bind_double: (s, i, v) => exp.sqlite3_bind_double(s, i, v),
    bind_null:   (s, i)    => exp.sqlite3_bind_null(s, i),
    bind_text(s, i, str) {
      const buf = encodeUtf8(str);
      const p = exp.malloc(buf.length || 1);
      HEAPU8.set(buf, p);
      // SQLITE_TRANSIENT (-1) tells SQLite to copy; we free immediately.
      const rc = exp.sqlite3_bind_text(s, i, p, buf.length, SQLITE_TRANSIENT);
      exp.free(p);
      return rc;
    },
    bind_blob(s, i, bytes) {
      const p = exp.malloc(bytes.length || 1);
      HEAPU8.set(bytes, p);
      const rc = exp.sqlite3_bind_blob(s, i, p, bytes.length, SQLITE_TRANSIENT);
      exp.free(p);
      return rc;
    },

    exec(db, sql) {
      const buf = encodeCStr(sql);
      const p = exp.malloc(buf.length);
      HEAPU8.set(buf, p);
      const rc = exp.sqlite3_exec(db, p, 0, 0, 0);
      exp.free(p);
      return rc;
    },

    errmsg(db) { return readCString(exp.sqlite3_errmsg(db)); },
    errcode(db) { return exp.sqlite3_errcode(db); },
    extended_errcode(db) { return exp.sqlite3_extended_errcode(db); },
    changes(db) { return exp.sqlite3_changes(db); },
    last_insert_rowid(db) { return exp.sqlite3_last_insert_rowid(db); },
    busy_timeout(db, ms) { return exp.sqlite3_busy_timeout(db, ms); },
    get_autocommit(db) { return exp.sqlite3_get_autocommit(db); },
    db_readonly(db, name) {
      const buf = encodeCStr(name || 'main');
      const p = exp.malloc(buf.length);
      HEAPU8.set(buf, p);
      const r = exp.sqlite3_db_readonly(db, p);
      exp.free(p);
      return r;
    },
    libversion() { return readCString(exp.sqlite3_libversion()); },
    stmt_busy(s) { return exp.sqlite3_stmt_busy(s); },
    stmt_readonly(s) { return exp.sqlite3_stmt_readonly(s); },
    sql(s) { return readCString(exp.sqlite3_sql(s)); },
    expanded_sql(s) {
      const p = exp.sqlite3_expanded_sql(s);
      if (!p) return null;
      const out = readCString(p);
      exp.free(p);
      return out;
    },
  };

  // Run sqlite3_initialize once at instantiate time.
  x.init();
  return x;
}

function encodeUtf8(s) { return new TextEncoder().encode(s); }
function encodeCStr(s) {
  if (s == null) return new Uint8Array([0]);
  const enc = new TextEncoder().encode(s);
  const out = new Uint8Array(enc.length + 1);
  out.set(enc);
  return out;
}

module.exports = {
  loadWasm,
  createMemoryHost,
  createNodeFsHost,
  SQLITE_OK, SQLITE_ROW, SQLITE_DONE,
  SQLITE_INTEGER, SQLITE_FLOAT, SQLITE_TEXT, SQLITE_BLOB, SQLITE_NULL,
  SQLITE_OPEN_READONLY, SQLITE_OPEN_READWRITE, SQLITE_OPEN_CREATE,
  SQLITE_OPEN_URI, SQLITE_OPEN_MEMORY, SQLITE_OPEN_FULLMUTEX,
};
