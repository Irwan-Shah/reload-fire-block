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
}

export const pick = <T>(xs: T[], rand: Rand): T => xs[Math.floor(rand() * xs.length)]!;

export function legalList(state: GameState, me: PlayerId): Action[] {
  const legal = getLegalActions(state, me);
  const list: Action[] = [];
  if (legal.reload) list.push({ type: "reload" });
  if (legal.block) list.push({ type: "block" });
  for (const t of legal.fireTargets) list.push({ type: "fire", targetId: t });
  return list;
}

/** Records what `foe` did this round, from the bot's (`me`) point of view. */
export function habitOf(state: GameState, me: PlayerId, foe: PlayerId, action: ActionType | "none"): Habit {
  const ammo = (id: PlayerId) => state.players.find((p) => p.id === id)?.ammo ?? 0;
  return { action, armed: ammo(foe) >= state.rules.fireCost, threatened: ammo(me) >= state.rules.fireCost };
}

/** Smoothed share of past situations matching `when` in which the foe did `what`. */
function tendency(habits: Habit[], what: Habit["action"], when: (h: Habit) => boolean, prior: number): number {
  const seen = habits.filter(when);
  const hits = seen.filter((h) => h.action === what).length;
  return (hits + 2 * prior) / (seen.length + 2);
}

/**
 * Two-player bot that learns the foe's habits: how often they fire when armed,
 * and how often they block when the bot is armed. It still slips in a random
 * legal move now and then so it can't be farmed with one fixed pattern.
 */
export function habitBot(state: GameState, me: PlayerId, habits: Habit[], rand: Rand): Action {
  const options = legalList(state, me);
  const foe = state.players.find((p) => p.alive && p.id !== me);
  if (!foe || rand() < 0.12) return pick(options, rand);

  const legal = getLegalActions(state, me);
  const canFire = legal.fireTargets.includes(foe.id);
  const foeArmed = foe.ammo >= state.rules.fireCost;
  const fire: Action = { type: "fire", targetId: foe.id };
  const now = (h: Habit) => h.armed === foeArmed && h.threatened === canFire;

  if (foeArmed) {
    const pFire = tendency(habits, "fire", now, 0.45);
    if (rand() < pFire) {
      // Expecting a shot: block it, or trade shots, or gamble on a reload.
      if (legal.block) return { type: "block" };
      if (canFire) return fire;
      return legal.reload ? { type: "reload" } : pick(options, rand);
    }
  }

  if (canFire) {
    const pBlock = tendency(habits, "block", now, 0.4);
    if (rand() > pBlock) return fire;
  }
  if (legal.reload) return { type: "reload" };
  // Full on ammo and the foe will probably block: fire anyway half the time, else hold.
  if (canFire && (rand() < 0.5 || !legal.block)) return fire;
  return legal.block ? { type: "block" } : pick(options, rand);
}
