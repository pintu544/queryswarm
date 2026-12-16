# Demo script — record it yourself, in your own voice

Rules that shape this recording: screen recording with **your own voice**
(no AI/TTS voice — banned), run the project on screen, show a specific way
you used Nexus to build it, and end with the favorite-feature line.
Submit via HackerSquad by **Mon 21 Dec 2026, 1:29 PM IST** using
**pksharmagh4@gmail.com** (the approved registration email), with the
redacted Nexus Analytics + Savings screenshots attached privately —
without them the entry cannot win a prize.

Target ~90 seconds. Four strategies via Nexus router — served model shown per racer; never claim named models. Speedup is SQL execution only. Rows "matched on test data",
never "proven equivalent".

## Shot list + narration

- **0–10s — Problem.** Show the live app.
  "An AI can rewrite your slow SQL to be faster — and silently change the
  rows. QuerySwarm makes the fast query prove it returns the same rows."
- **10–25s — Paste your own SQL.** Paste a slow SELECT into
  "Race your own SQL" (demo database or your own SQLite file).
  "Four rewrite strategies race in parallel via the Fireworks Nexus router; the served model is shown per racer."
- **25–55s — Live race.** Run it. Point at the verdict, the timing bars,
  and a rejected racer.
  "Every rewrite is checked row-for-row on hidden-seed test data with
  NULLs, duplicates and ties. This one was fast but returned different
  rows, so it loses. The winner matched, and its SQL execution speedup
  is shown with the baseline sample count — generation time is separate."
- **55–70s — Proof.** Open the winner's SQL + EXPLAIN plan and the
  receipt JSON.
  "EXPLAIN before and after, and a hashed receipt with the exact SQL,
  timings and match basis. Matched on test data — not a proof of
  equivalence, and the README says so."
- **70–85s — How Nexus built this.** Show Nexus (redact anything
  private on screen): Codex running through Nexus on the DeepSeek
  ultrafast route, the spec-to-implementation flow, benchmark runs.
  "I built this with Nexus: spec first, then parallel implementation
  and benchmark iterations through Codex on Nexus, with the race models
  themselves on Fireworks."
- **85–90s — Close, on camera or over the app.**
  "My favorite feature about Fireworks Nexus is ultra-fast open models
  make verified parallel races economical."

## Before recording

- Warm the live app first (open it, run one pack race) so no cold start
  eats the take; check health shows 250k rows.
- Have the custom SQL ready to paste; rehearse once so the race you show
  includes a rejected wrong-row rewrite if possible — if all four match,
  say so honestly and point at the wrong-rows rejection in the tests /
  benchmark receipts instead of faking one.
- Keep Nexus Analytics/Savings screenshots out of the public video;
  they go privately with the HackerSquad entry.
- Upload unlisted, test the link logged out, then file and test every
  filed link again.
