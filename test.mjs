// BotArena tests: determinism, replay verification + tamper detection,
// combat rules, strategy sanity, tournament reproducibility, edge cases.
//   node test.mjs
import { createRequire } from 'node:module';
const A = createRequire(import.meta.url)('./game/arena.js');
let pass = 0, fail = 0;
const ok = (name, cond) => {
  if (cond) { pass++; } else { fail++; console.log('FAIL', name); }
};
const eq = (name, a, b) => ok(name + ` (${a} === ${b})`, a === b);

// --- determinism: same seed + bots -> identical everything
for (const [a, b, seed] of [['Predictor','Sniper',42],['Weaver','Kiter',1234],
    ['Drifter','Berserker',7],['Turtle','Chaser',99999]]) {
  const r1 = A.runMatch(seed, A.pickBots([a, b]));
  const r2 = A.runMatch(seed, A.pickBots([a, b]));
  eq(`determinism ${a}/${b}@${seed} hash`, r1.result.hash, r2.result.hash);
  eq(`determinism ${a}/${b}@${seed} ticks`, r1.result.ticks, r2.result.ticks);
  eq(`determinism ${a}/${b}@${seed} replay bytes`,
    JSON.stringify(r1.replay), JSON.stringify(r2.replay));
}
// different seed -> (almost surely) different hash
ok('seed matters', A.runMatch(1, A.pickBots(['Chaser','Kiter'])).result.hash !==
  A.runMatch(2, A.pickBots(['Chaser','Kiter'])).result.hash);
// bot order matters (spawn sides swap)
ok('order matters', A.runMatch(5, A.pickBots(['Chaser','Kiter'])).result.hash !==
  A.runMatch(5, A.pickBots(['Kiter','Chaser'])).result.hash);

// --- replay verification
const { replay, result } = A.runMatch(42, A.pickBots(['Predictor', 'Berserker']));
const v = A.verifyReplay(replay);
ok('replay verifies', v.ok);
eq('replay winner', v.result.winnerName, result.winnerName);
eq('replay hash', v.result.hash, result.hash);
// JSON round-trip (what a saved file goes through)
ok('replay survives JSON round-trip',
  A.verifyReplay(JSON.parse(JSON.stringify(replay))).ok);
// tamper: flip one action mid-match -> divergence at or after that tick
{
  const t = JSON.parse(JSON.stringify(replay));
  const at = Math.floor(t.actions.length / 2);
  t.actions[at][0][0] = t.actions[at][0][0] === 1 ? -1 : 1;
  const tv = A.verifyReplay(t);
  ok('tampered action detected', !tv.ok);
  ok('divergence pinpointed >= tamper tick', tv.divergeTick >= at);
}
// tamper: forge the final hash
{
  const t = JSON.parse(JSON.stringify(replay));
  t.result.hash = '0000000000000000';
  ok('forged result hash detected', !A.verifyReplay(t).ok);
}
// tamper: truncate
{
  const t = JSON.parse(JSON.stringify(replay));
  t.actions.pop(); t.hashes.pop();
  ok('truncated replay detected', !A.verifyReplay(t).ok);
}
// garbage inputs
ok('null replay rejected', !A.verifyReplay(null).ok);
ok('wrong format rejected', !A.verifyReplay({ format: 'nope' }).ok);
ok('length mismatch rejected',
  !A.verifyReplay({ format: 'botarena-replay/1', actions: [[]], hashes: [] }).ok);

