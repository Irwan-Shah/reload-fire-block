# CLAUDE.md

Reload · Fire · Block: a multiplayer reload/fire/block game (players secretly pick an action each round, resolved simultaneously). See [README.md](README.md) for the rules table and engine API.

## Current state

Only the game engine exists. `server/` (Node.js + Socket.IO) and `client/` (React + Vite + Tailwind) are planned but **not created yet**. Don't assume they exist.

`Dockerfile` and `.vscode/launch.json` anticipate the future app (port 8080, `npm run build`, `npm start`). Those scripts are not defined in the root `package.json`, so the Docker build will currently fail.

## Layout

npm workspaces monorepo (Node 20+, ESM, TypeScript). Only workspace: `shared` (`@rfb/shared`).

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
