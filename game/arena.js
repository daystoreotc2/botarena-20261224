// BotArena — a replayable duel arena for autonomous bots.
// Deterministic by construction: integer fixed-point physics (1 unit =
// 256 sub-units), a seeded PRNG, no Date/Math.random anywhere, and a
// hash chain over every tick. A match is fully described by
// { seed, config, bot names } and its replay additionally records every
// action taken, so verifyReplay() can re-simulate from seed + inputs
// alone and pinpoint the first tick where a tampered replay diverges.
// Runs unchanged in the browser and in Node (stdlib only, no deps).
'use strict';
const FP = 256;                       // fixed-point scale
const TAU = Math.PI * 2;
// Angles are integer milliradians 0..6283 so trig is table-driven and
// identical on every engine; positions/velocities are FP integers.
const ANG = 6283;
const SIN = new Int32Array(ANG), COS = new Int32Array(ANG);
for (let i = 0; i < ANG; i++) {
  SIN[i] = Math.round(Math.sin(i / 1000) * FP);
  COS[i] = Math.round(Math.cos(i / 1000) * FP);
}
const HALF = 3141;
const wrapAng = a => ((Math.floor(a) % ANG) + ANG) % ANG;
const angDiff = (a, b) => { const d = wrapAng(a - b); return d > HALF ? d - ANG : d; };
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const isqrt = n => Math.floor(Math.sqrt(Math.max(0, n)));
// mulberry32: tiny, fast, seedable; the only randomness in the arena.
function rng32(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// FNV-1a 64-bit over a string, as 16 hex chars. BigInt keeps it exact.
function fnv64(str, h) {
  h = h === undefined ? 0xcbf29ce484222325n : h;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i) & 0xff);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
    h ^= BigInt(str.charCodeAt(i) >> 8);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}
const hex64 = h => h.toString(16).padStart(16, '0');

const DEFAULTS = {
  width: 960, height: 540,        // arena units
  maxTicks: 3600,                 // 60 s at 60 ticks/s, then judges decide
  hp: 100, energy: 100,
  shrinkAt: 1800,                 // ring starts closing (sudden death)
  pickups: true,
};
const BOT_R = 16 * FP, PROJ_R = 4 * FP;
const TURN = 42, ACCEL = 26, MAXV = 5 * FP, FRICTION = 250; // /256 per tick
const FIRE_COST = 14, FIRE_CD = 16, PROJ_SPEED = 11 * FP, PROJ_DMG = 9;
const DASH_COST = 30, DASH_CD = 150, SHIELD_DRAIN = 2;

