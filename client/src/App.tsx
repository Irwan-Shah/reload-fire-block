import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  getLegalActions,
  getPlayer,
  type Action,
  type GameState,
  type PlayerState,
  type ResolvedAction,
  type RoomInfo,
  type RoundEvent,
  type RoundResult,
} from "@rfb/shared";
import { BotRoom, YOU, type Handlers } from "./botRoom";
import { socket } from "./socket";

const EVENT_MS = 700;

type Phase = "lobby" | "waiting" | "choosing" | "revealing" | "over";

export function App() {
  const [myId, setMyId] = useState<string>("");
  const [name, setName] = useState(() => localStorage.getItem("rfb-name") ?? "");
  const [codeInput, setCodeInput] = useState("");
  const [error, setError] = useState("");
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [phase, setPhase] = useState<Phase>("lobby");
  const [game, setGame] = useState<GameState | null>(null); // what the scoreboard shows
  const [round, setRound] = useState(1);
  const [deadline, setDeadline] = useState(0);
  const [durationMs, setDurationMs] = useState(10000);
  const [now, setNow] = useState(Date.now());
  const [myPick, setMyPick] = useState<Action | null>(null);
  const [oppLocked, setOppLocked] = useState(false);
  const [result, setResult] = useState<RoundResult | null>(null);
  const [shownEvents, setShownEvents] = useState(0);
  const [rematchSent, setRematchSent] = useState(false);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const [mode, setMode] = useState<"online" | "bot">("online");
  // Whether we can reach the game server. Emits made while offline are buffered silently, so the lobby needs to say so.
  const [serverUp, setServerUp] = useState(socket.connected);
  const bot = useRef<BotRoom | null>(null);
  const handlers = useRef<Handlers | null>(null);
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  const reset = (msg = "") => {
    clearTimers();
    setRoom(null);
    setGame(null);
    setPhase("lobby");
    setError(msg);
  };

  useEffect(() => {
    const onConnect = () => {
      setMyId(socket.id ?? "");
      setServerUp(true);
    };
    if (socket.connected) onConnect();
    socket.on("connect", onConnect);
    socket.on("disconnect", () => setServerUp(false));
    socket.on("connect_error", () => setServerUp(false));
    const on: Handlers = {
      room: (info) => {
        setRoom(info);
        setPhase((p) => (p === "lobby" ? "waiting" : p));
      },
      round_start: (p) => {
      clearTimers();
      setGame(p.state);
      setRound(p.round);
      setDurationMs(p.durationMs);
      setDeadline(Date.now() + p.durationMs);
      setMyPick(null);
      setOppLocked(false);
      setResult(null);
      setRematchSent(false);
      setError("");
      setPhase("choosing");
      },
      locked: (id) => {
        if (id !== socket.id && id !== YOU) setOppLocked(true);
      },
      round_result: (r) => {
      clearTimers();
      setResult(r);
      setShownEvents(0);
      setPhase("revealing");
      // Play the events back one by one, then update the scoreboard.
      r.events.forEach((_, i) => {
        timers.current.push(window.setTimeout(() => setShownEvents(i + 1), (i + 1) * EVENT_MS));
      });
      timers.current.push(
        window.setTimeout(() => {
          setGame(r.state);
          if (r.state.status === "finished") setPhase("over");
        }, (r.events.length + 1) * EVENT_MS),
      );
      },
      opponent_left: () => reset("Your opponent left the game."),
    };
    handlers.current = on;
    // The bot room calls `on` directly; the socket gets the same handlers.
    for (const [event, fn] of Object.entries(on)) socket.on(event as keyof Handlers, fn as never);
    return () => {
      socket.removeAllListeners();
      bot.current?.stop();
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (phase !== "choosing") return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [phase]);

  const saveName = () => localStorage.setItem("rfb-name", name.trim());

  const copyCode = async () => {
    const code = room?.code ?? "";
    try {
      await navigator.clipboard.writeText(code);
      return setCopied("ok");
    } catch {
      // Clipboard API is missing on plain-http hosts and can be denied; fall back to the old copy command.
    }
    const ta = document.createElement("textarea");
    ta.value = code;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    setCopied(ok ? "ok" : "fail");
  };

  const create = () => {
    saveName();
    setCopied("");
    socket.emit("create", name, (r) => (r.ok ? setError("") : setError(r.error)));
  };
  const join = () => {
    saveName();
    socket.emit("join", codeInput, name, (r) => (r.ok ? setError("") : setError(r.error)));
  };
  const playBot = () => {
    saveName();
    setMode("bot");
    // Reuse the room across games so the bot remembers your habits for the whole visit.
    bot.current ??= new BotRoom(handlers.current!, name.trim() || "You");
    bot.current.start();
  };
  const pick = (action: Action) => {
    if (myPick) return;
    setMyPick(action);
    const ack = (r: { ok: boolean; error?: string }) => {
      if (!r.ok) {
        setMyPick(null);
        setError(r.error ?? "");
      }
    };
    if (mode === "bot") bot.current!.submit(round, action, ack);
    else socket.emit("submit", round, action, ack);
  };
  const rematch = () => {
    setRematchSent(true);
    if (mode === "bot") bot.current!.rematch();
    else socket.emit("rematch");
  };
  const leave = () => {
    if (mode === "bot") bot.current?.stop();
    else {
      socket.disconnect();
      socket.connect();
    }
    setMode("online");
    reset();
  };

  // ---- Lobby / waiting ----
  if (phase === "lobby" || phase === "waiting") {
    return (
      <main className="sheet lobby">
        <h1 className="title" aria-label="Reload, Fire, Block">
          <Overprint text="Reload" />
          <Overprint text="Fire" />
          <Overprint text="Block" />
        </h1>
        {phase === "lobby" ? (
          <div className="lobby-body">
            <p className="lede">A duel for two. You both pick a move in secret, then reveal at the same time.</p>
            <label className="field">
              <span>Your name</span>
              <input maxLength={16} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
            </label>
            <div className="start">
              <button className="btn btn-ink" onClick={create} disabled={!serverUp}>Create a room</button>
              <button className="btn" onClick={playBot}>Practice vs bot</button>
            </div>
            <p className="quiet start-note">The bot learns your habits as you play, so switch things up.</p>
            <form
              className="join"
              onSubmit={(e) => {
                e.preventDefault();
                if (codeInput.length === 4) join();
              }}
            >
              <label className="field">
                <span>Got a code from a friend?</span>
                <input
                  className="code-input"
                  maxLength={4}
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  aria-label="Room code"
                />
              </label>
              <button className="btn" type="submit" disabled={codeInput.length !== 4 || !serverUp}>Join</button>
            </form>
            {!serverUp && (
              <p className="error" role="alert">
                Can't reach the game server, so online rooms are unavailable. Start it with npm run dev:server. Practice vs bot still works.
              </p>
            )}
            {error &&<p className="error" role="alert">{error}</p>}
            <Rules />
          </div>
        ) : (
          <div className="lobby-body">
            <p className="lede">Send this code to your opponent.</p>
            <Overprint className="room-code" text={room?.code ?? ""} />
            <button className="btn copy" onClick={copyCode}>
              {copied === "ok" ? "Code copied" : "Copy code"}
            </button>
            {copied === "fail" && <p className="error" role="alert">Couldn't copy. Select the code and copy it by hand.</p>}
            <p className="quiet waiting">Waiting for them to join</p>
          </div>
        )}
      </main>
    );
  }

  if (!game) return null;
  const meId = mode === "bot" ? YOU : myId;
  const me = getPlayer(game, meId);
  const opp = game.players.find((p) => p.id !== meId);
  if (!me || !opp) return null;

  const legal = getLegalActions(game, meId);
  const remaining = Math.max(0, deadline - now);
  const secs = Math.ceil(remaining / 1000);
  const choosing = phase === "choosing";
  const myAction = result?.actions[meId];
  const oppAction = result?.actions[opp.id];
  const revealed = phase === "revealing" || phase === "over";
  const canFire = legal.fireTargets.includes(opp.id);
  const blocksLeft = game.rules.maxConsecutiveBlocks - me.blockStreak;

  return (
    <main className="sheet game">
      <header className="top">
        <span>Round {round} of {game.rules.maxRounds}</span>
        <span className="quiet">{mode === "bot" ? "Practice vs bot" : `Room ${room?.code}`}</span>
      </header>

      <div className="arena">
        <Fighter p={me} max={game.rules.maxAmmo} side="you" />
        <Fighter p={opp} max={game.rules.maxAmmo} side="them" />
      </div>

      {choosing && (
        <section className="choose" aria-label="Choose your move">
          <div className="clock">
            <span className={`secs ${secs <= 3 ? "late" : ""}`}>{secs}</span>
            <div className="fuse">
              <div style={{ width: `${(remaining / durationMs) * 100}%` }} />
            </div>
          </div>
          <div className="moves">
            <Move kind="reload" label="Reload" hint={legal.reload ? `+${game.rules.ammoPerReload} ammo` : "Ammo full"} disabled={!legal.reload || !!myPick} active={myPick?.type === "reload"} onClick={() => pick({ type: "reload" })} />
            <Move kind="fire" label="Fire" hint={canFire ? `Uses ${game.rules.fireCost} ammo` : "No ammo"} disabled={!canFire || !!myPick} active={myPick?.type === "fire"} onClick={() => pick({ type: "fire", targetId: opp.id })} />
            <Move kind="block" label="Block" hint={legal.block ? `${blocksLeft} more in a row` : "Rest a round first"} disabled={!legal.block || !!myPick} active={myPick?.type === "block"} onClick={() => pick({ type: "block" })} />
          </div>
          <p className="status" aria-live="polite">
            <span className={myPick ? "ink-you" : ""}>
              {myPick ? "You're locked in." : "Pick before the clock runs out, or you do nothing."}
            </span>{" "}
            <span className={oppLocked ? "ink-them" : "quiet"}>
              {oppLocked ? `${opp.name} is locked in.` : `${opp.name} is still choosing.`}
            </span>
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      )}

      {revealed && result && (
        <section className="reveal" aria-label="Round result">
          <div className="clash">
            <Glyph kind={myAction?.type ?? "none"} className="clash-you" />
            <Glyph kind={oppAction?.type ?? "none"} className="clash-them" />
          </div>
          <div className="clash-caption">
            <span className="ink-you">You {verb(myAction)}</span>
            <span className="ink-them">{opp.name} {verb(oppAction)}</span>
          </div>
          <ol className="log">
            {result.events.slice(0, shownEvents).map((e, i) => (
              <li key={i} className={`ev-${e.type} ${actorOf(e) === meId ? "ink-you" : "ink-them"}`}>
                {describe(e, game, meId)}
              </li>
            ))}
          </ol>
        </section>
      )}

      {phase === "over" && (
        <section className="over">
          <Overprint
            className={`verdict ${game.winnerId === meId ? "won" : game.winnerId ? "lost" : "draw"}`}
            text={game.winnerId === meId ? "You win" : game.winnerId ? `${opp.name} wins` : "Draw"}
          />
          <p className="quiet">{endText(game)}</p>
          <div className="over-actions">
            <button className="btn btn-ink" onClick={rematch} disabled={rematchSent}>
              {rematchSent ? `Waiting for ${opp.name}` : "Play again"}
            </button>
            <button className="btn" onClick={leave}>{mode === "bot" ? "Back to menu" : "Leave room"}</button>
          </div>
        </section>
      )}
    </main>
  );
}

/** Two-ink misregistered type: a blue plate printed over an offset pink plate. */
function Overprint({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span className={`overprint ${className}`} data-text={text}>
      {text}
    </span>
  );
}

function Fighter({ p, max, side }: { p: PlayerState; max: number; side: "you" | "them" }) {
  return (
    <div className={`fighter fighter-${side} ${p.alive ? "" : "down"}`}>
      <div className="fighter-name">
        {p.name}
        {side === "you" && <span className="quiet"> (you)</span>}
      </div>
      <div className="meter" aria-label={`${p.hp} health`}>
        <span className="meter-label">Health</span>
        <span className="pips">
          {Array.from({ length: Math.max(p.hp, 0) }, (_, i) => <i key={i} className="pip hp" />)}
        </span>
      </div>
      <div className="meter" aria-label={`${p.ammo} of ${max} ammo`}>
        <span className="meter-label">Ammo</span>
        <span className="pips">
          {Array.from({ length: max }, (_, i) => <i key={i} className={`pip shell ${i < p.ammo ? "full" : ""}`} />)}
        </span>
      </div>
    </div>
  );
}

function Move(props: { kind: string; label: string; hint: string; disabled: boolean; active: boolean; onClick: () => void }) {
  return (
    <button
      className={`move ${props.active ? "picked" : ""}`}
      disabled={props.disabled && !props.active}
      aria-pressed={props.active}
      onClick={props.onClick}
    >
      <Glyph kind={props.kind} />
      <span className="move-label">{props.label}</span>
      <span className="move-hint">{props.hint}</span>
    </button>
  );
}

const GLYPHS: Record<string, ReactNode> = {
  reload: (
    <g>
      <rect x="14" y="22" width="10" height="34" rx="5" />
      <rect x="29" y="12" width="10" height="44" rx="5" />
      <rect x="44" y="22" width="10" height="34" rx="5" />
    </g>
  ),
  fire: <path d="M34 4 L40 24 L60 18 L46 34 L62 48 L41 45 L36 64 L29 46 L8 52 L22 36 L6 20 L27 25 Z" />,
  block: <path d="M34 6 C44 12 52 13 60 13 C60 38 52 54 34 62 C16 54 8 38 8 13 C16 13 24 12 34 6 Z" />,
  none: <circle cx="34" cy="34" r="22" fill="none" stroke="currentColor" strokeWidth="6" strokeDasharray="7 7" />,
};

/** Move marks, inked with currentColor. */
function Glyph({ kind, className = "" }: { kind: string; className?: string }) {
  return (
    <svg className={`glyph ${className}`} viewBox="0 0 68 68" aria-hidden="true" fill="currentColor">
      {GLYPHS[kind] ?? GLYPHS.none}
    </svg>
  );
}

function verb(a?: ResolvedAction): string {
  switch (a?.type) {
    case "reload": return "reloaded";
    case "fire": return "fired";
    case "block": return "blocked";
    default: return "ran out of time";
  }
}

function actorOf(e: RoundEvent): string {
  if (e.type === "fired" || e.type === "shot_blocked") return e.shooterId;
  if (e.type === "hit") return e.targetId; // the one who takes the hit owns the line
  return e.playerId;
}

function describe(e: RoundEvent, g: GameState, myId: string): string {
  const n = (id: string) => (id === myId ? "You" : (g.players.find((p) => p.id === id)?.name ?? "?"));
  const isYou = (id: string) => id === myId;
  switch (e.type) {
    case "reloaded": return `${n(e.playerId)} reload${isYou(e.playerId) ? "" : "s"} to ${e.ammo} ammo.`;
    case "blocked": return `${n(e.playerId)} put${isYou(e.playerId) ? "" : "s"} up a block.`;
    case "idle": return `${n(e.playerId)} didn't move in time.`;
    case "fired": return `${n(e.shooterId)} fire${isYou(e.shooterId) ? "" : "s"} at ${isYou(e.targetId) ? "you" : n(e.targetId)}.`;
    case "shot_blocked": return `The shot bounces off ${isYou(e.targetId) ? "your" : `${n(e.targetId)}'s`} block.`;
    case "hit": return `${n(e.targetId)} ${isYou(e.targetId) ? "are" : "is"} hit, ${e.hpLeft} health left.`;
    case "eliminated": return `${n(e.playerId)} ${isYou(e.playerId) ? "are" : "is"} out.`;
  }
}

function endText(g: GameState): string {
  if (g.endReason === "all_eliminated") return "You took each other down in the same round.";
  if (g.endReason === "round_limit") return `Nobody landed the last shot in ${g.rules.maxRounds} rounds.`;
  return "Last one standing.";
}

function Rules() {
  return (
    <details className="rules">
      <summary>How to play</summary>
      <dl>
        <dt>Reload</dt>
        <dd>Gain 1 ammo. You can hold up to 3.</dd>
        <dt>Fire</dt>
        <dd>Spend 1 ammo to shoot your opponent.</dd>
        <dt>Block</dt>
        <dd>Stop an incoming shot. Twice in a row at most.</dd>
      </dl>
      <p>If you both fire, you both get hit. If the clock runs out, you do nothing and you're open to a shot. One hit and you're out.</p>
    </details>
  );
}
