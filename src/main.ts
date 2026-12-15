import { stepAi } from "./game/aiDriver";
import { applyAction, type Action } from "./game/actions";
import { actorForPhase, createInitialState, GameEngine } from "./game/engine";
import { validAssignments } from "./game/rules";
import { otherPlayer, RANGE_IDS, type GameState, type PlayerId } from "./game/types";
import { Net, getToken, saveToken, type NetStatus } from "./net";
import { SLOT, type Meta, type S2C, type SeatNames } from "./protocol";
import { bggButtonHtml, fetchNext, fetchPlay, logPlayOnBgg, parseRoomHash, playSummary, seatLink, signInUrl, watchLogged, type NextInfo, type PlayInfo } from "./vendor/geebkit/client";

const BGG_ID = 481290; // BoardGameGeek id of Grain Bites
import "./style.css";

const appEl = document.getElementById("app")!;
const HUB = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_HUB_URL ?? "").replace(/\/$/, "");

type Mode = "menu" | "ai" | "online";
let mode: Mode = "menu";
let engine = new GameEngine(createInitialState());
let selectedDieIndex: number | null = null;
let aiTimerScheduled = false;
let pendingResult: string[] | null = null;

/** Invite-link game: the server owns the game; `online.state` is its latest copy. */
interface Online {
  room: string;
  net: Net;
  state: GameState | null;
  seat: 0 | 1;
  status: NetStatus;
  present: [boolean, boolean];
  joined: [boolean, boolean];
  names: SeatNames;
  account: { name: string } | null;
  meta: Meta | null;
  next: NextInfo | null;
  play: PlayInfo | null;
  full: boolean;
  rematchAsked: boolean;
  oppRematch: boolean;
}
let online: Online | null = null;
let nextTimer = 0;

/** The game being shown, and which team is "you". Offline you are always the "human" team. */
const cur = (): GameState => (online ? online.state! : engine.state);
const me = (): PlayerId => (online ? SLOT[online.seat] : "human");
const opp = (): PlayerId => otherPlayer(me());
const seatOf = (p: PlayerId) => SLOT.indexOf(p) as 0 | 1;
/** What a team is called in prose. */
function nameOf(p: PlayerId): string {
  if (!online) return p === "human" ? "You" : "The Computer";
  if (p === me()) return "You";
  return online.names[seatOf(p)] ?? "Your friend";
}
/** Log lines from an online game carry @human/@ai markers; swap in names (never "You": the verbs are third person). */
function fillNames(line: string): string {
  if (!online) return line;
  const nm = (p: PlayerId) => online!.names[seatOf(p)] ?? `Player ${seatOf(p) + 1}`;
  return line.replace(/@human/g, nm("human")).replace(/@ai/g, nm("ai"));
}

/** Do something as the player: locally against the computer, or by asking the server. */
function dispatch(a: Action) {
  if (online) {
    if (online.status === "open" && online.joined[0] && online.joined[1]) online.net.send({ t: "act", action: a });
    else toast("Waiting for your friend to join.");
    return;
  }
  applyAction(engine, "human", a);
  render();
}
/** Like dispatch, for an action that resolves an attack and pops the result modal (offline; online the modal comes with the server's update). */
function dispatchResult(a: Action) {
  if (online) { dispatch(a); return; }
  const before = engine.state.log.length;
  applyAction(engine, "human", a);
  const added = engine.state.log.slice(before);
  pendingResult = added.length > 0 ? added : null;
  render();
}

