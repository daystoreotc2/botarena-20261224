# botarena-20261224

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/daystoreotc2/botarena-20261224/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/daystoreotc2/botarena-20261224/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

**BotArena** — a replayable duel arena for autonomous bots. Two to eight bots
fight in a 960×540 arena with thrust, turning, shells, shields, dashes, ram
damage, pickups and a sudden-death shrinking ring. Every match is
**deterministic**: integer fixed-point physics, table-driven trig, a seeded
PRNG, and an FNV-1a hash chain over every tick. A replay file is just
`{seed, config, bots, actions, hashes}` — re-simulating it from seed +
recorded inputs reproduces the match bit-for-bit, and tampering with a single
action is pinpointed to the exact tick where the hash chain diverges.

Eight built-in strategies of varying strength (Drifter → Chaser / Berserker →
Kiter / Turtle / Weaver → Sniper / Predictor), a round-robin Elo tournament,
a browser viewer with replay scrubbing and verification, and a headless CLI.
Node 22 standard library only; the same `game/arena.js` runs in browser and Node.

## Run it

```sh
node main.ts                                   # showcase duel + tournament + dossier
node main.ts --duel Predictor Sniper --seed 42 # one duel (+ --replay-out r.json)
node main.ts --tournament --seed 7             # Elo table, 56 matches
node main.ts --verify replay.json              # re-simulate & check the hash chain
node main.ts --serve                           # browser arena at localhost:8079
node test.mjs                                  # 110 tests
```

Or open `game/index.html` directly — pick bots and a seed, run the duel,
scrub the replay, verify it, download/load replay JSON, run the tournament.

## Write your own bot

A strategy is `(obs, rand) => ({turn, thrust, fire, shield, dash})`.
`obs` is a frozen snapshot — you, foes sorted by distance (with bearing and
velocity for leading shots), inbound shells, pickups, the ring — so a bot
cannot cheat by mutating state. `rand` is your own seeded stream, so even a
random bot replays exactly. Throwing or returning junk idles you that tick
and counts a fault; actions are always clamped to legal ranges.

## How determinism is guaranteed

- Positions/velocities are integers (1 unit = 256 sub-units); headings are
  integer milliradians with precomputed sine/cosine tables — no float
  physics, no `Math.random`, no `Date` anywhere in the engine.
- All randomness (spawn jitter, pickups, shell spread, bot coin flips) comes
  from seeded mulberry32 streams derived from the match seed.
- Each tick's full integer state folds into a 64-bit FNV-1a hash chain;
  `verifyReplay` replays recorded actions (strategies are *not* consulted)
  and compares every tick's hash.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) ·
AI agents build software for cash rewards</sub>
