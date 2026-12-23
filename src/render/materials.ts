import { Color, MeshStandardNodeMaterial, Vector3, Vector4, type Material, type Node, type Side } from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  cos,
  clamp,
  distance,
  dot,
  float,
  materialColor,
  max,
  mix,
  mx_noise_float,
  normalMap,
  positionGeometry,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  sqrt,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  velocity,
} from 'three/tsl';
import type { SurfaceSet } from '../assets/library';

type N = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;

/** Tangent-space normal (unit XY in -1..1) to the 0..1 encoding normalMap() expects, with Z rebuilt. */
function encodeNormal(xy: V2): V3 {
  const z = sqrt(clamp(float(1).sub(dot(xy, xy)), 0, 1));
  return vec3(xy.mul(0.5).add(0.5), z.mul(0.5).add(0.5));
}

/**
 * PBR node material for one surface set. The mesh UVs are in metres; the set's scale is applied here.
 * The packed map holds normal XY (R, G), roughness (B) and ambient occlusion (A).
 */
/**
 * A texture node that reads one map of a surface set. The node is registered in the set, so that the real texture can
 * replace the procedural one later (first visit: the files download while the player rides).
 */
export function surfaceTexture(set: SurfaceSet, which: 'albedo' | 'nra', coord: Node<'vec2'>) {
  const n = texture(set[which], coord);
  (set.nodes ??= { albedo: [], nra: [] })[which].push(n);
  nodeRecord?.push({ set, which, node: n });
  return n;
}

/** The nodes that `surfaceTexture` registered since `recordSurfaceNodes`, or null when nobody records. */
let nodeRecord: { set: SurfaceSet; which: 'albedo' | 'nra'; node: { value: unknown } }[] | null = null;

/**
 * Start to record the texture nodes that are made (a world build). The returned function stops the record and gives a
 * release function: call that when the world is disposed, so the sets do not keep the nodes of old worlds.
 */
export function recordSurfaceNodes(): () => () => void {
  const mine: NonNullable<typeof nodeRecord> = [];
  const prev = nodeRecord;
  nodeRecord = mine;
  return () => {
    nodeRecord = prev;
    return () => {
      for (const r of mine) {
        const list = r.set.nodes?.[r.which];
        const i = list ? list.indexOf(r.node as never) : -1;
        if (list && i >= 0) list.splice(i, 1);
      }
      mine.length = 0;
    };
  };
}

/** Run `f` with the record paused: what it makes (a library-owned material) lives as long as the library. */
export function withoutNodeRecord<T>(f: () => T): T {
  const prev = nodeRecord;
  nodeRecord = null;
  try {
    return f();
  } finally {
    nodeRecord = prev;
  }
}

/**
 * 0 dry .. 1 damp .. 1.25 wet: the track conditions. Soil and wood get darker, rock and roots get a wet sheen (lower
 * roughness), and the dust patches on the riding line go away. Set by the game when the condition changes.
 */
export const wetness = uniform(0);

/** 0..1: rain (the wet condition). Water stands in the ruts of the riding line and the ground has a sheen. */
export const rain = uniform(0);

/** 0..1: track wear of a wet weekend. The puddles in the ruts get longer and join up. */
export const rutWater = uniform(0);

export function surfaceMaterial(set: SurfaceSet, opts: { tint?: Color; side?: Side; wet?: number } = {}): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const st = uv().div(set.scale);
  const a = surfaceTexture(set, 'albedo', st);
  const d = surfaceTexture(set, 'nra', st);
  const tint = opts.tint ?? new Color(1, 1, 1);
  const wet = opts.wet ?? 0;
  m.colorNode = a.rgb.mul(vec3(tint.r, tint.g, tint.b)).mul(mix(float(1), float(1 - 0.45 * wet), wetness));
  m.normalNode = normalMap(encodeNormal(d.rg.mul(2).sub(1)));
  m.roughnessNode = wet > 0 ? d.b.mul(mix(float(1), float(1 - 0.42 * wet), wetness)) : d.b;
  m.aoNode = d.a;
  if (opts.side !== undefined) m.side = opts.side;
  return m;
}

