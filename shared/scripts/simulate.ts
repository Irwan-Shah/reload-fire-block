/**
 * Plays thousands of bot games to sanity-check the rules: do games end?
 * How long do they last? Does any strategy dominate? Run it again every
 * time you change a number in rules.ts.
 *
 *   npm run simulate
 *   npm run simulate -- --games 20000 --players 4 --bots random,turtle,aggro,random
 *   npm run simulate -- --hp 3 --maxBlocks 3
 */

import { parseArgs } from "node:util";
import {
  alivePlayers,
  createGame,
  getLegalActions,
  resolveRound,
  type Action,
  type ActionMap,
  type GameState,
  type PlayerId,
  type Rules,
} from "../src/index.js";

type Bot = (state: GameState, me: PlayerId, rand: () => number) => Action;

const pick = <T>(xs: T[], rand: () => number): T => xs[Math.floor(rand() * xs.length)]!;

function legalList(state: GameState, me: PlayerId): Action[] {
  const legal = getLegalActions(state, me);
  const list: Action[] = [];
  if (legal.reload) list.push({ type: "reload" });
  if (legal.block) list.push({ type: "block" });
  if (legal.doubleBlock) list.push({ type: "double_block" });
  for (const t of legal.fireTargets) list.push({ type: "fire", targetId: t });
  for (const t of legal.doubleFireTargets) list.push({ type: "double_fire", targetId: t });
  for (const pair of legal.splitFirePairs) list.push({ type: "split_fire", targetIds: pair });
  return list;
}

const BOTS: Record<string, Bot> = {
  /** Any legal move, uniformly. */
  random: (s, me, r) => pick(legalList(s, me), r),

  /** Blocks whenever allowed, else reloads, else fires. Tests the anti-stall rules. */
  turtle: (s, me, r) => {
    const legal = getLegalActions(s, me);
    if (legal.block) return { type: "block" };
    if (legal.reload) return { type: "reload" };
    return { type: "fire", targetId: pick(legal.fireTargets, r) };
  },

  /** Fires whenever it can, otherwise reloads (or blocks if full). */
  aggro: (s, me, r) => {
    const legal = getLegalActions(s, me);
    if (legal.doubleFireTargets.length) return { type: "double_fire", targetId: pick(legal.doubleFireTargets, r) };
    if (legal.fireTargets.length) return { type: "fire", targetId: pick(legal.fireTargets, r) };
    return legal.reload ? { type: "reload" } : { type: "block" };
  },

  /** Fires at anyone who has ammo; blocks if threatened; otherwise reloads. */
  reader: (s, me, r) => {
    const legal = getLegalActions(s, me);
    const threats = s.players.filter((p) => p.alive && p.id !== me && p.ammo >= s.rules.fireCost);
    if (threats.length && r() < 0.5) {
      // Guard with Block 2 against anyone who could double shoot, else plain block.
      const doubleThreat = threats.some((p) => p.ammo >= s.rules.doubleFireCost);
      if (doubleThreat && legal.doubleBlock && r() < 0.5) return { type: "double_block" };
      if (legal.block) return { type: "block" };
    }
    const armedTargets = legal.fireTargets.filter((t) => threats.some((p) => p.id === t));
    if (armedTargets.length && r() < 0.6) return { type: "fire", targetId: pick(armedTargets, r) };
    if (legal.reload) return { type: "reload" };
    return pick(legalList(s, me), r);
  },
};

/** Small seeded RNG (mulberry32) so runs are reproducible. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const { values } = parseArgs({
  options: {
    games: { type: "string", default: "10000" },
    players: { type: "string", default: "2" },
    bots: { type: "string" },
    seed: { type: "string", default: "42" },
    hp: { type: "string" },
    maxAmmo: { type: "string" },
    maxBlocks: { type: "string" },
    maxRounds: { type: "string" },
  },
});

const games = Number(values.games);
const nPlayers = Number(values.players);
const botNames = (values.bots ?? Array(nPlayers).fill("random").join(",")).split(",");
if (botNames.length !== nPlayers) throw new Error(`--bots must list ${nPlayers} bots`);
for (const b of botNames) if (!BOTS[b]) throw new Error(`Unknown bot "${b}". Try: ${Object.keys(BOTS).join(", ")}`);

const rules: Partial<Rules> = {};
if (values.hp) rules.startingHp = Number(values.hp);
if (values.maxAmmo) rules.maxAmmo = Number(values.maxAmmo);
if (values.maxBlocks) rules.maxConsecutiveBlocks = Number(values.maxBlocks);
if (values.maxRounds) rules.maxRounds = Number(values.maxRounds);

const rand = rng(Number(values.seed));
const wins = new Map<string, number>();
const reasons = new Map<string, number>();
let totalRounds = 0;
let longest = 0;

for (let g = 0; g < games; g++) {
  const players = botNames.map((b, i) => ({ id: `${i + 1}:${b}`, name: b }));
  let state = createGame(players, rules);
  while (state.status === "playing") {
    const actions: ActionMap = {};
    for (const p of alivePlayers(state)) {
      actions[p.id] = BOTS[p.name]!(state, p.id, rand);
    }
    state = resolveRound(state, actions).state;
  }
  totalRounds += state.round;
  longest = Math.max(longest, state.round);
  reasons.set(state.endReason!, (reasons.get(state.endReason!) ?? 0) + 1);
  const key = state.winnerId ?? "draw";
  wins.set(key, (wins.get(key) ?? 0) + 1);
}

const pct = (n: number) => `${((100 * n) / games).toFixed(1)}%`.padStart(6);
console.log(`\n${games} games · ${nPlayers} players · bots: ${botNames.join(", ")}`);
console.log(`Rules: ${JSON.stringify(createGame(botNames.map((b, i) => ({ id: `${i}`, name: b })), rules).rules)}\n`);
console.log(`Average length: ${(totalRounds / games).toFixed(1)} rounds (longest ${longest})\n`);
console.log("Outcome:");
for (const [k, v] of [...wins.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${pct(v)}  ${k}`);
console.log("\nEnd reason:");
for (const [k, v] of reasons) console.log(`  ${pct(v)}  ${k}`);
console.log("");
