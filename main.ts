// BotArena — headless front door (Node 22, standard library only).
//   node main.ts                          showcase duel + tournament + dossier
//   node main.ts --duel A B [--seed N]    one duel, prints result + replay hash
//   node main.ts --tournament [--seed N]  round-robin Elo table
//   node main.ts --verify replay.json     re-simulate a replay, check its hash
//   node main.ts --serve [port]           serve the browser arena
// The engine is game/arena.js, the same file the browser loads, so the
// hashes printed here are the hashes the page shows.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { buildDossier } from './vendor/makefun-game.ts';

const require = createRequire(import.meta.url);
const A: any = require('./game/arena.js');
const here = dirname(fileURLToPath(import.meta.url));
const args: string[] = process.argv.slice(2);
const flag = (name: string): string | null => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const seedArg = (): number => {
  const n = Number(flag('--seed'));
  return Number.isFinite(n) && flag('--seed') ? n >>> 0 : 42;
};
function printResult(r: any): void {
  console.log(`  ${r.winnerName ?? 'Nobody'} wins — ${r.reason}, ` +
    `${r.ticks} ticks, replay hash ${r.hash}`);
  for (const b of r.bots)
    console.log(`    ${b.name.padEnd(10)} hull ${String(b.hp).padStart(3)}  ` +
      `${b.hits}/${b.shots} hits (${b.accuracy}%)  damage ${b.damageDealt}  ` +
      `dashes ${b.dashes}  faults ${b.faults}`);
}
function duel(a: string, b: string, seed: number): any {
  console.log(`⚔  BotArena duel: ${a} vs ${b} (seed ${seed})`);
  const { result, replay } = A.runMatch(seed, A.pickBots([a, b]));
  printResult(result);
  const v = A.verifyReplay(replay);
  console.log(`  replay: ${replay.actions.length} recorded action rows, ` +
    `re-simulation from seed+inputs ${v.ok ? '✓ hash matches' : '✗ DIVERGES'}`);
  const out = flag('--replay-out');
  if (out) { writeFileSync(out, JSON.stringify(replay)); console.log('  replay written to ' + out); }
  return result;
}
function tournament(seed: number): void {
  console.log(`🏆 BotArena tournament — ${A.BOT_NAMES.length} bots, ` +
    `round-robin ×2 seeds (base seed ${seed})`);
  const t = A.tournament(A.BOT_NAMES, 2, seed);
  console.log('    #  bot          Elo   W–L–D    damage  acc%');
  t.standings.forEach((s: any, i: number) =>
    console.log(`    ${String(i + 1).padEnd(3)}${s.name.padEnd(13)}` +
      `${String(s.elo).padEnd(6)}${`${s.wins}–${s.losses}–${s.draws}`.padEnd(9)}` +
      `${String(s.damage).padEnd(8)}${s.accuracy}`));
  console.log(`  ${t.matches.length} matches, every one replayable from its seed.`);
}
async function serve(port: number): Promise<void> {
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
  createServer(async (req, res) => {
    const path = (req.url || '/').split('?')[0];
    const file = path === '/' ? 'index.html' : path.replace(/^\//, '');
    if (file !== 'index.html' && file !== 'arena.js') {
      res.writeHead(404); res.end('not found'); return;
    }
    try {
      const body = await readFile(join(here, 'game', file));
      res.writeHead(200, { 'Content-Type': types[file.slice(file.lastIndexOf('.'))] });
      res.end(body);
    } catch { res.writeHead(500); res.end('error'); }
  }).listen(port, () =>
    console.log('BotArena at http://localhost:' + port + '/  (Ctrl+C to stop)'));
}
// ------------------------------------------------- software PNG renderer
// Rasterizes real simulated match states (same geometry the canvas draws):
// grid, shrinking ring, pickups, shells, hulls with HP/energy bars.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const COLORS = [[255,180,84],[77,208,225],[255,107,129],[126,231,135],
  [199,146,234],[255,209,102],[142,202,230],[244,151,182]];