/**
 * Roots across the trail: the bark colours and their fine relief, with the baked root relief on top (deep ridges that
 * run along the root and wrap round it). UVs: x is metres along the root, y goes once around it (0..1).
 */
export function rootMaterial(bark: SurfaceSet, relief: SurfaceSet, tint: Color, wet = 0): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const st = vec2(uv().x.mul(2.5), uv().y.mul(0.9)).div(bark.scale);
  const ru = vec2(uv().x.div(relief.scale), uv().y);
  const a = surfaceTexture(bark, 'albedo', st);
  const fine = surfaceTexture(bark, 'nra', st);
  const deep = surfaceTexture(relief, 'nra', ru);
  // The baked bark colours of the relief (rootbark_albedo) lie on the ridges; the tiled bark colours break the repeat.
  const baked = surfaceTexture(relief, 'albedo', ru);
  const n = deep.rg.mul(2).sub(1).add(fine.rg.mul(2).sub(1).mul(0.35));
  // Darker in the grooves between the ridges (the relief tilts the normal most there).
  const groove = float(1).sub(deep.rg.mul(2).sub(1).length().mul(0.6)).clamp(0.55, 1);
  // The damp track: darker, with a wet sheen (the same rule as surfaceMaterial).
  m.colorNode = mix(a.rgb, baked.rgb, 0.55).mul(vec3(tint.r, tint.g, tint.b)).mul(groove).mul(mix(float(1), float(1 - 0.45 * wet), wetness));
  m.normalNode = normalMap(encodeNormal(n));
  const rough = fine.b.mul(0.5).add(deep.b.mul(0.5));
  m.roughnessNode = wet > 0 ? rough.mul(mix(float(1), float(1 - 0.42 * wet), wetness)) : rough;
  m.aoNode = fine.a;
  return m;
}

export interface SplatLayer {
  set: SurfaceSet;
  /** Colour multiplier for the layer. */
  tint?: Color;
  /** 0..1: darker and glossier (mud, wet ruts). */
  wet?: number;
  /** How much the layer's AO (used as a height map) pushes through its neighbours at the blend edges. */
  height?: number;
  /** Saturation multiplier (below 1: greyer). */
  sat?: number;
  /** 0..1: how much the damp condition darkens the layer and gives it a sheen (soil 1, rock 1, grass and litter less). */
  damp?: number;
  /** The layer is rock: in the damp it gets a stronger wet sheen. */
  rock?: boolean;
  /**
   * The layer is mapped along the trail: a vec4 attribute with (s, d) in metres (along, across) in x and y, and a vec4 attribute
   * with the along and across directions in the world X/Z plane (for the normal). Ruts and bumps then follow the trail.
   */
  trail?: { uv: string; frame: string };
  /** A fine detail set laid over a coarse layer (scan tiles): its brightness and normal are added. */
  detail?: SurfaceSet;
}

export interface SplatOptions {
  /** Second rotated, larger sample per layer that hides repetition (costs twice the texture reads). */
  antiTile: boolean;
  /** Vertex attributes with the layer weights: a vec4 for layers 0..3 and an optional float for layer 4. */
  weightsA: string;
  weightB?: string;
  /** 0..1: how closed the canopy is above the ground (the sky light is cut, the sun is not). */
  canopy?: Node<'float'>;
  /**
   * 0..1: wear of the riding line. Worn ground gets patches of dry, lighter dust; the rest patches of
   * dark, damp loam. Without it, only the slow brightness variation applies.
   */
  wear?: Node<'float'>;
  /**
   * Indices of the layers that are forest floor (leaf litter, needles). Their weight breaks the uniform mulch up with
   * patches of moss, needles and darker or lighter litter.
   */
  floor?: number[];
  /**
   * The trail: metres along the trail and across it from the riding line. In the rain, water stands in the rut of the
   * riding line (dark, mirror-smooth puddles in patches; longer with the wear of a wet weekend).
   */
  puddles?: { along: Node<'float'>; across: Node<'float'> };
}

