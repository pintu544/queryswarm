import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDatabase, openReadOnly, seedFingerprint } from '../src/db.js';
import { getPack } from '../src/queries.js';
import { slowBaselineTiming } from '../src/timing.js';
import { summarizeArm, compareArms, aggregateComparisons, checkWinnerOnSeed, summarizeMultiSeed } from '../src/compare.js';
import { runRace, RACERS } from '../src/race.js';

const dir = mkdtempSync(join(tmpdir(), 'qs-cmp-'));
function smallDb(seed) {
  const file = join(dir, `seed-${seed}.db`);
  buildDatabase({ file, seed, scale: 0.02 });
  return openReadOnly(file);
}
const db = smallDb(111);

function fakeReceipt({ winnerSpeedup, matched = 1, calls = 1 }) {
  const results = Array.from({ length: calls }, (_, i) => ({
    racer: `r${i}`, model: 'm', status: i < matched ? 'correct' : 'wrong_rows',
    sql: 'SELECT 1', timing: i < matched ? { medianMs: 10 } : null,
    sqlExecutionSpeedup: i === 0 ? winnerSpeedup : null, speedup: i === 0 ? winnerSpeedup : null,
    generationLatencyMs: 1000 + i, usage: { total_tokens: 10 },
  }));
  return {
    strategies: calls, modelCount: 1, models: ['m'],
    winner: winnerSpeedup ? 'r0' : null, results,
    slowTiming: { medianMs: 100, runs: 1, baselineSamples: 1 },
    singleSampleBaseline: true,
  };
}

test('one-sample baseline is flagged with null CV, never 0', () => {
  const t = slowBaselineTiming(db, 'SELECT 1', { firstMs: 5000, rowCount: 3 });
  assert.equal(t.singleSampleBaseline, true);
  assert.equal(t.baselineSamples, 1);
  assert.equal(t.cvPct, null);
  assert.match(t.method, /ONE-SAMPLE/);
  const multi = slowBaselineTiming(db, 'SELECT 1', { firstMs: 10, rowCount: 3 });
  assert.equal(multi.singleSampleBaseline, false);
  assert.equal(multi.baselineSamples, 3);
});

test('compareArms: tie band, four-faster, only-winner, neither', () => {
  const arm = (s) => summarizeArm(fakeReceipt({ winnerSpeedup: s }), 'x');
  assert.equal(compareArms(arm(100), arm(103)).outcome, 'tie');
  assert.equal(compareArms(arm(100), arm(120)).outcome, 'four-faster');
  assert.equal(compareArms(arm(120), arm(100)).outcome, 'one-faster');
  assert.equal(compareArms(arm(null), arm(50)).outcome, 'four-only-winner');
  assert.equal(compareArms(arm(50), arm(null)).outcome, 'one-only-winner');
  assert.equal(compareArms(arm(null), arm(null)).outcome, 'neither');
  const agg = aggregateComparisons([{
    pack: 'p', one: arm(100), four: arm(120),
    comparison: compareArms(arm(100), arm(120)),
  }]);
  assert.equal(agg.outcomes.fourFaster, 1);
  assert.deepEqual(agg.singleSampleBaselinePacks, ['p']);
  assert.match(agg.speedupBasis, /SQL execution/);
  assert.match(agg.matchBasis, /not a proof/);
});

test('race receipt: 4 strategies via Nexus router, matched + speedup basis fields', async () => {
  const pack = getPack('function-where');
  const receipt = await runRace({
    packId: pack.id, hiddenDb: db,
    call: async () => ({ sql: pack.referenceSql, latencyMs: 5, generationLatencyMs: 5, usage: null, servedModel: 'x' }),
  });
  assert.equal(receipt.strategies, 4);
  assert.equal(receipt.route, 'nexus-router'); assert.ok(receipt.modelCount >= 1);
  assert.equal(RACERS.length, 4);
  assert.equal(typeof receipt.singleSampleBaseline, 'boolean');
  assert.match(receipt.speedupBasis, /generation latency.*NOT included/);
  assert.match(receipt.matchBasis, /not a proof/);
  for (const r of receipt.results) {
    assert.equal(r.matchedOnTestData, true);
    assert.equal(r.sqlExecutionSpeedup, r.speedup);
    assert.equal(r.baselineSingleSample, receipt.singleSampleBaseline);
  }
});

test('multi-seed winner check: reference matches on fresh seeds, wrong SQL does not', () => {
  const pack = getPack('topn-ordered');
  const checks = [222, 333].map((seed) => checkWinnerOnSeed({
    pack, sql: pack.referenceSql, seed, seedFingerprint: seedFingerprint(seed), db: smallDb(seed),
  }));
  for (const c of checks) {
    assert.equal(c.matchedOnTestData, true);
    assert.equal(typeof c.singleSampleBaseline, 'boolean');
    if (c.singleSampleBaseline) assert.equal(c.slowCvPct, null);
  }
  const summary = summarizeMultiSeed([{ pack: pack.id, arms: ['four'], racer: 'x', perSeed: checks }]);
  assert.equal(summary.matchedOnAllSeeds, 1);
  assert.equal(summary.seedChecks, 2);

  const wrong = checkWinnerOnSeed({
    pack, sql: 'SELECT 1 AS id, 2 AS total_cents', seed: 222,
    seedFingerprint: seedFingerprint(222), db: smallDb(222),
  });
  assert.equal(wrong.matchedOnTestData, false);
  assert.equal(wrong.sqlExecutionSpeedup, null);
});
