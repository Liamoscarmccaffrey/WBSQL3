// addon.js — builds the object that better-sqlite3 expects via `nativeBinding`.
//
// better-sqlite3/lib/database.js does:
//
//   addon.setErrorConstructor(SqliteError);
//   const db = new addon.Database(filename, filenameGiven, anonymous, readonly,
//                                 fileMustExist, timeout, verbose, buffer);
//
// and then calls db.prepare / db.exec / db.close etc. Statement objects come
// out of db.prepare and have .run / .get / .all / .iterate / .bind / .pluck /
// .expand / .raw / .safeIntegers / .columns / .busy.

'use strict';
const W = require('./wasm');

// SQLite error code names — minimum set better-sqlite3 surfaces.
const CODE_NAMES = {
  1: 'SQLITE_ERROR', 2: 'SQLITE_INTERNAL', 3: 'SQLITE_PERM', 4: 'SQLITE_ABORT',
  5: 'SQLITE_BUSY', 6: 'SQLITE_LOCKED', 7: 'SQLITE_NOMEM', 8: 'SQLITE_READONLY',
  9: 'SQLITE_INTERRUPT', 10: 'SQLITE_IOERR', 11: 'SQLITE_CORRUPT', 12: 'SQLITE_NOTFOUND',
  13: 'SQLITE_FULL', 14: 'SQLITE_CANTOPEN', 15: 'SQLITE_PROTOCOL', 16: 'SQLITE_EMPTY',
  17: 'SQLITE_SCHEMA', 18: 'SQLITE_TOOBIG', 19: 'SQLITE_CONSTRAINT', 20: 'SQLITE_MISMATCH',
  21: 'SQLITE_MISUSE', 22: 'SQLITE_NOLFS', 23: 'SQLITE_AUTH', 25: 'SQLITE_RANGE',
  26: 'SQLITE_NOTADB',
};

function errorName(code) {
  if (CODE_NAMES[code]) return CODE_NAMES[code];
  // Extended codes have form (base | (sub << 8)). Mask back to base.
  const base = code & 0xff;
  return CODE_NAMES[base] || 'SQLITE_ERROR';
}

