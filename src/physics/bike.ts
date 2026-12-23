import { Vector3 } from 'three/webgpu';
import type { Track } from '../track/track';
import type { RiderInput } from '../input/types';
import { TUNING as T, speedTuning, type GameMode, type SpeedTuning } from './tuning';
import { FEEL, armPumpBrake, armPumpStep, availableGrip, caseShortness, gripBudget, judgeLanding, overTheBars, pumpAccel, scrubFactor, type LandingVerdict } from './feel';
import { clamp, damp, lerp, TAU, wrapAngle } from '../util/math';
import { Rng } from '../util/rng';
import { DEFAULT_SETUP, setupEffects, type BikeSetup, type SetupEffects } from './setup';
import type { Line, SurfaceKind } from '../track/sections/types';
import { CRASH, crashKindOf, type CrashKind } from '../motion/ragdoll';

export type SimEvent =
  | { type: 'takeoff'; scrub: boolean }
  | { type: 'land'; impact: number; trick: TrickResult | null; verdict: LandingVerdict; loss: number; reason: string }
  | { type: 'crash'; reason: string }
  /** `crash`: remounted at the crash spot. `offtrack`/`manual`: back to the course (`penalty` seconds in Race). */
  | { type: 'respawn'; reason: 'crash' | 'offtrack' | 'manual'; penalty: number }
  | { type: 'checkpoint'; index: number }
  | { type: 'finish' }
  | { type: 'boost' }
  /** A near-crash: a foot down. */
  | { type: 'dab'; reason: string }
  /** Race style (no score): whip, table-top or scrub. */
  | { type: 'style'; name: string }
  /** Hard braking on rough ground (rumble). */
  | { type: 'roughBrake' }
  /** Realism: a tyre went flat on a rock. */
  | { type: 'flat'; wheel: 'front' | 'rear' }
  /** Realism: the arm pump got bad (brake power down). */
  | { type: 'armpump' }
  /** Ran into the tape between the A-line and the B-line. */
  | { type: 'tape' };

export interface TrickResult {
  name: string;
  score: number;
  perfect: boolean;
}

/** Pose used for rendering and the network. */
export interface RiderPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  flip: number;
  spin: number;
  grab: number;
  grabKind: number;
  crouch: number;
  /** Seconds since crash, or 0 when riding. */
  crash: number;
  ghost: boolean;
  speed: number;
  s: number;
  boosting: boolean;
  grounded: boolean;
  /** Foot-down (dab) animation amount, 0..1. */
  foot: number;
  /** Kind of the current crash for the ragdoll (see motion/ragdoll.ts CRASH); absent for remote riders and ghosts. */
  crashKind?: number;
}

const GRAB_NAMES = ['Seat Snatch', 'Sky Reach', 'Tuck Grab'];

const _n = new Vector3();
const _f = new Vector3();
const _t = new Vector3();


/** Bike physics for one rider. Deterministic for a given input stream. */
export class BikeSim {
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  yaw = 0;
  speed = 0;
  grounded = true;
  idx = 0;
  s = 0;
  d = 0;
  onTrack = true;
  groundPitch = 0;
  /** Mode numbers (speed caps, grip, boost and tricks). */
  cfg: SpeedTuning;

  boost = 0.35;
  boosting = false;
  preload = 0;
  private jumpWasHeld = false;
  /** Space was held on a roller or landing (a pump): its release is not a hop, except at a jump lip. */
  private pumpedHold = false;

  // Air and trick state.
  airTime = 0;
  flip = 0;
  spin = 0;
  private flipDir = 1;
  private spinDir = 1;
  private flipHeld = false;
  private spinHeld = false;
  grab = 0;
  grabKind = 0;
  private grabTime = 0;
  private grabHeld = false;
  liveTrick = '';
  /** Bike pitch in the air (rad); the rider moves it with the weight shift. */
  airPitch = 0;
  /** Race style in the air: whip (yaw of the bike, rad) and table-top (roll, rad), with their peaks. */
  whip = 0;
  tableTop = 0;
  private peakWhip = 0;
  private peakTable = 0;
  private scrubbed = false;
  /** Track position of the last take-off (for the casing rule). */
  takeoffS = 0;

  crashed = false;
  crashTimer = 0;
  /** Tumble time of the current crash (s). */
  crashTime = 0;
  /** Kind of the current crash (render only: the ragdoll's start). */
  crashKind = 0;
  ghostTimer = 0;
  offTrackTimer = 0;
  private farTimer = 0;
  lastCheckpoint = -1;
  finished = false;
  totalScore = 0;
  lean = 0;
  /** Extra pitch from roots, stones and bumps between the wheels (visual only). */
  detailPitch = 0;
  /** Ground detail height under the bike at the last grounded step. */
  private lastBump = 0;
  /** Lateral start lane, so respawns go back to a free line. */
  lane = 0;

  /** Grip budget: share above 100% while sliding (0 when the tyres grip). */
  slide = 0;
  /** Pump acceleration of the last step (m/s²; negative on a face). */
  pump = 0;
  /** Seconds left of a dab (no pedalling, soft steering), and the foot-down animation amount. */
  dabTimer = 0;
  foot = 0;
  private dabCooldown = 0;
  private nearTimer = 0;
  private washTimer = 0;
  private otbTimer = 0;
  private roughBrakeTime = 0;
  /** Seconds added to the race time (resets to the course in Race). */
  penalty = 0;
  /** Furthest grounded position on the trail (where a reset to the course goes). */
  lastOnTrackS = 0;
  /** Counters for the balance check. */
  stats = { dabs: 0, cased: 0, flat: 0, staggers: 0, scrubs: 0, styles: 0, slides: 0, resets: 0, tapes: 0, rockHits: 0, flats: 0 };

