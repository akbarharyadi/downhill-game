import { Vector3 } from 'three/webgpu';
import type { Track } from '../track/track';
import type { RiderInput } from '../input/types';
import { TUNING as T } from './tuning';
import { clamp, damp, lerp, TAU, wrapAngle } from '../util/math';

export type SimEvent =
  | { type: 'takeoff' }
  | { type: 'land'; impact: number; trick: TrickResult | null }
  | { type: 'crash'; reason: string }
  | { type: 'respawn'; reason: 'crash' | 'offtrack' | 'manual' }
  | { type: 'checkpoint'; index: number }
  | { type: 'finish' }
  | { type: 'boost' };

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
}

const GRAB_NAMES = ['Seat Snatch', 'Sky Reach', 'Tuck Grab'];

const _n = new Vector3();
const _f = new Vector3();
const _t = new Vector3();

/** Arcade bike physics for one rider. Deterministic for a given input stream. */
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

  boost = 0.35;
  boosting = false;
  preload = 0;
  private jumpWasHeld = false;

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

  crashed = false;
  crashTimer = 0;
  ghostTimer = 0;
  offTrackTimer = 0;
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
  events: SimEvent[] = [];

  constructor(private track: Track) {}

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
    this.crashed = false;
    this.crashTimer = 0;
    this.offTrackTimer = 0;
    this.airTime = 0;
    this.liveTrick = '';
    this.lastBump = 0;
    this.detailPitch = 0;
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
  knockDown(reason: string): boolean {
    if (this.crashed || this.ghostTimer > 0 || this.finished) return false;
    this.crash(reason);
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

  private respawn(reason: 'crash' | 'offtrack' | 'manual') {
    const cp = this.lastCheckpoint >= 0 ? this.track.checkpoints[this.lastCheckpoint] : this.track.startS;
    const hw = this.track.halfWidthAt(cp + 2);
    this.placeAt(cp + 2, clamp(this.lane, -(hw - 0.45), hw - 0.45), T.respawnSpeed);
    this.ghostTimer = T.ghostTime;
    this.events.push({ type: 'respawn', reason });
  }

  private crash(reason: string) {
    if (this.crashed || this.ghostTimer > 0 || this.finished) return;
    this.crashed = true;
    this.crashTimer = 0;
    // A rider knocked sideways slides sideways.
    this.vel.x += this.pushX;
    this.vel.z += this.pushZ;
    this.clearPush();
    this.grounded = true;
    this.boosting = false;
    this.liveTrick = '';
    this.events.push({ type: 'crash', reason });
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

  /**
   * Advance one fixed step. `locked` holds the rider at the gate (countdown).
   */
  step(input: RiderInput, dt: number, locked: boolean) {
    const tr = this.track;
    if (this.ghostTimer > 0) this.ghostTimer -= dt;
    if (this.shoveCooldown > 0) this.shoveCooldown -= dt;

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

    // Shove (resolved by the contact pass, which knows where the other riders are).
    if (input.shove && !this.shoveHeld && this.grounded && this.shoveCooldown <= 0 && !this.finished) {
      this.shoveRequest = input.shoveDir < -0.5 ? -1 : input.shoveDir > 0.5 ? 1 : 2;
    }
    this.shoveHeld = input.shove;

    if (this.grounded) this.stepGround(input, dt);
    else this.stepAir(input, dt);

    // Boost (works on ground and in the air for a little extra carry).
    this.boosting = input.boost && this.boost > 0.01 && !this.crashed;
    if (this.boosting) this.boost = Math.max(0, this.boost - T.boostDrain * dt);

    // Track bookkeeping.
    const sf = tr.surface(this.pos.x, this.pos.z, this.idx);
    this.idx = sf.idx;
    this.s = sf.s;
    this.d = sf.d;
    this.onTrack = sf.onTrack;

    if (!this.finished) {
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

    // Off-track handling.
    if (!sf.onTrack && !this.finished) this.offTrackTimer += dt;
    else this.offTrackTimer = Math.max(0, this.offTrackTimer - dt * 2);
    if (!this.crashed && !this.finished && (this.offTrackTimer > T.offTrackLimit || Math.abs(this.d) > T.hardResetDist)) {
      this.respawn('offtrack');
      return;
    }

    // Obstacles: trees always, rocks when low.
    if (!this.crashed && this.ghostTimer <= 0) {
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
    const n = this.normalAt(this.pos.x, this.pos.z, _n);
    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    let v = this.speed;

    const onTrack = this.onTrack;
    let a = -T.gravity * T.slopeGain * _t.y;
    a -= (onTrack ? T.drag : T.grassDrag) * v * v * (this.boosting ? 0.5 : 1);
    if (v > 0.2) a -= onTrack ? T.rolling : T.grassRolling;
    if (v > T.softCap) a -= T.softCapDrag * (v - T.softCap) * (v - T.softCap);
    if (input.pedal > 0 && v < T.pedalTopSpeed) a += input.pedal * T.pedalForce * (1 - v / T.pedalTopSpeed);
    if (input.brake > 0) a -= input.brake * T.brakeForce;
    if (this.boosting) a += T.boostForce;
    v = clamp(v + a * dt, 0, 48);

    // Steering. Turning is quicker at low speed, berms help.
    let rate = (T.turnRate / (1 + v / T.turnFalloff)) * input.steer;
    if (v < 2) rate *= v / 2;
    const bank = tr.bankAt(this.s);
    if (Math.abs(bank) > 0.08 && Math.sign(bank) === Math.sign(input.steer)) rate *= T.bermBonus;
    if (input.brake > 0.3) rate *= 1.15;
    this.yaw += rate * dt;
    this.lean = lerp(this.lean, -input.steer * Math.min(1, v / 12) * 0.55 - bank * 0.6, damp(8, dt));

    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    this.groundPitch = Math.asin(clamp(_t.y, -1, 1));
    this.vel.copy(_t).multiplyScalar(v);
    this.speed = v;

    // Jump: hold to pre-load, release to hop. Bigger pop when released on a ramp.
    if (input.jump) this.preload = Math.min(1, this.preload + dt / T.preloadTime);
    let hop = false;
    if (!input.jump && this.jumpWasHeld) {
      const pop = _t.y > 0.1 ? T.popBonus : 1;
      const imp = (T.hopBase + T.hopPreload * this.preload) * pop;
      this.vel.addScaledVector(n, imp);
      hop = true;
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
      this.takeoff(nx, Math.max(yb, sf.h + 0.01), nz, dt);
      if (hop) this.preload = 0;
      return;
    }
    if (sf.h - this.pos.y > 0.75 && v > 5) {
      // Ran into the side of a ramp.
      this.crash('Hit a ramp');
      return;
    }
    this.pos.set(nx, sf.h, nz);
    this.lastBump = sf.bump;
    // Wheelbase pitch over the detail: front wheel 0.62 m ahead, rear wheel 0.62 m behind.
    this.detailPitch = tr.detailPitch(sf.s, sf.d);
  }

  private takeoff(x: number, y: number, z: number, dt: number) {
    this.grounded = false;
    this.pos.set(x, y, z);
    // A contact push carries into the flight.
    this.vel.x += this.pushX;
    this.vel.z += this.pushZ;
    this.clearPush();
    this.vel.y -= T.gravity * dt;
    this.airTime = 0;
    this.flip = this.spin = 0;
    this.grabTime = 0;
    this.flipHeld = this.spinHeld = this.grabHeld = false;
    this.events.push({ type: 'takeoff' });
  }

  private stepAir(input: RiderInput, dt: number) {
    const tr = this.track;
    this.airTime += dt;
    this.vel.y -= T.gravity * dt;
    if (this.boosting) {
      this.vel.x += Math.sin(this.yaw) * T.boostForce * 0.4 * dt;
      this.vel.z += -Math.cos(this.yaw) * T.boostForce * 0.4 * dt;
    }

    // Spin trick (K): steer picks the direction. Otherwise steer gives a little air control.
    if (input.spin) {
      if (!this.spinHeld) this.spinDir = input.steer < -0.2 ? -1 : 1;
      this.spin += this.spinDir * T.spinRate * dt;
    } else {
      this.spin = settle(this.spin, T.spinRate * 0.9 * dt);
      const r = input.steer * T.airSteer * dt;
      this.yaw += r;
      const c = Math.cos(r);
      const s = Math.sin(r);
      const vx = this.vel.x;
      const vz = this.vel.z;
      this.vel.x = vx * c - vz * s;
      this.vel.z = vx * s + vz * c;
    }
    this.spinHeld = input.spin;

    // Flip trick (J): back flip by default, front flip with pitch down.
    if (input.flip) {
      if (!this.flipHeld) this.flipDir = input.pitch < -0.3 || input.brake > 0.5 ? -1 : 1;
      this.flip += this.flipDir * T.flipRate * dt;
    } else {
      this.flip = settle(this.flip, T.flipRate * 0.9 * dt);
    }
    this.flipHeld = input.flip;

    // Grab (L): variant from the stick.
    if (input.grab) {
      if (!this.grabHeld) this.grabKind = Math.abs(input.steer) > 0.3 ? 1 : input.pitch < -0.3 || input.brake > 0.5 ? 2 : 0;
      this.grab = Math.min(1, this.grab + dt * 6);
      if (this.grab > 0.8) this.grabTime += dt;
    } else {
      this.grab = Math.max(0, this.grab - dt * 5);
    }
    this.grabHeld = input.grab;

    this.liveTrick = this.describeTrick(false).name;
    this.lean = lerp(this.lean, -input.steer * 0.3, damp(4, dt));
    this.groundPitch = lerp(this.groundPitch, Math.atan2(this.vel.y, Math.hypot(this.vel.x, this.vel.z)) * 0.6, damp(4, dt));

    this.pos.addScaledVector(this.vel, dt);
    const sf = tr.surface(this.pos.x, this.pos.z, this.idx);
    if (this.pos.y <= sf.h) {
      this.pos.y = sf.h;
      this.lastBump = sf.bump;
      this.detailPitch = 0;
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

    let reason = '';
    if (residFlip > T.landFlipTol) reason = 'Over-rotated';
    else if (residSpin > T.landSpinTol) reason = 'Landed sideways';
    else if (this.grab > 0.55) reason = 'Still grabbing';
    else if (impact > T.maxImpact) reason = 'Hard landing';
    else if (sideways > 1.2) reason = 'Landed sideways';

    if (reason && this.ghostTimer <= 0) {
      this.crash(reason);
      this.flip = this.spin = this.grab = 0;
      this.events.push({ type: 'land', impact, trick: null });
      return;
    }

    const trick = this.airTime > 0.45 ? this.describeTrick(true, residFlip < 0.25 && residSpin < 0.3) : null;
    this.flip = this.spin = this.grab = 0;
    this.liveTrick = '';
    // Keep speed along the heading, lose some on hard impacts.
    _f.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _t.copy(_f).addScaledVector(n, -_f.dot(n)).normalize();
    const loss = clamp((impact - 8) * 0.02, 0, 0.3);
    // Landing on a down-slope turns some fall into speed, but not more than a little.
    this.speed = Math.min(Math.max(0, this.vel.dot(_t)), hv * 1.08 + 1) * (1 - loss);
    this.vel.copy(_t).multiplyScalar(this.speed);
    if (trick && trick.score > 0) {
      this.totalScore += trick.score;
      this.boost = Math.min(1, this.boost + trick.score / 3200);
    }
    this.events.push({ type: 'land', impact, trick: trick && trick.score > 0 ? trick : null });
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
    // Slide to a stop along the ground.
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
    if (this.crashTimer > T.crashTime) {
      this.crashed = false;
      this.respawn('crash');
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
    out.spin = this.spin;
    out.grab = this.grab;
    out.grabKind = this.grabKind;
    out.crouch = this.preload;
    out.crash = this.crashed ? Math.max(0.001, this.crashTimer) : 0;
    out.ghost = this.ghostTimer > 0;
    out.speed = this.crashed ? Math.hypot(this.vel.x, this.vel.z) : this.speed;
    out.s = this.s;
    out.boosting = this.boosting;
    out.grounded = this.grounded;
    return out;
  }
}

/** Move an angle toward the nearest whole turn. */
function settle(a: number, step: number): number {
  const target = Math.round(a / TAU) * TAU;
  const diff = target - a;
  if (Math.abs(diff) <= step) return target;
  return a + Math.sign(diff) * step;
}

export function emptyPose(): RiderPose {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, flip: 0, spin: 0, grab: 0, grabKind: 0, crouch: 0, crash: 0, ghost: false, speed: 0, s: 0, boosting: false, grounded: true };
}
