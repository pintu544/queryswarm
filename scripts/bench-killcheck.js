import { ensureDatabases, openReadOnly } from '../src/db.js';
import { QUERY_PACKS } from '../src/queries.js';
import { baselineResult, verifyCandidate } from '../src/verify.js';
import { timeSql, speedup } from '../src/timing.js';
import { mkdirSync, writeFileSync } from 'node:fs';

// Kill-check benchmark: oracle reference vs slow pack on hidden seed.
// Slow side: single timed baseline execution when >2s (re-timing would take
// minutes and adds no information), else median-of-3. Reference: median-of-7.
const { hidden } = ensureDatabases(process.env.DATA_DIR || 'data');
const db = openReadOnly(hidden.file || 'data/hidden.db');
const out = [];
for (const p of QUERY_PACKS) {
  const t0 = performance.now();
  const b = baselineResult(db, p);
  const firstMs = Math.round((performance.now() - t0) * 1000) / 1000;
  const v = verifyCandidate(db, { sql: p.referenceSql, pack: p, baseline: b });
  const slow = firstMs > 2000
    ? { medianMs: firstMs, cvPct: 0, runs: 1, method: 'single baseline execution' }
    : timeSql(db, p.slowSql, { runs: 3, warmup: 1 });
  const ref = v.status === 'correct' ? timeSql(db, v.sql) : null;
  const row = {
    pack: p.id, heldOut: p.heldOut, rows: b.rowCount, status: v.status,
    slowMs: slow.medianMs, slowRuns: slow.runs, slowCvPct: slow.cvPct,
    refMs: ref?.medianMs ?? null, refCvPct: ref?.cvPct ?? null,
    speedup: ref ? speedup(slow.medianMs, ref.medianMs) : null,
  };
  out.push(row); console.log(JSON.stringify(row));
}
mkdirSync('benchmarks', { recursive: true });
writeFileSync('benchmarks/killcheck-2026-12-15.json',
  JSON.stringify({ at: new Date().toISOString(), seed: 'hidden', rowsTotal: 250000, packs: out }, null, 2));
const ok = out.filter(r => r.status === 'correct');
console.log(`SUMMARY correct=${ok.length}/${out.length} speedup>=3x=${ok.filter(r => r.speedup >= 3).length} maxRefCv=${Math.max(...ok.map(r => r.refCvPct))}%`);
