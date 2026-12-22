import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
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
  type Material,
} from 'three/webgpu';
import { TRACK_STEP, type Track } from '../track/track';
import type { AssetLibrary } from '../assets/library';
import { bannerTexture } from '../assets/procedural';
import type { InstancePart } from '../assets/models';
import { smoothstep } from '../util/math';

/** Builds all static meshes for a track. Call dispose() before building another. */
export class World {
  readonly group = new Group();
  stats = { terrainVerts: 0, trees: 0, rocks: 0, drawables: 0, buildMs: 0 };

  constructor(private track: Track, private assets: AssetLibrary) {
    const t0 = performance.now();
    this.buildTerrain();
    this.buildRibbon();
    this.buildKickers();
    this.buildMarkers();
    this.buildGates();
    this.buildScatter();
    this.buildBackdrop();
    this.group.traverse((o) => {
      if ((o as Mesh).isMesh) this.stats.drawables++;
    });
    this.stats.buildMs = Math.round(performance.now() - t0);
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
    const pos = new Float32Array(rows * nc * 3);
    const uv = new Float32Array(rows * nc * 2);
    const col = new Float32Array(rows * nc * 3);
    const tmp = new Color();
    const grass = new Color(0.95, 1.0, 0.9);
    const dry = new Color(1.15, 1.0, 0.75);
    const rock = new Color(0.62, 0.62, 0.6);
    const dirt = new Color(1.05, 0.82, 0.62);
    const snow = new Color(2.2, 2.25, 2.4);
    const topY = tr.baseY[0];
    let hint = 0;
    for (let r = 0; r < rows; r++) {
      const z = z0 - r * rowStep;
      const { x: cx, i: ci } = this.xAtZ(z);
      for (let c = 0; c < nc; c++) {
        const off = offsets[c];
        const x = cx + off;
        const far = Math.abs(off) > 180;
        const nr = far ? tr.nearestScan(x, z, ci, 420) : tr.nearestScan(x, z, c === 0 ? ci : hint, 150);
        if (!far) hint = nr.idx;
        const sf = tr.heightFrom(x, z, nr, false);
        const ad = Math.abs(nr.d);
        const carve = 0.3 * (1 - smoothstep(sf.halfWidth, sf.halfWidth + 1.6, ad));
        const y = sf.h - carve;
        const k = (r * nc + c) * 3;
        pos[k] = x;
        pos[k + 1] = y;
        pos[k + 2] = z;
        uv[(r * nc + c) * 2] = x;
        uv[(r * nc + c) * 2 + 1] = z;
        // Colour: dirt shoulder near the track, dry patches, snow high up. Rock is set after normals.
        const shoulder = 1 - smoothstep(sf.halfWidth + 0.5, sf.halfWidth + 5, ad);
        const dryK = Math.max(0, Math.sin(x * 0.013 + z * 0.007) * Math.cos(z * 0.011)) * 0.8;
        tmp.copy(grass).lerp(dry, dryK).lerp(dirt, shoulder * 0.8);
        const snowK = smoothstep(topY - 40, topY + 60, y) * smoothstep(60, 140, ad);
        tmp.lerp(snow, snowK);
        col[k] = tmp.r;
        col[k + 1] = tmp.g;
        col[k + 2] = tmp.b;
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
    // Steep faces get rock colour.
    const nrm = g.attributes.normal;
    for (let i = 0; i < nrm.count; i++) {
      const ny = nrm.getY(i);
      const rk = 1 - smoothstep(0.72, 0.86, ny);
      col[i * 3] = col[i * 3] * (1 - rk) + rock.r * rk;
      col[i * 3 + 1] = col[i * 3 + 1] * (1 - rk) + rock.g * rk;
      col[i * 3 + 2] = col[i * 3 + 2] * (1 - rk) + rock.b * rk;
    }
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.computeBoundingSphere();
    const m = new Mesh(g, this.assets.material('grass', { vertexColors: true }));
    m.receiveShadow = true;
    m.name = 'terrain';
    this.group.add(m);
    this.stats.terrainVerts = rows * nc;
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
    const col = new Float32Array(ns * nl * 3);
    const p = { x: 0, z: 0 };
    for (let i = 0; i < ns; i++) {
      const s = i * step;
      const hw = tr.halfWidthAt(s);
      for (let l = 0; l < nl; l++) {
        const f = lanes[l];
        const d = f * hw + (Math.abs(f) > 1 ? Math.sign(f) * 0.35 : 0);
        tr.pointXZ(s, d, p);
        const y = tr.trackSurfaceY(s, d) + 0.03;
        const k = (i * nl + l) * 3;
        pos[k] = p.x;
        pos[k + 1] = y;
        pos[k + 2] = p.z;
        uv[(i * nl + l) * 2] = d;
        uv[(i * nl + l) * 2 + 1] = s;
        // Darker, rougher edges; a worn racing line in the middle.
        const edge = smoothstep(0.55, 1.1, Math.abs(f));
        const line = 1 - smoothstep(0, 0.4, Math.abs(f - 0.1 * Math.sin(s * 0.05)));
        const v = 1.0 - edge * 0.25 + line * 0.08;
        col[k] = v;
        col[k + 1] = v * 0.98;
        col[k + 2] = v * 0.96;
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
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new Mesh(g, this.assets.material('dirt', { vertexColors: true }));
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
        // top surface
        quad(top[i][0], top[i][1], top[i + 1][0], top[i + 1][1], [0, s0], [k.width, s0], [0, s1], [k.width, s1]);
        // sides
        quad(bot[i][0], top[i][0], bot[i + 1][0], top[i + 1][0], [s0, 0], [s0, 1], [s1, 0], [s1, 1]);
        quad(top[i][1], bot[i][1], top[i + 1][1], bot[i + 1][1], [s0, 1], [s0, 0], [s1, 1], [s1, 0]);
      }
      // lip face
      const L = segs;
      quad(top[L][0], top[L][1], bot[L][0], bot[L][1], [0, k.height], [k.width, k.height], [0, 0], [k.width, 0]);
    }
    if (!pos.length) return;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    const mat = this.assets.material('wood').clone();
    mat.userData.shared = false;
    mat.side = DoubleSide;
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
    const poleGeo = new CylinderGeometry(0.05, 0.06, 1.3, 6);
    poleGeo.translate(0, 0.65, 0);
    const flagGeo = new ConeGeometry(0.16, 0.42, 6);
    flagGeo.translate(0, 1.4, 0);
    const poleMat = new MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 });
    const flagMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, emissive: 0x220800 });
    const poles = new InstancedMesh(poleGeo, poleMat, count);
    const flags = new InstancedMesh(flagGeo, flagMat, count);
    const m = new Matrix4();
    const p = { x: 0, z: 0 };
    const orange = new Color(0xff6a1a);
    const blue = new Color(0x1f6fff);
    let i = 0;
    for (let s = 6; s < tr.length - 6 && i < count; s += spacing) {
      for (const side of [-1, 1]) {
        const d = side * (tr.halfWidthAt(s) + 0.9);
        tr.pointXZ(s, d, p);
        const y = tr.surface(p.x, p.z, s / TRACK_STEP, false).h;
        m.makeTranslation(p.x, y, p.z);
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

  // ------------------------------------------------------------------ trees and rocks

  private instanceChunks(kind: 'tree' | 'rock', variants: InstancePart[][], cast: boolean) {
    const tr = this.track;
    const obs = tr.obstacles.filter((o) => o.kind === kind);
    const chunk = 320;
    const buckets = new Map<string, typeof obs>();
    for (const o of obs) {
      const v = o.variant % variants.length;
      const key = `${Math.floor(o.z / chunk)}:${v}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(o);
    }
    const m = new Matrix4();
    const q = new Quaternion();
    const sc = new Vector3();
    const tp = new Vector3();
    const up = new Vector3(0, 1, 0);
    for (const [key, list] of buckets) {
      const v = Number(key.split(':')[1]);
      for (const part of variants[v]) {
        const im = new InstancedMesh(part.geometry, part.material as Material, list.length);
        list.forEach((o, i) => {
          q.setFromAxisAngle(up, o.rot);
          sc.setScalar(o.scale);
          tp.set(o.x, o.y - (kind === 'rock' ? 0.3 * o.scale : 0.1), o.z);
          m.compose(tp, q, sc);
          im.setMatrixAt(i, m);
        });
        im.computeBoundingSphere();
        im.castShadow = cast;
        im.receiveShadow = kind === 'rock';
        this.group.add(im);
      }
    }
    return obs.length;
  }

  private buildScatter() {
    this.stats.trees = this.instanceChunks('tree', this.assets.trees(), true);
    this.stats.rocks = this.instanceChunks('rock', this.assets.rocks(), true);
  }

  // ------------------------------------------------------------------ backdrop

  private buildBackdrop() {
    const tr = this.track;
    const mat = new MeshStandardMaterial({ color: 0x7d8aa0, roughness: 1, flatShading: true });
    const snowMat = new MeshStandardMaterial({ color: 0xf4f7ff, roughness: 0.8, flatShading: true });
    const midX = (tr.px[0] + tr.px[tr.n - 1]) / 2;
    const midZ = (tr.pz[0] + tr.pz[tr.n - 1]) / 2;
    const span = Math.abs(tr.pz[tr.n - 1] - tr.pz[0]);
    const peaks = new Object3D();
    let seed = tr.seed;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + rnd() * 0.2;
      const r = span * 0.75 + 900 + rnd() * 600;
      const h = 500 + rnd() * 700;
      const w = 400 + rnd() * 400;
      const x = midX + Math.cos(a) * r * 0.8;
      const z = midZ + Math.sin(a) * r;
      const base = tr.yAtZ(z) - 60;
      const cone = new Mesh(new ConeGeometry(w, h, 7, 1), mat);
      cone.position.set(x, base + h / 2, z);
      cone.rotation.y = rnd() * 3;
      const cap = new Mesh(new ConeGeometry(w * 0.3, h * 0.3, 7, 1), snowMat);
      cap.position.set(0, h * 0.35 + 1, 0);
      cone.add(cap);
      peaks.add(cone);
    }
    this.group.add(peaks);
  }

  dispose() {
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
