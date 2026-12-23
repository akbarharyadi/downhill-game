import { Color, DynamicDrawUsage, Group, InstancedBufferAttribute, Sprite, SpriteNodeMaterial, type Camera, type Node } from 'three/webgpu';
import { hash, instanceIndex, instancedDynamicBufferAttribute, length, mix, smoothstep, uniform, uv, vec2 } from 'three/tsl';
import type { RiderPose } from '../physics/bike';
import type { QualityLevel } from './renderer';
import { foliagePush } from './materials';
import { Rng } from '../util/rng';
import { clamp } from '../util/math';

/** What the juice costs at each quality level. Mobile and Low have no particles and no foliage bend. */
export interface JuiceQuality {
  /** Particles in the pool (0: none). */
  particles: number;
  /** 0..1: how far the ferns bend away from the rider. */
  bend: number;
  /** 0..1: the camera shake on a big landing. */
  shake: number;
}

export function juiceQuality(level: QualityLevel): JuiceQuality {
  switch (level) {
    case 'ultra':
      return { particles: 300, bend: 1, shake: 1 };
    case 'high':
      return { particles: 200, bend: 1, shake: 1 };
    case 'medium':
      return { particles: 110, bend: 0.8, shake: 0.8 };
    case 'low':
      return { particles: 0, bend: 0, shake: 0.5 };
    default:
      return { particles: 0, bend: 0, shake: 0.5 };
  }
}

/** The rider and the controls that the effects read each frame. */
export interface JuiceRider {
  pose: RiderPose;
  /** 0..1 brake input of this frame. */
  brake: number;
  /** Banked turn under the wheels (rad, signed) and the steer input. */
  bank: number;
  steer: number;
  /** Grip budget used above 100% (0 when the tyres grip). */
  slide: number;
  /** Rough ground under the wheels. */
  rough: boolean;
}

/**
 * Small effects that make the ride feel alive. All of them are cheap and follow the quality level:
 * - roost (dark loam) from the rear wheel on hard braking and in berms,
 * - dust in a ring on landings,
 * - ferns that bend away from the rider (a vertex offset in the fern material, set through `foliagePush`),
 * - a short camera shake on big landings.
 */
export class Juice {
  readonly group = new Group();
  private pos!: InstancedBufferAttribute;
  private dat!: InstancedBufferAttribute;
  private vel!: Float32Array;
  private age!: Float32Array;
  private life!: Float32Array;
  private grav!: Float32Array;
  private next = 0;
  private acc = 0;
  private rng = new Rng(4711);
  private shakeAmp = 0;
  private shakeT = 0;
  private bendNow = 0;
  /** Particles alive at the last update (debug and tests). */
  alive = 0;
  /** Damp conditions: no dust; landings throw clumps of dark, wet loam. */
  private damp = false;
  /** Wet (rain): the rear tyre throws a steady spray of mud at speed. */
  private wet = false;
  private sprayAcc = 0;
  private dustAcc = 0;
  private readonly roostColor = uniform(new Color(0.16, 0.11, 0.07));
  private readonly dustColor = uniform(new Color(0.5, 0.42, 0.32));

  /** Dry: dust puffs on landings and a light dust trail; damp: dark clumps, no dust. */
  setDamp(on: boolean, wet = false) {
    this.damp = on;
    this.wet = on && wet;
    this.roostColor.value.setRGB(on ? 0.09 : 0.16, on ? 0.065 : 0.11, on ? 0.045 : 0.07);
  }

  constructor(private q: JuiceQuality) {
    this.group.name = 'juice';
    if (q.particles > 0) this.build(q.particles);
  }

  setQuality(q: JuiceQuality) {
    this.q = q;
    // A bigger pool is built again (Ultra after Medium); a smaller one keeps the pool it has.
    if (q.particles > this.capacity) this.build(q.particles);
    if (this.pos) this.group.visible = q.particles > 0;
  }

  /** Particles in the pool now (0: none built). */
  private capacity = 0;
  private sprite: Sprite | null = null;

