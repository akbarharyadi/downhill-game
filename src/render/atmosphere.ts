import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Sprite,
  SpriteNodeMaterial,
  Vector3,
  type Camera,
  type Node,
} from 'three/webgpu';
import {
  abs,
  cameraPosition,
  cos,
  cross,
  float,
  fract,
  hash,
  instanceIndex,
  instancedBufferAttribute,
  instancedDynamicBufferAttribute,
  length,
  mix,
  mrt,
  normalize,
  positionLocal,
  sin,
  smoothstep,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { Track } from '../track/track';
import { cameraVelocity } from './materials';
import type { RiderPose } from '../physics/bike';
import { Rng } from '../util/rng';

export interface AtmosphereQuality {
  /** Light shafts through the canopy (0 = none). */
  shafts: number;
  /** Falling leaves and small debris around the camera. */
  leaves: number;
  /** Tyre dust particles in the pool. */
  dust: number;
  /** 0..1: layers of haze between the trunks. */
  haze: number;
  /** Rain streaks around the camera in the wet (0 = none). */
  rain?: number;
}

/**
 * Air between the trees: light shafts through gaps in the canopy, tyre dust and falling leaves.
 * Everything is one draw call per effect.
 */
export class Atmosphere {
  readonly group = new Group();
  private sunAxis = uniform(new Vector3(0, 1, 0));
  private camPos = uniform(new Vector3());
  // Dust pool (CPU simulated).
  private dustPos: InstancedBufferAttribute | null = null;
  private dustData: InstancedBufferAttribute | null = null;
  private dustVel: Float32Array = new Float32Array(0);
  private dustAge: Float32Array = new Float32Array(0);
  private dustLife: Float32Array = new Float32Array(0);
  private dustNext = 0;
  /** True while a dust particle may be alive (the loop and the buffer uploads are skipped when it is not). */
  private dustBusy = false;
  /** Share of the full emission rate: a smaller pool (Medium, Low) gets fewer, not shorter-lived, puffs. */
  private dustRate = 1;
  private emitAcc = new Map<string, number>();
  private rng = new Rng(9001);

  constructor(track: Track, sunDir: Vector3, q: AtmosphereQuality, haze: Color = new Color(0.62, 0.66, 0.66)) {
    this.sunAxis.value.copy(sunDir).normalize();
    if (q.haze > 0) this.buildHaze(track, q.haze, haze);
    if (q.shafts > 0) this.buildShafts(track, q.shafts);
    if (q.dust > 0) this.buildDust(q.dust);
    if (q.leaves > 0) this.buildLeaves(q.leaves);
    if ((q.rain ?? 0) > 0) this.buildRain(q.rain!);
  }

  /** 0..1: how hard it rains (0 hides the rain). */
  private rainLevel = uniform(0);
  private rainMesh: InstancedMesh | null = null;
  /** Wet or damp: the tyres throw no dust. */
  private noDust = false;
  /** Debug (`?dust=0`): no tyre dust at all, to time what it costs (tools/perf.mjs --params=dust=0). */
  private dustOff = typeof location !== 'undefined' && new URLSearchParams(location.search).get('dust') === '0';

  /** The weather: rain 0..1 (wet), and no tyre dust on wet or damp ground. */
  setWeather(rainLevel: number, damp: boolean) {
    this.rainLevel.value = rainLevel;
    if (this.rainMesh) this.rainMesh.visible = rainLevel > 0;
    this.noDust = damp || rainLevel > 0;
  }

  /**
   * Rain: thin streaks in a box around the camera, moved on the GPU (no CPU cost). Each streak is a quad along the
   * fall direction (a little slant from the wind), turned around that axis toward the camera. The share of streaks
   * that show follows the rain level.
   */
  private buildRain(count: number) {
    const geo = new PlaneGeometry(1, 1, 1, 1);
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    const i = instanceIndex;
    const r1 = hash(i);
    const r2 = hash(i.add(7919));
    const r3 = hash(i.add(104729));
    const r4 = hash(i.add(15485863));
    const box = vec3(26, 14, 26);
    const half = box.mul(0.5);
    // Fall at 8 to 10 m/s with a light wind from one side.
    const fall = vec3(1.4, -9, 0.6);
    const speed = r4.mul(0.25).add(0.9);
    const start = vec3(r1, r2, r3).mul(box);
    const rel = start.add(fall.mul(time.mul(speed))).sub(this.camPos).add(half);
    const wrapped = vec3(fract(rel.x.div(box.x)), fract(rel.y.div(box.y)), fract(rel.z.div(box.z))).mul(box).sub(half);
    const centre = this.camPos.add(wrapped);
    const axis = normalize(fall);
    const toCam = normalize(cameraPosition.sub(centre));
    const side = normalize(cross(axis, toCam));
    const len = r4.mul(0.25).add(0.4);
    // The share of streaks that show: instances above the rain level are folded to nothing.
    const on = smoothstep(r1.mul(0.999), r1.mul(0.999).add(0.001), this.rainLevel);
    // A streak that is off has no size (no pixels). Far streaks are wider, so they stay about a pixel wide on a small
    // screen.
    const wide = float(0.01).add(length(cameraPosition.sub(centre)).mul(0.0022));
    m.positionNode = centre.add(axis.mul(positionLocal.y.mul(len).mul(on))).add(side.mul(positionLocal.x.mul(wide).mul(on)));
    const across = smoothstep(0.5, 0.0, abs(uv().x.sub(0.5)));
    const along = smoothstep(0.0, 0.3, uv().y).mul(smoothstep(1.0, 0.6, uv().y));
    // Streaks near the camera are blurred and faint; far ones are lost in the mist.
    const dist = length(cameraPosition.sub(centre));
    const fade = smoothstep(1.6, 4, dist).mul(smoothstep(13, 7, dist));
    m.colorNode = vec3(0.6, 0.64, 0.68);
    m.opacityNode = float(0.24).mul(across).mul(along).mul(fade).mul(r2.mul(0.5).add(0.5));
    m.mrtNode = mrt({ velocity: vec2(0, 0) });
    const mesh = new InstancedMesh(geo as BufferGeometry, m, count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 13;
    mesh.name = 'rain';
    mesh.visible = false;
    this.rainMesh = mesh;
    this.group.add(mesh);
  }

  setSun(dir: Vector3) {
    this.sunAxis.value.copy(dir).normalize();
  }

  /**
   * Shafts of sunlight that fall through gaps in the canopy onto the trail: long thin quads along the sun direction,
   * turned around their own axis toward the camera, added to the picture with a soft edge and faded near the camera.
   */
  private buildShafts(track: Track, density: number) {
    const rng = new Rng(track.seed ^ 0x5a1f7);
    const data: number[] = [];
    const L = 26;
    for (let s = 40; s < track.finishS; s += rng.range(14, 34) / density) {
      const hw = track.halfWidthAt(s);
      const d = rng.range(-hw - 3, hw + 3);
      const p = track.pointXZ(s, d);
      const y = track.heightSD(s, d, false, false);
      // Centre of the shaft: half its length up the sun direction from the ground hit point.
      data.push(p.x, y, p.z, rng.range(0.35, 1.4));
    }
    const n = data.length / 4;
    if (!n) return;
    const geo = new PlaneGeometry(1, 1, 1, 6);
    geo.translate(0, 0.5, 0);
    const inst = new InstancedBufferAttribute(new Float32Array(data), 4);
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false });
    const a = instancedBufferAttribute(inst, 'vec4') as unknown as Node<'vec4'>;
    const base = a.xyz;
    const width = a.w;
    const axis = this.sunAxis;
    const centre = base.add(axis.mul(L * 0.5));
    const toCam = normalize(cameraPosition.sub(centre));
    const side = normalize(cross(axis, toCam));
    // positionLocal: x across (-0.5..0.5), y along (0 at the ground .. 1 at the top).
    m.positionNode = base.add(axis.mul(positionLocal.y.mul(L))).add(side.mul(positionLocal.x.mul(width)));
    const edge = smoothstep(0.5, 0.0, abs(uv().x.sub(0.5)));
    const across = edge.mul(edge);
    const along = smoothstep(0.0, 0.25, uv().y).mul(smoothstep(1.0, 0.55, uv().y));
    const rnd = hash(instanceIndex);
    const flicker = sin(time.mul(0.6).add(rnd.mul(40))).mul(0.25).add(0.75);
    // Fade out close to the camera so a shaft never fills the screen.
    const dist = length(cameraPosition.sub(centre));
    const camFade = smoothstep(3, 9, dist).mul(smoothstep(70, 30, dist));
    const strength = float(0.07).mul(across).mul(along).mul(flicker).mul(camFade).mul(rnd.mul(0.6).add(0.4));
    m.colorNode = vec3(1.0, 0.82, 0.55).mul(strength);
    // Additive blending also adds to the velocity target of the motion blur (High): add nothing there.
    m.mrtNode = mrt({ velocity: vec2(0, 0) });
    const mesh = new InstancedMesh(geo as BufferGeometry, m, n);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    mesh.name = 'lightShafts';
    this.group.add(mesh);
  }

  /**
   * Haze between the trunks: large, faint, soft-edged sheets standing in the forest on both sides of the trail. Each
   * turns around its vertical axis toward the camera. Layered one behind the other they give the depth of a forest
   * with moist air (the scene fog alone is too even). They fade out near the camera and far away.
   */
  private buildHaze(track: Track, density: number, color: Color) {
    const rng = new Rng(track.seed ^ 0x4a2e);
    const data: number[] = [];
    for (let s = 20; s < track.length; s += rng.range(5, 10) / density) {
      const hw = track.halfWidthAt(s);
      const side = rng.chance(0.5) ? -1 : 1;
      const d = side * (hw + rng.range(7, 45));
      const p = track.pointXZ(s, d);
      if (track.isClearing(p.x, p.z) && rng.chance(0.7)) continue;
      const y = track.heightSD(s, d, false, false);
      // x, y (ground), z, width; the height is 0.45 of the width.
      data.push(p.x, y, p.z, rng.range(9, 18));
    }
    const n = data.length / 4;
    if (!n) return;
    const geo = new PlaneGeometry(1, 1, 1, 1);
    geo.translate(0, 0.5, 0);
    const inst = new InstancedBufferAttribute(new Float32Array(data), 4);
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    const a = instancedBufferAttribute(inst, 'vec4') as unknown as Node<'vec4'>;
    const base = a.xyz;
    const width = a.w;
    const toCam = normalize(vec3(cameraPosition.x.sub(base.x), 0, cameraPosition.z.sub(base.z)));
    const side = vec3(toCam.z, 0, toCam.x.negate());
    m.positionNode = base.add(side.mul(positionLocal.x.mul(width))).add(vec3(0, positionLocal.y.mul(width.mul(0.45)).sub(1), 0));
    const u = uv();
    const edge = smoothstep(0.0, 0.35, u.x).mul(smoothstep(1.0, 0.65, u.x)).mul(smoothstep(0.0, 0.25, u.y)).mul(smoothstep(1.0, 0.4, u.y));
    const rnd = hash(instanceIndex);
    const dist = length(cameraPosition.sub(base));
    // Not near the camera: the sheets fade in from 14 m and are strongest at 35 to 90 m, where the trunk layers recede.
    const camFade = smoothstep(14, 38, dist).mul(smoothstep(170, 105, dist));
    // The air under the canopy is lit far less than the open sky: the haze has a fraction of the fog colour.
    // Warm green, not grey, and thin enough to leave the mid-ground clear: the haze only layers the distance.
    m.colorNode = vec3(color.r * 0.98, color.g * 1.04, color.b * 0.82).mul(0.3);
    m.opacityNode = float(0.4).mul(edge).mul(camFade).mul(rnd.mul(0.6).add(0.4));
    m.mrtNode = mrt({ velocity: cameraVelocity() });
    const mesh = new InstancedMesh(geo as BufferGeometry, m, n);
    mesh.frustumCulled = false;
    mesh.renderOrder = 9;
    mesh.name = 'haze';
    this.group.add(mesh);
  }

  /** Tyre dust: soft brown puffs behind the wheels, simulated on the CPU (a small pool). */
  private buildDust(count: number) {
    this.dustRate = Math.min(1, count / 200);
    this.dustPos = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.dustPos.setUsage(DynamicDrawUsage);
    // x: opacity, y: size.
    this.dustData = new InstancedBufferAttribute(new Float32Array(count * 2), 2);
    this.dustData.setUsage(DynamicDrawUsage);
    this.dustVel = new Float32Array(count * 3);
    this.dustAge = new Float32Array(count).fill(1e9);
    this.dustLife = new Float32Array(count).fill(1);
    const m = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const d = instancedDynamicBufferAttribute(this.dustData, 'vec2') as unknown as Node<'vec2'>;
    m.positionNode = instancedDynamicBufferAttribute(this.dustPos, 'vec3') as unknown as Node<'vec3'>;
    m.scaleNode = vec2(d.y, d.y);
    m.rotationNode = hash(instanceIndex).mul(6.28);
    const r = length(uv().sub(0.5)).mul(2);
    const soft = smoothstep(1.0, 0.15, r);
    m.colorNode = vec3(0.42, 0.34, 0.26);
    m.opacityNode = soft.mul(d.x);
    const sp = new Sprite(m);
    sp.count = count;
    sp.frustumCulled = false;
    sp.renderOrder = 11;
    sp.name = 'dust';
    this.group.add(sp);
  }

  /** Falling leaves and bits of debris in a box around the camera, moved on the GPU (no CPU cost). */
  private buildLeaves(count: number) {
    const m = new SpriteNodeMaterial({ transparent: false, alphaTest: 0.5 });
    const i = instanceIndex;
    const r1 = hash(i);
    const r2 = hash(i.add(7919));
    const r3 = hash(i.add(104729));
    const box = vec3(36, 16, 36);
    const half = box.mul(0.5);
    const t = time;
    // Slow fall with a side-to-side flutter, wrapped into the box around the camera.
    const drift = vec3(sin(t.mul(r1.mul(1.5).add(0.8)).add(r2.mul(6.28))).mul(0.6), t.mul(r3.mul(0.5).add(0.35)).negate(), cos(t.mul(r2.mul(1.2).add(0.6))).mul(0.5));
    const start = vec3(r1, r2, r3).mul(box);
    const rel = start.add(drift).sub(this.camPos).add(half);
    const wrapped = vec3(fract(rel.x.div(box.x)), fract(rel.y.div(box.y)), fract(rel.z.div(box.z))).mul(box).sub(half);
    m.positionNode = this.camPos.add(wrapped);
    const size = r1.mul(0.035).add(0.035);
    // A leaf turning over: the sprite gets thin on one axis.
    const turn = abs(sin(t.mul(r2.mul(3).add(1.5)).add(r1.mul(9))));
    m.scaleNode = vec2(size, size.mul(turn.mul(0.8).add(0.2)));
    m.rotationNode = t.mul(r3.sub(0.5).mul(4)).add(r1.mul(6.28));
    const e = length(uv().sub(0.5).mul(vec2(1.0, 1.6))).mul(2);
    m.opacityNode = smoothstep(1.0, 0.85, e);
    m.colorNode = mix(vec3(0.32, 0.2, 0.08), vec3(0.55, 0.42, 0.14), r2);
    const sp = new Sprite(m);
    sp.count = count;
    sp.frustumCulled = false;
    sp.name = 'leaves';
    this.group.add(sp);
  }

  /** Per frame: the camera box for the leaves, dust emission from the riders near the camera and the dust motion. */
  update(camera: Camera, riders: { id: string; pose: RiderPose }[], dt: number) {
    this.camPos.value.copy(camera.position);
    if (!this.dustPos || !this.dustData) return;
    const cam = camera.position;
    for (const r of riders) {
      const p = r.pose;
      const dx = p.x - cam.x;
      const dz = p.z - cam.z;
      if (this.noDust || this.dustOff || dx * dx + dz * dz > 60 * 60 || !p.grounded || p.crash > 0 || p.speed < 4) continue;
      // More dust with speed; the rear wheel throws it back, a little goes up and to the sides.
      const rate = Math.min(60, (p.speed - 3) * 2.2) * this.dustRate;
      let acc = (this.emitAcc.get(r.id) ?? 0) + rate * dt;
      const fx = Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      while (acc >= 1) {
        acc -= 1;
        const back = this.rng.range(0.35, 0.9);
        const side = this.rng.range(-0.35, 0.35);
        this.spawn(
          p.x - fx * back - fz * side,
          p.y + 0.05,
          p.z - fz * back + fx * side,
          -fx * p.speed * 0.12 + this.rng.range(-0.6, 0.6),
          this.rng.range(0.3, 1.1),
          -fz * p.speed * 0.12 + this.rng.range(-0.6, 0.6),
          this.rng.range(0.7, 1.9),
        );
      }
      this.emitAcc.set(r.id, acc);
    }
    // No particle alive and none new: nothing to move, nothing to upload.
    if (!this.dustBusy) return;
    const pos = this.dustPos.array as Float32Array;
    const dat = this.dustData.array as Float32Array;
    const n = this.dustAge.length;
    let alive = 0;
    for (let i = 0; i < n; i++) {
      const age = (this.dustAge[i] += dt);
      const life = this.dustLife[i];
      if (age >= life) {
        dat[i * 2] = 0;
        dat[i * 2 + 1] = 0;
        continue;
      }
      alive++;
      const v = this.dustVel;
      const drag = Math.exp(-2.2 * dt);
      v[i * 3] *= drag;
      v[i * 3 + 1] = v[i * 3 + 1] * drag + 0.15 * dt;
      v[i * 3 + 2] *= drag;
      pos[i * 3] += v[i * 3] * dt;
      pos[i * 3 + 1] += v[i * 3 + 1] * dt;
      pos[i * 3 + 2] += v[i * 3 + 2] * dt;
      const u = age / life;
      const k = 0.7 + 0.6 * ((i * 0.618) % 1);
      dat[i * 2] = 0.15 * Math.min(1, u * 5) * (1 - u) * (1 - u);
      dat[i * 2 + 1] = (0.15 + 0.95 * Math.sqrt(u)) * k;
    }
    this.dustPos.needsUpdate = true;
    this.dustData.needsUpdate = true;
    // The pass that empties the last particles is uploaded; the next one is skipped.
    if (alive === 0) this.dustBusy = false;
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number) {
    const i = this.dustNext;
    this.dustNext = (i + 1) % this.dustAge.length;
    const pos = this.dustPos!.array as Float32Array;
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
    this.dustVel[i * 3] = vx;
    this.dustVel[i * 3 + 1] = vy;
    this.dustVel[i * 3 + 2] = vz;
    this.dustAge[i] = 0;
    this.dustLife[i] = life;
    this.dustBusy = true;
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as InstancedMesh;
      // Sprites share one geometry inside three.js: keep it.
      if (m.geometry && !(o as Sprite).isSprite) m.geometry.dispose();
      const mat = (m as unknown as { material?: { dispose(): void } }).material;
      mat?.dispose();
    });
    this.group.removeFromParent();
  }
}
