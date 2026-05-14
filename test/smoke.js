// test/smoke.js — exercise the wasm override through better-sqlite3's real
// JS layer (lib/database.js, transaction.js, pragma.js).
'use strict';
const assert = require('assert');
const Database = require('better-sqlite3');
const { createAddon } = require('..');

(async () => {
  const nativeBinding = await createAddon();
  const db = new Database(':memory:', { nativeBinding });

  // Basic exec + prepare + bind + get.
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL, raw BLOB)");
  const ins = db.prepare('INSERT INTO t (name, score, raw) VALUES (?, ?, ?)');
  const r1 = ins.run('alice', 1.5, Buffer.from([1, 2, 3]));
  assert.equal(r1.changes, 1);
  assert.equal(r1.lastInsertRowid, 1);

  ins.run('bob', 2.5, Buffer.from([4, 5]));
  ins.run('carol', 3.5, Buffer.from([]));

  const one = db.prepare('SELECT * FROM t WHERE name = ?').get('alice');
  assert.equal(one.id, 1);
  assert.equal(one.name, 'alice');
  assert.equal(one.score, 1.5);
  assert(Buffer.isBuffer(one.raw));
  assert.deepEqual([...one.raw], [1, 2, 3]);

  // all()
  const rows = db.prepare('SELECT name FROM t ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.name), ['alice', 'bob', 'carol']);

  // pluck
  const names = db.prepare('SELECT name FROM t ORDER BY id').pluck().all();
  assert.deepEqual(names, ['alice', 'bob', 'carol']);

  // raw
  const rawRow = db.prepare('SELECT id, name FROM t ORDER BY id LIMIT 1').raw().get();
  assert.deepEqual(rawRow, [1, 'alice']);

  // iterate
  const seen = [];
  for (const row of db.prepare('SELECT name FROM t ORDER BY id').iterate()) seen.push(row.name);
  assert.deepEqual(seen, ['alice', 'bob', 'carol']);

  // Named parameters
  const named = db.prepare('SELECT name FROM t WHERE id = :id').get({ id: 2 });
  assert.equal(named.name, 'bob');

  // Transactions (pure JS in better-sqlite3 — proves the rest is wired right).
  const tx = db.transaction((entries) => {
    for (const e of entries) ins.run(e.name, e.score, Buffer.alloc(0));
  });
  tx([{ name: 'dave', score: 4.5 }, { name: 'eve', score: 5.5 }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').pluck().get(), 5);

  // Transaction rollback on throw.
  try {
    db.transaction(() => { ins.run('frank', 6.5, null); throw new Error('nope'); })();
  } catch (e) {
    assert.equal(e.message, 'nope');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').pluck().get(), 5);

  // pragma
  const journalMode = db.pragma('journal_mode', { simple: true });
  assert.equal(typeof journalMode, 'string');

  // Error path: bad SQL should throw SqliteError with code.
  try {
    db.prepare('SELECT * FROM does_not_exist').get();
    assert.fail('expected an error');
  } catch (e) {
    assert.equal(e.name, 'SqliteError');
    assert(typeof e.code === 'string' && e.code.startsWith('SQLITE_'));
  }

  // BigInt via safeIntegers
  const big = db.prepare('SELECT 9223372036854775807 AS x').safeIntegers().get();
  assert.equal(typeof big.x, 'bigint');

  db.close();
  assert.equal(db.open, false);

  console.log('OK — smoke test passed.');
})().catch((e) => { console.error(e); process.exit(1); });
