import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server, type Socket } from "socket.io";
import {
  createGame,
  resolveRound,
  validateAction,
  type ActionMap,
  type ClientToServerEvents,
  type GameState,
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
}

function reveal(room: Room) {
  if (room.phase !== "collecting" || !room.game) return;
  clearTimer(room);
  room.phase = "revealing";
  // Anyone who didn't lock in counts as "none" (the engine handles that).
  const result = resolveRound(room.game, room.actions);
  room.game = result.state;
  io.to(room.code).emit("round_result", result);
  if (result.state.status === "finished") {
    room.phase = "over";
  } else {
    room.timer = setTimeout(() => startRound(room), REVEAL_MS);
  }
}

io.on("connection", (socket: GameSocket) => {
  const roomOf = () => (socket.data.code ? rooms.get(socket.data.code as string) : undefined);

  const enter = (room: Room, name: string) => {
    room.players.push({ id: socket.id, name });
    socket.data.code = room.code;
    void socket.join(room.code);
    io.to(room.code).emit("room", { code: room.code, players: room.players });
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
    };
    rooms.set(room.code, room);
    enter(room, cleanName(name, "Player 1"));
    ack({ ok: true, code: room.code });
  });

  socket.on("join", (rawCode, name, ack) => {
    const room = rooms.get(String(rawCode).trim().toUpperCase());
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.players.length >= 2 || room.phase !== "lobby") return ack({ ok: false, error: "Room is full" });
    enter(room, cleanName(name, "Player 2"));
    ack({ ok: true, code: room.code });
    startGame(room);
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
    if (room.players.every((p) => room.actions[p.id])) reveal(room);
  });

  socket.on("rematch", () => {
    const room = roomOf();
    if (!room || room.phase !== "over") return;
    room.rematch.add(socket.id);
    if (room.players.every((p) => room.rematch.has(p.id))) startGame(room);
  });

  socket.on("disconnect", () => {
    const room = roomOf();
    if (!room) return;
    clearTimer(room);
    rooms.delete(room.code);
    socket.to(room.code).emit("opponent_left");
  });
});

function cleanName(name: unknown, fallback: string): string {
  const s = typeof name === "string" ? name.trim().slice(0, 16) : "";
  return s || fallback;
}

http.listen(PORT, () => {
  console.log(`Reload·Fire·Block server on http://localhost:${PORT} (round ${ROUND_MS / 1000}s)`);
});
