import { useEffect, useRef, useState } from "react";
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
import { socket } from "./socket";

const ICON: Record<string, string> = {
  reload: "🔋",
  fire: "🔫",
  block: "🛡️",
  double_fire: "🔫🔫",
  split_fire: "🔫🔫",
  double_block: "🛡️🛡️",
  none: "💤",
};
const LABEL: Record<string, string> = {
  double_fire: "double shot",
  split_fire: "split shot",
  double_block: "block 2",
};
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
    const onConnect = () => setMyId(socket.id ?? "");
    if (socket.connected) onConnect();
    socket.on("connect", onConnect);
    socket.on("room", (info) => {
      setRoom(info);
      setPhase((p) => (p === "lobby" ? "waiting" : p));
    });
    socket.on("round_start", (p) => {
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
    });
    socket.on("locked", (id) => {
      if (id !== socket.id) setOppLocked(true);
    });
    socket.on("round_result", (r) => {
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
    });
    socket.on("opponent_left", () => reset("Your opponent left the game."));
    return () => {
      socket.removeAllListeners();
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (phase !== "choosing") return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [phase]);

  const saveName = () => localStorage.setItem("rfb-name", name.trim());

  const create = () => {
    saveName();
    socket.emit("create", name, (r) => (r.ok ? setError("") : setError(r.error)));
  };
  const join = () => {
    saveName();
    socket.emit("join", codeInput, name, (r) => (r.ok ? setError("") : setError(r.error)));
  };
  const pick = (action: Action) => {
    if (myPick) return;
    setMyPick(action);
    socket.emit("submit", round, action, (r) => {
      if (!r.ok) {
        setMyPick(null);
        setError(r.error);
      }
    });
  };

  // ---- Lobby / waiting ----
  if (phase === "lobby" || phase === "waiting") {
    return (
      <main className="card center">
        <h1>Reload · Fire · Block</h1>
        {phase === "lobby" ? (
          <>
            <p className="muted">Two players. Pick in secret. Reveal together.</p>
            <input placeholder="Your name" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="primary" onClick={create}>Create room</button>
            <div className="or">or join a friend</div>
            <div className="row">
              <input
                placeholder="CODE"
                maxLength={4}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                style={{ textTransform: "uppercase", letterSpacing: 4, textAlign: "center" }}
              />
              <button onClick={join} disabled={codeInput.length !== 4}>Join</button>
            </div>
            {error && <p className="error">{error}</p>}
            <Rules />
          </>
        ) : (
          <>
            <p className="muted">Share this code with your opponent:</p>
            <div className="code">{room?.code}</div>
            <p className="muted">Waiting for player 2…</p>
          </>
        )}
      </main>
    );
  }

  if (!game) return null;
  const me = getPlayer(game, myId);
  const opp = game.players.find((p) => p.id !== myId);
  if (!me || !opp) return null;

  const legal = getLegalActions(game, myId);
  const remaining = Math.max(0, deadline - now);
  const secs = Math.ceil(remaining / 1000);
  const choosing = phase === "choosing";
  const myAction = result?.actions[myId];
  const oppAction = result?.actions[opp.id];
  const revealed = phase === "revealing" || phase === "over";

  return (
    <main className="card">
      <header className="top">
        <span>Round {round} / {game.rules.maxRounds}</span>
        <span className="muted">Room {room?.code}</span>
      </header>

      <div className="arena">
        <Fighter p={me} you />
        <div className="vs">VS</div>
        <Fighter p={opp} />
      </div>

      {choosing && (
        <>
          <div className="timer">
            <div className="bar" style={{ width: `${(remaining / durationMs) * 100}%` }} />
            <span>{secs}s</span>
          </div>
          <div className="picks">
            <Pick icon="🔋" label="Reload" hint="+1 ammo" disabled={!legal.reload || !!myPick} active={myPick?.type === "reload"} onClick={() => pick({ type: "reload" })} />
            <Pick icon="🔫" label="Fire" hint="costs 1 ammo" disabled={!legal.fireTargets.includes(opp.id) || !!myPick} active={myPick?.type === "fire"} onClick={() => pick({ type: "fire", targetId: opp.id })} />
            <Pick icon="🛡️" label="Block" hint="stops 1 bullet" disabled={!legal.block || !!myPick} active={myPick?.type === "block"} onClick={() => pick({ type: "block" })} />
            <Pick icon="🔫🔫" label="Double shot" hint={`costs ${game.rules.doubleFireCost} ammo`} disabled={!legal.doubleFireTargets.includes(opp.id) || !!myPick} active={myPick?.type === "double_fire"} onClick={() => pick({ type: "double_fire", targetId: opp.id })} />
            <Pick icon="🛡️🛡️" label="Block 2" hint="stops double shot only" disabled={!legal.doubleBlock || !!myPick} active={myPick?.type === "double_block"} onClick={() => pick({ type: "double_block" })} />
          </div>
          <p className="muted small">Blocks: max {game.rules.maxConsecutiveBlocks} in a row (Block and Block 2 share the limit).</p>
          <p className="status">
            {myPick ? "Locked in ✔" : "Choose your move…"} · {oppLocked ? `${opp.name} locked in ✔` : `${opp.name} is thinking…`}
          </p>
          {myPick && <p className="muted small">If time runs out before you choose, you do nothing.</p>}
          {error && <p className="error">{error}</p>}
        </>
      )}

      {revealed && result && (
        <>
          <div className="reveal">
            <RevealCard who={me.name} action={myAction} />
            <RevealCard who={opp.name} action={oppAction} />
          </div>
          <ul className="log">
            {result.events.slice(0, shownEvents).map((e, i) => (
              <li key={i} className={e.type}>{describe(e, game, myId, result)}</li>
            ))}
          </ul>
        </>
      )}

      {phase === "over" && (
        <div className="over">
          <h2>{game.winnerId === myId ? "🏆 You win!" : game.winnerId ? `💀 ${opp.name} wins` : "🤝 Draw"}</h2>
          <p className="muted">{endText(game)}</p>
          <button className="primary" onClick={() => { setRematchSent(true); socket.emit("rematch"); }} disabled={rematchSent}>
            {rematchSent ? "Waiting for opponent…" : "Rematch"}
          </button>
          <button onClick={() => { socket.disconnect(); socket.connect(); reset(); }}>Leave</button>
        </div>
      )}
    </main>
  );
}

