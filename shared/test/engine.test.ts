import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULES,
  EngineError,
  createGame,
  forfeitPlayer,
  getLegalActions,
  resolveRound,
  validateAction,
  type Action,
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
const BLOCK2 = { type: "double_block" } as const;
const double = (targetId: string) => ({ type: "double_fire", targetId }) as const;
const split = (a: string, b: string): Action => ({ type: "split_fire", targetIds: [a, b] });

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
    expect(getLegalActions(game(3), "a")).toEqual({
      reload: true,
      block: true,
      fireTargets: [],
      doubleFireTargets: [],
      splitFirePairs: [],
      doubleBlock: true,
    });
  });

  it("offers double shots and split pairs only with enough ammo and targets", () => {
    const one = patch(game(3), { a: { ammo: 1 } });
    expect(getLegalActions(one, "a")).toMatchObject({ doubleFireTargets: [], splitFirePairs: [] });

    const two = patch(game(3), { a: { ammo: 2 } });
    expect(getLegalActions(two, "a")).toMatchObject({
      doubleFireTargets: ["b", "c"],
      splitFirePairs: [["b", "c"]],
    });

    const duel = patch(game(2), { a: { ammo: 2 } });
    expect(getLegalActions(duel, "a")).toMatchObject({
      doubleFireTargets: ["b"],
      splitFirePairs: [],
    });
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
    expect(events).toContainEqual({ type: "shot_blocked", shooterId: "a", targetId: "b", bullets: 1, incoming: 1 });
    expect(state.status).toBe("playing");
  });

  it("bullets from two shooters add up: a plain block can't stop 2, Block 2 stops both", () => {
    const g = patch(game(3), { a: { ammo: 1 }, c: { ammo: 1 } });
    const vsBlock = resolveRound(g, { a: fire("b"), b: BLOCK, c: fire("b") });
    expect(player(vsBlock.state, "b").alive).toBe(false);
    expect(vsBlock.events.filter((e) => e.type === "hit")).toHaveLength(2);
    expect(vsBlock.events).toContainEqual(expect.objectContaining({ type: "hit", targetId: "b", incoming: 2 }));

    const vsBlock2 = resolveRound(g, { a: fire("b"), b: BLOCK2, c: fire("b") });
    expect(player(vsBlock2.state, "b").alive).toBe(true);
    expect(vsBlock2.events.filter((e) => e.type === "shot_blocked")).toHaveLength(2);
  });

  it("mutual fire: the bullets collide and cancel, nobody is hurt, ammo is still spent", () => {
    const g = patch(game(), { a: { ammo: 1 }, b: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("b"), b: fire("a") });
    expect(player(state, "a")).toMatchObject({ alive: true, hp: 1, ammo: 0 });
    expect(player(state, "b")).toMatchObject({ alive: true, hp: 1, ammo: 0 });
    expect(events).toContainEqual({ type: "shots_collided", playerIds: ["a", "b"], bullets: 1 });
    expect(events.some((e) => e.type === "hit")).toBe(false);
    expect(state.status).toBe("playing");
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

// ---------------------------------------------------------------------------
// Double bullets: double shot, split shot, double block
// ---------------------------------------------------------------------------

describe("double bullets", () => {
  const armed = (n = 2, ammo = 2) => patch(game(n), { a: { ammo } });

  it("block matrix: double shot beats block, double block beats double shot", () => {
    const vsBlock = resolveRound(armed(), { a: double("b"), b: BLOCK });
    expect(player(vsBlock.state, "b").alive).toBe(false);
    expect(vsBlock.events).toContainEqual(
      expect.objectContaining({ type: "hit", shooterId: "a", targetId: "b", bullets: 2 }),
    );

    const vsBlock2 = resolveRound(armed(), { a: double("b"), b: BLOCK2 });
    expect(player(vsBlock2.state, "b").alive).toBe(true);
    expect(vsBlock2.events).toContainEqual({
      type: "shot_blocked",
      shooterId: "a",
      targetId: "b",
      bullets: 2,
      incoming: 2,
    });
  });

  it("block matrix: a single shot beats double block, block beats a single shot", () => {
    const vsBlock2 = resolveRound(armed(2, 1), { a: fire("b"), b: BLOCK2 });
    expect(player(vsBlock2.state, "b").alive).toBe(false);

    const vsBlock = resolveRound(armed(2, 1), { a: fire("b"), b: BLOCK });
    expect(player(vsBlock.state, "b").alive).toBe(true);
  });

  it("a double shot costs doubleFireCost ammo and does fireDamage once", () => {
    const g = patch(game(2, { startingHp: 3 }), { a: { ammo: 3 } });
    const { state } = resolveRound(g, { a: double("b"), b: RELOAD });
    expect(player(state, "a").ammo).toBe(1);
    expect(player(state, "b").hp).toBe(2);
  });

  it("a double shot needs 2 ammo", () => {
    expect(validateAction(armed(2, 1), "a", double("b"))).toMatchObject({ code: "NOT_ENOUGH_AMMO" });
    expect(validateAction(armed(2, 2), "a", double("b"))).toEqual({ ok: true });
  });

  it("split shot hits two targets, each bullet judged as a single shot", () => {
    const g = patch(game(3), { a: { ammo: 2 } });
    const { state, events } = resolveRound(g, { a: split("b", "c"), b: BLOCK, c: RELOAD });
    expect(player(state, "a").ammo).toBe(0);
    expect(player(state, "b").alive).toBe(true); // regular block stops a split bullet
    expect(player(state, "c").alive).toBe(false);
    expect(events.filter((e) => e.type === "fired")).toHaveLength(2);
  });

  it("double block does not stop split bullets", () => {
    const g = patch(game(3), { a: { ammo: 2 } });
    const { state } = resolveRound(g, { a: split("b", "c"), b: BLOCK2, c: BLOCK2 });
    expect(player(state, "b").alive).toBe(false);
    expect(player(state, "c").alive).toBe(false);
  });

  it("split shot rejects the same target twice, self, and eliminated players", () => {
    const g = patch(game(3), { a: { ammo: 2 }, c: { alive: false, hp: 0 } });
    expect(validateAction(g, "a", split("b", "b"))).toMatchObject({ code: "SAME_TARGET" });
    expect(validateAction(g, "a", split("b", "a"))).toMatchObject({ code: "INVALID_TARGET" });
    expect(validateAction(g, "a", split("b", "c"))).toMatchObject({ code: "INVALID_TARGET" });
    expect(validateAction(armed(3), "a", split("b", "c"))).toEqual({ ok: true });
    expect(validateAction(armed(3, 1), "a", split("b", "c"))).toMatchObject({
      code: "NOT_ENOUGH_AMMO",
    });
  });

  it("block and double block share one streak and the same limit", () => {
    const g = patch(game(), { a: { blockStreak: DEFAULT_RULES.maxConsecutiveBlocks } });
    expect(validateAction(g, "a", BLOCK2)).toMatchObject({ code: "BLOCK_LIMIT" });

    const next = resolveRound(game(), { a: BLOCK, b: RELOAD }).state;
    const again = resolveRound(next, { a: BLOCK2, b: RELOAD }).state;
    expect(player(again, "a").blockStreak).toBe(2);
    expect(validateAction(again, "a", BLOCK)).toMatchObject({ code: "BLOCK_LIMIT" });
  });

  it("emits all fired events before any outcome, in a meaningful order", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 } });
    const { events } = resolveRound(g, { a: split("b", "c"), b: fire("c"), c: RELOAD });
    const kinds = events.map((e) => e.type);
    expect(kinds.lastIndexOf("fired")).toBeLessThan(kinds.indexOf("hit"));
    expect(kinds.indexOf("hit")).toBeLessThan(kinds.indexOf("eliminated"));
  });

  it("rule validation: doubleFireCost must fit maxAmmo and exceed fireCost", () => {
    expect(() => game(2, { maxAmmo: 1, fireCost: 1 })).toThrow();
    expect(() => game(2, { doubleFireCost: 1 })).toThrow(/greater than fireCost/);
  });

  it("submission order never matters", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 } });
    const one = resolveRound(g, { a: split("b", "c"), b: fire("c"), c: BLOCK });
    const two = resolveRound(g, { c: BLOCK, b: fire("c"), a: split("b", "c") });
    expect(one).toEqual(two);
  });
});