  /** Realism (flat tyres, arm pump): off unless the player turns it on. */
  realism = false;
  /** A flat tyre (realism): it stays flat until the run ends. */
  flatTyre: 'none' | 'front' | 'rear' = 'none';
  /** Arm pump 0..1 (realism). */
  armPump = 0;
  private armWarned = false;
  /** Mechanicals: an Rng stream of its own, so they never change the other random choices. */
  private mech = new Rng(0x6d656368);
  /** Chance of a flat for a hard rock hit at speed (scaled by the hit, see rockHit). */
  static flatChance = 0.0032;
  /** Bike setup (tyres, pressure, suspension, gearing). The default changes nothing. */
  setup: BikeSetup = { ...DEFAULT_SETUP };
  /** The setup and the condition that `fxVal` was made for (compared by field, so a read builds no string). */
  private fxFor: { tyre: string; pressure: string; susp: string; gear: string; cond: string } = { tyre: DEFAULT_SETUP.tyre, pressure: DEFAULT_SETUP.pressure, susp: DEFAULT_SETUP.susp, gear: DEFAULT_SETUP.gear, cond: 'dry' };
  private fxVal: SetupEffects = setupEffects(DEFAULT_SETUP, 'dry');
  /** The effects of the setup on the current condition of the track. */
  get fx(): SetupEffects {
    const s = this.setup;
    const c = this.track.condition;
    const k = this.fxFor;
    if (k.tyre !== s.tyre || k.pressure !== s.pressure || k.susp !== s.susp || k.gear !== s.gear || k.cond !== c) {
      k.tyre = s.tyre;
      k.pressure = s.pressure;
      k.susp = s.susp;
      k.gear = s.gear;
      k.cond = c;
      this.fxVal = setupEffects(s, c);
    }
    return this.fxVal;
  }
  /** The surface under the bike at the last ground step. */
  surface: SurfaceKind = 'loam';
  /** The line taken in the fork the rider is in (null outside a fork). */
  forkLine: Line | null = null;
  private tapeCooldown = 0;
  private wasOnRock = false;

  /** Sideways push from rider contact (world x/z, m/s). It decays on the ground. */
  pushX = 0;
  pushZ = 0;
  /** Shove: a short sideways lunge (world x/z, m/s) while lungeTimer > 0. */
  lungeX = 0;
  lungeZ = 0;
  lungeTimer = 0;
  /** Seconds until the next shove. */
  shoveCooldown = 0;
  /** A shove for the contact pass to resolve: 0 none, -1 left, 1 right, 2 toward the nearest rider. */
  shoveRequest = 0;
  private shoveHeld = false;

  private resetRequested = false;
  /** A look-ahead copy (the AI's jump planner): no checkpoint or finish events. */
  private probe = false;
  events: SimEvent[] = [];

  constructor(
    private track: Track,
    readonly mode: GameMode = 'h2h',
  ) {
    this.cfg = speedTuning(mode);
  }

  /** Copy the riding state of another sim (for the AI's jump look-ahead). No events, checkpoints or finish. */
  copyFrom(o: BikeSim) {
    this.pos.copy(o.pos);
    this.vel.copy(o.vel);
    this.yaw = o.yaw;
    this.speed = o.speed;
    this.grounded = o.grounded;
    this.idx = o.idx;
    this.s = o.s;
    this.d = o.d;
    this.onTrack = o.onTrack;
    this.groundPitch = o.groundPitch;
    this.preload = o.preload;
    this.jumpWasHeld = o.jumpWasHeld;
    this.pumpedHold = o.pumpedHold;
    this.airTime = o.airTime;
    this.airPitch = o.airPitch;
    this.takeoffS = o.takeoffS;
    this.lastBump = o.lastBump;
    this.crashed = o.crashed;
    this.ghostTimer = 0;
    this.finished = false;
    this.probe = true;
    this.flip = this.spin = this.grab = this.whip = this.tableTop = 0;
    this.dabTimer = o.dabTimer;
    this.dabCooldown = 0;
    this.nearTimer = this.washTimer = this.otbTimer = 0;
    this.flatTyre = o.flatTyre;
    this.armPump = o.armPump;
    this.realism = o.realism;
    this.setup = o.setup;
    this.forkLine = o.forkLine;
    this.clearPush();
    this.events.length = 0;
  }

  /** Seed the mechanicals (flat tyres) of this rider: the same seed gives the same flats for the same ride. */
  seedMechanicals(seed: number) {
    this.mech = new Rng(seed >>> 0);
  }

  /** Reset the realism state for a new run. */
  resetRealism() {
    this.flatTyre = 'none';
    this.armPump = 0;
    this.armWarned = false;
  }

  /** Debug: let a tyre go flat now. */
  forceFlat(wheel: 'front' | 'rear' = 'rear') {
    if (this.flatTyre !== 'none') return;
    this.flatTyre = wheel;
    this.stats.flats++;
    this.events.push({ type: 'flat', wheel });
  }

  placeAt(s: number, d: number, speed: number) {
    const tr = this.track;
    const p = tr.pointXZ(s, d);
    const sf = tr.surface(p.x, p.z, s / 2);
    this.pos.set(p.x, sf.h, p.z);
    this.yaw = tr.yawAt(s);
    this.speed = speed;
    this.idx = sf.idx;
    this.s = sf.s;
    this.d = sf.d;
    this.grounded = true;
    this.vel.set(Math.sin(this.yaw) * speed, 0, -Math.cos(this.yaw) * speed);
    this.flip = this.spin = this.grab = 0;
    this.whip = this.tableTop = 0;
    this.crashed = false;
    this.crashTimer = 0;
    this.offTrackTimer = 0;
    this.farTimer = 0;
    this.airTime = 0;
    this.liveTrick = '';
    this.lastBump = 0;
    this.detailPitch = 0;
    this.slide = 0;
    this.dabTimer = 0;
    this.nearTimer = this.washTimer = this.otbTimer = 0;
    this.lastOnTrackS = this.s;
    this.clearPush();
  }

  private clearPush() {
    this.pushX = this.pushZ = 0;
    this.lungeX = this.lungeZ = 0;
    this.lungeTimer = 0;
    this.shoveRequest = 0;
  }

  /** Move the rider sideways out of another rider (contact). */
  nudge(dx: number, dz: number) {
    this.pos.x += dx;
    this.pos.z += dz;
  }

  /**
   * Velocity change from a contact (world x/z, m/s). On the ground the part along the bike changes the speed and
   * the sideways part becomes a push that fades out; in the air it changes the flight.
   */
  applyImpulse(dvx: number, dvz: number) {
    if (this.crashed) {
      this.vel.x += dvx;
      this.vel.z += dvz;
      return;
    }
    if (!this.grounded) {
      this.vel.x += dvx;
      this.vel.z += dvz;
      return;
    }
    const fx = Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const along = dvx * fx + dvz * fz;
    const side = dvx * -fz + dvz * fx;
    const v = Math.max(0, this.speed + along);
    const k = this.speed > 0.01 ? v / this.speed : 0;
    this.speed = v;
    this.vel.x *= k;
    this.vel.y *= k;
    this.vel.z *= k;
    // A push against the own lunge ends the lunge.
    if (this.lungeTimer > 0 && dvx * this.lungeX + dvz * this.lungeZ < 0) this.lungeTimer = 0;
    this.pushX += -fz * side;
    this.pushZ += fx * side;
    // The hit rocks the bike a little.
    this.lean = clamp(this.lean - side * 0.05, -0.9, 0.9);
  }

