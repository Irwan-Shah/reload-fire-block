import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server, type Socket } from "socket.io";
import {
  EVENT_MS,
  MAX_ROOM_PLAYERS,
  createGame,
  forfeitPlayer,
  habitBot,
  habitOf,
  readerBot,
  resolveRound,
  validateAction,
  type Action,
  type ActionMap,
  type ClientToServerEvents,
  type GameState,
  type Habit,
  type RoomInfo,
  type RoundResult,
  type RoomPlayer,
  type ServerToClientEvents,
} from "@rfb/shared";

const PORT = Number(process.env.PORT ?? 8080);
/** Time players get to pick. */
const ROUND_MS = Number(process.env.ROUND_SECONDS ?? 10) * 1000;
/** Pause on the reveal before the next round starts. */
const REVEAL_MS = Number(process.env.REVEAL_SECONDS ?? 5) * 1000;
/** Allowance for network latency on the last-second click. */
const GRACE_MS = 400;

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

interface Room {
  code: string;
  players: RoomPlayer[];
  game: GameState | null;
  phase: "lobby" | "collecting" | "revealing" | "over";
  actions: ActionMap;
  rematch: Set<string>;
  timer: NodeJS.Timeout | null;
  /** What each foe did in 1v1 endgames, keyed `botId>foeId`. Kept across rematches. */
  habits: Record<string, Habit[]>;
}

const app = express();
const http = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(http);
const rooms = new Map<string, Room>();

const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
if (existsSync(clientDist)) app.use(express.static(clientDist));

function newCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  for (;;) {
    const code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join("");
    if (!rooms.has(code)) return code;
  }
}

const humans = (room: Room) => room.players.filter((p) => !p.bot);
/** The host is whichever human has been in the room longest. */
const hostOf = (room: Room) => humans(room)[0]?.id ?? "";

function roomInfo(room: Room): RoomInfo {
  return { code: room.code, players: room.players, hostId: hostOf(room) };
}

/** Learns the foe's habits once it's down to 1v1; with more players alive, plays the simpler reader. */
function botMove(room: Room, game: GameState, id: string): Action {
  const alive = game.players.filter((p) => p.alive);
  const foe = alive.find((p) => p.id !== id);
  if (alive.length === 2 && foe) return habitBot(game, id, room.habits[`${id}>${foe.id}`] ?? [], Math.random);
  return readerBot(game, id, Math.random);
}

function recordHabits(room: Room, before: GameState, actions: RoundResult["actions"]) {
  const alive = before.players.filter((p) => p.alive);
  if (alive.length !== 2) return;
  for (const [me, foe] of [alive, [...alive].reverse()]) {
    if (!room.players.find((p) => p.id === me!.id)?.bot) continue;
    const key = `${me!.id}>${foe!.id}`;
    (room.habits[key] ??= []).push(habitOf(before, me!.id, foe!.id, actions[foe!.id]?.type ?? "none"));
  }
}

/** Everyone still in the game has locked in (eliminated players don't pick). */
function allAliveLocked(room: Room): boolean {
  return !!room.game && room.game.players.filter((p) => p.alive).every((p) => room.actions[p.id]);
}

function clearTimer(room: Room) {
  if (room.timer) clearTimeout(room.timer);
  room.timer = null;
}

function startGame(room: Room) {
  room.game = createGame(room.players);
  room.rematch.clear();
  startRound(room);
}

function startRound(room: Room) {
  if (!room.game) return;
  room.phase = "collecting";
  room.actions = {};
  io.to(room.code).emit("round_start", { round: room.game.round, durationMs: ROUND_MS, state: room.game });
  clearTimer(room);
  room.timer = setTimeout(() => reveal(room), ROUND_MS + GRACE_MS);

  const game = room.game;
  for (const p of room.players) {
    if (!p.bot || !game.players.find((g) => g.id === p.id)?.alive) continue;
    // Decided from the board at round start, never from anyone's pick this round.
    const move = botMove(room, game, p.id);
    setTimeout(() => {
      if (rooms.get(room.code) !== room || room.phase !== "collecting" || room.game !== game) return;
      room.actions[p.id] = move;
      io.to(room.code).emit("locked", p.id);
      if (allAliveLocked(room)) reveal(room);
    }, Math.min(ROUND_MS * 0.8, 1200 + Math.random() * 3500));
  }
}

function reveal(room: Room) {
  if (room.phase !== "collecting" || !room.game) return;
  clearTimer(room);
  room.phase = "revealing";
  // Anyone who didn't lock in counts as "none" (the engine handles that).
  const result = resolveRound(room.game, room.actions);
  recordHabits(room, room.game, result.actions);
  room.game = result.state;
  io.to(room.code).emit("round_result", result);
  if (result.state.status === "finished") {
    room.phase = "over";
  } else {
    // More players means a longer story, so give the client time to play all of it back.
    const pause = Math.max(REVEAL_MS, (result.events.length + 1) * EVENT_MS + 1500);
    room.timer = setTimeout(() => startRound(room), pause);
  }
}

