import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  SphereGeometry,
  Quaternion,
  Vector3,
  type Material,
} from 'three/webgpu';
import { attribute, cameraPosition, float, fract, hash, instanceIndex, mix, mx_noise_float, normalWorld, output, positionWorld, smoothstep as smoothstepNode, step, uv, vec2, vec3, vec4 } from 'three/tsl';
import { COLLISION_REACH, TRACK_STEP, type Track } from '../track/track';
import type { AssetLibrary } from '../assets/library';
import type { ScatterGroup } from '../assets/manifest';
import { bannerTexture } from '../assets/procedural';
import type { InstancePart } from '../assets/models';
import { clamp, smoothstep } from '../util/math';
import { fbm2, noise2 } from '../util/noise';
import { Rng } from '../util/rng';
import { registerCutout, rootMaterial, splatMaterial, surfaceMaterial, surfaceTexture } from './materials';
import { Forest, type Impostor } from './forest';
import { raceCourse } from '../race/course';
import { inZone, venueZones } from './venueLayout';
import { GrassField } from './grass';

/** World detail that depends on the quality setting. */
export interface WorldQuality {
  /** Second rotated texture sample per terrain layer. */
  antiTile: boolean;
  /** Grass clumps per square metre near the trail (0 = no grass). */
  grassDensity: number;
  grassDistance: number;
  /** Tree level-of-detail switch distances (the impostor is used after the last one). */
  treeLod: [number, number, number];
  /** Number of tree levels that cast shadows. */
  treeShadowLods: number;
  /** Multiplier for the decorative forest beyond the reset distance. */
  forestDensity: number;
  /** Small props (ferns, branches) are hidden beyond this distance. */
  propDistance: number;
  /** Multiplier for the undergrowth (ferns, branches, logs) near the trail. */
  undergrowth: number;
  /** 0..1: extra trees close to the trail that close the canopy over it. */
  canopy: number;
  /** 0..1: small litter (twigs, leaves, cones, needles) along the trail edge. */
  clutter: number;
}

/** Trees farther than this from the centre line are decoration (no collision). */
const DECOR_MIN_D = COLLISION_REACH + 4;
/** The corridor mesh: bench lanes (fractions of the half width) and lanes outside the bench edge (metres). */
const BENCH_LANES = 16;
const INNER_E = [0.12, 0.3, 0.55, 0.85, 1.2, 1.7, 2.4];
const OUTER_E = [2.4, 3.2, 4.2, 5.5, 7, 9, 11.5, 14.5, 18];
/** Row spacing along the trail of the bench mesh (the outer hillside uses every second row). */
const ROW = 0.45;
const CHUNK = 60;
/** Tree species with branches down to the ground: kept back from the trail edge. */
const LOW_CROWN = new Set(['conifer_sereib']);

type Placement = { x: number; y: number; z: number; scale: number; rot: number; variant: number; tilt?: number; sy?: number; roll?: number };

interface PropChunk {
  meshes: InstancedMesh[];
  x: number;
  z: number;
  far: number;
}

/** Builds all static meshes for a track. Call dispose() before building another. */
export class World {
  readonly group = new Group();
  stats = { terrainVerts: 0, corridorVerts: 0, trees: 0, rocks: 0, stones: 0, roots: 0, props: 0, decals: 0, grass: 0, drawables: 0, buildMs: 0 };
  private forest: Forest;
  private grass: GrassField;
  private props: PropChunk[] = [];
  /** With the venue dressing: the fence posts (ground height y) and the tape spans, drawn by the Venue instead of the code-made tape. */
  tapePlan: { stakes: { x: number; y: number; z: number; yaw: number }[]; spans: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[] } | null = null;
  private terrainMat!: Material;
  // Terrain grid, kept for height and weight lookups.
  private gRows = 0;
  private gCols = 0;
  private gZ0 = 0;
  private gStep = 3;
  private gOffsets: number[] = [];
  private gRowX = new Float32Array(0);
  private gPos = new Float32Array(0);
  private gGrass = new Float32Array(0);
  private gForest = new Float32Array(0);
  /** Trees: x, z, y (NaN: from the terrain), scale, rotation, kind (0 near, 1 far decoration, 2 at the trail edge, 3 canopy). */
  private fallbackBuilt = false;
  private treeXZ: number[] = [];
  private forestCells = new Map<number, number>();

  constructor(
    private track: Track,
    private assets: AssetLibrary,
    private quality: WorldQuality,
    impostors: (Impostor | null)[],
  ) {
    const t0 = performance.now();
    this.forest = new Forest(assets.trees(), impostors, { distances: quality.treeLod, shadowLods: quality.treeShadowLods });
    this.grass = new GrassField(quality.grassDistance);
    this.planTrees();
    this.buildTerrain();
    this.buildCorridor();
    this.placeTrees();
    this.buildKickers();
    this.buildBridges();
    this.buildRoads();
    this.buildForkSigns();
    this.buildTape(!!assets.venue().dressing);
    this.buildGates();
    this.buildRocks();
    this.buildStones();
    this.buildRoots();
    this.buildProps();
    this.buildGrass();
    this.buildLitter();
    this.buildBackdrop();
    this.group.add(this.forest.group, this.grass.group);
    this.group.traverse((o) => {
      if ((o as Mesh).isMesh) this.stats.drawables++;
    });
    this.stats.trees = this.forest.count;
    this.stats.grass = this.grass.total;
    this.stats.buildMs = Math.round(performance.now() - t0);
  }

  /** Per-frame work: tree levels of detail and near-camera chunks. */
  update(camera: Camera) {
    this.forest.update(camera);
    const cam = camera.position;
    this.grass.update(cam);
    for (const c of this.props) {
      const dx = c.x - cam.x;
      const dz = c.z - cam.z;
      const vis = dx * dx + dz * dz < c.far * c.far;
      for (const m of c.meshes) m.visible = vis;
    }
  }

  // ------------------------------------------------------------------ heights