  /** Start a shove: a sideways lunge to `side` (-1 left, 1 right). */
  startLunge(side: number, speed: number, time: number, cooldown: number) {
    const fx = Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    this.lungeX = -fz * side * speed;
    this.lungeZ = fx * side * speed;
    this.lungeTimer = time;
    this.shoveCooldown = cooldown;
    this.lean = clamp(this.lean - side * 0.35, -0.9, 0.9);
  }

  /** Knock the rider down (a takedown). False when the rider cannot crash now (crashed, ghost or finished). */
  knockDown(reason: string, kind: CrashKind = CRASH.washout): boolean {
    if (this.crashed || this.ghostTimer > 0 || this.finished) return false;
    this.crash(reason, kind);
    return this.crashed;
  }

  /** Update the contact push for one ground step. */
  private stepPush(dt: number) {
    if (this.lungeTimer > 0) {
      this.lungeTimer -= dt;
      this.pushX = this.lungeX;
      this.pushZ = this.lungeZ;
      return;
    }
    if (this.pushX !== 0 || this.pushZ !== 0) {
      const k = Math.exp(-6 * dt);
      this.pushX *= k;
      this.pushZ *= k;
      if (this.pushX * this.pushX + this.pushZ * this.pushZ < 1e-4) this.pushX = this.pushZ = 0;
    }
  }

  requestReset() {
    this.resetRequested = true;
  }

  /**
   * The nearest s at or before `s` that is not on a jump face: the run-in before the jump (a rider put back on the
   * face would stall on the ramp, and one put past it would skip the jump). Only when the search back reaches the
   * start does it look forward.
   */
  clearOfJumps(s: number): number {
    const tr = this.track;
    const on = (x: number) => tr.onJumpFace(x) || tr.onFeature(x);
    if (!on(s)) return Math.min(s, tr.finishS - 1);
    let x = s;
    for (let k = 0; k < 120 && x > tr.startS && on(x); k++) x -= 1;
    if (!on(x)) return Math.max(tr.startS, x);
    x = s;
    for (let k = 0; k < 60 && on(x); k++) x += 1;
    return Math.min(x, tr.finishS - 1);
  }

  private respawn(reason: 'offtrack' | 'manual') {
    let penalty = 0;
    const tr = this.track;
    if (this.mode === 'race') {
      // Race: back to the course where the rider left it, with a time penalty.
      penalty = this.cfg.resetPenalty;
      this.penalty += penalty;
      const s = this.clearOfJumps(Math.max(tr.startS, this.lastOnTrackS - 2));
      this.placeAt(s, tr.safeD(s, tr.lineNear(s, this.d)), T.respawnSpeed * 0.5);
    } else {
      const cp = this.lastCheckpoint >= 0 ? tr.checkpoints[this.lastCheckpoint] : tr.startS;
      const hw = tr.halfWidthAt(cp + 2);
      this.placeAt(cp + 2, clamp(this.lane, -(hw - 0.45), hw - 0.45), T.respawnSpeed);
    }
    this.stats.resets++;
    this.ghostTimer = T.ghostTime;
    this.events.push({ type: 'respawn', reason, penalty });
  }

  /** After the tumble: back on the bike where the crash ended, on the trail, from a standstill. */
  private remount() {
    const tr = this.track;
    const s = this.clearOfJumps(clamp(this.s, tr.startS, tr.finishS - 1));
    const lap = this.lastCheckpoint;
    this.placeAt(s, tr.safeD(s, this.d), 0);
    this.lastCheckpoint = lap;
    this.ghostTimer = T.ghostTime;
    this.events.push({ type: 'respawn', reason: 'crash', penalty: 0 });
  }

  /** `kind`: the crash kind when the caller knows it; else it comes from the fixed reason text of the simulation (never from a name). */
  private crash(reason: string, kind?: CrashKind) {
    if (this.crashed || this.ghostTimer > 0 || this.finished) return;
    this.crashed = true;
    this.crashTimer = 0;
    this.crashKind = kind ?? crashKindOf(reason);
    const v = Math.max(this.speed, Math.hypot(this.vel.x, this.vel.z));
    this.crashTime = clamp(T.crashTimeMin + v / T.crashSpeedTime, T.crashTimeMin, T.crashTimeMax);
    // A rider knocked sideways slides sideways.
    this.vel.x += this.pushX;
    this.vel.z += this.pushZ;
    this.clearPush();
    this.grounded = true;
    this.boosting = false;
    this.liveTrick = '';
    this.slide = 0;
    this.dabTimer = 0;
    this.events.push({ type: 'crash', reason });
  }

  /** A near-crash: a foot goes down and the rider loses some speed (0.3-0.6 s in all). */
  private dab(reason: string) {
    if (this.dabCooldown > 0 || this.crashed) return;
    this.speed *= FEEL.dabKeep;
    this.vel.multiplyScalar(FEEL.dabKeep);
    this.dabTimer = FEEL.dabTime2;
    this.foot = 1;
    this.dabCooldown = 1.2;
    this.stats.dabs++;
    this.events.push({ type: 'dab', reason });
  }

  /**
   * Ground normal at x/z. Base by finite differences, kicker slope added analytically. Small ground detail
   * (roots, stones, ruts) is left out: it moves the bike up and down but does not steer its motion.
   */
  private normalAt(x: number, z: number, out: Vector3) {
    const tr = this.track;
    const e = 0.35;
    const hx0 = tr.surface(x - e, z, this.idx, false, false).h;
    const hx1 = tr.surface(x + e, z, this.idx, false, false).h;
    const hz0 = tr.surface(x, z - e, this.idx, false, false).h;
    const hz1 = tr.surface(x, z + e, this.idx, false, false).h;
    let gx = (hx1 - hx0) / (2 * e);
    let gz = (hz1 - hz0) / (2 * e);
    const ks = tr.kickerSlope(this.s, this.d);
    if (ks !== 0) {
      const a = tr.yawAt(this.s);
      gx += Math.sin(a) * ks;
      gz += -Math.cos(a) * ks;
    }
    return out.set(-gx, 1, -gz).normalize();
  }

