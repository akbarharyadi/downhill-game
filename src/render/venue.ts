import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  Object3D,
  SRGBColorSpace,
  Vector3,
  type Camera,
  type Material,
} from 'three/webgpu';
import type { Track } from '../track/track';
import type { AssetLibrary, VenueFiles } from '../assets/library';
import type { RaceCourse } from '../race/course';
import { formatTime } from '../util/math';
import { Rng } from '../util/rng';
import type { Quality } from './renderer';
import type { World } from './world';
import { Crowd } from './crowd';
import { crowdLevel, planCrowd, type CrowdPlan } from './crowdPlan';
import { ARENA, FENCE_OFFSET, venueZones, type VenueZones } from './venueLayout';
import { flagMaterial, lampOff, lampOn, screenMaterial, venueMaterial, venueTeam } from './venueMaterials';

/**
 * The race venue: the Blender start gate, finish arena and course dressing, and the crowd. It replaces the code-made hut,
 * the board, the stakes and the tape when the venue files loaded (RaceProps and World keep the code-made props as the fallback).
 * It is only visual. The track, the physics and the AI do not know about it.
 */

/** Result lines for the board in the finish arena. */
export interface BoardRow {
  name: string;
  time: number;
}

/** Colours of the start lights. */
const RED = 0xff2412;
const GREEN = 0x2dff55;

const _a = new Vector3();
const _b = new Vector3();
const _x = new Vector3();
const _y = new Vector3();
const _z = new Vector3();
const _up = new Vector3(0, 1, 0);
const _m = new Matrix4();
const _bb = new Box3();
const _sh = new Matrix4();

/** Matrix with the origin at `a`, local +X toward `b` (scaled by |ab| / refLen), local +Y as close to up as possible. */
function spanMatrix(out: Matrix4, a: Vector3, b: Vector3, refLen: number): Matrix4 {
  _x.subVectors(b, a);
  const len = _x.length();
  _x.divideScalar(Math.max(len, 1e-4));
  _z.crossVectors(_x, _up);
  if (_z.lengthSq() < 1e-6) _z.set(0, 0, 1);
  _z.normalize();
  _y.crossVectors(_z, _x);
  out.makeBasis(_x.multiplyScalar(len / refLen), _y, _z);
  return out.setPosition(a);
}

function mesh(root: Object3D, name: string): Mesh | null {
  const o = root.getObjectByName(name) as Mesh | undefined;
  return o && o.isMesh ? o : null;
}

/** Debug switch: when `fail` is set, the Venue constructor throws (tests the fallback to the code-made props). */
export const venueDebug = { fail: false };

export class Venue {
  readonly group = new Group();
  readonly plan: CrowdPlan;
  private files: VenueFiles;
  private zones: VenueZones;
  private materials = new Map<Material, MeshStandardNodeMaterial>();
  private own: Material[] = [];
  private instanced: InstancedMesh[] = [];
  private crowd: Crowd | null = null;

  // Start sequence.
  private lamps: MeshStandardNodeMaterial[] = [];
  private gateBar: Object3D | null = null;
  private gateOpen = 0;
  private gateOpening = false;
  private clock: { canvas: HTMLCanvasElement; tex: CanvasTexture; text: string } | null = null;
  private goAge = -1;
  private lastBeep: { k: number; shorts: number; text: string } | null = null;

  // Finish board.
  private board: { canvas: HTMLCanvasElement; tex: CanvasTexture } | null = null;
  private hot: { name: string; time: number } | null = null;
  private rows: BoardRow[] = [];
  private boardKey = '';
  // Grounding report (debug): where the pieces stand.
  private startY = NaN;
  /** Footprints of the structures beside the arena (venue-local x, z), where no spectator stands. */
  private footprints: { x0: number; x1: number; z0: number; z1: number }[] = [];
  private pieces: { name: string; mx: number; mz: number; c: number; box: Box3 }[] = [];