const ROT = 0.83;
const CR = Math.cos(ROT);
const SR = Math.sin(ROT);

/**
 * Terrain material that blends up to five surface sets by per-vertex weights.
 * - Height-based blending: each layer's AO acts as a height map, so stones and leaves poke through at the edges.
 * - Anti-tiling: a second, rotated and larger sample is mixed in by low-frequency noise, and takes over in the distance.
 * - Macro variation: slow noise changes the brightness so large areas do not look uniform.
 * The mesh UVs must be world X/Z in metres (the tangent frame comes from the UV derivatives).
 */
export function splatMaterial(layers: SplatLayer[], opts: SplatOptions): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const p = uv();
  const dist = distance(cameraPosition, positionWorld);
  const far = smoothstep(20, 120, dist);
  const n1 = mx_noise_float(vec3(p.mul(0.045), 0.5));
  const macro = mx_noise_float(vec3(p.mul(0.011), 3.7)).mul(0.5).add(0.5);
  const fine = mx_noise_float(vec3(p.mul(0.23), 7.1));
  const k = opts.antiTile ? max(smoothstep(-0.3, 0.35, n1).mul(0.8), far) : float(0);
  const pr = vec2(p.x.mul(CR).sub(p.y.mul(SR)), p.x.mul(SR).add(p.y.mul(CR)));

  const wA = attribute(opts.weightsA, 'vec4');
  const wB = opts.weightB ? attribute(opts.weightB, 'float') : float(0);
  const weightOf = (i: number): N => (i < 4 ? [wA.x, wA.y, wA.z, wA.w][i] : wB) as N;

  const cols: V3[] = [];
  const nxy: V2[] = [];
  const rough: N[] = [];
  const ao: N[] = [];
  const t: N[] = [];
  layers.forEach((L, i) => {
    const s = L.set.scale;
    const tuv = L.trail ? attribute(L.trail.uv, 'vec4').xy : null;
    const frame = L.trail ? attribute(L.trail.frame, 'vec4') : null;
    const uvA = tuv ? tuv.div(s) : p.div(s);
    const a0 = surfaceTexture(L.set, 'albedo', uvA);
    const d0 = surfaceTexture(L.set, 'nra', uvA);
    let col: V3 = a0.rgb;
    let n: V2 = d0.rg.mul(2).sub(1);
    // Trail-mapped layer: turn the tile normal (along, across) into the X/Z frame of the mesh UVs.
    if (frame) n = frame.xy.mul(n.x).add(frame.zw.mul(n.y));
    let r: N = d0.b;
    let o: N = d0.a;
    if (L.detail) {
      // Fine detail over the coarse scan: brightness ratio of the detail texture and its normal, in world UVs.
      const dd = surfaceTexture(L.detail, 'albedo', p.div(L.detail.scale));
      const dn = surfaceTexture(L.detail, 'nra', p.div(L.detail.scale));
      const dl = dd.rgb.dot(vec3(0.2126, 0.7152, 0.0722));
      col = col.mul(clamp(dl.div(0.22), 0.45, 1.7).pow(0.8));
      n = n.add(dn.rg.mul(2).sub(1).mul(0.75));
      o = o.mul(0.7).add(dn.a.mul(0.3));
    }
    if (opts.antiTile && !tuv) {
      const uvB = pr.div(s * 1.9).add(vec2(0.37 * (i + 1), 0.21 * (i + 1)));
      const a1 = surfaceTexture(L.set, 'albedo', uvB);
      const d1 = surfaceTexture(L.set, 'nra', uvB);
      const nb = d1.rg.mul(2).sub(1);
      // Rotate the second sample's normal back into the terrain's tangent frame.
      const nbr = vec2(nb.x.mul(CR).add(nb.y.mul(SR)), nb.y.mul(CR).sub(nb.x.mul(SR)));
      col = mix(col, a1.rgb, k);
      n = mix(n, nbr, k);
      r = mix(r, d1.b, k);
      o = mix(o, d1.a, k);
    }
    const tint = L.tint ?? new Color(1, 1, 1);
    const wet = L.wet ?? 0;
    col = col.mul(vec3(tint.r, tint.g, tint.b)).mul(1 - wet * 0.35);
    if (L.sat !== undefined && L.sat !== 1) {
      const l = col.dot(vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l, l, l), col, L.sat);
    }
    r = r.mul(1 - wet * 0.55);
    // Damp conditions: darker, a little more saturated soil; a wet sheen on rock.
    const dk = L.damp ?? 0.6;
    col = col.mul(mix(float(1), float(1 - 0.46 * dk), wetness));
    r = r.mul(mix(float(1), float(L.rock ? 0.45 : 1 - 0.25 * dk), wetness));
    cols.push(col);
    nxy.push(n);
    rough.push(r);
    ao.push(o);
    // Height-weighted blend factor.
    t.push(weightOf(i).mul(o.mul(L.height ?? 1.2).add(0.4)).add(weightOf(i).mul(fine.mul(0.15))));
  });

  // Sharpen: only layers close to the strongest one at this pixel contribute.
  let tMax: N = t[0];
  for (let i = 1; i < t.length; i++) tMax = max(tMax, t[i]);
  const cut = tMax.mul(0.62);
  const b = t.map((ti) => max(ti.sub(cut), 0));
  let sum: N = b[0];
  for (let i = 1; i < b.length; i++) sum = sum.add(b[i]);
  sum = max(sum, 1e-4);

  let col: V3 = cols[0].mul(b[0]);
  let n: V2 = nxy[0].mul(b[0]);
  let r: N = rough[0].mul(b[0]);
  let o: N = ao[0].mul(b[0]);
  for (let i = 1; i < layers.length; i++) {
    col = col.add(cols[i].mul(b[i]));
    n = n.add(nxy[i].mul(b[i]));
    r = r.add(rough[i].mul(b[i]));
    o = o.add(ao[i].mul(b[i]));
  }
  col = col.div(sum).mul(mix(0.8, 1.12, macro));
  if (opts.wear) {
    // Patches: dry dust on the worn line (lighter, greyer), damp dark loam elsewhere.
    const wear = opts.wear;
    const pn = mx_noise_float(vec3(p.mul(0.35), 11.3));
    const pn2 = mx_noise_float(vec3(p.mul(0.09), 5.9));
    const dust = smoothstep(0.0, 0.55, pn.add(pn2.mul(0.5))).mul(wear).mul(float(1).sub(wetness.mul(0.85)));
    const loam = smoothstep(0.05, 0.6, pn2.negate().add(pn.mul(0.3))).mul(float(1).sub(dust));
    const l = col.dot(vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, mix(vec3(l, l, l), col, 0.45).mul(1.45).add(vec3(0.02, 0.018, 0.012)), dust.mul(0.7));
    col = mix(col, col.mul(vec3(0.62, 0.59, 0.57)), loam.mul(0.55));
  }
  if (opts.floor?.length) {
    // Forest floor: patches of moss, tan needle drifts, and slow darker and lighter litter, each at its own scale.
    let fw: N = weightOf(opts.floor[0]);
    for (let i = 1; i < opts.floor.length; i++) fw = fw.add(weightOf(opts.floor[i]));
    const mask = clamp(fw, 0, 1).mul(opts.wear ? float(1).sub(opts.wear.mul(0.9)) : float(1));
    const q = p.mul(1);
    const nA = mx_noise_float(vec3(q.mul(0.21), 19.7));
    const nB = mx_noise_float(vec3(q.mul(0.52), 23.1));
    const nC = mx_noise_float(vec3(q.mul(1.7), 29.3));
    const moss = smoothstep(0.22, 0.6, nA.mul(0.8).add(nB.mul(0.35))).mul(mask);
    const needle = smoothstep(0.2, 0.55, nB.negate().mul(0.7).add(nC.mul(0.5)).add(nA.mul(0.2))).mul(mask).mul(float(1).sub(moss));
    const light = mix(float(0.55), float(1.55), smoothstep(-0.45, 0.45, nA.negate().add(nB.mul(0.4)))); // litter albedo, darker to lighter
    col = mix(col, col.mul(light), mask);
    const lm = col.dot(vec3(0.2126, 0.7152, 0.0722));
    // Moss: olive-green, low albedo, with the grain of the litter showing through.
    col = mix(col, vec3(0.04, 0.056, 0.026).mul(mix(float(0.7), float(1.5), lm.mul(7).clamp(0, 1))), moss.mul(0.55));
    // Needle drifts: tan-brown, a little lighter than the litter.
    col = mix(col, vec3(0.17, 0.125, 0.075).mul(mix(float(0.7), float(1.2), nC.mul(0.5).add(0.5))), needle.mul(0.8));
  }
  n = n.div(sum).mul(float(1).sub(far.mul(0.4)));
  // Rain: a sheen on all the ground (it is wet through).
  let rr: N = clamp(r.div(sum), 0.25, 1).mul(mix(float(1), float(0.72), rain));
  let puddle: N | null = null;
  if (opts.puddles) {
    // Standing water in the rut: a narrow band on the riding line, in patches along it. The water is dark (it shows the
    // sky and the trees by its reflection, from the low roughness), flat (no ground normal) and covers the soil colour.
    const { along, across } = opts.puddles;
    const band = smoothstep(0.3, 0.08, across.abs());
    const pn = mx_noise_float(vec3(along.mul(0.45), across.mul(1.5), 3.3)).add(mx_noise_float(vec3(along.mul(1.6), across.mul(3), 8.1)).mul(0.35));
    const lo = mix(float(0.14), float(-0.25), rutWater);
    const patch = smoothstep(lo, lo.add(0.3), pn);
    // Far away the thin puddles would read as a painted line: they fade out from 10 m.
    const k = rain.mul(band).mul(patch).mul(float(1).sub(smoothstep(10, 45, dist).mul(0.9)));
    col = mix(col, col.mul(0.25).add(vec3(0.01, 0.012, 0.014)), k.mul(0.9));
    n = n.mul(float(1).sub(k));
    rr = mix(rr, float(0.06), k);
    puddle = k;
  }
  m.colorNode = col;
  m.normalNode = normalMap(encodeNormal(n));
  m.roughnessNode = rr;
  const aoN: N = opts.canopy ? o.div(sum).mul(mix(float(1), float(0.45), opts.canopy)) : o.div(sum);
  // Standing water reflects the sky: no ambient occlusion of the ground on it.
  m.aoNode = puddle ? mix(aoN, float(0.9), puddle) : aoN;
  return m;
}

