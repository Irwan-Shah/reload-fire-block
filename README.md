# Reload · Fire · Block

A Malaysian-inspired multiplayer browser game: a rock-paper-scissors-style
showdown where players secretly choose to **reload**, **fire** or **block**
each round.

**Status:** engine, Socket.IO server and React client are in place. Two to
four players can play online: the host starts the game from the lobby, each
round everyone picks in secret within a time limit (default 10s) and the
choices are revealed together. You can also practise against a bot.

## Quick start

Requires Node.js 20+.

```bash
npm install
npm test            # run the engine tests
npm run dev:server  # game server on :8080 (ROUND_SECONDS=10, REVEAL_SECONDS=5)
npm run dev:client  # UI on http://localhost:5173 (open in two tabs to play)
npm run build && npm start   # production: server also serves client/dist
npm run play        # play hot-seat in the terminal (pass the laptop around)
npm run simulate    # play 10,000 bot games and print stats
```

Simulator options:

```bash
npm run simulate -- --players 4 --bots random,turtle,aggro,reader
npm run simulate -- --bots reader,reader --hp 3 --maxBlocks 3
```

Bots: `random` (any legal move), `turtle` (blocks whenever allowed), `aggro`
(fires whenever possible), `reader` (reacts to who has ammo).

## Project layout

```
shared/                 code used by BOTH server and client
  src/types.ts          GameState, Action, RoundEvent, error codes...
  src/rules.ts          every tunable number (DEFAULT_RULES)
  src/engine.ts         the game engine: pure functions, no I/O
  test/engine.test.ts   Vitest tests for every rule and edge case
  scripts/play.ts       terminal hot-seat game
  scripts/simulate.ts   bot simulator for balancing
  src/protocol.ts       Socket.IO event types
server/                 Node.js + Socket.IO: rooms, round timer, reveal
client/                 React + Vite (plain CSS)
```

## Current rules (MVP draft)

| Rule | Value |
|---|---|
| Players | 2–6 in the engine, 2–4 per online room |
| Starting HP / ammo | 1 / 0 |
| Reload | +1 ammo, max 3 (not allowed when full) |
| Fire | costs 1 ammo, one target, 1 damage |
| Double shot | costs 2 ammo, 2 bullets at one target, same damage as a hit |
| Split shot | costs 2 ammo, 1 bullet at each of 2 different targets (needs 3+ players) |
| Shots at each other | bullets two players fire at each other collide and cancel one-for-one: 1 vs 1 or 2 vs 2 = nobody hurt; 2 vs 1 = the leftover bullet hits |
| Pile-up | bullets from different players at the same target add up (two singles = 2 bullets) |
| Block | free, stops a pile of exactly 1 bullet, max 2 rounds in a row |
| Block 2 | free, stops a pile of exactly 2 bullets (a single goes through). Shares the streak limit with Block |
| 3+ bullets | nothing stops them |
| Leaving mid-game | you are eliminated and the others carry on |
| No move in time | counts as "none": no ammo, no protection |
| Win | last player standing; all remaining die together = draw; round 30 = draw |

All numbers live in `shared/src/rules.ts`. After changing one, run
`npm test` and `npm run simulate`.

## Engine API

```ts
createGame(players, ruleOverrides?)       // -> GameState
validateAction(state, playerId, action)   // -> { ok: true } | { ok: false, code }
getLegalActions(state, playerId)          // -> { reload, block, fireTargets, doubleFireTargets, splitFirePairs, doubleBlock }
forfeitPlayer(state, playerId)            // -> GameState (a player left; server calls this on disconnect)
resolveRound(state, actions)              // -> { round, actions, events, state }
```

- **Pure:** no sockets, timers or randomness. The input state is never
  mutated, and the same input always gives the same output.
- **Simultaneous:** every action is judged against the state at the start of
  the round, so submission order never matters.
- **`events`** is the round's story in order (`fired`, `shot_blocked`, `hit`,
  `eliminated`...). The client plays these back as animations.
- **The server validates** with `validateAction` before storing a move.
  `resolveRound` throws on anything illegal rather than guessing.
- "Already submitted" and "wrong round" checks belong to the room manager on
  the server, not the engine.
