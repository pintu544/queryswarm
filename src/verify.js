import { createHash } from 'node:crypto';

export const DEFAULT_ROW_CAP = 50_000;
export const DEFAULT_MAX_SQL_BYTES = 20_000;

export class UnsafeSqlError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnsafeSqlError';
    this.code = 'UNSAFE_SQL';
  }
}

export class RowCapError extends Error {
  constructor(limit) {
    super(`result exceeded the ${limit}-row cap`);
    this.name = 'RowCapError';
    this.code = 'ROW_CAP';
  }
}

export class QueryExecutionError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = 'QueryExecutionError';
    this.code = 'QUERY_ERROR';
  }
}

const FORBIDDEN_KEYWORDS = new Set([
  'insert',
  'update',
  'delete',
  'drop',
  'alter',
  'create',
  'attach',
  'detach',
  'pragma',
  'vacuum',
  'reindex',
  'replace',
  'trigger',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'analyze',
  'load_extension',
  'writefile',
  'readfile',
]);

function stripQuotedLiterals(sql) {
  return sql.replace(/'(?:''|[^'])*'/g, "''").replace(/"(?:""|[^"])*"/g, '""');
}

export function extractSql(text, { maxBytes = DEFAULT_MAX_SQL_BYTES } = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new UnsafeSqlError('the model returned no SQL text');
  }
  let sql = text.trim();
  sql = sql.replace(/^```(?:sql|sqlite)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = sql.search(/\b(?:SELECT|WITH)\b/i);
  if (start < 0) throw new UnsafeSqlError('no SELECT or WITH statement found');
  sql = sql.slice(start).trim();
  // A single trailing semicolon is removed for convenience. Anything else is rejected.
  sql = sql.replace(/;\s*$/, '').trim();
  if (Buffer.byteLength(sql, 'utf8') > maxBytes) {
    throw new UnsafeSqlError(`SQL exceeds the ${maxBytes}-byte limit`);
  }
  return sql;
}

/**
 * SELECT/WITH only. No comments, no semicolons, no DDL/DML/PRAGMA/ATTACH.
 * The read-only connection and SQLite authorizer enforce the same rule below
 * the string check.
 */
export function guardSql(rawSql) {
  const sql = extractSql(rawSql);
  if (sql.includes(';')) throw new UnsafeSqlError('multiple statements are not allowed');
  if (sql.includes('--') || sql.includes('/*') || sql.includes('*/')) {
    throw new UnsafeSqlError('SQL comments are not allowed');
  }
  const scrubbed = stripQuotedLiterals(sql).toLowerCase();
  if (!/^(select|with)\b/.test(scrubbed)) {
    throw new UnsafeSqlError('only SELECT or WITH queries are allowed');
  }
  if (!/\bselect\b/.test(scrubbed)) throw new UnsafeSqlError('the statement must contain SELECT');
  if (/\bsqlite_[a-z0-9_]*\b/.test(scrubbed)) {
    throw new UnsafeSqlError('sqlite_* internals are not allowed');
  }
  for (const word of scrubbed.match(/[a-z_][a-z0-9_]*/g) ?? []) {
    if (FORBIDDEN_KEYWORDS.has(word)) {
      throw new UnsafeSqlError(`forbidden keyword or function: ${word}`);
    }
  }
  return { sql };
}

function normalizeValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'number' && Object.is(value, -0)) return 0;
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString('hex')}`;
  if (typeof value === 'bigint') return value.toString();
  return value;
}

export function canonicalRows(rows, { ordered = false } = {}) {
  const lines = rows.map((row) => JSON.stringify(row.map(normalizeValue)));
  if (!ordered) lines.sort();
  return lines.join('\n');
}

export function fingerprintRows(rows, options) {
  return createHash('sha256').update(canonicalRows(rows, options)).digest('hex').slice(0, 16);
}

export function explainQuery(db, sql) {
  const statement = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
  return statement.all().map((row) => ({
    id: row.id,
    parent: row.parent,
    detail: row.detail,
  }));
}

export function runGuardedQuery(db, rawSql, { maxRows = DEFAULT_ROW_CAP, guard = true } = {}) {
  const sql = guard ? guardSql(rawSql).sql : rawSql;
  let statement;
  try {
    statement = db.prepare(sql);
    statement.setReturnArrays(true);
    const columns = statement.columns().map((column) => column.name);
    const rows = [];
    for (const row of statement.iterate()) {
      if (rows.length >= maxRows) throw new RowCapError(maxRows);
      rows.push(row);
    }
    return { sql, columns, rows, rowCount: rows.length };
  } catch (error) {
    if (error instanceof RowCapError || error instanceof UnsafeSqlError) throw error;
    throw new QueryExecutionError(error.message, error);
  }
}

export function baselineResult(db, pack, { maxRows = DEFAULT_ROW_CAP } = {}) {
  const result = runGuardedQuery(db, pack.slowSql, { maxRows, guard: false });
  const canonical = canonicalRows(result.rows, { ordered: pack.ordered });
  return {
    ...result,
    canonical,
    fingerprint: fingerprintRows(result.rows, { ordered: pack.ordered }),
    explain: explainQuery(db, result.sql),
  };
}

/**
 * Runs a candidate on a read-only hidden-seed database and compares its full
 * result multiset (or exact sequence for ORDER BY packs) with the baseline.
 */
export function verifyCandidate(db, { sql, pack, baseline, maxRows = DEFAULT_ROW_CAP }) {
  let guarded;
  try {
    guarded = guardSql(sql);
  } catch (error) {
    return {
      status: 'rejected',
      reason: error.message,
      code: error.code ?? 'UNSAFE_SQL',
      sql: null,
    };
  }

  let result;
  try {
    result = runGuardedQuery(db, guarded.sql, { maxRows, guard: false });
  } catch (error) {
    return {
      status: error instanceof RowCapError ? 'row_cap' : 'error',
      reason: error.message,
      code: error.code ?? 'QUERY_ERROR',
      sql: guarded.sql,
    };
  }

  const canonical = canonicalRows(result.rows, { ordered: pack.ordered });
  const rowsMatch = canonical === baseline.canonical;
  return {
    status: rowsMatch ? 'correct' : 'wrong_rows',
    reason: rowsMatch ? null : 'result rows differ from the baseline',
    sql: guarded.sql,
    columns: result.columns,
    rowCount: result.rowCount,
    fingerprint: fingerprintRows(result.rows, { ordered: pack.ordered }),
    preview: result.rows.slice(0, 3),
    explain: rowsMatch ? explainQuery(db, guarded.sql) : null,
  };
}
