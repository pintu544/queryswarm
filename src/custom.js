import { guardSql } from './verify.js';
import { SCHEMA_HINT } from './queries.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/** Validate an uploaded SQLite file buffer before it touches disk/worker. */
export function validateSqliteUpload(buffer, { maxBytes = MAX_UPLOAD_BYTES } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw Object.assign(new Error('uploaded file is empty'), { code: 'BAD_UPLOAD', status: 400 });
  }
  if (buffer.length > maxBytes) {
    throw Object.assign(
      new Error(`uploaded SQLite file exceeds the ${Math.round(maxBytes / 1024 / 1024)}MB limit`),
      { code: 'UPLOAD_TOO_LARGE', status: 413 },
    );
  }
  if (buffer.length < SQLITE_HEADER.length
    || !buffer.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
    throw Object.assign(
      new Error('uploaded file is not a SQLite database (bad header)'),
      { code: 'BAD_UPLOAD', status: 400 },
    );
  }
  return buffer;
}

/**
 * Build the schema hint sent to the models for an uploaded database.
 * Only DDL text is sent — never row data. Capped so a huge schema cannot
 * blow up the prompt.
 */
export function schemaHintFromTables(tables) {
  if (!tables?.length) return 'SQLite database with no tables found.';
  const ddl = tables.map((t) => t.sql || `${t.type} ${t.name}`).join(';\n').slice(0, 6000);
  return `SQLite. Schema of the visitor's uploaded database (DDL only, no row data):\n${ddl}\nNULLs and duplicate values may exist.`;
}

/** ORDER BY anywhere => compare exact sequence (stricter, safe). */
export function detectOrdered(sql) {
  return /\border\s+by\b/i.test(sql);
}

/**
 * Turn a pasted SELECT (+ optional uploaded-db schema) into a race pack.
 * Without an upload it runs against the demo hidden-seed database, so the
 * query must reference customers/orders/items.
 */
export function customPack({ sql, schemaHint = null, uploaded = false }) {
  const guarded = guardSql(sql).sql; // throws UnsafeSqlError on DDL/DML/etc.
  return {
    id: 'custom',
    title: uploaded ? 'Your SQL on your SQLite file' : 'Your SQL on the demo database',
    slowSql: guarded,
    ordered: detectOrdered(guarded),
    custom: true,
    heldOut: false,
    schemaHint: schemaHint || SCHEMA_HINT,
    uploaded,
  };
}

export const CUSTOM_MATCH_BASIS =
  'Rows matched the baseline on your uploaded database itself. There is no ' +
  'hidden data for a custom race, so this is weaker evidence than the demo ' +
  'packs — and still not a proof of equivalence on other data.';
export const CUSTOM_MATCH_SHORT =
  'rows matched on your uploaded database (no hidden data; not proof of equivalence)';
export const CUSTOM_DEMO_MATCH_SHORT =
  'rows matched on the demo hidden-seed test data (not proof of equivalence)';
