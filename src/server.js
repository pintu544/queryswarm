import { createServer } from 'node:http';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ensureDatabases, openReadOnly, describeDatabase } from './db.js';
import { VISIBLE_PACKS, publicPack, getPack } from './queries.js';
import { RACERS, runRaceIsolated } from './race.js';
import { RateLimiter, clientIp } from './rate-limit.js';
import { readSchemaIsolated, validateQueryIsolated } from './executor.js';
import { guardSql } from './verify.js';
import {
  validateSqliteUpload, schemaHintFromTables, customPack,
  CUSTOM_MATCH_BASIS, CUSTOM_MATCH_SHORT, CUSTOM_DEMO_MATCH_SHORT, MAX_UPLOAD_BYTES,
} from './custom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = process.env.DATA_DIR || join(root, 'data');
const { hidden } = ensureDatabases(data);
const hiddenFile = hidden.file || join(data, 'hidden.db');
const healthDb = openReadOnly(hiddenFile);

// Hardening (env-tunable). Per-visitor + global caps replace the old
// "50 races total until restart" cap one visitor could exhaust for all.
const LIMITS = {
  perVisitorRaces: Number(process.env.RATE_LIMIT_RACES || 6),
  rateWindowMinutes: Number(process.env.RATE_LIMIT_WINDOW_MINUTES || 10),
  globalDailyRaces: Number(process.env.GLOBAL_DAILY_RACES || 200),
  baselineTimeoutMs: Number(process.env.BASELINE_TIMEOUT_MS || 20_000),
  candidateTimeoutMs: Number(process.env.CANDIDATE_TIMEOUT_MS || 10_000),
  maxUploadMb: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024),
};
const limiter = new RateLimiter({
  perVisitorLimit: LIMITS.perVisitorRaces,
  windowMs: LIMITS.rateWindowMinutes * 60_000,
  globalDailyLimit: LIMITS.globalDailyRaces,
});
let raceInFlight = false; // one race at a time: fair timing + CPU protection
const packBaselineCache = new Map();

const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Rate limit + concurrency gate shared by every race endpoint.
 *  Returns the counted visitor IP (for quota refund) or null if rejected. */
function gate(req, res) {
  if (raceInFlight) {
    send(res, 429, { error: 'a race is already running, retry in a few seconds' }, { 'Retry-After': '5' });
    return null;
  }
  const ip = clientIp(req);
  const verdict = limiter.check(ip);
  if (!verdict.ok) {
    send(res, 429, { error: verdict.reason }, { 'Retry-After': String(verdict.retryAfterSec) });
    return null;
  }
  raceInFlight = true;
  return ip;
}

async function packRace(packId, racers) {
  const pack = getPack(packId);
  if (!pack || pack.heldOut) throw Object.assign(new Error('unknown pack'), { status: 404 });
  const result = await runRaceIsolated({
    pack: { ...pack },
    dbFile: hiddenFile,
    racers,
    baselineTimeoutMs: LIMITS.baselineTimeoutMs,
    candidateTimeoutMs: LIMITS.candidateTimeoutMs,
    cachedBaseline: packBaselineCache.get(pack.id) || null,
  });
  packBaselineCache.set(pack.id, result._baselineCache);
  delete result._baselineCache;
  return result;
}

/**
 * Validate a custom race BEFORE the rate gate: guard, upload checks, and an
 * EXPLAIN preflight against the target database, so a syntax error (or
 * unknown table/column) is a 400 that burns no race quota. The prepared
 * upload temp file is owned by the caller and must be cleaned up.
 */
async function prepareCustom(body) {
  const sql = typeof body?.sql === 'string' ? body.sql : '';
  if (!sql.trim()) throw Object.assign(new Error('paste a SELECT query first'), { status: 400 });
  guardSql(sql); // UnsafeSqlError -> 400 in the outer handler
  let tmpFile = null;
  try {
    let dbFile = hiddenFile;
    let schemaHint = null;
    let uploaded = false;
    if (body.dbBase64) {
      const buffer = validateSqliteUpload(Buffer.from(String(body.dbBase64), 'base64'));
      tmpFile = join(tmpdir(), `queryswarm-upload-${randomUUID()}.db`);
      await writeFile(tmpFile, buffer, { mode: 0o600 });
      const schema = await readSchemaIsolated({ dbFile: tmpFile, timeoutMs: 5_000 });
      if (!schema.tables.length) {
        throw Object.assign(new Error('uploaded SQLite file has no tables'), { status: 400 });
      }
      dbFile = tmpFile;
      schemaHint = schemaHintFromTables(schema.tables);
      uploaded = true;
    }
    const pack = customPack({ sql, schemaHint, uploaded });
    try {
      await validateQueryIsolated({ dbFile, sql: pack.slowSql, timeoutMs: 5_000 });
    } catch (e) {
      if (e.code === 'QUERY_TIMEOUT') throw Object.assign(e, { status: 408 });
      // Syntax / unknown table / unknown column in the visitor's own SQL.
      throw Object.assign(e, { status: 400 });
    }
    return { pack, dbFile, tmpFile, uploaded };
  } catch (e) {
    if (tmpFile) await rm(tmpFile, { force: true }).catch(() => {});
    throw e;
  }
}

