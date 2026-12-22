import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from 'three/webgpu';
import { TRACK_STEP, type Track } from '../track/track';
import type { AssetLibrary } from '../assets/library';
import type { ScatterGroup } from '../assets/manifest';
import { bannerTexture } from '../assets/procedural';
import type { InstancePart } from '../assets/models';
import { clamp, smoothstep } from '../util/math';
import { fbm2 } from '../util/noise';
import { Rng } from '../util/rng';
import { splatMaterial, surfaceMaterial } from './materials';
import { Forest, type Impostor } from './forest';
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
}

/** Riders farther than this from the trail are reset, so trees past it need no collision. */
const DECOR_MIN_D = 68;

interface PropChunk {
  meshes: InstancedMesh[];
  x: number;
  z: number;
  far: number;
}

/** Builds all static meshes for a track. Call dispose() before building another. */
export class World {
  readonly group = new Group();
  stats = { terrainVerts: 0, trees: 0, rocks: 0, props: 0, grass: 0, drawables: 0, buildMs: 0 };
  private forest: Forest;
  private grass: GrassField;
  private props: PropChunk[] = [];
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
    this.placeTrees();
    this.buildRibbon();
    this.buildKickers();
    this.buildMarkers();
    this.buildGates();
    this.buildRocks();
    this.buildProps();
    this.buildGrass();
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

  // ------------------------------------------------------------------ terrain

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

  /** Height of the rendered terrain mesh at (x, z). */
  heightAt(x: number, z: number): number {
    return this.sampleGrid(this.gPos, 3, 1, x, z);
  }

  private cellKey(x: number, z: number) {
    return (Math.floor(x / 10) + 4096) * 8192 + (Math.floor(z / 10) + 4096);
  }

  /** Tree positions (collision trees from the track plus a decorative forest farther out), before heights exist. */
  private planTrees() {
    const tr = this.track;
    for (const o of tr.obstacles) if (o.kind === 'tree') this.treeXZ.push(o.x, o.z, o.scale, o.rot, 0);
    const rng = new Rng(tr.seed ^ 0x7ee5);
    const per = this.quality.forestDensity;
    for (let s = 0; s < tr.length; s += 4) {
      const i = Math.floor(s / TRACK_STEP);
      for (const side of [-1, 1]) {
        const count = Math.floor(rng.next() * 4.5 * per);
        for (let k = 0; k < count; k++) {
          const d = side * (DECOR_MIN_D + Math.pow(rng.next(), 1.25) * 300);
          const p = tr.pointXZ(s + rng.range(-2, 2), d);
          // Clearings: open slopes where the forest noise is low.
          if (fbm2(p.x * 0.0055, p.z * 0.0055, tr.seed + 17, 3) < -0.12) continue;
          const nr = tr.nearestScan(p.x, p.z, i, 200);
          if (Math.abs(nr.d) < DECOR_MIN_D) continue;
          this.treeXZ.push(p.x, p.z, rng.range(0.7, 1.35), rng.range(0, 6.28), 1);
        }
      }
    }
    for (let t = 0; t < this.treeXZ.length; t += 5) {
      const key = this.cellKey(this.treeXZ[t], this.treeXZ[t + 1]);
      this.forestCells.set(key, (this.forestCells.get(key) ?? 0) + 1);
    }
  }

