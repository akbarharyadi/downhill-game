import {
  Box3,
  BufferAttribute,
  MeshStandardNodeMaterial,
  Color,
  DataUtils,
  EquirectangularReflectionMapping,
  Matrix4,
  Mesh,
  NoColorSpace,
  Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type AnimationClip,
  type BufferGeometry,
  type Material,
  type MeshStandardMaterial,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { mrt, vec2 } from 'three/tsl';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { proceduralRider, proceduralRocks, proceduralTrees, type InstancePart, type RiderRig } from './models';
import { proceduralSky, proceduralTextureSet, type SurfaceKind } from './procedural';
import { EMPTY_MANIFEST, SCATTER_GROUPS, SURFACES, type AssetManifest, type ModelEntry, type ScatterGroup, type Surface } from './manifest';
import { surfaceMaterial } from '../render/materials';

const BASE = `${import.meta.env.BASE_URL}assets/`;
const ATTEMPTS = 3;
const PARALLEL = 4;

/** Progress for the loading screen. */
export interface LoadProgress {
  done: number;
  total: number;
  /** 0..1, item count blended with the bytes of files in flight. */
  fraction: number;
  current: string;
  bytes: number;
  failed: string[];
}

/** A surface texture set: sRGB albedo and a packed linear map (normal XY, roughness, AO). */
export interface SurfaceSet {
  albedo: Texture;
  nra: Texture;
  /** World metres covered by one texture repeat. */
  scale: number;
  /** True when the set comes from files, false for the procedural fallback. */
  real: boolean;
}

/** Tree levels of detail: index 0 is the most detailed. Each level is a list of instanced parts. */
export interface TreeLods {
  lods: InstancePart[][];
  height: number;
  real: boolean;
}

/** A skinned character to put on the bike, plus its animation clips. */
export interface RiderCharacter {
  template: Object3D;
  clips: AnimationClip[];
  /** Scale that makes the character `height` metres tall. */
  scale: number;
}

/** Sky lighting found in the HDRI (or the procedural values). */
export interface SkyInfo {
  texture: Texture;
  sunDir: Vector3;
  sunColor: Color;
  /** Average sky colour near the horizon, for fog. */
  horizon: Color;
  real: boolean;
}

type FileKind = 'texture' | 'texture-linear' | 'hdri' | 'gltf' | 'sound';

interface Task {
  path: string;
  kind: FileKind;
  label: string;
}

/** Procedural texture to use when a surface has no files. */
const FALLBACK: Record<Surface, { kind: SurfaceKind; scale: number }> = {
  trail: { kind: 'dirt', scale: 5 },
  dirt: { kind: 'dirt', scale: 5 },
  gravel: { kind: 'rock', scale: 3 },
  forest: { kind: 'grass', scale: 6 },
  grass: { kind: 'grass', scale: 7 },
  rock: { kind: 'rock', scale: 6 },
  mud: { kind: 'dirt', scale: 4 },
  bark: { kind: 'wood', scale: 2.4 },
};

/**
 * The single place the game asks for art. Files listed in public/assets/manifest.json
 * are downloaded first (with progress and retries; the browser HTTP cache keeps
 * them for the next visit). Every getter returns the file-based asset when it
 * loaded, and the procedural version otherwise.
 */
export class AssetLibrary {
  manifest: AssetManifest = EMPTY_MANIFEST;
  private files = new Map<string, unknown>();
  private failed: Task[] = [];
  private surfaces = new Map<Surface, SurfaceSet>();
  private proceduralSets = new Map<SurfaceKind, ReturnType<typeof proceduralTextureSet>>();
  private materials = new Map<string, Material>();
  private treeLods: TreeLods | null = null;
  private scatterParts = new Map<ScatterGroup, InstancePart[][]>();
  private character: RiderCharacter | null = null;
  private sky: SkyInfo | null = null;
  private renderer: WebGPURenderer | null = null;
  private gltfLoader: Promise<GLTFLoader> | null = null;
  private ktx2Loader: Promise<KTX2Loader> | null = null;
  private progress: LoadProgress = { done: 0, total: 0, fraction: 0, current: '', bytes: 0, failed: [] };
  private inFlight = new Map<string, number>();
  private onProgress: (p: LoadProgress) => void = () => {};
  readonly log: string[] = [];

  /**
   * Download the manifest and every file it lists. Resolves with the labels of
   * files that still failed after retries (empty when all loaded).
   */
  async load(renderer: WebGPURenderer, onProgress: (p: LoadProgress) => void): Promise<string[]> {
    this.renderer = renderer;
    this.onProgress = onProgress;
    this.progress = { done: 0, total: 1, fraction: 0, current: 'manifest.json', bytes: 0, failed: [] };
    this.emit();
    try {
      const res = await fetch(`${BASE}manifest.json`, { cache: 'no-cache' });
      if (res.ok) this.manifest = { ...EMPTY_MANIFEST, ...(await res.json()) };
    } catch {
      this.log.push('manifest.json not found: procedural assets only');
    }
    const tasks = this.planTasks();
    this.progress.done = 1;
    this.progress.total = 1 + tasks.length;
    this.emit();
    await this.runTasks(tasks);
    return this.progress.failed;
  }

  /** Try the failed files again. */
  async retryFailed(): Promise<string[]> {
    const tasks = this.failed;
    this.failed = [];
    this.progress.failed = [];
    this.progress.done -= tasks.length;
    this.emit();
    await this.runTasks(tasks);
    return this.progress.failed;
  }

  /** Build materials and model parts from what loaded. Call once loading has ended. */
  finalize() {
    for (const s of SURFACES) this.surfaces.set(s, this.buildSurface(s));
    this.treeLods = this.buildTrees();
    for (const g of SCATTER_GROUPS) {
      const parts = this.buildVariants(g);
      if (parts.length) this.scatterParts.set(g, markShared(parts));
    }
    this.character = this.buildCharacter();
    this.sky = this.buildSky();
    const real = SURFACES.filter((s) => this.surfaces.get(s)?.real);
    this.log.push(
      `assets: ${real.length}/${SURFACES.length} surfaces, trees ${this.treeLods.real ? 'file' : 'procedural'}, ` +
        `scatter ${[...this.scatterParts.keys()].join(',') || 'none'}, rider ${this.character ? 'character' : 'procedural'}, sky ${this.sky.real ? 'HDRI' : 'procedural'}`,
    );
  }

  // ------------------------------------------------------------ downloading

  /** Pick the first sound format the browser can play. */
  private pickSound(v: string | string[] | null | undefined): string | null {
    if (!v) return null;
    const list = Array.isArray(v) ? v : [v];
    const probe = typeof Audio !== 'undefined' ? new Audio() : null;
    const type = (p: string) =>
      p.endsWith('.ogg') ? 'audio/ogg; codecs=opus' : p.endsWith('.mp3') ? 'audio/mpeg' : p.endsWith('.wav') ? 'audio/wav' : p.endsWith('.m4a') ? 'audio/mp4' : '';
    for (const p of list) if (!probe || probe.canPlayType(type(p)) !== '') return p;
    return list[list.length - 1] ?? null;
  }

  private planTasks(): Task[] {
    const m = this.manifest;
    const tasks: Task[] = [];
    const seen = new Set<string>();
    const add = (path: string | null | undefined, kind: FileKind, label: string) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      tasks.push({ path, kind, label });
    };
    add(m.hdri, 'hdri', 'Sky (HDRI)');
    for (const s of SURFACES) {
      const e = m.textures?.[s];
      if (!e) continue;
      add(e.albedo, 'texture', `${s} colour`);
      add(e.nra, 'texture-linear', `${s} detail`);
    }
    for (const g of ['tree', ...SCATTER_GROUPS] as const)
      for (const e of m.models?.[g] ?? []) add(e.url, 'gltf', `${g === 'tree' ? 'Tree' : 'Model'} ${e.url.split('/').pop()}`);
    add(m.models?.rider?.url, 'gltf', 'Rider');
    add(m.models?.rider?.anims, 'gltf', 'Rider animations');
    for (const [name, v] of Object.entries(m.sounds ?? {})) add(this.pickSound(v), 'sound', `Sound ${name}`);
    return tasks;
  }

  private emit() {
    const p = this.progress;
    let partial = 0;
    for (const f of this.inFlight.values()) partial += f;
    p.fraction = p.total ? Math.min(1, (p.done + partial) / p.total) : 1;
    this.onProgress({ ...p, failed: [...p.failed] });
  }

  private async runTasks(tasks: Task[]) {
    let next = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const t = tasks[next++];
        this.progress.current = t.label;
        this.emit();
        let ok = false;
        for (let attempt = 1; attempt <= ATTEMPTS && !ok; attempt++) {
          try {
            this.files.set(t.path, await this.loadFile(t));
            ok = true;
          } catch (err) {
            this.log.push(`${t.path}: attempt ${attempt} failed (${(err as Error).message})`);
            if (attempt < ATTEMPTS) await new Promise((r) => setTimeout(r, 400 * attempt * attempt));
          }
        }
        this.inFlight.delete(t.path);
        this.progress.done++;
        if (!ok) {
          this.failed.push(t);
          this.progress.failed.push(t.label);
        }
        this.emit();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length) }, worker));
    this.progress.current = '';
    this.emit();
  }

  /** Fetch with byte progress. The default fetch cache mode uses the browser HTTP cache. */
  private async download(path: string): Promise<ArrayBuffer> {
    const res = await fetch(BASE + path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body) return res.arrayBuffer();
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      this.progress.bytes += value.length;
      if (total) this.inFlight.set(path, Math.min(0.99, got / total));
      this.emit();
    }
    const out = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out.buffer;
  }

  private async loadFile(t: Task): Promise<unknown> {
    const buf = await this.download(t.path);
    if (t.kind === 'sound') return buf;
    if (t.kind === 'gltf') {
      // External buffers and images resolve relative to the file's folder.
      const dir = BASE + t.path.slice(0, t.path.lastIndexOf('/') + 1);
      const loader = await this.getGltfLoader();
      return await loader.parseAsync(buf, dir);
    }
    if ((t.kind === 'texture' || t.kind === 'texture-linear') && t.path.endsWith('.ktx2')) {
      const ktx2 = await this.getKtx2Loader();
      const tex = await new Promise<Texture>((resolve, reject) => ktx2.parse(buf, resolve as (t: unknown) => void, reject));
      tex.wrapS = tex.wrapT = RepeatWrapping;
      // The colour space comes from the file (sRGB transfer function for albedo maps).
      if (t.kind === 'texture-linear') tex.colorSpace = NoColorSpace;
      tex.anisotropy = 8;
      return tex;
    }
    const blobUrl = URL.createObjectURL(new Blob([buf], { type: mimeFor(t.path) }));
    try {
      if (t.kind === 'texture' || t.kind === 'texture-linear') {
        const tex = await new TextureLoader().loadAsync(blobUrl);
        tex.wrapS = tex.wrapT = RepeatWrapping;
        tex.colorSpace = t.kind === 'texture' ? SRGBColorSpace : NoColorSpace;
        tex.anisotropy = 8;
        return tex;
      }
      const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
      const tex = await new HDRLoader().loadAsync(blobUrl);
      tex.mapping = EquirectangularReflectionMapping;
      return tex;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private getKtx2Loader() {
    if (!this.ktx2Loader) {
      this.ktx2Loader = (async () => {
        // With no transcoder path, KTX2Loader uses the Basis transcoder that Vite bundles from three's examples/jsm/libs/basis.
        const { KTX2Loader } = await import('three/addons/loaders/KTX2Loader.js');
        const loader = new KTX2Loader();
        if (this.renderer) loader.detectSupport(this.renderer);
        return loader;
      })();
    }
    return this.ktx2Loader;
  }

  private getGltfLoader() {
    if (!this.gltfLoader) {
      this.gltfLoader = (async () => {
        const [{ GLTFLoader }, { DRACOLoader, DRACO_GLTF_CONFIG }, { MeshoptDecoder }, ktx2] = await Promise.all([
          import('three/addons/loaders/GLTFLoader.js'),
          import('three/addons/loaders/DRACOLoader.js'),
          import('three/addons/libs/meshopt_decoder.module.js'),
          this.getKtx2Loader(),
        ]);
        const loader = new GLTFLoader();
        loader.setDRACOLoader(new DRACOLoader().setDecoderPath(DRACO_GLTF_CONFIG));
        loader.setMeshoptDecoder(MeshoptDecoder);
        loader.setKTX2Loader(ktx2);
        return loader;
      })();
    }
    return this.gltfLoader;
  }

  // ------------------------------------------------------------ surfaces

  private procedural(kind: SurfaceKind) {
    let s = this.proceduralSets.get(kind);
    if (!s) this.proceduralSets.set(kind, (s = proceduralTextureSet(kind)));
    return s;
  }

  private buildSurface(s: Surface): SurfaceSet {
    const entry = this.manifest.textures?.[s];
    const albedo = entry?.albedo ? (this.files.get(entry.albedo) as Texture | undefined) : undefined;
    const nra = entry?.nra ? (this.files.get(entry.nra) as Texture | undefined) : undefined;
    if (albedo && nra) return { albedo, nra, scale: entry?.scale ?? FALLBACK[s].scale, real: true };
    const p = this.procedural(FALLBACK[s].kind);
    return { albedo: p.albedo!, nra: p.nra, scale: FALLBACK[s].scale, real: false };
  }

  surface(s: Surface): SurfaceSet {
    let set = this.surfaces.get(s);
    if (!set) this.surfaces.set(s, (set = this.buildSurface(s)));
    return set;
  }

  /** Shared PBR node material for a surface. UVs are expected in metres. */
  material(s: Surface): Material {
    const cached = this.materials.get(s);
    if (cached) return cached;
    const m = surfaceMaterial(this.surface(s));
    m.userData.shared = true;
    this.materials.set(s, m);
    return m;
  }

  // ------------------------------------------------------------ environment

  /** Sky texture, sun direction and colour (found in the HDRI when there is one) and the horizon colour for fog. */
  skyInfo(fallbackSun: Vector3): SkyInfo {
    if (this.sky) return this.sky;
    return (this.sky = this.buildSky(fallbackSun));
  }

  private buildSky(fallbackSun = new Vector3(-0.45, 0.75, 0.35).normalize()): SkyInfo {
    const hdr = this.manifest.hdri ? (this.files.get(this.manifest.hdri) as Texture | undefined) : undefined;
    if (hdr) {
      const info = analyseHdr(hdr);
      if (info) return { texture: hdr, ...info, real: true };
    }
    return { texture: proceduralSky(fallbackSun), sunDir: fallbackSun.clone(), sunColor: new Color(1, 0.95, 0.86), horizon: new Color(0x9fbcd8), real: false };
  }

  // ------------------------------------------------------------ models

  /**
   * Bake the meshes of `nodes` (or of the whole scene) into parts in the model's root space,
   * centred on x/z, grounded at y = 0 and scaled by the entry. `ref` sets the bounding box used for this.
   */
  private bake(root: Object3D, entry: ModelEntry, ref?: Box3): InstancePart[] {
    root.updateMatrixWorld(true);
    const box = ref ?? new Box3().setFromObject(root);
    const size = box.getSize(new Vector3());
    let sc = entry.scale ?? 1;
    if (entry.size) sc = entry.size / Math.max(size.x, size.z, 1e-3);
    if (entry.height) sc = entry.height / Math.max(size.y, 1e-3);
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    const fix = new Matrix4().makeScale(sc, sc, sc).multiply(new Matrix4().makeTranslation(-cx, -box.min.y, -cz));
    const inv = new Matrix4().copy(root.parent ? root.parent.matrixWorld : new Matrix4()).invert();
    const parts: InstancePart[] = [];
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const g: BufferGeometry = dequantize(m.geometry.clone());
      g.applyMatrix4(new Matrix4().multiplyMatrices(inv, m.matrixWorld));
      g.applyMatrix4(fix);
      g.computeBoundingSphere();
      const mat = Array.isArray(m.material) ? m.material[0] : (m.material as Material);
      parts.push({ geometry: g, material: mat });
    });
    return parts;
  }

  private buildVariants(group: ScatterGroup): InstancePart[][] {
    const out: InstancePart[][] = [];
    for (const e of this.manifest.models?.[group] ?? []) {
      const g = this.files.get(e.url) as GLTF | undefined;
      if (!g) continue;
      const scene = g.scene;
      if (e.split) {
        scene.updateMatrixWorld(true);
        const nodes: Object3D[] = [];
        scene.traverse((o) => {
          if ((o as Mesh).isMesh) nodes.push(o);
        });
        for (const n of nodes) out.push(this.bake(n, e, new Box3().setFromObject(n)));
      } else out.push(this.bake(scene, e));
    }
    for (const parts of out)
      for (const p of parts) {
        p.material.side = 0;
        nonMetal(p.material);
        // ETC1S mixes the ORM channels a little; a fixed roughness keeps scanned props from looking wet.
        const sm = p.material as MeshStandardMaterial;
        if (sm.isMeshStandardMaterial) {
          sm.roughnessMap = null;
          sm.roughness = 0.88;
        }
        const m = p.material as Material & { alphaTest?: number; transparent?: boolean };
        if (m.transparent) {
          // Instanced foliage cards: alpha test instead of blending so sorting does not matter.
          m.transparent = false;
          m.alphaTest = Math.max(m.alphaTest ?? 0, 0.5);
        }
      }
    return out;
  }

  private buildTrees(): TreeLods {
    const e = this.manifest.models?.tree?.[0];
    const g = e ? (this.files.get(e.url) as GLTF | undefined) : undefined;
    if (e && g && e.lods) {
      const scene = g.scene;
      scene.updateMatrixWorld(true);
      const lod0 = scene.getObjectByName('LOD0');
      if (lod0) {
        const ref = new Box3().setFromObject(lod0);
        const lods: InstancePart[][] = [];
        for (let i = 0; i < 3; i++) {
          const n = scene.getObjectByName(`LOD${i}`);
          if (n) lods.push(markShared([this.bake(n, e, ref)])[0]);
        }
        // Forest-grown Scots pines have a long bare trunk: stretch the part below the crown.
        const stretch = 2.1;
        const crown = 0.21;
        let height = e.height ?? 17;
        for (const parts of lods)
          for (const p of parts) {
            const pos = p.geometry.getAttribute('position');
            for (let i = 0; i < pos.count; i++) {
              const y = pos.getY(i);
              const yc = height * crown;
              pos.setY(i, y < yc ? y * stretch : y + yc * (stretch - 1));
            }
            pos.needsUpdate = true;
            p.geometry.computeBoundingSphere();
          }
        height *= 1 + crown * (stretch - 1);
        // The source needles are glossy and grey-blue; make them matte and greener, and shade the crown as one volume.
        // Node materials, so the forest can opt out of motion vectors (its instances are re-sorted every frame).
        const mats = new Map<Material, MeshStandardNodeMaterial>();
        for (const parts of lods)
          for (const p of parts) {
            foliageNormals(p.geometry);
            const src = p.material as MeshStandardMaterial;
            let m = mats.get(src);
            if (!m) {
              m = new MeshStandardNodeMaterial({
                map: src.map,
                aoMap: src.aoMap,
                color: new Color(0.78, 0.95, 0.62),
                roughness: 0.92,
                metalness: 0,
                side: src.side,
                alphaTest: src.alphaTest,
                envMapIntensity: 0.6,
                vertexColors: true,
              });
              m.mrtNode = mrt({ velocity: vec2(0, 0) });
              mats.set(src, m);
            }
            p.material = m;
          }
        return { lods, height, real: true };
      }
    }
    const pine = markShared(proceduralTrees())[1];
    return { lods: [pine, pine, pine], height: 11, real: false };
  }

  /** Conifer levels of detail (the far impostor is made by the world). */
  trees(): TreeLods {
    return this.treeLods ?? (this.treeLods = this.buildTrees());
  }

  /** Rock variants (file models, or procedural ones). */
  rocks(): InstancePart[][] {
    let r = this.scatterParts.get('rock');
    if (!r) this.scatterParts.set('rock', (r = markShared(proceduralRocks(this.material('rock')))));
    return r;
  }

  /** Variants of a scatter group; empty when the group has no files (stumps, roots and so on are then left out). */
  scatter(group: ScatterGroup): InstancePart[][] {
    if (group === 'rock') return this.rocks();
    return this.scatterParts.get(group) ?? [];
  }

  private buildCharacter(): RiderCharacter | null {
    const e = this.manifest.models?.rider;
    const g = e ? (this.files.get(e.url) as GLTF | undefined) : undefined;
    if (!e || !g) return null;
    const anims = e.anims ? (this.files.get(e.anims) as GLTF | undefined) : undefined;
    const box = new Box3().setFromObject(g.scene);
    const h = box.max.y - box.min.y;
    return { template: g.scene, clips: anims?.animations ?? [], scale: (e.height ?? 1.78) / Math.max(h, 1e-3) };
  }

  /** The skinned rider character, or null to use the procedural rider. */
  riderCharacter(): RiderCharacter | null {
    return this.character;
  }

  /** Procedural rider rig in team colours (the bike is always procedural). */
  rider(primary: Color, secondary: Color): RiderRig {
    return proceduralRider(primary, secondary);
  }

  /** Sizes and triangle counts of the loaded models, for the debug hook. */
  debugInfo() {
    const sz = (parts: InstancePart[]) =>
      parts.map((p) => {
        p.geometry.computeBoundingBox();
        const b = p.geometry.boundingBox!;
        const tris = (p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count) / 3;
        const m = p.material as Material & { map?: Texture | null; type: string };
        return `${(b.max.x - b.min.x).toFixed(1)}x${(b.max.y - b.min.y).toFixed(1)}x${(b.max.z - b.min.z).toFixed(1)} ${tris}t ${m.type}${m.map ? '+map' : ''}`;
      });
    const t = this.trees();
    return {
      trees: t.lods.map(sz),
      scatter: Object.fromEntries([...this.scatterParts.entries()].map(([k, v]) => [k, v.map(sz)])),
    };
  }

  /** Downloaded sound file bytes (a copy, decodeAudioData detaches it), or null to use the synth. */
  soundData(name: string): ArrayBuffer | null {
    const url = this.pickSound(this.manifest.sounds?.[name]);
    const buf = url ? (this.files.get(url) as ArrayBuffer | undefined) : undefined;
    return buf ? buf.slice(0) : null;
  }
}

