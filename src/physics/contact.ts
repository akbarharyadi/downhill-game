import type { BikeSim, RiderPose } from './bike';

/**
 * Rider-to-rider contact. Every rider is a capsule along the bike (1.9 m long, 0.76 m wide: the handlebar width). Overlaps are pushed
 * apart and trade speed (equal masses); a hard enough hit knocks the other rider down (a takedown).
 * No random numbers: contact never touches the track or AI random streams.
 */
export const CONTACT = {
  /** Half length of the capsule core segment: 2 * 0.57 + 2 * radius = 1.9 m. */
  halfLen: 0.57,
  /** Capsule radius: 0.76 m wide, so the handlebars and elbows touch instead of passing through each other. */
  radius: 0.38,
  /** Riders further apart in height do not touch (one is in the air above the other). */
  maxDy: 1.3,
  /** Bounce of a contact (0 = dead, 1 = elastic). */
  restitution: 0.25,
  /** Closing speed (m/s) for a bump event (sound, camera, AI). Below it, riders only lean on each other. */
  bumpMin: 0.8,
  /** Sideways closing speed (m/s) times |side| that knocks the victim down. */
  sideCrash: 4.5,
  /** Closing speed (m/s) from behind that knocks the victim down. */
  rearCrash: 7,
  /** Closing speed (m/s) of a head-on hit that knocks both riders down. */
  headOnCrash: 6,
  /** A very hard hit (m/s) knocks both riders down. Above two shoves into each other (2 x shoveSpeed). */
  hardCrash: 14,
  /** Shove: sideways lunge speed (m/s) and time (s). */
  shoveSpeed: 6,
  shoveTime: 0.3,
  /** Shove reach: the largest gap (m) between the two bodies to the side, and the largest fore/aft offset. */
  shoveReachSide: 1.5,
  shoveReachLong: 1.8,
  /** Cooldown (s) after a shove, and after a shove with nobody in reach. */
  shoveCooldown: 1.6,
  shoveMissCooldown: 0.5,
  /** Reward for a takedown. */
  takedownScore: 400,
  takedownBoost: 0.25,
  /** Largest believable velocity of a remote rider (m/s): along the bike, and sideways. */
  remoteSpeedMax: 40,
  remoteSideMax: 8,
};

export type ContactKind = 'side' | 'rear' | 'headon' | 'hard';

export interface ContactRider {
  id: string;
  name: string;
  /** The simulation when this client owns the rider (local player, host AI). Null for a remote rider. */
  sim: BikeSim | null;
  /** Remote riders: the interpolated pose, the velocity estimate and whether the rider can be hit. */
  pose: RiderPose;
  vx: number;
  vz: number;
  active: boolean;
}

export type ContactEvent =
  | { type: 'bump'; a: ContactRider; b: ContactRider; strength: number }
  /** An owned rider went down. `attacker` caused it. */
  | { type: 'takedown'; attacker: ContactRider; victim: ContactRider; kind: ContactKind }
  /** An owned attacker hit a remote rider hard enough for a takedown: send a hit message to the victim. */
  | { type: 'hit'; attacker: ContactRider; victim: ContactRider; rel: number; x: number; z: number }
  /** An owned attacker went down from its own hit. */
  | { type: 'selfcrash'; attacker: ContactRider; victim: ContactRider; kind: ContactKind }
  | { type: 'shove'; rider: ContactRider; target: ContactRider | null };

/** Rider state for one contact step. */
export interface Body {
  x: number;
  y: number;
  z: number;
  fx: number;
  fz: number;
  vx: number;
  vz: number;
  /** Own shove lunge velocity (zero when not shoving). */
  lx: number;
  lz: number;
  active: boolean;
}

export function emptyBody(): Body {
  return { x: 0, y: 0, z: 0, fx: 0, fz: -1, vx: 0, vz: 0, lx: 0, lz: 0, active: false };
}

export function bodyOf(r: ContactRider, out: Body): Body {
  const sim = r.sim;
  if (sim) {
    out.x = sim.pos.x;
    out.y = sim.pos.y;
    out.z = sim.pos.z;
    out.fx = Math.sin(sim.yaw);
    out.fz = -Math.cos(sim.yaw);
    out.vx = sim.vel.x + (sim.grounded ? sim.pushX : 0);
    out.vz = sim.vel.z + (sim.grounded ? sim.pushZ : 0);
    out.lx = sim.lungeTimer > 0 ? sim.lungeX : 0;
    out.lz = sim.lungeTimer > 0 ? sim.lungeZ : 0;
    out.active = !sim.crashed && sim.ghostTimer <= 0 && !sim.finished;
  } else {
    const p = r.pose;
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
    out.fx = Math.sin(p.yaw);
    out.fz = -Math.cos(p.yaw);
    clampRemoteVel(r.vx, r.vz, out.fx, out.fz, out);
    out.lx = out.lz = 0;
    out.active = r.active && p.crash <= 0 && !p.ghost;
  }
  return out;
}