function toast(msg: string) {
  document.getElementById("toast")?.remove();
  const t = el("div", undefined, msg); t.id = "toast"; document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function render() {
  if (mode === "menu") { renderMenu(); return; }
  if (online?.full) { renderNotice("This game already has two players."); return; }
  if (online && !online.state) { renderNotice("Joining the game…"); return; }
  appEl.replaceChildren(buildHeader(), ...(online ? [buildOnlineBar()] : []), buildBoard(), buildLog());
  if (pendingResult) {
    appEl.appendChild(buildResultModal(pendingResult));
  }
  scheduleAiIfNeeded();
}

function buildResultModal(lines: string[]): HTMLElement {
  const overlay = el("div", "modal-overlay");
  const modal = el("div", "modal");
  const gameOver = cur().phase === "game-over";
  modal.appendChild(el("h3", "modal-title", gameOver ? "Game Over" : "Result"));
  for (const line of lines) {
    modal.appendChild(el("p", "modal-line", fillNames(line)));
  }
  const btn = el("button", "btn btn--primary", "Continue");
  btn.onclick = () => {
    pendingResult = null;
    render();
  };
  modal.appendChild(btn);
  overlay.appendChild(modal);
  return overlay;
}

function buildHeader(): HTMLElement {
  const header = el("header", "header");
  header.appendChild(el("h1", "title", "Grain Bites"));

  const status = el("p", "status");
  const s = cur();
  if (s.phase === "game-over") {
    status.textContent = `${nameOf(s.winner!)} won the game!`;
    status.classList.add("status--winner");
  } else {
    status.textContent = `Turn ${s.turnNumber}: ${nameOf(s.attacker)} ${s.attacker === me() ? "are" : "is"} attacking.`;
  }
  header.appendChild(status);

  if (s.phase === "game-over") {
    if (online) {
      const btn = el("button", "btn btn--primary", online.rematchAsked ? "Waiting for friend…" : online.oppRematch ? "Accept rematch" : "Rematch");
      btn.disabled = online.rematchAsked || !online.present[1 - online.seat];
      btn.onclick = () => { online!.rematchAsked = true; online!.net.send({ t: "rematch" }); render(); };
      header.appendChild(btn);
      if (online.account) {
        const wrap = el("span"); wrap.innerHTML = bggButtonHtml(HUB, online.next?.user, online.play?.logged);
        const bgg = wrap.querySelector<HTMLElement>("#o-bgg");
        if (bgg) bgg.onclick = async () => {
          const o = online!; const room = o.room;
          const r = await logPlayOnBgg(HUB, o.next?.user, "grainbites", room, BGG_ID, playSummary(o.play, "Grain Bites, played online. Location: Gee's Game Hub."));
          toast(r.message);
          if (r.logged) { if (o.play) o.play.logged = true; render(); } else watchLogged(HUB, "grainbites", room, (i) => { if (online?.room === room) { online.play = i; render(); } });
        };
        if (wrap.firstElementChild) header.appendChild(wrap);
      }
    } else {
      const btn = el("button", "btn btn--primary", "New Game");
      btn.onclick = () => {
        engine = new GameEngine(createInitialState());
        selectedDieIndex = null;
        render();
      };
      header.appendChild(btn);
    }
    const menuBtn = el("button", "btn", "Menu");
    menuBtn.onclick = toMenu;
    header.appendChild(menuBtn);
    const hub = el("button", "btn", "← Back to Games Hub");
    hub.onclick = () => { window.location.href = "https://games.geeb.us"; };
    header.appendChild(hub);
  }
  return header;
}

function buildBoard(): HTMLElement {
  const board = el("div", "board");
  board.appendChild(buildTeamPanel(opp(), "panel--top", [2, 2, 3]));
  board.appendChild(buildCourt());
  board.appendChild(buildTeamPanel(me(), "panel--bottom", [2, 3, 2]));
  return board;
}

function buildCourt(): HTMLElement {
  const court = el("div", "court");
  court.appendChild(courtMarkings());
  court.appendChild(buildCenter());
  return court;
}

/** A simplified basketball-court backdrop, echoing the postcard's shared court illustration. */
function courtMarkings(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "court-lines");
  svg.setAttribute("viewBox", "0 0 200 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.innerHTML = `
    <rect x="2" y="2" width="196" height="96" fill="none" stroke="currentColor" stroke-width="1.5" />
    <line x1="2" y1="50" x2="198" y2="50" stroke="currentColor" stroke-width="1.5" />
    <circle cx="100" cy="50" r="14" fill="none" stroke="currentColor" stroke-width="1.5" />
    <path d="M 70 2 L 70 22 A 30 30 0 0 0 130 22 L 130 2" fill="none" stroke="currentColor" stroke-width="1.5" />
    <path d="M 70 98 L 70 78 A 30 30 0 0 1 130 78 L 130 98" fill="none" stroke="currentColor" stroke-width="1.5" />
  `;
  return svg;
}

function buildTeamPanel(owner: PlayerId, positionClass: string, rowPattern: number[]): HTMLElement {
  const s = cur();
  const panel = el("section", `panel ${positionClass}`);
  if (s.attacker === owner && s.phase !== "game-over") panel.classList.add("panel--attacking");

  const heading = el("h2", "panel-title", owner === me() ? "Your Team" : online ? `${nameOf(owner)}'s Team` : "The Computer's Team");
  panel.appendChild(heading);

  const body = el("div", "panel-body");
  const team = s.teams[owner];

  // Is this panel currently a legal click target for the human player?
  const canAssignHere =
    s.phase === "assign" &&
    s.attacker === me() &&
    owner === opp() &&
    selectedDieIndex !== null;

  const canEliminateHere =
    s.phase === "choose-elimination" && s.attacker === opp() && owner === opp();

  const dieValue = canAssignHere ? s.current!.attackDice[selectedDieIndex!] : null;

  const membersInOrder = RANGE_IDS.map((range) => team.members.find((m) => m.range === range)!);
  const grid = el("div", "chips-grid");
  let memberIndex = 0;
  for (const rowCount of rowPattern) {
    const rowEl = el("div", "chip-row");
    for (let i = 0; i < rowCount; i++) {
      const member = membersInOrder[memberIndex++];
      const range = member.range;
      const chip = el("button", "chip");
      chip.classList.add(member.alive ? "chip--alive" : "chip--dead");
      chip.disabled = !member.alive;

      const rangeLabel = el("span", "chip-range", range);
      chip.append(rangeLabel);

      if (member.alive && canAssignHere && dieValue !== null) {
        const legal = validAssignments([dieValue], team).some((a) => a.targetRange === range);
        if (legal) {
          chip.classList.add("chip--targetable");
          chip.onclick = () => {
            const die = selectedDieIndex!;
            selectedDieIndex = null;
            dispatch({ t: "assign", die, range });
          };
        }
      } else if (member.alive && canEliminateHere) {
        chip.classList.add("chip--targetable");
        chip.onclick = () => {
          dispatchResult({ t: "elim", range });
        };
      }

      rowEl.appendChild(chip);
    }
    grid.appendChild(rowEl);
  }
  body.appendChild(grid);

  const bounceCol = el("div", "bounces");
  bounceCol.appendChild(el("span", "bounces-label", "Bounces"));
  const dotsWrap = el("div", "bounce-dots");
  for (let i = 0; i < 3; i++) {
    const dot = el("span", "bounce-dot");
    if (i < team.bounces) dot.classList.add("bounce-dot--filled");
    dotsWrap.appendChild(dot);
  }
  bounceCol.appendChild(dotsWrap);
  body.appendChild(bounceCol);

  panel.appendChild(body);

  return panel;
}

function buildCenter(): HTMLElement {
  const center = el("div", "center");
  const s = cur();
  const actor = actorForPhase(s);

  if (actor !== null && actor !== me()) {
    center.appendChild(el("p", "thinking", online ? `Waiting for ${nameOf(actor)}…` : "The computer is thinking…"));
    return center;
  }
  const oppWho = online ? nameOf(opp()) : "the computer";
  const oppMid = oppWho === "Your friend" ? "your friend" : oppWho; // for the middle of a sentence

  switch (s.phase) {
    case "choose-attack": {
      center.appendChild(el("p", "prompt", "Choose your attack:"));
      const row = el("div", "action-row");
      row.appendChild(actionButton("Fast Attack (2d6)", () => dispatch({ t: "attack", kind: "fast" })));
      row.appendChild(actionButton("Slow Attack (3d6)", () => dispatch({ t: "attack", kind: "slow" })));
      center.appendChild(row);
      break;
    }

    case "assign": {
      const defenderId = otherPlayer(s.attacker);
      const noTargets = validAssignments(s.current!.attackDice, s.teams[defenderId]).length === 0;
      const promptText = noTargets
        ? "No die matches a surviving target. Spend a Bounce to adjust a die, or end your turn."
        : `Pick a die, then click a highlighted target on ${online ? oppMid + "'s" : "the computer's"} team.`;
      center.appendChild(el("p", "prompt", promptText));
      const diceRow = el("div", "dice-row");
      s.current!.attackDice.forEach((value, index) => {
        diceRow.appendChild(buildDie(value, index === selectedDieIndex, () => {
          selectedDieIndex = index;
          render();
        }));
        if (s.teams[me()].bounces > 0) {
          diceRow.appendChild(bounceControls(value, (dir) => dispatch({ t: "adjAtk", die: index, dir })));
        }
      });
      center.appendChild(diceRow);
      if (noTargets) {
        center.appendChild(resultButton("End Turn (No Target)", { t: "pass" }));
      }
      break;
    }

    case "defend": {
      const range = s.current!.targetRange!;
      center.appendChild(el("p", "prompt", `${online ? oppWho : "The computer"} targeted your ${range}. Dodge or Catch?`));
      const row = el("div", "action-row");
      row.appendChild(actionButton("Dodge", () => dispatch({ t: "defend", kind: "dodge" })));
      row.appendChild(actionButton("Catch", () => dispatch({ t: "defend", kind: "catch" })));
      center.appendChild(row);
      break;
    }

    case "defend-bounce": {
      center.appendChild(el("p", "prompt", `Rerolled dice (${s.current!.defense === "dodge" ? "Dodge" : "Catch"}):`));
      const diceRow = el("div", "dice-row");
      s.current!.rerollDice!.forEach((value, index) => {
        diceRow.appendChild(buildDie(value, false, undefined));
        if (s.teams[me()].bounces > 0) {
          diceRow.appendChild(bounceControls(value, (dir) => dispatch({ t: "adjDef", die: index, dir })));
        }
      });
      center.appendChild(diceRow);
      center.appendChild(resultButton("Confirm", { t: "resolve" }));
      break;
    }

    case "choose-elimination":
      center.appendChild(el("p", "prompt", `You caught it! Click one of ${online ? oppMid + "'s" : "the computer's"} team members to eliminate.`));
      break;

    case "game-over":
      break;
  }

  return center;
}

function buildDie(value: number, selected: boolean, onClick?: () => void): HTMLElement {
  const die = el("button", "die", String(value));
  if (selected) die.classList.add("die--selected");
  if (onClick) die.onclick = onClick;
  else die.disabled = true;
  return die;
}

function bounceControls(_value: number, onAdjust: (dir: 1 | -1) => void): HTMLElement {
  const wrap = el("div", "bounce-controls");
  const minus = el("button", "btn btn--tiny", "−1");
  minus.onclick = () => onAdjust(-1);
  const plus = el("button", "btn btn--tiny", "+1");
  plus.onclick = () => onAdjust(1);
  wrap.append(minus, plus);
  return wrap;
}

function actionButton(text: string, onClick: () => void): HTMLElement {
  const btn = el("button", "btn btn--primary", text);
  btn.onclick = onClick;
  return btn;
}

/** Like actionButton, but for an action that resolves an attack and should pop the result modal. */
function resultButton(text: string, action: Action): HTMLElement {
  const btn = el("button", "btn btn--primary", text);
  btn.onclick = () => dispatchResult(action);
  return btn;
}

function buildLog(): HTMLElement {
  const log = el("div", "log");
  for (const line of cur().log) {
    log.appendChild(el("p", "log-line", fillNames(line)));
  }
  queueMicrotask(() => {
    log.scrollTop = log.scrollHeight;
  });
  return log;
}

function scheduleAiIfNeeded() {
  if (mode !== "ai" || aiTimerScheduled) return;
  if (pendingResult) return; // wait for the player to acknowledge before the computer moves again
  if (actorForPhase(engine.state) !== "ai") return;
  aiTimerScheduled = true;
  setTimeout(() => {
    aiTimerScheduled = false;
    const beforePhase = engine.state.phase;
    const beforeLogLength = engine.state.log.length;
    stepAi(engine);
    const isResolution =
      beforePhase === "defend-bounce" ||
      beforePhase === "choose-elimination" ||
      (beforePhase === "assign" && engine.state.phase === "choose-attack");
    if (isResolution) {
      pendingResult = engine.state.log.slice(beforeLogLength);
    }
    render();
  }, 700);
}


/* ---------------- menu, invite-link games ---------------- */

function renderMenu() {
  const wrap = el("div", "menu");
  wrap.appendChild(el("h1", "title", "Grain Bites"));
  wrap.appendChild(el("p", "status", "A two-player dice-dueling game: pick your attack, aim a die, dodge or catch."));
  const ai = el("button", "btn btn--primary", "Play the computer");
  ai.onclick = startAi;
  const friend = el("button", "btn btn--primary", "Play a friend (invite link)");
  friend.onclick = () => { location.hash = `#/g/${randomRoom()}`; };
  const row = el("div", "action-row");
  row.append(ai, friend);
  wrap.appendChild(row);
  const hub = el("button", "btn", "← Back to Games Hub");
  hub.onclick = () => { window.location.href = "https://games.geeb.us"; };
  wrap.appendChild(hub);
  appEl.replaceChildren(wrap);
}

function renderNotice(text: string) {
  const wrap = el("div", "menu");
  wrap.appendChild(el("h1", "title", "Grain Bites"));
  wrap.appendChild(el("p", "status", text));
  const b = el("button", "btn", "Menu");
  b.onclick = toMenu;
  wrap.appendChild(b);
  appEl.replaceChildren(wrap);
}

const randomRoom = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14).replace(/[^a-z0-9]/g, "x");