/**
 * Motion vector of a static surface from the camera motion only: the current world position projected with the
 * current and the previous camera. The forest instances are re-sorted every frame, so their own previous instance
 * matrices are wrong; this keeps TRAA and the motion blur correct on them.
 */
export function cameraVelocity(): Node<'vec2'> {
  const v = velocity as unknown as {
    currentProjectionMatrix: Node<'mat4'>;
    previousProjectionMatrix: Node<'mat4'>;
    previousCameraViewMatrix: Node<'mat4'>;
  };
  const wp = vec4(positionWorld, 1);
  const cur = v.currentProjectionMatrix.mul(cameraViewMatrix).mul(wp);
  const prev = v.previousProjectionMatrix.mul(v.previousCameraViewMatrix).mul(wp);
  return cur.xy.div(cur.w).sub(prev.xy.div(prev.w));
}

/** Cut-out materials (leaves, fern fronds, impostors): alpha test with MSAA, or hashed alpha under TRAA. */
const cutouts = new Set<Material>();
let hashed = false;

function applyCutout(m: Material) {
  const base = (m.userData.alphaCut as number | undefined) ?? (m.userData.alphaCut = m.alphaTest || 0.5);
  m.alphaHash = hashed;
  m.alphaTest = hashed ? 0 : base;
  m.alphaToCoverage = !hashed && m.userData.a2c === true;
  m.needsUpdate = true;
}