// --- match rules
{
  const r = A.runMatch(3, A.pickBots(['Predictor', 'Drifter'])).result;
  ok('match ends within maxTicks', r.ticks <= A.DEFAULTS.maxTicks);
  ok('someone wins or draws cleanly', r.winner >= -1);
  ok('damage was dealt', r.bots.some(b => b.damageDealt > 0));
  ok('accuracy within 0..100', r.bots.every(b => b.accuracy >= 0 && b.accuracy <= 100));
  ok('hp never negative', r.bots.every(b => b.hp >= 0));
}
// every bot can finish a match against every other bot (no hangs/crashes)
for (const a of A.BOT_NAMES) for (const b of A.BOT_NAMES) {
  if (a === b) continue;
  const r = A.runMatch(11, A.pickBots([a, b])).result;
  ok(`${a} vs ${b} finishes`, r.ticks <= A.DEFAULTS.maxTicks && r.hash.length === 16);
}
// free-for-all: 4 and 8 bots
for (const n of [4, 8]) {
  const names = A.BOT_NAMES.slice(0, n);
  const { result: r, replay: rp } = A.runMatch(77, A.pickBots(names));
  ok(`${n}-bot FFA finishes`, r.ticks <= A.DEFAULTS.maxTicks);
  ok(`${n}-bot FFA replay verifies`, A.verifyReplay(rp).ok);
}
// faulty strategies: throwing, junk, NaN, mutation attempts
{
  const bad = {
    Thrower() { throw new Error('boom'); },
    Junk() { return { turn: NaN, thrust: 'yes', fire: {}, shield: null }; },
  };
  const { result: r, replay: rp } = A.runMatch(9, bad);
  ok('faulty bots still finish', r.ticks <= A.DEFAULTS.maxTicks);
  ok('thrower faults counted', r.bots[0].faults > 0);
  ok('faulty replay verifies', A.verifyReplay(rp).ok);
}
{
  // obs is frozen: a cheating bot cannot rewrite its hull
  const cheat = {
    Cheat(obs) { try { obs.me.hp = 9999; obs.foes.length = 0; } catch (e) {}
      return { turn: 0, thrust: 1, fire: 1 }; },
    Chaser: A.STRATEGIES.Chaser,
  };
  const r = A.runMatch(9, cheat).result;
  ok('frozen obs: hp not rewritten', r.bots[0].hp <= 100);
}
// sanitize clamps
eq('sanitize clamps turn', A.sanitize({ turn: 99 }).turn, 1);
eq('sanitize clamps thrust', A.sanitize({ thrust: -5 }).thrust, 0);
eq('sanitize junk is null', A.sanitize('x'), null);
// createMatch validation
for (const [name, fn] of [
  ['one bot refused', () => A.createMatch(1, ['Solo'])],
  ['nine bots refused', () => A.createMatch(1, Array(9).fill('X'))],
  ['unknown bot refused', () => A.pickBots(['Nope', 'Chaser'])],
]) { let threw = false; try { fn(); } catch (e) { threw = true; } ok(name, threw); }
// custom config: tiny arena, short match, no pickups
{
  const { result: r, replay: rp } = A.runMatch(4, A.pickBots(['Chaser', 'Weaver']),
    { width: 400, height: 300, maxTicks: 600, shrinkAt: 200, pickups: false });
  ok('custom config finishes by its cap', r.ticks <= 600);
  ok('custom config replay verifies', A.verifyReplay(rp).ok);
}
// sudden death: two passive bots still get a verdict
{
  const idle = { A1: () => ({}), A2: () => ({}) };
  const r = A.runMatch(1, idle, { maxTicks: 2400, shrinkAt: 300 }).result;
  ok('passive bots: ring/judges decide', r.ticks <= 2400 && r.winner >= 0);
}
// --- tournament
{
  const t1 = A.tournament(A.BOT_NAMES, 1, 555);
  const t2 = A.tournament(A.BOT_NAMES, 1, 555);
  eq('tournament reproducible', JSON.stringify(t1.standings), JSON.stringify(t2.standings));
  eq('tournament match count', t1.matches.length, 28);
  const totalWins = t1.standings.reduce((s, x) => s + x.wins, 0);
  const totalLosses = t1.standings.reduce((s, x) => s + x.losses, 0);
  eq('wins == losses', totalWins, totalLosses);
  ok('standings sorted by Elo',
    t1.standings.every((s, i) => i === 0 || t1.standings[i - 1].elo >= s.elo));
  const drifter = t1.standings.find(s => s.name === 'Drifter');
  ok('Drifter is not champion', t1.standings[0].name !== 'Drifter' && drifter.elo < 1200);
}
// rng: seeded, in range, distinct streams
{
  const r1 = A.rng32(42), r2 = A.rng32(42);
  let same = true, inRange = true;
  for (let i = 0; i < 1000; i++) {
    const a = r1(), b = r2();
    if (a !== b) same = false;
    if (a < 0 || a >= 1) inRange = false;
  }
  ok('rng32 deterministic', same); ok('rng32 in [0,1)', inRange);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