  private xAtZ(z: number): { x: number; i: number } {
    const tr = this.track;
    const { pz, px, n } = tr;
    if (z >= pz[0]) return { x: px[0], i: 0 };
    if (z <= pz[n - 1]) return { x: px[n - 1], i: n - 1 };
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (pz[m] > z) lo = m;
      else hi = m;
    }
    const t = (z - pz[lo]) / (pz[hi] - pz[lo]);
    return { x: px[lo] + (px[hi] - px[lo]) * t, i: lo };
  }

  /** Bilinear lookup in a per-vertex terrain array (stride 1) or the position array (stride 3, component 1). */
  private sampleGrid(arr: Float32Array, stride: number, comp: number, x: number, z: number): number {
    const fr = clamp((this.gZ0 - z) / this.gStep, 0, this.gRows - 1.001);
    const r = Math.floor(fr);
    const t = fr - r;
    const row = (ri: number) => {
      const off = x - this.gRowX[ri];
      const o = this.gOffsets;
      let lo = 0;
      let hi = o.length - 1;
      if (off <= o[0]) return arr[(ri * this.gCols) * stride + comp];
      if (off >= o[hi]) return arr[(ri * this.gCols + hi) * stride + comp];
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (o[m] > off) hi = m;
        else lo = m;
      }
      const u = (off - o[lo]) / (o[hi] - o[lo]);
      const a = arr[(ri * this.gCols + lo) * stride + comp];
      const b = arr[(ri * this.gCols + hi) * stride + comp];
      return a + (b - a) * u;
    };
    const a = row(r);
    const b = row(r + 1);
    return a + (b - a) * t;
  }

  /** Height of the rendered terrain grid at (x, z). Inside the trail corridor the grid is sunk; use groundY there. */
  heightAt(x: number, z: number): number {
    return this.sampleGrid(this.gPos, 3, 1, x, z);
  }

  /** Height of the corridor mesh at track coordinates: the physics surface with dirt kickers and ruts, without roots and stones. */
  private meshY(s: number, d: number): number {
    const tr = this.track;
    let h = tr.heightSD(s, d, false, false);
    if (Math.abs(d) <= tr.halfWidthAt(s)) h += tr.kickerHeight(s, d, true);
    return h + tr.groundDetail(s, d);
  }

  /** Visible ground height at track coordinates (s, d): the corridor mesh near the trail, the terrain grid beyond it. */
  groundSD(s: number, d: number): number {
    const tr = this.track;
    if (Math.abs(d) < tr.halfWidthAt(s) + OUTER_E[OUTER_E.length - 1] - 1.5) return this.meshY(s, d);
    const p = tr.pointXZ(s, d);
    return this.heightAt(p.x, p.z);
  }

  /** Visible ground height at world (x, z). */
  private groundY(x: number, z: number): number {
    const tr = this.track;
    const nr = tr.nearestScan(x, z, this.xAtZ(z).i, 120);
    if (Math.abs(nr.d) < tr.halfWidthAt(nr.s) + OUTER_E[OUTER_E.length - 1] - 1.5) return this.meshY(nr.s, nr.d);
    return this.heightAt(x, z);
  }

  private cellKey(x: number, z: number) {
    return (Math.floor(x / 10) + 4096) * 8192 + (Math.floor(z / 10) + 4096);
  }

  /** Tree positions (collision trees from the track plus a decorative forest farther out), before heights exist. */
  private planTrees() {
    const tr = this.track;
    for (const o of tr.obstacles) {
      if (o.kind !== 'tree') continue;
      const nr = tr.nearestScan(o.x, o.z, this.xAtZ(o.z).i, 120);
      const edge = Math.abs(nr.d) - tr.halfWidthAt(nr.s) < 5.5;
      this.treeXZ.push(o.x, o.z, o.y, o.scale, o.rot, edge ? 2 : 0);
    }
    const rng = new Rng(tr.seed ^ 0x7ee5);
    const per = this.quality.forestDensity;
    for (let s = 0; s < tr.length; s += 4) {
      const i = Math.floor(s / TRACK_STEP);
      for (const side of [-1, 1]) {
        const count = Math.floor(rng.next() * 5 * per);
        for (let k = 0; k < count; k++) {
          const d = side * (DECOR_MIN_D + Math.pow(rng.next(), 1.25) * 300);
          const p = tr.pointXZ(s + rng.range(-2, 2), d);
          // Clearings: open slopes where the forest noise is low.
          if (tr.isClearing(p.x, p.z)) continue;
          const nr = tr.nearestScan(p.x, p.z, i, 200);
          if (Math.abs(nr.d) < DECOR_MIN_D) continue;
          this.treeXZ.push(p.x, p.z, NaN, rng.range(0.7, 1.35), rng.range(0, 6.28), 1);
        }
      }
    }
    this.planCanopy();
    this.clearVenueTrees();
    for (let t = 0; t < this.treeXZ.length; t += 6) {
      const key = this.cellKey(this.treeXZ[t], this.treeXZ[t + 1]);
      this.forestCells.set(key, (this.forestCells.get(key) ?? 0) + 1);
    }
  }

  /**
   * Canopy trees: tall decorative trees 4 to 16 m from the trail edge (outside the tape, the props and the riding
   * corridor), so the crowns close over the trail and the sun reaches it only in patches. In clearings the trail
   * stays open. They have no collision (the collision trees come from the track and are unchanged).
   */
  private planCanopy() {
    const tr = this.track;
    const k = this.quality.canopy;
    // ?canopy=0 leaves the canopy trees out (for comparisons).
    if (k <= 0 || new URLSearchParams(location.search).get("canopy") === "0") return;
    const rng = new Rng(tr.seed ^ 0xca70);
    const gates = [tr.startS + 6, ...tr.checkpoints, tr.finishS];
    for (let s = 30; s < tr.length - 10; s += 4) {
      const hw = tr.halfWidthAt(s);
      const i = Math.floor(s / TRACK_STEP);
      for (const side of [-1, 1]) {
        // Stretches of closed canopy and gaps where the sun comes through (noise along the trail, per side).
        const gap = smoothstep(-0.25, 0.35, noise2(s / 45, side * 3.1, tr.seed + 61));
        if (!rng.chance(0.6 * k * gap)) continue;
        const e = 4 + Math.pow(rng.next(), 1.3) * 12;
        const p = tr.pointXZ(s + rng.range(-1, 1), side * (hw + e));
        if (gates.some((g) => Math.abs(g - s) < 10)) continue;
        // A few trees still stand in the clearings.
        if (tr.isClearing(p.x, p.z) && !rng.chance(0.15)) continue;
        // Corners: the offset point can fold back toward the trail.
        const nr = tr.nearestScan(p.x, p.z, i, 140);
        if (Math.abs(nr.d) < tr.halfWidthAt(nr.s) + 3.6) continue;
        this.treeXZ.push(p.x, p.z, NaN, rng.range(0.95, 1.45), rng.range(0, 6.28), 3);
      }
    }
  }

  /** 0..1: how closed the canopy is over a ground point (from the tree count around it), 0 in clearings. */
  private canopyAt(x: number, z: number): number {
    if (this.track.isClearing(x, z)) return 0;
    return smoothstep(0.4, 2.2, this.forestDensityAt(x, z));
  }

  /**
   * The venue start and finish arena stand in the forest: the decorative trees (far forest and canopy, no collision) in their
   * footprint are left out. The collision trees of the track stay (they are part of the physics) and the track already keeps
   * them 22 m from the gates.
   */
  private clearVenueTrees() {
    const v = this.assets.venue();
    if (!v.start && !v.finish) return;
    const tr = this.track;
    const spots = [
      v.finish ? { s: tr.finishS, back: 14, front: 26, side: 17 } : null,
      v.start ? { s: tr.startS, back: 14, front: 20, side: 9 } : null,
    ].filter((x): x is { s: number; back: number; front: number; side: number } => !!x);
    const pts = spots.map((sp) => tr.pointXZ(sp.s, 0));
    const t = this.treeXZ;
    const out: number[] = [];
    for (let i = 0; i < t.length; i += 6) {
      const kind = t[i + 5];
      let drop = false;
      if (kind === 1 || kind === 3) {
        for (let k = 0; k < spots.length && !drop; k++) {
          if (Math.hypot(t[i] - pts[k].x, t[i + 1] - pts[k].z) > 60) continue;
          const nr = tr.nearestScan(t[i], t[i + 1], this.xAtZ(t[i + 1]).i, 120);
          const rel = nr.s - spots[k].s;
          drop = rel > -spots[k].back && rel < spots[k].front && Math.abs(nr.d) < spots[k].side;
        }
      }
      if (!drop) out.push(t[i], t[i + 1], t[i + 2], t[i + 3], t[i + 4], t[i + 5]);
    }
    this.treeXZ = out;
  }

  /** Tree positions in 4 m cells (built on first use), for blockedAt. */
  private treeGrid: Map<number, number[]> | null = null;

  /** True when a tree trunk or a collision obstacle stands within `r` metres of the world point (the venue keeps its crowd clear of them). */
  blockedAt(x: number, z: number, r: number): boolean {
    if (!this.treeGrid) {
      const g = new Map<number, number[]>();
      const t = this.treeXZ;
      for (let i = 0; i < t.length; i += 6) {
        const key = Math.floor(t[i] / 4) * 65536 + Math.floor(t[i + 1] / 4);
        const list = g.get(key);
        if (list) list.push(i);
        else g.set(key, [i]);
      }
      this.treeGrid = g;
    }
    const cx = Math.floor(x / 4);
    const cz = Math.floor(z / 4);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.treeGrid.get((cx + dx) * 65536 + (cz + dz));
        if (!list) continue;
        for (const i of list) {
          // A trunk is about 0.3 m wide per metre of tree scale; the crown does not matter for standing room.
          if (Math.hypot(this.treeXZ[i] - x, this.treeXZ[i + 1] - z) < r + 0.3 * Math.min(this.treeXZ[i + 3], 1.4)) return true;
        }
      }
    for (const o of this.track.obstacles) if (Math.hypot(o.x - x, o.z - z) < r + (o.r ?? 0.4)) return true;
    return false;
  }

  /** Trees per 10 m cell around (x, z), smoothed over the neighbours. */
  private forestDensityAt(x: number, z: number): number {
    let n = 0;
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) n += (this.forestCells.get(this.cellKey(x + dx * 10, z + dz * 10)) ?? 0) * (dx === 0 && dz === 0 ? 1 : 0.5);
    return n / 5;
  }

  /**
   * Terrain splat weights [dirt, forest floor, grass, rock, mud] for a ground point. Forest floor (leaf litter)
   * under the trees and near the trail; grass only in clearings and open slopes; rock on steep ground.
   */
  private groundWeights(x: number, z: number, ny: number, concave: number, ad: number, hw: number, out: number[]) {
    const tr = this.track;
    const n1 = fbm2(x * 0.03, z * 0.03, tr.seed + 5, 3);
    const n2 = fbm2(x * 0.11, z * 0.11, tr.seed + 9, 2);
    out[0] = 0;
    out[1] = 0;
    out[2] = 1;
    out[3] = 0;
    out[4] = 0;
    const layer = (i: number, k: number) => {
      if (k <= 0) return;
      for (let j = 0; j < 5; j++) out[j] *= 1 - k;
      out[i] += k;
    };
    const fd = this.forestDensityAt(x, z);
    let forest = clamp(smoothstep(0.2, 1.2, fd) + n1 * 0.35, 0, 1);
    if (!tr.isClearing(x, z)) forest = Math.max(forest, 1 - smoothstep(30, 55, ad - hw));
    layer(1, forest);
    // Bare soil patches in the forest, and patches of moss and grass where light comes through.
    layer(0, smoothstep(0.35, 0.7, n2) * forest * 0.35);
    layer(2, smoothstep(0.05, 0.45, fbm2(x * 0.045, z * 0.045, tr.seed + 13, 2)) * forest * 0.55);
    const mud = clamp(smoothstep(0.08, 0.35, concave) * smoothstep(0.86, 0.95, ny), 0, 1);
    layer(4, mud);
    const rock = clamp(1 - smoothstep(0.62, 0.8, ny + n2 * 0.06), 0, 1);
    layer(3, rock);
  }

  // ------------------------------------------------------------------ terrain

  private buildTerrain() {
    const tr = this.track;
    const z0 = tr.pz[0] + 90;
    const z1 = tr.pz[tr.n - 1] - 260;
    const rowStep = 3;
    const rows = Math.ceil((z0 - z1) / rowStep) + 1;
    // Dense columns near the course, coarse ones out to the valley walls.
    const cols: number[] = [];
    for (let c = -50; c <= 50; c++) cols.push(c * 3.4);
    const outer = [200, 240, 300, 380, 480, 620, 800, 1050];
    const offsets = [...outer.map((o) => -o).reverse(), ...cols, ...outer];
    const nc = offsets.length;
    const count = rows * nc;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const trailD = new Float32Array(count);
    const hwArr = new Float32Array(count);
    const rowX = new Float32Array(rows);
    const edgeOut = OUTER_E[OUTER_E.length - 1];
    let hint = 0;
    for (let r = 0; r < rows; r++) {
      const z = z0 - r * rowStep;
      const { x: cx, i: ci } = this.xAtZ(z);
      rowX[r] = cx;
      for (let c = 0; c < nc; c++) {
        const off = offsets[c];
        const x = cx + off;
        const far = Math.abs(off) > 180;
        const nr = far ? tr.nearestScan(x, z, ci, 420) : tr.nearestScan(x, z, c === 0 ? ci : hint, 150);
        if (!far) hint = nr.idx;
        const sf = tr.heightFrom(x, z, nr, false, false);
        const ad = Math.abs(nr.d);
        // Under the corridor mesh the grid is sunk so it never shows through.
        const sink = 1.6 * (1 - smoothstep(sf.halfWidth + edgeOut - 4.5, sf.halfWidth + edgeOut - 0.6, ad));
        const k = r * nc + c;
        pos[k * 3] = x;
        pos[k * 3 + 1] = sf.h - sink;
        pos[k * 3 + 2] = z;
        uv[k * 2] = x;
        uv[k * 2 + 1] = z;
        trailD[k] = ad;
        hwArr[k] = sf.halfWidth;
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < nc - 1; c++) {
        const a = r * nc + c;
        const b = a + 1;
        const d = a + nc;
        const e = d + 1;
        idx.push(a, b, d, b, e, d);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nrm = g.attributes.normal;

    const wA = new Float32Array(count * 4);
    const wB = new Float32Array(count);
    const grassW = new Float32Array(count);
    const forestW = new Float32Array(count);
    const shadeW = new Float32Array(count);
    const w = [0, 0, 0, 0, 0];
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < nc; c++) {
        const k = r * nc + c;
        const x = pos[k * 3];
        const z = pos[k * 3 + 2];
        const y = pos[k * 3 + 1];
        // Low spots: lower than the average of the neighbours (only in the dense band, where spacing is even).
        let concave = 0;
        if (c > 8 && c < nc - 9 && r > 0 && r < rows - 1) {
          const avg = (pos[(k - 1) * 3 + 1] + pos[(k + 1) * 3 + 1] + pos[(k - nc) * 3 + 1] + pos[(k + nc) * 3 + 1]) / 4;
          concave = avg - y;
        }
        this.groundWeights(x, z, nrm.getY(k), concave, trailD[k], hwArr[k], w);
        wA[k * 4] = w[0];
        wA[k * 4 + 1] = w[1];
        wA[k * 4 + 2] = w[2];
        wA[k * 4 + 3] = w[3];
        wB[k] = w[4];
        grassW[k] = w[2];
        forestW[k] = w[1];
        shadeW[k] = this.canopyAt(x, z);
      }
    g.setAttribute('splatA', new BufferAttribute(wA, 4));
    g.setAttribute('splatB', new BufferAttribute(wB, 1));
    g.setAttribute('canopy', new BufferAttribute(shadeW, 1));
    g.computeBoundingSphere();
    this.terrainMat = this.terrainMaterial();
    const m = new Mesh(g, this.terrainMat);
    m.receiveShadow = true;
    m.name = 'terrain';
    this.group.add(m);
    this.stats.terrainVerts = count;
    this.gRows = rows;
    this.gCols = nc;
    this.gZ0 = z0;
    this.gStep = rowStep;
    this.gOffsets = offsets;
    this.gRowX = rowX;
    this.gPos = pos;
    this.gGrass = grassW;
    this.gForest = forestW;
  }

  private terrainMaterial(): Material {
    const a = this.assets;
    return splatMaterial(
      [
        { set: a.surface('dirt'), height: 1.4, tint: new Color(0.7, 0.64, 0.58), sat: 0.7, damp: 1 },
        { set: a.surface('forest'), height: 1.0, tint: new Color(0.66, 0.64, 0.58), sat: 0.55, damp: 0.6 },
        { set: a.surface('grass'), height: 0.9, tint: new Color(0.72, 0.84, 0.6), damp: 0.3 },
        { set: a.surface('rock'), height: 1.6, rock: true, damp: 0.7 },
        { set: a.surface('mud'), height: 0.6, wet: 0.5, damp: 0.8 },
      ],
      { antiTile: this.quality.antiTile, weightsA: 'splatA', weightB: 'splatB', canopy: attribute('canopy', 'float'), floor: [1] },
    );
  }

  // ------------------------------------------------------------------ trail corridor

  /**
   * The trail and the hillside next to it, in chunks along the course. The bench part (packed dirt, ruts, braking
   * bumps, dirt kickers, cut bank, spoil lip and berm walls) has fine rows and its own material; the hillside part
   * uses the terrain material and blends into the terrain grid.
   */
  private buildCorridor() {
    const tr = this.track;
    const a = this.assets;
    // At most 6 surface sets: with the shadow map and the sky map that is 14 sampled textures (WebGPU allows 16).
    // The packed tread is the photogrammetry tile of a real trail (ruts, braking bumps, embedded stones), mapped along
    // the trail and laid over the fine Poly Haven dirt; the rock gardens use the scanned rock slab. Without the scan
    // files the procedural fallback keeps the old CC0 layers.
    const tread = a.surface('tread');
    const slab = a.surface('slab');
    const trailFrame = { uv: 'trailUV', frame: 'trailFrame' };
    const trailMat = splatMaterial(
      [
        tread.real
          ? { set: tread, detail: a.surface('dirt'), trail: trailFrame, height: 1.5, tint: new Color(0.74, 0.71, 0.68), sat: 0.6, damp: 1 }
          : { set: a.surface('dirt'), height: 1.2, tint: new Color(0.66, 0.56, 0.47), sat: 0.8, damp: 1 },
        { set: a.surface('mud'), height: 0.7, wet: 0.35, tint: new Color(0.72, 0.66, 0.6), sat: 0.75, damp: 0.9 },
        { set: a.surface('leaves'), height: 1.1, tint: new Color(0.8, 0.74, 0.66), sat: 0.7, damp: 0.6 },
        { set: a.surface('forest'), height: 1.0, tint: new Color(0.66, 0.64, 0.58), sat: 0.55, damp: 0.6 },
        slab.real
          ? { set: slab, height: 1.8, tint: new Color(0.78, 0.7, 0.62), sat: 0.5, rock: true, damp: 0.8 }
          : { set: a.surface('trail'), height: 1.6, tint: new Color(0.82, 0.76, 0.7), rock: true, damp: 0.8 },
      ],
      {
        antiTile: this.quality.antiTile,
        weightsA: 'splatA',
        weightB: 'splatB',
        // WebGPU allows 8 vertex buffers: the canopy and the wear ride in the trail UV attribute.
        canopy: attribute('trailUV', 'vec4').w,
        wear: attribute('trailUV', 'vec4').z,
        floor: [2, 3],
        puddles: { along: attribute('trailUV', 'vec4').x, across: attribute('trailUV', 'vec4').y },
      },
    );
    // Lanes of the bench mesh, left to right: f is the side (or the bench fraction when e is 0), e the metres outside.
    const inner: { f: number; e: number }[] = [];
    for (let k = INNER_E.length - 1; k >= 0; k--) inner.push({ f: -1, e: INNER_E[k] });
    for (let k = 0; k <= BENCH_LANES; k++) inner.push({ f: -1 + (2 * k) / BENCH_LANES, e: 0 });
    for (const e of INNER_E) inner.push({ f: 1, e });
    const outer: { f: number; e: number }[] = [];
    for (let k = OUTER_E.length - 1; k >= 0; k--) outer.push({ f: -1, e: OUTER_E[k] });
    for (const e of OUTER_E) outer.push({ f: 1, e });
    const gardenAt = (s: number) => {
      let g = 0;
      for (const r of tr.rockGardens) g = Math.max(g, smoothstep(r.s0 - 4, r.s0 + 1, s) * (1 - smoothstep(r.s1 - 1, r.s1 + 4, s)));
      return g;
    };
    const total = tr.length;
    for (let c0 = 0; c0 < total; c0 += CHUNK) {
      const c1 = Math.min(total, c0 + CHUNK);
      const rowsIn = Math.round((c1 - c0) / ROW) + 1;
      this.stats.corridorVerts += this.corridorChunk(c0, c1, rowsIn, inner, true, trailMat, gardenAt);
      this.stats.corridorVerts += this.corridorChunk(c0, c1, Math.ceil((rowsIn - 1) / 2) + 1, outer, false, this.terrainMat, gardenAt);
    }
  }

  private corridorChunk(
    c0: number,
    c1: number,
    rows: number,
    lanes: { f: number; e: number }[],
    bench: boolean,
    mat: Material,
    gardenAt: (s: number) => number,
  ): number {
    const tr = this.track;
    const nl = lanes.length;
    const count = rows * nl;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const sArr = new Float32Array(count);
    const dArr = new Float32Array(count);
    const p = { x: 0, z: 0 };
    for (let r = 0; r < rows; r++) {
      const s = c0 + ((c1 - c0) * r) / (rows - 1);
      const hw = tr.halfWidthAt(s);
      for (let l = 0; l < nl; l++) {
        const L = lanes[l];
        const d = L.e === 0 ? L.f * hw : Math.sign(L.f) * (hw + L.e);
        tr.pointXZ(s, d, p);
        let y = this.meshY(s, d);
        // The hillside strip tucks under the bench strip and under the terrain grid at its ends.
        if (!bench && (L.e === OUTER_E[0] || L.e === OUTER_E[OUTER_E.length - 1])) y -= L.e === OUTER_E[0] ? 0.03 : 0.12;
        const k = r * nl + l;
        pos[k * 3] = p.x;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = p.z;
        uv[k * 2] = p.x;
        uv[k * 2 + 1] = p.z;
        sArr[k] = s;
        dArr[k] = d;
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let l = 0; l < nl - 1; l++) {
        // The hillside strip has a gap over the bench (between the two sides).
        if (!bench && l === OUTER_E.length - 1) continue;
        const a = r * nl + l;
        const b = a + 1;
        const c = a + nl;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nrm = g.attributes.normal;
    const wA = new Float32Array(count * 4);
    const wB = new Float32Array(count);
    const shade = new Float32Array(count);
    // (s, d from the riding line, wear, canopy) for the bench; the hillside strip has its own canopy attribute.
    const tUV = new Float32Array(count * 4);
    const tFrame = new Float32Array(count * 4);
    const fp0 = { x: 0, z: 0 };
    const fp1 = { x: 0, z: 0 };
    const w = [0, 0, 0, 0, 0];
    const tr2 = this.track;
    for (let k = 0; k < count; k++) {
      const s = sArr[k];
      const d = dArr[k];
      const x = pos[k * 3];
      const z = pos[k * 3 + 2];
      const ny = nrm.getY(k);
      const hw = tr2.halfWidthAt(s);
      const ad = Math.abs(d);
      shade[k] = this.canopyAt(x, z);
      if (bench) {
        // [packed dirt, mud, leaf litter, forest floor] + rocky trail
        let wd = 1;
        let wm = 0;
        let wl = 0;
        let wf = 0;
        let wr = 0;
        const mixIn = (v: number, set: (v: number) => void) => {
          if (v <= 0) return;
          wd *= 1 - v;
          wm *= 1 - v;
          wl *= 1 - v;
          wf *= 1 - v;
          wr *= 1 - v;
          set(v);
        };
        const n1 = noise2(x * 0.3, z * 0.3, tr2.seed + 33);
        const n2 = fbm2(s * 0.05, d * 0.4, tr2.seed + 31, 2);
        const e = ad - hw;
        // Trail-mapped UVs and frame: along the trail, across it from the riding line.
        const ln = tr2.lineNear(s, d);
        tUV[k * 4] = s;
        tUV[k * 4 + 1] = d - ln;
        tUV[k * 4 + 3] = shade[k];
        tr2.pointXZ(s - 0.5, d, fp0);
        tr2.pointXZ(s + 0.5, d, fp1);
        let ax = fp1.x - fp0.x;
        let az = fp1.z - fp0.z;
        const al = Math.hypot(ax, az) || 1;
        ax /= al;
        az /= al;
        tr2.pointXZ(s, d + 0.5, fp1);
        tr2.pointXZ(s, d - 0.5, fp0);
        const sideSign = Math.sign((fp1.x - fp0.x) * -az + (fp1.z - fp0.z) * ax) || 1;
        tFrame.set([ax, az, -az * sideSign, ax * sideSign], k * 4);
        // In a fork: the ground between and beside the lanes is not ridden (forest floor, rock on the steep bank).
        const offLane = this.offLane(s, d);
        if (e <= 0.001 && offLane > 0.25) {
          wd = 0;
          wl = 1;
          mixIn(smoothstep(0.25, 1.4, offLane + n1 * 0.3), (v) => (wf += v));
          mixIn(clamp(1 - smoothstep(0.6, 0.85, ny), 0, 1), (v) => (wr += v));
          tUV[k * 4 + 2] = 0;
        } else if (e <= 0.001) {
          const dl = d - ln;
          const line = Math.exp(-(dl * dl) / 0.3);
          tUV[k * 4 + 2] = clamp(Math.exp(-(dl * dl) / 0.6) * (0.6 + 0.5 * n2), 0, 1);
          const dip = tr2.centreY(Math.max(0, s - 6)) * 0.5 + tr2.centreY(Math.min(tr2.length, s + 6)) * 0.5 - tr2.centreY(s);
          mixIn(clamp(gardenAt(s) * (0.4 + 0.25 * n1) + smoothstep(0.6, 0.9, n1) * 0.25, 0, 1), (v) => (wr += v));
          mixIn(clamp(smoothstep(0.04, 0.3, dip) * 0.7 + smoothstep(0.3, 0.75, n2) * 0.5, 0, 1) * (0.35 + 0.65 * line), (v) => (wm += v));
          mixIn(clamp(smoothstep(0.3, 0.85, ad / hw + n1 * 0.18) * (1 - line * 0.85), 0, 1), (v) => (wl += v));
          // Needles and moss creep in from the edges: the packed line is narrower than the bench.
          if (!tr2.forkAt(s)) mixIn(clamp(smoothstep(0.72, 1.0, ad / hw + n1 * 0.12) * 0.7, 0, 1), (v) => (wf += v));
          // Steep faces (the drop under an A-line ledge, the chute walls): bare rock.
          mixIn(clamp(1 - smoothstep(0.62, 0.84, ny), 0, 1), (v) => (wr += v));
        } else {
          wd = 0;
          wl = 1;
          // Exposed soil on the steep cut bank, forest floor farther out.
          mixIn(clamp((1 - smoothstep(0.7, 0.88, ny)) * (1 - smoothstep(0.8, 1.6, e)), 0, 1) * 0.45, (v) => (wd += v));
          // Packed dirt up the wall of a berm (outside of the corner).
          const bank = tr2.bankAt(s);
          const outer = Math.sign(bank) === -Math.sign(d) && tr2.isBerm(s) ? Math.abs(bank) / 0.46 : 0;
          mixIn(clamp(outer * 1.4, 0, 1) * (1 - smoothstep(0.5, 1.3, e)), (v) => (wd += v));
          mixIn(smoothstep(0.2, 1.6, e + n1 * 0.25), (v) => (wf += v));
        }
        wA[k * 4] = wd;
        wA[k * 4 + 1] = wm;
        wA[k * 4 + 2] = wl;
        wA[k * 4 + 3] = wf;
        wB[k] = wr;
      } else {
        this.groundWeights(x, z, ny, 0, ad, hw, w);
        // Pure forest floor where the strip meets the bench strip.
        const f = 1 - smoothstep(OUTER_E[0], OUTER_E[0] + 2.8, ad - hw);
        for (let j = 0; j < 5; j++) w[j] *= 1 - f;
        w[1] += f;
        wA[k * 4] = w[0];
        wA[k * 4 + 1] = w[1];
        wA[k * 4 + 2] = w[2];
        wA[k * 4 + 3] = w[3];
        wB[k] = w[4];
      }
    }
    g.setAttribute('splatA', new BufferAttribute(wA, 4));
    g.setAttribute('splatB', new BufferAttribute(wB, 1));
    if (bench) {
      g.setAttribute('trailUV', new BufferAttribute(tUV, 4));
      g.setAttribute('trailFrame', new BufferAttribute(tFrame, 4));
    } else g.setAttribute('canopy', new BufferAttribute(shade, 1));
    g.computeBoundingSphere();
    const m = new Mesh(g, mat);
    m.receiveShadow = true;
    m.name = bench ? 'trail' : 'hillside';
    this.group.add(m);
    return count;
  }

  private placeTrees() {
    const t = this.treeXZ;
    const species = this.assets.trees();
    const rng = new Rng(this.track.seed ^ 0x5ec1e5);
    for (let i = 0; i < t.length; i += 6) {
      const x = t[i];
      const z = t[i + 1];
      // Species: the near trees (collision trees along the trail) and the far forest use different mixes.
      // At the trail edge only species with a high crown stand (the rider passes under the branches, not through them).
      const far = t[i + 5] === 1;
      const edge = t[i + 5] === 2 || t[i + 5] === 3;
      const w = (k: number) => (edge && species.length > 1 && LOW_CROWN.has(species[k].id) ? 0 : far ? species[k].weight.far : species[k].weight.near);
      let total = 0;
      for (let k = 0; k < species.length; k++) total += w(k);
      let pick = rng.next() * total;
      let si = 0;
      for (let k = 0; k < species.length; k++) {
        pick -= w(k);
        if (pick <= 0) {
          si = k;
          break;
        }
      }
      const y = Number.isNaN(t[i + 2]) ? this.heightAt(x, z) : t[i + 2];
      // Sink the trunk base a little so it never floats on slopes.
      this.forest.add(x, y - 0.3, z, t[i + 3], t[i + 4], si);
    }
    this.forest.build();
  }

  // ------------------------------------------------------------------ kickers

  /** Wooden kickers: a plank deck on the riding line. Dirt kickers are part of the corridor mesh. */
  private buildKickers() {
    const tr = this.track;
    const pos: number[] = [];
    const uv: number[] = [];
    const quad = (a: number[], b: number[], c: number[], d: number[], ua: number[], ub: number[], uc: number[], ud: number[]) => {
      pos.push(...a, ...b, ...c, ...b, ...d, ...c);
      uv.push(...ua, ...ub, ...uc, ...ub, ...ud, ...uc);
    };
    const p = { x: 0, z: 0 };
    for (const k of tr.kickers) {
      if (k.kind !== 'wood') continue;
      const segs = 10;
      const hw = k.width / 2;
      const top: number[][][] = [];
      const bot: number[][][] = [];
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const s = k.s0 + u * k.len;
        const rowTop: number[][] = [];
        const rowBot: number[][] = [];
        for (const side of [-1, 1]) {
          const d = k.d + side * hw;
          tr.pointXZ(s, d, p);
          const base = tr.trackSurfaceY(s, d);
          rowTop.push([p.x, base + k.height * Math.pow(u, 1.7) + 0.04, p.z]);
          rowBot.push([p.x, base - 0.1, p.z]);
        }
        top.push(rowTop);
        bot.push(rowBot);
      }
      for (let i = 0; i < segs; i++) {
        const s0 = i * (k.len / segs);
        const s1 = (i + 1) * (k.len / segs);
        quad(top[i][0], top[i][1], top[i + 1][0], top[i + 1][1], [0, s0], [k.width, s0], [0, s1], [k.width, s1]);
        quad(bot[i][0], top[i][0], bot[i + 1][0], top[i + 1][0], [s0, 0], [s0, 1], [s1, 0], [s1, 1]);
        quad(top[i][1], bot[i][1], top[i + 1][1], bot[i + 1][1], [s0, 1], [s0, 0], [s1, 1], [s1, 0]);
      }
      const L = segs;
      quad(top[L][0], top[L][1], bot[L][0], bot[L][1], [0, k.height], [k.width, k.height], [0, 0], [k.width, 0]);
    }
    if (!pos.length) return;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    // Built kickers: planks of weathered wood (bark texture across the ramp).
    const mat = surfaceMaterial(this.assets.surface('bark'), { side: DoubleSide, tint: new Color(1.05, 0.95, 0.85), wet: 0.7 });
    const m = new Mesh(g, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.name = 'kickers';
    this.group.add(m);
  }

  // ------------------------------------------------------------------ course tape and gates

  /**
   * Wooden stakes with course tape at the trail edge: through corners, on jump lines, around the gates and in some
   * random sections, like a race course. A few stakes carry a small flag.
   */
  private buildTape(dress: boolean) {
    const tr = this.track;
    const rng = new Rng(tr.seed ^ 0x7a9e);
    const gates = [tr.startS + 6, ...tr.checkpoints, tr.finishS];
    // With the venue course dressing, fences and arena barriers stand at the start, the splits and the finish (no tape
    // there), and every crowd spot has tape. The dressing draws the posts and the tape (see Venue).
    const course = dress ? raceCourse(tr) : null;
    const zones = course ? venueZones(tr, course) : null;
    const taped = (s: number) =>
      !(zones && inZone(zones.noTape, s)) &&
      (Math.abs(tr.bankAt(s)) > 0.17 ||
        tr.inJumpZone(s) ||
        gates.some((g) => s > g - 40 && s < g + 25) ||
        noise2(s / 60, 0.5, tr.seed + 81) > 0.25 ||
        (course !== null && course.crowd.some((c) => Math.abs(s - c) < 22)));
    const spans: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[] = [];
    const stakes: { x: number; y: number; z: number; yaw: number; flag: boolean }[] = [];
    const tapePos: number[] = [];
    const tapeUv: number[] = [];
    const tapeIdx: number[] = [];
    const H = 0.82;
    const W = 0.05;
    // The tape runs well outside the bench on both sides (the riders use the whole bench and a little more), and a
    // straight piece of tape between two stakes must never cut into that corridor on the inside of a corner.
    const CLEAR = 1.25;
    const clearAt = (x: number, z: number, s: number) => {
      const nr = tr.nearestScan(x, z, s / TRACK_STEP, 40);
      return Math.abs(nr.d) - tr.halfWidthAt(nr.s);
    };
    const segmentClear = (a: { x: number; z: number; s: number }, b: { x: number; z: number; s: number }) => {
      for (const t of [0.2, 0.4, 0.5, 0.6, 0.8]) if (clearAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, a.s + (b.s - a.s) * t) < CLEAR) return false;
      return true;
    };
    for (const side of [-1, 1]) {
      let prev: { x: number; y: number; z: number; s: number } | null = null;
      let along = 0;
      const addTape = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
        spans.push({ ax: a.x, ay: a.y - H, az: a.z, bx: b.x, by: b.y - H, bz: b.z });
        // Tape between two stakes, sagging a little in the middle.
        const segs = 4;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const base = tapePos.length / 3;
        for (let i = 0; i <= segs; i++) {
          const t = i / segs;
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          const yy = a.y + (b.y - a.y) * t - 0.07 * Math.sin(Math.PI * t);
          tapePos.push(x, yy, z, x, yy - W, z);
          tapeUv.push(along + len * t, 1, along + len * t, 0);
        }
        for (let i = 0; i < segs; i++) {
          const q = base + i * 2;
          tapeIdx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
        }
        along += len;
      };
      const stakeAt = (s: number) => {
        const hw = tr.halfWidthAt(s);
        const d = side * (hw + 1.6 + rng.range(0, 0.6));
        const pt = tr.pointXZ(s, d);
        // Corners: the offset point can fold back toward the trail on the inside; such a stake is left out.
        if (clearAt(pt.x, pt.z, s) < CLEAR) return null;
        const y = this.groundSD(s, d);
        return { x: pt.x, y: y + H, z: pt.z, s, yaw: -tr.yawAt(s), ground: y };
      };
      for (let s = 20; s < tr.finishS + 30; s += rng.range(5, 7.5)) {
        if (!taped(s)) {
          prev = null;
          continue;
        }
        let cur = stakeAt(s);
        if (!cur) {
          prev = null;
          continue;
        }
        if (prev && s - prev.s < 10 && !segmentClear(prev, cur)) {
          // A stake in the middle (tighter spacing through the corner), else the tape stops here.
          const mid = stakeAt((prev.s + s) / 2);
          if (mid && segmentClear(prev, mid) && segmentClear(mid, cur)) {
            stakes.push({ x: mid.x, y: mid.ground, z: mid.z, yaw: mid.yaw, flag: false });
            addTape(prev, mid);
            prev = mid;
          } else prev = null;
        }
        stakes.push({ x: cur.x, y: cur.ground, z: cur.z, yaw: cur.yaw, flag: rng.chance(0.08) });
        if (prev && s - prev.s < 10) addTape(prev, cur);
        prev = cur;
        cur = null;
      }
    }
    // Forks: tape on the divider between the A-line and the B-line, from the split to the join.
    for (const f of tr.forks) {
      let prev: { x: number; y: number; z: number; s: number } | null = null;
      let along = 0;
      for (let s = f.s0 + 4; s < f.s1 - 2; s += 4.5) {
        const dv = tr.divider(f, s);
        if (dv.half < 0.55) {
          prev = null;
          continue;
        }
        const pt = tr.pointXZ(s, dv.c);
        const y = this.groundSD(s, dv.c);
        const cur = { x: pt.x, y: y + H, z: pt.z, s };
        stakes.push({ x: pt.x, y, z: pt.z, yaw: -tr.yawAt(s), flag: rng.chance(0.25) });
        if (prev) {
          spans.push({ ax: prev.x, ay: prev.y - H, az: prev.z, bx: cur.x, by: cur.y - H, bz: cur.z });
          const segs = 4;
          const len = Math.hypot(cur.x - prev.x, cur.z - prev.z);
          const base = tapePos.length / 3;
          for (let i = 0; i <= segs; i++) {
            const u = i / segs;
            const x = prev.x + (cur.x - prev.x) * u;
            const z = prev.z + (cur.z - prev.z) * u;
            const yy = prev.y + (cur.y - prev.y) * u - 0.07 * Math.sin(Math.PI * u);
            tapePos.push(x, yy, z, x, yy - W, z);
            tapeUv.push(along + len * u, 1, along + len * u, 0);
          }
          for (let i = 0; i < segs; i++) {
            const q = base + i * 2;
            tapeIdx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
          }
          along += len;
        }
        prev = cur;
      }
    }
    if (dress) {
      this.tapePlan = { stakes: stakes.map((st) => ({ x: st.x, y: st.y, z: st.z, yaw: st.yaw })), spans };
      return;
    }
    const stakeGeo = new BoxGeometry(0.035, 1, 0.035);
    stakeGeo.translate(0, 0.42, 0);
    const stakeMat = new MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.9 });
    const stakesMesh = new InstancedMesh(stakeGeo, stakeMat, Math.max(1, stakes.length));
    const flagGeo = new PlaneGeometry(0.3, 0.2);
    flagGeo.translate(0.15, 0.82, 0);
    const flagMat = new MeshStandardMaterial({ color: 0xff5a14, roughness: 0.7, side: DoubleSide });
    const flags = stakes.filter((s) => s.flag);
    const flagMesh = new InstancedMesh(flagGeo, flagMat, Math.max(1, flags.length));
    const m = new Matrix4();
    const q = new Quaternion();
    const one = new Vector3(1, 1, 1);
    const v = new Vector3();
    const up = new Vector3(0, 1, 0);
    stakes.forEach((st, i) => {
      q.setFromAxisAngle(up, st.yaw + Math.PI / 2);
      stakesMesh.setMatrixAt(i, m.compose(v.set(st.x, st.y - 0.05, st.z), q, one));
    });
    flags.forEach((st, i) => {
      q.setFromAxisAngle(up, st.yaw + Math.PI / 2);
      flagMesh.setMatrixAt(i, m.compose(v.set(st.x, st.y - 0.05, st.z), q, one));
    });
    stakesMesh.count = stakes.length;
    flagMesh.count = flags.length;
    for (const im of [stakesMesh, flagMesh]) {
      im.computeBoundingSphere();
      im.castShadow = true;
      im.receiveShadow = true;
    }
    this.group.add(stakesMesh, flagMesh);
    if (!tapeIdx.length) return;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(tapePos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(tapeUv), 2));
    g.setIndex(tapeIdx);
    g.computeVertexNormals();
    // Red and white course tape: 0.25 m stripes along its length.
    const tapeMat = new MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0, side: DoubleSide });
    tapeMat.colorNode = mix(vec3(0.75, 0.04, 0.03), vec3(0.92, 0.92, 0.9), step(float(0.5), fract(uv().x.mul(2))));
    const tape = new Mesh(g, tapeMat);
    tape.castShadow = false;
    tape.receiveShadow = true;
    tape.name = 'tape';
    this.group.add(tape);
  }

  private gate(s: number, text: string, bg: string, fg: string) {
    const tr = this.track;
    const hw = tr.halfWidthAt(s) + 1.2;
    const g = new Group();
    const p0 = tr.pointXZ(s, -hw);
    const p1 = tr.pointXZ(s, hw);
    const y0 = this.meshY(s, -hw);
    const y1 = this.meshY(s, hw);
    const postMat = new MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.4, metalness: 0.6 });
    const H = 4.6;
    for (const [p, y] of [
      [p0, y0],
      [p1, y1],
    ] as const) {
      const post = new Mesh(new BoxGeometry(0.3, H, 0.3), postMat);
      post.position.set(p.x, y + H / 2 - 0.2, p.z);
      post.castShadow = true;
      g.add(post);
    }
    const width = hw * 2;
    const banner = new Mesh(
      new PlaneGeometry(width, 0.9),
      new MeshStandardMaterial({ map: bannerTexture(text, bg, fg), side: DoubleSide, roughness: 0.6 }),
    );
    const c = tr.pointXZ(s, 0);
    banner.position.set(c.x, Math.max(y0, y1) + H - 0.7, c.z);
    banner.rotation.y = -tr.yawAt(s);
    banner.castShadow = true;
    g.add(banner);
    this.group.add(g);
  }

  /**
   * The venue failed (its constructor threw): build the code-made tape and the start and finish gates that the venue files
   * replaced. The code is the same as without venue files. A second call does nothing.
   */
  useCodeMadeProps() {
    if (this.fallbackBuilt) return;
    this.fallbackBuilt = true;
    this.tapePlan = null;
    this.buildTape(false);
    const venue = this.assets.venue();
    if (venue.start) this.gate(this.track.startS + 6, 'DOWNHILL  START', '#121821', '#ffd23f');
    if (venue.finish) this.gate(this.track.finishS, 'FINISH', '#d81e3c', '#ffffff');
  }

  /** Metres outside the nearest lane at (s, d) in a fork (0 on a lane or outside a fork). */
  private offLane(s: number, d: number): number {
    const tr = this.track;
    const f = tr.forkAt(s);
    if (!f || tr.forkW(f, s) < 0.05) return 0;
    const a = Math.abs(d - tr.laneD(f, 'A', s));
    const b = Math.abs(d - tr.laneD(f, 'B', s));
    return Math.max(0, Math.min(a, b) - f.lane);
  }

  /**
   * Wooden bridges: a plank deck on two log stringers over the gully, posts down to the gully floor and a ladder drop
   * off the end. Planks are the bark texture (weathered wood) laid across the deck.
   */
  private buildBridges() {
    const tr = this.track;
    if (!tr.bridges.length) return;
    const planks: Placement[] = [];
    const posts: Placement[] = [];
    const beams: Placement[] = [];
    const rng = new Rng(tr.seed ^ 0xb41d);
    for (const b of tr.bridges) {
      const deckAt = (s: number) => tr.heightSD(s, b.d, true, false);
      // Planks every 0.2 m (0.17 m wide with a gap), tilted with the deck.
      for (let s = b.s0 + 0.1; s < b.s1; s += 0.2) {
        const p = tr.pointXZ(s, b.d);
        const y = deckAt(s);
        const slope = (deckAt(Math.min(b.s1, s + 0.2)) - deckAt(Math.max(b.s0, s - 0.2))) / 0.4;
        planks.push({ x: p.x, y: y - 0.04, z: p.z, scale: 1, rot: -tr.yawAt(s), variant: 0, tilt: Math.atan(slope) + rng.range(-0.02, 0.02), roll: rng.range(-0.015, 0.015) });
      }
      // Stringers (logs under the deck) in 1 m pieces, and posts every 2.5 m down to the ground.
      for (const side of [-1, 1]) {
        const d = b.d + side * (b.width / 2 - 0.2);
        for (let s = b.s0 + 2.5; s < b.s1; s += 1) {
          const p = tr.pointXZ(s + 0.5, d);
          const y = deckAt(s + 0.5) - 0.16;
          const slope = (deckAt(Math.min(b.s1, s + 1)) - deckAt(s)) / 1;
          beams.push({ x: p.x, y, z: p.z, scale: 1, rot: -tr.yawAt(s), variant: 0, tilt: Math.atan(slope) });
        }
        for (let s = b.s0 + 3; s <= b.s1 + 0.01; s += 2.5) {
          const ss = Math.min(s, b.s1 - 0.1);
          const p = tr.pointXZ(ss, d);
          const top = deckAt(ss) - 0.1;
          const ground = this.meshY(ss, d) - 0.3;
          const h = Math.max(0.2, top - ground);
          posts.push({ x: p.x, y: ground, z: p.z, scale: 1, rot: -tr.yawAt(ss), variant: 0, sy: h });
        }
      }
    }
    const plankGeo = new BoxGeometry(tr.bridges[0].width, 0.06, 0.17);
    const beamGeo = new BoxGeometry(0.2, 0.2, 1.02);
    const postGeo = new BoxGeometry(0.16, 1, 0.16);
    postGeo.translate(0, 0.5, 0);
    // Light, weathered planks and darker posts and logs.
    const plankMat = surfaceMaterial(this.assets.surface('bark'), { tint: new Color(1.15, 1.02, 0.88), wet: 0.8 });
    const darkMat = surfaceMaterial(this.assets.surface('bark'), { tint: new Color(0.62, 0.52, 0.44), wet: 0.8 });
    const add = (geo: BoxGeometry, mat: Material, items: Placement[], name: string) => {
      if (!items.length) return;
      this.uvBox(geo);
      const im = new InstancedMesh(geo, mat, items.length);
      const m = new Matrix4();
      const q = new Quaternion();
      const q2 = new Quaternion();
      const sc = new Vector3();
      const tp = new Vector3();
      const up = new Vector3(0, 1, 0);
      const side = new Vector3(1, 0, 0);
      const fwd = new Vector3(0, 0, 1);
      items.forEach((o, i) => {
        q.setFromAxisAngle(up, o.rot);
        if (o.tilt) q.multiply(q2.setFromAxisAngle(side, o.tilt));
        if (o.roll) q.multiply(q2.setFromAxisAngle(fwd, o.roll));
        sc.set(1, o.sy ?? 1, 1);
        tp.set(o.x, o.y, o.z);
        im.setMatrixAt(i, m.compose(tp, q, sc));
      });
      im.computeBoundingSphere();
      im.castShadow = true;
      im.receiveShadow = true;
      im.name = name;
      this.group.add(im);
    };
    add(plankGeo, plankMat, planks, 'bridge-planks');
    add(beamGeo, darkMat, beams, 'bridge-beams');
    add(postGeo, darkMat, posts, 'bridge-posts');
  }

  /** Box UVs in metres (the texture scale of the surface set then applies). */
  private uvBox(geo: BoxGeometry) {
    const pos = geo.attributes.position;
    const nrm = geo.attributes.normal;
    const uvA = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const ax = Math.abs(nrm.getX(i));
      const ay = Math.abs(nrm.getY(i));
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (ay > 0.5) uvA.setXY(i, x, z);
      else if (ax > 0.5) uvA.setXY(i, z, y);
      else uvA.setXY(i, x, y);
    }
    uvA.needsUpdate = true;
  }

  /** Forest roads: a gravel strip across the corridor and out into the forest, following the ground. */
  private buildRoads() {
    const tr = this.track;
    const roads = tr.dips.filter((d) => d.kind === 'road');
    if (!roads.length) return;
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const p = { x: 0, z: 0 };
    for (const r of roads) {
      const s0 = r.s1 - 0.6;
      const s1 = r.s2 + 0.6;
      const rows = Math.max(2, Math.ceil((s1 - s0) / 0.5) + 1);
      const cols = 141;
      const base = pos.length / 3;
      for (let i = 0; i < rows; i++) {
        const s = s0 + ((s1 - s0) * i) / (rows - 1);
        for (let j = 0; j < cols; j++) {
          const d = -35 + (70 * j) / (cols - 1);
          tr.pointXZ(s, d, p);
          pos.push(p.x, this.groundSD(s, d) + 0.025, p.z);
          uv.push(p.x, p.z);
        }
      }
      for (let i = 0; i < rows - 1; i++)
        for (let j = 0; j < cols - 1; j++) {
          const a = base + i * cols + j;
          idx.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
        }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = surfaceMaterial(this.assets.surface('gravel'), { tint: new Color(0.86, 0.82, 0.76), wet: 0.5 });
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2;
    const m = new Mesh(g, mat);
    m.receiveShadow = true;
    m.name = 'road';
    this.group.add(m);
  }

  /** A/B signs at each fork: a board on two posts at the tip of the divider, with arrows to each line. */
  private buildForkSigns() {
    const tr = this.track;
    const postMat = new MeshStandardMaterial({ color: 0x5b4632, roughness: 0.85 });
    for (const f of tr.forks) {
      // Where the divider is wide enough for both posts (half 1.0 m or more): the board stands on the divider, not in a
      // lane. When the divider never gets that wide, use its widest place and put the posts inside it.
      let s = f.s0 + 2;
      while (s < f.s1 && tr.divider(f, s).half < 1.0) s += 0.5;
      if (s >= f.s1) {
        let best = 0;
        for (let q = f.s0 + 2; q < f.s1; q += 0.5) {
          const h = tr.divider(f, q).half;
          if (h > best) {
            best = h;
            s = q;
          }
        }
      }
      const dv = tr.divider(f, s);
      const postX = Math.max(0.1, Math.min(1.9 / 2.4, dv.half - 0.1));
      const y = this.groundSD(s, dv.c);
      const kind = f.kind === 'road' ? 'GAP' : f.kind === 'drop' ? 'DROP' : 'CHUTE';
      const text = f.aSide < 0 ? `\u25C0 A  ${kind}    B \u25B6` : `\u25C0 B    ${kind}  A \u25B6`;
      const g = new Group();
      const W = 1.9;
      for (const side of [-1, 1]) {
        const post = new Mesh(new BoxGeometry(0.09, 1.9, 0.09), postMat);
        post.position.set(side * postX, 0.95, 0);
        post.castShadow = true;
        g.add(post);
      }
      const board = new Mesh(new PlaneGeometry(W, W / 8 * 1.2), new MeshStandardMaterial({ map: bannerTexture(text, '#ffd23f', '#111111'), side: DoubleSide, roughness: 0.6 }));
      board.position.set(0, 1.55, 0.05);
      board.castShadow = true;
      g.add(board);
      const pt = tr.pointXZ(s, dv.c);
      g.position.set(pt.x, y - 0.05, pt.z);
      // The board faces up the course (toward the oncoming rider); local +x is the rider's right.
      g.rotation.y = -tr.yawAt(s);
      g.name = 'fork-sign';
      this.group.add(g);
    }
  }

  private buildGates() {
    const tr = this.track;
    // The venue start and finish bring their own gantries.
    const venue = this.assets.venue();
    if (!venue.start) this.gate(tr.startS + 6, 'DOWNHILL  START', '#121821', '#ffd23f');
    tr.checkpoints.forEach((s, i) => this.gate(s, `CHECKPOINT ${i + 1}`, '#0e5bd8', '#ffffff'));
    if (!venue.finish) this.gate(tr.finishS, 'FINISH', '#d81e3c', '#ffffff');
  }

  // ------------------------------------------------------------------ rocks, stones, roots and props

  /** Instanced meshes for a list of placements, bucketed by variant and by 150 m chunks along z. */
  private instance(variants: InstancePart[][], items: Placement[], opts: { cast: boolean; far: number }) {
    if (!variants.length || !items.length) return 0;
    const chunk = 150;
    const buckets = new Map<string, Placement[]>();
    for (const o of items) {
      const key = `${Math.floor(o.z / chunk)}:${o.variant % variants.length}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(o);
    }
    const m = new Matrix4();
    const q = new Quaternion();
    const q2 = new Quaternion();
    const sc = new Vector3();
    const tp = new Vector3();
    const up = new Vector3(0, 1, 0);
    const side = new Vector3(1, 0, 0);
    const fwd = new Vector3(0, 0, 1);
    for (const [key, list] of buckets) {
      const v = Number(key.split(':')[1]);
      const meshes: InstancedMesh[] = [];
      let cx = 0;
      let cz = 0;
      for (const o of list) {
        cx += o.x;
        cz += o.z;
      }
      for (const part of variants[v]) {
        const im = new InstancedMesh(part.geometry, part.material, list.length);
        list.forEach((o, i) => {
          q.setFromAxisAngle(up, o.rot);
          if (o.tilt) q.multiply(q2.setFromAxisAngle(side, o.tilt));
          if (o.roll) q.multiply(q2.setFromAxisAngle(fwd, o.roll));
          sc.set(o.scale, o.scale * (o.sy ?? 1), o.scale);
          tp.set(o.x, o.y, o.z);
          m.compose(tp, q, sc);
          im.setMatrixAt(i, m);
        });
        im.computeBoundingSphere();
        im.castShadow = opts.cast;
        im.receiveShadow = true;
        this.group.add(im);
        meshes.push(im);
      }
      this.props.push({ meshes, x: cx / list.length, z: cz / list.length, far: opts.far });
    }
    return items.length;
  }

  /** Bounding box of a variant (all its parts). */
  private variantBox(parts: InstancePart[]): Box3 {
    const b = new Box3();
    for (const p of parts) {
      p.geometry.computeBoundingBox();
      b.union(p.geometry.boundingBox!);
    }
    return b;
  }

  /** Boulders from the track (they have collision). */
  private buildRocks() {
    const tr = this.track;
    const list = tr.obstacles
      .filter((o) => o.kind === 'rock')
      .map((o) => ({ x: o.x, y: this.groundY(o.x, o.z) - 0.3 * o.scale, z: o.z, scale: o.scale, rot: o.rot, variant: o.variant }));
    // A-line drops: a rock ledge on both sides of the edge, and boulders on the divider bank (no collision).
    const rng = new Rng(tr.seed ^ 0x1ed6e);
    for (const f of tr.forks) {
      if (f.kind !== 'drop') continue;
      const dA = tr.laneD(f, 'A', f.featS);
      for (const side of [-1, 1]) {
        const d = dA + side * (f.lane + 0.55);
        const p = tr.pointXZ(f.featS + 0.6, d);
        list.push({ x: p.x, y: this.meshY(f.featS + 0.6, d) - 0.9, z: p.z, scale: rng.range(1.1, 1.4), rot: rng.range(0, 6.28), variant: rng.int(0, 3) });
      }
      for (let s = f.featS + 2; s < f.featS + 12; s += 3.5) {
        const dv = tr.divider(f, s);
        const p = tr.pointXZ(s, dv.c + rng.range(-0.4, 0.4));
        list.push({ x: p.x, y: this.groundSD(s, dv.c) - 0.5, z: p.z, scale: rng.range(0.6, 0.95), rot: rng.range(0, 6.28), variant: rng.int(0, 3) });
      }
    }
    this.stats.rocks = this.instance(this.assets.rocks(), list, { cast: true, far: 2000 });
  }

  /** Stones set into the riding line and the rock gardens: only the top sticks out, as in the physics surface. */
  private buildStones() {
    const tr = this.track;
    // The baked trail stones (worn flat tops, normal maps) when they loaded, else the rock models.
    const baked = this.assets.scatter('trailrock');
    const variants = baked.length ? baked : this.assets.rocks();
    if (!variants.length) return;
    const boxes = variants.map((v) => this.variantBox(v));
    const list: Placement[] = [];
    for (const st of tr.stones) {
      const v = st.variant % variants.length;
      const b = boxes[v];
      const size = Math.max(b.max.x - b.min.x, b.max.z - b.min.z, 0.01);
      const scale = (2 * st.r) / size;
      const sy = 0.75;
      const p = tr.pointXZ(st.s, st.d);
      // Sunk a little deeper than the physics height says: the stone sits in the soil, not on it.
      const y = this.meshY(st.s, st.d) + st.h - b.max.y * scale * sy - 0.1 * st.r;
      list.push({ x: p.x, y, z: p.z, scale, rot: st.rot, variant: v, sy });
    }
    this.stats.stones = this.instance(variants, list, { cast: true, far: this.quality.propDistance });
  }

  /**
   * Roots across the riding line: tubes of bark that follow the ground, sticking out by the same height as in the
   * physics surface, thinner toward the ends where they dive into the ground.
   */
  private buildRoots() {
    const tr = this.track;
    if (!tr.roots.length) return;
    // Exposed roots: dark, damp bark, only a little lighter where the wheels wore it.
    // With the baked root relief (rootbark): its own material, UVs in metres along the root and once around it.
    const relief = this.assets.surface('rootbark');
    const deep = relief.real;
    const mat = deep
      ? rootMaterial(this.assets.surface('bark'), relief, new Color(0.64, 0.5, 0.4), 1)
      : surfaceMaterial(this.assets.surface('bark'), { tint: new Color(0.64, 0.5, 0.4), wet: 1 });
    const RAD = 7;
    const chunk = 300;
    const byChunk = new Map<number, typeof tr.roots>();
    for (const r of tr.roots) {
      const c = Math.floor(r.s / chunk);
      let l = byChunk.get(c);
      if (!l) byChunk.set(c, (l = []));
      l.push(r);
    }
    const path: Vector3[] = [];
    const T = new Vector3();
    const B = new Vector3();
    const N = new Vector3();
    const up = new Vector3(0, 1, 0);
    for (const roots of byChunk.values()) {
      const pos: number[] = [];
      const nrm: number[] = [];
      const uvs: number[] = [];
      const idx: number[] = [];
      for (const r of roots) {
        const ca = Math.cos(r.a);
        const sa = Math.sin(r.a);
        const K = Math.max(8, Math.round(r.len / 0.18));
        path.length = 0;
        const radii: number[] = [];
        const ph = r.s * 1.7 + r.d * 2.3;
        for (let k = 0; k <= K; k++) {
          const u = (k / K - 0.5) * r.len;
          // Along the root: ds = u sin a, dd = u cos a (see Track.obstacleDetail).
          // Bend: two slow wiggles with their own phase per root, growing toward the thin end.
                    const wig = (0.05 + 0.05 * Math.abs((2 * u) / r.len)) * Math.sin(u * 2.3 + ph) + 0.025 * Math.sin(u * 6.1 + ph * 2.1);
          const s = r.s + u * sa + wig * ca;
          const d = r.d + u * ca - wig * sa;
          const p = tr.pointXZ(s, d);
          const end = Math.abs((2 * u) / r.len);
          // Thickness: a taper to a thin tip, knots and pinches along the length (smooth noise of two frequencies).
          const lump = 0.82 + 0.2 * Math.sin(u * 5.3 + ph * 1.3) + 0.12 * Math.sin(u * 11.7 + ph * 0.7);
          const rad = Math.max(r.r * 0.22, r.r * (1 - 0.7 * end ** 1.4) * lump);
          // Partly buried: the centre is 0.1 to 0.7 r below the ground along the length, and the ends dive in.
          const bury = 0.05 + 0.25 * (0.5 + 0.5 * Math.sin(u * 3.7 + ph * 0.9)) + 0.3 * end;
          const y = this.meshY(s, d) - r.r * bury - r.r * 2.2 * smoothstep(0.7, 1, end);
          path.push(new Vector3(p.x, y, p.z));
          radii.push(rad);
        }
        let arc = 0;
        for (let k = 0; k <= K; k++) {
          const a = path[Math.max(0, k - 1)];
          const b = path[Math.min(K, k + 1)];
          T.subVectors(b, a).normalize();
          B.crossVectors(T, up).normalize();
          N.crossVectors(B, T).normalize();
          if (k > 0) arc += path[k].distanceTo(path[k - 1]);
          const base = pos.length / 3;
          for (let j = 0; j <= RAD; j++) {
            const t = (j / RAD) * Math.PI * 2;
            const cx = Math.cos(t);
            const cy = Math.sin(t);
            const nx = N.x * cy + B.x * cx;
            const ny = N.y * cy + B.y * cx;
            const nz = N.z * cy + B.z * cx;
            // Roots are a little flattened by the wheels: wider than high.
            const w = radii[k] * 1.25;
            pos.push(path[k].x + B.x * cx * w + N.x * cy * radii[k], path[k].y + B.y * cx * w + N.y * cy * radii[k], path[k].z + B.z * cx * w + N.z * cy * radii[k]);
            nrm.push(nx, ny, nz);
            // The bark texture covers 1.4 m: stretch it so a thin root shows several bark ridges around it.
            uvs.push(deep ? arc : arc * 2.5, deep ? j / RAD : (j / RAD) * 0.9);
          }
          if (k > 0) {
            const prev = base - (RAD + 1);
            for (let j = 0; j < RAD; j++) idx.push(prev + j, base + j, prev + j + 1, prev + j + 1, base + j, base + j + 1);
          }
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
      g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
      g.setIndex(idx);
      g.computeBoundingSphere();
      const m = new Mesh(g, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      m.name = 'roots';
      this.group.add(m);
    }
    this.stats.roots = tr.roots.length;
  }

  /** Undergrowth and forest-floor litter: ferns, logs along the edge, stumps, branches, root clusters and small rocks. No collision. */
  private buildProps() {
    const tr = this.track;
    const rng = new Rng(tr.seed ^ 0x9a7e);
    const items: Record<ScatterGroup | 'pebble' | 'edgeLog', Placement[]> = {
      rock: [],
      stump: [],
      trunk: [],
      root: [],
      branch: [],
      fern: [],
      trailrock: [],
      pebble: [],
      edgeLog: [],
    };
    const ug = this.quality.undergrowth;
    const put = (g: keyof typeof items, s: number, d: number, scale: number, sink: number, tilt = 0, rot = rng.range(0, 6.28), sy = 1) => {
      const p = tr.pointXZ(s, d);
      const y = this.groundSD(s, d) - sink * scale;
      // Ferns: mostly the Poly Haven fern (variant 1); the broad-leaved polypody (variant 0) only now and then.
      const variant = g === 'fern' ? (rng.chance(0.2) ? 0 : 1) : rng.int(0, 7);
      items[g].push({ x: p.x, y, z: p.z, scale, rot, variant, tilt, sy });
    };
    const forestAt = (s: number, d: number) => {
      const p = tr.pointXZ(s, d);
      return this.sampleGrid(this.gForest, 1, 0, p.x, p.z);
    };
    const gates = [tr.startS + 6, ...tr.checkpoints, tr.finishS];
    for (let s = 10; s < tr.length - 10; s += 2) {
      const hw = tr.halfWidthAt(s);
      const yaw = -tr.yawAt(s);
      const nearGate = gates.some((g) => Math.abs(g - s) < 8);
      const side = () => (rng.chance(0.5) ? -1 : 1);
      // Root clusters coming out of the cut bank and the edges.
      if (rng.chance(0.07)) put('root', s, side() * (hw + rng.range(1.0, 2.2)), rng.range(0.5, 0.85), 0.08, 0, yaw + rng.range(-0.6, 0.6));
      // Loose stones and leaf-covered rocks on the edges.
      if (rng.chance(0.4)) put('pebble', s, side() * (hw + rng.range(0.35, 1.8)), rng.range(0.07, 0.22), 0.42);
      // Branches and twigs, some right at the edge.
      if (rng.chance(0.3 * ug)) put('branch', s, side() * (hw + rng.range(0.7, 1.5) + Math.pow(rng.next(), 2) * 20), rng.range(0.6, 1.2), 0.02);
      // Logs lying along the edge of the bench, like on a built trail, outside the corridor the riders use.
      if (!nearGate && rng.chance(0.035 * ug)) put('edgeLog', s, side() * (hw + rng.range(1.35, 1.8)), rng.range(0.45, 0.6), 0.25, 0, yaw + Math.PI / 2 + rng.range(-0.12, 0.12));
      for (const sd of [-1, 1]) {
        // Ferns and bushes right at the trail edge.
        if (!nearGate && rng.chance(0.6 * ug)) {
          const n = rng.int(1, 4);
          const d0 = sd * (hw + 0.3 + Math.pow(rng.next(), 1.5) * 3.5);
          // Smaller and varied: squashed or stretched, a little tilted toward the light.
          for (let k = 0; k < n; k++) put('fern', s + rng.range(-1.2, 1.2), d0 + sd * rng.range(0, 1.4), rng.range(0.6, 1.3), 0.05, rng.range(-0.15, 0.15), undefined, rng.range(0.7, 1.25));
        }
        const d = sd * (hw + 2 + Math.pow(rng.next(), 1.4) * 40);
        const f = forestAt(s, d);
        if (rng.chance((0.04 + 0.05 * f) * ug)) put('stump', s, d, rng.range(0.6, 1.1), 0.08);
        if (rng.chance((0.015 + 0.03 * f) * ug)) put('trunk', s, sd * (hw + 3 + rng.next() * 35), rng.range(0.8, 1.2), 0.15, 0, rng.range(0, 6.28));
        // Ferns in clusters under the trees.
        if (rng.chance(0.35 * f * ug)) {
          const n = rng.int(2, 6);
          for (let k = 0; k < n; k++) put('fern', s + rng.range(-3, 3), d + rng.range(-3, 3), rng.range(0.6, 1.4), 0.05, rng.range(-0.15, 0.15), undefined, rng.range(0.7, 1.25));
        }
        // Boulders on the hillside.
        if (rng.chance(0.015)) put('rock', s, sd * (hw + 8 + rng.next() * 40), rng.range(0.6, 2.0), 0.38);
      }
    }
    const a = this.assets;
    const far = this.quality.propDistance;
    let n = 0;
    n += this.instance(a.scatter('root'), items.root, { cast: true, far });
    // Loose stones on the edges: the baked trail stones when they loaded (they are seen close up).
    const pebbles = a.scatter('trailrock');
    n += this.instance(pebbles.length ? pebbles : a.rocks(), items.pebble, { cast: false, far: far * 0.5 });
    n += this.instance(a.scatter('branch'), items.branch, { cast: false, far: far * 0.6 });
    n += this.instance(a.scatter('stump'), items.stump, { cast: true, far: far * 1.5 });
    n += this.instance(a.scatter('trunk'), items.trunk, { cast: true, far: far * 1.5 });
    n += this.instance(a.scatter('trunk'), items.edgeLog, { cast: true, far });
    n += this.instance(a.scatter('fern'), items.fern, { cast: false, far });
    n += this.instance(a.rocks(), items.rock, { cast: true, far: 2000 });
    this.stats.props = n;
  }

  /**
   * Small litter within about 1 m of the trail edge, outside the riding corridor: fallen leaves, clumps of needles and
   * twigs lying on the ground, and a few small branches. One instanced card or stick each, in 150 m chunks.
   */
  private buildLitter() {
    const k = this.quality.clutter;
    if (k <= 0) return;
    const tr = this.track;
    const rng = new Rng(tr.seed ^ 0x1177);
    // Leaves and needle clumps: flat cards on the ground with a procedural shape.
    const leafGeo = new PlaneGeometry(1, 1);
    leafGeo.rotateX(-Math.PI / 2);
    leafGeo.userData.shared = true;
    const leafMat = new MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0, side: DoubleSide });
    const lu = uv().sub(0.5);
    const ih = hash(instanceIndex);
    const ih2 = hash(instanceIndex.add(17));
    // Leaf: a pointed ellipse with a midrib; needle clump (one in three): thin random strokes.
    const leafShape = float(1).sub(lu.x.mul(2.2).pow(2).add(lu.y.mul(1.15).pow(2)).add(lu.y.mul(0.9).mul(lu.x.abs().mul(4)))).clamp(0, 1);
    const needles = step(0.6, fract(lu.x.mul(9).add(lu.y.mul(31).mul(ih2.sub(0.5))).add(ih.mul(7)))).mul(float(1).sub(lu.length().mul(2.1)).clamp(0, 1));
    const isNeedle = step(0.67, ih);
    leafMat.opacityNode = mix(leafShape.mul(4).clamp(0, 1), needles.mul(3).clamp(0, 1), isNeedle);
    leafMat.alphaTest = 0.5;
    const rib = smoothstepNode(0.03, 0.0, lu.x.abs()).mul(0.25);
    // Colours from the forest leaves texture (brown and ochre, low saturation): one sample per card, darkened and greyed.
    const leafSet = this.assets.surface('leaves');
    const sampled = surfaceTexture(leafSet, 'albedo', vec2(ih, ih2)).rgb;
    const sl = sampled.dot(vec3(0.2126, 0.7152, 0.0722));
    const leafCol = mix(vec3(sl, sl, sl), sampled, 0.7).mul(mix(float(0.55), float(0.95), ih2)).mul(float(1).sub(rib));
    leafMat.colorNode = mix(leafCol, vec3(0.2, 0.15, 0.1).mul(mix(float(0.7), float(1.1), ih2)), isNeedle);
    registerCutout(leafMat);
    // Twigs: thin sticks.
    const twigGeo = new BoxGeometry(1, 1, 1);
    twigGeo.translate(0, 0.5, 0);
    twigGeo.userData.shared = true;
    const twigMat = surfaceMaterial(this.assets.surface('bark'), { tint: new Color(0.75, 0.62, 0.5) });
    const leaves: Placement[] = [];
    const twigs: Placement[] = [];
    for (let s = 8; s < tr.length - 8; s += 0.35 / k) {
      const hw = tr.halfWidthAt(s);
      for (const side of [-1, 1]) {
        // Outside the riding corridor: from the bench edge to about 1 m beyond it.
        const d = side * (hw + 0.08 + Math.pow(rng.next(), 1.6) * 1.1);
        const p = tr.pointXZ(s + rng.range(-0.2, 0.2), d);
        const y = this.groundSD(s, d) + 0.012;
        if (rng.chance(0.8)) leaves.push({ x: p.x, y, z: p.z, scale: rng.range(0.05, 0.12), rot: rng.range(0, 6.28), variant: 0, tilt: rng.range(-0.25, 0.25), roll: rng.range(-0.25, 0.25) });
        if (rng.chance(0.12)) {
          // A twig lying flat (rotated about x by 90 degrees), 0.15 to 0.6 m long.
          twigs.push({ x: p.x, y: y + 0.005, z: p.z, scale: 1, rot: rng.range(0, 6.28), variant: 0, tilt: Math.PI / 2 + rng.range(-0.08, 0.08), sy: rng.range(0.15, 0.6) });
        }
      }
    }
    // Cards are scaled in x and z only (the y axis is the card normal after the rotation).
    for (const l of leaves) l.sy = 1;
    const far = this.quality.propDistance * 0.35;
    let n = this.instance([[{ geometry: leafGeo, material: leafMat }]], leaves, { cast: false, far });
    // Twigs: 1.2 cm thick sticks (the instance scale is uniform: bake the thickness into a scaled copy).
    const twig = twigGeo.clone().scale(0.012, 1, 0.012);
    twig.userData.shared = false;
    n += this.instance([[{ geometry: twig, material: twigMat }]], twigs, { cast: true, far });
    n += this.buildEdgeDecals(rng, k, far);
    this.stats.props += n;
  }

  /**
   * The decal layer at the trail edges: mats of fallen pine needles that reach over the bench edge (flat cards with
   * many thin strokes, rust brown to grey) and a few pine cones. Same instancing and chunks as the litter.
   */
  private buildEdgeDecals(rng: Rng, k: number, far: number): number {
    const tr = this.track;
    const card = new PlaneGeometry(1, 1);
    card.rotateX(-Math.PI / 2);
    card.userData.shared = true;
    const m = new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: DoubleSide });
    const lu = uv().sub(0.5);
    const ih = hash(instanceIndex.add(311));
    // Needles: three layers of short strokes at random angles (rotate the card space per layer), round mat outline.
    let cover = float(0) as unknown as ReturnType<typeof lu.x.max>;
    for (let i = 0; i < 3; i++) {
      const a = ih.mul(6.28).add(i * 1.9);
      const ca = a.cos();
      const sa = a.sin();
      const p = vec2(lu.x.mul(ca).sub(lu.y.mul(sa)), lu.x.mul(sa).add(lu.y.mul(ca)));
      const along = fract(p.y.mul(3.3).add(hash(fract(p.x.mul(41)).mul(97).floor().add(i * 13)).mul(3)));
      const strand = step(0.86, fract(p.x.mul(41))).mul(step(0.18, along));
      cover = cover.max(strand);
    }
    const edge = float(1).sub(smoothstepNode(0.32, 0.5, lu.length().add(mx_noise_float(vec3(lu.mul(6), ih.mul(9))).mul(0.06))));
    m.opacityNode = cover.mul(edge);
    m.alphaTest = 0.5;
    m.colorNode = mix(vec3(0.24, 0.13, 0.06), vec3(0.33, 0.27, 0.2), hash(instanceIndex.add(7))).mul(mix(float(0.7), float(1.05), ih));
    registerCutout(m);
    const cone = new SphereGeometry(1, 7, 5);
    cone.scale(0.03, 0.028, 0.05);
    cone.translate(0, 0.022, 0);
    const coneMat = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    // Scales: dark rings along the cone.
    coneMat.colorNode = mix(vec3(0.16, 0.09, 0.05), vec3(0.3, 0.19, 0.1), step(0.5, fract(uv().y.mul(9))));
    const mats: Placement[] = [];
    const cones: Placement[] = [];
    for (let s = 10; s < tr.length - 10; s += 1.1 / k) {
      const hw = tr.halfWidthAt(s);
      for (const side of [-1, 1]) {
        if (rng.chance(0.55)) {
          // A mat lies over the bench edge: half on the edge of the riding corridor, half beside it.
          const d = side * (hw - 0.05 + rng.range(0, 0.9));
          const p = tr.pointXZ(s + rng.range(-0.4, 0.4), d);
          mats.push({ x: p.x, y: this.groundSD(s, d) + 0.006, z: p.z, scale: rng.range(0.35, 0.85), rot: rng.range(0, 6.28), variant: 0, tilt: rng.range(-0.15, 0.15), roll: rng.range(-0.15, 0.15), sy: 1 });
        }
        if (rng.chance(0.22)) {
          const d = side * (hw + rng.range(0.1, 1.4));
          const p = tr.pointXZ(s + rng.range(-0.5, 0.5), d);
          cones.push({ x: p.x, y: this.groundSD(s, d), z: p.z, scale: rng.range(0.8, 1.2), rot: rng.range(0, 6.28), variant: 0, roll: rng.range(-0.3, 0.3) });
        }
      }
    }
    let n = this.instance([[{ geometry: card, material: m }]], mats, { cast: false, far });
    n += this.instance([[{ geometry: cone, material: coneMat }]], cones, { cast: false, far: far * 0.7 });
    this.stats.decals = mats.length + cones.length;
    return n;
  }

  /** Grass clumps in clearings and on open ground near the trail, in 30 m chunks. */
  private buildGrass() {
    const density = this.quality.grassDensity;
    if (density <= 0) return;
    const tr = this.track;
    const rng = new Rng(tr.seed ^ 0x6a55);
    const reach = 26;
    const p = { x: 0, z: 0 };
    for (let s0 = 0; s0 < tr.length; s0 += 30) {
      const pts: number[] = [];
      const tries = Math.floor(30 * reach * 2 * density);
      for (let k = 0; k < tries; k++) {
        const s = s0 + rng.next() * 30;
        const hw = tr.halfWidthAt(s);
        const side = rng.chance(0.5) ? -1 : 1;
        const d = side * (hw + 1.8 + Math.pow(rng.next(), 1.3) * reach);
        tr.pointXZ(s, d, p);
        const gw = this.sampleGrid(this.gGrass, 1, 0, p.x, p.z);
        // Sparse, uneven tufts: only where the grass layer is strong, thinned by a fine patch noise.
        const patch = smoothstep(-0.1, 0.45, fbm2(p.x * 0.35, p.z * 0.35, tr.seed + 77, 2));
        if (rng.next() > gw * gw * gw * 1.3 * patch) continue;
        pts.push(p.x, this.groundSD(s, d) - 0.04, p.z, rng.range(0.5, 1.6) * (0.6 + 0.4 * gw), rng.range(0, 6.28));
      }
      this.grass.addChunk(pts);
    }
  }

  // ------------------------------------------------------------------ backdrop

  /**
   * Distant mountains: a ring of terrain around the valley with ridged noise (sharp crests, eroded gullies), forest on
   * the lower slopes, rock and some snow higher up. The scene fog would turn them into flat grey shapes, so they
   * have their own aerial perspective: the lit colour fades exponentially with distance into the colour of the sky
   * at the horizon, and the contrast drops with it.
   */
  private buildBackdrop() {
    const tr = this.track;
    const midX = (tr.px[0] + tr.px[tr.n - 1]) / 2;
    const midZ = (tr.pz[0] + tr.pz[tr.n - 1]) / 2;
    const span = Math.hypot(tr.px[tr.n - 1] - tr.px[0], tr.pz[tr.n - 1] - tr.pz[0]);
    const r0 = span * 0.5 + 1150;
    const r1 = 12000;
    const RINGS = 56;
    const SEGS = 360;
    const valley = tr.yAtZ(midZ) - 40;
    const seed = tr.seed;
    const ridged = (x: number, z: number) => {
      let a = 0.5;
      let f = 1 / 2600;
      let sum = 0;
      let w = 1;
      for (let o = 0; o < 6; o++) {
        const n = 1 - Math.abs(noise2(x * f, z * f, seed + 300 + o));
        const v = n * n * w;
        sum += v * a;
        w = Math.min(1, v * 1.6);
        a *= 0.5;
        f *= 2.05;
      }
      return sum;
    };
    const pos = new Float32Array((RINGS + 1) * SEGS * 3);
    const hgt = new Float32Array((RINGS + 1) * SEGS);
    for (let i = 0; i <= RINGS; i++) {
      const u = i / RINGS;
      const r = r0 * Math.pow(r1 / r0, Math.pow(u, 1.15));
      for (let j = 0; j < SEGS; j++) {
        const a = (j / SEGS) * Math.PI * 2;
        const x = midX + Math.cos(a) * r;
        const z = midZ + Math.sin(a) * r;
        // Rise from the valley floor at the inner edge to high ridges a few kilometres out.
        const rise = smoothstep(0, 2600, r - r0);
        const big = 0.55 + 0.45 * fbm2(x / 9000, z / 9000, seed + 290, 2);
        const h = valley - 60 + rise * (380 + 1500 * big * ridged(x, z)) + 120 * fbm2(x / 900, z / 900, seed + 291, 3) * (0.3 + rise);
        const k = i * SEGS + j;
        pos[k * 3] = x;
        pos[k * 3 + 1] = h;
        pos[k * 3 + 2] = z;
        hgt[k] = h - valley;
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < RINGS; i++)
      for (let j = 0; j < SEGS; j++) {
        const a = i * SEGS + j;
        const b = i * SEGS + ((j + 1) % SEGS);
        const c = a + SEGS;
        const d = b + SEGS;
        idx.push(a, c, b, b, c, d);
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('height', new BufferAttribute(hgt, 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const sky = this.assets.skyInfo(new Vector3(0, 1, 0));
    const haze = sky.horizon.clone();
    const hl = Math.max(haze.r, haze.g, haze.b);
    if (hl > 0) haze.multiplyScalar(Math.min(1.6, 1.1 / hl));
    const mat = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    mat.fog = false;
    const h = attribute('height', 'float');
    const slope = normalWorld.y;
    const nz = mx_noise_float(positionWorld.mul(1 / 180)).mul(0.5).add(0.5);
    // Conifer forest, alpine meadow above the tree line, rock on steep ground and high up, snow on the highest flat parts.
    const forest = vec3(0.028, 0.045, 0.022);
    const meadow = vec3(0.12, 0.14, 0.07);
    const rock = vec3(0.2, 0.19, 0.17);
    const snow = vec3(0.85, 0.87, 0.9);
    const treeLine = float(700).add(nz.mul(220));
    let col = mix(forest, meadow, smoothstepNode(treeLine, treeLine.add(160), h));
    col = mix(col, rock, smoothstepNode(0.82, 0.62, slope).max(smoothstepNode(1050, 1300, h.add(nz.mul(200)))));
    col = mix(col, snow, smoothstepNode(1350, 1500, h.add(nz.mul(250))).mul(smoothstepNode(0.55, 0.75, slope)));
    mat.colorNode = col;
    // Aerial perspective.
    const dist = positionWorld.sub(cameraPosition).length();
    const air = float(1).sub(dist.mul(-1 / 5200).exp());
    mat.outputNode = vec4(mix(output.rgb, vec3(haze.r, haze.g, haze.b), air.mul(0.92)), 1);
    const m = new Mesh(g, mat);
    m.name = 'mountains';
    m.receiveShadow = false;
    m.castShadow = false;
    this.group.add(m);
  }

  dispose() {
    this.forest.dispose();
    this.grass.dispose();
    this.group.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      if (m.geometry.userData.shared !== true) m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) if (mat.userData.shared !== true) mat.dispose();
    });
    this.group.removeFromParent();
  }
}
