import {
  BufferGeometry,
  BoxGeometry,
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Group,
  IcosahedronGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Material,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Rng } from '../util/rng';

/** Parts of a rider the renderer animates. Optional parts are skipped for imported models. */
export interface RiderRig {
  root: Group;
  /** Centre-of-mass pivot for flips and spins (child of root). */
  pivot: Group;
  bike: Object3D;
  wheels: Object3D[];
  body: Object3D;
  arms?: Object3D;
  legs?: Object3D;
  /** Height of the pivot above the ground contact. */
  pivotHeight: number;
  /** Real bike only: the node that turns with the handlebar (rotate about y), the wheel radius and the contact points of the rider. */
  steer?: Object3D;
  wheelRadius?: number;
  contacts?: BikeContacts;
}

/** Objects on the bike the rider's hands, feet and hips are placed on (their world positions follow the bike). */
export interface BikeContacts {
  gripL: Object3D;
  gripR: Object3D;
  pedalL: Object3D;
  pedalR: Object3D;
  seat: Object3D;
}

export interface InstancePart {
  geometry: BufferGeometry;
  material: Material;
}

const PIVOT_Y = 0.85;
const UP = new Vector3(0, 1, 0);

function v(x: number, y: number, z: number) {
  return new Vector3(x, y - PIVOT_Y, z);
}

/** Cylinder or capsule between two points. */
function limb(a: Vector3, b: Vector3, r: number, capsule = false): BufferGeometry {
  const dir = new Vector3().subVectors(b, a);
  const len = dir.length();
  const g = capsule ? new CapsuleGeometry(r, Math.max(0.01, len), 4, 8) : new CylinderGeometry(r, r, len, 8);
  const q = new Quaternion().setFromUnitVectors(UP, dir.normalize());
  const m = new Matrix4().compose(new Vector3().addVectors(a, b).multiplyScalar(0.5), q, new Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return clean(g);
}

/** Keep only position/normal/uv so geometries can be merged. */
function clean(g: BufferGeometry): BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  for (const name of Object.keys(out.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') out.deleteAttribute(name);
  }
  return out;
}

function at(g: BufferGeometry, x: number, y: number, z: number): BufferGeometry {
  g.translate(x, y, z);
  return clean(g);
}

function std(color: Color | number, rough = 0.6, metal = 0): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness: rough, metalness: metal });
}

function mesh(geoms: BufferGeometry[], mat: Material): Mesh {
  const m = new Mesh(mergeGeometries(geoms, false)!, mat);
  m.castShadow = true;
  m.receiveShadow = false;
  return m;
}

function wheel(mat: Material, rimMat: Material): Object3D {
  const g = new Group();
  const tyre = new TorusGeometry(0.33, 0.05, 8, 24);
  tyre.rotateY(Math.PI / 2);
  const tm = new Mesh(tyre, mat);
  tm.castShadow = true;
  g.add(tm);
  const spokes: BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const s = new BoxGeometry(0.012, 0.6, 0.012);
    s.rotateX((i / 6) * Math.PI);
    spokes.push(clean(s));
  }
  const hub = new CylinderGeometry(0.04, 0.04, 0.1, 8);
  hub.rotateZ(Math.PI / 2);
  spokes.push(clean(hub));
  const rim = new TorusGeometry(0.29, 0.015, 6, 24);
  rim.rotateY(Math.PI / 2);
  spokes.push(clean(rim));
  g.add(new Mesh(mergeGeometries(spokes, false)!, rimMat));
  return g;
}