/**
 * Crown normals point away from the trunk axis (and a little up), so the many small needle
 * polygons shade like one soft volume instead of faceted shards. Trunk vertices keep their normals.
 */
function foliageNormals(g: BufferGeometry) {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const h = b.max.y - b.min.y;
  const cx = (b.min.x + b.max.x) / 2;
  const cz = (b.min.z + b.max.z) / 2;
  const cy = b.min.y + h * 0.58;
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal');
  if (!nrm) return;
  const v = new Vector3();
  // Crown occlusion in vertex colours: needles deep inside and low in the crown get less sky light.
  const col = new Float32Array(pos.count * 3);
  const rMax = Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - cx;
    const y = pos.getY(i);
    const z = pos.getZ(i) - cz;
    const r = Math.hypot(x, z);
    const trunk = r < h * 0.035 && y < b.min.y + h * 0.75;
    const outer = Math.min(1, r / (rMax * 0.75));
    const high = Math.min(1, Math.max(0, (y - b.min.y) / h));
    const occ = trunk ? 0.8 : 0.42 + 0.4 * outer * outer + 0.25 * high;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = Math.min(1, occ);
    if (trunk) continue;
    v.set(x, (y - cy) * 0.7 + h * 0.12, z).normalize();
    nrm.setXYZ(i, v.x, v.y, v.z);
  }
  nrm.needsUpdate = true;
  g.setAttribute('color', new BufferAttribute(col, 3));
}

