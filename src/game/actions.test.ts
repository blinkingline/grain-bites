import { describe, expect, it } from "vitest";
import { applyAction, cleanAction } from "./actions";
import { createInitialState, GameEngine } from "./engine";

describe("actions", () => {
  it("rejects junk and out-of-turn actions", () => {
    for (const bad of [null, 3, {}, { t: "nope" }, { t: "attack", kind: "huge" }, { t: "adjAtk", die: 9, dir: 1 }, { t: "adjAtk", die: 0, dir: 2 }, { t: "assign", die: 0, range: "7-8" }, { t: "elim" }]) expect(cleanAction(bad)).toBeNull();
    expect(cleanAction({ t: "assign", die: 1, range: "ODD" })).toEqual({ t: "assign", die: 1, range: "ODD" });
    const e = new GameEngine(createInitialState());
    expect(() => applyAction(e, "ai", { t: "attack", kind: "fast" })).toThrow(/turn/);
    applyAction(e, "human", { t: "attack", kind: "fast" });
    expect(e.state.phase).toBe("assign");
  });
  it("online logs name players by marker, in the third person", () => {
    const e = new GameEngine(createInitialState({ online: true, first: "ai" }));
    expect(e.state.attacker).toBe("ai");
    applyAction(e, "ai", { t: "attack", kind: "slow" });
    expect(e.state.log.at(-1)).toMatch(/^@ai launches a Slow/);
  });
});
