import {
  Box3,
  Color,
  EquirectangularReflectionMapping,
  Group,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Material,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { proceduralRider, proceduralRocks, proceduralTrees, type InstancePart, type RiderRig } from './models';
import { proceduralSky, proceduralTextureSet, type SurfaceKind, type TextureSet } from './procedural';
import { EMPTY_MANIFEST, type AssetManifest, type ModelEntry } from './manifest';

const BASE = `${import.meta.env.BASE_URL}assets/`;
const KINDS: SurfaceKind[] = ['dirt', 'grass', 'rock', 'wood'];
const MAPS = ['albedo', 'normal', 'roughness', 'ao'] as const;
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

type FileKind = 'texture' | 'texture-linear' | 'hdri' | 'gltf' | 'sound';

interface Task {
  path: string;
  kind: FileKind;
  label: string;
}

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
  private textureSets = new Map<SurfaceKind, TextureSet>();
  private materials = new Map<string, MeshStandardMaterial>();
  private treeParts: InstancePart[][] | null = null;
  private rockParts: InstancePart[][] | null = null;
  private riderTemplate: Object3D | null = null;
  private renderer: WebGPURenderer | null = null;
  private gltfLoader: Promise<GLTFLoader> | null = null;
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
    for (const k of KINDS) this.textureSets.set(k, this.buildTextureSet(k));
    this.treeParts = markShared(this.buildParts('tree') ?? proceduralTrees());
    this.rockParts = markShared(this.buildParts('rock') ?? proceduralRocks(this.material('rock')));
    const e = this.manifest.models?.rider;
    const g = e ? (this.files.get(e.url) as GLTF | undefined) : undefined;
    if (e && g) {
      const obj = g.scene;
      obj.scale.setScalar(e.scale ?? 1);
      obj.traverse((o) => {
        if ((o as Mesh).isMesh) o.castShadow = true;
      });
      this.riderTemplate = obj;
    }
  }

  // ------------------------------------------------------------ downloading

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
    for (const k of KINDS) {
      const e = m.textures?.[k];
      if (!e) continue;
      for (const map of MAPS) add(e[map], map === 'albedo' ? 'texture' : 'texture-linear', `${k} ${map}`);
    }
    for (const e of m.models?.tree ?? []) add(e.url, 'gltf', `Tree ${e.url.split('/').pop()}`);
    for (const e of m.models?.rock ?? []) add(e.url, 'gltf', `Rock ${e.url.split('/').pop()}`);
    add(m.models?.rider?.url, 'gltf', 'Rider and bike');
    for (const [name, url] of Object.entries(m.sounds ?? {})) add(url, 'sound', `Sound ${name}`);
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
    const type = mimeFor(t.path);
    if (t.kind === 'sound') return buf;
    const blobUrl = URL.createObjectURL(new Blob([buf], { type }));
    try {
      if (t.kind === 'texture' || t.kind === 'texture-linear') {
        const tex = await new TextureLoader().loadAsync(blobUrl);
        tex.wrapS = tex.wrapT = RepeatWrapping;
        tex.colorSpace = t.kind === 'texture' ? SRGBColorSpace : NoColorSpace;
        tex.anisotropy = 8;
        return tex;
      }
      if (t.kind === 'hdri') {
        const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
        const tex = await new HDRLoader().loadAsync(blobUrl);
        tex.mapping = EquirectangularReflectionMapping;
        return tex;
      }
      // glTF: external buffers and images resolve relative to the file's folder.
      const dir = BASE + t.path.slice(0, t.path.lastIndexOf('/') + 1);
      const loader = await this.getGltfLoader();
      return await loader.parseAsync(buf, dir);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private getGltfLoader() {
    if (!this.gltfLoader) {
      this.gltfLoader = (async () => {
        // Decoder files are bundled by Vite from three's examples/jsm/libs (draco, basis).
        const [{ GLTFLoader }, { DRACOLoader, DRACO_GLTF_CONFIG }, { KTX2Loader }, { MeshoptDecoder }] = await Promise.all([
          import('three/addons/loaders/GLTFLoader.js'),
          import('three/addons/loaders/DRACOLoader.js'),
          import('three/addons/loaders/KTX2Loader.js'),
          import('three/addons/libs/meshopt_decoder.module.js'),
        ]);
        const loader = new GLTFLoader();
        loader.setDRACOLoader(new DRACOLoader().setDecoderPath(DRACO_GLTF_CONFIG));
        loader.setMeshoptDecoder(MeshoptDecoder);
        if (this.renderer) loader.setKTX2Loader(new KTX2Loader().detectSupport(this.renderer));
        return loader;
      })();
    }
    return this.gltfLoader;
  }

  // ------------------------------------------------------------ textures

  private buildTextureSet(kind: SurfaceKind): TextureSet {
    const entry = this.manifest.textures?.[kind];
    const fallback = proceduralTextureSet(kind);
    if (!entry) return fallback;
    const get = (p?: string) => (p ? (this.files.get(p) as Texture | undefined) : undefined);
    return {
      albedo: get(entry.albedo) ?? fallback.albedo,
      normal: get(entry.normal) ?? fallback.normal,
      roughness: get(entry.roughness) ?? fallback.roughness,
      ao: get(entry.ao) ?? fallback.ao,
      scale: entry.scale ?? fallback.scale,
    };
  }

  textureSet(kind: SurfaceKind): TextureSet {
    let s = this.textureSets.get(kind);
    if (!s) this.textureSets.set(kind, (s = this.buildTextureSet(kind)));
    return s;
  }

  /** Shared PBR material for a surface. UVs are expected in metres; the set's scale is applied here. */
  material(kind: SurfaceKind, opts: { vertexColors?: boolean } = {}): MeshStandardMaterial {
    const key = kind + (opts.vertexColors ? ':vc' : '');
    const cached = this.materials.get(key);
    if (cached) return cached;
    const set = this.textureSet(kind);
    const rep = 1 / set.scale;
    for (const t of [set.albedo, set.normal, set.roughness, set.ao]) t?.repeat.set(rep, rep);
    const m = new MeshStandardMaterial({
      map: set.albedo ?? null,
      normalMap: set.normal ?? null,
      roughnessMap: set.roughness ?? null,
      aoMap: set.ao ?? null,
      aoMapIntensity: 0.8,
      roughness: 1,
      metalness: 0,
      vertexColors: !!opts.vertexColors,
    });
    m.userData.shared = true;
    this.materials.set(key, m);
    return m;
  }

  // ------------------------------------------------------------ environment

  /** HDRI from the manifest, or a procedural sky. Used as background and environment. */
  environment(sunDir: Vector3): Texture {
    const hdr = this.manifest.hdri ? (this.files.get(this.manifest.hdri) as Texture | undefined) : undefined;
    return hdr ?? proceduralSky(sunDir);
  }

  // ------------------------------------------------------------ models

  /** Flatten a glTF scene into instanceable parts (geometry baked to the model root). */
  private toParts(gltf: GLTF, entry: ModelEntry): InstancePart[] {
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    const box = new Box3().setFromObject(scene);
    const parts: InstancePart[] = [];
    const sc = entry.scale ?? 1;
    scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      // Ground the model at y=0 and apply the manifest scale.
      g.translate(0, -box.min.y, 0);
      g.scale(sc, sc, sc);
      parts.push({ geometry: g, material: Array.isArray(m.material) ? m.material[0] : (m.material as Material) });
    });
    return parts;
  }

  private buildParts(kind: 'tree' | 'rock'): InstancePart[][] | null {
    const out: InstancePart[][] = [];
    for (const e of this.manifest.models?.[kind] ?? []) {
      const g = this.files.get(e.url) as GLTF | undefined;
      if (g) out.push(this.toParts(g, e));
    }
    return out.length ? out : null;
  }

  /** Tree variants, each a list of parts to instance. */
  trees(): InstancePart[][] {
    return this.treeParts ?? (this.treeParts = markShared(proceduralTrees()));
  }

  rocks(): InstancePart[][] {
    return this.rockParts ?? (this.rockParts = markShared(proceduralRocks(this.material('rock'))));
  }

  /**
   * A rider rig in team colours. With a glTF rider (bike and rider in one file,
   * facing -z, origin at ground contact) the whole model becomes the body.
   */
  rider(primary: Color, secondary: Color): RiderRig {
    if (this.riderTemplate) {
      const rig = proceduralRider(primary, secondary);
      rig.pivot.clear();
      const body = new Group();
      const model = this.riderTemplate.clone(true);
      model.position.y = -rig.pivotHeight;
      body.add(model);
      rig.pivot.add(body);
      return { root: rig.root, pivot: rig.pivot, bike: body, wheels: [], body, pivotHeight: rig.pivotHeight };
    }
    return proceduralRider(primary, secondary);
  }

  /** Downloaded sound file bytes (a copy, decodeAudioData detaches it), or null to use the synth. */
  soundData(name: string): ArrayBuffer | null {
    const url = this.manifest.sounds?.[name];
    const buf = url ? (this.files.get(url) as ArrayBuffer | undefined) : undefined;
    return buf ? buf.slice(0) : null;
  }
}

function mimeFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return (
    { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', ktx2: 'image/ktx2' } as Record<string, string>
  )[ext] ?? 'application/octet-stream';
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
