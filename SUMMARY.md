# BotArena — summary

A replayable duel arena for autonomous bots (`game/arena.js`, one file,
browser + Node, stdlib only).

- **Engine**: 2–8 bots, 960×540 arena, thrust/turn/fire/shield/dash, shell
  ballistics with seeded spread + heat, ram damage, energy economy, repair /
  energy pickups, sudden-death shrinking ring, judges' decision at the bell.
- **Determinism**: integer fixed-point physics (×256), integer milliradian
  headings with trig tables, seeded mulberry32 only — no `Math.random`,
  no `Date`, no float state. Same seed + bots ⇒ byte-identical replay.
- **Replay**: `{seed, config, bots, actions, hashes, result}`; verification
  re-simulates from seed + recorded actions and compares the FNV-1a-64 hash
  chain tick by tick, pinpointing the first divergent tick on tamper.
- **Bots**: Drifter, Chaser, Berserker, Kiter, Turtle, Weaver, Sniper,
  Predictor — pluggable `(obs, rand) => action`, frozen observations,
  fault-counted junk/throwing strategies.
- **Tournament**: round-robin Elo (K=24), reproducible from a base seed.
- **Front doors**: browser viewer (duel, scrub, verify, download/load
  replay, tournament) and CLI (`--duel/--tournament/--verify/--serve`).
- **Tests**: `node test.mjs` — 110 assertions (determinism, tamper
  detection, all 56 ordered pairings, FFA 4/8, faulty/cheating bots,
  config edges, tournament reproducibility).