/** Scanned props have no metal; ETC1S noise in the ORM blue channel must not make them shiny. */
function nonMetal(mat: Material) {
  const m = mat as MeshStandardMaterial;
  if (!m.isMeshStandardMaterial) return;
  m.metalness = 0;
  m.metalnessMap = null;
  m.needsUpdate = true;
}

/**
 * meshopt-compressed files store positions and normals as normalised integers. Transforming those
 * in place clamps them to [-1, 1], so convert every attribute to float first.
 */
function dequantize(g: BufferGeometry): BufferGeometry {
  for (const name of Object.keys(g.attributes)) {
    const a = g.getAttribute(name);
    if (a.array instanceof Float32Array && !(a as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute) continue;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new BufferAttribute(out, a.itemSize));
  }
  return g;
}

function mimeFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return (
    { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', ktx2: 'image/ktx2' } as Record<string, string>
  )[ext] ?? 'application/octet-stream';
}

/**
 * Find the sun in an equirectangular HDR: the brightest region gives the direction and colour.
 * Also averages the sky just above the horizon for the fog colour.
 */
function analyseHdr(tex: Texture): Omit<SkyInfo, 'texture' | 'real'> | null {
  const img = tex.image as { data?: ArrayLike<number>; width: number; height: number } | undefined;
  if (!img?.data) return null;
  const { width: W, height: H, data } = img;
  const half = data instanceof Uint16Array;
  const ch = data.length / (W * H);
  const px = (i: number) => (half ? DataUtils.fromHalfFloat(data[i]) : data[i]);
  let best = -1;
  let bi = 0;
  const step = Math.max(1, Math.floor(W / 512));
  for (let y = 0; y < H / 2; y += step)
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * ch;
      const l = 0.2126 * px(i) + 0.7152 * px(i + 1) + 0.0722 * px(i + 2);
      if (l > best) {
        best = l;
        bi = y * W + x;
      }
    }
  // Refine: luminance-weighted centre of the pixels near the peak that are at least half as bright.
  const by = Math.floor(bi / W);
  const bx = bi % W;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  const sun = new Color(0, 0, 0);
  const R = Math.max(4, Math.floor(W / 128));
  for (let y = Math.max(0, by - R); y < Math.min(H, by + R); y++)
    for (let dx = -R; dx < R; dx++) {
      const x = (bx + dx + W) % W;
      const i = (y * W + x) * ch;
      const l = 0.2126 * px(i) + 0.7152 * px(i + 1) + 0.0722 * px(i + 2);
      if (l < best * 0.5) continue;
      sx += (bx + dx) * l;
      sy += y * l;
      sw += l;
      sun.r += px(i) * l;
      sun.g += px(i + 1) * l;
      sun.b += px(i + 2) * l;
    }
  const u = (sx / sw + 0.5) / W;
  // HDRLoader keeps flipY = true: data row 0 is the top of the sky (v = 1).
  const v = 1 - (sy / sw + 0.5) / H;
  const phi = (u - 0.5) * Math.PI * 2;
  const el = (v - 0.5) * Math.PI;
  const sunDir = new Vector3(Math.cos(el) * Math.cos(phi), Math.sin(el), Math.cos(el) * Math.sin(phi)).normalize();
  const m = Math.max(sun.r, sun.g, sun.b) || 1;
  sun.setRGB(sun.r / m, sun.g / m, sun.b / m);
  // Horizon: rows from 0 to 8 degrees above the horizon.
  const horizon = new Color(0, 0, 0);
  let n = 0;
  const y0 = Math.floor(H * (0.5 - 8 / 180));
  for (let y = y0; y < H / 2; y += 2)
    for (let x = 0; x < W; x += 8) {
      const i = (y * W + x) * ch;
      horizon.r += px(i);
      horizon.g += px(i + 1);
      horizon.b += px(i + 2);
      n++;
    }
  horizon.multiplyScalar(1 / Math.max(1, n));
  if (sunDir.y < 0.05) sunDir.y = 0.05;
  return { sunDir: sunDir.normalize(), sunColor: sun, horizon };
}

/** Library-owned geometry and materials survive World.dispose(). */
function markShared(variants: InstancePart[][]): InstancePart[][] {
  for (const parts of variants)
    for (const p of parts) {
      p.geometry.userData.shared = true;
      p.material.userData.shared = true;
    }
  return variants;
}
