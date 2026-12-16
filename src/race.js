import { createHash } from 'node:crypto';
import { getPack, SCHEMA_HINT } from './queries.js';
import { baselineResult, verifyCandidate, extractSql, guardSql } from './verify.js';
import { timeSql, speedup, slowBaselineTiming, SPEEDUP_BASIS, MATCH_BASIS } from './timing.js';
import { runQueryIsolated, timeQueryIsolated } from './executor.js';

// Four strategies via the Fireworks Nexus router (`auto`).
// The router picks the served model; receipts/UI report servedModel per
// racer. Never claim named models for router races.
export const RACERS = [
  { id: 'join', model: 'auto', strategy: 'Prefer JOIN/GROUP BY rewrites, preserve NULL semantics exactly.' },
  { id: 'cte', model: 'auto', strategy: 'Prefer CTE/window rewrites, preserve duplicates and ties exactly.' },
  { id: 'exists', model: 'auto', strategy: 'Prefer EXISTS/range predicates over NOT IN/functions.' },
  { id: 'minimal', model: 'auto', strategy: 'Minimal edit, smallest change that removes the slow pattern.' },
];

export async function callModel(racer, pack, { fetchImpl = fetch, apiKey = process.env.FIREWORKS_API_KEY } = {}) {
  if (!apiKey) throw new Error('FIREWORKS_API_KEY not set');
  const t0 = performance.now();
  const r = await fetchImpl('https://api.fireworks.ai/inference/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      model: racer.model, temperature: 0.2, max_tokens: 4000, reasoning_effort: 'low',
      messages: [
        { role: 'system', content: 'Return ONLY one SQLite SELECT/WITH query, no markdown, no explanation. Preserve exact rows incl NULLs duplicates ties order/limit. No indexes DDL.' },
        { role: 'user', content: `${pack.schemaHint || SCHEMA_HINT}\nStrategy: ${racer.strategy}\nRewrite faster, identical rows:\n${pack.slowSql}` },
      ],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Fireworks ${r.status}: ${j.error?.message || 'error'}`);
  return {
    sql: extractSql(j.choices?.[0]?.message?.content || ''),
    // Generation latency only. It is never part of the SQL execution speedup.
    latencyMs: Math.round(performance.now() - t0),
    generationLatencyMs: Math.round(performance.now() - t0),
    usage: j.usage || null,
    servedModel: j.model || racer.model,
  };
}

// Baseline cache is per-database: the same pack on a different seed must
// never reuse another seed's baseline rows or timing.
const packCache = new WeakMap();
function packBaseline(hiddenDb, pack) {
  let byPack = packCache.get(hiddenDb);
  if (!byPack) { byPack = new Map(); packCache.set(hiddenDb, byPack); }
  const hit = byPack.get(pack.id);
  if (hit) return hit;
  const t0 = performance.now();
  const base = baselineResult(hiddenDb, pack);
  const firstMs = performance.now() - t0;
  const slowTiming = slowBaselineTiming(hiddenDb, pack.slowSql, { firstMs, rowCount: base.rowCount });
  const entry = { base, slowTiming };
  byPack.set(pack.id, entry);
  return entry;
}

export async function runRace({ packId, hiddenDb, racers = RACERS, call = callModel }) {
  const pack = getPack(packId);
  if (!pack) throw new Error('unknown pack');
  const { base, slowTiming } = packBaseline(hiddenDb, pack);
  const results = await Promise.all(racers.map(async (racer) => {
    try {
      const out = await call(racer, pack);
      const v = verifyCandidate(hiddenDb, { sql: out.sql, pack, baseline: base });
      const timing = v.status === 'correct' ? timeSql(hiddenDb, v.sql) : null;
      const sqlExecutionSpeedup = timing ? speedup(slowTiming.medianMs, timing.medianMs) : null;
      return {
        racer: racer.id, model: racer.model, servedModel: out.servedModel, strategy: racer.strategy,
        latencyMs: out.latencyMs, generationLatencyMs: out.generationLatencyMs ?? out.latencyMs,
        usage: out.usage, ...v,
        // status 'correct' means: rows matched on hidden-seed test data.
        matchedOnTestData: v.status === 'correct',
        timing,
        speedup: sqlExecutionSpeedup,
        sqlExecutionSpeedup,
        speedupBasis: SPEEDUP_BASIS,
        baselineSingleSample: slowTiming.singleSampleBaseline,
      };
    } catch (e) {
      return {
        racer: racer.id, model: racer.model, status: 'error', reason: e.message,
        matchedOnTestData: false, sqlExecutionSpeedup: null, speedup: null,
        baselineSingleSample: slowTiming.singleSampleBaseline,
      };
    }
  }));
  const matched = results.filter((r) => r.status === 'correct')
    .sort((a, b) => a.timing.medianMs - b.timing.medianMs);
  const models = [...new Set(results.map((r) => r.servedModel).filter(Boolean))];
  return {
    pack: pack.id, heldOut: pack.heldOut, rows: base.rowCount,
    baselineFingerprint: base.fingerprint, slowTiming,
    singleSampleBaseline: slowTiming.singleSampleBaseline,
    strategies: racers.length, route: 'nexus-router', requestedModel: 'auto', modelCount: models.length, models,
    speedupBasis: SPEEDUP_BASIS, matchBasis: MATCH_BASIS,
    explainBefore: base.explain,
    winner: (matched[0] && matched[0].speedup > 1) ? matched[0].racer : null,
    results,
    hash: createHash('sha256').update(JSON.stringify(results.map((r) => [r.racer, r.status, r.sql]))).digest('hex'),
    at: new Date().toISOString(),
  };
}

// One-strategy arm: RACERS[0] alone via router.
export async function runBaseline(opts) { return runRace({ ...opts, racers: [RACERS[0]] }); }

/**
 * Isolated race used by the live server for BOTH pack races and
 * user-pasted SELECT / uploaded-SQLite races. Every SQL execution runs in
 * a disposable worker thread with a hard timeout, so a runaway recursive
 * CTE is terminated instead of freezing the server. Candidates are
 * verified/timed sequentially so timing is not distorted by CPU contention.
 *
 * pack: { id, title, slowSql, ordered, heldOut?, custom?, schemaHint? }
 * matchBasis/matchBasisShort let custom races say honestly that rows were
 * matched on the visitor's own database (no hidden data exists there).
 */
export async function runRaceIsolated({
  pack, dbFile, racers = RACERS, call = callModel,
  baselineTimeoutMs = 20_000, candidateTimeoutMs = 10_000,
  cachedBaseline = null, matchBasis = MATCH_BASIS,
  matchBasisShort = 'rows matched on hidden-seed test data (not proof of equivalence)',
}) {
  let base; let slowTiming;
  if (cachedBaseline) {
    ({ base, slowTiming } = cachedBaseline);
  } else {
    const run = await runQueryIsolated({
      dbFile, sql: pack.slowSql, timeoutMs: baselineTimeoutMs, ordered: pack.ordered,
    });
    base = { ...run }; // canonical + fingerprint computed in the child
    if (run.ms > 2000) {
      slowTiming = {
        medianMs: run.ms, meanMs: run.ms, minMs: run.ms, maxMs: run.ms, cvPct: null,
        runs: 1, warmup: 0, reps: 1, rowCount: run.rowCount, samplesMs: [run.ms],
        singleSampleBaseline: true, baselineSamples: 1,
        method: 'ONE-SAMPLE baseline: single baseline execution (too slow to re-time); no CV',
      };
    } else {
      const timed = await timeQueryIsolated({
        dbFile, sql: pack.slowSql, timeoutMs: baselineTimeoutMs,
        timingOptions: { runs: 3, warmup: 1, adaptive: true },
      });
      slowTiming = { ...timed, singleSampleBaseline: timed.runs === 1, baselineSamples: timed.runs };
    }
  }

  // Model calls in parallel; SQL verification sequential (fair timing).
  const generated = await Promise.all(racers.map(async (racer) => {
    try { return { racer, out: await call(racer, pack) }; }
    catch (e) { return { racer, error: e }; }
  }));

  const results = [];
  for (const { racer, out, error } of generated) {
    if (error) {
      results.push({
        racer: racer.id, model: racer.model, status: 'error', reason: error.message,
        matchedOnTestData: false, sqlExecutionSpeedup: null, speedup: null,
        baselineSingleSample: slowTiming.singleSampleBaseline,
      });
      continue;
    }
    let v;
    try {
      const guarded = guardSql(out.sql).sql;
      const run = await runQueryIsolated({
        dbFile, sql: guarded, timeoutMs: candidateTimeoutMs, ordered: pack.ordered,
      });
      const rowsMatch = run.canonical === base.canonical;
      v = {
        status: rowsMatch ? 'correct' : 'wrong_rows',
        reason: rowsMatch ? null : 'result rows differ from the baseline',
        sql: guarded, columns: run.columns, rowCount: run.rowCount,
        fingerprint: run.fingerprint,
        preview: run.preview, explain: rowsMatch ? run.explain : null,
      };
    } catch (e) {
      v = {
        status: e.code === 'QUERY_TIMEOUT' ? 'timeout' : e.code === 'ROW_CAP' ? 'row_cap' : 'error',
        reason: e.message, code: e.code ?? 'QUERY_ERROR', sql: null,
      };
      try { v.sql = guardSql(out.sql).sql; } catch { /* keep null */ }
    }
    let timing = null;
    if (v.status === 'correct') {
      try {
        timing = await timeQueryIsolated({
          dbFile, sql: v.sql, timeoutMs: candidateTimeoutMs,
          timingOptions: { adaptive: true },
        });
      } catch (e) {
        v = { ...v, status: e.code === 'QUERY_TIMEOUT' ? 'timeout' : 'error', reason: e.message };
      }
    }
    const sqlExecutionSpeedup = timing ? speedup(slowTiming.medianMs, timing.medianMs) : null;
    results.push({
      racer: racer.id, model: racer.model, servedModel: out.servedModel, strategy: racer.strategy,
      latencyMs: out.latencyMs, generationLatencyMs: out.generationLatencyMs ?? out.latencyMs,
      usage: out.usage, ...v,
      matchedOnTestData: v.status === 'correct',
      timing, speedup: sqlExecutionSpeedup, sqlExecutionSpeedup,
      speedupBasis: SPEEDUP_BASIS,
      baselineSingleSample: slowTiming.singleSampleBaseline,
    });
  }

  const matched = results.filter((r) => r.status === 'correct' && r.timing)
    .sort((a, b) => a.timing.medianMs - b.timing.medianMs);
  const models = [...new Set(results.map((r) => r.servedModel).filter(Boolean))];
  return {
    pack: pack.id, title: pack.title, custom: Boolean(pack.custom),
    heldOut: Boolean(pack.heldOut), rows: base.rowCount,
    baselineFingerprint: base.fingerprint, slowTiming,
    singleSampleBaseline: slowTiming.singleSampleBaseline,
    strategies: racers.length, route: 'nexus-router', requestedModel: 'auto', modelCount: models.length, models,
    speedupBasis: SPEEDUP_BASIS, matchBasis, matchBasisShort,
    explainBefore: base.explain,
    winner: (matched[0] && matched[0].speedup > 1) ? matched[0].racer : null,
    results,
    hash: createHash('sha256').update(JSON.stringify(results.map((r) => [r.racer, r.status, r.sql]))).digest('hex'),
    at: new Date().toISOString(),
    // Returned for server-side pack baseline caching; stripped before send.
    _baselineCache: { base, slowTiming },
  };
}
