import {
  Box3,
  Quaternion,
  BufferAttribute,
  MeshStandardNodeMaterial,
  Color,
  DataTexture,
  DataUtils,
  DoubleSide,
  Group,
  EquirectangularReflectionMapping,
  Matrix4,
  Mesh,
  NoColorSpace,
  Object3D,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type AnimationClip,
  type BufferGeometry,
  type Material,
  type Node,
  type MeshStandardMaterial,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { clamp, cameraViewMatrix, dot, float, materialColor, mix, mrt, mx_noise_float, normalMap, normalViewGeometry, positionGeometry, positionLocal, smoothstep, sqrt, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { addFirstPersonValues, gripPose, isRiderModel } from '../render/riderModel';
import { proceduralRider, proceduralRocks, proceduralTrees, type BikeContacts, type InstancePart, type RiderRig } from './models';
import { proceduralSky, proceduralTextureSet, type SurfaceKind } from './procedural';
import { EMPTY_MANIFEST, SCATTER_GROUPS, SURFACES, type AssetManifest, type ModelEntry, type ScatterGroup, type Surface } from './manifest';
import { AssetStore, assetHref } from './store';
import { verifyAsset } from './verify';
import { cameraVelocity, leafShading, registerCutout, surfaceMaterial, wetness, withoutNodeRecord } from '../render/materials';

const BASE = `${import.meta.env.BASE_URL}assets/`;
const ATTEMPTS = 3;
/** A download is aborted when no byte arrives for this long (ms). Then the attempt and retry path takes over. */
const IDLE_MS = 20000;
const PARALLEL = 4;

/** Progress for the loading screen. */
export interface LoadProgress {
  done: number;
  total: number;
  /** 0..1, item count blended with the bytes of files in flight. */
  fraction: number;
  current: string;
  /** Bytes downloaded from the network so far (files read from the store do not count). */
  bytes: number;
  /** Bytes the network has to deliver for this load (0 when every file is stored). */
  downloadTotal: number;
  /** Files that came from the store. */
  stored: number;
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
  /**
   * The texture nodes of materials that read this set (registered by `surfaceTexture`). When the real files arrive after
   * the game started, `swapSurface` puts them into these nodes: no material is built again.
   */
  nodes?: { albedo: { value: Texture }[]; nra: { value: Texture }[] };
}

/** Tree levels of detail: index 0 is the most detailed. Each level is a list of instanced parts. */
export interface TreeLods {
  /** Species name (the file name without extension), or 'procedural'. */
  id: string;
  lods: InstancePart[][];
  height: number;
  /** Share of this species among the trees near the trail and in the far forest. */
  weight: { near: number; far: number };
  real: boolean;
}

/** A skinned character to put on the bike, plus its animation clips. */
/** The loaded race-venue files. Each one is missing when it is not in the manifest or did not load. */
export interface VenueFiles {
  start?: GLTF;
  finish?: GLTF;
  dressing?: GLTF;
  crowd?: GLTF;
  impostorAlbedo?: Texture;
  impostorNormal?: Texture;
}

export interface RiderCharacter {
  template: Object3D;
  clips: AnimationClip[];
  /** Scale that makes the character `height` metres tall. */
  scale: number;
  /** Set for the Blender rider model: the finger pose of the grip (local rotations by bone name). */
  model?: { grip: Map<string, Quaternion> };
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
  /** Content hash from the manifest: the store key is path + hash. */
  hash?: string;
  /** Size from the manifest: the check before the file is stored. */
  bytes?: number;
}

/** Drop the largest mip levels of a compressed texture (smaller in memory and cheaper to sample). */
export function dropMips(tex: Texture, n: number) {
  const t = tex as unknown as { mipmaps?: { data: unknown; width: number; height: number }[]; isCompressedTexture?: boolean; image: { width: number; height: number } };
  if (n <= 0 || !t.isCompressedTexture || !t.mipmaps || t.mipmaps.length <= n + 1) return;
  const keep = t.mipmaps.slice(n);
  if (keep[0].width < 32 || keep[0].height < 32) return;
  t.mipmaps = keep;
  t.image.width = keep[0].width;
  t.image.height = keep[0].height;
}

let flat: Texture | null = null;
/** A 1x1 packed map for surfaces without a detail map: flat normal, roughness 0.85, no occlusion. */
function flatNra(): Texture {
  if (!flat) {
    flat = new DataTexture(new Uint8Array([128, 128, 217, 255]), 1, 1, RGBAFormat);
    flat.colorSpace = NoColorSpace;
    flat.wrapS = flat.wrapT = RepeatWrapping;
    flat.needsUpdate = true;
  }
  return flat;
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
  leaves: { kind: 'dirt', scale: 4 },
  bark: { kind: 'wood', scale: 2.4 },
  // Scan tiles (trail tread and rock slab): without the files the trail material leaves them out.
  tread: { kind: 'dirt', scale: 2.4 },
  slab: { kind: 'rock', scale: 3 },
  // Bark relief of the roots across the trail (baked; without the files the roots use the plain bark).
  rootbark: { kind: 'wood', scale: 1.2 },
};

/**
 * The single place the game asks for art. Files listed in public/assets/manifest.json
 * are downloaded first (with progress and retries; the browser HTTP cache keeps
 * them for the next visit). Every getter returns the file-based asset when it
 * loaded, and the procedural version otherwise.
 */
export class AssetLibrary {
  manifest: AssetManifest = EMPTY_MANIFEST;
  /** The manifest file in assets/ (manifest-lite.json is the smaller Lite set). */
  manifestUrl = 'manifest.json';
  /** KTX2 mip levels to drop after loading (phones: smaller textures in memory). */
  mipSkip = 0;
  /** True when the saved quality draws no crowd: the crowd files are left out of the download and the decode. */
  skipCrowd = false;
  private files = new Map<string, unknown>();
  private failed: Task[] = [];
  private manifestFailed = false;
  private surfaces = new Map<Surface, SurfaceSet>();
  private proceduralSets = new Map<SurfaceKind, ReturnType<typeof proceduralTextureSet>>();
  private materials = new Map<string, Material>();
  private treeSpecies: TreeLods[] | null = null;
  private bikeTemplate: Object3D | null = null;
  private frameMaterials = new Map<number, Material>();
  private scatterParts = new Map<ScatterGroup, InstancePart[][]>();
  private character: RiderCharacter | null = null;
  private sky: SkyInfo | null = null;
  private renderer: WebGPURenderer | null = null;
  private gltfLoader: Promise<GLTFLoader> | null = null;
  private ktx2Loader: Promise<KTX2Loader> | null = null;
  private progress: LoadProgress = { done: 0, total: 0, fraction: 0, current: '', bytes: 0, downloadTotal: 0, stored: 0, failed: [] };
  private store: AssetStore | null = null;
  /** Set when the asset store refuses a file (quota, eviction): later downloads use the HTTP cache again. */
  private storeFailed = false;
  /** Time and bytes of the hash checks of stored files (measured at load). */
  private hashMs = 0;
  private hashBytes = 0;
  private storeOpened = false;
  private manifestReady = false;
  private inFlight = new Map<string, number>();
  private onProgress: (p: LoadProgress) => void = () => {};
  readonly log: string[] = [];
  /** Background mode (a first visit): models and the sky are kept as bytes and decoded between runs; textures swap in live. */
  private defer = false;
  private deferred = new Map<string, { task: Task; buf: ArrayBuffer }>();
  private deferredPending = 0;
  /** Surfaces whose real textures arrived and wait for their swap (one per frame). */
  private swapQueue: Surface[] = [];
  private soundsPending = 0;
  /** Called when something arrived in background mode. */
  events: { onSounds?: () => void; onModelsReady?: () => void; onDone?: (failed: string[]) => void } = {};

  /**
   * Download the manifest and every file it lists. Resolves with the labels of
   * files that still failed after retries (empty when all loaded).
   */
  async load(renderer: WebGPURenderer, onProgress: (p: LoadProgress) => void): Promise<string[]> {
    this.renderer = renderer;
    this.onProgress = onProgress;
    this.progress = { done: 0, total: 1, fraction: 0, current: this.manifestUrl, bytes: 0, downloadTotal: 0, stored: 0, failed: [] };
    this.emit();
    if (!(await this.loadManifest())) {
      // The player can retry or continue with procedural assets.
      this.manifestFailed = true;
      this.progress.done = 1;
      this.progress.failed.push('manifest.json');
      this.emit();
      return this.progress.failed;
    }
    const tasks = this.planTasks();
    this.progress.done = 1;
    this.progress.total = 1 + tasks.length;
    this.progress.downloadTotal = (await this.missing(tasks)).bytes;
    this.emit();
    await this.runTasks(tasks);
    await this.pruneStore();
    return this.progress.failed;
  }

  /**
   * First visit: start the downloads and return at once. The game runs on the procedural fallbacks (call `finalize()`
   * after this). Textures swap in as they arrive (`tickUpgrades`, one surface per frame); models, the sky and sounds are
   * kept and applied between runs (`applyDeferred`) so that no frame has to decode a large file.
   * Returns false when the manifest cannot be read (the game then stays on the fallbacks).
   */
  async startBackground(renderer: WebGPURenderer, onProgress: (p: LoadProgress) => void): Promise<boolean> {
    this.renderer = renderer;
    this.onProgress = onProgress;
    this.defer = true;
    if (!(await this.loadManifest())) return false;
    const tasks = this.planTasks().sort((a, b) => priority(a) - priority(b));
    this.progress = { done: 0, total: tasks.length, fraction: 0, current: '', bytes: 0, downloadTotal: (await this.missing(tasks)).bytes, stored: 0, failed: [] };
    this.deferredPending = tasks.filter((t) => t.kind === 'gltf' || t.kind === 'hdri').length;
    this.soundsPending = tasks.filter((t) => t.kind === 'sound').length;
    this.emit();
    void this.runTasks(tasks).then(async () => {
      await this.pruneStore();
      this.events.onDone?.(this.progress.failed);
    });
    return true;
  }

  /** True when every model and the sky are downloaded and wait to be decoded (background mode). */
  hasDeferredReady(): boolean {
    return this.deferred.size > 0 && this.deferredPending <= 0;
  }

  /** True while files are still downloading or decoding in background mode. */
  get backgroundBusy(): boolean {
    return this.defer && this.progress.done < this.progress.total;
  }

  /**
   * Decode the models and the sky that arrived in background mode, one file per turn, and build the model parts again
   * (trees, rocks, scatter, bike, rider, sky). The caller then builds the world again. Call it when no run is going.
   */
  async applyDeferred(): Promise<boolean> {
    const items = [...this.deferred.values()];
    if (!items.length) return false;
    this.deferred.clear();
    for (const { task, buf } of items) {
      try {
        this.files.set(task.path, await this.decodeFile(task, buf));
      } catch (err) {
        this.log.push(`${task.path}: could not be decoded (${(err as Error).message})`);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    this.refreshModels();
    return true;
  }

  /** Parts that model files replaced (procedural trees and rocks). */
  private retired: InstancePart[] = [];

  /** Free the parts that `applyDeferred` replaced. Call it after the world was built again from the new parts. */
  releaseRetired() {
    const live = new Set<unknown>();
    for (const t of this.treeSpecies ?? []) for (const l of t.lods) for (const p of l) live.add(p.geometry), live.add(p.material);
    for (const parts of this.scatterParts.values()) for (const l of parts) for (const p of l) live.add(p.geometry), live.add(p.material);
    for (const p of this.retired) {
      if (!live.has(p.geometry)) p.geometry.dispose();
      if (!live.has(p.material) && !([...this.materials.values()] as unknown[]).includes(p.material)) p.material.dispose();
    }
    this.retired = [];
  }

  /** Build the parts that come from model files and the sky again (the surfaces are swapped live). */
  private refreshModels() {
    // The world that is on screen still uses the old parts: they are freed by `releaseRetired`, after the world is built again.
    for (const t of this.treeSpecies ?? []) if (!t.real) for (const l of t.lods) this.retired.push(...l);
    for (const parts of this.scatterParts.values()) for (const l of parts) this.retired.push(...l);
    this.scatterParts.clear();
    this.treeSpecies = this.buildTrees();
    this.bikeTemplate = this.buildBikeTemplate();
    for (const g of SCATTER_GROUPS) {
      const parts = this.buildVariants(g);
      if (parts.length) this.scatterParts.set(g, markShared(parts));
    }
    this.character = this.buildCharacter();
    this.sky = this.buildSky();
    this.log.push(`assets applied: trees ${this.treeSpecies.map((t) => t.id).join('+')}, bike ${this.bikeTemplate ? 'file' : 'procedural'}, rider ${this.character ? 'character' : 'procedural'}, sky ${this.sky.real ? 'HDRI' : 'procedural'}`);
  }

  /** Call once per frame. Swaps the real textures of one surface (when some arrived) into the materials. Returns true when it did. */
  tickUpgrades(): boolean {
    const s = this.swapQueue.shift();
    return s !== undefined && this.swapSurface(s);
  }

  /** Put the real textures of a surface that used the procedural fallback into the nodes that read it. */
  private swapSurface(s: Surface): boolean {
    const set = this.surfaces.get(s);
    const e = this.manifest.textures?.[s];
    if (!set || set.real || !e?.albedo) return false;
    const albedo = this.files.get(e.albedo) as Texture | undefined;
    const nra = e.nra ? (this.files.get(e.nra) as Texture | undefined) : flatNra();
    if (!albedo || !nra) return false;
    set.albedo = albedo;
    set.nra = nra;
    set.real = true;
    for (const n of set.nodes?.albedo ?? []) n.value = albedo;
    for (const n of set.nodes?.nra ?? []) n.value = nra;
    return true;
  }

  /** A file arrived in background mode: queue its surface, count the sounds and the models. */
  private noteLoaded(t: Task, ok: boolean) {
    if (!this.defer) return;
    if (t.kind === 'gltf' || t.kind === 'hdri') {
      this.deferredPending--;
      if (this.deferredPending <= 0 && this.deferred.size > 0) this.events.onModelsReady?.();
    } else if (t.kind === 'sound') {
      this.soundsPending--;
      if (this.soundsPending <= 0) this.events.onSounds?.();
    } else if (ok) {
      for (const s of SURFACES) {
        const e = this.manifest.textures?.[s];
        if (!e || (e.albedo !== t.path && e.nra !== t.path)) continue;
        if (this.files.has(e.albedo!) && (!e.nra || this.files.has(e.nra)) && !this.swapQueue.includes(s)) this.swapQueue.push(s);
      }
    }
  }

  /**
   * What a load of this manifest needs from the network: the bytes and files not in the store yet.
   * Loads the manifest (the stored copy when the network is slow). Null when the manifest cannot be read.
   */
  async inspect(): Promise<{ files: number; missingFiles: number; totalBytes: number; missingBytes: number } | null> {
    if (!(await this.loadManifest())) return null;
    const tasks = this.planTasks();
    const miss = await this.missing(tasks);
    const totalBytes = tasks.reduce((a, t) => a + (this.manifest.files?.[t.path]?.bytes ?? 0), 0);
    return { files: tasks.length, missingFiles: miss.files, totalBytes, missingBytes: miss.bytes };
  }

  private async openStore(): Promise<AssetStore | null> {
    if (!this.storeOpened) {
      this.storeOpened = true;
      this.store = await AssetStore.open();
    }
    return this.store;
  }

  private async missing(tasks: Task[]): Promise<{ files: number; bytes: number }> {
    const store = await this.openStore();
    let files = 0;
    let bytes = 0;
    for (const t of tasks) {
      if (store && t.hash && (await store.has(assetHref(t.path, t.hash)))) continue;
      files++;
      bytes += this.manifest.files?.[t.path]?.bytes ?? 0;
    }
    return { files, bytes };
  }

  /** After a full load: drop stored files whose hash is not in the manifest any more. */
  private async pruneStore() {
    if (!this.store || this.progress.failed.length || !this.manifest.files) return;
    const keep = new Set<string>();
    for (const [path, f] of Object.entries(this.manifest.files)) keep.add(assetHref(path, f.hash));
    for (const m of ['manifest.json', 'manifest-lite.json']) keep.add(assetHref(m));
    const n = await this.store.prune(keep);
    if (n) this.log.push(`store: removed ${n} old files`);
  }

  /**
   * Fetch and parse the manifest, with the same attempts as other files. The manifest is always checked on the
   * network (it holds the hashes). With a stored copy the wait is short, so a player with no network still starts.
   */
  private async loadManifest(): Promise<boolean> {
    if (this.manifestReady) return true;
    const store = await this.openStore();
    const key = assetHref(this.manifestUrl);
    const stored = store ? await store.get(key) : null;
    const attempts = stored ? 1 : ATTEMPTS;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const buf = await this.download(this.manifestUrl, { cache: 'no-cache' }, false, stored ? 4000 : IDLE_MS);
        const parsed = JSON.parse(new TextDecoder().decode(buf));
        this.manifest = { ...EMPTY_MANIFEST, ...parsed };
        this.manifestReady = true;
        if (store) void store.put(key, buf, 'application/json');
        return true;
      } catch (err) {
        this.log.push(`manifest.json: attempt ${attempt} failed (${(err as Error).message})`);
        if (attempt < attempts) await new Promise((r) => setTimeout(r, 400 * attempt * attempt));
      }
    }
    if (stored) {
      try {
        this.manifest = { ...EMPTY_MANIFEST, ...JSON.parse(new TextDecoder().decode(stored)) };
        this.manifestReady = true;
        this.log.push('manifest: using the stored copy (no network)');
        return true;
      } catch {
        /* fall through */
      }
    }
    return false;
  }

  /** Try the failed files again. */
  async retryFailed(): Promise<string[]> {
    this.progress.failed = [];
    if (this.manifestFailed) {
      this.emit();
      if (!(await this.loadManifest())) {
        this.progress.failed.push('manifest.json');
        this.emit();
        return this.progress.failed;
      }
      this.manifestFailed = false;
      const tasks = this.planTasks();
      this.progress.total = 1 + tasks.length;
      this.progress.done = 1;
      this.progress.downloadTotal = (await this.missing(tasks)).bytes;
      this.emit();
      await this.runTasks(tasks);
      await this.pruneStore();
      return this.progress.failed;
    }
    const tasks = this.failed;
    this.failed = [];
    this.progress.done -= tasks.length;
    this.emit();
    await this.runTasks(tasks);
    await this.pruneStore();
    return this.progress.failed;
  }

  /** Build materials and model parts from what loaded. Call once loading has ended. */
  finalize() {
    for (const s of SURFACES) this.surfaces.set(s, this.buildSurface(s));
    this.treeSpecies = this.buildTrees();
    this.bikeTemplate = this.buildBikeTemplate();
    for (const g of SCATTER_GROUPS) {
      const parts = this.buildVariants(g);
      if (parts.length) this.scatterParts.set(g, markShared(parts));
    }
    this.character = this.buildCharacter();
    this.sky = this.buildSky();
    const real = SURFACES.filter((s) => this.surfaces.get(s)?.real);
    this.log.push(
      `assets: ${real.length}/${SURFACES.length} surfaces, trees ${this.treeSpecies.map((t) => t.id).join('+')}, bike ${this.bikeTemplate ? 'file' : 'procedural'}, ` +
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
      tasks.push({ path, kind, label, hash: m.files?.[path]?.hash, bytes: m.files?.[path]?.bytes });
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
    add(m.models?.bike?.url, 'gltf', 'Bike');
    add(m.models?.rider?.url, 'gltf', 'Rider');
    add(m.models?.rider?.anims, 'gltf', 'Rider animations');
    add(m.models?.rider?.mtb, 'gltf', 'Rider model');
    const v = m.venue;
    add(v?.start, 'gltf', 'Race start');
    add(v?.finish, 'gltf', 'Race finish');
    add(v?.dressing, 'gltf', 'Course dressing');
    // Quality Low and Mobile draw no crowd: its files are not downloaded or decoded (a higher quality applies on the next load).
    if (!this.skipCrowd) {
      add(v?.crowd, 'gltf', 'Crowd');
      add(v?.impostorAlbedo, 'texture', 'Crowd colour');
      add(v?.impostorNormal, 'texture-linear', 'Crowd normals');
    }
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
            const v = await this.loadFile(t);
            if (v !== DEFERRED) this.files.set(t.path, v);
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
        this.noteLoaded(t, ok);
        this.emit();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length) }, worker));
    this.progress.current = '';
    this.emit();
  }

  /** Fetch with byte progress. The default fetch cache mode uses the browser HTTP cache. */
  private async download(path: string, init: RequestInit = {}, track = true, idleMs = IDLE_MS): Promise<ArrayBuffer> {
    // Abort when no byte arrives for IDLE_MS (a stalled connection).
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(), idleMs);
    };
    try {
      arm();
      const res = await fetch(BASE + path, { ...init, signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      if (!res.body) return await res.arrayBuffer();
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let got = 0;
      for (;;) {
        arm();
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        if (track) {
          this.progress.bytes += value.length;
          if (total) this.inFlight.set(path, Math.min(0.99, got / total));
          this.emit();
        }
      }
      const out = new Uint8Array(got);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return out.buffer;
    } catch (err) {
      if (ctl.signal.aborted) throw new Error(`no data for ${idleMs / 1000} s`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The bytes of a file: from the store when its hash is stored, else from the network (and then stored).
   * `fromStore` tells loadFile that the bytes are a stored copy, which it deletes when the decoder refuses it.
   */
  private async fetchTask(t: Task): Promise<{ buf: ArrayBuffer; key?: string; fromStore: boolean }> {
    const store = this.store;
    // The ?v=<hash> URL is always used when the hash is known: a changed file has a new URL, so a long HTTP cache lifetime cannot give an old file.
    const url = t.hash ? `${t.path}?v=${t.hash}` : t.path;
    if (store && t.hash) {
      const key = assetHref(t.path, t.hash);
      const hit = await store.get(key);
      if (hit) {
        // Models and textures are also checked by hash (corrupted stored bytes are downloaded again); the size alone does not show them.
        let bad: string | null = null;
        if (t.bytes !== undefined && hit.byteLength !== t.bytes) bad = 'the wrong size';
        else if (t.hash && (t.kind === 'gltf' || t.kind === 'texture' || t.kind === 'texture-linear')) {
          const t0 = performance.now();
          const why = await verifyAsset(hit, t);
          this.hashMs += performance.now() - t0;
          this.hashBytes += hit.byteLength;
          if (why) bad = `a ${why}`;
        }
        if (!bad) {
          this.progress.stored++;
          return { buf: hit, key, fromStore: true };
        }
        this.log.push(`${t.path}: stored copy has ${bad}, deleted`);
        await store.delete(key);
      }
      // The store is the cache: no second copy in the HTTP cache (cache: no-store).
      // After a failed put (quota, eviction) the HTTP cache is used again, so a file is not downloaded on every visit.
      const buf = await this.download(url, this.storeFailed ? {} : { cache: 'no-store' });
      const bad = await verifyAsset(buf, t);
      if (bad) throw new Error(`the file does not match the manifest (${bad})`);
      // Store before the decoder takes the buffer (a transcoder worker can detach it).
      if (!(await store.put(key, buf, mimeFor(t.path)))) {
        this.storeFailed = true;
        this.log.push(`${t.path}: could not be stored`);
      }
      return { buf, key, fromStore: false };
    }
    const buf = await this.download(url);
    const bad = t.hash ? await verifyAsset(buf, t) : null;
    if (bad) throw new Error(`the file does not match the manifest (${bad})`);
    return { buf, fromStore: false };
  }

  private async loadFile(t: Task): Promise<unknown> {
    const got = await this.fetchTask(t);
    // Background mode: models and the sky wait as bytes; they are decoded between runs.
    if (this.defer && (t.kind === 'gltf' || t.kind === 'hdri')) {
      this.deferred.set(t.path, { task: t, buf: got.buf });
      return DEFERRED;
    }
    try {
      return await this.decodeFile(t, got.buf);
    } catch (err) {
      // A stored copy that does not decode is deleted, so the next attempt (or Retry) downloads the file again.
      if (got.fromStore && got.key) await this.store?.delete(got.key);
      throw err;
    }
  }

  private async decodeFile(t: Task, buf: ArrayBuffer): Promise<unknown> {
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
      dropMips(tex, this.mipSkip);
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
    // The Lite set has the colour map only: flat normal, mid roughness and no occlusion. When the manifest has a detail
    // map that did not arrive yet (background mode), the set is not real: `swapSurface` puts both maps in when it does.
    if (albedo) return { albedo, nra: flatNra(), scale: entry?.scale ?? FALLBACK[s].scale, real: !entry?.nra };
    // The scale of the manifest also applies to the fallback, so a later swap of the real files does not change the mapping.
    const p = this.procedural(FALLBACK[s].kind);
    return { albedo: p.albedo!, nra: p.nra, scale: entry?.scale ?? FALLBACK[s].scale, real: false };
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
    // Rock and bark get the wet sheen of damp conditions.
    const m = withoutNodeRecord(() => surfaceMaterial(this.surface(s), { wet: s === 'rock' || s === 'bark' || s === 'slab' ? 1 : 0.5 }));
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
      } else out.push(this.bake(scene, e, e.native ? nativeBox(scene) : undefined));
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
        // Rocks and the baked trail stones: the grey-brown of the hillside rock, darker near the ground.
        if ((group === 'rock' || group === 'trailrock') && sm.isMeshStandardMaterial) p.material = rockMaterial(sm);
        const m = p.material as Material & { alphaTest?: number; transparent?: boolean };
        if (m.transparent) {
          // Instanced foliage cards: alpha test instead of blending so sorting does not matter.
          m.transparent = false;
          m.alphaTest = Math.max(m.alphaTest ?? 0, 0.5);
        }
        if (group === 'fern' && (m.alphaTest ?? 0) > 0) p.material = foliageMaterial(p.material as MeshStandardMaterial, new Color(0.55, 0.66, 0.48), 0.55, 0.65);
      }
    return out;
  }

  private buildTrees(): TreeLods[] {
    const out: TreeLods[] = [];
    for (const e of this.manifest.models?.tree ?? []) {
      const g = this.files.get(e.url) as GLTF | undefined;
      if (!g || !e.lods) continue;
      const id = e.species ?? e.url;
      const scene = g.scene;
      scene.updateMatrixWorld(true);
      const height = e.height ?? 15;
      // The files are in metres with the trunk base at the origin: bake without centring or grounding.
      const ref = new Box3(new Vector3(-1, 0, -1), new Vector3(1, height, 1));
      const lods: InstancePart[][] = [];
      for (let i = 0; i < 4; i++) {
        const n = scene.getObjectByName(`LOD${i}`);
        if (!n) break;
        lods.push(this.bake(n, { url: e.url, scale: 1 }, ref));
      }
      if (!lods.length) continue;
      const style = TREE_STYLE[id] ?? TREE_STYLE.default;
      // Node materials, so the forest can opt out of motion vectors (its instances are re-sorted every frame).
      const mats = new Map<Material, Material>();
      for (const parts of lods)
        for (const p of parts) {
          const src = p.material as MeshStandardMaterial;
          const leaf = src.alphaTest > 0 || src.transparent;
          shadeCrown(p.geometry, leaf, height, style.crown, style.shade);
          let m = mats.get(src);
          if (!m) {
            m = leaf ? foliageMaterial(src, style.leaf, 0, style.sat) : barkMaterial(src, style.bark, this.surface('bark'), !!style.birch);
            mats.set(src, m);
          }
          p.material = m;
        }
      out.push({ id, lods: markShared(lods), height, weight: e.weight ?? { near: 1, far: 1 }, real: true });
    }
    // The far level of the conifer is the (cheap) pine, scaled to the same height.
    const conifer = out.find((t) => t.id === 'conifer_sereib');
    const pine = out.find((t) => t.id === 'pine_wenedi');
    if (conifer && pine && pine.lods.length > 1 && conifer.lods.length < 3) {
      const k = conifer.height / pine.height;
      const far = pine.lods[1].map((p) => ({ geometry: p.geometry.clone().scale(k, k, k), material: p.material }));
      far.forEach((p) => (p.geometry.userData.shared = true));
      conifer.lods.push(far);
    }
    if (out.length) return out;
    const pine0 = markShared(proceduralTrees())[1];
    return [{ id: 'procedural', lods: [pine0, pine0, pine0], height: 11, weight: { near: 1, far: 1 }, real: false }];
  }

  /** The tree species (the far impostors are made by the game). */
  trees(): TreeLods[] {
    return this.treeSpecies ?? (this.treeSpecies = this.buildTrees());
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
    const anims = e?.anims ? (this.files.get(e.anims) as GLTF | undefined) : undefined;
    // The Blender rider model replaces the old body and the code-made kit when its file loaded and has what the game needs.
    const mg = e?.mtb ? (this.files.get(e.mtb) as GLTF | undefined) : undefined;
    if (e && mg && isRiderModel(mg.scene, mg.animations)) {
      addFirstPersonValues(mg.scene);
      const b = new Box3().setFromObject(mg.scene);
      return { template: mg.scene, clips: anims?.animations ?? [], scale: (e.height ?? 1.78) / Math.max(b.max.y - b.min.y, 1e-3), model: { grip: gripPose(mg.animations) } };
    }
    if (e?.mtb) this.log.push(`${e.mtb}: not usable, the old rider is used`);
    const g = e ? (this.files.get(e.url) as GLTF | undefined) : undefined;
    if (!e || !g) return null;
    const box = new Box3().setFromObject(g.scene);
    const h = box.max.y - box.min.y;
    return { template: g.scene, clips: anims?.animations ?? [], scale: (e.height ?? 1.78) / Math.max(h, 1e-3) };
  }

  /** The race-venue files that loaded (start, finish, course dressing, crowd and its impostor atlas). */
  venue(): VenueFiles {
    const v = this.manifest.venue;
    const g = (p?: string) => (p ? (this.files.get(p) as GLTF | undefined) : undefined);
    const t = (p?: string) => (p ? (this.files.get(p) as Texture | undefined) : undefined);
    return { start: g(v?.start), finish: g(v?.finish), dressing: g(v?.dressing), crowd: g(v?.crowd), impostorAlbedo: t(v?.impostorAlbedo), impostorNormal: t(v?.impostorNormal) };
  }

  /** The skinned rider character, or null to use the procedural rider. */
  riderCharacter(): RiderCharacter | null {
    return this.character;
  }

  private buildBikeTemplate(): Object3D | null {
    const e = this.manifest.models?.bike;
    const g = e ? (this.files.get(e.url) as GLTF | undefined) : undefined;
    if (!g?.scene.getObjectByName('WheelF') || !g.scene.getObjectByName('Frame')) return null;
    g.scene.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.frustumCulled = false;
      }
    });
    g.scene.updateMatrixWorld(true);
    const wb = new Box3().setFromObject(g.scene.getObjectByName('WheelR')!);
    g.scene.userData.wheelRadius = (wb.max.y - wb.min.y) / 2;
    return g.scene;
  }

  /** Paint of the frame in a team colour (one material per colour, shared by all bikes with it). */
  private frameMaterial(base: Material, color: Color): Material {
    const key = color.getHex();
    let m = this.frameMaterials.get(key);
    if (!m) {
      m = base.clone();
      (m as MeshStandardMaterial).color.copy(color);
      m.userData.shared = true;
      this.frameMaterials.set(key, m);
    }
    return m;
  }

  /**
   * Rider rig in team colours: the real bike (frame in the team colour) when the file loaded and the character is there,
   * otherwise the procedural bike and rider.
   */
  rider(primary: Color, secondary: Color): RiderRig {
    const tpl = this.bikeTemplate;
    if (!tpl || !this.character) return proceduralRider(primary, secondary);
    const PIVOT_Y = 0.85;
    const root = new Group();
    const pivot = new Group();
    pivot.position.y = PIVOT_Y;
    root.add(pivot);
    const bike = new Group();
    const model = tpl.clone(true);
    model.position.y = -PIVOT_Y;
    bike.add(model);
    model.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && !Array.isArray(m.material) && m.material.name === 'Mat_Body') m.material = this.frameMaterial(m.material, primary);
    });
    pivot.add(bike);
    const body = new Group();
    pivot.add(body);
    const get = (n: string) => model.getObjectByName(n)!;
    const wr = get('WheelR');
    const wf = get('WheelF');
    const contacts: BikeContacts = { gripL: get('GripL'), gripR: get('GripR'), pedalL: get('PedalL'), pedalR: get('PedalR'), seat: get('Seat') };
    return { root, pivot, bike, wheels: [wr, wf], body, pivotHeight: PIVOT_Y, steer: get('Steer'), wheelRadius: tpl.userData.wheelRadius as number, contacts };
  }

  /** Which parts are real and which are procedural (the debug hook and the checks of the background mode). */
  debugState() {
    return {
      surfacesReal: SURFACES.filter((s) => this.surfaces.get(s)?.real).length,
      surfaces: SURFACES.length,
      trees: this.treeSpecies?.map((t) => t.id) ?? [],
      bike: !!this.bikeTemplate,
      rider: !!this.character,
      sky: !!this.sky?.real,
      deferred: this.deferred.size,
      queued: this.swapQueue.length,
      progress: { done: this.progress.done, total: this.progress.total, bytes: this.progress.bytes },
      storeHash: { ms: Math.round(this.hashMs), bytes: this.hashBytes },
    };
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
      trees: Object.fromEntries(t.map((sp) => [sp.id, sp.lods.map(sz)])),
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
 * Colours and crown shape per species. The file textures are saturated: `sat` pulls them toward grey, `leaf` tints them
 * (olive and blue-green conifers, a little warmer birch leaves), `shade` is the darkest value inside the crown.
 */
const TREE_STYLE: Record<string, { leaf: Color; bark: Color; crown: number; sat: number; shade: number; birch?: boolean }> = {
  conifer_sereib: { leaf: new Color(0.42, 0.51, 0.33), bark: new Color(0.42, 0.32, 0.25), crown: 0.55, sat: 0.84, shade: 0.2 },
  pine_wenedi: { leaf: new Color(0.53, 0.61, 0.43), bark: new Color(0.46, 0.36, 0.29), crown: 0.5, sat: 0.84, shade: 0.24 },
  birch_evolveduk: { leaf: new Color(0.58, 0.71, 0.34), bark: new Color(0.44, 0.42, 0.4), crown: 0.62, sat: 0.9, shade: 0.24, birch: true },
  default: { leaf: new Color(0.6, 0.66, 0.52), bark: new Color(0.5, 0.45, 0.4), crown: 0.55, sat: 0.65, shade: 0.28 },
};

/** Bounding box that keeps a model that is already in metres, with its origin at the base, unchanged by bake(). */
function nativeBox(root: Object3D): Box3 {
  const b = new Box3().setFromObject(root);
  return new Box3(new Vector3(-1, 0, -1), new Vector3(1, Math.max(b.max.y, 0.1), 1));
}

/**
 * Alpha-tested foliage: cut-out cards with alpha to coverage (smooth edges where MSAA runs), lit on both sides with the
 * same soft normal (no flip on the back face), and zero motion vectors (the forest instances are re-sorted every frame).
 * `up` blends the normal towards the sky (0 keeps the crown normals from shadeCrown()).
 */
function foliageMaterial(src: MeshStandardMaterial, tint: Color, up: number, sat: number): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({
    map: src.map,
    color: tint,
    roughness: 0.9,
    metalness: 0,
    side: DoubleSide,
    alphaTest: src.alphaTest > 0 ? src.alphaTest : 0.4,
    envMapIntensity: 0.7,
    vertexColors: up === 0,
  });
  m.transparent = false;
  registerCutout(m, true);
  // Less saturated than the file texture: pull the colour toward its grey (the alpha stays the texture alpha).
  const lum = materialColor.rgb.dot(vec3(0.2126, 0.7152, 0.0722));
  m.colorNode = vec4(mix(vec3(lum, lum, lum), materialColor.rgb, sat), (materialColor as unknown as Node<'vec4'>).a);
  const skyUp = vec3(0, 1, 0).transformDirection(cameraViewMatrix);
  m.normalNode = up > 0 ? mix(normalViewGeometry, skyUp, up).normalize() : normalViewGeometry;
  // Trees (up = 0): sway of the crown and flutter; ferns: a smaller sway. Both glow when backlit.
  leafShading(m, up === 0 ? { sway: 0.08, ref: 12, flutter: 0.015, glow: 0.07 } : { sway: 0.04, ref: 0.8, flutter: 0.01, glow: 0.05, push: 0.55 });
  m.mrtNode = mrt({ velocity: cameraVelocity() });
  return m;
}

