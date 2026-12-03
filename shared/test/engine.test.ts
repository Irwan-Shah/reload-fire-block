import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULES,
  EngineError,
  createGame,
  getLegalActions,
  resolveRound,
  validateAction,
  type GameState,
  type PlayerState,
  type Rules,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RELOAD = { type: "reload" } as const;
const BLOCK = { type: "block" } as const;
const fire = (targetId: string) => ({ type: "fire", targetId }) as const;

function game(n = 2, rules: Partial<Rules> = {}): GameState {
  const names = ["Aisyah", "Ben", "Chong", "Devi", "Eli", "Farah"];
  return createGame(
    names.slice(0, n).map((name) => ({ id: name[0]!.toLowerCase(), name })),
    rules,
  );
}

/** Return a copy of the state with some players' fields overridden. */
function patch(state: GameState, changes: Record<string, Partial<PlayerState>>): GameState {
  return {
    ...state,
    players: state.players.map((p) => ({ ...p, ...changes[p.id] })),
  };
}

const player = (state: GameState, id: string) => state.players.find((p) => p.id === id)!;

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

describe("createGame", () => {
  it("starts everyone with the configured hp and ammo at round 1", () => {
    const g = game(3);
    expect(g.round).toBe(1);
    expect(g.status).toBe("playing");
    for (const p of g.players) {
      expect(p).toMatchObject({
        hp: DEFAULT_RULES.startingHp,
        ammo: DEFAULT_RULES.startingAmmo,
        alive: true,
        blockStreak: 0,
      });
    }
  });

  it("rejects too few or too many players", () => {
    expect(() => game(1)).toThrow(EngineError);
    expect(() =>
      createGame(Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }))),
    ).toThrow(EngineError);
  });

  it("rejects duplicate ids", () => {
    expect(() =>
      createGame([
        { id: "x", name: "One" },
        { id: "x", name: "Two" },
      ]),
    ).toThrow(/unique/);
  });

  it("applies rule overrides and validates them", () => {
    expect(game(2, { startingHp: 3 }).players[0]!.hp).toBe(3);
    expect(() => game(2, { startingAmmo: 9, maxAmmo: 3 })).toThrow();
    expect(() => game(2, { maxRounds: 0 })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// validateAction / getLegalActions
// ---------------------------------------------------------------------------

describe("validateAction", () => {
  it("does not allow firing with no ammo (the turn-1 rule falls out naturally)", () => {
    expect(validateAction(game(), "a", fire("b"))).toEqual({ ok: false, code: "NOT_ENOUGH_AMMO" });
  });

  it("allows firing at a living opponent once you have ammo", () => {
    const g = patch(game(), { a: { ammo: 1 } });
    expect(validateAction(g, "a", fire("b"))).toEqual({ ok: true });
  });

  it("rejects firing at yourself, unknown players and eliminated players", () => {
    const g = patch(game(3), { a: { ammo: 1 }, c: { alive: false, hp: 0 } });
    expect(validateAction(g, "a", fire("a"))).toMatchObject({ code: "INVALID_TARGET" });
    expect(validateAction(g, "a", fire("zzz"))).toMatchObject({ code: "INVALID_TARGET" });
    expect(validateAction(g, "a", fire("c"))).toMatchObject({ code: "INVALID_TARGET" });
  });

  it("rejects reloading at max ammo", () => {
    const g = patch(game(), { a: { ammo: DEFAULT_RULES.maxAmmo } });
    expect(validateAction(g, "a", RELOAD)).toMatchObject({ code: "AMMO_FULL" });
  });

  it("enforces the consecutive block limit", () => {
    const g = patch(game(), { a: { blockStreak: DEFAULT_RULES.maxConsecutiveBlocks } });
    expect(validateAction(g, "a", BLOCK)).toMatchObject({ code: "BLOCK_LIMIT" });
  });

  it("rejects unknown and eliminated players, and finished games", () => {
    const g = patch(game(), { b: { alive: false, hp: 0 } });
    expect(validateAction(g, "nobody", RELOAD)).toMatchObject({ code: "UNKNOWN_PLAYER" });
    expect(validateAction(g, "b", RELOAD)).toMatchObject({ code: "PLAYER_ELIMINATED" });
    expect(validateAction({ ...g, status: "finished" }, "a", RELOAD)).toMatchObject({
      code: "GAME_OVER",
    });
  });
});

describe("getLegalActions", () => {
  it("on round 1 only allows reload and block", () => {
    expect(getLegalActions(game(3), "a")).toEqual({ reload: true, block: true, fireTargets: [] });
  });

  it("lists every living opponent as a fire target", () => {
    const g = patch(game(4), { a: { ammo: 1 }, c: { alive: false, hp: 0 } });
    expect(getLegalActions(g, "a").fireTargets).toEqual(["b", "d"]);
  });
});

// ---------------------------------------------------------------------------
// resolveRound
// ---------------------------------------------------------------------------

describe("resolveRound", () => {
  it("reload adds ammo and advances the round", () => {
    const { state, events } = resolveRound(game(), { a: RELOAD, b: RELOAD });
    expect(player(state, "a").ammo).toBe(1);
    expect(player(state, "b").ammo).toBe(1);
    expect(state.round).toBe(2);
    expect(events).toContainEqual({ type: "reloaded", playerId: "a", ammo: 1 });
  });

  it("does not mutate the input state", () => {
    const before = game();
    const snapshot = structuredClone(before);
    resolveRound(before, { a: RELOAD, b: BLOCK });
    expect(before).toEqual(snapshot);
  });

  it("fire beats reload: the reloader is hit and eliminated", () => {
    const g = patch(game(), { a: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("b"), b: RELOAD });
    expect(player(state, "a").ammo).toBe(0);
    expect(player(state, "b").alive).toBe(false);
    expect(events).toContainEqual({ type: "eliminated", playerId: "b" });
    expect(state).toMatchObject({ status: "finished", winnerId: "a", endReason: "last_standing" });
  });

  it("block beats fire: the shot is stopped but the ammo is still spent", () => {
    const g = patch(game(), { a: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("b"), b: BLOCK });
    expect(player(state, "a").ammo).toBe(0);
    expect(player(state, "b")).toMatchObject({ alive: true, hp: 1 });
    expect(events).toContainEqual({ type: "shot_blocked", shooterId: "a", targetId: "b" });
    expect(state.status).toBe("playing");
  });

  it("one block stops every shot aimed at that player", () => {
    const g = patch(game(3), { a: { ammo: 1 }, c: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("b"), b: BLOCK, c: fire("b") });
    expect(player(state, "b").alive).toBe(true);
    expect(events.filter((e) => e.type === "shot_blocked")).toHaveLength(2);
  });

  it("mutual fire: both players are hit (a draw in a 1v1)", () => {
    const g = patch(game(), { a: { ammo: 1 }, b: { ammo: 1 } });
    const { state } = resolveRound(g, { a: fire("b"), b: fire("a") });
    expect(player(state, "a").alive).toBe(false);
    expect(player(state, "b").alive).toBe(false);
    expect(state).toMatchObject({ status: "finished", winnerId: null, endReason: "all_eliminated" });
  });

  it("a player who is shot still gets their own shot off", () => {
    const g = patch(game(3), { a: { ammo: 1 }, b: { ammo: 1 } });
    // a shoots b, b shoots c, c reloads: b and c both go down
    const { state } = resolveRound(g, { a: fire("b"), b: fire("c"), c: RELOAD });
    expect(player(state, "b").alive).toBe(false);
    expect(player(state, "c").alive).toBe(false);
    expect(state.winnerId).toBe("a");
  });

  it("damage from several shooters stacks when there is more HP", () => {
    const g = patch(game(3, { startingHp: 3 }), { a: { ammo: 1 }, b: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("c"), b: fire("c"), c: RELOAD });
    expect(player(state, "c")).toMatchObject({ hp: 1, alive: true });
    expect(events.filter((e) => e.type === "hit")).toHaveLength(2);
  });

  it("missing actions count as 'none': no ammo gained, no protection", () => {
    const g = patch(game(), { a: { ammo: 1 } });
    const { state, actions, events } = resolveRound(g, { a: fire("b") });
    expect(actions.b).toEqual({ type: "none" });
    expect(events).toContainEqual({ type: "idle", playerId: "b" });
    expect(player(state, "b").alive).toBe(false);
  });

  it("caps ammo at maxAmmo even with a big reload", () => {
    const g = patch(game(2, { ammoPerReload: 2, maxAmmo: 3 }), { a: { ammo: 2 } });
    const { state } = resolveRound(g, { a: RELOAD, b: RELOAD });
    expect(player(state, "a").ammo).toBe(3);
  });

  it("tracks the block streak and resets it on any other action", () => {
    let g = game();
    g = resolveRound(g, { a: BLOCK, b: RELOAD }).state;
    g = resolveRound(g, { a: BLOCK, b: RELOAD }).state;
    expect(player(g, "a").blockStreak).toBe(2);
    expect(validateAction(g, "a", BLOCK)).toMatchObject({ code: "BLOCK_LIMIT" });

    g = resolveRound(g, { a: RELOAD, b: RELOAD }).state;
    expect(player(g, "a").blockStreak).toBe(0);
    expect(validateAction(g, "a", BLOCK)).toEqual({ ok: true });
  });

  it("ends in a draw at the round limit if 2+ players are still alive", () => {
    let g = game(2, { maxRounds: 3 });
    for (let i = 0; i < 3; i++) {
      // nobody ever fires; alternate so neither hits the block limit
      g = resolveRound(g, i % 2 ? { a: BLOCK, b: RELOAD } : { a: RELOAD, b: BLOCK }).state;
    }
    expect(g).toMatchObject({ status: "finished", winnerId: null, endReason: "round_limit", round: 3 });
  });

  it("in a 3-player game, play continues after one elimination", () => {
    const g = patch(game(3), { a: { ammo: 1 } });
    const { state } = resolveRound(g, { a: fire("c"), b: RELOAD, c: RELOAD });
    expect(player(state, "c").alive).toBe(false);
    expect(state.status).toBe("playing");
    expect(state.round).toBe(2);
  });

  it("eliminated players are not part of later rounds", () => {
    const g = patch(game(3), { c: { alive: false, hp: 0 } });
    const { actions } = resolveRound(g, { a: RELOAD, b: RELOAD });
    expect(Object.keys(actions)).toEqual(["a", "b"]);
  });

  it("throws on illegal actions instead of guessing", () => {
    expect(() => resolveRound(game(), { a: fire("b") })).toThrow(EngineError);
    expect(() => resolveRound(game(), { ghost: RELOAD })).toThrow(EngineError);
    const finished = resolveRound(patch(game(), { a: { ammo: 1 } }), { a: fire("b") }).state;
    expect(() => resolveRound(finished, {})).toThrow(/finished/);
  });

  it("is deterministic: same input, same output", () => {
    const g = patch(game(4), { a: { ammo: 2 }, b: { ammo: 1 } });
    const actions = { a: fire("c"), b: fire("a"), c: BLOCK, d: RELOAD } as const;
    expect(resolveRound(g, actions)).toEqual(resolveRound(g, actions));
  });
});
