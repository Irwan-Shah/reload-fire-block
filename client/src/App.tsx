import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  EVENT_MS,
  MAX_ROOM_PLAYERS,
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
  const [locked, setLocked] = useState<string[]>([]); // other players who have locked in this round
  const [gone, setGone] = useState<string[]>([]); // players who left the room
  const [notice, setNotice] = useState("");
  // Fire and Double shot need a target, Split shot needs two: this is the move waiting for them.
  const [pending, setPending] = useState<null | "fire" | "double_fire" | "split_fire">(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [result, setResult] = useState<RoundResult | null>(null);
  const [shownEvents, setShownEvents] = useState(0);
  const [rematchSent, setRematchSent] = useState(false);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const [mode, setMode] = useState<"online" | "bot">("online");
  // Whether we can reach the game server. Emits made while offline are buffered silently, so the lobby needs to say so.
  const [serverUp, setServerUp] = useState(socket.connected);
  const bot = useRef<BotRoom | null>(null);
  const handlers = useRef<Handlers | null>(null);
  const roomRef = useRef<RoomInfo | null>(null);
  const phaseRef = useRef<Phase>("lobby");
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  const reset = (msg = "") => {
    clearTimers();
    setRoom(null);
    roomRef.current = null;
    setGame(null);
    setLocked([]);
    setGone([]);
    setNotice("");
    setPending(null);
    setTargets([]);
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
        roomRef.current = info;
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
      setPending(null);
      setTargets([]);
      setNotice("");
      setLocked([]);
      setResult(null);
      setRematchSent(false);
      setError("");
      setPhase("choosing");
      },
      locked: (id) => {
        if (id !== socket.id && id !== YOU) setLocked((l) => (l.includes(id) ? l : [...l, id]));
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
      player_left: (id, name) => {
        // The host leaving a lobby closes the room, so there is nothing left to wait for.
        if (phaseRef.current === "waiting" && roomRef.current?.hostId === id) {
          return reset("The host left, so the room closed.");
        }
        setGone((g) => [...g, id]);
        setNotice(`${name} left the game.`);
      },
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
    phaseRef.current = phase;
  }, [phase]);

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
  const start = () => {
    socket.emit("start", (r) => (r.ok ? setError("") : setError(r.error)));
  };
  const addBot = () => socket.emit("add_bot", (r) => (r.ok ? setError("") : setError(r.error)));
  const removeBot = (id: string) => socket.emit("remove_bot", id, (r) => (r.ok ? setError("") : setError(r.error)));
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
    setPending(null);
    setTargets([]);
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
            <p className="lede">A duel for two to four. Everyone picks a move in secret, then all reveal at the same time.</p>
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
            <p className="lede">Send this code to your friends. Up to {MAX_ROOM_PLAYERS} can play.</p>
            <Overprint className="room-code" text={room?.code ?? ""} />
            <button className="btn copy" onClick={copyCode}>
              {copied === "ok" ? "Code copied" : "Copy code"}
            </button>
            {copied === "fail" && <p className="error" role="alert">Couldn't copy. Select the code and copy it by hand.</p>}
            <ul className="roster" aria-label="Players in the room">
              {room?.players.map((p) => (
                <li key={p.id} className={p.id === myId ? "ink-you" : "ink-them"}>
                  {p.name}
                  {p.id === myId && <span className="quiet"> (you)</span>}
                  {p.id === room.hostId && <span className="quiet"> (host)</span>}
                  {p.bot && room.hostId === myId && (
                    <button className="roster-remove" onClick={() => removeBot(p.id)} aria-label={`Remove ${p.name}`}>remove</button>
                  )}
                </li>
              ))}
            </ul>
            {room && room.hostId === myId ? (
              <>
                <button className="btn btn-ink" onClick={start} disabled={room.players.length < 2}>Start game</button>
                {room.players.length < MAX_ROOM_PLAYERS && <button className="btn" onClick={addBot}>Add bot</button>}
                {room.players.length < 2 && <p className="quiet waiting">Waiting for someone to join</p>}
              </>
            ) : (
              <p className="quiet waiting">Waiting for {room?.players.find((p) => p.id === room.hostId)?.name ?? "the host"} to start</p>
            )}
            <button className="btn" onClick={leave}>Leave room</button>
            {error && <p className="error" role="alert">{error}</p>}
          </div>
        )}
      </main>
    );
  }

  if (!game) return null;
  const meId = mode === "bot" ? YOU : myId;
  const me = getPlayer(game, meId);
  const opps = game.players.filter((p) => p.id !== meId);
  const livingOpps = opps.filter((p) => p.alive);
  if (!me || opps.length === 0) return null;
  const nameOf = (id: string) => game.players.find((p) => p.id === id)?.name ?? "?";
  /** How a name reads inside a sentence about what happened to you. */
  const whom = (id: string) => (id === meId ? "you" : nameOf(id));

  const legal = getLegalActions(game, meId);
  const remaining = Math.max(0, deadline - now);
  const secs = Math.ceil(remaining / 1000);
  const choosing = phase === "choosing";
  const revealed = phase === "revealing" || phase === "over";
  const blocksLeft = game.rules.maxConsecutiveBlocks - me.blockStreak;
  const canFire = legal.fireTargets.length > 0;
  const canDouble = legal.doubleFireTargets.length > 0;
  const canSplit = legal.splitFirePairs.length > 0;
  // 2 bullets can reach you from one foe's double shot, or from two foes firing at once.
  const twoCanReachMe =
    livingOpps.some((p) => p.ammo >= game.rules.doubleFireCost) ||
    livingOpps.filter((p) => p.ammo >= game.rules.fireCost).length >= 2;
  const waitingOn = livingOpps.filter((p) => !locked.includes(p.id));
  const connected = game.players.filter((p) => !gone.includes(p.id)).length;
  const winner = game.players.find((p) => p.id === game.winnerId);
  const many = game.players.length > 2;

  // Fire and Double shot go straight out when there is only one possible target, otherwise ask who.
  const aim = (kind: "fire" | "double_fire") => {
    const ids = kind === "fire" ? legal.fireTargets : legal.doubleFireTargets;
    if (ids.length === 1) return pick({ type: kind, targetId: ids[0]! });
    setPending(kind);
    setTargets([]);
  };
  const aimSplit = () => {
    if (legal.splitFirePairs.length === 1) return pick({ type: "split_fire", targetIds: legal.splitFirePairs[0]! });
    setPending("split_fire");
    setTargets([]);
  };
  const target = (id: string) => {
    if (pending === "split_fire") {
      const next = targets.includes(id) ? targets.filter((t) => t !== id) : [...targets, id];
      if (next.length === 2) return pick({ type: "split_fire", targetIds: [next[0]!, next[1]!] });
      return setTargets(next);
    }
    if (pending) pick({ type: pending, targetId: id });
  };
  const aimIds =
    pending === "fire"
      ? legal.fireTargets
      : pending === "double_fire"
        ? legal.doubleFireTargets
        : Array.from(new Set(legal.splitFirePairs.flat()));

  // Everyone who played the round just resolved (nobody, if a player leaving ended the game).
  const contenders = result ? game.players.filter((p) => p.id in result.actions) : [];
  const headToHead = contenders.length === 2 && contenders.some((p) => p.id === meId);
  const foe = contenders.find((p) => p.id !== meId);
  const did = (id: string) => result?.actions[id];

  return (
    <main className="sheet game">
      <header className="top">
        <span>Round {round} of {game.rules.maxRounds}</span>
        <span className="quiet">{mode === "bot" ? "Practice vs bot" : `Room ${room?.code}`}</span>
      </header>

      <div className={`arena ${many ? "many" : ""}`}>
        <Fighter p={me} max={game.rules.maxAmmo} side="you" />
        {opps.map((o) => (
          <Fighter key={o.id} p={o} max={game.rules.maxAmmo} side="them" />
        ))}
      </div>

      {notice && <p className="quiet" role="status">{notice}</p>}

      {choosing && (
        <section className="choose" aria-label="Choose your move">
          <div className="clock">
            <span className={`secs ${secs <= 3 ? "late" : ""}`}>{secs}</span>
            <div className="fuse">
              <div style={{ width: `${Math.min(100, (remaining / durationMs) * 100)}%` }} />
            </div>
          </div>
          {me.alive ? (
            <>
              <div className="moves">
                <Move kind="reload" label="Reload" hint={legal.reload ? `+${game.rules.ammoPerReload} ammo` : "Ammo full"} disabled={!legal.reload || !!myPick} active={myPick?.type === "reload"} onClick={() => pick({ type: "reload" })} />
                <Move kind="fire" label="Fire" hint={canFire ? `Uses ${game.rules.fireCost} ammo` : "No ammo"} disabled={!canFire || !!myPick} active={myPick?.type === "fire"} onClick={() => aim("fire")} />
                <Move kind="block" label="Block" hint={legal.block ? `Stops 1 bullet · ${blocksLeft} left` : "Rest a round first"} disabled={!legal.block || !!myPick} active={myPick?.type === "block"} onClick={() => pick({ type: "block" })} />
                <Move kind="double_fire" label="Double shot" hint={canDouble ? `Uses ${game.rules.doubleFireCost} ammo · only Block 2 stops it` : `Needs ${game.rules.doubleFireCost} ammo`} disabled={!canDouble || !!myPick} active={myPick?.type === "double_fire"} onClick={() => aim("double_fire")} />
                <Move kind="double_block" label="Block 2" hint={!legal.doubleBlock ? "Rest a round first" : twoCanReachMe ? "Stops exactly 2 bullets" : "Nobody can send 2 bullets"} disabled={!legal.doubleBlock || !!myPick} active={myPick?.type === "double_block"} onClick={() => pick({ type: "double_block" })} />
                {many && livingOpps.length >= 2 && (
                  <Move kind="split_fire" label="Split shot" hint={canSplit ? `Uses ${game.rules.doubleFireCost} ammo · 1 bullet each at 2 players` : `Needs ${game.rules.doubleFireCost} ammo`} disabled={!canSplit || !!myPick} active={myPick?.type === "split_fire"} onClick={aimSplit} />
                )}
              </div>
              {pending && !myPick && (
                <div className="aim" role="group" aria-label="Choose a target">
                  <p>{pending === "split_fire" ? "Pick two players to shoot at." : "Pick who to shoot at."}</p>
                  <div className="aim-targets">
                    {aimIds.map((id) => (
                      <button key={id} className={`btn ${targets.includes(id) ? "btn-ink" : ""}`} aria-pressed={targets.includes(id)} onClick={() => target(id)}>
                        {nameOf(id)}
                      </button>
                    ))}
                    <button className="btn" onClick={() => { setPending(null); setTargets([]); }}>Cancel</button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="lede">You're out. Watch the others settle it.</p>
          )}
          <p className="status" aria-live="polite">
            {me.alive && (
              <>
                <span className={myPick ? "ink-you" : ""}>
                  {myPick ? "You're locked in." : "Pick before the clock runs out, or you do nothing."}
                </span>{" "}
              </>
            )}
            <span className={waitingOn.length === 0 ? "ink-them" : "quiet"}>
              {waitingOn.length === 0 ? "Everyone is locked in." : `Still choosing: ${waitingOn.map((p) => p.name).join(", ")}.`}
            </span>
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      )}

      {revealed && result && (
        <section className="reveal" aria-label="Round result">
          {headToHead && foe ? (
            <>
              <div className="clash">
                <Glyph kind={did(meId)?.type ?? "none"} className="clash-you" />
                <Glyph kind={did(foe.id)?.type ?? "none"} className="clash-them" />
              </div>
              <div className="clash-caption">
                <span className="ink-you">You {verb(did(meId), whom)}</span>
                <span className="ink-them">{foe.name} {verb(did(foe.id), whom)}</span>
              </div>
            </>
          ) : (
            contenders.length > 0 && (
              <ul className="clash-grid">
                {contenders.map((p) => (
                  <li key={p.id} className={p.id === meId ? "ink-you" : "ink-them"}>
                    <Glyph kind={did(p.id)?.type ?? "none"} />
                    <strong>{p.id === meId ? "You" : p.name}</strong>
                    <span>{verb(did(p.id), whom)}</span>
                  </li>
                ))}
              </ul>
            )
          )}
          <ol className="log">
            {result.events.slice(0, shownEvents).map((e, i) => (
              <li key={i} className={`ev-${e.type} ${actorOf(e, meId) === meId ? "ink-you" : "ink-them"}`}>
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
            text={game.winnerId === meId ? "You win" : winner ? `${winner.name} wins` : "Draw"}
          />
          <p className="quiet">{endText(game)}</p>
          <div className="over-actions">
            {(mode === "bot" || connected >= 2) && (
              <button className="btn btn-ink" onClick={rematch} disabled={rematchSent}>
                {rematchSent ? "Waiting for the others" : "Play again"}
              </button>
            )}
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
  double_fire: (
    <g>
      <path transform="translate(2 17) scale(0.56)" d="M34 4 L40 24 L60 18 L46 34 L62 48 L41 45 L36 64 L29 46 L8 52 L22 36 L6 20 L27 25 Z" />
      <path transform="translate(31 17) scale(0.56)" d="M34 4 L40 24 L60 18 L46 34 L62 48 L41 45 L36 64 L29 46 L8 52 L22 36 L6 20 L27 25 Z" />
    </g>
  ),
  split_fire: (
    <g>
      <g fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round">
        <path d="M12 56 L34 34" />
        <path d="M34 34 L53 13" />
        <path d="M34 34 L58 44" />
      </g>
      <circle cx="12" cy="56" r="6" />
      <circle cx="53" cy="13" r="7" />
      <circle cx="58" cy="44" r="7" />
    </g>
  ),
  double_block: (
    <g>
      <path transform="translate(3 14) scale(0.58)" d="M34 6 C44 12 52 13 60 13 C60 38 52 54 34 62 C16 54 8 38 8 13 C16 13 24 12 34 6 Z" />
      <path transform="translate(29 14) scale(0.58)" stroke="var(--paper)" strokeWidth="5" d="M34 6 C44 12 52 13 60 13 C60 38 52 54 34 62 C16 54 8 38 8 13 C16 13 24 12 34 6 Z" />
    </g>
  ),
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

function verb(a: ResolvedAction | undefined, whom: (id: string) => string): string {
  switch (a?.type) {
    case "reload": return "reloaded";
    case "fire": return `fired at ${whom(a.targetId)}`;
    case "double_fire": return `double-shot ${whom(a.targetId)}`;
    case "split_fire": return `split shots at ${whom(a.targetIds[0])} and ${whom(a.targetIds[1])}`;
    case "block": return "blocked";
    case "double_block": return "double-blocked";
    default: return "ran out of time";
  }
}

function actorOf(e: RoundEvent, meId: string): string {
  if (e.type === "shots_collided") return e.playerIds.includes(meId) ? meId : e.playerIds[0];
  if (e.type === "fired" || e.type === "shot_blocked") return e.shooterId;
  if (e.type === "hit") return e.targetId; // the one who takes the hit owns the line
  return e.playerId;
}

function describe(e: RoundEvent, g: GameState, myId: string): string {
  const n = (id: string) => (id === myId ? "You" : (g.players.find((p) => p.id === id)?.name ?? "?"));
  const isYou = (id: string) => id === myId;
  const whom = (id: string) => (isYou(id) ? "you" : n(id));
  switch (e.type) {
    case "reloaded": return `${n(e.playerId)} reload${isYou(e.playerId) ? "" : "s"} to ${e.ammo} ammo.`;
    case "blocked": return `${n(e.playerId)} put${isYou(e.playerId) ? "" : "s"} up a block.`;
    case "double_blocked": return `${n(e.playerId)} put${isYou(e.playerId) ? "" : "s"} up a double block.`;
    case "idle": return `${n(e.playerId)} didn't move in time.`;
    case "fired": return `${n(e.shooterId)} fire${isYou(e.shooterId) ? "" : "s"} ${e.bullets === 2 ? "two bullets " : ""}at ${whom(e.targetId)}.`;
    case "shots_collided": {
      const noun = e.bullets === 1 ? "bullet" : "bullets";
      const [a, b] = e.playerIds;
      if (isYou(a) || isYou(b)) return `Your ${noun} and ${n(isYou(a) ? b : a)}'s collide in mid-air.`;
      return `${n(a)}'s and ${n(b)}'s ${noun} collide in mid-air.`;
    }
    case "shot_blocked": {
      const whose = isYou(e.shooterId) ? "Your" : `${n(e.shooterId)}'s`;
      const block = e.incoming === 2 ? "double block" : "block";
      return `${whose} ${e.bullets === 2 ? "double shot" : "shot"} bounces off ${isYou(e.targetId) ? "your" : `${n(e.targetId)}'s`} ${block}.`;
    }
    case "hit": {
      const pile = e.incoming >= 2 ? ` ${e.incoming} bullets at once${e.incoming >= 3 ? ": nothing stops that" : ""}.` : "";
      return `${n(e.targetId)} ${isYou(e.targetId) ? "are" : "is"} hit by ${whom(e.shooterId)}, ${e.hpLeft} health left.${pile}`;
    }
    case "eliminated": return `${n(e.playerId)} ${isYou(e.playerId) ? "are" : "is"} out.`;
  }
}

function endText(g: GameState): string {
  if (g.endReason === "all_eliminated") return "The last players standing went down in the same round.";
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
        <dd>Spend 1 ammo to shoot one player.</dd>
        <dt>Block</dt>
        <dd>Stops exactly 1 bullet. Twice in a row at most.</dd>
        <dt>Double shot</dt>
        <dd>Spend 2 ammo to put two bullets into one player. A plain Block can't stop it.</dd>
        <dt>Block 2</dt>
        <dd>Stops exactly 2 bullets, like a double shot or two players firing at you. A single bullet goes straight through. Shares the limit with Block.</dd>
        <dt>Split shot</dt>
        <dd>Spend 2 ammo to shoot two different players at once, one bullet each. Block stops these.</dd>
      </dl>
      <p>Bullets fired at each other collide and cancel one-for-one, so a double shot beats a single. Bullets from different players at the same target add up, and nothing stops 3 or more. If the clock runs out, you do nothing and you're open to a shot. One hit and you're out. Last one standing wins.</p>
    </details>
  );
}
