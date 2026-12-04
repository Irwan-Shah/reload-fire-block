# CLAUDE.md

Reload · Fire · Block: a multiplayer reload/fire/block game (players secretly pick an action each round, resolved simultaneously). See [README.md](README.md) for the rules table and engine API.

## Current state

Engine (`shared/`), server (`server/`, Node + Socket.IO) and client (`client/`, React + Vite, plain CSS, no Tailwind) exist. Two-player online rooms with a per-round timer (`ROUND_SECONDS`, default 10) and simultaneous reveal; the server holds choices secret until reveal and reveals early if both lock in. `npm run build` builds the client; `npm start` runs the server (port 8080) and serves `client/dist`. Server is in-memory; a disconnect ends the room.

Double bullets: with 2+ ammo a player can `double_fire` (2 bullets, one target, only `double_block` stops it) or `split_fire` (one single bullet at each of two targets, 3+ players). `block` stops single bullets only; `double_block` stops double shots only. Both blocks share one `blockStreak`. The client UI is 2-player, so it exposes Double shot and Block 2 but not Split shot.

## Layout

npm workspaces monorepo (Node 20+, ESM, TypeScript). Workspaces: `shared` (`@rfb/shared`), `server`, `client`. Event contract is `shared/src/protocol.ts`.

- `shared/src/types.ts`: `GameState`, `Action`, `RoundEvent`, error codes, `Rules`.
- `shared/src/rules.ts`: `DEFAULT_RULES` and `makeRules()` (validates overrides). Every tunable number lives here.
- `shared/src/engine.ts`: pure engine (`createGame`, `validateAction`, `getLegalActions`, `resolveRound`, `EngineError`).
- `shared/src/index.ts`: public exports. Add new public API here.
- `shared/test/engine.test.ts`: Vitest tests for every rule and edge case.
- `shared/scripts/play.ts`: terminal hot-seat game. `shared/scripts/simulate.ts`: bot simulator for balance.

## Commands (run from repo root)

```bash
npm install
npm test                 # vitest run (shared)
npm run typecheck        # tsc --noEmit
npm run play
npm run simulate -- --players 4 --bots random,turtle,aggro,reader --hp 3 --maxBlocks 3
npm run test:watch -w shared
npx vitest run -t "name" -w shared   # single test (run inside shared/)
```

## Conventions and invariants

- **The engine must stay pure**: no I/O, timers, `Date.now()`, `Math.random()`, and never mutate input state. Randomness, timers and sockets belong to the server.
- **Simultaneous resolution**: all actions are judged against the state at the start of the round, so submission order never matters.
- `validateAction` is for the server to call before storing a move. `resolveRound` throws `EngineError` on illegal input rather than guessing. "Already submitted" and "wrong round" checks belong to the server's room manager, not the engine.
- A missing move counts as "none" (no ammo gain, no protection).
- Rule values are data, not logic. After changing one in `rules.ts`, run `npm test` and `npm run simulate`. Update the rules table in the README too.
- `RoundEvent`s (`fired`, `shot_blocked`, `hit`, `eliminated`, ...) are the round's story in order; the client will play them back as animations, so keep their ordering meaningful.
- Imports inside `shared/src` use `.js` extensions (ESM), and the package points `main`/`types` directly at `src/index.ts` (no build step).
