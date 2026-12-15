import { baselineResult, verifyCandidate } from './verify.js';
import { timeSql, speedup, slowBaselineTiming, median, SPEEDUP_BASIS, MATCH_BASIS } from './timing.js';

/**
 * One-vs-four comparison + multi-seed winner check.
 *
 * Arms are independent model calls: the one-strategy arm's call is NOT
 * reused inside the four-strategy arm, so four is not a superset of one
 * and is not guaranteed to win a given trial. One trial per pack, so this
 * is descriptive, not a significance claim.
 *
 * "Matched" = rows matched the baseline on hidden-seed test data.
 * It is not a proof of equivalence on all data — the multi-seed check
 * below is the extra evidence, and it is still only test data.
 *
 * Speedup = SQL execution speedup only; generation latency is separate.
 */

export const TIE_BAND_PCT = 5;

export function summarizeArm(receipt, arm) {
  const results = receipt.results;
  const winner = results.find((r) => r.racer === receipt.winner) || null;
  const latencies = results.map((r) => r.generationLatencyMs ?? r.latencyMs).filter(Number.isFinite);
  const tokens = results.reduce((sum, r) => sum + (r.usage?.total_tokens || 0), 0);
  return {
    arm,
    strategies: receipt.strategies,
    modelCount: receipt.modelCount,
    models: receipt.models,
    calls: results.length,
    matchedOnTestData: results.filter((r) => r.status === 'correct').length,
    errors: results.filter((r) => r.status === 'error').length,
    winner: winner?.racer ?? null,
    winnerModel: winner?.model ?? null,
    winnerSql: winner?.sql ?? null,
    winnerSqlExecutionMedianMs: winner?.timing?.medianMs ?? null,
    winnerTimingCvPct: winner?.timing?.cvPct ?? null,
    winnerSqlExecutionSpeedup: winner?.sqlExecutionSpeedup ?? winner?.speedup ?? null,
    winnerGenerationLatencyMs: winner ? (winner.generationLatencyMs ?? winner.latencyMs ?? null) : null,
    // Four strategies run in parallel, so wall-clock generation is ~max,
    // while total model time is the sum. Both are reported; neither is
    // inside the SQL execution speedup.
    generationLatencyMaxMs: latencies.length ? Math.max(...latencies) : null,
    generationLatencySumMs: latencies.length ? latencies.reduce((a, b) => a + b, 0) : null,
    totalTokens: tokens || null,
    resultSqls: results.map((r) => r.sql?.replace(/\s+/g, ' ').trim() ?? null),
    slowSqlExecutionMedianMs: receipt.slowTiming.medianMs,
    singleSampleBaseline: receipt.singleSampleBaseline,
    baselineSamples: receipt.slowTiming.baselineSamples ?? receipt.slowTiming.runs,
  };
}

export function compareArms(one, four) {
  const a = one.winnerSqlExecutionSpeedup;
  const b = four.winnerSqlExecutionSpeedup;
  let outcome;
  if (a == null && b == null) outcome = 'neither';
  else if (a == null) outcome = 'four-only-winner';
  else if (b == null) outcome = 'one-only-winner';
  else if (Math.abs(b - a) / Math.max(a, b) * 100 <= TIE_BAND_PCT) outcome = 'tie';
  else outcome = b > a ? 'four-faster' : 'one-faster';
  const norm = (sql) => sql?.replace(/\s+/g, ' ').trim() ?? null;
  const identicalWinnerSql = Boolean(one.winnerSql && four.winnerSql
    && norm(one.winnerSql) === norm(four.winnerSql));
  const fourSqls = new Set((four.resultSqls || []).filter(Boolean));
  const sharedSqlCount = (one.resultSqls || []).filter((sql) => sql && fourSqls.has(sql)).length;
  return {
    outcome,
    identicalWinnerSql,
    sharedSqlCount,
    interpretation: identicalWinnerSql
      ? 'Both arms produced identical winner SQL: any speedup difference is timing noise / min-of-four selection, not rewrite quality.'
      : sharedSqlCount > 0
        ? 'The arms share identical SQL timed at different medians: treat speedup differences as timing noise unless they exceed that spread.'
        : null,
    tieBandPct: TIE_BAND_PCT,
    speedupRatioFourOverOne: (a != null && b != null)
      ? Math.round((b / a) * 1000) / 1000 : null,
  };
}

