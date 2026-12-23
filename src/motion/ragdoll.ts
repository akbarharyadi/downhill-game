/**
 * A small position-based ragdoll for the crash (Verlet integration and position constraints, no physics library).
 *
 * The rider is 15 point masses, one on each main joint of the skeleton (see RAG_BONES). Distance constraints hold the
 * bones at their length; the torso is a stiff box of six points with a soft spine; joint limits keep the knees and the
 * elbows bending the right way and stop the limbs from folding through the body. The bike is a separate rigid body of
 * six points (axles, bottom bracket, grips, saddle) with disc wheels. Both collide with the ground height, the trunks
 * of trees (vertical capsules) and rocks (spheres), with Coulomb friction.
 *
 * It runs only during a crash, at a fixed step (120 Hz, 60 Hz on phones). A replay does not run it again: it records the
 * points (see replay/buffer.ts). All numbers are SI units; world space with y up.
 */

/** The skeleton bone at each ragdoll point. */
export const RAG_BONES = [
  'pelvis',
  'spine_03',
  'Head',
  'upperarm_l',
  'lowerarm_l',
  'hand_l',
  'upperarm_r',
  'lowerarm_r',
  'hand_r',
  'thigh_l',
  'calf_l',
  'foot_l',
  'thigh_r',
  'calf_r',
  'foot_r',
] as const;

export const RN = RAG_BONES.length;

/** Point numbers. */
export const J = { Pelvis: 0, Chest: 1, Head: 2, ShL: 3, ElL: 4, HaL: 5, ShR: 6, ElR: 7, HaR: 8, HiL: 9, KnL: 10, FoL: 11, HiR: 12, KnR: 13, FoR: 14 } as const;

/** Bike points: front axle, rear axle, bottom bracket, left grip, right grip, saddle. */
export const B = { AxF: 0, AxR: 1, BB: 2, GrL: 3, GrR: 4, Seat: 5 } as const;
export const BN = 6;

/** Crash kinds (they start the ragdoll in different ways). 0: not known (taken as a wash-out). */
export const CRASH = { unknown: 0, otb: 1, washout: 2, casing: 3, tree: 4 } as const;
export type CrashKind = (typeof CRASH)[keyof typeof CRASH];
export const CRASH_NAMES = ['unknown', 'otb', 'washout', 'casing', 'tree'] as const;

/** Crash kind from the reason text of the race simulation (see BikeSim.crash). */
export function crashKindOf(reason: string): CrashKind {
  if (/bars/i.test(reason)) return CRASH.otb;
  if (/wash|taken down|test/i.test(reason)) return CRASH.washout;
  if (/tree|rock/i.test(reason)) return CRASH.tree;
  if (/case|cased|flat|ramp|nose|rear|landed|crossed/i.test(reason)) return CRASH.casing;
  return CRASH.unknown;
}


/** An obstacle near the crash: a tree trunk (vertical capsule from y up `h` metres) or a rock (sphere, h = 0). */
export interface RagObstacle {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
}

/** The ground the ragdoll lands on. */
export interface RagWorld {
  height(x: number, z: number): number;
  /** Obstacles within `r` of (x, z). */
  near(x: number, z: number, r: number): RagObstacle[];
}

const RADIUS = [0.12, 0.14, 0.11, 0.06, 0.05, 0.05, 0.06, 0.05, 0.05, 0.08, 0.06, 0.06, 0.08, 0.06, 0.06];
const MASS = [12, 16, 5, 3, 2, 1, 3, 2, 1, 7, 4, 2, 7, 4, 2];
const BIKE_RADIUS = [0.34, 0.34, 0.09, 0.05, 0.05, 0.08];
const BIKE_MASS = [3, 4, 4, 1.5, 1.5, 2];
const GRAVITY = 9.81;
/** Friction of the rider and the bike on dirt. */
const MU = 0.62;
/** Tyre and wheel friction when the wheels touch (they roll a little more). */
const MU_WHEEL = 0.35;

/** One constraint: points a and b between min and max distance, with a stiffness (0..1 per iteration). */
interface Link {
  a: number;
  b: number;
  min: number;
  max: number;
  k: number;
}

export interface RagdollOptions {
  /** Steps per second (120 desktop, 60 phone). */
  rate?: number;
  /** Constraint passes per step. */
  iterations?: number;
}

