# Build log — 2026-12-24

1. Fetched the bounty requirements live: program/v1, `main.ts` entrypoint
   (node22), LICENSE required, entry_fee null, $28 winner-take-all,
   closes 2026-12-28T00:00Z, judged-dossier vendor check applies.
2. Wrote the engine core (`game/arena.js`): fixed-point integer physics,
   milliradian headings + trig tables, mulberry32, hash chain, replay
   export/verify, frozen observations, action sanitizing.
3. Added 8 strategies + Elo tournament in a second pass. First balance run
   exposed a real bug: `ANG/2 = 3141.5` made headings fractional, so
   `COS[3141.5]` was undefined and positions went NaN (1 shot per match,
   every match a judges' draw). Fixed with integer `HALF` + floored wrap.
4. Balance revisions from tournament data: seeded shell spread scaled by
   gun heat (accuracy was 83–89%, near-perfect lead), Weaver given
   aim-priority near cooldown end (damage 229 → ~1900), Predictor taught
   to hold mid-range instead of charging (thrust = heading) and to fire
   with a wider tolerance. Result: contested top tier
   (Sniper/Berserker/Chaser/Predictor), clear mid tier, Drifter floor at
   ~2–4% accuracy, 0 wins.
5. Browser viewer (`game/index.html`): canvas duel, replay scrubber,
   verify + download/load replay JSON, tournament table, bot roster.
6. `main.ts`: CLI (`--duel/--tournament/--verify/--serve`), showcase run
   with live determinism proof, 4 procedural PNG screenshots rendered from
   real simulated states, dossier via vendored `vendor/makefun-game.ts`
   (copied byte-for-byte from a previous entry's kit vendor file).
   Screenshot capture revised once: the FFA frame at tick 2000 was mostly
   corpses with the ring off-frame; now grabs the first lively state
   (≥3 alive, ≥3 shells out).
7. Tests (`test.mjs`): 110 passed, 0 failed (~2.6 s). Grader-style run
   into an empty output dir: exit 0, dossier.json 76,413 bytes,
   game/ + 4 screenshots.
