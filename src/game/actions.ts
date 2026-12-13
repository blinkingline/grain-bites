import { actorForPhase, type GameEngine } from "./engine";
import { RANGE_IDS, type AttackKind, type DefenseKind, type PlayerId, type RangeId } from "./types";

/** Everything a player can do, as plain data (this is what travels to the game server). */
export type Action =
  | { t: "attack"; kind: AttackKind }
  | { t: "adjAtk"; die: number; dir: 1 | -1 }
  | { t: "assign"; die: number; range: RangeId }
  | { t: "pass" }
  | { t: "defend"; kind: DefenseKind }
  | { t: "adjDef"; die: number; dir: 1 | -1 }
  | { t: "resolve" }
  | { t: "elim"; range: RangeId };

/** Validates untrusted input into an Action, or null. */
export function cleanAction(a: unknown): Action | null {
  if (!a || typeof a !== "object") return null;
  const o = a as Record<string, unknown>;
  const die = o.die;
  const dieOk = Number.isInteger(die) && (die as number) >= 0 && (die as number) < 3;
  const dirOk = o.dir === 1 || o.dir === -1;
  const rangeOk = typeof o.range === "string" && (RANGE_IDS as readonly string[]).includes(o.range);
  switch (o.t) {
    case "attack": return o.kind === "fast" || o.kind === "slow" ? { t: "attack", kind: o.kind } : null;
    case "adjAtk": return dieOk && dirOk ? { t: "adjAtk", die: die as number, dir: o.dir as 1 | -1 } : null;
    case "assign": return dieOk && rangeOk ? { t: "assign", die: die as number, range: o.range as RangeId } : null;
    case "pass": return { t: "pass" };
    case "defend": return o.kind === "dodge" || o.kind === "catch" ? { t: "defend", kind: o.kind } : null;
    case "adjDef": return dieOk && dirOk ? { t: "adjDef", die: die as number, dir: o.dir as 1 | -1 } : null;
    case "resolve": return { t: "resolve" };
    case "elim": return rangeOk ? { t: "elim", range: o.range as RangeId } : null;
    default: return null;
  }
}

/** Runs an action for `actor`. Throws if it isn't their turn or the engine rejects it. */
export function applyAction(engine: GameEngine, actor: PlayerId, a: Action): void {
  if (actorForPhase(engine.state) !== actor) throw new Error("Not your turn");
  switch (a.t) {
    case "attack": engine.chooseAttackType(a.kind); break;
    case "adjAtk": engine.adjustAttackDie(a.die, a.dir); break;
    case "assign": engine.assignDie(a.die, a.range); break;
    case "pass": engine.passTurnNoTarget(); break;
    case "defend": engine.chooseDefense(a.kind); break;
    case "adjDef": engine.adjustRerollDie(a.die, a.dir); break;
    case "resolve": engine.resolve(); break;
    case "elim": engine.chooseElimination(a.range); break;
  }
}
