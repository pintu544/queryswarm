import { openReadOnly, closeDatabase } from './db.js';
import { runGuardedQuery, explainQuery, canonicalRows, fingerprintRows, guardSql, QueryExecutionError } from './verify.js';
import { timeSql } from './timing.js';

// Runs ONE SQL statement (or timing loop / schema read) in a child process
// so the parent can SIGKILL a runaway recursive CTE. A worker thread is
// NOT enough: terminate() cannot interrupt a thread stuck inside native
// SQLite, and the stuck thread keeps burning CPU. A child process can
// always be killed.
const { dbFile, sql, mode, maxRows, timingOptions, ordered } = JSON.parse(process.argv[2]);
let db;
try {
  db = openReadOnly(dbFile);
  if (typeof db.enableDefensive === 'function') db.enableDefensive(true);
  let result;
  if (mode === 'schema') {
    const rows = db.prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 50",
    ).all();
    result = {
      tables: rows.map((r) => ({
        type: r.type, name: r.name,
        sql: typeof r.sql === 'string' ? r.sql.slice(0, 2000) : null,
      })),
    };
  } else if (mode === 'validate') {
    // EXPLAIN parses and plans without executing: syntax errors, unknown
    // tables/columns and bad references surface here as QUERY_ERROR.
    const guarded = guardSql(sql).sql;
    try {
      const statement = db.prepare(`EXPLAIN QUERY PLAN ${guarded}`);
      statement.all();
      result = { valid: true, sql: guarded };
    } catch (error) {
      throw new QueryExecutionError(`invalid SQL: ${error.message}`, error);
    }
  } else if (mode === 'time') {
    result = timeSql(db, sql, timingOptions || {});
  } else {
    const t0 = performance.now();
    const run = runGuardedQuery(db, sql, { maxRows });
    const ms = performance.now() - t0;
    let explain = null;
    try { explain = explainQuery(db, run.sql); } catch { explain = null; }
    // Full rows stay in the child; parent gets canonical form + fingerprint
    // + preview. Keeps IPC small and avoids Blob/BigInt serialization issues.
    result = {
      sql: run.sql, columns: run.columns, rowCount: run.rowCount,
      canonical: canonicalRows(run.rows, { ordered: Boolean(ordered) }),
      fingerprint: fingerprintRows(run.rows, { ordered: Boolean(ordered) }),
      preview: run.rows.slice(0, 3).map((row) => row.map((v) =>
        v instanceof Uint8Array ? `0x${Buffer.from(v).toString('hex')}`
          : typeof v === 'bigint' ? v.toString() : v)),
      ms: Math.round(ms * 1000) / 1000, explain,
    };
  }
  process.stdout.write(JSON.stringify({ ok: true, result }));
} catch (error) {
  process.stdout.write(JSON.stringify({
    ok: false,
    error: { message: error.message, code: error.code ?? 'QUERY_ERROR', name: error.name },
  }));
} finally {
  if (db) closeDatabase(db);
}