function makeAddon(api) {
  let SqliteError = class extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'SqliteError';
      this.code = code;
    }
  };

  function throwDbError(dbHandle) {
    const code = api.extended_errcode(dbHandle);
    const msg = api.errmsg(dbHandle) || 'unknown error';
    throw new SqliteError(msg, errorName(code));
  }

  // --- Statement -----------------------------------------------------------
  function Statement(dbHandle, stmtHandle, source, db, pragmaMode) {
    this._db = dbHandle;
    this._stmt = stmtHandle;
    this._source = source;
    this._database = db;
    this._pragmaMode = pragmaMode;
    this._pluck = false;
    this._expand = false;
    this._raw = false;
    this._safeIntegers = db._defaultSafeIntegers || false;
    this._returnsData = api.column_count(stmtHandle) > 0;
  }
  Object.defineProperty(Statement.prototype, 'busy', {
    get() { return !!api.stmt_busy(this._stmt); },
  });
  Object.defineProperty(Statement.prototype, 'reader', {
    get() { return this._returnsData; },
  });
  Object.defineProperty(Statement.prototype, 'readonly', {
    get() { return !!api.stmt_readonly(this._stmt); },
  });
  Object.defineProperty(Statement.prototype, 'source', {
    get() { return this._source; },
  });
  Object.defineProperty(Statement.prototype, 'database', {
    get() { return this._database._owner; },
  });

  Statement.prototype.pluck = function (toggle = true) { this._pluck = !!toggle; return this; };
  Statement.prototype.expand = function (toggle = true) { this._expand = !!toggle; return this; };
  Statement.prototype.raw = function (toggle = true) { this._raw = !!toggle; return this; };
  Statement.prototype.safeIntegers = function (toggle = true) { this._safeIntegers = !!toggle; return this; };

  Statement.prototype.columns = function () {
    const n = api.column_count(this._stmt);
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = {
        name:     api.column_name(this._stmt, i),
        column:   api.column_origin_name(this._stmt, i),
        table:    api.column_table_name(this._stmt, i),
        database: api.column_database_name(this._stmt, i),
        type:     api.column_decltype(this._stmt, i),
      };
    }
    return out;
  };

  Statement.prototype.bind = function (...args) {
    bindArgs(this._stmt, args, this._db);
    return this;
  };

  Statement.prototype.run = function (...args) {
    if (this._returnsData) {
      throw new TypeError('This statement returns data. Use get(), all(), or iterate() instead.');
    }
    api.reset(this._stmt);
    api.clear_bindings(this._stmt);
    bindArgs(this._stmt, args, this._db);
    const rc = api.step(this._stmt);
    if (rc !== W.SQLITE_DONE && rc !== W.SQLITE_ROW) throwDbError(this._db);
    const out = { changes: api.changes(this._db), lastInsertRowid: rowidVal(api.last_insert_rowid(this._db), this._safeIntegers) };
    api.reset(this._stmt);
    return out;
  };

  Statement.prototype.get = function (...args) {
    api.reset(this._stmt);
    api.clear_bindings(this._stmt);
    bindArgs(this._stmt, args, this._db);
    const rc = api.step(this._stmt);
    let result;
    if (rc === W.SQLITE_ROW) {
      result = readRow(this);
    } else if (rc === W.SQLITE_DONE) {
      result = undefined;
    } else {
      throwDbError(this._db);
    }
    api.reset(this._stmt);
    return result;
  };

  Statement.prototype.all = function (...args) {
    api.reset(this._stmt);
    api.clear_bindings(this._stmt);
    bindArgs(this._stmt, args, this._db);
    const out = [];
    for (;;) {
      const rc = api.step(this._stmt);
      if (rc === W.SQLITE_ROW) out.push(readRow(this));
      else if (rc === W.SQLITE_DONE) break;
      else throwDbError(this._db);
    }
    api.reset(this._stmt);
    return out;
  };

  Statement.prototype.iterate = function (...args) {
    api.reset(this._stmt);
    api.clear_bindings(this._stmt);
    bindArgs(this._stmt, args, this._db);
    const self = this;
    let done = false;
    return {
      next() {
        if (done) return { value: undefined, done: true };
        const rc = api.step(self._stmt);
        if (rc === W.SQLITE_ROW) return { value: readRow(self), done: false };
        if (rc === W.SQLITE_DONE) { done = true; api.reset(self._stmt); return { value: undefined, done: true }; }
        throwDbError(self._db);
      },
      return() { done = true; api.reset(self._stmt); return { value: undefined, done: true }; },
      [Symbol.iterator]() { return this; },
    };
  };

  function rowidVal(big, safeInts) {
    return safeInts ? big : Number(big);
  }

  function readRow(stmt) {
    const n = api.column_count(stmt._stmt);
    if (stmt._raw) {
      const row = new Array(n);
      for (let i = 0; i < n; i++) row[i] = readCol(stmt, i);
      return row;
    }
    if (stmt._pluck) return readCol(stmt, 0);
    const obj = {};
    for (let i = 0; i < n; i++) {
      const name = api.column_name(stmt._stmt, i);
      const val = readCol(stmt, i);
      if (stmt._expand) {
        const table = api.column_table_name(stmt._stmt, i) || '$';
        if (!obj[table]) obj[table] = {};
        obj[table][name] = val;
      } else {
        obj[name] = val;
      }
    }
    return obj;
  }

  function readCol(stmt, i) {
    const t = api.column_type(stmt._stmt, i);
    switch (t) {
      case W.SQLITE_INTEGER: {
        const v = api.column_int64(stmt._stmt, i);
        if (stmt._safeIntegers) return v;
        // Convert if it fits in Number safely; otherwise keep BigInt.
        if (v >= -9007199254740992n && v <= 9007199254740992n) return Number(v);
        return v;
      }
      case W.SQLITE_FLOAT: return api.column_double(stmt._stmt, i);
      case W.SQLITE_TEXT:  return api.column_text(stmt._stmt, i);
      case W.SQLITE_BLOB:  return Buffer.from(api.column_blob(stmt._stmt, i));
      case W.SQLITE_NULL:  return null;
      default: return null;
    }
  }

  function bindArgs(stmtHandle, args, dbHandle) {
    let positional = 1;
    const n = api.bind_parameter_count(stmtHandle);
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Buffer.isBuffer(args[0]) && !ArrayBuffer.isView(args[0]) && !Array.isArray(args[0])) {
      // Named-parameter object form.
      const obj = args[0];
      for (const key of Object.keys(obj)) {
        let idx = api.bind_parameter_index(stmtHandle, ':' + key);
        if (!idx) idx = api.bind_parameter_index(stmtHandle, '@' + key);
        if (!idx) idx = api.bind_parameter_index(stmtHandle, '$' + key);
        if (!idx) throw new RangeError(`Named parameter ":${key}" does not exist`);
        bindOne(stmtHandle, idx, obj[key]);
      }
      return;
    }
    const flat = flattenArgs(args);
    if (flat.length > n) throw new RangeError(`Too many parameter values were supplied (got ${flat.length}, expected at most ${n})`);
    for (const v of flat) bindOne(stmtHandle, positional++, v);
  }

  function flattenArgs(args) {
    const out = [];
    for (const a of args) {
      if (Array.isArray(a)) out.push(...a);
      else out.push(a);
    }
    return out;
  }

  function bindOne(stmtHandle, idx, v) {
    if (v == null) { api.bind_null(stmtHandle, idx); return; }
    if (typeof v === 'number') {
      if (Number.isInteger(v) && v >= -9007199254740992 && v <= 9007199254740992) api.bind_int64(stmtHandle, idx, BigInt(v));
      else api.bind_double(stmtHandle, idx, v);
      return;
    }
    if (typeof v === 'bigint')  { api.bind_int64(stmtHandle, idx, v); return; }
    if (typeof v === 'string')  { api.bind_text(stmtHandle, idx, v); return; }
    if (typeof v === 'boolean') { api.bind_int64(stmtHandle, idx, v ? 1n : 0n); return; }
    if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
      api.bind_blob(stmtHandle, idx, v instanceof Uint8Array ? v : new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      return;
    }
    throw new TypeError(`SQLite3 cannot bind value of type ${typeof v}`);
  }

  // --- Database ------------------------------------------------------------
  function Database(filename, filenameGiven, anonymous, readonly, mustExist, timeout, verbose, buffer) {
    if (buffer && buffer.length > 0) {
      throw new Error('Loading a database from a buffer is not supported by this wasm override.');
    }
    let flags;
    if (anonymous) {
      flags = W.SQLITE_OPEN_READWRITE | W.SQLITE_OPEN_CREATE | W.SQLITE_OPEN_MEMORY;
    } else if (readonly) {
      flags = W.SQLITE_OPEN_READONLY;
    } else if (mustExist) {
      flags = W.SQLITE_OPEN_READWRITE;
    } else {
      flags = W.SQLITE_OPEN_READWRITE | W.SQLITE_OPEN_CREATE;
    }
    if (filename.startsWith('file:')) flags |= W.SQLITE_OPEN_URI;

    const { rc, db } = api.open_v2(anonymous ? ':memory:' : filename, flags);
    if (rc !== W.SQLITE_OK || !db) {
      const msg = db ? api.errmsg(db) : 'unable to open database';
      if (db) api.close_v2(db);
      throw new SqliteError(msg, errorName(rc));
    }
    api.busy_timeout(db, timeout);

    this._handle = db;
    this._open = true;
    this._verbose = verbose || null;
    this._defaultSafeIntegers = false;
    this._unsafe = false;
    this._owner = null; // set later by the JS wrapper
    this._name = filenameGiven;
    this._memory = !!anonymous;
    this._readonly = !!readonly;
  }

  Object.defineProperty(Database.prototype, 'open',          { get() { return this._open; } });
  Object.defineProperty(Database.prototype, 'inTransaction', { get() { return !api.get_autocommit(this._handle); } });
  Object.defineProperty(Database.prototype, 'name',          { get() { return this._name; } });
  Object.defineProperty(Database.prototype, 'memory',        { get() { return this._memory; } });
  Object.defineProperty(Database.prototype, 'readonly',      { get() { return this._readonly; } });

  Database.prototype.prepare = function (sql, owner, pragmaMode) {
    if (!this._open) throw new TypeError('The database connection is not open');
    this._owner = owner;
    if (this._verbose) try { this._verbose(sql); } catch {}
    const { rc, stmt, tail } = api.prepare_v3(this._handle, sql, 0);
    if (rc !== W.SQLITE_OK || !stmt) {
      throwDbError(this._handle);
    }
    if (tail && tail.trim()) {
      // better-sqlite3 disallows multi-statement prepare.
      api.finalize(stmt);
      throw new SqliteError('Cannot prepare statement containing multiple SQL statements', 'SQLITE_ERROR');
    }
    return new Statement(this._handle, stmt, sql, this, !!pragmaMode);
  };

  Database.prototype.exec = function (sql) {
    if (!this._open) throw new TypeError('The database connection is not open');
    if (this._verbose) try { this._verbose(sql); } catch {}
    const rc = api.exec(this._handle, sql);
    if (rc !== W.SQLITE_OK) throwDbError(this._handle);
  };

  Database.prototype.close = function () {
    if (!this._open) return;
    api.close_v2(this._handle);
    this._open = false;
  };

  Database.prototype.defaultSafeIntegers = function (toggle = true) {
    this._defaultSafeIntegers = !!toggle;
  };
  Database.prototype.unsafeMode = function (toggle = true) {
    this._unsafe = !!toggle;
  };
  Database.prototype.loadExtension = function () {
    throw new Error('loadExtension is not supported in the wasm override (built with SQLITE_OMIT_LOAD_EXTENSION).');
  };
  // Stubs better-sqlite3 prototypes call into; throw helpfully rather than silently.
  Database.prototype.backup    = function () { throw new Error('Database#backup is not supported by the wasm override.'); };
  Database.prototype.serialize = function () { throw new Error('Database#serialize is not supported by the wasm override.'); };
  Database.prototype.function  = function () { throw new Error('Custom SQL functions are not supported by the wasm override.'); };
  Database.prototype.aggregate = function () { throw new Error('Custom SQL aggregates are not supported by the wasm override.'); };
  Database.prototype.table     = function () { throw new Error('Virtual tables are not supported by the wasm override.'); };

  return {
    Database,
    Statement,
    setErrorConstructor(ctor) { SqliteError = ctor; },
    isInitialized: false,
  };
}

module.exports = { makeAddon };