/** Procedural downhill bike + rider in team colours. */
export function proceduralRider(primary: Color, secondary: Color): RiderRig {
  const root = new Group();
  const pivot = new Group();
  pivot.position.y = PIVOT_Y;
  root.add(pivot);

  const frameMat = std(primary, 0.35, 0.5);
  const dark = std(0x1c1d21, 0.55, 0.3);
  const tyreMat = std(0x141414, 0.9, 0);
  const rimMat = std(0x8c9096, 0.35, 0.8);
  const jersey = std(primary, 0.75);
  const accent = std(secondary, 0.6);
  const pants = std(0x2a2d33, 0.85);
  const skin = std(0xc89a7a, 0.7);

  // --- bike
  const bike = new Group();
  const rearAxle = v(0, 0.36, 0.56);
  const frontAxle = v(0, 0.36, -0.6);
  const bb = v(0, 0.34, 0.06);
  const seat = v(0, 0.82, 0.3);
  const htTop = v(0, 0.96, -0.42);
  const htBot = v(0, 0.76, -0.47);
  const frame = [
    limb(seat, htTop, 0.028),
    limb(bb, htBot, 0.034),
    limb(bb, seat, 0.028),
    limb(bb.clone().setX(0.06), rearAxle.clone().setX(0.06), 0.018),
    limb(bb.clone().setX(-0.06), rearAxle.clone().setX(-0.06), 0.018),
    limb(seat.clone().setX(0.05), rearAxle.clone().setX(0.06), 0.016),
    limb(seat.clone().setX(-0.05), rearAxle.clone().setX(-0.06), 0.016),
    limb(htTop, htBot, 0.04),
  ];
  bike.add(mesh(frame, frameMat));
  const bars = v(0, 1.08, -0.4);
  const parts = [
    limb(htBot.clone().setX(0.07), frontAxle.clone().setX(0.07), 0.024),
    limb(htBot.clone().setX(-0.07), frontAxle.clone().setX(-0.07), 0.024),
    limb(htTop, bars, 0.02),
    limb(bars.clone().setX(-0.39), bars.clone().setX(0.39), 0.016),
    at(new BoxGeometry(0.12, 0.05, 0.26), seat.x, seat.y + 0.04, seat.z + 0.02),
    limb(bb.clone().setX(-0.18), bb.clone().setX(0.18), 0.014),
    at(new BoxGeometry(0.1, 0.02, 0.06), 0.19, bb.y, bb.z),
    at(new BoxGeometry(0.1, 0.02, 0.06), -0.19, bb.y, bb.z),
    limb(htBot.clone().add(new Vector3(0, 0.05, 0.12)), rearAxle.clone().add(new Vector3(0, 0.2, -0.15)), 0.045, true),
  ];
  bike.add(mesh(parts, dark));
  const wr = wheel(tyreMat, rimMat);
  wr.position.copy(rearAxle);
  const wf = wheel(tyreMat, rimMat);
  wf.position.copy(frontAxle);
  bike.add(wr, wf);
  pivot.add(bike);

  // --- rider (attack position)
  const body = new Group();
  const hips = v(0, 1.04, 0.2);
  const neck = v(0, 1.48, -0.12);
  const head = v(0, 1.66, -0.22);
  body.add(mesh([limb(hips, neck, 0.15, true)], jersey));
  const helmet = new SphereGeometry(0.15, 14, 10);
  helmet.scale(1, 0.95, 1.15);
  const visor = new BoxGeometry(0.22, 0.03, 0.12);
  visor.rotateX(-0.25);
  body.add(mesh([at(helmet, head.x, head.y, head.z), at(visor, head.x, head.y + 0.06, head.z - 0.15)], accent));
  const goggles = new BoxGeometry(0.2, 0.06, 0.05);
  body.add(mesh([at(goggles, head.x, head.y - 0.01, head.z - 0.15)], dark));
  body.add(mesh([at(new SphereGeometry(0.075, 8, 6), head.x, head.y - 0.12, head.z - 0.1)], skin));

  const arms = new Group();
  arms.position.copy(v(0, 1.42, -0.1));
  const sh = arms.position;
  const armGeoms: BufferGeometry[] = [];
  const gloveGeoms: BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const s0 = v(0.2 * sx, 1.43, -0.1).sub(sh);
    const el = v(0.33 * sx, 1.22, -0.2).sub(sh);
    const hand = v(0.36 * sx, 1.09, -0.4).sub(sh);
    armGeoms.push(limb(s0, el, 0.055, true), limb(el, hand, 0.045, true));
    gloveGeoms.push(at(new SphereGeometry(0.05, 8, 6), hand.x, hand.y, hand.z));
  }
  arms.add(mesh(armGeoms, jersey), mesh(gloveGeoms, accent));
  body.add(arms);

  const legs = new Group();
  legs.position.copy(hips);
  const legGeoms: BufferGeometry[] = [];
  const shoeGeoms: BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const hp = v(0.11 * sx, 1.02, 0.2).sub(hips);
    const kn = v(0.17 * sx, 0.72, -0.12).sub(hips);
    const ft = v(0.19 * sx, 0.38, 0.06).sub(hips);
    legGeoms.push(limb(hp, kn, 0.075, true), limb(kn, ft, 0.06, true));
    shoeGeoms.push(at(new BoxGeometry(0.1, 0.07, 0.22), ft.x, ft.y - 0.03, ft.z - 0.03));
  }
  legs.add(mesh(legGeoms, pants), mesh(shoeGeoms, dark));
  body.add(legs);
  pivot.add(body);

  return { root, pivot, bike, wheels: [wr, wf], body, arms, legs, pivotHeight: PIVOT_Y };
}