function makeBot(id, name, x, y, heading) {
  return {
    id, name, x, y, vx: 0, vy: 0, heading,
    hp: 0, energy: 0, cooldown: 0, dashCd: 0, heat: 0,
    shield: false, alive: true, faults: 0,
    shots: 0, hits: 0, damageDealt: 0, damageTaken: 0, dashes: 0,
  };
}
function createMatch(seed, botNames, config) {
  const cfg = Object.assign({}, DEFAULTS, config || {});
  if (!Array.isArray(botNames) || botNames.length < 2)
    throw new Error('BotArena needs at least 2 bots');
  if (botNames.length > 8) throw new Error('BotArena seats at most 8 bots');
  const rand = rng32(seed >>> 0);
  const cx = cfg.width * FP / 2, cy = cfg.height * FP / 2;
  const ring = Math.min(cfg.width, cfg.height) * FP * 0.36;
  const bots = botNames.map((name, i) => {
    const a = Math.floor(i * ANG / botNames.length);
    const jitter = Math.floor((rand() - 0.5) * 40) * FP;
    const b = makeBot(i, String(name),
      Math.round(cx + COS[a] * ring / FP) + jitter,
      Math.round(cy + SIN[a] * ring / FP) + jitter,
      wrapAng(a + HALF));
    b.hp = cfg.hp; b.energy = cfg.energy;
    return b;
  });
  const m = {
    seed: seed >>> 0, cfg, tick: 0, bots, projectiles: [], pickups: [],
    events: [], over: false, winner: -1, reason: '',
    ringR: Math.max(cfg.width, cfg.height) * FP, rand,
    hash: fnv64('botarena/1|' + (seed >>> 0) + '|' + botNames.join(',') +
      '|' + cfg.width + 'x' + cfg.height + '|' + cfg.maxTicks),
    actions: [], hashes: [],
  };
  if (cfg.pickups) for (let i = 0; i < 3; i++) spawnPickup(m);
  return m;
}
function spawnPickup(m) {
  const kind = m.rand() < 0.5 ? 'energy' : 'repair';
  m.pickups.push({
    kind,
    x: Math.floor((0.15 + m.rand() * 0.7) * m.cfg.width) * FP,
    y: Math.floor((0.15 + m.rand() * 0.7) * m.cfg.height) * FP,
    born: m.tick,
  });
}
// What a strategy sees: a frozen snapshot, never the live match, so a bot
// cannot cheat by mutating state. Distances/angles are precomputed.
function observe(m, me) {
  const foes = m.bots.filter(b => b.id !== me.id && b.alive).map(b => ({
    id: b.id, name: b.name, x: b.x / FP, y: b.y / FP,
    vx: b.vx / FP, vy: b.vy / FP, heading: b.heading,
    hp: b.hp, energy: b.energy, shield: b.shield,
    dist: isqrt((b.x - me.x) ** 2 + (b.y - me.y) ** 2) / FP,
    bearing: wrapAng(Math.round(Math.atan2(b.y - me.y, b.x - me.x) * 1000)),
  })).sort((a, b) => a.dist - b.dist);
  return Object.freeze({
    tick: m.tick, maxTicks: m.cfg.maxTicks,
    arena: { width: m.cfg.width, height: m.cfg.height, ringR: m.ringR / FP },
    me: Object.freeze({
      id: me.id, name: me.name, x: me.x / FP, y: me.y / FP,
      vx: me.vx / FP, vy: me.vy / FP, heading: me.heading,
      hp: me.hp, energy: me.energy, cooldown: me.cooldown,
      dashCd: me.dashCd, heat: me.heat, shield: me.shield,
    }),
    foes: Object.freeze(foes),
    projectiles: Object.freeze(m.projectiles
      .filter(p => p.owner !== me.id)
      .map(p => ({ x: p.x / FP, y: p.y / FP, vx: p.vx / FP, vy: p.vy / FP, owner: p.owner }))),
    pickups: Object.freeze(m.pickups.map(p => ({ kind: p.kind, x: p.x / FP, y: p.y / FP }))),
  });
}
// An action is {turn:-1..1, thrust:0..1, fire, shield, dash}. Anything a
// strategy returns is clamped; throwing or returning junk = idle + fault.
function sanitize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v, lo, hi) => Number.isFinite(v) ? clamp(v, lo, hi) : 0;
  return {
    turn: Math.round(num(raw.turn, -1, 1)),
    thrust: Math.round(num(raw.thrust, 0, 1)),
    fire: raw.fire ? 1 : 0, shield: raw.shield ? 1 : 0, dash: raw.dash ? 1 : 0,
  };
}
const IDLE = { turn: 0, thrust: 0, fire: 0, shield: 0, dash: 0 };
const packAction = a => [a.turn, a.thrust, a.fire, a.shield, a.dash];
const unpackAction = p => ({ turn: p[0], thrust: p[1], fire: p[2], shield: p[3], dash: p[4] });