async function runPreparedCustom({ pack, dbFile, uploaded }) {
  let result;
  try {
    result = await runRaceIsolated({
      pack,
      dbFile,
      racers: RACERS,
      baselineTimeoutMs: LIMITS.baselineTimeoutMs,
      candidateTimeoutMs: LIMITS.candidateTimeoutMs,
      matchBasis: uploaded ? CUSTOM_MATCH_BASIS : undefined,
      matchBasisShort: uploaded ? CUSTOM_MATCH_SHORT : CUSTOM_DEMO_MATCH_SHORT,
    });
  } catch (e) {
    // Only the visitor's baseline query can throw here (candidate errors are
    // per-racer results): row cap / runtime SQL error is their input, a 400,
    // not a server 500. Timeouts stay 408 via the outer handler.
    if (e.code === 'QUERY_ERROR' || e.code === 'ROW_CAP') e.status = 400;
    throw e;
  }
  delete result._baselineCache;
  result.uploadedDatabase = uploaded;
  return result;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/health') {
      return send(res, 200, {
        ok: true, db: describeDatabase(healthDb),
        racesToday: limiter.globalCount, limits: LIMITS,
      });
    }
    if (url.pathname === '/api/packs') return send(res, 200, VISIBLE_PACKS.map(publicPack));

    if (url.pathname === '/api/race' || url.pathname === '/api/baseline') {
      const packId = url.searchParams.get('pack') || VISIBLE_PACKS[0].id;
      const known = getPack(packId);
      if (!known || known.heldOut) return send(res, 404, { error: 'unknown pack' });
      if (!gate(req, res)) return;
      try {
        const racers = url.pathname === '/api/baseline' ? [RACERS[0]] : RACERS;
        return send(res, 200, await packRace(packId, racers));
      } finally { raceInFlight = false; }
    }

    if (url.pathname === '/api/custom' && req.method === 'POST') {
      // ~10MB file => ~13.4MB base64; cap body at 15MB.
      const raw = await readBody(req, 15 * 1024 * 1024);
      let body;
      try { body = JSON.parse(raw.toString('utf8') || '{}'); }
      catch { return send(res, 400, { error: 'invalid JSON body' }); }
      // Full validation (guard + upload + EXPLAIN preflight) before the
      // rate gate, so invalid SQL is a 400 that burns no quota.
      let prep;
      try { prep = await prepareCustom(body); }
      catch (e) {
        const status = e.status || (e.code === 'UNSAFE_SQL' ? 400 : 500);
        return send(res, status, { error: e.message });
      }
      const ip = gate(req, res);
      if (!ip) {
        if (prep.tmpFile) await rm(prep.tmpFile, { force: true }).catch(() => {});
        return;
      }
      try {
        return send(res, 200, await runPreparedCustom(prep));
      } catch (e) {
        // Visitor-input failure after the gate (e.g. row cap): no model
        // calls were made, so refund the counted race.
        if (e.status === 400) limiter.refund(ip);
        throw e;
      } finally {
        raceInFlight = false;
        if (prep.tmpFile) await rm(prep.tmpFile, { force: true }).catch(() => {});
      }
    }

    const file = url.pathname === '/' ? 'index.html' : basename(url.pathname);
    if (!/^[\w.-]+$/.test(file)) return send(res, 404, { error: 'not found' });
    const body = await readFile(join(root, 'public', file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
    return res.end(body);
  } catch (e) {
    const status = e.status || (e.code === 'UNSAFE_SQL' ? 400
      : e.code === 'QUERY_TIMEOUT' ? 408 : 500);
    return send(res, status, { error: e.message });
  }
}).listen(process.env.PORT || 3000, () => console.log('QuerySwarm on', process.env.PORT || 3000));