  /** Rough ground under the bike: braking bumps, a rock garden, or roots and stones under the wheels. */
  private roughAt(s: number): boolean {
    const tr = this.track;
    if (tr.sampleArr(tr.brakeW, s) > 0.3 || this.lastBump > 0.035) return true;
    for (const g of tr.rockGardens) if (s >= g.s0 && s <= g.s1) return true;
    return false;
  }

  /** Pitch of the trail without features (rollers, tables, kickers) at s, from the base profile. */
  basePitch(s: number): number {
    const tr = this.track;
    return Math.atan((tr.sampleArr(tr.baseY, s + 1.5) - tr.sampleArr(tr.baseY, Math.max(0, s - 1.5))) / 3);
  }

  /** True when a jump lip is within a few metres of s (behind or ahead). */
  nearLip(s: number): boolean {
    const j = this.track.nextJump(s - 2.5, this.d);
    return !!j && j.lipS - s < 2.5;
  }

  /** Seconds until an automatic reset to the course, or null when none is coming. */
  resetIn(): number | null {
    if (this.finished || this.crashed) return null;
    if (this.mode === 'race') {
      if (this.farTimer > 0.2) return Math.max(0, RACE_FAR_TIME - this.farTimer);
      return this.offTrackTimer > 2 ? Math.max(0, RACE_OFF_LIMIT - this.offTrackTimer) : null;
    }
    return this.offTrackTimer > 1 ? Math.max(0, T.offTrackLimit - this.offTrackTimer) : null;
  }

  /**
   * Advance one fixed step. `locked` holds the rider at the gate (countdown).
   */
  step(input: RiderInput, dt: number, locked: boolean) {
    const tr = this.track;
    if (this.ghostTimer > 0) this.ghostTimer -= dt;
    if (this.shoveCooldown > 0) this.shoveCooldown -= dt;
    if (this.dabCooldown > 0) this.dabCooldown -= dt;
    if (this.dabTimer > 0) this.dabTimer -= dt;
    if (this.foot > 0) this.foot = Math.max(0, this.foot - dt / 0.6);

    if (locked) {
      this.shoveHeld = input.shove;
      this.preload = input.jump ? Math.min(1, this.preload + dt / T.preloadTime) : Math.max(0, this.preload - dt * 4);
      this.jumpWasHeld = false;
      this.speed = 0;
      this.vel.set(0, 0, 0);
      return;
    }

    if (this.resetRequested) {
      this.resetRequested = false;
      if (!this.finished && !this.crashed) {
        this.respawn('manual');
        return;
      }
    }

    if (this.crashed) {
      this.stepCrashed(dt);
      return;
    }

    // Shove (Head-to-head only; resolved by the contact pass, which knows where the other riders are).
    if (this.cfg.arcade && input.shove && !this.shoveHeld && this.grounded && this.shoveCooldown <= 0 && !this.finished) {
      this.shoveRequest = input.shoveDir < -0.5 ? -1 : input.shoveDir > 0.5 ? 1 : 2;
    }
    this.shoveHeld = input.shove;

    if (this.grounded) this.stepGround(input, dt);
    else this.stepAir(input, dt);
    if (this.crashed) return;

    // Boost (Head-to-head only; works on ground and in the air for a little extra carry).
    this.boosting = this.cfg.arcade && input.boost && this.boost > 0.01;
    if (this.boosting) this.boost = Math.max(0, this.boost - T.boostDrain * dt);

    // Track bookkeeping.
    const sf = tr.surface(this.pos.x, this.pos.z, this.idx);
    this.idx = sf.idx;
    this.s = sf.s;
    this.d = sf.d;
    this.onTrack = sf.onTrack;
    if (sf.onTrack && this.grounded) this.lastOnTrackS = Math.max(this.lastOnTrackS, sf.s);

    if (!this.finished && !this.probe) {
      const nextCp = tr.checkpoints[this.lastCheckpoint + 1];
      if (nextCp !== undefined && this.s >= nextCp && Math.abs(this.d) < sf.halfWidth + 5) {
        this.lastCheckpoint++;
        this.events.push({ type: 'checkpoint', index: this.lastCheckpoint });
      }
      // The finish counts only after every checkpoint.
      if (this.s >= tr.finishS && Math.abs(this.d) < sf.halfWidth + 8 && this.lastCheckpoint >= tr.checkpoints.length - 1) {
        this.finished = true;
        this.events.push({ type: 'finish' });
      }
    }

    // Off-track handling. Race: riding on the grass beside the trail is allowed (it is slow); only far off the
    // course, or off it for long, puts the rider back on it.
    if (!sf.onTrack && !this.finished) this.offTrackTimer += dt;
    else this.offTrackTimer = Math.max(0, this.offTrackTimer - dt * 2);
    if (this.mode === 'race') {
      if (Math.abs(this.d) > sf.halfWidth + RACE_FAR && !this.finished) this.farTimer += dt;
      else this.farTimer = Math.max(0, this.farTimer - dt * 2);
    }
    const reset =
      this.mode === 'race'
        ? this.farTimer > RACE_FAR_TIME || this.offTrackTimer > RACE_OFF_LIMIT || Math.abs(this.d) > T.hardResetDist
        : this.offTrackTimer > T.offTrackLimit || Math.abs(this.d) > T.hardResetDist;
    if (!this.finished && reset) {
      this.respawn('offtrack');
      return;
    }

    if (this.tapeCooldown > 0) this.tapeCooldown -= dt;
    this.forkTape();

    // Obstacles: trees always, rocks when low.
    if (this.ghostTimer <= 0) {
      const o = tr.hitObstacle(this.pos.x, this.pos.z, 0.35);
      if (o && (o.kind === 'tree' || this.pos.y < o.y + o.r * 1.1)) {
        if (this.speed > 6 || !this.grounded) this.crash(o.kind === 'tree' ? 'Hit a tree' : 'Hit a rock');
        else {
          // Slow bump: push out and stop.
          const dx = this.pos.x - o.x;
          const dz = this.pos.z - o.z;
          const l = Math.hypot(dx, dz) || 1;
          this.pos.x = o.x + (dx / l) * (o.r + 0.4);
          this.pos.z = o.z + (dz / l) * (o.r + 0.4);
          this.speed *= 0.2;
        }
      }
    }
  }