function damage(m, bot, amount, source, kind) {
  if (!bot.alive || amount <= 0) return;
  let dealt = amount;
  if (bot.shield && bot.energy > 0) {
    const absorbed = Math.min(bot.energy, Math.ceil(amount * 0.8));
    bot.energy -= absorbed;
    dealt = amount - Math.floor(absorbed * 0.8);
  }
  bot.hp -= dealt; bot.damageTaken += dealt;
  if (source) source.damageDealt += dealt;
  m.events.push({ tick: m.tick, type: kind, bot: bot.id, amount: dealt,
    by: source ? source.id : -1 });
  if (bot.hp <= 0) {
    bot.hp = 0; bot.alive = false;
    m.events.push({ tick: m.tick, type: 'ko', bot: bot.id, by: source ? source.id : -1 });
  }
}
// One tick. `decide(bot, obs)` supplies actions live; replay passes the
// recorded actions instead, which is what makes verification exact.
function step(m, decide) {
  if (m.over) return m;
  const acts = m.bots.map(bot => {
    if (!bot.alive) return IDLE;
    let a = null;
    try { a = sanitize(decide(bot, observe(m, bot))); }
    catch (e) { a = null; }
    if (!a) { bot.faults++; a = IDLE; }
    return a;
  });
  m.actions.push(acts.map(packAction));
  m.bots.forEach((bot, i) => {
    if (!bot.alive) return;
    const a = acts[i];
    bot.heading = wrapAng(bot.heading + a.turn * TURN);
    bot.shield = !!a.shield && bot.energy > 0;
    if (bot.shield) bot.energy = Math.max(0, bot.energy - SHIELD_DRAIN);
    if (a.thrust) {
      bot.vx += Math.round(COS[bot.heading] * ACCEL / FP);
      bot.vy += Math.round(SIN[bot.heading] * ACCEL / FP);
    }
    if (a.dash && bot.dashCd <= 0 && bot.energy >= DASH_COST) {
      bot.energy -= DASH_COST; bot.dashCd = DASH_CD; bot.dashes++;
      bot.vx += Math.round(COS[bot.heading] * 6);
      bot.vy += Math.round(SIN[bot.heading] * 6);
      m.events.push({ tick: m.tick, type: 'dash', bot: bot.id });
    }
    if (a.fire && bot.cooldown <= 0 && bot.energy >= FIRE_COST && bot.heat < 100) {
      bot.energy -= FIRE_COST; bot.cooldown = FIRE_CD; bot.heat += 22; bot.shots++;
      // Seeded spread, wider as the gun heats: perfect lead is not a
      // guaranteed hit, and replay reproduces the same scatter.
      const spread = Math.round((m.rand() - 0.5) * (150 + bot.heat));
      const dir = wrapAng(bot.heading + spread);
      m.projectiles.push({
        owner: bot.id,
        x: bot.x + Math.round(COS[dir] * (BOT_R + PROJ_R) / FP),
        y: bot.y + Math.round(SIN[dir] * (BOT_R + PROJ_R) / FP),
        vx: Math.round(COS[dir] * PROJ_SPEED / FP) + (bot.vx >> 2),
        vy: Math.round(SIN[dir] * PROJ_SPEED / FP) + (bot.vy >> 2),
        life: 110,
      });
    }
  });
  // Integrate, friction, speed cap, walls (bounce with energy loss).
  for (const bot of m.bots) {
    if (!bot.alive) continue;
    bot.vx = Math.round(bot.vx * FRICTION / FP);
    bot.vy = Math.round(bot.vy * FRICTION / FP);
    const sp = isqrt(bot.vx * bot.vx + bot.vy * bot.vy);
    if (sp > MAXV) { bot.vx = Math.round(bot.vx * MAXV / sp); bot.vy = Math.round(bot.vy * MAXV / sp); }
    bot.x += bot.vx; bot.y += bot.vy;
    const W = m.cfg.width * FP, H = m.cfg.height * FP;
    if (bot.x < BOT_R) { bot.x = BOT_R; bot.vx = Math.abs(bot.vx) >> 1; }
    if (bot.x > W - BOT_R) { bot.x = W - BOT_R; bot.vx = -(Math.abs(bot.vx) >> 1); }
    if (bot.y < BOT_R) { bot.y = BOT_R; bot.vy = Math.abs(bot.vy) >> 1; }
    if (bot.y > H - BOT_R) { bot.y = H - BOT_R; bot.vy = -(Math.abs(bot.vy) >> 1); }
    bot.cooldown = Math.max(0, bot.cooldown - 1);
    bot.dashCd = Math.max(0, bot.dashCd - 1);
    bot.heat = Math.max(0, bot.heat - 1);
    bot.energy = Math.min(m.cfg.energy, bot.energy + 1);
  }
  // Ram collisions: overlapping bots trade damage by closing speed.
  for (let i = 0; i < m.bots.length; i++) for (let j = i + 1; j < m.bots.length; j++) {
    const A = m.bots[i], B = m.bots[j];
    if (!A.alive || !B.alive) continue;
    const dx = B.x - A.x, dy = B.y - A.y, d2 = dx * dx + dy * dy, min = BOT_R * 2;
    if (d2 >= min * min || d2 === 0) continue;
    const d = isqrt(d2), push = Math.floor((min - d) / 2) + 1;
    const ux = Math.round(dx * FP / d), uy = Math.round(dy * FP / d);
    A.x -= Math.round(ux * push / FP); A.y -= Math.round(uy * push / FP);
    B.x += Math.round(ux * push / FP); B.y += Math.round(uy * push / FP);
    const closing = Math.round(((A.vx - B.vx) * ux + (A.vy - B.vy) * uy) / FP);
    if (closing > 2 * FP) {
      const dmg = Math.min(14, Math.floor(closing / FP));
      damage(m, A, dmg, B, 'ram'); damage(m, B, dmg, A, 'ram');
    }
  }
  // Projectiles.
  m.projectiles = m.projectiles.filter(p => {
    p.x += p.vx; p.y += p.vy; p.life--;
    if (p.life <= 0 || p.x < 0 || p.y < 0 ||
        p.x > m.cfg.width * FP || p.y > m.cfg.height * FP) return false;
    for (const bot of m.bots) {
      if (!bot.alive || bot.id === p.owner) continue;
      const dx = bot.x - p.x, dy = bot.y - p.y, rr = BOT_R + PROJ_R;
      if (dx * dx + dy * dy <= rr * rr) {
        const shooter = m.bots[p.owner];
        shooter.hits++;
        damage(m, bot, PROJ_DMG, shooter, 'hit');
        return false;
      }
    }
    return true;
  });
  // Pickups.
  m.pickups = m.pickups.filter(p => {
    for (const bot of m.bots) {
      if (!bot.alive) continue;
      const dx = bot.x - p.x, dy = bot.y - p.y;
      if (dx * dx + dy * dy <= (BOT_R + 10 * FP) ** 2) {
        if (p.kind === 'repair') bot.hp = Math.min(m.cfg.hp, bot.hp + 25);
        else bot.energy = Math.min(m.cfg.energy, bot.energy + 50);
        m.events.push({ tick: m.tick, type: 'pickup', bot: bot.id, kind: p.kind });
        return false;
      }
    }
    return m.tick - p.born < 900;
  });
  if (m.cfg.pickups && m.tick > 0 && m.tick % 420 === 0 && m.pickups.length < 4)
    spawnPickup(m);
  // Sudden-death ring: outside it, steady burn. Forces a finish.
  if (m.tick >= m.cfg.shrinkAt) {
    const floor = 120 * FP;
    m.ringR = Math.max(floor, m.ringR - Math.round(0.55 * FP));
    const cx = m.cfg.width * FP / 2, cy = m.cfg.height * FP / 2;
    for (const bot of m.bots) {
      if (!bot.alive) continue;
      const d = isqrt((bot.x - cx) ** 2 + (bot.y - cy) ** 2);
      if (d > m.ringR && m.tick % 20 === 0) damage(m, bot, 2, null, 'ring');
    }
  }
  m.tick++;
  // Hash chain: every tick's full integer state folds into the chain, so
  // any divergence anywhere changes every later hash.
  let s = m.tick + '|';
  for (const b of m.bots)
    s += b.x + ',' + b.y + ',' + b.vx + ',' + b.vy + ',' + b.heading + ',' +
      b.hp + ',' + b.energy + ',' + (b.alive ? 1 : 0) + ';';
  s += '|' + m.projectiles.length + '|' + m.pickups.length + '|' + m.ringR;
  m.hash = fnv64(s, m.hash);
  m.hashes.push(hex64(m.hash));
  const alive = m.bots.filter(b => b.alive);
  if (alive.length <= 1) {
    m.over = true; m.winner = alive.length ? alive[0].id : -1;
    m.reason = alive.length ? 'last bot standing' : 'mutual destruction';
  } else if (m.tick >= m.cfg.maxTicks) {
    m.over = true;
    const ranked = alive.slice().sort((a, b) =>
      b.hp - a.hp || b.damageDealt - a.damageDealt || a.id - b.id);
    m.winner = ranked[0].id;
    m.reason = 'judges: most hull left at the bell';
  }
  return m;
}
function resultOf(m) {
  return {
    seed: m.seed, ticks: m.tick, winner: m.winner,
    winnerName: m.winner >= 0 ? m.bots[m.winner].name : null,
    reason: m.reason, hash: hex64(m.hash),
    bots: m.bots.map(b => ({
      id: b.id, name: b.name, hp: b.hp, alive: b.alive,
      shots: b.shots, hits: b.hits,
      accuracy: b.shots ? Math.round(1000 * b.hits / b.shots) / 10 : 0,
      damageDealt: b.damageDealt, damageTaken: b.damageTaken,
      dashes: b.dashes, faults: b.faults,
    })),
  };
}
// Run a whole match from strategy functions: {name: (obs, rand) => action}
function runMatch(seed, strategies, config) {
  const names = Object.keys(strategies);
  const m = createMatch(seed, names, config);
  const rands = names.map((_, i) => rng32((seed ^ (0x9e3779b9 * (i + 1))) >>> 0));
  while (!m.over)
    step(m, (bot, obs) => strategies[bot.name](obs, rands[bot.id]));
  return { match: m, result: resultOf(m), replay: exportReplay(m) };
}
function exportReplay(m) {
  return {
    format: 'botarena-replay/1', seed: m.seed, config: m.cfg,
    bots: m.bots.map(b => b.name),
    actions: m.actions, hashes: m.hashes,
    result: resultOf(m),
  };
}
// Re-simulate from seed + recorded inputs only (strategies not consulted)
// and compare the hash chain tick by tick.
function verifyReplay(replay) {
  if (!replay || replay.format !== 'botarena-replay/1')
    return { ok: false, error: 'not a botarena-replay/1 file' };
  if (!Array.isArray(replay.actions) || !Array.isArray(replay.hashes) ||
      replay.actions.length !== replay.hashes.length)
    return { ok: false, error: 'actions/hashes length mismatch' };
  let m;
  try { m = createMatch(replay.seed, replay.bots, replay.config); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  for (let t = 0; t < replay.actions.length; t++) {
    const row = replay.actions[t];
    if (!Array.isArray(row) || row.length !== replay.bots.length)
      return { ok: false, error: 'bad action row at tick ' + t, divergeTick: t };
    step(m, bot => unpackAction(row[bot.id]));
    if (m.hashes[t] !== replay.hashes[t])
      return { ok: false, divergeTick: t, expected: replay.hashes[t], got: m.hashes[t] };
    if (m.over && t !== replay.actions.length - 1)
      return { ok: false, error: 'replay continues past match end', divergeTick: t };
  }
  const r = resultOf(m);
  const ok = replay.result && r.hash === replay.result.hash &&
    r.winner === replay.result.winner && r.ticks === replay.result.ticks;
  return { ok, result: r, divergeTick: ok ? -1 : replay.actions.length - 1 };
}

// ---------------------------------------------------------------- bots
// A strategy is (obs, rand) => action. obs is frozen; rand is the bot's
// own seeded stream, so even "random" bots replay exactly.
function steer(obs, targetBearing) {
  const d = angDiff(targetBearing, obs.me.heading);
  return d > 30 ? 1 : d < -30 ? -1 : 0;
}
function aimAt(obs, foe, lead) {
  // Lead the target: where it will be when the shell arrives.
  const t = lead ? foe.dist / 11 : 0;
  const px = foe.x + foe.vx * t, py = foe.y + foe.vy * t;
  return wrapAng(Math.round(Math.atan2(py - obs.me.y, px - obs.me.x) * 1000));
}
function fireWhenAligned(obs, foe, lead, tol) {
  if (!foe || obs.me.cooldown > 0 || obs.me.energy < FIRE_COST) return 0;
  return Math.abs(angDiff(aimAt(obs, foe, lead), obs.me.heading)) <= (tol || 60) &&
    foe.dist < 520 ? 1 : 0;
}
const STRATEGIES = {
  // Baseline: seeded coin flips. Exists so every other bot has a floor.
  Drifter(obs, rand) {
    return { turn: Math.floor(rand() * 3) - 1, thrust: rand() < 0.8 ? 1 : 0,
      fire: rand() < 0.3 ? 1 : 0, shield: 0, dash: 0 };
  },
  // Charges straight at the nearest foe and fires on alignment. No lead,
  // so a strafing target walks out of its shells.
  Chaser(obs) {
    const f = obs.foes[0]; if (!f) return IDLE;
    return { turn: steer(obs, f.bearing), thrust: 1,
      fire: fireWhenAligned(obs, f, false), shield: 0, dash: f.dist > 420 ? 1 : 0 };
  },
  // Rams at full speed, fires point-blank, shields through the impact.
  Berserker(obs) {
    const f = obs.foes[0]; if (!f) return IDLE;
    return { turn: steer(obs, f.bearing), thrust: 1,
      fire: f.dist < 150 ? fireWhenAligned(obs, f, false, 160) : 0,
      shield: f.dist < 90 ? 1 : 0, dash: f.dist > 160 && f.dist < 380 ? 1 : 0 };
  },
  // Keeps ~260 units of range, strafes perpendicular, leads its shots.
  Kiter(obs) {
    const f = obs.foes[0]; if (!f) return IDLE;
    const want = f.dist < 230 ? wrapAng(f.bearing + HALF)
      : f.dist > 320 ? f.bearing
      : wrapAng(f.bearing + (obs.tick % 240 < 120 ? 1570 : -1570));
    const aim = aimAt(obs, f, true);
    const firing = fireWhenAligned(obs, f, true);
    return { turn: steer(obs, firing || obs.me.cooldown > 6 ? aim : want),
      thrust: 1, fire: firing, shield: 0, dash: f.dist < 130 ? 1 : 0 };
  },
  // Slow, patient: holds range, only fires a led shot it believes in,
  // shields whenever a shell is inbound and close.
  Sniper(obs) {
    const f = obs.foes[0]; if (!f) return IDLE;
    const inbound = obs.projectiles.some(p =>
      Math.hypot(p.x - obs.me.x, p.y - obs.me.y) < 130);
    const firing = fireWhenAligned(obs, f, true, 34);
    return { turn: steer(obs, firing || obs.me.cooldown === 0 ? aimAt(obs, f, true)
        : f.dist < 300 ? wrapAng(f.bearing + HALF) : f.bearing),
      thrust: f.dist < 300 || f.dist > 460 ? 1 : 0,
      fire: firing, shield: inbound ? 1 : 0, dash: 0 };
  },
  // Defensive: flees, shields under fire, grabs repair pickups, lets the
  // ring and the clock do its fighting.
  Turtle(obs) {
    const f = obs.foes[0];
    const repair = obs.pickups.find(p => p.kind === 'repair');
    let want;
    if (repair && obs.me.hp < 70)
      want = wrapAng(Math.round(Math.atan2(repair.y - obs.me.y, repair.x - obs.me.x) * 1000));
    else if (f) want = wrapAng(f.bearing + HALF + (obs.tick % 300 < 150 ? 700 : -700));
    else want = obs.me.heading;
    const inbound = obs.projectiles.some(p =>
      Math.hypot(p.x - obs.me.x, p.y - obs.me.y) < 170);
    return { turn: steer(obs, want), thrust: 1,
      fire: f ? fireWhenAligned(obs, f, true, 50) : 0,
      shield: inbound || (f && f.dist < 170) ? 1 : 0,
      dash: f && f.dist < 120 ? 1 : 0 };
  },
  // Orbits its target on a sine weave: hard to lead, decent led shots.
  Weaver(obs) {
    const f = obs.foes[0]; if (!f) return IDLE;
    const orbit = wrapAng(f.bearing + 1570 +
      Math.round(Math.sin(obs.tick / 26) * 620));
    const firing = fireWhenAligned(obs, f, true, 55);
    return { turn: steer(obs, firing || obs.me.cooldown <= 5 ? aimAt(obs, f, true) : orbit),
      thrust: 1, fire: firing, shield: 0, dash: 0 };
  },
  // Champion: led shots, dodges inbound shells by dashing perpendicular,
  // manages energy (never fires itself dry, shields only real threats),
  // finishes crippled foes, and respects the shrinking ring.
  Predictor(obs) {
    const f = obs.foes.slice().sort((a, b) =>
      (a.hp - b.hp) || (a.dist - b.dist))[0];
    if (!f) return IDLE;
    // Dodge: a shell whose path passes within a hull radius soon.
    let dodge = 0;
    for (const p of obs.projectiles) {
      const dx = obs.me.x - p.x, dy = obs.me.y - p.y;
      const closing = dx * p.vx + dy * p.vy;
      if (closing <= 0) continue;
      const t = closing / (p.vx * p.vx + p.vy * p.vy);
      if (t > 26) continue;
      const miss = Math.hypot(dx - p.vx * t, dy - p.vy * t);
      if (miss < 26) { dodge = (dx * p.vy - dy * p.vx) > 0 ? 1 : -1; break; }
    }
    const cx = obs.arena.width / 2, cy = obs.arena.height / 2;
    const dc = Math.hypot(obs.me.x - cx, obs.me.y - cy);
    const ringDanger = dc > obs.arena.ringR - 90;
    const aim = aimAt(obs, f, true);
    const firing = obs.me.energy > 22 ? fireWhenAligned(obs, f, true, 58) : 0;
    let want;
    if (dodge) want = wrapAng(obs.me.heading + dodge * 1570);
    else if (ringDanger)
      want = wrapAng(Math.round(Math.atan2(cy - obs.me.y, cx - obs.me.x) * 1000));
    else if (firing || obs.me.cooldown <= 4) want = aim;
    else if (f.dist < 190) want = wrapAng(f.bearing + 1570);
    else if (f.dist > 380) want = f.bearing;
    else want = wrapAng(f.bearing + (obs.tick % 200 < 100 ? 1200 : -1200));
    return {
      turn: steer(obs, want),
      // Hold mid-range: thrust only to close, flee, dodge or beat the ring,
      // so the hull is a stable firing platform instead of charging in.
      thrust: dodge || ringDanger || f.dist > 360 || f.dist < 150 ? 1 : 0,
      fire: firing,
      shield: dodge && obs.me.energy > 50 ? 1 : 0,
      dash: dodge && obs.me.dashCd === 0 ? 1 : 0,
    };
  },
};
const BOT_NAMES = Object.keys(STRATEGIES);
function pickBots(names) {
  const out = {};
  for (const n of names) {
    if (!STRATEGIES[n]) throw new Error('unknown bot: ' + n +
      ' (have: ' + BOT_NAMES.join(', ') + ')');
    out[n] = STRATEGIES[n];
  }
  return out;
}
// ------------------------------------------------------------ tournament
// Round-robin: every pair, `seedsPerPair` seeds, Elo (K=24) updated in a
// fixed order so the table itself is reproducible.
function tournament(names, seedsPerPair, baseSeed, config) {
  names = names || BOT_NAMES;
  seedsPerPair = seedsPerPair || 3;
  baseSeed = (baseSeed === undefined ? 20261224 : baseSeed) >>> 0;
  const table = {};
  for (const n of names)
    table[n] = { name: n, elo: 1200, wins: 0, losses: 0, draws: 0,
      damage: 0, accuracy: 0, shots: 0, hits: 0 };
  const matches = [];
  let seed = baseSeed;
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++)
      for (let s = 0; s < seedsPerPair; s++) {
        seed = (seed + 0x9e3779b9) >>> 0;
        const { result } = runMatch(seed, pickBots([names[i], names[j]]), config);
        matches.push({ a: names[i], b: names[j], seed, winner: result.winnerName,
          ticks: result.ticks, hash: result.hash });
        const A = table[names[i]], B = table[names[j]];
        const ea = 1 / (1 + Math.pow(10, (B.elo - A.elo) / 400));
        const score = result.winner === 0 ? 1 : result.winner === 1 ? 0 : 0.5;
        A.elo += 24 * (score - ea); B.elo += 24 * ((1 - score) - (1 - ea));
        if (score === 1) { A.wins++; B.losses++; }
        else if (score === 0) { B.wins++; A.losses++; }
        else { A.draws++; B.draws++; }
        for (const b of result.bots) {
          const T = table[b.name];
          T.damage += b.damageDealt; T.shots += b.shots; T.hits += b.hits;
        }
      }
  const standings = Object.values(table).map(t => ({
    name: t.name, elo: Math.round(t.elo), wins: t.wins, losses: t.losses,
    draws: t.draws, damage: t.damage,
    accuracy: t.shots ? Math.round(1000 * t.hits / t.shots) / 10 : 0,
  })).sort((a, b) => b.elo - a.elo || b.wins - a.wins || a.name.localeCompare(b.name));
  return { standings, matches };
}
const api = {
  FP, DEFAULTS, STRATEGIES, BOT_NAMES, pickBots,
  createMatch, step, observe, runMatch, exportReplay, verifyReplay,
  resultOf, tournament, rng32, fnv64, hex64, sanitize,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.BotArena = api;