function Fighter({ p, you }: { p: PlayerState; you?: boolean }) {
  return (
    <div className={`fighter ${p.alive ? "" : "dead"}`}>
      <div className="name">{p.name}{you ? " (you)" : ""}</div>
      <div className="stat">❤️ {p.hp}</div>
      <div className="stat">🔋 {"●".repeat(p.ammo)}{"○".repeat(Math.max(0, 3 - p.ammo))}</div>
    </div>
  );
}

function Pick(props: { icon: string; label: string; hint: string; disabled: boolean; active: boolean; onClick: () => void }) {
  return (
    <button className={`pick ${props.active ? "active" : ""}`} disabled={props.disabled && !props.active} onClick={props.onClick}>
      <span className="icon">{props.icon}</span>
      <strong>{props.label}</strong>
      <small>{props.hint}</small>
    </button>
  );
}

function RevealCard({ who, action }: { who: string; action?: ResolvedAction }) {
  const t = action?.type ?? "none";
  return (
    <div className="flip">
      <div className="icon big">{ICON[t]}</div>
      <div>{who}</div>
      <small>{t === "none" ? "no move (timed out)" : (LABEL[t] ?? t)}</small>
    </div>
  );
}

function describe(e: RoundEvent, g: GameState, myId: string, r: RoundResult): string {
  const n = (id: string) => (id === myId ? "You" : (g.players.find((p) => p.id === id)?.name ?? "?"));
  const isYou = (id: string) => id === myId;
  void r;
  switch (e.type) {
    case "reloaded": return `🔋 ${n(e.playerId)} reload${isYou(e.playerId) ? "" : "s"} (ammo ${e.ammo})`;
    case "blocked": return `🛡️ ${n(e.playerId)} block${isYou(e.playerId) ? "" : "s"}`;
    case "double_blocked": return `🛡️🛡️ ${n(e.playerId)} block${isYou(e.playerId) ? "" : "s"} double`;
    case "idle": return `💤 ${n(e.playerId)} did nothing`;
    case "fired": return `${e.bullets === 2 ? "🔫🔫" : "🔫"} ${n(e.shooterId)} fire${isYou(e.shooterId) ? "" : "s"} ${e.bullets === 2 ? "2 bullets " : ""}at ${n(e.targetId)}`;
    case "shot_blocked": return `🛡️ ${e.bullets === 2 ? "Double shot" : "Shot"} at ${n(e.targetId)} blocked!`;
    case "hit": return `💥 ${n(e.targetId)} ${isYou(e.targetId) ? "are" : "is"} hit (HP ${e.hpLeft})`;
    case "eliminated": return `☠️ ${n(e.playerId)} ${isYou(e.playerId) ? "are" : "is"} eliminated`;
  }
}

function endText(g: GameState): string {
  if (g.endReason === "all_eliminated") return "Both players went down together.";
  if (g.endReason === "round_limit") return `Nobody won in ${g.rules.maxRounds} rounds.`;
  return "Last one standing.";
}

function Rules() {
  return (
    <details className="rules">
      <summary>How to play</summary>
      <ul>
        <li>Each round you have a few seconds to secretly pick a move. Both reveal together.</li>
        <li>🔋 Reload: +1 ammo (max 3). 🔫 Fire: spend 1 ammo to hit your opponent. 🛡️ Block: stops a single bullet (max 2 in a row).</li>
        <li>🔫🔫 Double shot: spend 2 ammo. A regular Block can't stop it, only 🛡️🛡️ Block 2 can. Block 2 does NOT stop single bullets.</li>
        <li>Both fire = both hit. Miss the timer = you do nothing and are unprotected.</li>
        <li>One hit and you're out. Last one standing wins.</li>
      </ul>
    </details>
  );
}
