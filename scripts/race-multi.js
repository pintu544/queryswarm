import { ensureDatabases, openReadOnly } from '../src/db.js';
import { runRace } from '../src/race.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

// Fireworks key fetched via Doppler helper, held in memory only, never printed.
const out = execFileSync('python3', [
  `${homedir()}/workspace/custom-connectors/custom.doppler/bin/doppler.py`,
  'get', 'FIREWORKS_API_KEY', '--project', 'muse', '--config', 'dev',
], { encoding: 'utf8' });
const v = JSON.parse(out).value;
process.env.FIREWORKS_API_KEY = typeof v === 'object' ? v.computed : v;

const { hidden } = ensureDatabases(process.env.DATA_DIR || 'data');
const db = openReadOnly(hidden.file || 'data/hidden.db');
const packs = process.argv.slice(2).length ? process.argv.slice(2)
  : ['correlated-scalar', 'anti-join-rescan', 'above-avg-correlated'];
const receipts = [];
for (const packId of packs) {
  const r = await runRace({ packId, hiddenDb: db });
  receipts.push(r);
  // Four strategies across two models. sqlExecutionSpeedup excludes
  // generationLatencyMs. Matched = on hidden-seed test data, not proven
  // equivalent. singleSampleBaseline flags a one-sample slow denominator.
  console.log(JSON.stringify({
    pack: r.pack, strategies: r.strategies, modelCount: r.modelCount,
    winner: r.winner, slowMs: r.slowTiming.medianMs,
    singleSampleBaseline: r.singleSampleBaseline,
    results: r.results.map(x => ({ racer: x.racer, status: x.status,
      matchedOnTestData: x.matchedOnTestData,
      sqlExecutionSpeedup: x.sqlExecutionSpeedup ?? null,
      generationLatencyMs: x.generationLatencyMs ?? null, reason: x.reason ?? null })),
  }));
}
mkdirSync('benchmarks', { recursive: true });
writeFileSync('benchmarks/live-races-2026-12-15.json', JSON.stringify(receipts, null, 2));
