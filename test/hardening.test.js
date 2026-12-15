import test from 'node:test';
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baselineResult, verifyCandidate } from '../src/verify.js';
import { runQueryIsolated } from '../src/executor.js';
import { RateLimiter } from '../src/rate-limit.js';
import { validateSqliteUpload, customPack, detectOrdered } from '../src/custom.js';
import { runRaceIsolated } from '../src/race.js';

// Small hand-built DB where duplicates, NULLs and ties actually occur —
// the 12 demo packs never return duplicate rows, so correctness of the
// multiset/sequence comparison is proven here directly.
function fixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'qs-hard-'));
  const file = join(dir, 'fixture.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, grp TEXT, val INTEGER);
    INSERT INTO t VALUES
      (1,'a',10),(2,'a',10),(3,'a',10),(4,'b',10),(5,'b',NULL),
      (6,'b',NULL),(7,'c',20),(8,'c',20),(9,'c',5);`);
  db.close();
  return file;
}
import { openReadOnly } from '../src/db.js';

test('duplicates: DISTINCT-dropping rewrite rejected, duplicate-preserving accepted', () => {
  const db = openReadOnly(fixtureDb());
  const pack = { slowSql: 'SELECT grp, val FROM t', ordered: false };
  const base = baselineResult(db, pack);
  assert.equal(base.rowCount, 9);
  assert.equal(
    verifyCandidate(db, { sql: 'SELECT DISTINCT grp, val FROM t', pack, baseline: base }).status,
    'wrong_rows',
  );
  assert.equal(
    verifyCandidate(db, { sql: 'SELECT grp, val FROM t WHERE val IS NULL OR val IS NOT NULL', pack, baseline: base }).status,
    'correct',
  );
  // Same multiset, different order: correct when unordered.
  assert.equal(
    verifyCandidate(db, { sql: 'SELECT grp, val FROM t ORDER BY id DESC', pack, baseline: base }).status,
    'correct',
  );
  db.close();
});

test('ties: ORDER BY + LIMIT tie-break must match exactly', () => {
  const db = openReadOnly(fixtureDb());
  const pack = {
    slowSql: 'SELECT id, val FROM t WHERE val IS NOT NULL ORDER BY val DESC, id ASC LIMIT 4',
    ordered: true,
  };
  const base = baselineResult(db, pack);
  assert.deepEqual(base.rows.map((r) => r[0]), [7, 8, 1, 2]); // tie at val=10 broken by id
  assert.equal(
    verifyCandidate(db, { sql: pack.slowSql.replace('id ASC', 'id DESC'), pack, baseline: base }).status,
    'wrong_rows',
  );
  assert.equal(
    verifyCandidate(db, { sql: pack.slowSql, pack, baseline: base }).status,
    'correct',
  );
  db.close();
});

test('runaway recursive CTE is terminated by child-process timeout, next query works', async () => {
  const file = fixtureDb();
  await assert.rejects(
    runQueryIsolated({
      dbFile: file, timeoutMs: 400,
      sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c',
    }),
    (e) => e.code === 'QUERY_TIMEOUT',
  );
  const after = await runQueryIsolated({ dbFile: file, sql: 'SELECT COUNT(*) AS n FROM t', timeoutMs: 5000 });
  assert.equal(after.preview[0][0], 9);
});

test('rate limiter: per-visitor cap, window reset, global daily cap', () => {
  const limiter = new RateLimiter({ perVisitorLimit: 2, windowMs: 60_000, globalDailyLimit: 3 });
  const t0 = Date.UTC(2026, 11, 15, 10, 0, 0);
  assert.equal(limiter.check('1.1.1.1', t0).ok, true);
  assert.equal(limiter.check('1.1.1.1', t0).ok, true);
  const blocked = limiter.check('1.1.1.1', t0);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec > 0);
  assert.equal(limiter.check('2.2.2.2', t0).ok, true); // other visitor unaffected
  assert.equal(limiter.check('3.3.3.3', t0).ok, false); // global daily cap = 3
  assert.equal(limiter.check('1.1.1.1', t0 + 61_000).ok, false); // still global-capped same day
  assert.equal(limiter.check('1.1.1.1', t0 + 24 * 3600_000).ok, true); // next day resets
});

test('upload validation: header, size, custom pack guard + ordered detection', () => {
  assert.throws(() => validateSqliteUpload(Buffer.from('not a db')), /not a SQLite/);
  assert.throws(
    () => validateSqliteUpload(Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(100)]), { maxBytes: 50 }),
    /exceeds/,
  );
  assert.throws(() => customPack({ sql: 'DELETE FROM t' }), /SELECT|forbidden/);
  assert.equal(detectOrdered('SELECT * FROM t ORDER BY val'), true);
  assert.equal(detectOrdered('SELECT * FROM t'), false);
  assert.equal(customPack({ sql: 'SELECT grp FROM t' }).custom, true);
});

test('custom race on uploaded-style DB: wrong rewrite loses, matched wins', async () => {
  const file = fixtureDb();
  const pack = customPack({
    sql: 'SELECT grp, COUNT(*) AS n FROM t GROUP BY grp',
    schemaHint: 'SQLite t(id, grp, val)',
    uploaded: true,
  });
  const fakeCall = async (racer) => ({
    sql: racer.id === 'glm-join'
      ? 'SELECT grp, COUNT(*) AS n FROM t WHERE grp <> \'c\' GROUP BY grp' // wrong rows
      : 'SELECT grp, COUNT(id) AS n FROM t GROUP BY grp',
    latencyMs: 5, generationLatencyMs: 5, usage: null, servedModel: racer.model,
  });
  const result = await runRaceIsolated({
    pack, dbFile: file, call: fakeCall,
    matchBasisShort: 'rows matched on your uploaded database',
  });
  const wrong = result.results.find((r) => r.racer === 'glm-join');
  assert.equal(wrong.status, 'wrong_rows');
  assert.equal(wrong.matchedOnTestData, false);
  assert.ok(result.results.filter((r) => r.status === 'correct').length >= 3);
  assert.equal(result.custom, true);
});
