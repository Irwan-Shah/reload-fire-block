/**
 * The game engine: pure functions only.
 *
 *   createGame(players, rules?)        -> GameState
 *   validateAction(state, id, action)  -> ok | error code
 *   getLegalActions(state, id)         -> what buttons to enable
 *   resolveRound(state, actions)       -> { actions, events, state }
 *
 * "Pure" means: no sockets, no timers, no Date.now(), no Math.random(), and
 * the input state is never mutated. The same inputs always give the same
 * output, which is what makes this easy to unit-test and safe to share
 * between server and client.
 */

import { makeRules } from "./rules.js";
import type {
  Action,
  ActionErrorCode,
  ActionMap,
  GameState,
  LegalActions,
  NewPlayer,
  PlayerId,
  PlayerState,
  ResolvedAction,
  RoundEvent,
  RoundResult,
  Rules,
  ValidationResult,
} from "./types.js";

/** Thrown when the engine is called with input that should never reach it. */
export class EngineError extends Error {
  constructor(
    public readonly code: ActionErrorCode | "INVALID_SETUP",
    message: string,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export function createGame(players: NewPlayer[], ruleOverrides: Partial<Rules> = {}): GameState {
  const rules = makeRules(ruleOverrides);

  if (players.length < rules.minPlayers || players.length > rules.maxPlayers) {
    throw new EngineError(
      "INVALID_SETUP",
      `Need ${rules.minPlayers}-${rules.maxPlayers} players, got ${players.length}`,
    );
  }
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length) {
    throw new EngineError("INVALID_SETUP", "Player ids must be unique");
  }

  return {
    round: 1,
    players: players.map((p) => ({
      id: p.id,
      name: p.name,
      hp: rules.startingHp,
      ammo: rules.startingAmmo,
      alive: true,
      blockStreak: 0,
    })),
    status: "playing",
    winnerId: null,
    endReason: null,
    rules,
  };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function getPlayer(state: GameState, id: PlayerId): PlayerState | undefined {
  return state.players.find((p) => p.id === id);
}

export function alivePlayers(state: GameState): PlayerState[] {
  return state.players.filter((p) => p.alive);
}

/**
 * Is this action legal for this player right now?
 *
 * Note what is NOT checked here: "already submitted this round" and "wrong
 * round number". Those depend on the room's collection phase, not on the
 * game rules, so they belong to the room manager on the server.
 */
export function validateAction(state: GameState, playerId: PlayerId, action: Action): ValidationResult {
  if (state.status !== "playing") return fail("GAME_OVER");

  const player = getPlayer(state, playerId);
  if (!player) return fail("UNKNOWN_PLAYER");
  if (!player.alive) return fail("PLAYER_ELIMINATED");

  const { rules } = state;
  switch (action.type) {
    case "reload":
      return player.ammo >= rules.maxAmmo ? fail("AMMO_FULL") : OK;

    case "block":
    case "double_block":
      return player.blockStreak >= rules.maxConsecutiveBlocks ? fail("BLOCK_LIMIT") : OK;

    case "fire": {
      if (player.ammo < rules.fireCost) return fail("NOT_ENOUGH_AMMO");
      return isValidTarget(state, player, action.targetId) ? OK : fail("INVALID_TARGET");
    }

    case "double_fire": {
      if (player.ammo < rules.doubleFireCost) return fail("NOT_ENOUGH_AMMO");
      return isValidTarget(state, player, action.targetId) ? OK : fail("INVALID_TARGET");
    }

    case "split_fire": {
      if (player.ammo < rules.doubleFireCost) return fail("NOT_ENOUGH_AMMO");
      // The payload comes off a socket, so do not trust its shape.
      if (!Array.isArray(action.targetIds) || action.targetIds.length !== 2) {
        return fail("INVALID_TARGET");
      }
      const [first, second] = action.targetIds;
      if (first === second) return fail("SAME_TARGET");
      if (!isValidTarget(state, player, first) || !isValidTarget(state, player, second)) {
        return fail("INVALID_TARGET");
      }
      return OK;
    }

    default: {
      // If a new action type is added to the union and not handled above,
      // TypeScript reports an error on this line.
      const unhandled: never = action;
      throw new EngineError("INVALID_SETUP", `Unknown action ${JSON.stringify(unhandled)}`);
    }
  }
}

export function getLegalActions(state: GameState, playerId: PlayerId): LegalActions {
  const fireTargets = state.players
    .filter((t) => validateAction(state, playerId, { type: "fire", targetId: t.id }).ok)
    .map((t) => t.id);

  const doubleFireTargets = state.players
    .filter((t) => validateAction(state, playerId, { type: "double_fire", targetId: t.id }).ok)
    .map((t) => t.id);

  const splitFirePairs: [PlayerId, PlayerId][] = [];
  for (let i = 0; i < state.players.length; i++) {
    for (let j = i + 1; j < state.players.length; j++) {
      const a = state.players[i]!.id;
      const b = state.players[j]!.id;
      if (validateAction(state, playerId, { type: "split_fire", targetIds: [a, b] }).ok) {
        splitFirePairs.push([a, b]);
      }
    }
  }

  return {
    reload: validateAction(state, playerId, { type: "reload" }).ok,
    block: validateAction(state, playerId, { type: "block" }).ok,
    fireTargets,
    doubleFireTargets,
    splitFirePairs,
    doubleBlock: validateAction(state, playerId, { type: "double_block" }).ok,
  };
}

// ---------------------------------------------------------------------------
// Round resolution
// ---------------------------------------------------------------------------

/**
 * Resolve one round of simultaneous actions.
 *
 * Every action is judged against the state at the START of the round, so
 * the order players submitted in never matters. Steps:
 *
 *   1. Apply each player's own action (reload gains ammo, fire spends it,
 *      block/idle update the block streak).
 *   2. Deliver shots:
 *      a. Bullets two players fire at each other collide one-for-one. Equal
 *         amounts cancel out; the bigger volley's leftover bullets carry on.
 *      b. Bullets from everyone reaching the same target add up into a pile.
 *         Block stops a pile of exactly 1, Block 2 a pile of exactly 2, and
 *         nothing stops 3 or more. A blocked pile is blocked whole.
 *      c. Each volley that gets through deals `fireDamage` (a double shot
 *         still counts as one hit).
 *   3. Eliminate anyone at 0 HP.
 *   4. Check for game over; otherwise advance to the next round.
 *
 * Alive players missing from `actions` count as `none` (timed out).
 * Illegal actions throw: the server must validate before storing them.
 */
export function resolveRound(state: GameState, actions: ActionMap): RoundResult {
  if (state.status !== "playing") {
    throw new EngineError("GAME_OVER", "Cannot resolve a round of a finished game");
  }

  for (const [playerId, action] of Object.entries(actions)) {
    if (!action) continue;
    const check = validateAction(state, playerId, action);
    if (!check.ok) {
      throw new EngineError(check.code, `Illegal action from ${playerId}: ${JSON.stringify(action)}`);
    }
  }

  const next: GameState = structuredClone(state);
  const { rules } = next;
  const contenders = next.players.filter((p) => p.alive);
  const events: RoundEvent[] = [];
  const resolved: Record<PlayerId, ResolvedAction> = {};
  const volleys: Volley[] = [];

  // 1. Each player's own action.
  for (const player of contenders) {
    const action: ResolvedAction = actions[player.id] ?? { type: "none" };
    resolved[player.id] = action;

    switch (action.type) {
      case "reload":
        player.ammo = Math.min(rules.maxAmmo, player.ammo + rules.ammoPerReload);
        player.blockStreak = 0;
        events.push({ type: "reloaded", playerId: player.id, ammo: player.ammo });
        break;
      case "block":
        player.blockStreak += 1;
        events.push({ type: "blocked", playerId: player.id });
        break;
      case "double_block":
        player.blockStreak += 1;
        events.push({ type: "double_blocked", playerId: player.id });
        break;
      case "fire":
        player.ammo -= rules.fireCost;
        player.blockStreak = 0;
        volleys.push({ shooterId: player.id, targetId: action.targetId, bullets: 1 });
        break;
      case "double_fire":
        player.ammo -= rules.doubleFireCost;
        player.blockStreak = 0;
        volleys.push({ shooterId: player.id, targetId: action.targetId, bullets: 2 });
        break;
      case "split_fire":
        player.ammo -= rules.doubleFireCost;
        player.blockStreak = 0;
        for (const targetId of action.targetIds) {
          volleys.push({ shooterId: player.id, targetId, bullets: 1 });
        }
        break;
      case "none":
        player.blockStreak = 0;
        events.push({ type: "idle", playerId: player.id });
        break;
    }
  }

  // 2. Deliver shots. Story order: every `fired`, then collisions, then each volley's outcome.
  for (const v of volleys) {
    events.push({ type: "fired", ...v });
  }

  // 2a. Head-on: bullets two players aim at each other cancel one-for-one.
  // Each shooter sends at most one volley per target, so each pair meets once.
  const left = volleys.map((v) => v.bullets as number);
  volleys.forEach((v, i) => {
    const j = volleys.findIndex((w, k) => k > i && w.shooterId === v.targetId && w.targetId === v.shooterId);
    if (j < 0) return;
    const cancelled = Math.min(left[i]!, left[j]!);
    left[i]! -= cancelled;
    left[j]! -= cancelled;
    events.push({ type: "shots_collided", playerIds: [v.shooterId, v.targetId], bullets: cancelled });
  });

  // 2b. Pile up what got through at each target.
  const incoming = new Map<PlayerId, number>();
  volleys.forEach((v, i) => incoming.set(v.targetId, (incoming.get(v.targetId) ?? 0) + left[i]!));

  // 2c. Judge each pile against the target's own move.
  volleys.forEach((v, i) => {
    const bullets = left[i]!;
    if (bullets === 0) return; // destroyed in a collision
    const target = contenders.find((p) => p.id === v.targetId);
    if (!target) return; // unreachable: validated above

    const pile = incoming.get(target.id)!;
    const move = resolved[target.id]?.type;
    const stopped = (pile === 1 && move === "block") || (pile === 2 && move === "double_block");
    const outcome = { shooterId: v.shooterId, targetId: v.targetId, bullets: bullets as 1 | 2, incoming: pile };
    if (stopped) {
      events.push({ type: "shot_blocked", ...outcome });
    } else {
      target.hp = Math.max(0, target.hp - rules.fireDamage);
      events.push({ type: "hit", ...outcome, damage: rules.fireDamage, hpLeft: target.hp });
    }
  });

  // 3. Eliminations.
  for (const player of contenders) {
    if (player.hp <= 0) {
      player.alive = false;
      events.push({ type: "eliminated", playerId: player.id });
    }
  }

  // 4. Game over?
  const survivors = next.players.filter((p) => p.alive);
  const [onlySurvivor] = survivors;
  if (survivors.length === 1 && onlySurvivor) {
    finish(next, onlySurvivor.id, "last_standing");
  } else if (survivors.length === 0) {
    finish(next, null, "all_eliminated");
  } else if (next.round >= rules.maxRounds) {
    finish(next, null, "round_limit");
  } else {
    next.round += 1;
  }

  return { round: state.round, actions: resolved, events, state: next };
}

/**
 * Remove a player who left mid-game (the server calls this on disconnect).
 * They are eliminated at once and the game ends if that leaves 0 or 1 players.
 * It does not advance the round: the round in progress carries on without them.
 * A player who is already out, or a finished game, comes back unchanged.
 */
export function forfeitPlayer(state: GameState, playerId: PlayerId): GameState {
  const player = getPlayer(state, playerId);
  if (!player) throw new EngineError("UNKNOWN_PLAYER", `Unknown player ${playerId}`);
  if (state.status !== "playing" || !player.alive) return state;

  const next: GameState = structuredClone(state);
  const leaver = getPlayer(next, playerId)!;
  leaver.alive = false;
  leaver.hp = 0;

  const survivors = alivePlayers(next);
  const [onlySurvivor] = survivors;
  if (survivors.length === 1 && onlySurvivor) finish(next, onlySurvivor.id, "last_standing");
  else if (survivors.length === 0) finish(next, null, "all_eliminated");
  return next;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const OK: ValidationResult = { ok: true };

/** One group of bullets from one shooter at one target. */
interface Volley {
  shooterId: PlayerId;
  targetId: PlayerId;
  bullets: 1 | 2;
}

function isValidTarget(state: GameState, shooter: PlayerState, targetId: PlayerId): boolean {
  const target = getPlayer(state, targetId);
  return !!target && target.alive && target.id !== shooter.id;
}

function fail(code: ActionErrorCode): ValidationResult {
  return { ok: false, code };
}

function finish(state: GameState, winnerId: PlayerId | null, reason: GameState["endReason"]): void {
  state.status = "finished";
  state.winnerId = winnerId;
  state.endReason = reason;
}
