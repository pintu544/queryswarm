# QuerySwarm — SPEC (approved switch 15 Dec 2026)
Fireworks Ultra-fast Buildathon Indie open-only solo. Submit 21 Dec 13:29 IST, file early 20 Dec.
Problem: slow SQL, rewrites unverified — faster query that changes rows is a bug.
Product: pick slow query pack; 4 Fireworks open models race rewrites in parallel; each SELECT-only rewrite run on hidden-seed SQLite (NULLs/duplicates/ties); canonical identical rows required; median timing; fastest correct wins; EXPLAIN before/after; receipt JSON.
Data: seeded SQLite 200-300k rows, 3 tables (customers/orders/items), deterministic seed + hidden seed.
Queries: 12 slow (correlated subquery, NOT IN anti-join, function-in-WHERE, redundant DISTINCT/join, etc), 4 held out from UI demo rotation.
Benchmark: swarm vs single model same caps, raw JSON, honest.
OUT: Postgres, uploads, auth, index DDL, arbitrary SQL input (seeded only v1).
Kill 16 Dec eve: <2 models correct ≥2/3 packs, no ≥3x speedup identical rows, timing CV>15%, checker fails planted wrong, parallel call broken → RegexForge fallback.
Gate0: application email 8709793486jio@gmail.com vs Nexus/Fireworks pksharmagh4@gmail.com mismatch UNCONFIRMED — Pintu/organiser correction needed, cheapest total loss.