// ---------------------------------------------------------------------------
// forfeitPlayer (a player disconnects mid-game)
// ---------------------------------------------------------------------------

describe("forfeitPlayer", () => {
  it("eliminates the leaver and keeps a 3+ player game going", () => {
    const g = game(3);
    const next = forfeitPlayer(g, "b");
    expect(player(next, "b")).toMatchObject({ alive: false, hp: 0 });
    expect(next.status).toBe("playing");
    expect(next.round).toBe(g.round); // the round in progress carries on
    expect(g).toEqual(game(3)); // input untouched
  });

  it("ends the game when one player is left", () => {
    const next = forfeitPlayer(game(2), "a");
    expect(next).toMatchObject({ status: "finished", winnerId: "b", endReason: "last_standing" });
  });

  it("leaves a finished game, or a player who is already out, unchanged", () => {
    const over = forfeitPlayer(game(2), "a");
    expect(forfeitPlayer(over, "b")).toBe(over);
    const g = patch(game(3), { c: { alive: false, hp: 0 } });
    expect(forfeitPlayer(g, "c")).toBe(g);
  });

  it("rejects an unknown player", () => {
    expect(() => forfeitPlayer(game(2), "ghost")).toThrow(EngineError);
  });

  it("later rounds resolve without the leaver", () => {
    const g = forfeitPlayer(patch(game(3), { a: { ammo: 1 } }), "c");
    const { state } = resolveRound(g, { a: fire("b"), b: RELOAD });
    expect(state).toMatchObject({ status: "finished", winnerId: "a" });
  });
});

