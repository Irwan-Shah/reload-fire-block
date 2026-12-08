/** Socket.IO event contract shared by server and client. Types, plus the room size limit. */

import type { Action, GameState, PlayerId, RoundResult } from "./types.js";

export type Ack<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * How long the client shows each event of a round's story. Whoever starts the
 * next round (the server, or the practice bot) waits long enough for it to finish.
 */
export const EVENT_MS = 700;

/** Most players one online room holds (the engine itself allows up to `rules.maxPlayers`). */
export const MAX_ROOM_PLAYERS = 6;

export interface RoomPlayer {
  id: PlayerId;
  name: string;
  /** A server-run bot the host added in the lobby. */
  bot?: boolean;
}

export interface RoomInfo {
  code: string;
  players: RoomPlayer[];
  /** The player who created the room. Only they can start the game. */
  hostId: PlayerId;
}

export interface RoundStart {
  round: number;
  /** How long players have to choose, in ms (relative, so clock skew never matters). */
  durationMs: number;
  state: GameState;
}

export interface ClientToServerEvents {
  create: (name: string, ack: (r: Ack<{ code: string }>) => void) => void;
  join: (code: string, name: string, ack: (r: Ack<{ code: string }>) => void) => void;
  /** Host only, with 2+ players in the room. */
  start: (ack: (r: Ack) => void) => void;
  /** Host only, in the lobby, while the room has space. */
  add_bot: (ack: (r: Ack) => void) => void;
  /** Host only, in the lobby. */
  remove_bot: (botId: PlayerId, ack: (r: Ack) => void) => void;
  submit: (round: number, action: Action, ack: (r: Ack) => void) => void;
  rematch: () => void;
}

export interface ServerToClientEvents {
  room: (info: RoomInfo) => void;
  round_start: (p: RoundStart) => void;
  /** Someone locked in a choice. The choice itself stays secret until reveal. */
  locked: (playerId: PlayerId) => void;
  round_result: (result: RoundResult) => void;
  /** Someone left. In a game they are out; the others carry on. */
  player_left: (playerId: PlayerId, name: string) => void;
}