export interface CrashStart {
  kind: CrashKind;
  /** Joint positions (RN x 3) and velocities (RN x 3) at the crash moment. */
  points: ArrayLike<number>;
  vel: ArrayLike<number>;
  /** Bike points (BN x 3) and the bike's velocity (one vector for all points, m/s). */
  bike: ArrayLike<number>;
  bikeVel: [number, number, number];
  /** Heading of the bike (rad, the game's yaw) and its lean (rad, + to the right). */
  yaw: number;
  roll: number;
  /** Deterministic variation. */
  seed: number;
}

/** Small deterministic random numbers (mulberry32). */
function rng(seed: number) {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    let t = (s = (s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A set of point masses with links (used for the rider and the bike). */
class Body {
  readonly pos: Float64Array;
  readonly prev: Float64Array;
  readonly inv: Float64Array;
  readonly links: Link[] = [];
  /** Normal push of the ground in the last step per point (for the friction). */
  private push: Float64Array;
  /** 1 when the point touched something in the last step. */
  readonly touch: Uint8Array;

  constructor(
    readonly n: number,
    readonly radius: number[],
    mass: number[],
    readonly mu: number[],
  ) {
    this.pos = new Float64Array(n * 3);
    this.prev = new Float64Array(n * 3);
    this.inv = new Float64Array(mass.map((m) => 1 / m));
    this.push = new Float64Array(n);
    this.touch = new Uint8Array(n);
  }

  /** A link at the current distance of a and b, scaled by lo and hi. */
  link(a: number, b: number, lo = 1, hi = 1, k = 1) {
    const d = this.dist(a, b);
    this.links.push({ a, b, min: d * lo, max: d * hi, k });
  }

  dist(a: number, b: number): number {
    const p = this.pos;
    return Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
  }

  integrate(h: number, drag: number) {
    const p = this.pos;
    const q = this.prev;
    const g = GRAVITY * h * h;
    for (let i = 0; i < this.n * 3; i++) {
      const v = (p[i] - q[i]) * drag;
      q[i] = p[i];
      p[i] += v;
    }
    for (let i = 0; i < this.n; i++) p[i * 3 + 1] -= g;
    this.push.fill(0);
    this.touch.fill(0);
  }

  solveLinks(list: Link[] = this.links) {
    const p = this.pos;
    for (const L of list) {
      const a = L.a * 3;
      const b = L.b * 3;
      const dx = p[b] - p[a];
      const dy = p[b + 1] - p[a + 1];
      const dz = p[b + 2] - p[a + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-9) continue;
      const t = len < L.min ? L.min : len > L.max ? L.max : len;
      if (t === len) continue;
      const wa = this.inv[L.a];
      const wb = this.inv[L.b];
      const s = ((len - t) / len / (wa + wb)) * L.k;
      p[a] += dx * s * wa;
      p[a + 1] += dy * s * wa;
      p[a + 2] += dz * s * wa;
      p[b] -= dx * s * wb;
      p[b + 1] -= dy * s * wb;
      p[b + 2] -= dz * s * wb;
    }
  }

  /** Push point i out along the unit normal n by depth d (the contact for this step). */
  contact(i: number, nx: number, ny: number, nz: number, d: number) {
    const p = this.pos;
    p[i * 3] += nx * d;
    p[i * 3 + 1] += ny * d;
    p[i * 3 + 2] += nz * d;
    this.push[i] += d;
    this.touch[i] = 1;
    this.nrm[i * 3] = nx;
    this.nrm[i * 3 + 1] = ny;
    this.nrm[i * 3 + 2] = nz;
  }
  private nrm = new Float64Array(64);

  /** Coulomb friction and an inelastic normal for the points that touched in this step. */
  friction() {
    const p = this.pos;
    const q = this.prev;
    for (let i = 0; i < this.n; i++) {
      if (!this.touch[i]) continue;
      const nx = this.nrm[i * 3];
      const ny = this.nrm[i * 3 + 1];
      const nz = this.nrm[i * 3 + 2];
      let dx = p[i * 3] - q[i * 3];
      let dy = p[i * 3 + 1] - q[i * 3 + 1];
      let dz = p[i * 3 + 2] - q[i * 3 + 2];
      let dn = dx * nx + dy * ny + dz * nz;
      // Little bounce: the normal motion into the surface is gone, out of it is kept at 20 %.
      const keepN = dn > 0 ? dn * 0.2 : 0;
      const tx = dx - dn * nx;
      const ty = dy - dn * ny;
      const tz = dz - dn * nz;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      // The friction removes up to mu times the normal push (the impulse of the contact) from the sliding motion.
      const f = tl > 1e-12 ? Math.max(0, 1 - (this.mu[i] * this.push[i]) / tl) : 0;
      dx = tx * f + nx * keepN;
      dy = ty * f + ny * keepN;
      dz = tz * f + nz * keepN;
      dn = 0;
      q[i * 3] = p[i * 3] - dx;
      q[i * 3 + 1] = p[i * 3 + 1] - dy;
      q[i * 3 + 2] = p[i * 3 + 2] - dz;
    }
  }

  /** Largest speed of a point (m/s) for a step h. */
  maxSpeed(h: number): number {
    let m = 0;
    for (let i = 0; i < this.n * 3; i += 3) {
      const v = Math.hypot(this.pos[i] - this.prev[i], this.pos[i + 1] - this.prev[i + 1], this.pos[i + 2] - this.prev[i + 2]);
      if (v > m) m = v;
    }
    return m / h;
  }

  setVel(i: number, vx: number, vy: number, vz: number, h: number) {
    this.prev[i * 3] = this.pos[i * 3] - vx * h;
    this.prev[i * 3 + 1] = this.pos[i * 3 + 1] - vy * h;
    this.prev[i * 3 + 2] = this.pos[i * 3 + 2] - vz * h;
  }

  addVel(i: number, vx: number, vy: number, vz: number, h: number) {
    this.prev[i * 3] -= vx * h;
    this.prev[i * 3 + 1] -= vy * h;
    this.prev[i * 3 + 2] -= vz * h;
  }

  /** Move all points (and their previous positions) by (dx, 0, dz): a shift without a change of velocity. */
  shift(dx: number, dy: number, dz: number) {
    for (let i = 0; i < this.n; i++) {
      this.pos[i * 3] += dx;
      this.prev[i * 3] += dx;
      this.pos[i * 3 + 1] += dy;
      this.prev[i * 3 + 1] += dy;
      this.pos[i * 3 + 2] += dz;
      this.prev[i * 3 + 2] += dz;
    }
  }
}

/** Ground height with a lazily filled grid cache (0.2 m cells, bilinear), so most queries are a table read. */
class GroundCache {
  private cells = new Map<number, number>();
  private static readonly C = 0.2;
  constructor(private world: RagWorld) {}

  private at(ix: number, iz: number): number {
    const key = (ix + 32768) * 65536 + (iz + 32768);
    let h = this.cells.get(key);
    if (h === undefined) {
      h = this.world.height(ix * GroundCache.C, iz * GroundCache.C);
      if (!Number.isFinite(h)) h = 0;
      this.cells.set(key, h);
    }
    return h;
  }

  height(x: number, z: number): number {
    const c = GroundCache.C;
    const fx = x / c;
    const fz = z / c;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const u = fx - ix;
    const v = fz - iz;
    const a = this.at(ix, iz);
    const b = this.at(ix + 1, iz);
    const d = this.at(ix, iz + 1);
    const e = this.at(ix + 1, iz + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
  }

  /** Unit normal from the slope at (x, z). */
  normal(x: number, z: number, out: number[]) {
    const e = 0.2;
    const hx = this.height(x + e, z) - this.height(x - e, z);
    const hz = this.height(x, z + e) - this.height(x, z - e);
    const nx = -hx / (2 * e);
    const nz = -hz / (2 * e);
    const l = Math.sqrt(nx * nx + 1 + nz * nz);
    out[0] = nx / l;
    out[1] = 1 / l;
    out[2] = nz / l;
  }
}

const _n = [0, 1, 0];

/** The rider ragdoll and the tumbling bike of one crash. */
export class Ragdoll {
  readonly rider = new Body(RN, RADIUS, MASS, RADIUS.map(() => MU));
  readonly bike = new Body(BN, BIKE_RADIUS, BIKE_MASS, BIKE_RADIUS.map((r) => (r > 0.3 ? MU_WHEEL : MU)));
  /** Seconds simulated. */
  time = 0;
  /** Seconds the rider has been nearly still. */
  stillTime = 0;
  readonly h: number;
  private iterations: number;
  private acc = 0;
  private ground: GroundCache;
  private obstacles: RagObstacle[] = [];
  /** Horizontal target of the rider's centre (the simulation's crash position), or null. */
  private leash: { x: number; z: number } | null = null;
  /** The bike's wheel axle direction of the last step (for the disc contact). */
  private axle = [1, 0, 0];
  kind: CrashKind = CRASH.unknown;
  /** The limb bones (solved once more after the hinge limits). */
  private boneLinks: Link[] = [];

  constructor(
    world: RagWorld,
    opts: RagdollOptions = {},
  ) {
    this.h = 1 / (opts.rate ?? 120);
    this.iterations = opts.iterations ?? 6;
    this.ground = new GroundCache(world);
    this.world = world;
  }
  readonly world: RagWorld;

  /** Set up the bodies from the riding pose and give them the start motion of the crash kind. */
  start(c: CrashStart) {
    const R = this.rider;
    const K = this.bike;
    const h = this.h;
    this.kind = c.kind;
    this.time = 0;
    this.stillTime = 0;
    this.acc = 0;
    R.links.length = 0;
    K.links.length = 0;
    this.boneLinks.length = 0;
    for (let i = 0; i < RN * 3; i++) R.pos[i] = c.points[i];
    for (let i = 0; i < BN * 3; i++) K.pos[i] = c.bike[i];
    this.rigRider();
    // Bike: every pair is a stiff link (a rigid body).
    for (let a = 0; a < BN; a++) for (let b = a + 1; b < BN; b++) K.link(a, b);

    const rand = rng(c.seed);
    const jit = (s: number) => (rand() * 2 - 1) * s;
    const fx = Math.sin(c.yaw);
    const fz = -Math.cos(c.yaw);
    const rx = -fz;
    const rz = fx;
    for (let i = 0; i < RN; i++) R.setVel(i, c.vel[i * 3], c.vel[i * 3 + 1], c.vel[i * 3 + 2], h);
    const [bvx, bvy, bvz] = c.bikeVel;
    for (let i = 0; i < BN; i++) K.setVel(i, bvx, bvy, bvz, h);
    const speed = Math.hypot(bvx, bvz);
    const sp = Math.min(1.4, speed / 12);
    // Rider: velocity added along forward (f), right (r) and up, per point.
    const add = (i: number, f: number, r: number, u: number) => R.addVel(i, fx * f + rx * r, u, fz * f + rz * r, h);
    const addB = (i: number, f: number, r: number, u: number) => K.addVel(i, fx * f + rx * r, u, fz * f + rz * r, h);
    const upper = [J.Chest, J.Head, J.ShL, J.ShR, J.ElL, J.ElR, J.HaL, J.HaR];
    const lower = [J.Pelvis, J.HiL, J.HiR, J.KnL, J.KnR, J.FoL, J.FoR];
    // The side the bike leans to (washout falls to the low side); a random side when it is upright.
    const lean = Math.abs(c.roll) > 0.05 ? Math.sign(c.roll) : rand() < 0.5 ? -1 : 1;
    switch (c.kind) {
      case CRASH.otb: {
        // The front wheel stops; the rider goes over the bars head first and the rear of the bike flips up.
        for (const i of upper) add(i, 0.8 * sp + jit(0.3), jit(0.4), 2.2 * sp + 0.6);
        for (const i of [J.HaL, J.HaR]) add(i, -1.4 * sp, 0, 0.4);
        add(J.Head, 0.6 * sp, 0, -0.6);
        add(J.Pelvis, 0.3 * sp, 0, 2.6 * sp + 0.6);
        for (const i of [J.KnL, J.KnR]) add(i, -0.4 * sp, jit(0.3), 3.4 * sp + 0.8);
        for (const i of [J.FoL, J.FoR]) add(i, -1.0 * sp, jit(0.4), 4.2 * sp + 1);
        addB(B.AxF, -0.85 * speed, 0, 0);
        addB(B.GrL, -0.55 * speed, 0, 0.6);
        addB(B.GrR, -0.55 * speed, 0, 0.6);
        addB(B.AxR, -0.2 * speed, jit(0.3), 3.2 * sp + 0.5);
        addB(B.Seat, -0.25 * speed, 0, 2.6 * sp + 0.4);
        break;
      }
      case CRASH.washout: {
        // The front washes out to the outside; the rider falls to the low side and slides on the hip.
        const out = -lean;
        for (const i of lower) add(i, 0, out * (2.4 * sp + 0.8) + jit(0.3), 0.2);
        for (const i of upper) add(i, -0.1 * sp, -out * (0.6 * sp + 0.3) + jit(0.3), -0.4);
        add(J.Head, 0, -out * 0.4, -0.6);
        addB(B.AxF, 0, out * (2.4 * sp + 0.6), 0);
        addB(B.GrL, 0, -out * (1.6 * sp + 0.6), -0.3);
        addB(B.GrR, 0, -out * (1.6 * sp + 0.6), -0.3);
        addB(B.Seat, 0, -out * 1.2, -0.2);
        addB(B.AxR, 0, out * (0.8 * sp + 0.3), 0.3);
        break;
      }
      case CRASH.casing: {
        // A hard hit on the rear wheel: the bike bucks, the rider is pitched forward and down onto the bars.
        for (const i of upper) add(i, 0.5 * sp + jit(0.3), jit(0.3), -1.2);
        add(J.Head, 0.5 * sp, 0, -1.0);
        add(J.Pelvis, 0.2 * sp, 0, 1.6 * sp + 0.4);
        for (const i of [J.KnL, J.KnR, J.FoL, J.FoR]) add(i, -0.3 * sp, jit(0.4), 2.6 * sp + 0.6);
        addB(B.AxR, -0.3 * speed, jit(0.3), 2.8 * sp + 0.6);
        addB(B.Seat, -0.3 * speed, 0, 2.2 * sp + 0.4);
        addB(B.AxF, -0.45 * speed, 0, -0.6);
        break;
      }
      case CRASH.tree: {
        // A shoulder and the bar end clip a trunk or a rock: that side stops, the body spins round it and bounces off.
        const side = this.treeSide(c, rx, rz, rand);
        const sh = side > 0 ? [J.ShR, J.ElR, J.HaR] : [J.ShL, J.ElL, J.HaL];
        for (let i = 0; i < RN; i++) add(i, -0.45 * speed, -side * (0.8 + 0.6 * sp), 0.6 * sp);
        for (const i of sh) add(i, -0.45 * speed, -side * 0.5, 0.3);
        for (const i of [J.FoL, J.FoR, J.KnL, J.KnR]) add(i, 0.25 * speed, side * 0.6, 1.4 * sp);
        for (let i = 0; i < BN; i++) addB(i, -0.6 * speed, -side * 0.8, 0.3);
        addB(side > 0 ? B.GrR : B.GrL, -0.3 * speed, -side * 0.4, 0.4);
        addB(side > 0 ? B.GrL : B.GrR, 0.25 * speed, side * 0.8, 0);
        break;
      }
      default: {
        // Not known: a sideways fall (as a wash-out, softer).
        for (const i of lower) add(i, 0, -lean * (1.2 * sp + 0.4), 0.2);
        for (const i of upper) add(i, 0, lean * (0.6 * sp + 0.3), -0.3);
        addB(B.AxF, 0, -lean * (1.6 * sp + 0.4), 0);
        addB(B.GrL, 0, lean * 1.0, -0.2);
        addB(B.GrR, 0, lean * 1.0, -0.2);
      }
    }
    const cx = R.pos[J.Pelvis * 3];
    const cz = R.pos[J.Pelvis * 3 + 2];
    // Obstacles on the way; one that is already inside the body (the trunk the bike hit) is left out, so that it does not
    // tear the body apart in the first step.
    this.obstacles = this.world.near(cx + fx * speed * 0.6, cz + fz * speed * 0.6, 6 + speed * 1.2).filter((o) => {
      for (let i = 0; i < RN; i++) {
        const dx = R.pos[i * 3] - o.x;
        const dz = R.pos[i * 3 + 2] - o.z;
        const dy = o.h > 0 ? 0 : R.pos[i * 3 + 1] - o.y;
        const inY = o.h <= 0 || (R.pos[i * 3 + 1] > o.y - 0.3 && R.pos[i * 3 + 1] < o.y + o.h);
        if (inY && dx * dx + dy * dy + dz * dz < (o.r + RADIUS[i]) ** 2) return false;
      }
      return true;
    });
    this.leash = null;
  }

  /** The side (+1 right, -1 left) of the nearest obstacle ahead, else random. */
  private treeSide(c: CrashStart, rx: number, rz: number, rand: () => number): number {
    const px = c.points[J.Pelvis * 3];
    const pz = c.points[J.Pelvis * 3 + 2];
    let best = Infinity;
    let side = rand() < 0.5 ? -1 : 1;
    for (const o of this.world.near(px, pz, 4)) {
      const d = Math.hypot(o.x - px, o.z - pz);
      if (d < best) {
        best = d;
        side = (o.x - px) * rx + (o.z - pz) * rz >= 0 ? 1 : -1;
      }
    }
    return side;
  }

  /** Bone links and joint limits, from the distances of the start pose. */
  private rigRider() {
    const R = this.rider;
    // Stiff torso box (pelvis, chest, shoulders, hips) with a soft spine.
    const box = [J.Pelvis, J.HiL, J.HiR];
    const top = [J.Chest, J.ShL, J.ShR];
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) R.link(box[a], box[b]);
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) R.link(top[a], top[b]);
    R.link(J.Pelvis, J.Chest, 0.92, 1.03);
    for (const a of box) for (const b of top) if (!(a === J.Pelvis && b === J.Chest)) R.link(a, b, 0.86, 1.06, 0.5);
    // Neck: fixed length to the chest, limited bend toward the shoulders and the pelvis.
    R.link(J.Chest, J.Head);
    R.link(J.ShL, J.Head, 0.8, 1.12, 0.6);
    R.link(J.ShR, J.Head, 0.8, 1.12, 0.6);
    R.link(J.Pelvis, J.Head, 0.86, 1.02, 0.6);
    // Limbs.
    for (const [s, e, w] of [
      [J.ShL, J.ElL, J.HaL],
      [J.ShR, J.ElR, J.HaR],
      [J.HiL, J.KnL, J.FoL],
      [J.HiR, J.KnR, J.FoR],
    ]) {
      R.link(s, e);
      R.link(e, w);
      this.boneLinks.push(R.links[R.links.length - 2], R.links[R.links.length - 1]);
      const full = R.dist(s, e) + R.dist(e, w);
      // Elbow and knee: from almost straight to a deep bend (no fold through the bone).
      this.rider.links.push({ a: s, b: w, min: full * 0.32, max: full * 0.995, k: 1 });
    }
    // Hips: the knees do not go far behind the body or into the chest.
    for (const k of [J.KnL, J.KnR]) {
      R.links.push({ a: J.Chest, b: k, min: 0.32, max: 10, k: 0.8 });
      R.links.push({ a: J.Head, b: k, min: 0.45, max: 10, k: 0.8 });
    }
    // Hands do not pass through the torso.
    for (const w of [J.HaL, J.HaR, J.ElL, J.ElR]) R.links.push({ a: J.Pelvis, b: w, min: 0.16, max: 10, k: 0.6 });
    // Feet apart (the legs do not cross through each other).
    R.links.push({ a: J.FoL, b: J.FoR, min: 0.12, max: 10, k: 0.5 });
    R.links.push({ a: J.KnL, b: J.KnR, min: 0.12, max: 10, k: 0.5 });
  }

  /** Keep the rider's centre near (x, z), slowly (the race simulation decides where the remount is). */
  setLeash(x: number, z: number) {
    this.leash = { x, z };
  }

  /** Run the simulation for dt seconds (whole fixed steps; the rest carries over). */
  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    while (this.acc >= this.h && n < 12) {
      this.acc -= this.h;
      this.step();
      n++;
    }
    if (n === 12) this.acc = 0;
  }

  /** One fixed step. */
  step() {
    const h = this.h;
    const R = this.rider;
    const K = this.bike;
    R.integrate(h, 0.9995);
    K.integrate(h, 0.9995);
    for (let it = 0; it < this.iterations; it++) {
      R.solveLinks();
      this.hinges();
      R.solveLinks(this.boneLinks);
      K.solveLinks();
      this.collideRider();
      this.collideBike();
    }
    // The collisions come last in a pass and can pull a limb out of its length (seen at 60 Hz with 6 passes): one more
    // pass of the bone lengths, with no collision, keeps the arms and legs at length.
    R.solveLinks(this.boneLinks);
    R.friction();
    K.friction();
    if (this.leash) {
      // A slow pull toward the simulation's position, as a shift (no energy is added).
      // Loose at first (the crash motion plays out), firmer later (the rider ends where the race simulation stopped).
      const k = 1 - Math.exp(-h / (this.time < 0.7 ? 0.9 : 0.35));
      const cx = (R.pos[0] + R.pos[3]) * 0.5;
      const cz = (R.pos[2] + R.pos[5]) * 0.5;
      let dx = (this.leash.x - cx) * k;
      let dz = (this.leash.z - cz) * k;
      // At most 2 m/s, so that the pull never drags the body through the ground.
      const dl = Math.hypot(dx, dz);
      if (dl > 2 * h) {
        dx *= (2 * h) / dl;
        dz *= (2 * h) / dl;
      }
      // The shift follows the ground (a horizontal shift on a slope would push the body into it).
      const g0 = this.ground.height(cx, cz);
      R.shift(dx, this.ground.height(cx + dx, cz + dz) - g0, dz);
      K.shift(dx * 0.6, this.ground.height(cx + dx * 0.6, cz + dz * 0.6) - g0, dz * 0.6);
    }
    if (this.time > 0.7) {
      // Late in the crash: the slide dies out about where the race simulation stops (extra horizontal damping).
      const k = Math.exp(-h / 0.8);
      for (const body of [R, K])
        for (let i = 0; i < body.n; i++) {
          body.prev[i * 3] = body.pos[i * 3] - (body.pos[i * 3] - body.prev[i * 3]) * k;
          body.prev[i * 3 + 2] = body.pos[i * 3 + 2] - (body.pos[i * 3 + 2] - body.prev[i * 3 + 2]) * k;
        }
    }
    this.time += h;
    if (R.maxSpeed(h) < 0.5) this.stillTime += h;
    else this.stillTime = 0;
  }

  /** True when the rider has stopped moving for a short while. */
  get settled(): boolean {
    return this.stillTime > 0.25;
  }

  /** Knees bend forward, elbows bend backward (relative to the torso). */
  private hinges() {
    const p = this.rider.pos;
    // Torso frame: right r (left hip to right hip), up u (pelvis to chest), forward f = u x r.
    const rx = p[J.HiR * 3] - p[J.HiL * 3];
    const ry = p[J.HiR * 3 + 1] - p[J.HiL * 3 + 1];
    const rz = p[J.HiR * 3 + 2] - p[J.HiL * 3 + 2];
    const ux = p[J.Chest * 3] - p[J.Pelvis * 3];
    const uy = p[J.Chest * 3 + 1] - p[J.Pelvis * 3 + 1];
    const uz = p[J.Chest * 3 + 2] - p[J.Pelvis * 3 + 2];
    let fx = uy * rz - uz * ry;
    let fy = uz * rx - ux * rz;
    let fz = ux * ry - uy * rx;
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (fl < 1e-6) return;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    const hinge = (a: number, m: number, b: number, sign: number) => {
      const mx = (p[a * 3] + p[b * 3]) * 0.5;
      const my = (p[a * 3 + 1] + p[b * 3 + 1]) * 0.5;
      const mz = (p[a * 3 + 2] + p[b * 3 + 2]) * 0.5;
      const d = ((p[m * 3] - mx) * fx + (p[m * 3 + 1] - my) * fy + (p[m * 3 + 2] - mz) * fz) * sign;
      if (d >= 0) return;
      // Move the middle joint to the right side, the two ends a little the other way.
      const c = -d * sign;
      p[m * 3] += fx * c * 0.6;
      p[m * 3 + 1] += fy * c * 0.6;
      p[m * 3 + 2] += fz * c * 0.6;
      for (const e of [a, b]) {
        p[e * 3] -= fx * c * 0.2;
        p[e * 3 + 1] -= fy * c * 0.2;
        p[e * 3 + 2] -= fz * c * 0.2;
      }
    };
    hinge(J.HiL, J.KnL, J.FoL, 1);
    hinge(J.HiR, J.KnR, J.FoR, 1);
    hinge(J.ShL, J.ElL, J.HaL, -1);
    hinge(J.ShR, J.ElR, J.HaR, -1);
  }

  private collidePoint(body: Body, i: number, r: number) {
    const p = body.pos;
    const x = p[i * 3];
    const y = p[i * 3 + 1];
    const z = p[i * 3 + 2];
    const g = this.ground.height(x, z);
    if (y - r < g + 0.3) {
      this.ground.normal(x, z, _n);
      // Distance to the ground plane through (x, g, z) along its normal.
      const d = (y - g) * _n[1] - r;
      if (d < 0) body.contact(i, _n[0], _n[1], _n[2], -d);
    }
    for (const o of this.obstacles) {
      const px = p[i * 3];
      const py = p[i * 3 + 1];
      const pz = p[i * 3 + 2];
      let dx = px - o.x;
      let dz = pz - o.z;
      let dy = 0;
      if (o.h > 0) {
        if (py < o.y - 0.3 || py > o.y + o.h) continue;
      } else dy = Math.max(0, py - o.y); // a rock is half buried: below its centre it is a vertical wall, never a roof
      const rr = o.r + r;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= rr * rr || d2 < 1e-12) continue;
      const d = Math.sqrt(d2);
      dx /= d;
      dy /= d;
      dz /= d;
      // A deep overlap (a trunk right in the body at the crash) is pushed out over a few passes, not at once.
      body.contact(i, dx, dy, dz, Math.min(rr - d, 0.06));
    }
  }

  private collideRider() {
    for (let i = 0; i < RN; i++) this.collidePoint(this.rider, i, RADIUS[i]);
  }

  /**
   * Bike: the wheels are discs. The lowest point of a disc is its centre plus the radius toward the ground within the
   * wheel plane; a flat wheel touches with its side only. The other points are small spheres.
   */
  private collideBike() {
    const p = this.bike.pos;
    // Axle direction: across the bike (from the left grip to the right grip, made square to the wheelbase).
    let ax = p[B.GrR * 3] - p[B.GrL * 3];
    let ay = p[B.GrR * 3 + 1] - p[B.GrL * 3 + 1];
    let az = p[B.GrR * 3 + 2] - p[B.GrL * 3 + 2];
    const wx = p[B.AxF * 3] - p[B.AxR * 3];
    const wy = p[B.AxF * 3 + 1] - p[B.AxR * 3 + 1];
    const wz = p[B.AxF * 3 + 2] - p[B.AxR * 3 + 2];
    const wl = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
    const k = (ax * wx + ay * wy + az * wz) / (wl * wl);
    ax -= wx * k;
    ay -= wy * k;
    az -= wz * k;
    const al = Math.sqrt(ax * ax + ay * ay + az * az);
    if (al > 1e-6) {
      this.axle[0] = ax / al;
      this.axle[1] = ay / al;
      this.axle[2] = az / al;
    }
    for (const i of [B.AxF, B.AxR]) {
      // Down within the wheel plane.
      const a = this.axle;
      const dx = a[0] * a[1];
      const dy = -1 + a[1] * a[1];
      const dz = a[2] * a[1];
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const R = BIKE_RADIUS[i];
      // Reach of the disc downward: full radius when the wheel stands, the tyre width when it lies flat.
      const reach = dl > 1e-3 ? R * dl + 0.035 * Math.abs(a[1]) : 0.035;
      // The contact is handled as a sphere of radius `reach` at the axle (the axle gets the push).
      this.collidePoint(this.bike, i, Math.max(0.035, Math.min(R, reach)));
    }
    for (const i of [B.BB, B.GrL, B.GrR, B.Seat]) this.collidePoint(this.bike, i, BIKE_RADIUS[i]);
  }

  /** Copy out the rider points (RN x 3) and the bike points (BN x 3). */
  read(rider: Float32Array | Float64Array, bike?: Float32Array | Float64Array) {
    for (let i = 0; i < RN * 3; i++) rider[i] = this.rider.pos[i];
    if (bike) for (let i = 0; i < BN * 3; i++) bike[i] = this.bike.pos[i];
  }

  /** True when every point is a finite number. */
  finite(): boolean {
    for (const v of this.rider.pos) if (!Number.isFinite(v)) return false;
    for (const v of this.bike.pos) if (!Number.isFinite(v)) return false;
    return true;
  }
}

