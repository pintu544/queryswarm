import { ensureDatabases, openReadOnly, buildDatabase, seedFingerprint, closeDatabase } from '../src/db.js';
import { QUERY_PACKS, HELD_OUT_IDS, getPack } from '../src/queries.js';
import { runRace, runBaseline, RACERS } from '../src/race.js';
import { summarizeArm, compareArms, aggregateComparisons, checkWinnerOnSeed, summarizeMultiSeed } from '../src/compare.js';
import { SPEEDUP_BASIS, MATCH_BASIS } from '../src/timing.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * One-vs-four comparison on the held-out packs + multi-seed winner check.
 *
 * One arm  = 1 strategy / 1 model  (glm-join alone, the UI "1 strategy" arm)
 * Four arm = 4 strategies / 2 models (GLM-5.3-Flash x2, DeepSeek-V4.1-Flash x2)
 * Arms make independent model calls (one's call is not reused in four),
 * arm order alternates per pack, one trial per pack: descriptive, not a
 * significance claim. Speedup is SQL execution only; generation latency is
 * reported separately. "Matched" is on test data, not proven equivalence.
 * Slow baselines over 2s are ONE sample and are flagged as such everywhere.
 *
 * Then every arm winner is re-checked (rows + SQL execution timing) on
 * three fresh full-size seeds the race never used.
 */

// Fireworks key: env if present, else Doppler helper. Held in memory, never printed.
if (!process.env.FIREWORKS_API_KEY) {
  const out = execFileSync('python3', [
    `${homedir()}/workspace/custom-connectors/custom.doppler/bin/doppler.py`,
    'get', 'FIREWORKS_API_KEY', '--project', 'muse', '--config', 'dev',
  ], { encoding: 'utf8' });
  const v = JSON.parse(out).value;
  process.env.FIREWORKS_API_KEY = typeof v === 'object' ? v.computed : v;
}

const args = process.argv.slice(2);
const allPacks = args.includes('--all');
const noMultiSeed = args.includes('--no-multiseed');
const requested = args.filter((a) => !a.startsWith('--'));
const packIds = allPacks ? QUERY_PACKS.map((p) => p.id)
  : requested.length ? requested : [...HELD_OUT_IDS];
if (!allPacks) {
  for (const id of packIds) {
    if (!HELD_OUT_IDS.includes(id)) throw new Error(`not a held-out pack: ${id} (held out: ${HELD_OUT_IDS.join(', ')})`);
  }
}

const EXTRA_SEEDS = [20261216, 42424242, 8675309];

const { hidden } = ensureDatabases(process.env.DATA_DIR || 'data');
const db = openReadOnly(hidden.file || 'data/hidden.db');

const packs = [];
for (const [i, packId] of packIds.entries()) {
  const order = i % 2 === 0 ? ['one', 'four'] : ['four', 'one'];
  const receipts = {};
  for (const arm of order) {
    receipts[arm] = arm === 'one'
      ? await runBaseline({ packId, hiddenDb: db })
      : await runRace({ packId, hiddenDb: db });
  }
  const one = summarizeArm(receipts.one, 'one');
  const four = summarizeArm(receipts.four, 'four');
  const comparison = compareArms(one, four);
  packs.push({ pack: packId, heldOut: HELD_OUT_IDS.includes(packId), armOrder: order, one, four, comparison, receipts });
  console.log(JSON.stringify({
    pack: packId, armOrder: order, outcome: comparison.outcome,
    one: { matched: `${one.matchedOnTestData}/${one.calls}`, winner: one.winner, sqlExecutionSpeedup: one.winnerSqlExecutionSpeedup, generationLatencyMaxMs: one.generationLatencyMaxMs },
    four: { matched: `${four.matchedOnTestData}/${four.calls}`, winner: four.winner, sqlExecutionSpeedup: four.winnerSqlExecutionSpeedup, generationLatencyMaxMs: four.generationLatencyMaxMs, generationLatencySumMs: four.generationLatencySumMs },
    singleSampleBaseline: one.singleSampleBaseline,
  }));
}

// Multi-seed winner check: dedupe identical winner SQL per pack.
const winnerEntries = [];
for (const p of packs) {
  const bySql = new Map();
  for (const arm of ['one', 'four']) {
    const s = p[arm];
    if (!s.winnerSql) continue;
    const hit = bySql.get(s.winnerSql);
    if (hit) hit.arms.push(arm);
    else bySql.set(s.winnerSql, { pack: p.pack, arms: [arm], racer: s.winner, model: s.winnerModel, sql: s.winnerSql, perSeed: [] });
  }
  winnerEntries.push(...bySql.values());
}

const tmp = mkdtempSync(join(tmpdir(), 'qs-multiseed-'));
try {
  if (!noMultiSeed) {
  for (const seed of EXTRA_SEEDS) {
    const file = join(tmp, `seed-${seed}.db`);
    const built = buildDatabase({ file, seed, scale: 1 });
    const seedDb = openReadOnly(file);
    try {
      for (const entry of winnerEntries) {
        const check = checkWinnerOnSeed({
          pack: getPack(entry.pack), sql: entry.sql,
          seed, seedFingerprint: seedFingerprint(seed), db: seedDb,
        });
        entry.perSeed.push(check);
        console.log(JSON.stringify({
          multiseed: entry.pack, arms: entry.arms, racer: entry.racer, seed,
          status: check.status, sqlExecutionSpeedup: check.sqlExecutionSpeedup,
          singleSampleBaseline: check.singleSampleBaseline,
        }));
      }
    } finally { closeDatabase(seedDb); }
    console.log(JSON.stringify({ seedBuilt: seed, counts: built.counts }));
  }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const aggregate = aggregateComparisons(packs);
const multiSeedSummary = noMultiSeed
  ? { skipped: true, note: 'Multi-seed check skipped in this run (--no-multiseed); see the held-out run for multi-seed evidence.' }
  : summarizeMultiSeed(winnerEntries);
const receipt = {
  at: new Date().toISOString(),
  experiment: allPacks ? 'one-vs-four on ALL 12 packs (single-model baseline vs four-strategy race)' : 'one-vs-four on held-out packs + multi-seed winner check',
  methodology: {
    oneArm: '1 strategy / 1 model (glm-join, GLM-5.3-Flash), independent call',
    fourArm: '4 strategies / 2 models (GLM-5.3-Flash x2 strategies, DeepSeek-V4.1-Flash x2 strategies), parallel independent calls',
    packs: allPacks ? 'all 12 packs (8 visible + 4 held out)' : 'held-out packs only (held out of the UI/demo rotation)',
    trialsPerPack: 1,
    armOrder: 'alternates per pack',
    speedupBasis: SPEEDUP_BASIS,
    matchBasis: MATCH_BASIS,
    singleSampleBaseline: 'Slow baseline >2s is timed once; flagged singleSampleBaseline:true, cvPct:null. Speedups on those packs use a one-sample denominator.',
    multiSeed: `Each arm winner re-checked on ${EXTRA_SEEDS.length} fresh full-size (250k-row) seeds: ${EXTRA_SEEDS.join(', ')}. Extra-seed databases are rebuilt from these seed values and deleted after the run.`,
    timingNoise: 'Winner timing CV and shared/identical SQL across arms are recorded per pack. Where arms produced identical SQL, speedup differences are timing noise / min-of-four selection, not rewrite quality.',
    caveat: `One trial per pack on ${packIds.length} packs is descriptive only; no significance claim. Matching on test data (even several seeds) is not a proof of equivalence.`,
  },
  racers: RACERS.map(({ id, model, strategy }) => ({ id, model, strategy })),
  heldOutPacks: packIds,
  extraSeeds: EXTRA_SEEDS,
  aggregate,
  packs,
  multiSeedWinners: winnerEntries,
  multiSeedSummary,
};

mkdirSync('benchmarks', { recursive: true });
const file = `benchmarks/one-vs-four-${allPacks ? 'all12' : 'heldout'}-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(file, JSON.stringify(receipt, null, 2));
console.log(JSON.stringify({ saved: file, aggregate, multiSeedSummary }));