  private build(count: number) {
    if (this.sprite) {
      this.group.remove(this.sprite);
      (this.sprite.material as SpriteNodeMaterial).dispose();
      this.sprite = null;
    }
    this.capacity = count;
    this.next = 0;
    this.pos = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.pos.setUsage(DynamicDrawUsage);
    // x: opacity, y: size, z: kind (0 dust, 1 roost).
    this.dat = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.dat.setUsage(DynamicDrawUsage);
    this.vel = new Float32Array(count * 3);
    this.age = new Float32Array(count).fill(1e9);
    this.life = new Float32Array(count).fill(1);
    this.grav = new Float32Array(count);
    const m = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const d = instancedDynamicBufferAttribute(this.dat, 'vec3') as unknown as Node<'vec3'>;
    m.positionNode = instancedDynamicBufferAttribute(this.pos, 'vec3') as unknown as Node<'vec3'>;
    m.scaleNode = vec2(d.y, d.y);
    m.rotationNode = hash(instanceIndex).mul(6.28);
    const r = length(uv().sub(0.5)).mul(2);
    // Roost is a clump with a harder edge, dust is a soft puff.
    const soft = mix(smoothstep(1.0, 0.15, r), smoothstep(1.0, 0.55, r), d.z);
    m.colorNode = mix(this.dustColor, this.roostColor, d.z);
    m.opacityNode = soft.mul(d.x);
    const sp = new Sprite(m);
    sp.count = count;
    sp.frustumCulled = false;
    sp.renderOrder = 12;
    sp.name = 'juice-particles';
    this.group.add(sp);
    this.sprite = sp;
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, kind: 0 | 1, size: number) {
    const i = this.next;
    this.next = (i + 1) % this.age.length;
    const p = this.pos.array as Float32Array;
    p[i * 3] = x;
    p[i * 3 + 1] = y;
    p[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.grav[i] = kind === 1 ? 7 : -0.15;
    (this.dat.array as Float32Array)[i * 3 + 2] = kind;
    (this.dat.array as Float32Array)[i * 3 + 1] = size;
  }

  /** A landing: a ring of dust from the wheels, more for a harder landing. */
  landing(p: RiderPose, impact: number) {
    if (!this.pos || this.q.particles <= 0 || impact < 4) return;
    if (this.damp) {
      // Wet loam: a few heavy clumps, no cloud.
      const n = Math.min(14, Math.round(3 + impact * 0.8));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + this.rng.range(-0.3, 0.3);
        const sp = this.rng.range(0.8, 2.2);
        this.spawn(p.x + Math.cos(a) * 0.3, p.y + 0.1, p.z + Math.sin(a) * 0.3, Math.cos(a) * sp, this.rng.range(1.2, 2.6), Math.sin(a) * sp, this.rng.range(0.5, 0.9), 1, this.rng.range(0.08, 0.16));
      }
      return;
    }
    const n = Math.min(26, Math.round(6 + impact * 1.6));
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const sp = this.rng.range(0.8, 2.4) * Math.min(1.6, 0.5 + impact / 12);
      this.spawn(p.x + Math.cos(a) * 0.4, p.y + 0.08, p.z + Math.sin(a) * 0.4, Math.cos(a) * sp, this.rng.range(0.2, 0.9), Math.sin(a) * sp, this.rng.range(0.7, 1.5), 0, this.rng.range(0.5, 0.9));
    }
  }

  /** A big landing shakes the camera for a moment (`amount` 0..1). */
  shake(amount: number) {
    if (this.q.shake <= 0) return;
    this.shakeAmp = Math.max(this.shakeAmp, clamp(amount, 0, 1) * this.q.shake);
    this.shakeT = 0;
  }

  /** Move the camera by the shake of this moment. Call after the camera has its position for the frame. */
  applyShake(camera: Camera, dt: number) {
    if (this.shakeAmp < 0.004) {
      this.shakeAmp = 0;
      return;
    }
    this.shakeT += dt;
    const k = this.shakeAmp;
    const t = this.shakeT * 46;
    // At most about 4 cm and a little roll at full strength.
    camera.position.x += Math.sin(t * 1.3) * 0.04 * k;
    camera.position.y += Math.sin(t * 1.9 + 1.2) * 0.05 * k;
    camera.position.z += Math.cos(t * 1.1) * 0.04 * k;
    camera.rotateZ(Math.sin(t * 1.5) * 0.012 * k);
    this.shakeAmp *= Math.exp(-dt * 9);
  }

  /** Per frame: roost, particle motion and the bend of the ferns around the rider. */
  update(dt: number, rider: JuiceRider | null) {
    // Foliage: the rider's position and how hard the ferns bend (zero when the rider stands still or the quality is low).
    const p = rider?.pose;
    const want = p && p.speed > 1.5 && !p.ghost ? this.q.bend * clamp(p.speed / 9, 0.25, 1) : 0;
    this.bendNow += (want - this.bendNow) * Math.min(1, dt * 6);
    if (p) foliagePush.value.set(p.x, p.y, p.z, this.bendNow);
    else foliagePush.value.w = 0;

    // Hidden (Low and Mobile): nothing is simulated.
    if (!this.pos || this.q.particles <= 0) return;
    if (rider && p && p.grounded && p.crash <= 0 && p.speed > 4) {
      const fx = Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      // Hard braking: roost from the rear tyre; more on rough or loose ground and when the tyres slide.
      const brake = rider.brake > 0.3 ? clamp((rider.brake - 0.25) / 0.5, 0, 1) * Math.min(1, p.speed / 12) : 0;
      // In a berm (a banked turn that goes into it) the rear tyre throws loam to the outside.
      const berm = Math.abs(rider.bank) > 0.18 && Math.sign(rider.bank) === Math.sign(rider.steer) && Math.abs(rider.steer) > 0.2 ? Math.min(1, (Math.abs(rider.bank) - 0.12) / 0.3) * Math.min(1, p.speed / 12) : 0;
      const rate = brake * (45 + rider.slide * 80 + (rider.rough ? 20 : 0)) + berm * 30;
      this.acc += rate * dt;
      const side = rider.steer === 0 ? 0 : Math.sign(rider.steer);
      while (this.acc >= 1) {
        this.acc -= 1;
        const back = this.rng.range(0.55, 0.85);
        const lat = this.rng.range(-0.12, 0.12);
        // The tyre throws the loam back and up; in a turn it also goes to the outside.
        const out = berm > 0 ? side * this.rng.range(0.6, 2.2) : this.rng.range(-0.5, 0.5);
        this.spawn(
          p.x - fx * back - fz * lat,
          p.y + 0.12,
          p.z - fz * back + fx * lat,
          -fx * p.speed * 0.22 * this.rng.range(0.5, 1) + -fz * out,
          this.rng.range(1.1, 2.9),
          -fz * p.speed * 0.22 * this.rng.range(0.5, 1) + fx * out,
          this.rng.range(0.45, 0.95),
          1,
          this.rng.range(0.11, 0.24),
        );
      }
    }
    // Wet: a steady spray of mud and water off the rear tyre at speed (a rooster tail).
    if (this.wet && rider && p && p.grounded && p.crash <= 0 && p.speed > 6) {
      this.sprayAcc += dt * 14 * Math.min(1.6, p.speed / 12);
      const fx = Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      while (this.sprayAcc >= 1) {
        this.sprayAcc -= 1;
        const lat = this.rng.range(-0.08, 0.08);
        this.spawn(
          p.x - fx * 0.75 - fz * lat,
          p.y + 0.3,
          p.z - fz * 0.75 + fx * lat,
          -fx * p.speed * 0.12 * this.rng.range(0.4, 1) + this.rng.range(-0.4, 0.4),
          this.rng.range(1.6, 3.4),
          -fz * p.speed * 0.12 * this.rng.range(0.4, 1) + this.rng.range(-0.4, 0.4),
          this.rng.range(0.35, 0.7),
          1,
          this.rng.range(0.04, 0.1),
        );
      }
    }
    // Dry: a light dust trail behind the rear wheel at speed.
    if (!this.damp && rider && p && p.grounded && p.crash <= 0 && p.speed > 9) {
      this.dustAcc += dt * 4 * Math.min(1.5, p.speed / 14);
      const fx = Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      while (this.dustAcc >= 1) {
        this.dustAcc -= 1;
        this.spawn(p.x - fx * 0.7 + this.rng.range(-0.2, 0.2), p.y + 0.05, p.z - fz * 0.7 + this.rng.range(-0.2, 0.2), -fx * p.speed * 0.08, this.rng.range(0.1, 0.4), -fz * p.speed * 0.08, this.rng.range(0.7, 1.2), 0, this.rng.range(0.3, 0.5));
      }
    }
    const pos = this.pos.array as Float32Array;
    const dat = this.dat.array as Float32Array;
    let alive = 0;
    for (let i = 0; i < this.age.length; i++) {
      const age = (this.age[i] += dt);
      const life = this.life[i];
      if (age >= life) {
        dat[i * 3] = 0;
        dat[i * 3 + 1] = 0;
        continue;
      }
      alive++;
      const kind = dat[i * 3 + 2];
      const drag = Math.exp(-(kind === 1 ? 0.8 : 2.2) * dt);
      const v = this.vel;
      v[i * 3] *= drag;
      v[i * 3 + 1] = v[i * 3 + 1] * drag - this.grav[i] * dt;
      v[i * 3 + 2] *= drag;
      pos[i * 3] += v[i * 3] * dt;
      pos[i * 3 + 1] += v[i * 3 + 1] * dt;
      pos[i * 3 + 2] += v[i * 3 + 2] * dt;
      const u = age / life;
      if (kind === 1) {
        dat[i * 3] = 0.85 * (1 - u * u);
        // Roost keeps its size (it is a clump of dirt, not a cloud).
      } else {
        const k = 0.7 + 0.6 * ((i * 0.618) % 1);
        dat[i * 3] = 0.2 * Math.min(1, u * 5) * (1 - u) * (1 - u);
        dat[i * 3 + 1] = (0.2 + 0.9 * Math.sqrt(u)) * k;
      }
    }
    this.alive = alive;
    this.pos.needsUpdate = true;
    this.dat.needsUpdate = true;
  }

  dispose() {
    foliagePush.value.w = 0;
    this.group.traverse((o) => {
      const s = o as Sprite;
      if (s.isSprite) s.material.dispose();
    });
  }
}