function renderPng(m: any, banner: string): Buffer {
  const W = 960, H = 540, px = new Uint8ClampedArray(W * H * 3);
  const put = (x: number, y: number, c: number[]) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
  };
  const rect = (x: number, y: number, w: number, h: number, c: number[]) => {
    for (let j = Math.floor(y); j < y + h; j++)
      for (let i = Math.floor(x); i < x + w; i++) put(i, j, c);
  };
  const disc = (x: number, y: number, r: number, c: number[]) => {
    for (let j = Math.floor(y - r); j <= y + r; j++)
      for (let i = Math.floor(x - r); i <= x + r; i++)
        if ((i - x) ** 2 + (j - y) ** 2 <= r * r) put(i, j, c);
  };
  const ring = (x: number, y: number, r: number, c: number[]) => {
    for (let a = 0; a < 6283; a += 4)
      disc(x + Math.cos(a / 1000) * r, y + Math.sin(a / 1000) * r, 2, c);
  };
  rect(0, 0, W, H, [14, 20, 36]);
  for (let x = 0; x <= W; x += 60) rect(x, 0, 1, H, [29, 39, 69]);
  for (let y = 0; y <= H; y += 60) rect(0, y, W, 1, [29, 39, 69]);
  ring(W / 2, H / 2, Math.min(m.ringR / A.FP, 700), [255, 107, 129]);
  for (const p of m.pickups)
    disc(p.x / A.FP, p.y / A.FP, 9, p.kind === 'repair' ? [126,231,135] : [255,209,102]);
  for (const p of m.projectiles)
    disc(p.x / A.FP, p.y / A.FP, 4, COLORS[p.owner]);
  m.bots.forEach((b: any, i: number) => {
    const x = b.x / A.FP, y = b.y / A.FP, h = b.heading / 1000;
    if (b.shield) ring(x, y, 25, [77, 208, 225]);
    disc(x, y, 16, b.alive ? COLORS[i] : [90, 90, 100]);
    disc(x + Math.cos(h) * 20, y + Math.sin(h) * 20, 7, b.alive ? COLORS[i] : [90,90,100]);
    disc(x, y, 6, [11, 15, 26]);
    rect(x - 24, y - 30, 48, 6, [42, 53, 84]);
    rect(x - 24, y - 30, 48 * Math.max(0, b.hp) / 100, 6,
      b.hp > 35 ? [126,231,135] : [255,107,129]);
    rect(x - 24, y + 24, 48 * b.energy / 100, 4, [255, 209, 102]);
  });
  if (banner) rect(0, H / 2 - 46, W, 92, [11, 15, 26]);
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++)
    Buffer.from(px.buffer, y * W * 3, W * 3).copy(raw, y * (1 + W * 3) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))]);
}
// Four real states: opening duel, mid-fight with shells out, a 4-bot
// free-for-all under the shrinking ring, and the final frame.
function screenshots(): { name: string; png: Buffer }[] {
  const grab = (names: string[], seed: number, until: (m: any) => boolean) => {
    const m = A.createMatch(seed, names);
    const rands = names.map((_, i) => A.rng32((seed ^ (0x9e3779b9 * (i + 1))) >>> 0));
    while (!m.over && !until(m))
      A.step(m, (b: any, o: any) => A.STRATEGIES[b.name](o, rands[b.id]));
    return m;
  };
  const opening = grab(['Predictor', 'Sniper'], 42, (m: any) => m.tick >= 90);
  const mid = grab(['Predictor', 'Berserker'], 7,
    (m: any) => m.tick > 300 && m.projectiles.length >= 2);
  const ffa = grab(['Predictor', 'Sniper', 'Weaver', 'Berserker'], 99,
    (m: any) => m.tick > 240 && m.bots.filter((b: any) => b.alive).length >= 3 &&
      m.projectiles.length >= 3);
  const final = grab(['Predictor', 'Kiter'], 42, () => false);
  return [
    { name: '01-opening-duel.png', png: renderPng(opening, '') },
    { name: '02-mid-fight.png', png: renderPng(mid, '') },
    { name: '03-free-for-all-ring.png', png: renderPng(ffa, '') },
    { name: '04-final-frame.png', png: renderPng(final, 'win') },
  ];
}
function writeOutput(): void {
  const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  mkdirSync(join(out, 'game'), { recursive: true });
  mkdirSync(join(out, 'screenshots'), { recursive: true });
  copyFileSync(join(here, 'game', 'index.html'), join(out, 'game', 'index.html'));
  copyFileSync(join(here, 'game', 'arena.js'), join(out, 'game', 'arena.js'));
  for (const s of screenshots())
    writeFileSync(join(out, 'screenshots', s.name), s.png);
  const dossier = buildDossier(out, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993, game_max_bytes: 50331648, game_path_max_bytes: 1000,
  });
  writeFileSync(join(out, 'dossier.json'), dossier);
  console.log('dossier: wrote ' + join(out, 'dossier.json') + ' (' +
    dossier.length + ' bytes, game/ + 4 screenshots)');
}
if (args.includes('--serve')) {
  const p = Number(flag('--serve'));
  serve(Number.isFinite(p) && p > 0 ? p : 8079);
} else if (args.includes('--duel')) {
  const i = args.indexOf('--duel');
  duel(args[i + 1] || 'Predictor', args[i + 2] || 'Sniper', seedArg());
} else if (args.includes('--tournament')) {
  tournament(seedArg());
} else if (args.includes('--verify')) {
  const file = flag('--verify');
  if (!file) { console.error('usage: node main.ts --verify replay.json'); process.exitCode = 2; }
  else {
    const v = A.verifyReplay(JSON.parse(readFileSync(file, 'utf8')));
    if (v.ok) { console.log('✓ replay verified — hash ' + v.result.hash); printResult(v.result); }
    else {
      console.log('✗ replay INVALID' +
        (v.divergeTick !== undefined ? ' — first divergence at tick ' + v.divergeTick : '') +
        (v.error ? ' — ' + v.error : ''));
      process.exitCode = 1;
    }
  }
} else {
  console.log('⚔  BOTARENA — replayable duel arena for autonomous bots\n');
  duel('Predictor', 'Sniper', 42);
  // Determinism proof, live: same seed twice, byte-identical hash.
  const h1 = A.runMatch(1234, A.pickBots(['Weaver', 'Kiter'])).result.hash;
  const h2 = A.runMatch(1234, A.pickBots(['Weaver', 'Kiter'])).result.hash;
  console.log(`  determinism: seed 1234 twice -> ${h1} / ${h2} ${h1 === h2 ? '✓ identical' : '✗ MISMATCH'}`);
  tournament(20261224);
  console.log('\n  Play it: open game/index.html, or node main.ts --serve');
  writeOutput();
}