  constructor(
    private track: Track,
    assets: AssetLibrary,
    private world: World,
    quality: Quality,
    private course: RaceCourse,
  ) {
    this.files = assets.venue();
    this.zones = venueZones(track, course);
    if (this.files.start) this.buildStart(this.files.start.scene);
    if (this.files.finish) this.buildFinish(this.files.finish.scene);
    if (this.files.dressing) this.buildDressing(this.files.dressing.scene);
    // The crowd stands where no structure and no tree is (the structures are placed first).
    this.plan = planCrowd({
      track,
      course,
      ground: (s, d) => world.groundSD(s, d),
      blocked: (x, z, r) => world.blockedAt(x, z, r),
      keepClear: (s, d) => this.keepClear(s, d),
    });
    this.crowd = Crowd.create(this.files, this.plan, quality);
    if (this.crowd) this.group.add(this.crowd.group);
    this.resetStart();
    this.drawBoard();
  }

  /** True when any venue file loaded (the code-made props are the fallback otherwise). */
  static available(files: VenueFiles): { start: boolean; finish: boolean; dressing: boolean } {
    return { start: !!files.start, finish: !!files.finish, dressing: !!files.dressing };
  }

  /** The finish arena structures and the start hut: no spectator stands there. */
  private keepClear(s: number, d: number): boolean {
    const f = this.track.finishS;
    const ad = Math.abs(d);
    // The timing board, the marshal tent and the podium (venue x is -d).
    for (const b of this.footprints) if (s > f + b.z0 - 0.8 && s < f + b.z1 + 0.8 && -d > b.x0 - 0.8 && -d < b.x1 + 0.8) return true;
    // The tape of the run-in and the arena has no crowd on the track side.
    if (ad < ARENA.halfWidth && s > f - ARENA.back - 2 && s < f + ARENA.front - 1) return true;
    return false;
  }

  // ------------------------------------------------------------------ helpers

