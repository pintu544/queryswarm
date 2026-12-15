# QuerySwarm
4 Fireworks open models race SQL rewrites; only identical rows on hidden-seed SQLite (250k rows, NULLs/duplicates/ties) can win; fastest correct (median of 7) wins, EXPLAIN + receipt JSON shown. Single-model baseline included.
Run: `FIREWORKS_API_KEY=... npm start` · Test: `npm test` · Bench: `npm run bench`
Built for Fireworks Ultra-fast Buildathon (Indie, open-only) with Nexus/Codex. Honest limits: seeded packs only, no arbitrary SQL, timings machine-dependent.
