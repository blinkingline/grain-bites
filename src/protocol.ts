import type { Action } from "./game/actions";
import type { GameState, PlayerId } from "./game/types";

export const EXPIRE_MS = 7 * 24 * 3600 * 1000; // a game with no move for 7 days is cancelled

export interface Meta { lastMove: number; cancelled: boolean; expiresAt: number }
/** Names of the signed-in players by seat (null: a guest or an empty seat). */
export type SeatNames = [string | null, string | null];
/** Seat 0 plays the "human" team slot, seat 1 the "ai" slot (see createInitialState). */
export const SLOT: [PlayerId, PlayerId] = ["human", "ai"];

export type C2S =
  | { t: "hello"; room: string; token?: string; opts?: { first?: 0 | 1 | "random" } } // opts only matter to whoever creates the room; 0 = creator attacks first
  | { t: "act"; action: Action }
  | { t: "rematch" };

export type S2C =
  | { t: "welcome"; seat: 0 | 1; token: string; state: GameState; present: [boolean, boolean]; joined: [boolean, boolean]; names: SeatNames; meta: Meta; account: { name: string } | null }
  | { t: "presence"; present: [boolean, boolean]; joined: [boolean, boolean]; names: SeatNames }
  | { t: "update"; state: GameState; meta: Meta }
  | { t: "reset"; state: GameState; meta: Meta }
  | { t: "cancelled"; meta: Meta }
  | { t: "rematch"; from: 0 | 1 }
  | { t: "full" }
  | { t: "err"; msg: string };

export const ROOM_RE = /^[a-z0-9]{8,24}$/;