io.on("connection", (socket: GameSocket) => {
  const roomOf = () => (socket.data.code ? rooms.get(socket.data.code as string) : undefined);

  const enter = (room: Room, name: string) => {
    room.players.push({ id: socket.id, name });
    socket.data.code = room.code;
    void socket.join(room.code);
    io.to(room.code).emit("room", roomInfo(room));
  };

  socket.on("create", (name, ack) => {
    const room: Room = {
      code: newCode(),
      players: [],
      game: null,
      phase: "lobby",
      actions: {},
      rematch: new Set(),
      timer: null,
      habits: {},
    };
    rooms.set(room.code, room);
    enter(room, cleanName(name, "Player 1"));
    ack({ ok: true, code: room.code });
  });

  socket.on("join", (rawCode, name, ack) => {
    const room = rooms.get(String(rawCode).trim().toUpperCase());
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "That game has already started" });
    if (room.players.length >= MAX_ROOM_PLAYERS) return ack({ ok: false, error: "Room is full" });
    enter(room, cleanName(name, `Player ${room.players.length + 1}`));
    ack({ ok: true, code: room.code });
  });

  socket.on("start", (ack) => {
    const room = roomOf();
    if (!room) return ack({ ok: false, error: "No room" });
    if (hostOf(room) !== socket.id) return ack({ ok: false, error: "Only the host can start the game" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "The game has already started" });
    if (room.players.length < 2) return ack({ ok: false, error: "You need at least 2 players" });
    ack({ ok: true });
    startGame(room);
  });

  socket.on("add_bot", (ack) => {
    const room = roomOf();
    if (!room || hostOf(room) !== socket.id) return ack({ ok: false, error: "Only the host can add bots" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "The game has already started" });
    if (room.players.length >= MAX_ROOM_PLAYERS) return ack({ ok: false, error: "Room is full" });
    let n = 1;
    while (room.players.some((p) => p.id === `bot:${n}`)) n++;
    room.players.push({ id: `bot:${n}`, name: `Bot ${n}`, bot: true });
    io.to(room.code).emit("room", roomInfo(room));
    ack({ ok: true });
  });

  socket.on("remove_bot", (botId, ack) => {
    const room = roomOf();
    if (!room || hostOf(room) !== socket.id) return ack({ ok: false, error: "Only the host can remove bots" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "The game has already started" });
    room.players = room.players.filter((p) => !(p.bot && p.id === botId));
    io.to(room.code).emit("room", roomInfo(room));
    ack({ ok: true });
  });

  socket.on("submit", (round, action, ack) => {
    const room = roomOf();
    if (!room?.game) return ack({ ok: false, error: "No game" });
    if (room.phase !== "collecting" || round !== room.game.round) return ack({ ok: false, error: "Round is closed" });
    if (room.actions[socket.id]) return ack({ ok: false, error: "Already locked in" });
    const check = validateAction(room.game, socket.id, action);
    if (!check.ok) return ack({ ok: false, error: check.code });

    room.actions[socket.id] = action;
    ack({ ok: true });
    io.to(room.code).emit("locked", socket.id);
    if (allAliveLocked(room)) reveal(room);
  });

  socket.on("rematch", () => {
    const room = roomOf();
    if (!room || room.phase !== "over") return;
    room.rematch.add(socket.id);
    if (room.players.length >= 2 && humans(room).every((p) => room.rematch.has(p.id))) startGame(room);
  });

  socket.on("disconnect", () => {
    const room = roomOf();
    if (!room) return;
    const leaver = room.players.find((p) => p.id === socket.id);
    const wasHost = hostOf(room) === socket.id;
    room.players = room.players.filter((p) => p.id !== socket.id);
    room.rematch.delete(socket.id);
    delete room.actions[socket.id]; // the engine rejects moves from eliminated players

    if (humans(room).length === 0) {
      // Bots alone don't keep a room open.
      clearTimer(room);
      rooms.delete(room.code);
      return;
    }
    io.to(room.code).emit("player_left", socket.id, leaver?.name ?? "A player");

    if (room.phase === "lobby") {
      if (wasHost) {
        // Nobody else can start the game, so close the room.
        rooms.delete(room.code);
      } else {
        io.to(room.code).emit("room", roomInfo(room));
      }
      return;
    }

    if (!room.game) return;
    room.game = forfeitPlayer(room.game, socket.id);
    if (room.game.status === "finished" && room.phase !== "over") {
      // The leaver was the last opponent: end the game now, with no round to play back.
      clearTimer(room);
      room.phase = "over";
      io.to(room.code).emit("round_result", { round: room.game.round, actions: {}, events: [], state: room.game });
    } else if (room.phase === "collecting" && allAliveLocked(room)) {
      reveal(room);
    } else if (room.phase === "over" && room.players.length >= 2 && humans(room).every((p) => room.rematch.has(p.id))) {
      startGame(room);
    }
  });
});

function cleanName(name: unknown, fallback: string): string {
  const s = typeof name === "string" ? name.trim().slice(0, 16) : "";
  return s || fallback;
}

http.listen(PORT, () => {
  console.log(`Reload·Fire·Block server on http://localhost:${PORT} (round ${ROUND_MS / 1000}s)`);
});