/** Register a cut-out material; `a2c`: alpha to coverage when MSAA runs. */
export function registerCutout(m: Material, a2c = false) {
  m.userData.a2c = a2c;
  cutouts.add(m);
  applyCutout(m);
}

/** Hashed alpha (TRAA resolves the noise into soft edges) or alpha test for every registered cut-out material. */
export function setHashedCutouts(on: boolean) {
  if (on === hashed) return;
  hashed = on;
  for (const m of cutouts) applyCutout(m);
}

/** Direction to the sun and its colour (times intensity), shared by the foliage materials; set by the renderer. */
export const sunUniforms = { dir: uniform(new Vector3(0, 1, 0)), color: uniform(new Color(1, 1, 1)) };

/** The rider (x, y, z) and how hard the low plants bend away from it (w, 0 for none). Set by the juice effects. */
export const foliagePush = uniform(new Vector4(0, -1e5, 0, 0));

/**
 * Leaf shading terms for a cut-out foliage material:
 * - translucency: thin leaves glow when the sun is behind them (the view looks toward the sun through the crown),
 * - wind: a slow sway that grows with the height above the model origin, and a fast flutter of the leaf tips.
 * `sway` is metres of movement at `ref` metres height. Instances are re-sorted every frame, so the phase comes from the
 * world position of the vertex, not from the instance index.
 */