  private convert(root: Object3D, matte = false) {
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const src = m.material as Material;
      let conv = this.materials.get(src);
      if (!conv) {
        conv = venueMaterial(src, { matte });
        this.materials.set(src, conv);
        this.own.push(conv);
      }
      m.material = conv;
      m.castShadow = true;
      m.receiveShadow = true;
    });
  }

  private place(root: Object3D, s: number, d: number, y: number) {
    const p = this.track.pointXZ(s, d);
    root.position.set(p.x, y, p.z);
    // The track runs along (sin a, -cos a) and its side axis d along (cos a, sin a) (a = yaw). The venue files run along +Z with
    // +X to the left of the riders, so the file's X is -d and the rotation is pi - a.
    root.rotation.y = Math.PI - this.track.yawAt(s);
    this.group.add(root);
  }

  private canvasTexture(w: number, h: number) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 4;
    this.own.push({ dispose: () => tex.dispose() } as Material);
    return { canvas, tex };
  }

  // ------------------------------------------------------------------ start

  private buildStart(scene: Object3D) {
    const tr = this.track;
    const root = scene.clone(true);
    root.name = 'venue_start';
    // The riders start on the ground at the start line, so the deck stands flush with it. The roll-in ramp, the stairs and the
    // scaffold would sink 1.5 to 2.7 m into the ground (USAGE.md of the venue assets: hide the ramp when riders start on the ground).
    for (const n of ['start_ramp', 'start_stairs', 'start_scaffold']) {
      const o = root.getObjectByName(n);
      if (o) o.visible = false;
    }
    this.convert(root);
    // Lamps: each has its own material (M_ClockLight_N).
    for (let i = 1; i <= 6; i++) {
      const o = mesh(root, `clock_light_${i}`);
      const shared = o?.material as MeshStandardNodeMaterial | undefined;
      if (!o || !shared) continue;
      // The file's six lamp materials are identical, so the optimiser merged them: each lamp gets its own copy.
      const m = shared.clone();
      o.material = m;
      this.own.push(m);
      this.lamps.push(m);
    }
    const display = mesh(root, 'clock_display');
    if (display) {
      this.clock = { ...this.canvasTexture(512, 300), text: '\u0000' };
      const sm = screenMaterial(this.clock.tex);
      this.own.push(sm);
      display.material = sm;
      display.castShadow = false;
    }
    this.gateBar = root.getObjectByName('gate_bar') ?? null;
    // The deck top is the rider's ground height at the line (+3 cm: the ground has no more than about 1 cm of bumps there).
    this.startY = tr.centreY(tr.startS) + 0.03;
    this.place(root, tr.startS, 0, this.startY);
  }

  /** Reset the start gate: lamps off, the bar down, the clock on "READY". */
  resetStart() {
    this.lamps.forEach(lampOff);
    this.gateOpen = 0;
    this.gateOpening = false;
    this.goAge = -1;
    this.lastBeep = null;
    if (this.gateBar) this.gateBar.rotation.z = 0;
    this.drawClock('READY', 80);
  }

  /** The seed of the track this venue stands on. */
  get trackSeed(): number {
    return this.track.seed;
  }

  /** The state that a rebuild for the same track (a quality change in a race) must keep: the start sequence and the board. */
  keepState() {
    return { beep: this.lastBeep, gateOpen: this.gateOpen, gateOpening: this.gateOpening, goAge: this.goAge, clock: this.clock?.text ?? '', hot: this.hot, rows: this.rows };
  }

  restoreState(st: ReturnType<Venue['keepState']>) {
    this.hot = st.hot;
    this.rows = st.rows;
    this.drawBoard();
    if (st.beep) this.startBeep(st.beep.k, st.beep.shorts, st.beep.text);
    if (st.clock !== '\u0000') this.drawClock(st.clock, st.clock === 'READY' ? 80 : st.clock.length > 2 ? 150 : 210);
    this.gateOpen = st.gateOpen;
    this.gateOpening = st.gateOpening;
    this.goAge = st.goAge;
    this.setBar();
    // The lamps went out already when the GO text had its three seconds.
    if (st.goAge < 0) this.lamps.forEach(lampOff);
  }

  /** The bar follows `gateOpen`: a quick lift with a small overshoot. */
  private setBar() {
    if (!this.gateBar) return;
    const k = this.gateOpen;
    this.gateBar.rotation.z = k <= 0 ? 0 : (Math.PI / 2) * (1 - Math.pow(1 - k, 3)) * (1 + 0.04 * Math.sin(k * Math.PI));
  }

  /**
   * One beep of the start sequence. `k` is the number of the short beep (1 to `shorts`), or `shorts + 1` for the long beep.
   * The lamps 1 to k light red on the short beeps; on the long beep lamp 6 turns green and the bar lifts.
   */
  startBeep(k: number, shorts: number, text: string) {
    const long = k > shorts;
    this.lastBeep = { k, shorts, text };
    this.lamps.forEach((m, i) => {
      if (long) {
        if (i === 5) lampOn(m, GREEN, 7);
        else lampOff(m);
      } else if (i < k) lampOn(m, RED, 6);
      else lampOff(m);
    });
    if (long) {
      this.gateOpening = true;
      this.goAge = 0;
    }
    this.drawClock(text, text.length > 2 ? 150 : 210);
  }

  private drawClock(text: string, size: number) {
    const c = this.clock;
    if (!c || c.text === text) return;
    c.text = text;
    const g = c.canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#060805';
    g.fillRect(0, 0, c.canvas.width, c.canvas.height);
    g.fillStyle = text === 'GO' ? '#37ff63' : text === 'READY' ? '#ff9a1f' : '#ff3b22';
    g.font = `900 ${size}px ui-monospace, Consolas, monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, c.canvas.width / 2, c.canvas.height / 2 + 6);
    c.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ finish

  private buildFinish(scene: Object3D) {
    const tr = this.track;
    const f = tr.finishS;
    const root = scene.clone(true);
    root.name = 'venue_finish';
    this.convert(root);
    root.updateMatrixWorld(true);
    // The file has one top node (`venue_finish`) that holds the pieces.
    const top = root.children.length === 1 && !(root.children[0] as Mesh).isMesh ? root.children[0] : root;
    // Every piece follows the ground under its footprint: a shear (y += mx x + mz z + c) puts the whole base on the ground, so
    // a barrier on a slope tilts with it and the big structures (arch, timing board, tent) reach the ground with both legs.
    // The members of one structure share a plane.
    const GROUPS: [RegExp, string][] = [
      [/^finish_arch/, 'arch'],
      [/^(timing_board|board_screen)/, 'board'],
      [/^marshal_tent/, 'tent'],
    ];
    const groups = new Map<string, Object3D[]>();
    for (const o of [...top.children]) {
      if (o.name === 'finish_line_decal') continue;
      const key = GROUPS.find(([re]) => re.test(o.name))?.[1] ?? o.name;
      const list = groups.get(key);
      if (list) list.push(o);
      else groups.set(key, [o]);
    }
    // The track puts collision trees 6 to 12 m from the trail: the board, the tent and the podium move along the arena to a spot
    // without a trunk under them (the first free one near the file's place).
    for (const key of ['board', 'tent', 'hot_seat']) {
      const list = groups.get(key);
      if (!list) continue;
      const box = new Box3();
      for (const o of list) {
        _bb.setFromObject(o);
        if (_bb.min.y < 0.45) box.union(_bb);
      }
      // Score of a place: trunks under the footprint count 4, trunks in front of the board count 1 (the board must be seen).
      const cxm = (box.min.x + box.max.x) / 2;
      const face = new Vector3(0, 0, -1).applyQuaternion(list[0].quaternion);
      const score = (dx: number, dz: number) => {
        let n = 0;
        for (const o of this.footprints) if (box.min.x + dx < o.x1 + 0.5 && box.max.x + dx > o.x0 - 0.5 && box.min.z + dz < o.z1 + 0.5 && box.max.z + dz > o.z0 - 0.5) n += 100;
        for (let x = box.min.x + dx; x <= box.max.x + dx + 0.01; x += 1.1)
          for (let z = box.min.z + dz; z <= box.max.z + dz + 0.01; z += 1.1) {
            const p = tr.pointXZ(f + z, -x);
            if (this.world.blockedAt(p.x, p.z, 0.8)) n += 4;
          }
        // The board faces along its own -Z (turned toward the run-out): the 9 m in front of it should be open.
        if (key === 'board') {
          const ccx = (box.min.x + box.max.x) / 2 + dx;
          const ccz = (box.min.z + box.max.z) / 2 + dz;
          for (let k = 1.5; k <= 9; k += 1.5)
            for (const u of [-2.5, 0, 2.5]) {
              const x = ccx + face.x * k + -face.z * u;
              const z = ccz + face.z * k + face.x * u;
              const p = tr.pointXZ(f + z, -x);
              if (this.world.blockedAt(p.x, p.z, 0.8)) n += 1;
            }
        }
        return n;
      };
      const tries: [number, number][] = [[0, 0]];
      // The board stands turned toward the run-out (the file's yaw), so it only slides along its own side.
      for (const side of key === 'board' ? [0] : [0, -2 * cxm]) for (const dz of [0, 2, -2, 4, -4, 6, -6, 8, 10]) for (const dx of [0, 1.5, -1.5, 3]) if (side || dx || dz) tries.push([side + dx, dz]);
      let hit = tries[0];
      let best = score(0, 0);
      for (const tr2 of tries) {
        if (best === 0) break;
        const s = score(tr2[0], tr2[1]);
        if (s < best) {
          best = s;
          hit = tr2;
        }
      }
      if (hit && (hit[0] || hit[1])) {
        for (const o of list) {
          o.position.x += hit[0];
          o.position.z += hit[1];
          o.updateMatrixWorld(true);
        }
        box.translate(_a.set(hit[0], 0, hit[1]));
      }
      this.footprints.push({ x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z });
    }
    for (const [name, list] of groups) {
      const box = new Box3();
      for (const o of list) {
        _bb.setFromObject(o);
        if (_bb.min.y < 0.45) box.union(_bb);
      }
      if (box.isEmpty()) continue;
      const w = box.max.x - box.min.x;
      const l = box.max.z - box.min.z;
      const g = (x: number, z: number) => this.world.groundSD(f + z, -x);
      const g00 = g(box.min.x, box.min.z);
      const g10 = g(box.max.x, box.min.z);
      const g01 = g(box.min.x, box.max.z);
      const g11 = g(box.max.x, box.max.z);
      const clamp = (v: number) => Math.max(-0.7, Math.min(0.7, v));
      const mx = w > 0.3 ? clamp((g10 + g11 - g00 - g01) / (2 * w)) : 0;
      const mz = l > 0.3 ? clamp((g01 + g11 - g00 - g10) / (2 * l)) : 0;
      const cx = (box.min.x + box.max.x) / 2;
      const cz = (box.min.z + box.max.z) / 2;
      // Plane through the centre (mean ground), then lowered to the lowest ground under the footprint.
      let c = (g00 + g10 + g01 + g11) / 4 - mx * cx - mz * cz;
      let low = 0;
      for (let i = 0; i <= 6; i++)
        for (let j = 0; j <= 4; j++) {
          const x = box.min.x + (w * i) / 6;
          const z = box.min.z + (l * j) / 4;
          low = Math.min(low, g(x, z) - (mx * x + mz * z + c));
        }
      c += low;
      _m.set(1, 0, 0, 0, mx, 1, mz, c, 0, 0, 1, 0, 0, 0, 0, 1);
      for (const o of list) {
        o.updateMatrix();
        o.matrix.premultiply(_m);
        o.matrixAutoUpdate = false;
      }
      this.pieces.push({ name, mx, mz, c, box });
    }
    // The line follows the ground (the file's flat decal would sink into bumps).
    const decal = mesh(root, 'finish_line_decal');
    if (decal) {
      decal.visible = false;
      this.group.add(this.groundStrip(decal, f));
    }
    // The timing board shows the hot seat and the results.
    const screen = mesh(root, 'board_screen');
    if (screen) {
      this.board = this.canvasTexture(1024, 573);
      const sm = screenMaterial(this.board.tex);
      sm.side = DoubleSide;
      this.own.push(sm);
      screen.material = sm;
      screen.castShadow = false;
    }
    this.mergeInstances(top);
    this.place(root, f, 0, 0);
  }

  /** A strip of the painted finish line that follows the ground (8.6 m wide, 12 cm deep). */
  private groundStrip(decal: Mesh, f: number): Mesh {
    const tr = this.track;
    const src = decal.geometry.getAttribute('uv');
    // The colour of the line: the middle of the texture area the file's decal uses.
    let u = 0;
    let v = 0;
    for (let i = 0; i < src.count; i++) {
      u += src.getX(i);
      v += src.getY(i);
    }
    u /= src.count;
    v /= src.count;
    const nx = 48;
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= nx; i++) {
      const d = -4.3 + (8.6 * i) / nx;
      for (const ds of [-0.06, 0.06]) {
        const p = tr.pointXZ(f + ds, d);
        pos.push(p.x, this.world.groundSD(f + ds, d) + 0.035, p.z);
        uv.push(u, v);
      }
      if (i < nx) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new Mesh(g, decal.material);
    (m.material as Material).polygonOffset = true;
    (m.material as Material).polygonOffsetFactor = -2;
    m.receiveShadow = true;
    m.name = 'finish_line';
    return m;
  }

  /** Nodes that share a mesh and a material become one InstancedMesh (barriers, bales, pads). */
  private mergeInstances(root: Object3D) {
    const groups = new Map<string, Mesh[]>();
    for (const o of [...root.children]) {
      const m = o as Mesh;
      if (!m.isMesh || !m.visible) continue;
      const key = `${m.geometry.uuid}|${(m.material as Material).uuid}`;
      const list = groups.get(key);
      if (list) list.push(m);
      else groups.set(key, [m]);
    }
    for (const list of groups.values()) {
      if (list.length < 3) continue;
      const first = list[0];
      const im = new InstancedMesh(first.geometry, first.material, list.length);
      list.forEach((m, i) => {
        if (m.matrixAutoUpdate) m.updateMatrix();
        im.setMatrixAt(i, m.matrix);
        m.removeFromParent();
      });
      im.castShadow = true;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      im.name = first.name;
      root.add(im);
      this.instanced.push(im);
    }
  }

  /** The finish board: the hot seat on top, then the results of this run. */
  setHotSeat(hot: { name: string; time: number } | null) {
    this.hot = hot;
    this.drawBoard();
  }

  setResults(rows: BoardRow[]) {
    this.rows = rows.slice(0, 4);
    this.drawBoard();
  }

  private drawBoard() {
    const b = this.board;
    if (!b) return;
    const key = `${this.hot?.name}|${this.hot?.time}|${this.rows.map((r) => `${r.name}:${r.time}`).join(',')}`;
    if (key === this.boardKey) return;
    this.boardKey = key;
    const g = b.canvas.getContext('2d');
    if (!g) return;
    const W = b.canvas.width;
    const H = b.canvas.height;
    g.fillStyle = '#0b0f15';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#ff5a1f';
    g.fillRect(0, 0, W, 96);
    g.fillStyle = '#fff';
    g.font = 'italic 900 70px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillText('HOT SEAT', W / 2, 72);
    g.fillStyle = '#ffd23f';
    g.font = 'italic 800 84px system-ui, sans-serif';
    g.fillText(this.hot ? this.hot.name : 'Empty', W / 2, 190);
    g.fillStyle = '#fff';
    g.font = '700 104px ui-monospace, Consolas, monospace';
    g.fillText(this.hot ? formatTime(this.hot.time) : '--:--.--', W / 2, 300);
    g.fillStyle = '#26303d';
    g.fillRect(40, 330, W - 80, 4);
    g.font = '700 46px ui-monospace, Consolas, monospace';
    g.textAlign = 'left';
    const rows = this.rows;
    if (!rows.length) {
      g.fillStyle = '#7b8798';
      g.fillText('Waiting for riders', 60, 410);
    }
    rows.forEach((r, i) => {
      const y = 392 + i * 54;
      g.fillStyle = i === 0 ? '#ffd23f' : '#e8edf3';
      g.fillText(`${i + 1}`, 60, y);
      g.fillText(r.name.slice(0, 14), 120, y);
      g.textAlign = 'right';
      g.fillText(formatTime(r.time), W - 60, y);
      g.textAlign = 'left';
    });
    b.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ course dressing

  private buildDressing(scene: Object3D) {
    const tr = this.track;
    const piece = (name: string) => mesh(scene, name);
    const inst = (name: string, n: number, cast = false): InstancedMesh | null => {
      const src = piece(name);
      if (!src || n <= 0) return null;
      let mat = this.materials.get(src.material as Material);
      if (!mat) {
        mat = venueMaterial(src.material as Material);
        this.materials.set(src.material as Material, mat);
        this.own.push(mat);
      }
      const im = new InstancedMesh(src.geometry, mat, n);
      im.count = 0;
      im.castShadow = cast;
      im.receiveShadow = true;
      im.name = name;
      this.group.add(im);
      this.instanced.push(im);
      return im;
    };
    const push = (im: InstancedMesh | null, m: Matrix4) => {
      if (im) im.setMatrixAt(im.count++, m);
    };
    const done = (...list: (InstancedMesh | null)[]) => {
      for (const im of list) {
        if (!im) continue;
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
      }
    };
    const ground = (s: number, d: number, out: Vector3) => {
      const p = tr.pointXZ(s, d);
      return out.set(p.x, this.world.groundSD(s, d), p.z);
    };

    // --- Tape and posts: where the world planned them (corridor rules are in World.buildTape).
    const plan = this.world.tapePlan;
    const posts = inst('fence_post', (plan?.stakes.length ?? 0) + (plan?.spans.length ?? 0) * 2);
    const tape = inst('tape_segment_4m', (plan?.spans.length ?? 0) * 2);
    if (plan) {
      for (const st of plan.stakes) push(posts, _m.makeTranslation(st.x, st.y - 0.02, st.z));
      for (const sp of plan.spans) {
        _a.set(sp.ax, sp.ay, sp.az);
        _b.set(sp.bx, sp.by, sp.bz);
        const n = Math.max(1, Math.ceil(_a.distanceTo(_b) / 5.2));
        for (let k = 0; k < n; k++) {
          const p0 = new Vector3().lerpVectors(_a, _b, k / n);
          const p1 = new Vector3().lerpVectors(_a, _b, (k + 1) / n);
          push(tape, spanMatrix(_m, p0, p1, 4));
          // Extra posts between the planned ones (the tape stays near 4 to 5 m per piece).
          if (k > 0) push(posts, _m.makeTranslation(p0.x, p0.y - 0.02, p0.z));
        }
      }
    }
    done(posts, tape);

    // --- Orange mesh fence at the start, the splits and the run-in to the finish.
    const fences = this.zones.fences;
    let nSeg = 0;
    for (const z of fences) nSeg += Math.ceil((z.b - z.a) / 3.9) * 2 + 2;
    const fence = inst('mesh_fence_4m', nSeg);
    const fencePosts = inst('mesh_fence_post', nSeg + 4);
    const banners = ['banner_panel_stripes', 'banner_panel_chevron', 'banner_panel_halftone', 'banner_panel_blank'].map((n) => inst(n, 24));
    const eyelets = inst('banner_eyelets', 24);
    const rng = new Rng(tr.seed ^ 0x3b7a);
    let bannerNo = 0;
    const banner = (s: number, side: number) => {
      const im = banners[bannerNo++ % banners.length];
      const d = side * (tr.halfWidthAt(s) + FENCE_OFFSET + 0.06);
      const c = ground(s, d, _a);
      // Facing the track: local +Z toward the centre line. The panel is double-sided, so only the yaw matters.
      // The panel is 3 m along local X: put X along the track (the panel is double-sided).
      _m.makeRotationY(Math.PI / 2 - tr.yawAt(s)).setPosition(c);
      push(im, _m);
      push(eyelets, _m);
    };
    for (const z of fences) {
      for (const side of [-1, 1]) {
        let prev: Vector3 | null = null;
        const step = (z.b - z.a) / Math.ceil((z.b - z.a) / 3.9);
        for (let s = z.a; s <= z.b + 0.01; s += step) {
          const cur = ground(s, side * (tr.halfWidthAt(s) + FENCE_OFFSET), new Vector3());
          // Corners: a straight piece would cut inside the corridor, so the fence stops there.
          const ok = Math.abs(tr.curvatureAt(s)) < 0.02;
          if (prev && ok) push(fence, spanMatrix(_m, prev, cur, 4));
          if (ok) push(fencePosts, _m.makeTranslation(cur.x, cur.y - 0.02, cur.z));
          prev = ok ? cur : null;
        }
      }
    }
    // Banner panels on the fence: two at the start, one at each split, two on the run-in.
    banner(tr.startS + 6, -1);
    banner(tr.startS + 6, 1);
    this.course.splits.forEach((s, i) => banner(s - 6, i % 2 ? -1 : 1));
    banner(tr.finishS - 30, -1);
    banner(tr.finishS - 30, 1);
    done(fence, fencePosts, eyelets, ...banners);

    // --- Split arches.
    const arch = inst('split_arch', this.course.splits.length, true);
    const archBanner = inst('split_arch_banner', this.course.splits.length, true);
    for (const s of this.course.splits) {
      // The legs stand 6.5 m apart: on a banked stretch a shear (y += m x) brings both legs to the ground. Local x is d.
      const gl = this.world.groundSD(s, -3.25);
      const gr = this.world.groundSD(s, 3.25);
      const m = Math.max(-0.8, Math.min(0.8, (gr - gl) / 6.5));
      const p = tr.pointXZ(s, 0);
      _m.makeRotationY(-tr.yawAt(s));
      _m.multiply(_sh.set(1, 0, 0, 0, m, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1));
      _m.setPosition(p.x, (gl + gr) / 2, p.z);
      push(arch, _m);
      push(archBanner, _m);
    }
    done(arch, archBanner);

    // --- Flags at the edges of the crowd spots (wind from the `_wind` vertex attribute).
    const flagSrc = [piece('flag_feather'), piece('flag_rect')];
    const flagMats = flagSrc.map((m) => {
      if (!m) return null;
      const fm = flagMaterial(m.material as Material);
      this.own.push(fm);
      return fm;
    });
    const flag = (kind: number, s: number, side: number, off: number) => {
      const src = flagSrc[kind];
      const mat = flagMats[kind];
      if (!src || !mat) return;
      const d = side * (tr.halfWidthAt(s) + off);
      const fl = new Mesh(src.geometry, mat);
      ground(s, d, _a);
      fl.position.copy(_a);
      // The cloth extends along local +Z: let it stream down the course.
      fl.rotation.y = Math.PI - tr.yawAt(s) + (rng.chance(0.5) ? 0 : 0.12);
      fl.castShadow = true;
      this.group.add(fl);
    };
    flag(1, tr.startS - 12.5, -1, FENCE_OFFSET + 0.3);
    flag(1, tr.startS + 17, 1, FENCE_OFFSET + 0.3);
    flag(0, tr.startS - 12.5, 1, FENCE_OFFSET + 0.3);
    flag(0, tr.startS + 17, -1, FENCE_OFFSET + 0.3);
    this.course.splits.forEach((s, i) => {
      flag(i % 2, s - 15, i % 2 ? -1 : 1, FENCE_OFFSET + 0.3);
      flag((i + 1) % 2, s + 14, i % 2 ? 1 : -1, FENCE_OFFSET + 0.3);
    });
    for (const side of [-1, 1]) flag(0, tr.finishS - 12, side, FENCE_OFFSET + 0.3);
  }

  // ------------------------------------------------------------------ per frame

  /**
   * Per rendered frame. `riderS` is the local rider's position on the course (cheers when the rider passes), `moving` is
   * false while the rider stands (the countdown).
   */
  update(dt: number, camera: Camera, riderS: number, moving: boolean) {
    if (this.gateOpening && this.gateBar) {
      this.gateOpen = Math.min(1, this.gateOpen + dt / 0.35);
      this.setBar();
      if (this.gateOpen >= 1) this.gateOpening = false;
    }
    if (this.goAge >= 0) {
      this.goAge += dt;
      if (this.goAge > 3) {
        this.goAge = -1;
        this.lamps.forEach(lampOff);
        this.drawClock('', 100);
      }
    }
    this.crowd?.update(dt, camera, riderS, moving);
  }

  /** 0..1: how loud the crowd is at track position `s` (the crowd loop of the audio). */
  crowdLevel(s: number): number {
    return crowdLevel(this.plan.spots, s);
  }

  /**
   * Debug: how the structures stand on the ground. `pokeMax`: the most the ground rises above the base of a piece (it sinks in
   * by that much); `liftMax`: the most the base stands above the ground. The start deck is checked on its footprint.
   */
  groundReport() {
    const tr = this.track;
    const f = tr.finishS;
    let pokeMax = 0;
    let liftMax = 0;
    let worst = '';
    let worstLift = '';
    for (const p of this.pieces) {
      for (let i = 0; i <= 6; i++)
        for (let j = 0; j <= 6; j++) {
          const x = p.box.min.x + ((p.box.max.x - p.box.min.x) * i) / 6;
          const z = p.box.min.z + ((p.box.max.z - p.box.min.z) * j) / 6;
          const g = this.world.groundSD(f + z, -x);
          // The plane is the base of the piece; a stacked bale sits above it by design.
          const base = p.mx * x + p.mz * z + p.c;
          if (g - base > pokeMax) {
            pokeMax = g - base;
            worst = p.name;
          }
          if (base - g > liftMax) {
            liftMax = base - g;
            worstLift = p.name;
          }
        }
    }
    let deckPoke = 0;
    let deckLift = 0;
    for (let i = 0; i <= 8; i++)
      for (let j = 0; j <= 8; j++) {
        const g = this.world.groundSD(tr.startS - 4 + (4.7 * j) / 8, -2 + (4 * i) / 8);
        deckPoke = Math.max(deckPoke, g - this.startY);
        deckLift = Math.max(deckLift, this.startY - g);
      }
    // The split arches: the ground under the middle of the arch above or below the line between the legs.
    const archMid = this.course.splits.map((s) => Math.abs(this.world.groundSD(s, 0) - (this.world.groundSD(s, -3.25) + this.world.groundSD(s, 3.25)) / 2));
    const r = (v: number) => Math.round(v * 100) / 100;
    return { finishPokeMax: r(pokeMax), finishWorst: worst, finishLiftMax: r(liftMax), finishLiftWorst: worstLift, deckPoke: r(deckPoke), deckLift: r(deckLift), archMidMax: r(Math.max(0, ...archMid)) };
  }

  debugSkinned(n: number) {
    this.crowd?.debugSkinned(n);
  }

  debugInfo() {
    return {
      spots: this.plan.spots.map((c) => ({ kind: c.kind, s: Math.round(c.s), count: c.count })),
      spectators: this.plan.spectators.length,
      skipped: this.plan.skipped,
      crowd: this.crowd?.debugInfo() ?? null,
      lamps: this.lamps.length,
      gateOpen: this.gateOpen,
      footprints: this.footprints,
      instanced: this.instanced.map((i) => `${i.name}:${i.count}`),
      team: venueTeam.value.getHexString(),
    };
  }

  dispose() {
    this.crowd?.dispose();
    for (const im of this.instanced) im.dispose();
    for (const m of this.own) m.dispose();
    this.group.removeFromParent();
  }
}