  /** Trees per 10 m cell around (x, z), smoothed over the neighbours. */
  private forestDensityAt(x: number, z: number): number {
    let n = 0;
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) n += (this.forestCells.get(this.cellKey(x + dx * 10, z + dz * 10)) ?? 0) * (dx === 0 && dz === 0 ? 1 : 0.5);
    return n / 5;
  }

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
        const sf = tr.heightFrom(x, z, nr, false);
        const ad = Math.abs(nr.d);
        const carve = 0.3 * (1 - smoothstep(sf.halfWidth, sf.halfWidth + 1.6, ad));
        const k = r * nc + c;
        pos[k * 3] = x;
        pos[k * 3 + 1] = sf.h - carve;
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

    // Splat weights: [dirt shoulder, forest floor, grass/moss, rock] + mud.
    const wA = new Float32Array(count * 4);
    const wB = new Float32Array(count);
    const grassW = new Float32Array(count);
    const forestW = new Float32Array(count);
    const w = [0, 0, 0, 0, 0];
    const layer = (i: number, k: number) => {
      if (k <= 0) return;
      for (let j = 0; j < 5; j++) w[j] *= 1 - k;
      w[i] += k;
    };
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < nc; c++) {
        const k = r * nc + c;
        const x = pos[k * 3];
        const z = pos[k * 3 + 2];
        const y = pos[k * 3 + 1];
        const ny = nrm.getY(k);
        const ad = trailD[k];
        const hw = hwArr[k];
        // Low spots: lower than the average of the neighbours (only in the dense band, where spacing is even).
        let concave = 0;
        if (c > 8 && c < nc - 9 && r > 0 && r < rows - 1) {
          const avg = (pos[(k - 1) * 3 + 1] + pos[(k + 1) * 3 + 1] + pos[(k - nc) * 3 + 1] + pos[(k + nc) * 3 + 1]) / 4;
          concave = avg - y;
        }
        const n1 = fbm2(x * 0.03, z * 0.03, tr.seed + 5, 3);
        const n2 = fbm2(x * 0.11, z * 0.11, tr.seed + 9, 2);
        w[0] = 0;
        w[1] = 0;
        w[2] = 1;
        w[3] = 0;
        w[4] = 0;
        const fd = this.forestDensityAt(x, z);
        const forest = clamp(smoothstep(0.25, 1.6, fd) + n1 * 0.35, 0, 1);
        layer(1, forest);
        // Mud collects in hollows and on flat ground near the trail.
        const nearTrail = 1 - smoothstep(hw + 2, hw + 14, ad);
        const mud = clamp(smoothstep(0.08, 0.35, concave) * smoothstep(0.86, 0.95, ny) + nearTrail * smoothstep(0.35, 0.7, n2) * 0.8, 0, 1);
        layer(4, mud);
        const rock = clamp(1 - smoothstep(0.68, 0.84, ny + n2 * 0.06), 0, 1);
        layer(3, rock);
        const shoulder = 1 - smoothstep(hw + 0.2, hw + 3.5 + n2 * 1.5, ad);
        layer(0, shoulder);
        wA[k * 4] = w[0];
        wA[k * 4 + 1] = w[1];
        wA[k * 4 + 2] = w[2];
        wA[k * 4 + 3] = w[3];
        wB[k] = w[4];
        grassW[k] = w[2];
        forestW[k] = w[1];
      }
    g.setAttribute('splatA', new BufferAttribute(wA, 4));
    g.setAttribute('splatB', new BufferAttribute(wB, 1));
    g.computeBoundingSphere();
    const a = this.assets;
    const m = new Mesh(
      g,
      splatMaterial(
        [
          { set: a.surface('dirt'), height: 1.4 },
          { set: a.surface('forest'), height: 1.0, tint: new Color(0.85, 0.8, 0.75) },
          { set: a.surface('grass'), height: 0.9, tint: new Color(0.72, 0.84, 0.6) },
          { set: a.surface('rock'), height: 1.6 },
          { set: a.surface('mud'), height: 0.6, wet: 0.5 },
        ],
        { antiTile: this.quality.antiTile, weightsA: 'splatA', weightB: 'splatB' },
      ),
    );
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

  private placeTrees() {
    const t = this.treeXZ;
    const species = this.assets.trees();
    const rng = new Rng(this.track.seed ^ 0x5ec1e5);
    for (let i = 0; i < t.length; i += 5) {
      const x = t[i];
      const z = t[i + 1];
      // Species: the near trees (collision trees along the trail) and the far forest use different mixes.
      const far = t[i + 4] === 1;
      let total = 0;
      for (const sp of species) total += far ? sp.weight.far : sp.weight.near;
      let pick = rng.next() * total;
      let si = 0;
      for (let k = 0; k < species.length; k++) {
        pick -= far ? species[k].weight.far : species[k].weight.near;
        if (pick <= 0) {
          si = k;
          break;
        }
      }
      // Sink the trunk base a little so it never floats on slopes.
      this.forest.add(x, this.heightAt(x, z) - 0.25, z, t[i + 2], t[i + 3], si);
    }
    this.forest.build();
  }

  // ------------------------------------------------------------------ track ribbon

  private buildRibbon() {
    const tr = this.track;
    const step = 1;
    const ns = Math.floor(tr.length / step) + 1;
    const lanes = [-1.12, -1, -0.66, -0.33, 0, 0.33, 0.66, 1, 1.12];
    const nl = lanes.length;
    const pos = new Float32Array(ns * nl * 3);
    const uv = new Float32Array(ns * nl * 2);
    const wA = new Float32Array(ns * nl * 4);
    const p = { x: 0, z: 0 };
    for (let i = 0; i < ns; i++) {
      const s = i * step;
      const hw = tr.halfWidthAt(s);
      // Ruts and puddles where the trail profile dips.
      const dip = tr.centreY(Math.max(0, s - 8)) * 0.5 + tr.centreY(Math.min(tr.length, s + 8)) * 0.5 - tr.centreY(s);
      for (let l = 0; l < nl; l++) {
        const f = lanes[l];
        const d = f * hw + (Math.abs(f) > 1 ? Math.sign(f) * 0.35 : 0);
        tr.pointXZ(s, d, p);
        const y = tr.trackSurfaceY(s, d) + 0.03;
        const k = i * nl + l;
        pos[k * 3] = p.x;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = p.z;
        uv[k * 2] = p.x;
        uv[k * 2 + 1] = p.z;
        // [rocky trail, packed dirt line, loose gravel edges, mud]
        const af = Math.abs(f);
        const n = fbm2(s * 0.06, f * 2, tr.seed + 31, 2);
        const line = (1 - smoothstep(0.05, 0.45, Math.abs(f - 0.15 * Math.sin(s * 0.04)))) * (0.55 + 0.45 * n);
        const edge = smoothstep(0.62, 1.0, af);
        const mud = clamp(smoothstep(0.05, 0.4, dip) * (1 - edge) + smoothstep(0.45, 0.75, n) * 0.6 * (1 - edge), 0, 1);
        let wt = 1;
        let wd = 0;
        let wg = 0;
        let wm = 0;
        const mixIn = (k2: number, set: (v: number) => void) => {
          wt *= 1 - k2;
          wd *= 1 - k2;
          wg *= 1 - k2;
          wm *= 1 - k2;
          set(k2);
        };
        mixIn(clamp(line, 0, 1), (v) => (wd += v));
        mixIn(edge, (v) => (wg += v));
        mixIn(mud, (v) => (wm += v));
        // Outer lane blends into the terrain shoulder (packed dirt).
        if (af > 1.05) mixIn(0.7, (v) => (wd += v));
        wA[k * 4] = wt;
        wA[k * 4 + 1] = wd;
        wA[k * 4 + 2] = wg;
        wA[k * 4 + 3] = wm;
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < ns - 1; i++) {
      for (let l = 0; l < nl - 1; l++) {
        const a = i * nl + l;
        const b = a + 1;
        const c = a + nl;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setAttribute('splatA', new BufferAttribute(wA, 4));
    g.setIndex(idx);
    g.computeVertexNormals();
    const a = this.assets;
    const m = new Mesh(
      g,
      splatMaterial(
        [
          { set: a.surface('trail'), height: 1.3 },
          { set: a.surface('dirt'), height: 0.9 },
          { set: a.surface('gravel'), height: 1.5 },
          { set: a.surface('mud'), height: 0.5, wet: 0.7 },
        ],
        { antiTile: this.quality.antiTile, weightsA: 'splatA' },
      ),
    );
    m.receiveShadow = true;
    m.name = 'track';
    this.group.add(m);
  }

  // ------------------------------------------------------------------ kickers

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
          rowBot.push([p.x, base - 0.05, p.z]);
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
    const mat = surfaceMaterial(this.assets.surface('bark'), { side: DoubleSide, tint: new Color(1.15, 1.05, 0.95) });
    const m = new Mesh(g, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.name = 'kickers';
    this.group.add(m);
  }

  // ------------------------------------------------------------------ markers and gates

  private buildMarkers() {
    const tr = this.track;
    const spacing = 14;
    const count = Math.floor(tr.length / spacing) * 2;
    const poleGeo = new CylinderGeometry(0.035, 0.04, 1.2, 6);
    poleGeo.translate(0, 0.6, 0);
    const flagGeo = new PlaneGeometry(0.34, 0.24);
    flagGeo.translate(0.17, 1.05, 0);
    const poleMat = new MeshStandardMaterial({ color: 0xdedede, roughness: 0.5 });
    const flagMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, side: DoubleSide });
    const poles = new InstancedMesh(poleGeo, poleMat, count);
    const flags = new InstancedMesh(flagGeo, flagMat, count);
    const m = new Matrix4();
    const q = new Quaternion();
    const one = new Vector3(1, 1, 1);
    const v = new Vector3();
    const up = new Vector3(0, 1, 0);
    const p = { x: 0, z: 0 };
    const orange = new Color(0xff6a1a);
    const blue = new Color(0x1f6fff);
    let i = 0;
    for (let s = 6; s < tr.length - 6 && i < count; s += spacing) {
      for (const side of [-1, 1]) {
        const d = side * (tr.halfWidthAt(s) + 0.9);
        tr.pointXZ(s, d, p);
        const y = tr.surface(p.x, p.z, s / TRACK_STEP, false).h;
        q.setFromAxisAngle(up, -tr.yawAt(s) + Math.PI / 2);
        m.compose(v.set(p.x, y - 0.1, p.z), q, one);
        poles.setMatrixAt(i, m);
        flags.setMatrixAt(i, m);
        flags.setColorAt(i, side < 0 ? orange : blue);
        i++;
      }
    }
    poles.count = flags.count = i;
    poles.computeBoundingSphere();
    flags.computeBoundingSphere();
    poles.castShadow = true;
    flags.castShadow = true;
    this.group.add(poles, flags);
  }

  private gate(s: number, text: string, bg: string, fg: string) {
    const tr = this.track;
    const hw = tr.halfWidthAt(s) + 1.2;
    const g = new Group();
    const p0 = tr.pointXZ(s, -hw);
    const p1 = tr.pointXZ(s, hw);
    const y0 = tr.surface(p0.x, p0.z, s / TRACK_STEP, false).h;
    const y1 = tr.surface(p1.x, p1.z, s / TRACK_STEP, false).h;
    const postMat = new MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.4, metalness: 0.6 });
    const H = 5.2;
    for (const [p, y] of [
      [p0, y0],
      [p1, y1],
    ] as const) {
      const post = new Mesh(new BoxGeometry(0.4, H, 0.4), postMat);
      post.position.set(p.x, y + H / 2, p.z);
      post.castShadow = true;
      g.add(post);
    }
    const width = hw * 2;
    const banner = new Mesh(
      new PlaneGeometry(width, 1.1),
      new MeshStandardMaterial({ map: bannerTexture(text, bg, fg), side: DoubleSide, roughness: 0.6 }),
    );
    const c = tr.pointXZ(s, 0);
    banner.position.set(c.x, Math.max(y0, y1) + H - 0.6, c.z);
    banner.rotation.y = -tr.yawAt(s);
    banner.castShadow = true;
    g.add(banner);
    this.group.add(g);
  }

  private buildGates() {
    const tr = this.track;
    this.gate(tr.startS + 6, 'DOWNHILL  START', '#121821', '#ffd23f');
    tr.checkpoints.forEach((s, i) => this.gate(s, `CHECKPOINT ${i + 1}`, '#0e5bd8', '#ffffff'));
    this.gate(tr.finishS, 'FINISH', '#d81e3c', '#ffffff');
  }

  // ------------------------------------------------------------------ rocks and props

  /** Instanced meshes for a list of placements, bucketed by variant and by 150 m chunks along z. */
  private instance(
    variants: InstancePart[][],
    items: { x: number; y: number; z: number; scale: number; rot: number; variant: number; tilt?: number }[],
    opts: { cast: boolean; far: number },
  ) {
    if (!variants.length || !items.length) return 0;
    const chunk = 150;
    const buckets = new Map<string, typeof items>();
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
          sc.setScalar(o.scale);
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

  private buildRocks() {
    const tr = this.track;
    const list = tr.obstacles
      .filter((o) => o.kind === 'rock')
      .map((o) => ({ x: o.x, y: this.heightAt(o.x, o.z) - 0.25 * o.scale, z: o.z, scale: o.scale, rot: o.rot, variant: o.variant }));
    this.stats.rocks = this.instance(this.assets.rocks(), list, { cast: true, far: 2000 });
  }

  /** Decorative stumps, roots, fallen trunks, branches, small rocks and ferns. No collision. */
  private buildProps() {
    const tr = this.track;
    const rng = new Rng(tr.seed ^ 0x9a7e);
    const items: Record<ScatterGroup | 'pebble', { x: number; y: number; z: number; scale: number; rot: number; variant: number; tilt?: number }[]> = {
      rock: [],
      stump: [],
      trunk: [],
      root: [],
      branch: [],
      fern: [],
      pebble: [],
    };
    const put = (g: keyof typeof items, s: number, d: number, scale: number, sink: number, tilt = 0, rot = rng.range(0, 6.28)) => {
      const p = tr.pointXZ(s, d);
      const y = this.heightAt(p.x, p.z) - sink * scale;
      items[g].push({ x: p.x, y, z: p.z, scale, rot, variant: rng.int(0, 7), tilt });
    };
    const forestAt = (s: number, d: number) => {
      const p = tr.pointXZ(s, d);
      return this.sampleGrid(this.gForest, 1, 0, p.x, p.z);
    };
    for (let s = 10; s < tr.length - 10; s += 2) {
      const hw = tr.halfWidthAt(s);
      const yaw = -tr.yawAt(s);
      // Roots poking out at the trail edges, lying along the trail.
      if (rng.chance(0.06)) put('root', s, (rng.chance(0.5) ? -1 : 1) * (hw + rng.range(0.4, 1.6)), rng.range(0.7, 1.1), 0.05, 0, yaw + rng.range(-0.5, 0.5));
      // Loose rocks on the edges.
      if (rng.chance(0.22)) put('pebble', s, (rng.chance(0.5) ? -1 : 1) * (hw + rng.range(0.3, 2.5)), rng.range(0.12, 0.35), 0.25);
      // Branches on the forest floor.
      if (rng.chance(0.18)) put('branch', s, (rng.chance(0.5) ? -1 : 1) * (hw + rng.range(0.8, 25)), rng.range(0.7, 1.3), 0.02);
      for (const side of [-1, 1]) {
        const d = side * (hw + 3 + Math.pow(rng.next(), 1.4) * 55);
        const f = forestAt(s, d);
        if (rng.chance(0.03 + 0.05 * f)) put('stump', s, d, rng.range(0.7, 1.2), 0.08);
        if (rng.chance(0.012 + 0.03 * f)) put('trunk', s, side * (hw + 5 + rng.next() * 50), rng.range(0.8, 1.2), 0.12, 0, rng.range(0, 6.28));
        // Ferns in clusters under the trees.
        if (rng.chance(0.25 * f)) {
          const n = rng.int(2, 6);
          for (let k = 0; k < n; k++) put('fern', s + rng.range(-3, 3), d + rng.range(-3, 3), rng.range(0.8, 1.5), 0.05);
        }
        // Boulders out in the open and on rocky slopes.
        if (rng.chance(0.02)) put('rock', s, side * (hw + 10 + rng.next() * 60), rng.range(0.6, 2.2), 0.3);
      }
    }
    const a = this.assets;
    const far = this.quality.propDistance;
    let n = 0;
    n += this.instance(a.scatter('root'), items.root, { cast: true, far });
    n += this.instance(a.rocks(), items.pebble, { cast: false, far: far * 0.6 });
    n += this.instance(a.scatter('branch'), items.branch, { cast: false, far: far * 0.6 });
    n += this.instance(a.scatter('stump'), items.stump, { cast: true, far: far * 1.5 });
    n += this.instance(a.scatter('trunk'), items.trunk, { cast: true, far: far * 1.5 });
    n += this.instance(a.scatter('fern'), items.fern, { cast: false, far });
    n += this.instance(a.rocks(), items.rock, { cast: true, far: 2000 });
    this.stats.props = n;
  }

  /** Grass clumps on open ground near the trail, in 30 m chunks. */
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
        const d = side * (hw + 0.7 + Math.pow(rng.next(), 1.3) * reach);
        tr.pointXZ(s, d, p);
        const gw = this.sampleGrid(this.gGrass, 1, 0, p.x, p.z);
        if (rng.next() > gw * gw * 1.2) continue;
        pts.push(p.x, this.heightAt(p.x, p.z) - 0.04, p.z, rng.range(0.7, 1.4) * (0.6 + 0.4 * gw), rng.range(0, 6.28));
      }
      this.grass.addChunk(pts);
    }
  }

  // ------------------------------------------------------------------ backdrop

  /** Forested ridges around the valley, far enough that the fog turns them blue-grey. */
  private buildBackdrop() {
    const tr = this.track;
    const mat = new MeshStandardMaterial({ color: 0x2f3a2c, roughness: 1 });
    const rockMat = new MeshStandardMaterial({ color: 0x5b5f62, roughness: 1 });
    const midX = (tr.px[0] + tr.px[tr.n - 1]) / 2;
    const midZ = (tr.pz[0] + tr.pz[tr.n - 1]) / 2;
    const span = Math.abs(tr.pz[tr.n - 1] - tr.pz[0]);
    const peaks = new Object3D();
    let seed = tr.seed;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + rnd() * 0.2;
      const r = span * 0.75 + 900 + rnd() * 600;
      const h = 380 + rnd() * 650;
      const w = 500 + rnd() * 500;
      const x = midX + Math.cos(a) * r * 0.8;
      const z = midZ + Math.sin(a) * r;
      const base = tr.yAtZ(z) - 60;
      const g = new ConeGeometry(w, h, 28, 10);
      // Uneven ridge lines instead of perfect cones.
      const p = g.attributes.position;
      const sd = tr.seed + i * 101;
      for (let k = 0; k < p.count; k++) {
        const px = p.getX(k);
        const py = p.getY(k);
        const pz = p.getZ(k);
        const n = fbm2(px * 0.004 + i, pz * 0.004, sd, 4);
        const f = 1 + n * 0.45;
        p.setXYZ(k, px * f, py + n * h * 0.12, pz * f);
      }
      g.computeVertexNormals();
      const cone = new Mesh(g, rnd() < 0.3 ? rockMat : mat);
      cone.position.set(x, base + h / 2, z);
      cone.rotation.y = rnd() * 3;
      peaks.add(cone);
    }
    this.group.add(peaks);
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