/**
 * Rock: the scanned albedo, pulled toward grey and darkened (the file colours read yellow under the warm sun), with
 * darker grain in the crevices from the same texture and a wet-dark base. Cache per source material.
 */
const rockCache = new Map<Material, MeshStandardNodeMaterial>();
function rockMaterial(src: MeshStandardMaterial): MeshStandardNodeMaterial {
  const hit = rockCache.get(src);
  if (hit) return hit;
  const m = new MeshStandardNodeMaterial({ map: src.map, normalMap: src.normalMap, roughness: 0.9, metalness: 0 });
  if (src.normalScale) m.normalScale.copy(src.normalScale);
  const base = materialColor.rgb;
  const lum = base.dot(vec3(0.2126, 0.7152, 0.0722));
  // Grey-brown: the luminance of the scan, a touch of its own hue, and a cool grey-brown tint; darker overall.
  const grey = mix(vec3(lum, lum, lum), base, 0.28).mul(vec3(0.82, 0.8, 0.77));
  const lowY = smoothstep(0.35, 0.0, positionGeometry.y);
  // Damp conditions: darker rock with a wet sheen.
  m.colorNode = vec4(grey.mul(mix(float(0.62), float(0.42), lowY)).mul(mix(float(1), float(0.68), wetness)), 1);
  m.roughnessNode = mix(float(0.9), float(0.34), wetness);
  rockCache.set(src, m);
  return m;
}