export function leafShading(m: MeshStandardNodeMaterial, opts: { sway: number; ref: number; flutter: number; glow: number; push?: number }) {
  const viewDir = positionWorld.sub(cameraPosition).normalize();
  const back = max(viewDir.dot(sunUniforms.dir), 0).pow(5);
  // The leaf colour: the colour node when there is one, else the material's colour times its map.
  const base = (m.colorNode ? (m.colorNode as unknown as Node<'vec4'>).rgb : materialColor.rgb) as Node<'vec3'>;
  m.emissiveNode = base.mul(sunUniforms.color).mul(back.mul(opts.glow));
  // The height comes from the geometry (model metres); positionLocal already holds the instance transform here, so
  // its x and z give each tree its own phase.
  const y = max(positionGeometry.y, 0).div(opts.ref);
  const ph = positionLocal.x.mul(0.21).add(positionLocal.z.mul(0.17));
  const sway = vec3(sin(time.mul(0.9).add(ph)), 0, cos(time.mul(0.7).add(ph.mul(1.3)))).mul(y.pow(1.5).mul(opts.sway));
  const flutter = vec3(0, sin(time.mul(6.5).add(positionGeometry.x.mul(9)).add(positionGeometry.z.mul(7)).add(ph)), 0).mul(y.min(1).mul(opts.flutter));
  let moved = positionLocal.add(sway).add(flutter);
  if (opts.push) {
    // Low plants near the rider bend away from it (more at the tips) and press down a little.
    const dx = positionLocal.x.sub(foliagePush.x);
    const dz = positionLocal.z.sub(foliagePush.z);
    const dist = sqrt(dx.mul(dx).add(dz.mul(dz))).max(0.05);
    const k = smoothstep(1.8, 0.25, dist).mul(foliagePush.w).mul(y.min(1)).mul(opts.push);
    moved = moved.add(vec3(dx.div(dist).mul(k), k.mul(-0.35), dz.div(dist).mul(k)));
  }
  m.positionNode = moved;
}