/** Limit a remote velocity estimate to what a rider can do: along the bike and sideways. */
export function clampRemoteVel(vx: number, vz: number, fx: number, fz: number, out: { vx: number; vz: number }) {
  let along = vx * fx + vz * fz;
  let side = vx * -fz + vz * fx;
  if (!Number.isFinite(along) || !Number.isFinite(side)) along = side = 0;
  along = Math.max(-CONTACT.remoteSpeedMax, Math.min(CONTACT.remoteSpeedMax, along));
  side = Math.max(-CONTACT.remoteSideMax, Math.min(CONTACT.remoteSideMax, side));
  out.vx = fx * along - fz * side;
  out.vz = fz * along + fx * side;
}

export interface Overlap {
  /** Unit normal from A to B. */
  nx: number;
  nz: number;
  depth: number;
}

/** Capsule against capsule in the ground plane. Null when they do not touch. */
export function overlap(a: Body, b: Body, out: Overlap): Overlap | null {
  if (Math.abs(a.y - b.y) > CONTACT.maxDy) return null;
  const r2 = CONTACT.radius * 2;
  // Quick reject on the centre distance.
  const cx = b.x - a.x;
  const cz = b.z - a.z;
  const reach = 2 * CONTACT.halfLen + r2;
  if (cx * cx + cz * cz > reach * reach) return null;
  const dist = coreNormal(a, b, out);
  if (dist >= r2) return null;
  out.depth = r2 - dist;
  return out;
}

/**
 * Unit normal from A to B between the closest points of the two bike cores (out.nx/nz), at any distance.
 * Returns the distance between the cores. Side by side with a fore/aft offset, the normal is still sideways.
 */
