/**
 * Bot opponents. Pure like the engine: randomness comes in as `rand`, and the
 * caller owns any memory (the `habits` list) between rounds.
 */

import { getLegalActions } from "./engine.js";
import type { Action, ActionType, GameState, PlayerId } from "./types.js";

export type Rand = () => number;

/** One thing the bot saw its opponent do, with the situation they were in. */
export interface Habit {
  action: ActionType | "none";
  /** The opponent could fire that round. */
  armed: boolean;
  /** The bot could fire at the opponent that round. */
  threatened: boolean;
  /** The opponent had enough ammo for a double shot. */
  heavy: boolean;
}

export const pick = <T>(xs: T[], rand: Rand): T => xs[Math.floor(rand() * xs.length)]!;

export function legalList(state: GameState, me: PlayerId): Action[] {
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

/** Records what `foe` did this round, from the bot's (`me`) point of view. */
export function habitOf(state: GameState, me: PlayerId, foe: PlayerId, action: ActionType | "none"): Habit {
  const ammo = (id: PlayerId) => state.players.find((p) => p.id === id)?.ammo ?? 0;
  return {
    action,
    armed: ammo(foe) >= state.rules.fireCost,
    threatened: ammo(me) >= state.rules.fireCost,
    heavy: ammo(foe) >= state.rules.doubleFireCost,
  };
}

/** Smoothed share of past situations matching `when` in which the foe did `what`. */
function tendency(habits: Habit[], what: Habit["action"], when: (h: Habit) => boolean, prior: number): number {
  const seen = habits.filter(when);
  const hits = seen.filter((h) => h.action === what).length;
  return (hits + 2 * prior) / (seen.length + 2);
}

/**
 * Two-player bot that learns the foe's habits: how often they fire (single or
 * double) when armed, and how often they block (or Block 2) when the bot is
 * armed. A single shot only loses to Block and a double shot only loses to
 * Block 2, so it answers each expected shot with the matching block and picks
 * the shot that beats the block it expects. It still slips in a random legal
 * move now and then so it can't be farmed with one fixed pattern.
 */
export function habitBot(state: GameState, me: PlayerId, habits: Habit[], rand: Rand): Action {
  const options = legalList(state, me);
  const foe = state.players.find((p) => p.alive && p.id !== me);
  if (!foe || rand() < 0.12) return pick(options, rand);

  const legal = getLegalActions(state, me);
  const canFire = legal.fireTargets.includes(foe.id);
  const canDouble = legal.doubleFireTargets.includes(foe.id);
  const foeArmed = foe.ammo >= state.rules.fireCost;
  const foeHeavy = foe.ammo >= state.rules.doubleFireCost;
  const fire: Action = { type: "fire", targetId: foe.id };
  const double: Action = { type: "double_fire", targetId: foe.id };
  const now = (h: Habit) => h.armed === foeArmed && h.threatened === canFire && h.heavy === foeHeavy;

  if (foeArmed) {
    const pSingle = tendency(habits, "fire", now, 0.45);
    const pDouble = foeHeavy ? tendency(habits, "double_fire", now, 0.25) : 0;
    if (rand() < pSingle + pDouble) {
      // Expecting a shot. Bullets fired at each other cancel one-for-one, so:
      // vs a single, a double back wins outright, Block is safe, a single back just cancels;
      // vs a double, only Block 2 is safe, a double back cancels, and a single back still loses.
      const expectDouble = rand() < pDouble / (pSingle + pDouble);
      if (expectDouble) {
        if (legal.doubleBlock) return { type: "double_block" };
        if (canDouble) return double;
        return legal.reload ? { type: "reload" } : pick(options, rand);
      }
      if (canDouble && (rand() < 0.5 || !legal.block)) return double;
      if (legal.block) return { type: "block" };
      if (canFire) return fire;
      return legal.reload ? { type: "reload" } : pick(options, rand);
    }
  }

  if (canFire) {
    const pBlock = tendency(habits, "block", now, 0.4);
    const pBlock2 = canDouble ? tendency(habits, "double_block", now, 0.2) : 0;
    if (canDouble) {
      // A double shot beats Block, a single shot beats Block 2, and a foe who isn't blocking gets the cheap shot.
      if (rand() > pBlock + pBlock2) return fire;
      return rand() < pBlock / (pBlock + pBlock2) ? double : fire;
    }
    if (rand() > pBlock) return fire;
  }
  if (legal.reload) return { type: "reload" };
  // Full on ammo and the foe will probably block: fire anyway half the time, else hold.
  if (canFire && (rand() < 0.5 || !legal.block)) return canDouble && rand() < 0.5 ? double : fire;
  return legal.block ? { type: "block" } : pick(options, rand);
}

/** Any number of players: fires at anyone who has ammo, blocks if threatened, otherwise reloads. */
export function readerBot(s: GameState, me: PlayerId, r: Rand): Action {
  const legal = getLegalActions(s, me);
  const threats = s.players.filter((p) => p.alive && p.id !== me && p.ammo >= s.rules.fireCost);
  if (threats.length && r() < 0.5) {
    // Guard with Block 2 against anyone who could double shoot, else a plain block.
    const heavy = threats.some((p) => p.ammo >= s.rules.doubleFireCost);
    if (heavy && legal.doubleBlock && r() < 0.5) return { type: "double_block" };
    if (legal.block) return { type: "block" };
  }
  const armedTargets = legal.fireTargets.filter((t) => threats.some((p) => p.id === t));
  if (armedTargets.length && r() < 0.6) return { type: "fire", targetId: pick(armedTargets, r) };
  if (legal.reload) return { type: "reload" };
  return pick(legalList(s, me), r);
}
