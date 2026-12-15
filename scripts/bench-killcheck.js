import { ensureDatabases, openReadOnly } from '../src/db.js';
import { QUERY_PACKS } from '../src/queries.js';
import { baselineResult, verifyCandidate } from '../src/verify.js';
import { timeSql, speedup, slowBaselineTiming, SPEEDUP_BASIS, MATCH_BASIS } from '../src/timing.js';
import { mkdirSync, writeFileSync } from 'node:fs';

// Kill-check benchmark: oracle reference vs slow pack on hidden seed.
// "Matched" = rows matched on hidden-seed test data, not proven equivalence.
// Speedup = SQL execution only (oracle has no generation latency).
// Slow side over 2s: ONE baseline sample, flagged singleSampleBaseline:true
// with slowCvPct:null (never 0). Otherwise median-of-3. Reference: median-of-7.
const { hidden } = ensureDatabases(process.env.DATA_DIR || 'data');
const db = openReadOnly(hidden.file || 'data/hidden.db');
const out = [];
for (const p of QUERY_PACKS) {
  const t0 = performance.now();
  const b = baselineResult(db, p);
  const firstMs = performance.now() - t0;
  const v = verifyCandidate(db, { sql: p.referenceSql, pack: p, baseline: b });
  const slow = slowBaselineTiming(db, p.slowSql, { firstMs, rowCount: b.rowCount });
  const ref = v.status === 'correct' ? timeSql(db, v.sql) : null;
  const sqlExecutionSpeedup = ref ? speedup(slow.medianMs, ref.medianMs) : null;
  const row = {
    pack: p.id, heldOut: p.heldOut, rows: b.rowCount, status: v.status,
    matchedOnTestData: v.status === 'correct',
    slowMs: slow.medianMs, slowRuns: slow.runs, slowCvPct: slow.cvPct,
    singleSampleBaseline: slow.singleSampleBaseline,
    refMs: ref?.medianMs ?? null, refCvPct: ref?.cvPct ?? null,
    speedup: sqlExecutionSpeedup, sqlExecutionSpeedup,
  };
  out.push(row); console.log(JSON.stringify(row));
}
mkdirSync('benchmarks', { recursive: true });
writeFileSync('benchmarks/killcheck-2026-12-15.json',
  JSON.stringify({
    at: new Date().toISOString(), seed: 'hidden', rowsTotal: 250000,
    speedupBasis: SPEEDUP_BASIS, matchBasis: MATCH_BASIS,
    singleSampleBaselinePacks: out.filter((r) => r.singleSampleBaseline).map((r) => r.pack),
    packs: out,
  }, null, 2));
const ok = out.filter((r) => r.status === 'correct');
console.log(`SUMMARY matchedOnTestData=${ok.length}/${out.length} sqlExecutionSpeedup>=3x=${ok.filter((r) => r.sqlExecutionSpeedup >= 3).length} singleSampleBaseline=${out.filter((r) => r.singleSampleBaseline).length} maxRefCv=${Math.max(...ok.map((r) => r.refCvPct))}%`);