/** Attack position on the bike in bike space (x right, y up from the ground, forward is -z): the fallback start pose. */
const RIDE_POINTS = [
  [0, 1.02, 0.18],
  [0, 1.38, -0.1],
  [0, 1.58, -0.26],
  [-0.19, 1.4, -0.08],
  [-0.32, 1.2, -0.2],
  [-0.32, 1.04, -0.42],
  [0.19, 1.4, -0.08],
  [0.32, 1.2, -0.2],
  [0.32, 1.04, -0.42],
  [-0.1, 0.97, 0.2],
  [-0.17, 0.66, -0.06],
  [-0.17, 0.42, 0.06],
  [0.1, 0.97, 0.2],
  [0.17, 0.66, -0.06],
  [0.17, 0.42, 0.06],
];
export const BIKE_POINTS = [
  [0, 0.35, -0.62],
  [0, 0.35, 0.62],
  [0, 0.33, 0.17],
  [-0.32, 1.02, -0.24],
  [0.33, 1.02, -0.24],
  [0, 0.94, 0.31],
];

/** Points of the attack position (rider RN x 3, bike BN x 3) at (x, y, z) with heading `yaw`, in world space. */
export function ridingPoints(x: number, y: number, z: number, yaw: number, rider: Float64Array | Float32Array, bike: Float64Array | Float32Array) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // Bike space to world: forward (-z) turns to (sin yaw, -cos yaw), right (+x) to (cos yaw, sin yaw).
  const put = (src: number[][], out: Float64Array | Float32Array) =>
    src.forEach(([px, py, pz], i) => {
      out[i * 3] = x + px * c - pz * s;
      out[i * 3 + 1] = y + py;
      out[i * 3 + 2] = z + px * s + pz * c;
    });
  put(RIDE_POINTS, rider);
  put(BIKE_POINTS, bike);
}
