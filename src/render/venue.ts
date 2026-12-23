import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  FrontSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  Object3D,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Camera,
  type Material,
} from 'three/webgpu';
import { TRACK_STEP, type Track } from '../track/track';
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
  /** The run used assists: the board shows a shield mark. */
  assisted?: boolean;
}

/**
 * Where the start clock stands (see moveClock): metres ahead of the line, the gap between the bench edge and the clock, the
 * display height above the ground at the clock, the scale of the model, and the file's own numbers for the clock.
 */
const CLOCK = { z: 5.5, edge: 1.0, eye: 1.1, scale: 1.9, fileYaw: 0.5413, pivot: { x: 1.22, z: 0.65 } };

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
export const venueDebug = { fail: false, boardOnArch: false };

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
  private boardScreen: Mesh | null = null;
  private hot: { name: string; time: number } | null = null;
  private rows: BoardRow[] = [];
  private boardKey = '';
  // Grounding report (debug): where the pieces stand.
  private startY = NaN;
  /** Footprints of the structures beside the arena (venue-local x, z), where no spectator stands. */
  private footprints: { x0: number; x1: number; z0: number; z1: number }[] = [];
  /** Lines of sight to the board (track coordinates s and d, and absolute heights): no spectator stands in them. */
  private sight: { s0: number; d0: number; y0: number; s1: number; d1: number; y1: number }[] = [];
  private arches: { s: number; y0: number; stretch: number }[] = [];
  private boardMode = 'none';
  private boardScore = 0;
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
    // The lines of sight to the timing board: no spectator below head height stands in one.
    for (const l of this.sight) {
      const ds = l.s1 - l.s0;
      const dd = l.d1 - l.d0;
      const len2 = ds * ds + dd * dd;
      const t = Math.max(0, Math.min(1, ((s - l.s0) * ds + (d - l.d0) * dd) / len2));
      const off = Math.hypot(s - (l.s0 + ds * t), d - (l.d0 + dd * t));
      if (off < 1.2 + 2.4 * t && l.y0 + (l.y1 - l.y0) * t - this.world.groundSD(s, d) < 2.9) return true;
    }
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
    // The screens use the glTF texture coordinates (v down): the canvas must not be flipped.
    tex.flipY = false;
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
      // The gate bar crosses the upper part of the display when seen from the rider's seat: the display sits 0.1 m lower and the
      // digits are drawn in the lower part of the canvas.
      display.position.y -= 0.1;
    }
    this.gateBar = root.getObjectByName('gate_bar') ?? null;
    // The deck top is the rider's ground height at the line (+3 cm: the ground has no more than about 1 cm of bumps there).
    this.startY = tr.centreY(tr.startS) + 0.03;
    this.moveClock(root);
    this.place(root, tr.startS, 0, this.startY);
  }

  /**
   * The start clock (post, display and six lamps) stands ahead of the line, beside the track, at the rider's eye height and
   * turned to the rider. In the file it stands 58 degrees left of the line, level with the gate: outside the view of the
   * helmet and the chest camera. The nodes move as one group; the beeps and the lamps work on the same materials as before.
   */
  private moveClock(root: Object3D) {
    const names = ['start_clock', 'clock_display', ...Array.from({ length: 6 }, (_, i) => `clock_light_${i + 1}`)];
    const nodes = names.map((n) => root.getObjectByName(n)).filter((o): o is Object3D => !!o);
    if (nodes.length < names.length) return;
    const tr = this.track;
    const s0 = tr.startS;
    // Between the edge of the bench and the fence, on the left of the riders (file +X is track side -d).
    const x = tr.halfWidthAt(s0 + CLOCK.z) + CLOCK.edge;
    const ground = this.world.groundSD(s0 + CLOCK.z, -x);
    // The display stands 1.87 m above the post foot in the file; the foot sinks into the ground as far as needed.
    const y = ground - this.startY + CLOCK.eye - 1.87 * CLOCK.scale;
    const rig = new Group();
    rig.name = 'start_clock_rig';
    rig.position.set(x, y, CLOCK.z);
    // In the file the display faces -Z turned by fileYaw; the rig turns it to the rider's seat at the line.
    rig.rotation.y = Math.atan2(x, CLOCK.z) - CLOCK.fileYaw;
    rig.scale.setScalar(CLOCK.scale);
    for (const o of nodes) {
      o.position.x -= CLOCK.pivot.x;
      o.position.z -= CLOCK.pivot.z;
      rig.add(o);
    }
    root.add(rig);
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
    this.drawClock(st.clock, st.clock === 'READY' ? 80 : st.clock.length > 2 ? 150 : 210);
    this.gateOpen = st.gateOpen;
    this.gateOpening = st.gateOpening;
    this.goAge = st.goAge;
    this.setBar();
    // The lamps went out already when the GO text had its three seconds; during the short beeps they stay as startBeep set them.
    if (st.goAge < 0 && (!st.beep || st.beep.k > st.beep.shorts)) this.lamps.forEach(lampOff);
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
    g.fillText(text, c.canvas.width / 2, c.canvas.height * 0.7);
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
      if (key === 'board') {
        this.placeBoard(list, groups);
        continue;
      }
      const box = new Box3();
      for (const o of list) {
        _bb.setFromObject(o);
        if (_bb.min.y < 0.45) box.union(_bb);
      }
      // Score of a place: another structure under the footprint (or in a line of sight to the board) counts 100, a trunk 4.
      const cxm = (box.min.x + box.max.x) / 2;
      const score = (dx: number, dz: number) => {
        let n = 0;
        for (const o of this.footprints) if (box.min.x + dx < o.x1 + 0.5 && box.max.x + dx > o.x0 - 0.5 && box.min.z + dz < o.z1 + 0.5 && box.max.z + dz > o.z0 - 0.5) n += 100;
        if (this.inSight(box.min.x + dx, box.max.x + dx, box.min.z + dz, box.max.z + dz, box.max.y)) n += 100;
        for (let x = box.min.x + dx; x <= box.max.x + dx + 0.01; x += 1.1)
          for (let z = box.min.z + dz; z <= box.max.z + dz + 0.01; z += 1.1) {
            const p = tr.pointXZ(f + z, -x);
            if (this.world.blockedAt(p.x, p.z, 0.8)) n += 4;
          }
        return n;
      };
      const tries: [number, number][] = [[0, 0]];
      for (const side of [0, -2 * cxm]) for (const dz of [0, 2, -2, 4, -4, 6, -6, 8, 10]) for (const dx of [0, 1.5, -1.5, 3]) if (side || dx || dz) tries.push([side + dx, dz]);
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
      // On the arch there is one screen on each side (each shows its front only); a board in the arena is seen from any side.
      sm.side = this.boardMode === 'arch' ? FrontSide : DoubleSide;
      this.own.push(sm);
      screen.material = sm;
      screen.castShadow = false;
      this.boardScreen = screen;
      // The second screen on the arch (the side of the run-out) shows the same board.
      const back = mesh(root, 'board_screen_back');
      if (back) {
        back.material = sm;
        back.castShadow = false;
      }
    }
    this.mergeInstances(top);
    this.place(root, f, 0, 0);
  }

  /** True when a box (venue-local x and z, height h) stands in a line of sight to the board and reaches up into it. */
  private inSight(x0: number, x1: number, z0: number, z1: number, h: number): boolean {
    const f = this.track.finishS;
    for (const l of this.sight) {
      for (let t = 0.05; t <= 1; t += 0.05) {
        const s = l.s0 + (l.s1 - l.s0) * t;
        const d = l.d0 + (l.d1 - l.d0) * t;
        if (s - f > z0 - 1 && s - f < z1 + 1 && -d > x0 - 1 && -d < x1 + 1 && l.y0 + (l.y1 - l.y0) * t - this.world.groundSD(s, d) < h + 0.3) return true;
      }
    }
    return false;
  }

  /**
   * Put the timing board where it is seen. The screen is 4.6 m up. A place scores by the line of sight from the eyes of the
   * rider (1.7 m high, on the centre line) at the finish line and on the run-in and the run-out to the screen: trunks and the
   * ground in the way count against it. It can stand on both sides of the arena, turned toward the run-in. No place with a
   * clear view from the finish line: the screen hangs on the finish arch.
   */
  private placeBoard(list: Object3D[], groups: Map<string, Object3D[]>) {
    const tr = this.track;
    const f = tr.finishS;
    const screen = list.find((o) => o.name === 'board_screen');
    const base = list.find((o) => o.name === 'timing_board') ?? list[0];
    const p0 = base.position.clone();
    const orig = list.map((o) => ({ p: o.position.clone(), q: o.quaternion.clone() }));
    // The screen faces along its own -Z (the file turns the board toward the run-out). `az0` is the azimuth of that normal.
    const ref = screen ?? base;
    const n0 = new Vector3(0, 0, -1).applyQuaternion(ref.quaternion);
    const az0 = Math.atan2(n0.x, n0.z);
    /** Move the board so its base is at (px, pz) and its normal looks along azimuth `az` (atan2(x, z) in venue-local axes). */
    const apply = (px: number, pz: number, az: number) => {
      const a = az - az0;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const qa = new Quaternion().setFromAxisAngle(_up, a);
      list.forEach((o, i) => {
        const rx = orig[i].p.x - p0.x;
        const rz = orig[i].p.z - p0.z;
        o.position.set(px + rx * c + rz * sn, orig[i].p.y, pz - rx * sn + rz * c);
        o.quaternion.copy(orig[i].q).premultiply(qa);
        o.updateMatrixWorld(true);
      });
    };
    const footprint = (out: Box3) => {
      out.makeEmpty();
      for (const o of list) {
        _bb.setFromObject(o);
        if (_bb.min.y < 0.45) out.union(_bb);
      }
      return out;
    };
    const hs = screen ? screen.position.y : 4.6;
    // Eyes (1.7 m high, on the centre line): the finish line (the rider has crossed it), the run-in, and the run-out where the
    // rider slows down and the results camera looks.
    const eyes = [
      { z: 2, w: 1000 },
      { z: -8, w: 300 },
      { z: -22, w: 300 },
      { z: 12, w: 150 },
      { z: 22, w: 150 },
    ];
    const eyeAt = (z: number) => ({ s: f + z, y: this.world.groundSD(f + z, 0) + 1.7 });
    // The share (0..1) of the view from an eye to the screen (its centre and its two side edges) that trunks or the ground block.
    const blocked = (z: number, tx: number, tz: number, ty: number) => {
      const e = eyeAt(z);
      const len = Math.hypot(tx, tz - z) || 1;
      let n = 0;
      for (const u of [0, -2.2, 2.2]) {
        const bx = tx + ((tz - z) / len) * u;
        const bz = tz - (tx / len) * u;
        const steps = Math.max(2, Math.ceil(Math.hypot(bx, bz - z)));
        let hit = false;
        for (let k = 1; k < steps - 1 && !hit; k++) {
          const t = k / steps;
          const sp = e.s + (f + bz - e.s) * t;
          const dp = -bx * t;
          // The ray, 1.7 m above the ground at the eye and at the screen height at the board.
          if (this.world.groundSD(sp, dp) > e.y + (ty - e.y) * t - 0.3) hit = true;
          else if (t < 0.96) {
            // Trunks and the low crowns around them (2.6 m).
            const p = tr.pointXZ(sp, dp);
            if (this.world.blockedAt(p.x, p.z, 2.6)) hit = true;
          }
        }
        if (hit) n++;
      }
      return n / 3;
    };
    const tmp = new Box3();
    const normal = new Vector3();
    const evaluate = (px: number, pz: number, view: { b: number[]; fin: number }, az: number) => {
      apply(px, pz, az);
      const box = footprint(tmp);
      // The arena barriers and the track itself stay free.
      if (box.min.x < 6.3 && box.max.x > -6.3) return 1e9;
      let n = 0;
      for (let x = box.min.x; x <= box.max.x + 0.01; x += 1.1)
        for (let z = box.min.z; z <= box.max.z + 0.01; z += 1.1) {
          const p = tr.pointXZ(f + z, -x);
          if (this.world.blockedAt(p.x, p.z, 0.8)) n += 100;
        }
      normal.set(0, 0, -1).applyQuaternion(ref.quaternion);
      const cx = ref.position.x;
      const cz = ref.position.z;
      eyes.forEach((e, i) => {
        n += e.w * view.b[i];
        // The face must turn toward the eye, and a board far off the line of travel is not seen: the angle counts.
        const dx = -cx;
        const dz = e.z - cz;
        const len = Math.hypot(dx, dz);
        const cos = (normal.x * dx + normal.z * dz) / len;
        if (cos < 0.3) n += e.w;
        n += e.w * 0.35 * Math.atan2(Math.abs(cx), Math.max(0.01, cz - e.z));
      });
      return n + 0.4 * Math.hypot(cx, cz - 2);
    };
    let best = { score: Infinity, px: p0.x, pz: p0.z, az: az0, fin: 1, near: 1 };
    const consider = (px: number, pz: number) => {
      // The screen centre stands where the base does (the screen is centred over it).
      const ty = this.world.groundSD(f + pz, -px) + hs;
      const b = eyes.map((e) => blocked(e.z, px, pz, ty));
      const view = { b, fin: b[0] };
      // The board turns toward a point on the centre line: the run-in, the line or the run-out.
      for (const tz of [-16, -4, 8, 20]) {
        const az = Math.atan2(-px, tz - pz);
        const score = evaluate(px, pz, view, az);
        if (score < best.score) best = { score, px, pz, az, fin: view.fin, near: view.b[1] };
      }
    };
    consider(p0.x, p0.z);
    for (const side of [1, -1]) for (const ax of [7.8, 9.5, 11.5, 13.5, 16]) for (const pz of [4, 6, 8, 10, 12, 14, 16, 19, 22, 26]) consider(side * ax, pz);
    this.boardScore = Math.round(best.score);
    // No place with a view from the finish line and from the run-in (none of the three rays blocked, and at most one on the run-in): the screen hangs on
    // the arch, one on each side.
    if (best.fin > 0 || best.near > 0.34 || venueDebug.boardOnArch) {
      this.boardMode = 'arch';
      for (const o of list) if (o !== screen) o.visible = false;
      if (screen) {
        // The screen hangs in front of the arch (the side of the riders), under its beam, facing the run-in.
        apply(0, -1, Math.PI);
        screen.scale.setScalar(0.8);
        screen.position.set(0, 3.9, -1.0);
        screen.updateMatrixWorld(true);
        const back = new Mesh((screen as Mesh).geometry, (screen as Mesh).material);
        back.name = 'board_screen_back';
        back.scale.copy(screen.scale);
        back.position.set(0, 3.9, 1.0);
        back.quaternion.copy(screen.quaternion).premultiply(new Quaternion().setFromAxisAngle(_up, Math.PI));
        screen.parent?.add(back);
        back.updateMatrixWorld(true);
        groups.get('arch')?.push(screen, back);
        list.length = 0;
      }
      return;
    }
    this.boardMode = 'place';
    apply(best.px, best.pz, best.az);
    const box = footprint(new Box3());
    // The crowd stays out of the lines of sight from the eyes to the screen.
    const cx = ref.position.x;
    const cz = ref.position.z;
    this.sight = eyes.map((e) => {
      const eye = eyeAt(e.z);
      return { s0: eye.s, d0: 0, y0: eye.y, s1: f + cz, d1: -cx, y1: this.world.groundSD(f + cz, -cx) + hs };
    });
    this.footprints.push({ x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z });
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
    const key = `${this.hot?.name}|${this.hot?.time}|${this.rows.map((r) => `${r.name}:${r.time}:${r.assisted ? 1 : 0}`).join(',')}`;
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
      if (r.assisted) {
        // The shield mark of an assisted run, after the name.
        const x = 120 + g.measureText(r.name.slice(0, 14)).width + 14;
        g.save();
        g.strokeStyle = '#7bd0ff';
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(x + 18, y - 40);
        g.lineTo(x + 36, y - 33);
        g.lineTo(x + 36, y - 18);
        g.quadraticCurveTo(x + 36, y - 6, x + 18, y + 2);
        g.quadraticCurveTo(x, y - 6, x, y - 18);
        g.lineTo(x, y - 33);
        g.closePath();
        g.moveTo(x + 18, y - 28);
        g.lineTo(x + 18, y - 10);
        g.moveTo(x + 9, y - 19);
        g.lineTo(x + 27, y - 19);
        g.stroke();
        g.restore();
      }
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

    // --- Split arches. The beam and the banner stay level. Each arch has its own copy of the mesh: the legs are stretched (or
    // shortened) to the ground on each side, and the arch moves along the track (up to 4 m) to the flattest place between its legs.
    const archSrc = piece('split_arch');
    const archBanner = inst('split_arch_banner', this.course.splits.length, true);
    let archMat: MeshStandardNodeMaterial | null = null;
    if (archSrc) {
      archMat = this.materials.get(archSrc.material as Material) ?? null;
      if (!archMat) {
        archMat = venueMaterial(archSrc.material as Material);
        this.materials.set(archSrc.material as Material, archMat);
        this.own.push(archMat);
      }
    }
    for (const s0 of this.course.splits) {
      let s = s0;
      let cost = Infinity;
      for (let o = -4; o <= 4; o += 0.5) {
        const c = Math.abs(this.world.groundSD(s0 + o, 3.25) - this.world.groundSD(s0 + o, -3.25)) + 0.04 * Math.abs(o);
        if (c < cost) {
          cost = c;
          s = s0 + o;
        }
      }
      const gl = this.world.groundSD(s, -3.25);
      const gr = this.world.groundSD(s, 3.25);
      const y0 = (gl + gr) / 2;
      const p = tr.pointXZ(s, 0);
      _m.makeRotationY(-tr.yawAt(s)).setPosition(p.x, y0, p.z);
      push(archBanner, _m);
      this.arches.push({ s, y0, stretch: Math.abs(gr - gl) / 2 });
      if (!archSrc || !archMat) continue;
      // The legs follow the ground: the vertices below the beam move by the height of the ground under them (linear across the arch).
      const geo = archSrc.geometry.clone();
      const pos = geo.getAttribute('position');
      const out = new Float32Array(pos.count * 3);
      const slope = (gr - gl) / 6.5;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        // x is d (local +X is d). The legs reach 0.05 m into the ground.
        const drop = slope * x - 0.05;
        out[i * 3] = x;
        out[i * 3 + 1] = y + drop * Math.max(0, 1 - y / 3.2);
        out[i * 3 + 2] = pos.getZ(i);
      }
      geo.setAttribute('position', new BufferAttribute(out, 3));
      geo.computeBoundingSphere();
      geo.computeBoundingBox();
      this.own.push({ dispose: () => geo.dispose() } as Material);
      const m = new Mesh(geo, archMat);
      m.name = 'split_arch';
      m.position.set(p.x, y0, p.z);
      m.rotation.y = -tr.yawAt(s);
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
    done(archBanner);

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
    // The split arches: the beam is level; a leg is stretched or shortened by at most this much to reach the ground.
    const archStretch = Math.max(0, ...this.arches.map((a) => a.stretch));
    const r = (v: number) => Math.round(v * 100) / 100;
    return { finishPokeMax: r(pokeMax), finishWorst: worst, finishLiftMax: r(liftMax), finishLiftWorst: worstLift, deckPoke: r(deckPoke), deckLift: r(deckLift), archLegStretchMax: r(archStretch) };
  }

  /** Debug: where the board screen stands (world centre and track coordinates). */
  private boardInfo() {
    const sc = this.boardScreen;
    if (!sc) return null;
    sc.updateWorldMatrix(true, false);
    const b = new Box3().setFromObject(sc);
    const c = b.getCenter(new Vector3());
    const nr = this.track.nearestScan(c.x, c.z, this.track.finishS / TRACK_STEP, 60);
    return { x: c.x, y: c.y, z: c.z, s: nr.s, d: nr.d, finishS: this.track.finishS };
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
      board: this.boardInfo(),
      boardMode: this.boardMode,
      beep: this.lastBeep ? this.lastBeep.text : null,
      arches: this.arches.map((a) => ({ s: Math.round(a.s * 10) / 10, stretch: Math.round(a.stretch * 100) / 100 })),
      boardScore: this.boardScore,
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