  private stepGround(input: RiderInput, dt: number) {
    const tr = this.track;
    const C = this.cfg;
    const n = this.normalAt(this.pos.x, this.pos.z, _n);
    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    let v = this.speed;
    const weight = clamp(input.weight, -1, 1);
    const pitchNow = Math.asin(clamp(_t.y, -1, 1));

    const onTrack = this.onTrack;
    const surface = (this.surface = tr.surfaceAt(this.s, this.d));
    const flat = this.flatTyre !== 'none';
    // The trail slope pulls with the arcade slope gain; features (rollers, tables, kickers) at about real gravity,
    // so a face does not eat more speed than a real one.
    const base = this.basePitch(this.s);
    const featureSlope = pitchNow - base;
    let a = -T.gravity * (T.slopeGain * Math.sin(base) + T.featureGain * (_t.y - Math.sin(base)));
    a -= (onTrack ? C.drag : T.grassDrag) * v * v * (this.boosting ? 0.5 : 1);
    const fx = this.fx;
    if (v > 0.2) a -= (onTrack ? C.rolling + SURFACE_ROLLING[surface] * fx.roughRolling + tr.rollingFor(surface) + fx.rolling : T.grassRolling) + (flat ? FEEL.flatRolling : 0);
    const softCap = C.softCap - (flat ? FEEL.flatSoftCap : 0);
    if (v > softCap) a -= C.softCapDrag * (v - softCap) * (v - softCap);
    const pedalTop = C.pedalTopSpeed * fx.pedalTop;
    if (input.pedal > 0 && v < pedalTop && this.dabTimer <= 0) a += input.pedal * C.pedalForce * fx.pedalForce * (1 - v / pedalTop);
    if (this.boosting) a += T.boostForce;

    // Pump: Space held on the back side of a roller or a landing gains speed, on a face it costs.
    this.pump = v > 2 ? pumpAccel(featureSlope, input.jump) * fx.pump : 0;
    a += this.pump;
    // A hold on a back side counts as a pump from a little below the pump slope, so a hold that started at the
    // pump slope (the auto-pump) never turns into a hop when the ground changes by a hair.
    if (input.jump && (featureSlope > 0.05 || featureSlope < -0.03)) this.pumpedHold = true;

    // Steering and braking share one grip budget.
    const bank = tr.bankAt(this.s);
    const rough = this.roughAt(this.s);
    const grass = !onTrack;
    const flatK = this.flatTyre === 'front' ? FEEL.flatGrip : this.flatTyre === 'rear' ? FEEL.flatGrip + 0.06 : 1;
    const gripK = tr.gripFor(surface) * flatK * fx.grip;
    const avail = availableGrip({ grip: C.grip, bank, steer: input.steer, rough, grass, weight, surface: gripK, roughGrip: fx.roughGrip });
    // The steering asks for at most the grip the rider expects (dry, berm, grass): full lock is at the limit.
    // A rider on a flat tyre knows it: the steering asks for the grip that tyre has. A rider in the wet knows it too:
    // full lock asks for the grip of the muddy loam with these tyres (dry and damp loam ask for the dry grip).
    const expect = availableGrip({ grip: C.grip, bank, steer: input.steer, rough: false, grass, weight: 0, surface: flatK * this.expectGrip() });
    const steer = input.steer * (this.dabTimer > 0 ? 0.5 : 1);
    let rate = Math.min(T.turnRate / (1 + v / T.turnFalloff), expect / Math.max(v, 1)) * steer;
    if (v < 2) rate *= v / 2;
    // Realism: arm pump builds on rough ground and takes brake power away.
    if (this.realism && !this.probe) {
      this.armPump = armPumpStep(this.armPump, { rough, brake: input.brake, speed: v, dt });
      if (this.armPump > 0.75 && !this.armWarned) {
        this.armWarned = true;
        this.events.push({ type: 'armpump' });
      } else if (this.armPump < 0.4) this.armWarned = false;
    }
    const brakeAsk = v > 0.3 ? clamp(input.brake, 0, 1) * C.grip * FEEL.g * (this.realism ? armPumpBrake(this.armPump) : 1) : 0;
    const gb = gripBudget({ lat: Math.abs(rate) * v, brake: brakeAsk, avail, rough });
    rate *= gb.scale;
    a -= brakeAsk * gb.scale + gb.slideLoss;
    const wasSliding = this.slide > 0.02;
    this.slide = gb.usage > 1 ? gb.usage - 1 : 0;
    if (this.slide > 0.02 && !wasSliding) this.stats.slides++;
    // Far over the limit in a turn, the front washes out; a while just over it puts a foot down.
    if (gb.state === 'washout') this.washTimer += dt;
    else this.washTimer = Math.max(0, this.washTimer - dt * 2);
    if (this.washTimer > FEEL.washoutTime && this.ghostTimer <= 0) {
      this.washTimer = 0;
      this.crash('Washed out');
      return;
    }
    if (gb.usage > FEEL.dabFrom && gb.latShare > 0.3) this.nearTimer += dt;
    else this.nearTimer = Math.max(0, this.nearTimer - dt);
    if (this.nearTimer > FEEL.dabTime) {
      this.nearTimer = 0;
      this.dab('Big moment');
    }
    // Hard braking on rough ground: a rumble now and then.
    if (rough && input.brake > 0.5 && v > 6) {
      this.roughBrakeTime += dt;
      if (this.roughBrakeTime > 0.3) {
        this.roughBrakeTime = 0;
        this.events.push({ type: 'roughBrake' });
      }
    } else this.roughBrakeTime = 0;
    // Hard front brake on a steep slope with the weight forward: over the bars.
    if (overTheBars({ brake: input.brake, groundPitch: pitchNow, weight, speed: v })) this.otbTimer += dt;
    else this.otbTimer = 0;
    if (this.otbTimer > 0.15 && this.ghostTimer <= 0) {
      this.otbTimer = 0;
      this.crash('Over the bars');
      return;
    }
    v = clamp(v + a * dt, 0, C.vMax);

    this.yaw += rate * dt;
    this.lean = lerp(this.lean, -steer * Math.min(1, v / 12) * 0.55 - bank * 0.6 - Math.sign(steer) * this.slide * 0.8, damp(8, dt));

    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    this.groundPitch = Math.asin(clamp(_t.y, -1, 1));
    this.vel.copy(_t).multiplyScalar(v);
    this.speed = v;

    // Jump: hold to pre-load (and pump), release to hop. Bigger pop when released on a ramp. A release after a
    // pump is not a hop, except at a jump lip (a pop).
    if (input.jump) this.preload = Math.min(1, this.preload + dt / T.preloadTime);
    let hop = false;
    if (!input.jump && this.jumpWasHeld) {
      if (!this.pumpedHold || this.nearLip(this.s)) {
        const pop = _t.y > 0.1 ? T.popBonus : 1;
        const imp = (T.hopBase + T.hopPreload * this.preload) * pop;
        this.vel.addScaledVector(n, imp);
        hop = true;
      }
      this.pumpedHold = false;
    }
    if (!input.jump) this.preload = Math.max(0, this.preload - dt * 3);
    this.jumpWasHeld = input.jump;

    this.stepPush(dt);
    const nx = this.pos.x + (this.vel.x + this.pushX) * dt;
    const nz = this.pos.z + (this.vel.z + this.pushZ) * dt;
    const yb = this.pos.y + this.vel.y * dt - 0.5 * T.gravity * dt * dt;
    const sf = tr.surface(nx, nz, this.idx);

    // Roots, stones, ruts and braking bumps shake the bike but do not throw it into the air:
    // the take-off test uses the ground without that detail.
    if (hop || (yb - this.lastBump > sf.h - sf.bump + 0.004 && v > 4)) {
      this.takeoff(nx, Math.max(yb, sf.h + 0.01), nz, dt, input, hop);
      if (hop) this.preload = 0;
      return;
    }
    if (sf.h - this.pos.y > 0.75 && v > 5) {
      // Ran into the side of a ramp.
      this.crash('Hit a ramp');
      return;
    }
    if (this.pos.y - sf.h > 0.5 && this.ghostTimer <= 0) {
      // Rolled off a drop too slowly to fly: the front wheel drops in.
      this.crash('Over the bars');
      return;
    }
    // A hard hit on a stone at speed (rising edge): a chance of a flat tyre with realism on.
    const onRock = sf.bump > 0.07 && surface === 'rock';
    if (onRock && !this.wasOnRock && v > 10) this.rockHit(v, sf.bump);
    this.wasOnRock = onRock;
    this.pos.set(nx, sf.h, nz);
    this.lastBump = sf.bump;
    // Wheelbase pitch over the detail: front wheel 0.62 m ahead, rear wheel 0.62 m behind.
    this.detailPitch = tr.detailPitch(sf.s, sf.d);
  }

