# DESIGN
Node 24 built-in node:sqlite (no deps), http server, vanilla race UI.
src/db.js seed gen (mulberry32, visible+hidden), src/queries.js 12 packs {id,title,slowSql,schemaHint}, src/verify.js SELECT-only guard, canonical rows (JSON sorted multiset, ORDER BY respected flag), planted-wrong tests, src/race.js parallel Fireworks chat completions (env FIREWORKS_API_KEY, 4 models/strategies, timeout, token cap), timing median 7 after warmup, EXPLAIN QUERY PLAN, receipt, src/server.js API /api/packs /api/race /api/benchmark + static UI, baseline single-model mode.
Models: verify live list; default glm-5p3-flash, deepseek-v4p1-flash + 2 strategies same models if only 2 fast.
Security: read-only DB handle for rewrites, SELECT/WITH only, no semicolons/DDL/PRAGMA/ATTACH, row cap, statement timeout via progress handler if available.
