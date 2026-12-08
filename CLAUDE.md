# CLAUDE.md

Reload · Fire · Block: a multiplayer reload/fire/block game (players secretly pick an action each round, resolved simultaneously). See [README.md](README.md) for the rules table and engine API.

## Current state

Engine (`shared/`), server (`server/`, Node + Socket.IO) and client (`client/`, React + Vite, plain CSS, no Tailwind) exist. Online rooms of 2 to 6 players (`MAX_ROOM_PLAYERS`) with a per-round timer (`ROUND_SECONDS`, default 10) and simultaneous reveal; the server holds choices secret until reveal and reveals early once every living player has locked in. The room creator is the host and starts the game from the lobby. A player who disconnects mid-game is eliminated with `forfeitPlayer` and the rest carry on; a host leaving the lobby closes the room. The server pauses between rounds long enough to play back the round's events (`EVENT_MS` each). `npm run build` builds the client; `npm start` runs the server (port 8080) and serves `client/dist`. Server is in-memory. The host can add server-run bots (`add_bot`/`remove_bot`, `RoomPlayer.bot`) to fill seats; they play `habitBot` in a 1v1 endgame, `readerBot` otherwise, and never hold a room open or block a rematch. "Practice vs bot" runs in the browser (`client/src/botRoom.ts`, 1v1 only, `habitBot` in `shared/src/bots.ts`).

Double bullets: with 2+ ammo (`doubleFireCost`) a player can `double_fire` (2 bullets at one target; only `double_block` stops it) or `split_fire` (one single bullet at each of two different targets; needs 3+ players). `block` stops a pile of exactly 1 bullet and `double_block` a pile of exactly 2, so a single bullet goes through Block 2. Both blocks share one `blockStreak`.

Shot resolution (`resolveRound` step 2): bullets two players fire at each other collide one-for-one (`shots_collided`); equal amounts cancel, the bigger volley's leftover carries on. Only shots aimed at each other collide. What survives piles up per target across all shooters (`incoming` on `hit`/`shot_blocked`): Block stops a pile of exactly 1, Block 2 exactly 2, nothing stops 3+, and a block stops or fails for the whole pile. Each volley that lands deals `fireDamage`.

Simulation (10k games, after collisions): draws fell from 34.9% to 0% in reader-vs-reader 1v1 and from 15.8% to 0.9% in 4-player random games; seats stay even; the double-favouring `aggro` bot beats `reader` 55% to 44%, an edge but not dominance. Known stall: two bots that always fire at each other cancel forever and hit the 30-round limit (draw). HP stays 1.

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