  /**
   * The grip factor that full steering lock asks for: the loam of the condition with the tyres and pressure of the
   * setup, at most 1. Dry and damp with the default setup give 1 (full lock is at the dry limit).
   */
  expectGrip(): number {
    return Math.min(1, this.track.gripFor('loam') * this.fx.grip);
  }

  /** A hard hit on a rock at speed `v` (m/s) with a stone of `h` metres: with realism on, a tyre may go flat. */
  private rockHit(v: number, h: number) {
    this.stats.rockHits++;
    if (!this.realism || this.probe || this.flatTyre !== 'none') return;
    const k = Math.min(3, ((v - 10) / 5) ** 2 + 0.3) * Math.min(2, h / 0.1);
    if (this.mech.chance(BikeSim.flatChance * k * this.fx.flatChance)) {
      const wheel = this.mech.chance(0.65) ? 'rear' : 'front';
      this.flatTyre = wheel;
      this.stats.flats++;
      this.events.push({ type: 'flat', wheel });
    }
  }

  /**
   * The tape between the A-line and the B-line: a rider on the ground who rides into the divider is held at the edge
   * of the lane they came from and loses some speed. In the split zone the rider picks a line.
   */
  private forkTape() {
    const tr = this.track;
    const f = tr.forkAt(this.s);
    if (!f) {
      this.forkLine = null;
      return;
    }
    const w = tr.forkW(f, this.s);
    if (w < 0.55 || !this.forkLine) {
      if (w > 0.05 || this.forkLine) this.forkLine = w > 0.05 ? tr.lineOf(f, this.s, this.d) : this.forkLine;
      if (w < 0.55) return;
    }
    if (!this.grounded || this.crashed || this.finished) return;
    const dv = tr.divider(f, this.s);
    if (dv.half < 0.45) return;
    const rel = this.d - dv.c;
    if (Math.abs(rel) >= dv.half - 0.05) {
      // Back in a lane (after a jump over the tape, say): that is the line now.
      this.forkLine = tr.lineOf(f, this.s, this.d);
      return;
    }
    const side = this.forkLine === 'A' ? f.aSide : -f.aSide;
    const target = dv.c + side * (dv.half + 0.03);
    const a = tr.yawAt(this.s);
    const rx = Math.cos(a);
    const rz = Math.sin(a);
    const move = target - this.d;
    this.pos.x += rx * move;
    this.pos.z += rz * move;
    this.d = target;
    // The tape takes the sideways part of the motion and a little speed.
    const lat = this.vel.x * rx + this.vel.z * rz;
    if (lat * side < 0) {
      this.vel.x -= rx * lat;
      this.vel.z -= rz * lat;
      this.yaw = lerp(this.yaw, a, 0.5);
    }
    if (this.tapeCooldown <= 0) {
      this.tapeCooldown = 0.6;
      this.speed *= 0.9;
      this.vel.multiplyScalar(0.9);
      this.stats.tapes++;
      this.events.push({ type: 'tape' });
    }
    this.pushX = this.pushZ = 0;
  }

  private takeoff(x: number, y: number, z: number, dt: number, input: RiderInput, hop: boolean) {
    this.grounded = false;
    this.pos.set(x, y, z);
    // A contact push carries into the flight.
    this.vel.x += this.pushX;
    this.vel.z += this.pushZ;
    this.clearPush();
    // Scrub: steer and Space held at the lip keep the bike low and fast.
    const k = hop ? 1 : scrubFactor(input.steer, input.jump, this.nearLip(this.s));
    this.scrubbed = k < 1 && this.vel.y > 0;
    if (this.scrubbed) {
      this.vel.y *= k;
      this.stats.scrubs++;
    }
    this.vel.y -= T.gravity * dt;
    this.airTime = 0;
    this.flip = this.spin = 0;
    this.whip = this.tableTop = this.peakWhip = this.peakTable = 0;
    this.airPitch = this.groundPitch;
    this.takeoffS = this.s;
    this.grabTime = 0;
    this.flipHeld = this.spinHeld = this.grabHeld = false;
    this.events.push({ type: 'takeoff', scrub: this.scrubbed });
  }