function barkMaterial(src: MeshStandardMaterial, tint: Color, rough: SurfaceSet, birch: boolean): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ map: src.map, color: tint, roughness: 0.95, metalness: 0, side: src.side === DoubleSide ? DoubleSide : 0, vertexColors: true });
  // The trunk files have no normal map: lay the Poly Haven bark normal over them (ridges along the trunk).
  const st = uv().mul(vec2(3, 1.4));
  const d = texture(rough.nra, st);
  const nxy = d.rg.mul(2).sub(1).mul(1.15);
  const nz = sqrt(clamp(float(1).sub(dot(nxy, nxy)), 0, 1));
  m.normalNode = normalMap(vec3(nxy.mul(0.5).add(0.5), nz.mul(0.5).add(0.5)));
  m.roughnessNode = d.b.mul(0.25).add(0.75);
  const base = materialColor.rgb;
  const lum = base.dot(vec3(0.2126, 0.7152, 0.0722));
  const grain = mix(float(0.7), float(1.15), d.a);
  if (birch) {
    // Birch: off-white bark that goes grey in shade, with dark horizontal marks (lenticels) and darker patches.
    const marks = smoothstep(0.25, 0.6, mx_noise_float(vec3(positionLocal.x.mul(14), positionLocal.y.mul(3.2), positionLocal.z.mul(14))));
    const patches = smoothstep(0.1, 0.5, mx_noise_float(vec3(positionLocal.x.mul(2.2), positionLocal.y.mul(0.7), positionLocal.z.mul(2.2))));
    const col = mix(vec3(lum, lum, lum).mul(vec3(1.02, 1, 0.95)), base, 0.5).mul(float(1).sub(marks.mul(0.72))).mul(float(1).sub(patches.mul(0.35)));
    m.colorNode = vec4(col.mul(grain), 1);
  } else {
    // Conifer bark: dark, desaturated brown-grey with a rough grain.
    m.colorNode = vec4(mix(vec3(lum, lum, lum), base, 0.85).mul(grain), 1);
  }
  m.mrtNode = mrt({ velocity: cameraVelocity() });
  return m;
}

