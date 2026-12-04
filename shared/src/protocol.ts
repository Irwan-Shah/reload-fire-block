/** Socket.IO event contract shared by server and client. Types only. */

import type { Action, GameState, PlayerId, RoundResult } from "./types.js";

export type Ack<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface RoomPlayer {
  id: PlayerId;
  name: string;
}

export interface RoomInfo {
  code: string;
  players: RoomPlayer[];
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
  submit: (round: number, action: Action, ack: (r: Ack) => void) => void;
  rematch: () => void;
}

export interface ServerToClientEvents {
  room: (info: RoomInfo) => void;
  round_start: (p: RoundStart) => void;
  /** Someone locked in a choice. The choice itself stays secret until reveal. */
  locked: (playerId: PlayerId) => void;
  round_result: (result: RoundResult) => void;
  opponent_left: () => void;
}