function leave() {
  online?.net.close(); online = null; clearTimeout(nextTimer);
  selectedDieIndex = null; pendingResult = null;
}
function toMenu() {
  leave(); mode = "menu";
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  render();
}
function startAi() {
  leave(); mode = "ai"; engine = new GameEngine(createInitialState()); render();
}

function buildOnlineBar(): HTMLElement {
  const o = online!;
  const bar = el("div", "banner onlinebar");
  const link = `${location.origin}${location.pathname}#/g/${o.room}`;
  if (o.status === "replaced") {
    bar.append("You’re now playing this game on another device. ");
    const b = el("button", "btn", "Play here instead"); b.onclick = () => o.net.reconnect(); bar.appendChild(b);
    return bar;
  }
  if (o.meta?.cancelled) { bar.textContent = "This game was cancelled after 7 days without a move."; return bar; }
  if (!(o.joined[0] && o.joined[1])) {
    bar.appendChild(el("b", undefined, "Send this link to a friend to start: "));
    const inp = el("input"); inp.readOnly = true; inp.value = link; inp.onclick = () => inp.select(); bar.appendChild(inp);
    const copy = el("button", "btn", "Copy link");
    copy.onclick = async () => { try { await navigator.clipboard.writeText(link); toast("Link copied"); } catch { inp.select(); } };
    bar.appendChild(copy);
    bar.appendChild(el("div", "msg", "The game is saved: you can close this page and come back to the same link."));
  } else if (o.status !== "open") {
    bar.textContent = "Reconnecting…";
  } else {
    bar.textContent = `${nameOf(opp())} ${o.present[1 - o.seat] ? "is here" : "is away (they will see their turn when they return)"}`;
  }
  if (o.status === "open") {
    const acct = el("span", "acct");
    if (o.account) {
      acct.append(` · Signed in as ${o.account.name}`);
      if (o.next?.next) { const a = el("a", undefined, ` · Next game (${o.next.count}) →`); a.href = o.next.next.url; acct.appendChild(a); }
    } else {
      if (HUB) { const a = el("a", undefined, " · Sign in"); a.href = signInUrl(HUB, location.href); acct.appendChild(a); }
      const tok = getToken(o.room);
      if (tok) {
        const d = el("button", "btn btn--tiny", "📱 Other device");
        d.onclick = async () => {
          const url = seatLink(location.origin + location.pathname, o.room, tok);
          if (typeof navigator.share === "function") { try { await navigator.share({ title: "Grain Bites: my seat", text: "Private link to continue my game on another device. Do not share with your opponent.", url }); } catch { /* cancelled */ } return; }
          try { await navigator.clipboard.writeText(url); toast("Private seat link copied: open it on your other device"); } catch { prompt("Private link: open it on your other device (do not share it with your opponent)", url); }
        };
        acct.append(" ", d);
      }
    }
    bar.appendChild(acct);
  }
  return bar;
}