/**
 * Soft crown shading for cut-out foliage. Leaf normals point away from the trunk axis (and a little up), so the many small
 * cards shade like one volume instead of flat shards. A baked occlusion value in the vertex colour darkens cards deep inside
 * and low in the crown. Bark keeps its normals. `height` is the tree height; `crown` is the height fraction of the crown centre.
 */
function shadeCrown(g: BufferGeometry, leaf: boolean, height: number, crown: number, shade: number) {
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal');
  const col = new Float32Array(pos.count * 3);
  const rMax = height * 0.3;
  const cy = height * crown;
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    let occ = 0.9;
    if (leaf) {
      const outer = Math.min(1, Math.hypot(x, z) / (rMax * 0.8));
      const high = Math.min(1, Math.max(0, y / height));
      // Deep shade next to the trunk and low in the crown; only the outer tips of the upper crown are fully lit.
      occ = Math.min(1, shade + (1 - shade) * (0.78 * outer ** 1.6 + 0.3 * high * (0.4 + 0.6 * outer)));
      if (nrm) {
        v.set(x, (y - cy) * 0.7 + height * 0.14, z).normalize();
        nrm.setXYZ(i, v.x, v.y, v.z);
      }
    }
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = occ;
  }
  if (nrm) nrm.needsUpdate = true;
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

/** What a deferred file returns from loadFile: the bytes wait for `applyDeferred`. */
const DEFERRED = Symbol('deferred');

/** Download order in background mode: the ground textures first (they show at once), then sounds, bike, rider, trees, sky, scatter. */
const SURFACE_ORDER = ['trail', 'forest', 'dirt', 'grass', 'rock', 'gravel', 'mud', 'leaves', 'bark', 'tread', 'slab', 'rootbark'];
function priority(t: Task): number {
  if (t.kind === 'texture' || t.kind === 'texture-linear') {
    const i = SURFACE_ORDER.findIndex((s) => t.label.startsWith(`${s} `));
    return i < 0 ? 15 : i;
  }
  if (t.kind === 'sound') return t.label.includes('music') ? 80 : 20;
  if (t.label === 'Bike') return 30;
  if (t.label.startsWith('Rider')) return 31;
  if (t.label.startsWith('Tree')) return 35;
  if (t.kind === 'hdri') return 36;
  return 50;
}
