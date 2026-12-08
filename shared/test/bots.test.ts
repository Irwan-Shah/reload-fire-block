import { describe, expect, it } from "vitest";
import {
  createGame,
  habitBot,
  habitOf,
  legalList,
  pick,
  resolveRound,
  validateAction,
  type GameState,
  type Habit,
} from "../src/index.js";

/** mulberry32, so failures reproduce. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const withAmmo = (s: GameState, ammo: Record<string, number>): GameState => ({
  ...s,
  players: s.players.map((p) => ({ ...p, ammo: ammo[p.id] ?? p.ammo })),
});

describe("habitBot", () => {
  it("only ever returns legal moves", () => {
    const rand = rng(7);
    for (let g = 0; g < 300; g++) {
      let s = createGame([{ id: "bot", name: "Bot" }, { id: "you", name: "You" }]);
      const habits: Habit[] = [];
      while (s.status === "playing") {
        const botMove = habitBot(s, "bot", habits, rand);
        expect(validateAction(s, "bot", botMove).ok).toBe(true);
        const yourMove = pick(legalList(s, "you"), rand);
        habits.push(habitOf(s, "bot", "you", yourMove.type));
        s = resolveRound(s, { bot: botMove, you: yourMove }).state;
      }
    }
  });

  it("learns to block a foe who always fires when armed", () => {
    const base = withAmmo(createGame([{ id: "bot", name: "Bot" }, { id: "you", name: "You" }]), { you: 1, bot: 0 });
    const habits: Habit[] = Array.from({ length: 12 }, () => ({ action: "fire", armed: true, threatened: false, heavy: false }));
    const rand = rng(3);
    let blocks = 0;
    for (let i = 0; i < 200; i++) if (habitBot(base, "bot", habits, rand).type === "block") blocks++;
    expect(blocks).toBeGreaterThan(150);
  });

  it("fires at a foe who never blocks", () => {
    const base = withAmmo(createGame([{ id: "bot", name: "Bot" }, { id: "you", name: "You" }]), { you: 0, bot: 1 });
    const habits: Habit[] = Array.from({ length: 12 }, () => ({ action: "reload", armed: false, threatened: true, heavy: false }));
    const rand = rng(5);
    let fires = 0;
    for (let i = 0; i < 200; i++) if (habitBot(base, "bot", habits, rand).type === "fire") fires++;
    expect(fires).toBeGreaterThan(150);
  });

  it("learns to Block 2 against a foe who always double shoots", () => {
    const base = withAmmo(createGame([{ id: "bot", name: "Bot" }, { id: "you", name: "You" }]), { you: 2, bot: 0 });
    const habits: Habit[] = Array.from({ length: 12 }, () => ({ action: "double_fire", armed: true, threatened: false, heavy: true }));
    const rand = rng(11);
    let guards = 0;
    for (let i = 0; i < 200; i++) if (habitBot(base, "bot", habits, rand).type === "double_block") guards++;
    expect(guards).toBeGreaterThan(130);
  });

  it("double shoots a foe who always blocks, and single shoots one who always uses Block 2", () => {
    const base = withAmmo(createGame([{ id: "bot", name: "Bot" }, { id: "you", name: "You" }]), { you: 0, bot: 2 });
    const rand = rng(13);
    const history = (action: Habit["action"]): Habit[] =>
      Array.from({ length: 12 }, () => ({ action, armed: false, threatened: true, heavy: false }));

    let doubles = 0;
    for (let i = 0; i < 200; i++) if (habitBot(base, "bot", history("block"), rand).type === "double_fire") doubles++;
    expect(doubles).toBeGreaterThan(110);

    let singles = 0;
    for (let i = 0; i < 200; i++) if (habitBot(base, "bot", history("double_block"), rand).type === "fire") singles++;
    expect(singles).toBeGreaterThan(110);
  });
});
