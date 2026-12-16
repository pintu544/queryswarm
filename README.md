# QuerySwarm

[![test](https://github.com/pintu544/queryswarm/actions/workflows/test.yml/badge.svg)](https://github.com/pintu544/queryswarm/actions/workflows/test.yml)

**Slow SQL in. Fast SQL out. Rows matched.\***

Four rewrite **strategies via the Fireworks Nexus router** (`auto`; served model reported per racer) race in parallel to
rewrite the same slow SQL query. Every rewrite is checked on a hidden-seed
SQLite database (250,000 rows: 25k customers, 75k orders, 150k items, with
NULLs, duplicates and ties) the models never see. Only a rewrite whose rows
match the baseline on that test data can win; a faster query with different
rows is rejected in public. Fastest matched rewrite (median SQL execution
timing) wins, with EXPLAIN plans before/after and a hashed receipt JSON.
A one-strategy arm (join alone) is included so the four-strategy race
has to earn its keep.

\* **Matched on test data is not proven equivalent.** Row-matching on one
hidden seed (or several) is test evidence, not a proof the rewrite returns
the same rows on all data.

**Speedup means SQL execution speedup only** — slow-query execution median ÷
rewrite execution median. Model generation latency is reported separately
and is never included in the speedup.

**One-sample baselines are flagged.** When the slow query's first execution
takes over 2s it is not re-timed for minutes: the speedup denominator is
that single sample, recorded as `singleSampleBaseline: true` with
`cvPct: null` (never a fake 0), and shown as "ONE SAMPLE" in the UI.

Live: https://queryswarm-app.azurewebsites.net

![QuerySwarm — four strategies via Nexus router, race your own SQL](docs/screenshot-desktop.png)

## Fallback router (16 Dec 2026)
Live races request Nexus router `auto`; receipts report servedModel. Historical benchmarks below used two named models and are labelled as such.

## Verified results (15 Dec 2026)

- Oracle kill-check, all 12 packs (4 held out of the UI): **12/12 references
  matched on hidden-seed test data**, 7 packs at **32–107× SQL execution
  speedup**, remaining 5 at 1.6–2.1×, reference timing CV ≤ 9%. Five packs
  used a flagged one-sample slow baseline. Receipts:
  `benchmarks/killcheck-2026-12-15.json`
- Live four-strategy / two-model races on 3 packs: **11/12 rewrites matched
  on test data**, winners at **44× / 125× / 107× SQL execution speedup**;
  one fetch error and one matched-but-not-faster rewrite (0.97×) shown
  honestly. Two of the three winner speedups use a flagged one-sample slow
  baseline. Receipts: `benchmarks/live-races-2026-12-15.json`

### One vs four on ALL 12 packs (15 Dec 2026)

Historical 15 Dec: single-model baseline (1 strategy, GLM) vs four-strategy race (2 named models), independent calls, arm order alternated, one trial per pack.
Receipts: `benchmarks/one-vs-four-all12-2026-12-15.json`
(† = held out of UI; 5 packs use a flagged one-sample slow baseline.)

| Pack | One: matched, winner SQL-exec speedup | Four: matched, winner speedup | Outcome |
|---|---|---|---|
| correlated-scalar | 1/1, 33.38× | 4/4, 43.69× | four-faster |
| anti-join-rescan | 1/1, 122.14× | 1/4, 123.4× | tie |
| function-where | 1/1, 2.25× | 4/4, 2.28× | tie |
| above-avg-correlated | 1/1, 102.28× | 4/4, 103.41× | tie |
| scalar-per-row | 1/1, 83.35× | 4/4, 98.55× | four-faster |
| latest-order-correlated | 1/1, 65.9× | 4/4, 85.15× | four-faster |
| count-threshold-correlated † | 1/1, 43.34× | 4/4, 43.29× | tie |
| channels-per-state † | 1/1, no winner | 4/4, 2.2× | four-only-winner |
| left-join-having | 1/1, 1.61× | 3/4, 2.09× | four-faster |
| double-aggregate | 1/1, no winner | 2/4, 2.05× | four-only-winner |
| above-channel-avg † | 1/1, 102× | 3/4, 100.41× | tie |
| topn-ordered † | 1/1, 1.82× | 4/4, 1.91× | tie |

Honest read:

- Four found a faster matched rewrite on **12/12 packs vs 10/12 for
  one** — the two extra wins (channels-per-state, double-aggregate) are
  where the single strategy matched but was not faster. Four was faster
  on 4 packs, tied (within 5%) on 6, and never lost a pack in this trial.
- That is **not** "four always wins": one trial per pack, several
  four-faster margins share identical SQL across arms (min-of-four
  timing selection), and 3 of the 6 ties have identical winner SQL.
- Reliability cuts the other way: the one arm matched **12/12** calls;
  four matched **41/48** (4 fetch errors, 3 wrong-row rewrites — all
  rejected, none could win). Racing buys redundancy and coverage, not
  per-call correctness.
- Cost: median generation wall time 11.1s (four, parallel) vs 1.8s
  (one); median summed model time 25.8s. Generation is excluded from
  every speedup above. Median winner speedup is lower for four (43.5×
  vs 54.6×) only because four also won the two low-speedup packs one
  missed — do not compare those medians directly.

### One vs four on the held-out packs + multi-seed (15 Dec 2026)

Historical: one arm = 1 strategy / 1 model (glm-join). Four arm = 4 strategies /
2 models. Arms made **independent** model calls (the one arm's call is not
reused inside four), arm order alternated per pack, **one trial per pack**
— descriptive only, no significance claim. Receipts:
`benchmarks/one-vs-four-heldout-2026-12-15.json`

| Held-out pack | One: matched, winner speedup | Four: matched, winner speedup | Outcome |
|---|---|---|---|
| count-threshold-correlated † | 1/1, 40.46× | 4/4, 123.75× | four-faster ‡ |
| channels-per-state | 1/1, no winner (0.82×) | 1/4, no winner (0.82×) | neither |
| above-channel-avg † | 0/1 (fetch error) | 4/4, 47.34× | four-only-winner |
| topn-ordered | 1/1, 2.50× | 4/4, 8.04× | four-faster ‡ |

† Flagged one-sample slow baseline. ‡ Timing-noise artifact, see below.
Speedups are SQL execution only; generation latency excluded.

Honest read:

- Four produced a winner on **3/4 packs vs 2/4 for one**. The extra win
  (above-channel-avg) is redundancy paying off: the one arm's only call
  was a fetch error, while all four strategies matched.
- Both "four-faster" results are **timing noise, not better SQL**:
  topn-ordered returned identical winner SQL in both arms (all 5 calls
  produced the same SQL), and count-threshold-correlated shares verbatim
  SQL timed at 83.972ms in the one arm vs 27.456ms in the four arm.
  Winner timing CVs reached 43–97% under machine load during this run.
- channels-per-state: neither arm won — matched rewrites were slower
  (0.82×) and 3 of 4 four-arm calls were fetch errors.
- Every non-error rewrite matched on test data: one arm 3/3, four arm
  13/13 (4 fetch errors in 20 calls total).
- Cost of four: median generation latency (parallel wall, ≈ max) 5.53s
  vs 2.03s for one; median summed model time 16.51s. Generation latency
  is excluded from every speedup above.

### Multi-seed winner check

Each arm winner (4 distinct SQL rewrites) was re-checked on **3 fresh
full-size 250k-row seeds** (20261216, 42424242, 8675309) the race never
used: **12/12 seed checks matched on test data and stayed faster**.
SQL execution speedups across seeds: count-threshold one-arm winner
38.38–45.08×, four-arm winner 33.73–42.18×; above-channel-avg winner
112.74–184.08× (one-sample slow baseline on all 3 seeds, flagged);
topn-ordered winner 1.85–2.28×. Stronger test evidence — still not a
proof of equivalence.

- Tests: `npm test` — 17/17 (12 packs/4 held out, references matched on
  hidden seed; planted wrong rewrite rejected; duplicate-row and
  ORDER BY/LIMIT tie cases; decimal/NULL exactness; outer-ORDER-BY-only
  detection; syntax-error preflight; runaway recursive CTE killed by
  timeout; rate limiter + quota refund + XFF trust; upload validation;
  custom race wrong-row rejection; one-sample flag, compare logic,
  multi-seed check, receipt wording)

## Run

```bash
FIREWORKS_API_KEY=... npm start        # http://localhost:3000
npm test
node scripts/bench-killcheck.js        # oracle benchmark, all 12 packs
node scripts/race-multi.js             # live races (key via Doppler muse/dev)
node scripts/compare-one-vs-four.js    # one-vs-four held-out + multi-seed
node scripts/compare-one-vs-four.js --all --no-multiseed  # all 12 packs
```

## Race your own SQL

Paste any SELECT/WITH in the UI. Without a file it runs against the demo
database (customers/orders/items) and rewrites are checked on the
hidden-seed test data. With your own SQLite file (≤10MB) it runs against
your data: only the schema DDL and your query are sent to the models,
never row data, and the uploaded file is deleted after the race. Honest
caveat: a custom race on your file has **no hidden data** — rows are
matched on your database itself, which is weaker evidence than the demo
packs, and still not a proof of equivalence.

## Hardening

- Every SQL execution (baseline, candidate check, timing) runs in a
  disposable **child process with a hard timeout** (baseline 20s,
  candidate 10s) and is SIGKILLed on expiry — a runaway recursive CTE
  cannot freeze the app for other visitors. (A worker thread was tried
  first; `terminate()` cannot interrupt native SQLite, so it was
  replaced — there is a regression test.)
- SELECT/WITH only, read-only connection + SQLite authorizer, row cap,
  no DDL/DML/PRAGMA/ATTACH, SQL length cap, upload header/size checks.
- **Per-visitor rate limit:** 6 races per 10 minutes, one race at a time
  server-wide (fair timing + CPU protection), 200 races/day global cap.
  This replaces the old 50-races-until-restart cap. Invalid custom SQL
  (syntax error, unknown table/column) is caught by an EXPLAIN preflight
  and returned as 400 **before** quota is counted; visitor-input failures
  after the gate refund the counted race. `X-Forwarded-For` is honoured
  only behind a trusted proxy (Azure / `TRUST_PROXY`) and only its last
  hop — the one Azure appends — so a spoofed header cannot mint a fresh
  per-visitor identity.
- Row order is compared exactly only when the **outer** query has
  ORDER BY; ORDER BY inside a subquery/CTE/window or a string literal
  does not force sequence comparison.
- Baseline + slow timing are cached per pack; very slow packs use one
  flagged timed baseline sample instead of re-running for minutes.

## What Nexus built

Built for the Fireworks Ultra-fast Buildathon (Indie, open-only).
Development used Codex routed through **Fireworks Nexus** (verified
end-to-end on the DeepSeek-V4.1-Flash ultrafast model), and the product
itself races four strategies via the Nexus router, served model reported per racer (historical 15 Dec races used GLM-5.3-Flash and DeepSeek-V4.1-Flash;
**not** four models). Nexus Analytics/Savings dashboard screenshots are
submitted privately with the entry, per the rules. My favorite feature
about Fireworks Nexus is that ultra-fast open models make verified
parallel races economical.

## Honest limits

- **The demo database has no secondary indexes** (only INTEGER PRIMARY
  KEYs). The big speedups mostly come from removing per-row rescans that
  an index would also fix; on an indexed production database the same
  rewrites would gain far less, and adding the right index is often the
  correct fix instead. QuerySwarm deliberately bans DDL, so it cannot
  suggest indexes — that is a real limitation.
- **The "hidden" seed is in this public repo** (`HIDDEN_SEED` in
  `src/db.js`). It is hidden from the models' prompts, not from anyone
  reading the code. "Matched on test data" is the claim — never
  "proven equivalent".
- Timings are machine-dependent; one trial per pack in the one-vs-four
  comparison; generation latency is excluded from every speedup.
- Custom races match rows on the visitor's own database (no hidden
  data) — weaker evidence, labelled as such in the UI.

## License

MIT — see [LICENSE](LICENSE).
