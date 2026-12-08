/**
 * Core data types for the game engine.
 *
 * These types are shared by the server (which runs the engine) and the
 * client (which renders state and can pre-check moves for nicer UX).
 * Nothing in here knows about sockets, timers or React.
 */

export type PlayerId = string;

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/** Every tunable number lives here, so playtesting never means editing logic. */
export interface Rules {
  startingHp: number;
  startingAmmo: number;
  ammoPerReload: number;
  /** Reload is not allowed when ammo is already at this value. */
  maxAmmo: number;
  fireCost: number;
  fireDamage: number;
  /** Ammo spent by a double shot or a split shot (two bullets). */
  doubleFireCost: number;
  /** Anti-stall: a player may block at most this many rounds in a row. */
  maxConsecutiveBlocks: number;
  /** Anti-stall: the game ends in a draw after this many rounds. */
  maxRounds: number;
  minPlayers: number;
  maxPlayers: number;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type Action =
  | { type: "reload" }
  | { type: "block" }
  | { type: "fire"; targetId: PlayerId }
  /** Two bullets at one target. Only `double_block` stops it. */
  | { type: "double_fire"; targetId: PlayerId }
  /** One bullet at each of two different targets (each a normal single shot). */
  | { type: "split_fire"; targetIds: [PlayerId, PlayerId] }
  /** Stops double shots only. Single bullets still hit. */
  | { type: "double_block" };

export type ActionType = Action["type"];

/**
 * What a player actually "did" in a resolved round. `none` means they did
 * not submit in time (or were disconnected): they gain nothing and defend
 * nothing.
 */
export type ResolvedAction = Action | { type: "none" };

/** Actions submitted for one round, keyed by player. Missing = `none`. */
export type ActionMap = Partial<Record<PlayerId, Action>>;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface PlayerState {
  id: PlayerId;
  name: string;
  hp: number;
  ammo: number;
  alive: boolean;
  /** How many rounds in a row this player has blocked (for the block limit). */
  blockStreak: number;
}

export type GameStatus = "playing" | "finished";

export type EndReason =
  | "last_standing" // exactly one player left: they win
  | "all_eliminated" // everyone remaining died in the same round: draw
  | "round_limit"; // maxRounds reached with 2+ alive: draw

export interface GameState {
  /** The round currently being played (starts at 1). */
  round: number;
  players: PlayerState[];
  status: GameStatus;
  /** Set when status is "finished"; null means a draw. */
  winnerId: PlayerId | null;
  endReason: EndReason | null;
  rules: Rules;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type ActionErrorCode =
  | "GAME_OVER"
  | "UNKNOWN_PLAYER"
  | "PLAYER_ELIMINATED"
  | "NOT_ENOUGH_AMMO"
  | "INVALID_TARGET"
  | "AMMO_FULL"
  | "BLOCK_LIMIT"
  | "SAME_TARGET";

export type ValidationResult = { ok: true } | { ok: false; code: ActionErrorCode };

/** What a player may do right now; handy for enabling/disabling UI buttons. */
export interface LegalActions {
  reload: boolean;
  block: boolean;
  /** Ids of players this player may fire at (empty = cannot fire). */
  fireTargets: PlayerId[];
  /** Ids this player may double-shoot (empty = cannot). */
  doubleFireTargets: PlayerId[];
  /** Pairs of ids this player may split-shoot (empty = cannot). */
  splitFirePairs: [PlayerId, PlayerId][];
  doubleBlock: boolean;
}

// ---------------------------------------------------------------------------
// Round results
// ---------------------------------------------------------------------------

/**
 * A step-by-step story of what happened in a round. The client can play
 * these back in order as animations ("Aisyah reloads", "Ben fires at Aisyah",
 * "Aisyah is hit", ...).
 */
export type RoundEvent =
  | { type: "reloaded"; playerId: PlayerId; ammo: number }
  | { type: "blocked"; playerId: PlayerId }
  | { type: "double_blocked"; playerId: PlayerId }
  | { type: "idle"; playerId: PlayerId }
  | { type: "fired"; shooterId: PlayerId; targetId: PlayerId; bullets: 1 | 2 }
  /** Two players shot at each other: this many bullets from EACH side met head-on and were destroyed. */
  | { type: "shots_collided"; playerIds: [PlayerId, PlayerId]; bullets: number }
  /**
   * `bullets` is what was left of this shooter's volley after collisions.
   * `incoming` is every bullet that reached the target this round, from all
   * shooters: Block stops a pile of exactly 1, Block 2 a pile of exactly 2.
   */
  | { type: "shot_blocked"; shooterId: PlayerId; targetId: PlayerId; bullets: 1 | 2; incoming: number }
  | {
      type: "hit";
      shooterId: PlayerId;
      targetId: PlayerId;
      bullets: 1 | 2;
      incoming: number;
      damage: number;
      hpLeft: number;
    }
  | { type: "eliminated"; playerId: PlayerId };

export interface RoundResult {
  /** The round that was just resolved. */
  round: number;
  /** Every alive player's revealed action (including `none`). */
  actions: Record<PlayerId, ResolvedAction>;
  events: RoundEvent[];
  /** State after resolution: either the next round, or a finished game. */
  state: GameState;
}

export interface NewPlayer {
  id: PlayerId;
  name: string;
}