export function aggregateComparisons(packs) {
  const count = (fn) => packs.filter(fn).length;
  const med = (vals) => {
    const v = vals.filter(Number.isFinite);
    return v.length ? Math.round(median(v) * 100) / 100 : null;
  };
  return {
    packs: packs.length,
    oneArm: {
      calls: packs.reduce((s, p) => s + p.one.calls, 0),
      matchedOnTestData: packs.reduce((s, p) => s + p.one.matchedOnTestData, 0),
      packsWithWinner: count((p) => p.one.winner),
      medianWinnerSqlExecutionSpeedup: med(packs.map((p) => p.one.winnerSqlExecutionSpeedup)),
      medianGenerationLatencyMaxMs: med(packs.map((p) => p.one.generationLatencyMaxMs)),
    },
    fourArm: {
      calls: packs.reduce((s, p) => s + p.four.calls, 0),
      matchedOnTestData: packs.reduce((s, p) => s + p.four.matchedOnTestData, 0),
      packsWithWinner: count((p) => p.four.winner),
      medianWinnerSqlExecutionSpeedup: med(packs.map((p) => p.four.winnerSqlExecutionSpeedup)),
      medianGenerationLatencyMaxMs: med(packs.map((p) => p.four.generationLatencyMaxMs)),
      medianGenerationLatencySumMs: med(packs.map((p) => p.four.generationLatencySumMs)),
    },
    outcomes: {
      fourFaster: count((p) => p.comparison.outcome === 'four-faster'),
      fourOnlyWinner: count((p) => p.comparison.outcome === 'four-only-winner'),
      tie: count((p) => p.comparison.outcome === 'tie'),
      oneFaster: count((p) => p.comparison.outcome === 'one-faster'),
      oneOnlyWinner: count((p) => p.comparison.outcome === 'one-only-winner'),
      neither: count((p) => p.comparison.outcome === 'neither'),
    },
    singleSampleBaselinePacks: packs.filter((p) => p.one.singleSampleBaseline).map((p) => p.pack),
    speedupBasis: SPEEDUP_BASIS,
    matchBasis: MATCH_BASIS,
  };
}

/**
 * Re-check a winning rewrite on other seeds: rebuild the baseline from the
 * slow query on that seed's data, compare rows, and re-time SQL execution.
 * `entries` is [{ seed, seedFingerprint, db }] with db already open read-only.
 */
export function checkWinnerOnSeed({ pack, sql, seed, seedFingerprint, db }) {
  const t0 = performance.now();
  const base = baselineResult(db, pack);
  const firstMs = performance.now() - t0;
  const slowTiming = slowBaselineTiming(db, pack.slowSql, { firstMs, rowCount: base.rowCount });
  const v = verifyCandidate(db, { sql, pack, baseline: base });
  const timing = v.status === 'correct' ? timeSql(db, v.sql) : null;
  const sqlExecutionSpeedup = timing ? speedup(slowTiming.medianMs, timing.medianMs) : null;
  return {
    seed, seedFingerprint,
    rows: base.rowCount,
    baselineFingerprint: base.fingerprint,
    status: v.status,
    matchedOnTestData: v.status === 'correct',
    reason: v.reason ?? null,
    slowSqlExecutionMedianMs: slowTiming.medianMs,
    singleSampleBaseline: slowTiming.singleSampleBaseline,
    baselineSamples: slowTiming.baselineSamples,
    slowCvPct: slowTiming.cvPct,
    winnerSqlExecutionMedianMs: timing?.medianMs ?? null,
    winnerCvPct: timing?.cvPct ?? null,
    sqlExecutionSpeedup,
    stillFaster: sqlExecutionSpeedup != null && sqlExecutionSpeedup > 1,
  };
}

export function summarizeMultiSeed(checks) {
  // checks: [{ pack, arm, racer, perSeed: [...] }]
  const perSeed = checks.flatMap((c) => c.perSeed);
  return {
    winnersChecked: checks.length,
    seedChecks: perSeed.length,
    matchedOnAllSeeds: checks.filter((c) => c.perSeed.every((s) => s.matchedOnTestData)).length,
    matchedSeedChecks: perSeed.filter((s) => s.matchedOnTestData).length,
    stillFasterSeedChecks: perSeed.filter((s) => s.stillFaster).length,
    singleSampleBaselineSeedChecks: perSeed.filter((s) => s.singleSampleBaseline).length,
    note: 'Matching on extra seeds is stronger test evidence, still not a proof of equivalence on all data.',
  };
}