export function coreNormal(a: Body, b: Body, out: Overlap): number {
  const h = CONTACT.halfLen;
  const cx = b.x - a.x;
  const cz = b.z - a.z;
  // Closest points of the two core segments (Ericson, Real-Time Collision Detection 5.1.9).
  const p1x = a.x - a.fx * h;
  const p1z = a.z - a.fz * h;
  const d1x = 2 * a.fx * h;
  const d1z = 2 * a.fz * h;
  const p2x = b.x - b.fx * h;
  const p2z = b.z - b.fz * h;
  const d2x = 2 * b.fx * h;
  const d2z = 2 * b.fz * h;
  const rx = p1x - p2x;
  const rz = p1z - p2z;
  const aa = d1x * d1x + d1z * d1z;
  const ee = d2x * d2x + d2z * d2z;
  const f = d2x * rx + d2z * rz;
  const c = d1x * rx + d1z * rz;
  const bb = d1x * d2x + d1z * d2z;
  const den = aa * ee - bb * bb;
  let s = den > 1e-9 ? clamp01((bb * f - c * ee) / den) : 0;
  let t = (bb * s + f) / ee;
  if (t < 0) {
    t = 0;
    s = clamp01(-c / aa);
  } else if (t > 1) {
    t = 1;
    s = clamp01((bb - c) / aa);
  }
  const qax = p1x + d1x * s;
  const qaz = p1z + d1z * s;
  const qbx = p2x + d2x * t;
  const qbz = p2z + d2z * t;
  let nx = qbx - qax;
  let nz = qbz - qaz;
  const dist = Math.hypot(nx, nz);
  if (dist > 1e-6) {
    nx /= dist;
    nz /= dist;
  } else {
    // Cores cross: push along A's right side, toward B's centre.
    const side = cx * -a.fz + cz * a.fx >= 0 ? 1 : -1;
    nx = -a.fz * side;
    nz = a.fx * side;
  }
  out.nx = nx;
  out.nz = nz;
  return dist;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface Judgement {
  /** 0: A hit B. 1: B hit A. */
  attacker: 0 | 1;
  crashVictim: boolean;
  crashAttacker: boolean;
  kind: ContactKind;
  /** Closing speed (m/s). */
  closing: number;
}

/**
 * Who hit whom, and does anyone go down? `nx/nz` is the unit normal from A to B.
 * - The attacker is the rider that moves more toward the other.
 * - Side slam: closing speed times the sideways part of the hit (relative to the victim's bike) >= sideCrash,
 *   unless the victim is shoving back toward the attacker at the same time (braced).
 * - From behind: closing speed times the rear part >= rearCrash.
 * - Head-on (bikes face each other) >= headOnCrash, or any hit >= hardCrash: both go down.
 */
export function judge(a: Body, b: Body, nx: number, nz: number): Judgement {
  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  const towardA = a.vx * nx + a.vz * nz;
  const towardB = -(b.vx * nx + b.vz * nz);
  const attacker: 0 | 1 = towardA >= towardB ? 0 : 1;
  const vic = attacker === 0 ? b : a;
  // Normal from the attacker to the victim.
  const sx = attacker === 0 ? nx : -nx;
  const sz = attacker === 0 ? nz : -nz;
  const side = Math.abs(sx * -vic.fz + sz * vic.fx);
  const rear = Math.max(0, sx * vic.fx + sz * vic.fz);
  const braced = -(vic.lx * sx + vic.lz * sz) > 1;
  const headOn = a.fx * b.fx + a.fz * b.fz < -0.5 && closing >= CONTACT.headOnCrash;
  const hard = closing >= CONTACT.hardCrash;
  let kind: ContactKind = 'side';
  let crashVictim = false;
  if (headOn) {
    kind = 'headon';
    crashVictim = true;
  } else if (hard) {
    kind = 'hard';
    crashVictim = true;
  } else if (closing * rear >= CONTACT.rearCrash) {
    kind = 'rear';
    crashVictim = true;
  } else if (!braced && closing * side >= CONTACT.sideCrash) {
    kind = 'side';
    crashVictim = true;
  } else kind = rear > side ? 'rear' : 'side';
  return { attacker, crashVictim, crashAttacker: headOn || hard, kind, closing };
}

/** Velocity change (each rider, along the normal) for equal masses. */
export function bounce(closing: number): number {
  return closing > 0 ? ((1 + CONTACT.restitution) * closing) / 2 : 0;
}

export interface ContactStats {
  contacts: number;
  bumps: number;
  takedowns: number;
  shoves: number;
  shoveHits: number;
  /** Deepest overlap found before the push (m): how far riders got into each other in one step. */
  maxDepth: number;
}

/**
 * Runs the contact pass for one fixed step. Owned riders (with a sim) move and can go down here; remote riders
 * are walls with a velocity: we push only our own riders out of them and ask the remote rider's client to
 * decide its crash with a hit message.
 */
export class ContactSystem {
  events: ContactEvent[] = [];
  stats: ContactStats = { contacts: 0, bumps: 0, takedowns: 0, shoves: 0, shoveHits: 0, maxDepth: 0 };
  private bodies: Body[] = [];
  private ov: Overlap = { nx: 0, nz: 0, depth: 0 };
  private lastBump = new Map<string, number>();
  private clock = 0;

  reset() {
    this.events.length = 0;
    this.lastBump.clear();
    this.stats = { contacts: 0, bumps: 0, takedowns: 0, shoves: 0, shoveHits: 0, maxDepth: 0 };
  }

  step(riders: ContactRider[], dt: number) {
    this.clock += dt;
    const n = riders.length;
    while (this.bodies.length < n) this.bodies.push(emptyBody());
    const bodies = this.bodies;
    for (let i = 0; i < n; i++) bodyOf(riders[i], bodies[i]);

    // Shoves first: a lunge toward the nearest rider in reach on the chosen side.
    for (let i = 0; i < n; i++) {
      const sim = riders[i].sim;
      if (!sim || sim.shoveRequest === 0) continue;
      const want = sim.shoveRequest;
      sim.shoveRequest = 0;
      const a = bodies[i];
      if (!a.active || !sim.grounded) continue;
      let best = -1;
      let bestScore = Infinity;
      let bestSide = 0;
      for (let j = 0; j < n; j++) {
        if (j === i || !bodies[j].active) continue;
        const b = bodies[j];
        if (Math.abs(a.y - b.y) > CONTACT.maxDy) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lat = dx * -a.fz + dz * a.fx;
        const lon = dx * a.fx + dz * a.fz;
        if (Math.abs(lon) > CONTACT.shoveReachLong || Math.abs(lat) > 2 * CONTACT.radius + CONTACT.shoveReachSide) continue;
        const side = lat >= 0 ? 1 : -1;
        if (want !== 2 && side !== want) continue;
        const score = Math.abs(lat) + 0.5 * Math.abs(lon);
        if (score < bestScore) {
          bestScore = score;
          best = j;
          bestSide = side;
        }
      }
      this.stats.shoves++;
      if (best >= 0) {
        sim.startLunge(bestSide, CONTACT.shoveSpeed, CONTACT.shoveTime, CONTACT.shoveCooldown);
        this.stats.shoveHits++;
        bodyOf(riders[i], a);
      } else sim.shoveCooldown = CONTACT.shoveMissCooldown;
      this.events.push({ type: 'shove', rider: riders[i], target: best >= 0 ? riders[best] : null });
    }

    const ov = this.ov;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const ra = riders[i];
        const rb = riders[j];
        if (!ra.sim && !rb.sim) continue;
        const a = bodies[i];
        const b = bodies[j];
        if (!a.active || !b.active) continue;
        if (!overlap(a, b, ov)) continue;
        this.stats.contacts++;
        const { nx, nz, depth } = ov;
        if (depth > this.stats.maxDepth) this.stats.maxDepth = depth;
        // Push apart: half each when we own both, else all of it on our own rider.
        const both = !!ra.sim && !!rb.sim;
        const pa = ra.sim ? (both ? depth / 2 : depth) + 0.002 : 0;
        const pb = rb.sim ? (both ? depth / 2 : depth) + 0.002 : 0;
        if (ra.sim) ra.sim.nudge(-nx * pa, -nz * pa);
        if (rb.sim) rb.sim.nudge(nx * pb, nz * pb);
        a.x -= nx * pa;
        a.z -= nz * pa;
        b.x += nx * pb;
        b.z += nz * pb;

        const j0 = judge(a, b, nx, nz);
        const closing = j0.closing;
        if (closing <= 0) continue;
        // Trade speed along the normal.
        const dv = bounce(closing);
        if (ra.sim) ra.sim.applyImpulse(-nx * dv, -nz * dv);
        if (rb.sim) rb.sim.applyImpulse(nx * dv, nz * dv);
        if (ra.sim) bodyOf(ra, a);
        if (rb.sim) bodyOf(rb, b);

        if (closing >= CONTACT.bumpMin) {
          const key = ra.id < rb.id ? `${ra.id}|${rb.id}` : `${rb.id}|${ra.id}`;
          const last = this.lastBump.get(key) ?? -1;
          if (this.clock - last > 0.3) {
            this.lastBump.set(key, this.clock);
            this.stats.bumps++;
            this.events.push({ type: 'bump', a: ra, b: rb, strength: closing });
          }
        }
        if (!j0.crashVictim && !j0.crashAttacker) continue;
        const att = j0.attacker === 0 ? ra : rb;
        const vic = j0.attacker === 0 ? rb : ra;
        const attBody = j0.attacker === 0 ? a : b;
        if (j0.crashVictim) {
          if (vic.sim) {
            if (vic.sim.knockDown(`Taken down by ${att.name}`)) {
              this.stats.takedowns++;
              this.events.push({ type: 'takedown', attacker: att, victim: vic, kind: j0.kind });
            }
          } else if (att.sim) {
            this.events.push({ type: 'hit', attacker: att, victim: vic, rel: closing, x: attBody.x, z: attBody.z });
          }
        }
        if (j0.crashAttacker && att.sim) {
          const why = j0.kind === 'headon' ? `Head-on with ${vic.name}` : `Crashed into ${vic.name}`;
          if (att.sim.knockDown(why)) this.events.push({ type: 'selfcrash', attacker: att, victim: vic, kind: j0.kind });
        }
      }
    }
  }

  /** Deepest overlap between active riders right now (m), for the debug checks. */
  deepest(riders: ContactRider[]): { depth: number; a: string; b: string } {
    const bodies = riders.map((r) => bodyOf(r, emptyBody()));
    let best = { depth: 0, a: '', b: '' };
    for (let i = 0; i < bodies.length; i++)
      for (let j = i + 1; j < bodies.length; j++) {
        if (!bodies[i].active || !bodies[j].active) continue;
        const o = overlap(bodies[i], bodies[j], { nx: 0, nz: 0, depth: 0 });
        if (o && o.depth > best.depth) best = { depth: o.depth, a: riders[i].id, b: riders[j].id };
      }
    return best;
  }
}
