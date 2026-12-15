# QuerySwarm

**Slow SQL in. Fast SQL out. Same rows.**

4 Fireworks open models (GLM-5.3-Flash ×2 strategies, DeepSeek-V4.1-Flash ×2)
race in parallel to rewrite the same slow SQL query. Every rewrite is verified
on a hidden-seed SQLite database (250,000 rows: 25k customers, 75k orders,
150k items, with NULLs, duplicates and ties) the models never see. Only
canonically identical rows can win; a faster query with wrong rows is rejected
in public. Fastest correct (median timing) wins, with EXPLAIN plans
before/after and a hashed receipt JSON. A single-model baseline is included so
the swarm has to earn its keep.

Live: https://queryswarm-app.azurewebsites.net

## Verified results (15 Dec 2026)

- Oracle kill-check, all 12 packs (4 held out of the UI): **12/12 correct**,
  7 packs at **32–107× speedup**, remaining 5 at 1.6–2.1×, timing CV ≤ 9%.
  Receipts: `benchmarks/killcheck-2026-12-15.json`
- Live 4-model races on 3 packs: **11/12 rewrites correct**, winners at
  **44× / 125× / 107×**; one fetch error and one correct-but-not-faster
  rewrite shown honestly. Receipts: `benchmarks/live-races-2026-12-15.json`
- Tests: `npm test` — 2/2 (12 packs/4 held out, references correct on hidden
  seed; planted wrong rewrite rejected)

## Run

```bash
FIREWORKS_API_KEY=... npm start        # http://localhost:3000
npm test
node scripts/bench-killcheck.js        # oracle benchmark, all 12 packs
node scripts/race-multi.js             # live races (key via Doppler muse/dev)
```

SELECT/WITH only, read-only SQLite with authorizer, row cap, no DDL/DML.
Baseline + slow timing are cached per pack; very slow packs use one honest
timed baseline execution instead of re-running for minutes.

Built for the Fireworks Ultra-fast Buildathon (Indie, open-only) with
Nexus/Codex. My favorite feature about Fireworks Nexus is that ultra-fast open
models make verified parallel races economical.

Honest limits: seeded packs only, no arbitrary SQL, timings machine-dependent.
