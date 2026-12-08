/**
 * Hot-seat terminal version: pass the laptop around, everyone picks in
 * secret, then the round is revealed. It uses ONLY the public engine API,
 * which is exactly what the server will do later.
 *
 *   npm run play
 */

import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  alivePlayers,
  createGame,
  getLegalActions,
  getPlayer,
  resolveRound,
  type Action,
  type ActionMap,
  type GameState,
  type ResolvedAction,
  type RoundEvent,
} from "../src/index.js";

const rl = createInterface({ input, output });
const name = (state: GameState, id: string) => getPlayer(state, id)?.name ?? id;

async function main() {
  console.clear();
  console.log("=== RELOAD · FIRE · BLOCK ===\n");

  const count = await askNumber("How many players? (2-6) ", 2, 6);
  const players = [];
  for (let i = 1; i <= count; i++) {
    const n = (await rl.question(`Name of player ${i}: `)).trim() || `Player ${i}`;
    players.push({ id: `p${i}`, name: n });
  }

  let state = createGame(players);

  while (state.status === "playing") {
    const actions: ActionMap = {};

    for (const p of alivePlayers(state)) {
      console.clear();
      await rl.question(`Round ${state.round}. Pass to ${p.name} and press Enter...`);
      console.clear();
      printBoard(state);
      actions[p.id] = await chooseAction(state, p.id);
      console.clear();
    }

    const result = resolveRound(state, actions);
    console.log(`=== Round ${result.round} reveal ===\n`);
    for (const [id, a] of Object.entries(result.actions)) {
      console.log(`  ${name(state, id).padEnd(12)} ${describeAction(state, a)}`);
    }
    console.log("");
    for (const e of result.events) {
      const line = narrate(state, e);
      if (line) console.log(`  ${line}`);
    }
    state = result.state;
    console.log("");
    printBoard(state);
    if (state.status === "playing") await rl.question("\nPress Enter for the next round...");
  }

  console.log("\n=== GAME OVER ===");
  if (state.winnerId) console.log(`${name(state, state.winnerId)} wins!`);
  else console.log(state.endReason === "round_limit" ? "Draw: round limit reached." : "Draw: nobody survived!");
  rl.close();
}

function printBoard(state: GameState) {
  for (const p of state.players) {
    const hp = p.alive ? "♥".repeat(p.hp) : "✖ out";
    const ammo = "•".repeat(p.ammo) + "·".repeat(state.rules.maxAmmo - p.ammo);
    console.log(`  ${p.name.padEnd(12)} HP ${hp.padEnd(6)} Ammo ${ammo}`);
  }
}

async function chooseAction(state: GameState, playerId: string): Promise<Action> {
  const legal = getLegalActions(state, playerId);
  const options: { label: string; action: Action }[] = [];
  if (legal.reload) options.push({ label: "Reload", action: { type: "reload" } });
  if (legal.block) options.push({ label: "Block", action: { type: "block" } });
  if (legal.doubleBlock) options.push({ label: "Block 2 (stops double shots only)", action: { type: "double_block" } });
  for (const t of legal.fireTargets) {
    options.push({ label: `Fire at ${name(state, t)}`, action: { type: "fire", targetId: t } });
  }
  for (const t of legal.doubleFireTargets) {
    options.push({ label: `Double shot at ${name(state, t)}`, action: { type: "double_fire", targetId: t } });
  }
  for (const [a, b] of legal.splitFirePairs) {
    options.push({
      label: `Split shot at ${name(state, a)} + ${name(state, b)}`,
      action: { type: "split_fire", targetIds: [a, b] },
    });
  }

  const me = getPlayer(state, playerId)!;
  console.log(`\n${me.name}, choose your move (others can't see this):`);
  options.forEach((o, i) => console.log(`  [${i + 1}] ${o.label}`));
  if (!legal.block) console.log(`  (Block unavailable: max ${state.rules.maxConsecutiveBlocks} in a row)`);
  if (!legal.reload) console.log(`  (Reload unavailable: ammo is full)`);

  const pick = await askNumber("> ", 1, options.length);
  return options[pick - 1]!.action;
}

async function askNumber(prompt: string, min: number, max: number): Promise<number> {
  for (;;) {
    const n = Number((await rl.question(prompt)).trim());
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    console.log(`Please enter a number from ${min} to ${max}.`);
  }
}

function describeAction(state: GameState, a: ResolvedAction): string {
  switch (a.type) {
    case "reload": return "reloads";
    case "block": return "blocks";
    case "double_block": return "blocks (double)";
    case "fire": return `fires at ${name(state, a.targetId)}`;
    case "double_fire": return `double-shoots ${name(state, a.targetId)}`;
    case "split_fire": return `splits shots at ${name(state, a.targetIds[0])} and ${name(state, a.targetIds[1])}`;
    case "none": return "did nothing";
  }
}

function narrate(state: GameState, e: RoundEvent): string | null {
  switch (e.type) {
    case "shots_collided": return `💫 ${name(state, e.playerIds[0])}'s and ${name(state, e.playerIds[1])}'s bullets collide in mid-air (${e.bullets} each).`;
    case "hit": return `💥 ${name(state, e.shooterId)} hits ${name(state, e.targetId)}${e.bullets === 2 ? " with a double shot" : ""}!${e.incoming >= 2 ? ` (${e.incoming} bullets at once: ${e.incoming >= 3 ? "nothing" : "only Block 2"} stops that)` : ""}`;
    case "shot_blocked": return `🛡  ${name(state, e.targetId)} blocks ${name(state, e.shooterId)}'s ${e.bullets === 2 ? "double " : ""}shot.`;
    case "eliminated": return `☠  ${name(state, e.playerId)} is out!`;
    default: return null; // reload/block/fire/idle are already shown in the reveal
  }
}

main().catch((err) => {
  console.error(err);
  rl.close();
  process.exit(1);
});
