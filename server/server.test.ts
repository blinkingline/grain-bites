import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { RunningServer, startServer } from "./index";
import { EXPIRE_MS, SLOT, type C2S, type S2C } from "../src/protocol";
import { actorForPhase, GameEngine } from "../src/game/engine";
import { validAssignments } from "../src/game/rules";
import type { Action } from "../src/game/actions";
import type { GameState } from "../src/game/types";
import { otherPlayer } from "../src/game/types";
import { COOKIE, signSession } from "../src/vendor/geebkit/session";
import type { GameEvent } from "../src/vendor/geebkit/hub-client";

const dirs: string[] = []; const servers: RunningServer[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function boot(o: { dir?: string; now?: () => number; geeb?: Parameters<typeof startServer>[0]["geeb"]; maxMsgPerSec?: number } = {}) {
  const d = o.dir ?? mkdtempSync(path.join(tmpdir(), "gb-")); if (!o.dir) dirs.push(d);
  const s = await startServer({ port: 0, dataDir: d, host: "127.0.0.1", now: o.now, geeb: o.geeb, maxMsgPerSec: o.maxMsgPerSec }); servers.push(s);
  return { s, d };
}
function client(port: number, headers?: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers }); const inbox: S2C[] = [];
  const waiters: ((m: S2C) => boolean)[] = [];
  ws.on("message", (raw) => { const m = JSON.parse(raw.toString()) as S2C; inbox.push(m); for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i](m)) waiters.splice(i, 1); });
  const open = new Promise<void>((r) => ws.on("open", () => r()));
  return {
    ws, inbox, open, state: null as GameState | null,
    send: (m: C2S) => ws.send(JSON.stringify(m)),
    next: <T extends S2C["t"]>(t: T) => new Promise<Extract<S2C, { t: T }>>((res) => {
      const hit = inbox.find((m) => m.t === t); if (hit) { inbox.splice(inbox.indexOf(hit), 1); res(hit as never); return; }
      waiters.push((m) => { if (m.t !== t) return false; inbox.splice(inbox.indexOf(m), 1); res(m as never); return true; });
    }),
  };
}
const room = "abcdefgh12";

/** Picks some legal action for whoever must act. */
function anyAction(s: GameState): Action {
  const actor = actorForPhase(s)!; const cur = s.current!;
  switch (s.phase) {
    case "choose-attack": return { t: "attack", kind: Math.random() < 0.5 ? "fast" : "slow" };
    case "assign": { const opts = validAssignments(cur.attackDice, s.teams[otherPlayer(actor)]); return opts.length ? { t: "assign", die: opts[0].dieIndex, range: opts[0].targetRange } : { t: "pass" }; }
    case "defend": return { t: "defend", kind: Math.random() < 0.5 ? "dodge" : "catch" };
    case "defend-bounce": return { t: "resolve" };
    default: { const m = s.teams[otherPlayer(actor)].members.find((x) => x.alive)!; return { t: "elim", range: m.range }; }
  }
}

describe("server", () => {
  it("seats two players, enforces whose move it is, and survives a restart", async () => {
    let { s, d } = await boot();
    const a = client(s.port), b = client(s.port); await a.open; await b.open;
    a.send({ t: "hello", room, opts: { first: 1 } }); const wa = await a.next("welcome");
    b.send({ t: "hello", room }); const wb = await b.next("welcome");
    expect([wa.seat, wb.seat]).toEqual([0, 1]);
    expect(wa.state.attacker).toBe(SLOT[1]); // first: 1 → the friend attacks first
    a.send({ t: "act", action: { t: "attack", kind: "fast" } });
    expect((await a.next("err")).msg).toMatch(/not your move/i);
    b.send({ t: "act", action: { t: "attack", kind: "fast" } });
    const upd = await a.next("update"); await b.next("update");
    expect(upd.state.phase).toBe("assign"); expect(upd.state.current!.attackDice).toHaveLength(2);
    b.send({ t: "act", action: { t: "assign", die: 0, range: "NOPE" } as never });
    expect((await b.next("err")).msg).toMatch(/not your move/i); // junk is refused like any bad move

    await s.close(); servers.length = 0;
    ({ s } = await boot({ dir: d }));
    const a2 = client(s.port); await a2.open;
    a2.send({ t: "hello", room, token: wa.token });
    const back = await a2.next("welcome");
    expect(back.seat).toBe(0); expect(back.state.phase).toBe("assign");
  });

  it("plays a whole game, reports it to the hub, and rematches with the other player attacking first", async () => {
    const sent: GameEvent[] = [];
    const geeb = { secret: "sekrit", send: (e: GameEvent) => sent.push(e) };
    const cookie = (n: string) => ({ cookie: `${COOKIE}=${signSession("sekrit", { sub: "u:" + n, name: n })}` });
    const { s } = await boot({ geeb, maxMsgPerSec: 100000 });
    const a = client(s.port, cookie("Ann")), b = client(s.port, cookie("Bob")); await a.open; await b.open;
    a.send({ t: "hello", room, opts: { first: 0 } }); a.state = (await a.next("welcome")).state;
    b.send({ t: "hello", room }); const wb = await b.next("welcome"); b.state = wb.state;
    expect(wb.names).toEqual(["Ann", "Bob"]);
    let updates = 0;
    [a, b].forEach((c, i) => c.ws.on("message", (raw) => { const m = JSON.parse(raw.toString()) as S2C; if (m.t === "update" || m.t === "reset") { c.state = m.state; if (i === 0) updates++; } }));
    for (let n = 0; n < 3000 && a.state!.phase !== "game-over"; n++) {
      const st = a.state!, seat = SLOT.indexOf(actorForPhase(st)!), from = updates;
      [a, b][seat].send({ t: "act", action: anyAction(st) });
      for (let w = 0; w < 500 && updates === from; w++) await new Promise((x) => setTimeout(x, 2));
    }
    expect(a.state!.phase).toBe("game-over");
    const last = sent.at(-1)!;
    expect(last.status).toBe("over"); expect(last.game).toBe("grainbites");
    expect(last.result?.winners).toEqual([SLOT.indexOf(a.state!.winner!)]);
    expect(last.players.map((p) => p?.name)).toEqual(["Ann", "Bob"]);
    a.send({ t: "rematch" }); expect((await b.next("rematch")).from).toBe(0);
    b.send({ t: "rematch" });
    const reset = await a.next("reset"); await b.next("reset");
    expect(reset.state.phase).toBe("choose-attack"); expect(reset.state.attacker).toBe(SLOT[1]);
    expect(sent.at(-1)!.status).toBe("active");
    // sanity: the saved state replays through the engine without error
    expect(() => new GameEngine(reset.state)).not.toThrow();
  }, 90000);

  it("cancels an idle game and tells both players", async () => {
    let t = 1_000_000;
    const { s } = await boot({ now: () => t });
    const a = client(s.port), b = client(s.port); await a.open; await b.open;
    a.send({ t: "hello", room }); await a.next("welcome"); b.send({ t: "hello", room }); await b.next("welcome");
    t += EXPIRE_MS + 1000; s.sweepNow();
    expect((await a.next("cancelled")).meta.cancelled).toBe(true); await b.next("cancelled");
  });
});