  private stepAir(input: RiderInput, dt: number) {
    const tr = this.track;
    this.airTime += dt;
    this.vel.y -= T.gravity * dt;
    if (this.boosting) {
      this.vel.x += Math.sin(this.yaw) * T.boostForce * 0.4 * dt;
      this.vel.z += -Math.cos(this.yaw) * T.boostForce * 0.4 * dt;
    }
    const arcade = this.cfg.arcade;

    // Spin trick (K, Head-to-head): steer picks the direction. Otherwise steer gives a little air control.
    if (arcade && input.spin) {
      if (!this.spinHeld) this.spinDir = input.steer < -0.2 ? -1 : 1;
      this.spin += this.spinDir * T.spinRate * dt;
    } else {
      this.spin = settle(this.spin, T.spinRate * 0.9 * dt);
      // Race: steering in the air is mostly the whip (the bike turns under the rider); the heading turns a little.
      const r = input.steer * T.airSteer * (arcade ? 1 : 0.3) * dt;
      this.yaw += r;
      const c = Math.cos(r);
      const s = Math.sin(r);
      const vx = this.vel.x;
      const vz = this.vel.z;
      this.vel.x = vx * c - vz * s;
      this.vel.z = vx * s + vz * c;
    }
    this.spinHeld = input.spin;

    // Flip trick (J, Head-to-head): back flip by default, front flip with weight forward or the brake.
    if (arcade && input.flip) {
      if (!this.flipHeld) this.flipDir = input.pitch < -0.3 || input.brake > 0.5 ? -1 : 1;
      this.flip += this.flipDir * T.flipRate * dt;
    } else {
      this.flip = settle(this.flip, T.flipRate * 0.9 * dt);
    }
    this.flipHeld = input.flip;

    // Grab (L, Head-to-head): variant from the stick.
    if (arcade && input.grab) {
      if (!this.grabHeld) this.grabKind = Math.abs(input.steer) > 0.3 ? 1 : input.pitch < -0.3 || input.brake > 0.5 ? 2 : 0;
      this.grab = Math.min(1, this.grab + dt * 6);
      if (this.grab > 0.8) this.grabTime += dt;
    } else {
      this.grab = Math.max(0, this.grab - dt * 5);
    }
    this.grabHeld = input.grab;

    // Race style: steer whips the bike sideways; steer with Space held lays it flat (a table-top).
    if (!arcade) {
      const st = clamp(input.steer, -1, 1);
      const wantWhip = input.jump ? 0 : st * T.whipMax;
      const wantTable = input.jump ? st : 0;
      this.whip = approach(this.whip, wantWhip, (Math.abs(wantWhip) > Math.abs(this.whip) ? T.whipRate : T.whipReturn) * dt);
      this.tableTop = approach(this.tableTop, wantTable, (Math.abs(wantTable) > Math.abs(this.tableTop) ? 3 : 2.6) * dt);
      this.peakWhip = Math.max(this.peakWhip, Math.abs(this.whip));
      this.peakTable = Math.max(this.peakTable, Math.abs(this.tableTop));
    }

    // Bike pitch: the rider lets it follow the flight path; weight forward pushes the nose down, back lifts it.
    const hv = Math.hypot(this.vel.x, this.vel.z);
    const path = Math.atan2(this.vel.y, Math.max(0.5, hv)) * 0.9;
    this.airPitch += (path - this.airPitch) * damp(T.airPitchFollow, dt) - clamp(input.weight, -1, 1) * T.airPitchRate * dt;
    this.airPitch = clamp(this.airPitch, -1.3, 1.3);

    this.liveTrick = arcade ? this.describeTrick(false).name : '';
    this.lean = lerp(this.lean, -input.steer * 0.3 - this.tableTop, damp(4, dt));
    this.groundPitch = this.airPitch;

    this.pos.addScaledVector(this.vel, dt);
    const sf = tr.surface(this.pos.x, this.pos.z, this.idx);
    if (this.pos.y <= sf.h) {
      this.pos.y = sf.h;
      this.lastBump = sf.bump;
      this.detailPitch = 0;
      this.idx = sf.idx;
      this.s = sf.s;
      this.d = sf.d;
      this.land();
    }
  }

  private land() {
    const n = this.normalAt(this.pos.x, this.pos.z, _n);
    const impact = Math.max(0, -this.vel.dot(n));
    const residFlip = Math.abs(this.flip - Math.round(this.flip / TAU) * TAU);
    const residSpin = Math.abs(this.spin - Math.round(this.spin / TAU) * TAU);
    const hv = Math.hypot(this.vel.x, this.vel.z);
    const velYaw = Math.atan2(this.vel.x, -this.vel.z);
    const sideways = hv > 3 ? Math.abs(wrapAngle(velYaw - this.yaw)) : 0;
    this.grounded = true;
    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    const groundPitch = Math.asin(clamp(_t.y, -1, 1));

    let reason = '';
    if (residFlip > T.landFlipTol) reason = 'Over-rotated';
    else if (residSpin > T.landSpinTol) reason = 'Landed sideways';
    else if (this.grab > 0.55) reason = 'Still grabbing';
    else if (impact > T.maxImpact) reason = 'Hard landing';
    else if (sideways > 1.2) reason = 'Landed sideways';

    // Head-to-head lands at higher speeds: the impact limits scale with it.
    const k = this.cfg.arcade ? 1.6 : 1;
    const short = this.airTime > 0.2 ? caseShortness(this.track, this.takeoffS, this.s, this.d) : null;
    const judged = judgeLanding({
      impact: impact / k,
      pitchError: this.airPitch - groundPitch,
      short,
      style: this.cfg.arcade ? 0 : Math.max(Math.abs(this.whip), Math.abs(this.tableTop)),
    });
    if (!reason && judged.verdict === 'crash') reason = judged.reason;

    if (reason && this.ghostTimer <= 0) {
      this.crash(reason);
      this.flip = this.spin = this.grab = this.whip = this.tableTop = 0;
      this.events.push({ type: 'land', impact, trick: null, verdict: 'crash', loss: 1, reason });
      return;
    }

    const trick = this.cfg.arcade && this.airTime > 0.45 ? this.describeTrick(true, residFlip < 0.25 && residSpin < 0.3) : null;
    this.flip = this.spin = this.grab = 0;
    this.liveTrick = '';
    // Keep speed along the heading; landings that are short, flat or crossed up cost speed.
    const verdict = judged.verdict === 'crash' ? 'stagger' : judged.verdict;
    if (impact > 5 && hv > 10 && this.track.surfaceAt(this.s, this.d) === 'rock') this.rockHit(hv, 0.15);
    const loss = judged.verdict === 'crash' ? 0.3 : judged.loss;
    // Landing on a down-slope turns some fall into speed, but not more than a little.
    this.speed = Math.min(Math.max(0, this.vel.dot(_t)), hv * 1.08 + 1) * (1 - loss);
    this.vel.copy(_t).multiplyScalar(this.speed);
    this.groundPitch = groundPitch;
    if (verdict === 'cased') this.stats.cased++;
    else if (verdict === 'flat') this.stats.flat++;
    else if (verdict === 'stagger') this.stats.staggers++;
    if (trick && trick.score > 0) {
      this.totalScore += trick.score;
      this.boost = Math.min(1, this.boost + trick.score / 3200);
    }
    this.events.push({ type: 'land', impact, trick: trick && trick.score > 0 ? trick : null, verdict, loss, reason: judged.reason });
    if (judged.dab && this.ghostTimer <= 0) this.dab(judged.reason || 'Big moment');
    // Race style: no score; the crowd and the commentator react.
    if (!this.cfg.arcade && (verdict === 'clean' || verdict === 'flat') && !judged.dab) {
      const name = this.peakWhip > 0.55 ? 'Whip' : this.peakTable > 0.6 ? 'Table-top' : this.scrubbed && this.airTime > 0.25 ? 'Scrub' : '';
      if (name) {
        this.stats.styles++;
        this.events.push({ type: 'style', name });
      }
    }
    this.whip = this.tableTop = 0;
    this.scrubbed = false;
  }

