/**
 * A practice room that runs entirely in the browser. It plays the server's
 * part (timer, secret moves, early reveal) and calls the same handlers the
 * socket events would, so the UI can't tell the difference.
 */

import {
  createGame,
  habitBot,
  habitOf,
  resolveRound,
  validateAction,
  type Ack,
  type Action,
  type ActionMap,
  type GameState,
  type Habit,
  type ServerToClientEvents,
} from "@rfb/shared";

export type Handlers = { [E in keyof ServerToClientEvents]: ServerToClientEvents[E] };

export const YOU = "you";
const BOT = "bot";
const BOT_NAME = "Bot";
const ROUND_MS = 10_000;
/** Matches the client's event playback speed, so the next round waits for the story to finish. */
const EVENT_MS = 700;

export class BotRoom {
  private game!: GameState;
  private actions: ActionMap = {};
  private botMove!: Action;
  /** What you did each round. Kept across rematches, so the bot keeps learning. */
  private habits: Habit[] = [];
  private timers: number[] = [];

  constructor(
    private on: Handlers,
    private name: string,
  ) {}

  start() {
    this.on.room({ code: "", players: [{ id: YOU, name: this.name }, { id: BOT, name: BOT_NAME }] });
    this.rematch();
  }

  rematch() {
    this.game = createGame([
      { id: YOU, name: this.name },
      { id: BOT, name: BOT_NAME },
    ]);
    this.startRound();
  }

  submit(round: number, action: Action, ack: (r: Ack) => void) {
    if (round !== this.game.round || this.actions[YOU]) return ack({ ok: false, error: "That round is already over." });
    const check = validateAction(this.game, YOU, action);
    if (!check.ok) return ack({ ok: false, error: `You can't do that right now (${check.code}).` });
    this.actions[YOU] = action;
    ack({ ok: true });
    if (this.actions[BOT]) this.reveal();
  }

  stop() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  private later(fn: () => void, ms: number) {
    this.timers.push(window.setTimeout(fn, ms));
  }

  private startRound() {
    this.stop();
    this.actions = {};
    // Decided up front from the board and your past habits, never from this round's pick.
    this.botMove = habitBot(this.game, BOT, this.habits, Math.random);
    this.on.round_start({ round: this.game.round, durationMs: ROUND_MS, state: this.game });
    this.later(() => {
      this.actions[BOT] = this.botMove;
      this.on.locked(BOT);
      if (this.actions[YOU]) this.reveal();
    }, 1200 + Math.random() * 3500);
    this.later(() => this.reveal(), ROUND_MS + 300);
  }

  private reveal() {
    this.stop();
    const before = this.game;
    const result = resolveRound(before, { ...this.actions, [BOT]: this.botMove });
    this.habits.push(habitOf(before, BOT, YOU, result.actions[YOU]?.type ?? "none"));
    this.game = result.state;
    this.on.round_result(result);
    if (result.state.status === "playing") this.later(() => this.startRound(), (result.events.length + 1) * EVENT_MS + 2200);
  }
}