/** Procedural tree variants (pine, tall pine, broadleaf), each a list of instanced parts. */
export function proceduralTrees(): InstancePart[][] {
  const bark = new MeshStandardMaterial({ color: 0x4a3426, roughness: 0.95 });
  const pineA = new MeshStandardMaterial({ color: 0x1f4a2a, roughness: 0.9, flatShading: true });
  const pineB = new MeshStandardMaterial({ color: 0x2b5a2c, roughness: 0.9, flatShading: true });
  const leaf = new MeshStandardMaterial({ color: 0x4c7a2e, roughness: 0.85, flatShading: true });
  const trunk = (h: number, r: number) => at(new CylinderGeometry(r * 0.7, r, h, 6), 0, h / 2, 0);
  const pine = (h: number, layers: number, w: number) => {
    const gs: BufferGeometry[] = [];
    for (let i = 0; i < layers; i++) {
      const t = i / layers;
      const cw = w * (1 - t * 0.6);
      const ch = h * 0.42;
      gs.push(at(new ConeGeometry(cw, ch, 7), 0, h * 0.25 + t * h * 0.62 + ch / 2, 0));
    }
    return mergeGeometries(gs, false)!;
  };
  const blob = () => {
    const rng = new Rng(7);
    const g = new IcosahedronGeometry(2.2, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const k = 0.85 + rng.next() * 0.3;
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 1.15 + 4.2, p.getZ(i) * k);
    }
    return clean(g);
  };
  return [
    [
      { geometry: trunk(2.2, 0.22), material: bark },
      { geometry: pine(8, 4, 2.4), material: pineA },
    ],
    [
      { geometry: trunk(3, 0.25), material: bark },
      { geometry: pine(11, 5, 2.2), material: pineB },
    ],
    [
      { geometry: trunk(3.4, 0.24), material: bark },
      { geometry: blob(), material: leaf },
    ],
  ];
}

/** Procedural rock variants with jittered vertices. */
export function proceduralRocks(material: Material): InstancePart[][] {
  const out: InstancePart[][] = [];
  for (let v2 = 0; v2 < 3; v2++) {
    const rng = new Rng(100 + v2);
    const g = new DodecahedronGeometry(1, 1);
    const p = g.attributes.position;
    // Jitter shared corners the same way by hashing the rounded position.
    const cache = new Map<string, number>();
    for (let i = 0; i < p.count; i++) {
      const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
      let k = cache.get(key);
      if (k === undefined) cache.set(key, (k = 0.75 + rng.next() * 0.45));
      p.setXYZ(i, p.getX(i) * k * 1.2, p.getY(i) * k * 0.75, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    out.push([{ geometry: clean(g), material }]);
  }
  return out;
}