// ---------------------------------------------------------------------------
// Head-on collisions and pile-ups
// ---------------------------------------------------------------------------

describe("collisions and pile-ups", () => {
  it("a double shot beats a single fired back: one bullet cancels, the other hits", () => {
    const g = patch(game(), { a: { ammo: 2 }, b: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: double("b"), b: fire("a") });
    expect(player(state, "a")).toMatchObject({ alive: true, hp: 1 });
    expect(player(state, "b").alive).toBe(false);
    expect(events).toContainEqual({ type: "shots_collided", playerIds: ["a", "b"], bullets: 1 });
    expect(events).toContainEqual(expect.objectContaining({ type: "hit", shooterId: "a", targetId: "b", bullets: 1, incoming: 1 }));
    expect(state).toMatchObject({ status: "finished", winnerId: "a" });
  });

  it("two double shots at each other cancel completely", () => {
    const g = patch(game(), { a: { ammo: 2 }, b: { ammo: 2 } });
    const { state, events } = resolveRound(g, { a: double("b"), b: double("a") });
    expect(state.players.every((p) => p.alive && p.ammo === 0)).toBe(true);
    expect(events).toContainEqual({ type: "shots_collided", playerIds: ["a", "b"], bullets: 2 });
  });

  it("3+ bullets get through even Block 2", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: double("c"), b: fire("c"), c: BLOCK2 });
    expect(player(state, "c").alive).toBe(false);
    expect(events.filter((e) => e.type === "hit" && e.incoming === 3)).toHaveLength(2);
  });

  it("only shots aimed at each other collide: a third shooter's bullet still lands", () => {
    const g = patch(game(3), { a: { ammo: 1 }, b: { ammo: 1 }, c: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: fire("b"), b: fire("a"), c: fire("a") });
    expect(events).toContainEqual({ type: "shots_collided", playerIds: ["a", "b"], bullets: 1 });
    expect(player(state, "b").alive).toBe(true);
    expect(player(state, "a").alive).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "hit", shooterId: "c", targetId: "a", incoming: 1 }));
  });

  it("a collision only removes the bullets that met: other bullets are judged as usual", () => {
    const g = patch(game(3), { a: { ammo: 1 }, b: { ammo: 1 }, c: { ammo: 1 } });
    // a and c fire at each other (cancel); b fires at c, who is not blocking: hit.
    const hit = resolveRound(g, { a: fire("c"), b: fire("c"), c: fire("a") });
    expect(player(hit.state, "c").alive).toBe(false);
    // b's single shot at a blocking target is stopped.
    const blocked = resolveRound(g, { a: fire("b"), b: BLOCK, c: RELOAD });
    expect(player(blocked.state, "b").alive).toBe(true);
  });

  it("split shot: one bullet collides head-on, the other flies on", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 } });
    const { state, events } = resolveRound(g, { a: split("b", "c"), b: fire("a"), c: RELOAD });
    expect(events).toContainEqual({ type: "shots_collided", playerIds: ["a", "b"], bullets: 1 });
    expect(player(state, "a").alive).toBe(true);
    expect(player(state, "b").alive).toBe(true);
    expect(player(state, "c").alive).toBe(false);
  });

  it("story order: fired, then collisions, then outcomes, then eliminations", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 } });
    const { events } = resolveRound(g, { a: split("b", "c"), b: fire("a"), c: RELOAD });
    const at = (t: string) => events.map((e) => e.type).indexOf(t as never);
    const lastAt = (t: string) => events.map((e) => e.type).lastIndexOf(t as never);
    expect(lastAt("fired")).toBeLessThan(at("shots_collided"));
    expect(at("shots_collided")).toBeLessThan(at("hit"));
    expect(lastAt("hit")).toBeLessThan(at("eliminated"));
  });

  it("collisions don't depend on who submitted first", () => {
    const g = patch(game(3), { a: { ammo: 2 }, b: { ammo: 1 }, c: { ammo: 1 } });
    const one = resolveRound(g, { a: double("b"), b: fire("a"), c: fire("b") });
    const two = resolveRound(g, { c: fire("b"), b: fire("a"), a: double("b") });
    expect(one).toEqual(two);
  });
});
