import { performance } from 'node:perf_hooks';

export const DEFAULT_RUNS = 7;

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function coefficientOfVariation(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (mean === 0) return 0;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return (Math.sqrt(variance) / mean) * 100;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function execute(statement) {
  const start = performance.now();
  let rows = 0;
  for (const _row of statement.iterate()) rows += 1;
  return { ms: performance.now() - start, rows };
}

/**
 * Median of seven samples after warmup. Fast queries are batched into ~15ms
 * samples so the median is not dominated by timer jitter; each sample is still
 * divided by its execution count, so the reported number is per execution.
 */
export function timeSql(db, sql, { runs = DEFAULT_RUNS, warmup = 2, targetSampleMs = 15, maxReps = 40 } = {}) {
  const statement = db.prepare(sql);
  statement.setReturnArrays(true);

  for (let i = 0; i < warmup; i += 1) execute(statement);

  const probe = execute(statement);
  const reps = Math.max(1, Math.min(maxReps, Math.ceil(targetSampleMs / Math.max(probe.ms, 0.01))));
  const samples = [];
  let rowCount = probe.rows;

  for (let run = 0; run < runs; run += 1) {
    const start = performance.now();
    for (let rep = 0; rep < reps; rep += 1) rowCount = execute(statement).rows;
    samples.push((performance.now() - start) / reps);
  }

  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return {
    medianMs: round(median(samples)),
    meanMs: round(mean),
    minMs: round(Math.min(...samples)),
    maxMs: round(Math.max(...samples)),
    cvPct: round(coefficientOfVariation(samples)),
    runs,
    warmup,
    reps,
    rowCount,
    samplesMs: samples.map(round),
    method: `median of ${runs} samples after ${warmup} warmup runs; fast queries batched to ~${targetSampleMs}ms per sample`,
  };
}

export function speedup(baselineMs, candidateMs) {
  if (!Number.isFinite(baselineMs) || !Number.isFinite(candidateMs) || candidateMs <= 0) return null;
  return Math.round((baselineMs / candidateMs) * 100) / 100;
}