function refreshNext(room: string) {
  if (!HUB) return;
  clearTimeout(nextTimer);
  nextTimer = window.setTimeout(async () => {
    if (!online || online.room !== room || !online.account) return;
    const n = await fetchNext(HUB, "grainbites", room);
    if (n && online && online.room === room) { online.next = n; render(); }
    if (online && online.room === room && online.state?.phase === "game-over") { const pl = await fetchPlay(HUB, "grainbites", room); if (pl && online && online.room === room) { online.play = pl; render(); } }
  }, 700); // the hub hears about the move from the game server a moment after we do
}

function startOnline(room: string) {
  leave(); mode = "online";
  const o: Online = {
    room, state: null, seat: 0, status: "connecting", present: [false, false], joined: [false, false], names: [null, null],
    account: null, meta: null, next: null, play: null, full: false, rematchAsked: false, oppRematch: false,
    net: new Net(room, {
      status: (st) => { o.status = st; render(); },
      msg: (m: S2C) => onMsg(o, m),
    }),
  };
  online = o;
  o.net.connect(); render();
}

function onMsg(o: Online, m: S2C) {
  if (online !== o) return;
  switch (m.t) {
    case "welcome":
      o.seat = m.seat; o.account = m.account; saveToken(o.room, m.token); o.present = m.present; o.joined = m.joined; o.names = m.names; o.meta = m.meta; o.state = m.state;
      refreshNext(o.room); break;
    case "presence": o.present = m.present; o.joined = m.joined; o.names = m.names; break;
    case "update": {
      const prev = o.state;
      // a resolved attack (turn passed on, or the game ended) pops the same result box the computer game shows
      if (prev && (m.state.turnNumber !== prev.turnNumber || m.state.phase === "game-over") && m.state.log.length > prev.log.length) pendingResult = m.state.log.slice(prev.log.length);
      o.state = m.state; o.meta = m.meta; selectedDieIndex = null; refreshNext(o.room); break;
    }
    case "reset": o.state = m.state; o.meta = m.meta; o.rematchAsked = false; o.oppRematch = false; pendingResult = null; selectedDieIndex = null; break;
    case "cancelled": o.meta = m.meta; break;
    case "rematch": o.oppRematch = true; break;
    case "full": o.full = true; break;
    case "err": toast(m.msg); break;
  }
  render();
}

function route() {
  const m = parseRoomHash(location.hash);
  if (m?.token) { saveToken(m.room, m.token); history.replaceState(null, "", `${location.pathname}${location.search}#/g/${m.room}`); } // a seat-transfer link: keep the seat, drop the secret from the address bar
  if (m) { if (mode === "online" && online?.room === m.room) return; startOnline(m.room); }
  else if (mode === "online") toMenu();
}
window.addEventListener("hashchange", route);
route();
if (mode === "menu") render();
