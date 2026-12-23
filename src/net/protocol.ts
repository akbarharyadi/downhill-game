import { TRACK_GEN } from '../track/version';
import type { RiderPose } from '../physics/bike';
import type { GameMode } from '../physics/tuning';
import type { Condition } from '../track/conditions';

/**
 * 3: game modes (Race, Head-to-head), split and hot seat messages, time penalties, the foot-down pose value.
 * 4: the assist flag `as` in finish, split and result rows.
 * 5: the track condition `cond` (dry or damp) in welcome, lobby and start (section-based tracks with A/B lines).
 * 6: the condition can be `wet` (rain). A peer of version 5 would drop a wet start message, so it cannot join.
 */
export const PROTOCOL_VERSION = 6;
/** Sent in hello: the message format and the track generator together, so peers that would build different tracks from one seed cannot share a room. */
export const NET_VERSION = PROTOCOL_VERSION * 1000 + TRACK_GEN;
export const MAX_PLAYERS = 4;
export const ROOM_PREFIX = 'downhill-v1-';

export interface PlayerInfo {
  id: string;
  name: string;
  slot: number;
  ai?: boolean;
}

export interface ResultRow {
  id: string;
  name: string;
  slot: number;
  ai?: boolean;
  /** True when the rider used assists that change the controls (Race). */
  as?: boolean;
  /** Finish time in seconds, or null if not finished (DNF). */
  time: number | null;
  score: number;
}

/** Compact rider state: numbers in a fixed order, about 20 times a second. */
export type NetState = number[];

/**
 * A takedown claim: the attacker's client saw its rider hit the victim hard enough. The victim's client checks it
 * against its own view and decides the crash. `x`/`z` is the attacker's position at the hit, `rel` the closing
 * speed (m/s) and `time` the attacker's race time (s).
 */
export interface HitData {
  x: number;
  z: number;
  rel: number;
  time: number;
}

/** The best finisher of the room (Race), or null. */
export interface HotSeatInfo {
  name: string;
  time: number;
}

export type Msg =
  | { t: 'hello'; name: string; v: number }
  | { t: 'welcome'; you: string; players: PlayerInfo[]; seed: number; fillAi: boolean; mode: GameMode; cond: Condition }
  | { t: 'lobby'; players: PlayerInfo[]; seed: number; fillAi: boolean; mode: GameMode; cond: Condition }
  | { t: 'reject'; reason: string }
  | { t: 'start'; seed: number; players: PlayerInfo[]; countdown: number; mode: GameMode; cond: Condition }
  | { t: 'state'; id: string; st: NetState }
  | { t: 'states'; list: [string, NetState][] }
  /** `time`: the race clock (s); `pen`: penalty seconds (Race resets). The result is time + pen. */
  | { t: 'finish'; id: string; time: number; score: number; pen: number; as?: boolean }
  /**
   * Race split. Client to host: `id` is empty (the host takes the sender from the connection), `time` is the race
   * clock and `pen` the penalty so far, `as` the assist flag. Host to clients: `time` is the checked split time with the penalty in it.
   */
  | { t: 'split'; id: string; i: number; time: number; pen: number; as?: boolean }
  | { t: 'hotseat'; hot: HotSeatInfo | null }
  /** Client to host: `from` is empty (the host sets it from the connection). Host to client: `from` is the attacker. */
  | ({ t: 'hit'; to: string; from: string } & HitData)
  | { t: 'results'; rows: ResultRow[]; final: boolean }
  | { t: 'left'; id: string };

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Pose to the network. `groundPitch` is the pitch of the ground without the root/stone detail
 * (BikeSim.groundPitch); receivers add the detail from their own deterministic track.
 */
export function encodePose(p: RiderPose, finishTime: number | null, score: number, groundPitch: number = p.pitch): NetState {
  return [
    r3(p.x), r3(p.y), r3(p.z), r3(p.yaw), r3(groundPitch), r3(p.roll), r3(p.flip), r3(p.spin),
    r3(p.grab), p.grabKind, r3(p.crouch), r3(p.crash), p.ghost ? 1 : 0, r3(p.speed), r3(p.s),
    p.boosting ? 1 : 0, p.grounded ? 1 : 0, finishTime ?? -1, score, r3(p.foot),
  ];
}

export interface DecodedState {
  pose: RiderPose;
  finishTime: number | null;
  score: number;
}

export function decodePose(a: NetState, out: RiderPose): DecodedState {
  out.x = a[0];
  out.y = a[1];
  out.z = a[2];
  out.yaw = a[3];
  out.pitch = a[4];
  out.roll = a[5];
  out.flip = a[6];
  out.spin = a[7];
  out.grab = a[8];
  out.grabKind = a[9];
  out.crouch = a[10];
  out.crash = a[11];
  out.ghost = a[12] === 1;
  out.speed = a[13];
  out.s = a[14];
  out.boosting = a[15] === 1;
  out.grounded = a[16] === 1;
  out.foot = a[19] ?? 0;
  return { pose: out, finishTime: a[17] >= 0 ? a[17] : null, score: a[18] ?? 0 };
}

/** Short room codes without look-alike characters. */
export function makeRoomCode(): string {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  const buf = new Uint32Array(5);
  crypto.getRandomValues(buf);
  for (const v of buf) s += abc[v % abc.length];
  return s;
}

export function normaliseCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}