  /** Name and score of the current or just-landed trick combo. */
  private describeTrick(final: boolean, perfect = false): TrickResult {
    const parts: string[] = [];
    let score = 0;
    const flips = final ? Math.round(Math.abs(this.flip) / TAU) : Math.floor(Math.abs(this.flip) / TAU + 0.15);
    const spins = final ? Math.round(Math.abs(this.spin) / TAU) : Math.floor(Math.abs(this.spin) / TAU + 0.15);
    if (flips > 0) {
      const base = this.flipDir > 0 ? 'Backflip' : 'Frontflip';
      parts.push(flips === 1 ? base : flips === 2 ? `Double ${base}` : `${flips}x ${base}`);
      score += 1000 * Math.pow(flips, 1.3) * (this.flipDir < 0 ? 1.2 : 1);
    } else if (!final && Math.abs(this.flip) > 0.4) parts.push(this.flipDir > 0 ? 'Backflip...' : 'Frontflip...');
    if (spins > 0) {
      parts.push(`${spins * 360}`);
      score += 550 * Math.pow(spins, 1.25);
    } else if (!final && Math.abs(this.spin) > 0.4) parts.push('Spin...');
    if (this.grabTime > 0.12 || (!final && this.grab > 0.5)) {
      parts.push(GRAB_NAMES[this.grabKind]);
      score += 250 + 700 * Math.min(this.grabTime, 1.5);
    }
    if (final && this.airTime > 0.9) {
      score += Math.round(120 * this.airTime);
      if (parts.length === 0) parts.push(this.airTime > 1.6 ? 'Big Air' : 'Air');
    }
    if (final && perfect && parts.length > 0 && score > 400) score *= 1.25;
    return { name: parts.join(' + '), score: Math.round(score / 10) * 10, perfect: final && perfect && score > 400 };
  }

  private stepCrashed(dt: number) {
    this.crashTimer += dt;
    // Tumble and slide to a stop along the ground.
    const hv = Math.hypot(this.vel.x, this.vel.z);
    if (hv > 0.01) {
      const nv = Math.max(0, hv - 9 * dt);
      this.vel.x *= nv / hv;
      this.vel.z *= nv / hv;
    }
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    const sf = this.track.surface(this.pos.x, this.pos.z, this.idx);
    this.idx = sf.idx;
    this.s = sf.s;
    this.d = sf.d;
    this.pos.y = sf.h;
    this.speed = 0;
    if (this.crashTimer > this.crashTime) {
      this.crashed = false;
      this.remount();
    }
  }

  /** Estimated seconds until landing (for the AI). */
  airTimeLeft(): number {
    if (this.grounded) return 0;
    const g = T.gravity;
    const sf = this.track.surface(this.pos.x + this.vel.x * 0.3, this.pos.z + this.vel.z * 0.3, this.idx);
    const hAbove = Math.max(0, this.pos.y - sf.h);
    const vy = this.vel.y;
    return (vy + Math.sqrt(vy * vy + 2 * g * hAbove)) / g;
  }

  pose(out: RiderPose): RiderPose {
    out.x = this.pos.x;
    out.y = this.pos.y;
    out.z = this.pos.z;
    out.yaw = this.yaw;
    out.pitch = this.groundPitch + (this.grounded ? this.detailPitch : 0);
    out.roll = this.lean;
    out.flip = this.flip;
    // Race: the whip shows as a yaw of the bike under the rider.
    out.spin = this.cfg.arcade ? this.spin : this.whip;
    out.grab = this.grab;
    out.grabKind = this.grabKind;
    out.crouch = this.preload;
    out.crash = this.crashed ? Math.max(0.001, this.crashTimer) : 0;
    out.ghost = this.ghostTimer > 0;
    out.speed = this.crashed ? Math.hypot(this.vel.x, this.vel.z) : this.speed;
    out.s = this.s;
    out.boosting = this.boosting;
    out.grounded = this.grounded;
    out.foot = this.foot;
    out.crashKind = this.crashed ? this.crashKind : 0;
    return out;
  }
}

/** Race: off the course by this much beside the trail (m) for RACE_FAR_TIME (s), or off the trail for RACE_OFF_LIMIT (s), resets. */
const RACE_FAR = 9;
const RACE_FAR_TIME = 1.5;
const RACE_OFF_LIMIT = 8;
/**
 * Extra rolling resistance by surface (m/s²): rough ground eats speed (the suspension works), the B-lines are loose,
 * a gravel road rolls fast.
 */
const SURFACE_ROLLING: Record<SurfaceKind, number> = { loam: 0, roots: 0.5, rock: 1.3, wood: 0, gravel: 0, loose: 1.5 };

/** Move an angle toward the nearest whole turn. */
function settle(a: number, step: number): number {
  const target = Math.round(a / TAU) * TAU;
  const diff = target - a;
  if (Math.abs(diff) <= step) return target;
  return a + Math.sign(diff) * step;
}

function approach(v: number, target: number, step: number): number {
  const d = target - v;
  return Math.abs(d) <= step ? target : v + Math.sign(d) * step;
}

export function emptyPose(): RiderPose {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, flip: 0, spin: 0, grab: 0, grabKind: 0, crouch: 0, crash: 0, ghost: false, speed: 0, s: 0, boosting: false, grounded: true, foot: 0 };
}
