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
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { proceduralRider, proceduralRocks, proceduralTrees, type InstancePart, type RiderRig } from './models';
import { proceduralSky, proceduralTextureSet, type SurfaceKind, type TextureSet } from './procedural';
import { EMPTY_MANIFEST, type AssetManifest, type ModelEntry, type TextureEntry } from './manifest';

const BASE = `${import.meta.env.BASE_URL}assets/`;

/**
 * The single place the game asks for art. Each getter returns a file-based asset
 * when the manifest lists one and it loads, and the procedural version otherwise.
 */
export class AssetLibrary {
  manifest: AssetManifest = EMPTY_MANIFEST;
  private textureSets = new Map<SurfaceKind, TextureSet>();
  private gltfCache = new Map<string, Promise<GLTF | null>>();
  private gltfLoader: Promise<import('three/addons/loaders/GLTFLoader.js').GLTFLoader> | null = null;
  private materials = new Map<SurfaceKind, MeshStandardMaterial>();
  private treeParts: InstancePart[][] | null = null;
  private rockParts: InstancePart[][] | null = null;
  private riderTemplate: Object3D | null = null;
  private renderer: WebGPURenderer | null = null;
  readonly log: string[] = [];

  /** Load the manifest and every listed file. Missing files fall back to procedural art. */
  async load(renderer: WebGPURenderer): Promise<void> {
    this.renderer = renderer;
    try {
      const res = await fetch(`${BASE}manifest.json`, { cache: 'no-cache' });
      if (res.ok) this.manifest = { ...EMPTY_MANIFEST, ...(await res.json()) };
    } catch {
      this.log.push('manifest.json not found: procedural assets only');
    }
    const kinds: SurfaceKind[] = ['dirt', 'grass', 'rock', 'wood'];
    await Promise.all(kinds.map((k) => this.loadTextureSet(k)));
    await Promise.all([this.loadModels('tree'), this.loadModels('rock'), this.loadRider()]);
  }

  // ------------------------------------------------------------ textures

  private async loadTextureSet(kind: SurfaceKind) {
    const entry: TextureEntry | null | undefined = this.manifest.textures?.[kind];
    const fallback = proceduralTextureSet(kind);
    if (!entry) {
      this.textureSets.set(kind, fallback);
      return;
    }
    const loader = new TextureLoader();
    const get = async (url: string | undefined, srgb: boolean): Promise<Texture | undefined> => {
      if (!url) return undefined;
      try {
        const t = await loader.loadAsync(BASE + url);
        t.wrapS = t.wrapT = RepeatWrapping;
        t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
        t.anisotropy = 8;
        return t;
      } catch {
        this.log.push(`texture ${url} failed: procedural ${kind}`);
        return undefined;
      }
    };
    const [albedo, normal, roughness, ao] = await Promise.all([
      get(entry.albedo, true),
      get(entry.normal, false),
      get(entry.roughness, false),
      get(entry.ao, false),
    ]);
    this.textureSets.set(kind, {
      albedo: albedo ?? fallback.albedo,
      normal: normal ?? fallback.normal,
      roughness: roughness ?? fallback.roughness,
      ao: ao ?? fallback.ao,
      scale: entry.scale ?? fallback.scale,
    });
  }

  textureSet(kind: SurfaceKind): TextureSet {
    return this.textureSets.get(kind) ?? proceduralTextureSet(kind);
  }

  /** Shared PBR material for a surface. UVs are expected in metres; the set's scale is applied here. */
  material(kind: SurfaceKind, opts: { vertexColors?: boolean } = {}): MeshStandardMaterial {
    const key = (kind + (opts.vertexColors ? ':vc' : '')) as SurfaceKind;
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
  async environment(sunDir: Vector3): Promise<Texture> {
    const url = this.manifest.hdri;
    if (url) {
      try {
        const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
        const t = await new HDRLoader().loadAsync(BASE + url);
        t.mapping = EquirectangularReflectionMapping;
        return t;
      } catch {
        this.log.push(`hdri ${url} failed: procedural sky`);
      }
    }
    return proceduralSky(sunDir);
  }

  // ------------------------------------------------------------ models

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
        if (this.renderer) {
          loader.setKTX2Loader(new KTX2Loader().detectSupport(this.renderer));
        }
        return loader;
      })();
    }
    return this.gltfLoader;
  }

  private gltf(url: string): Promise<GLTF | null> {
    let p = this.gltfCache.get(url);
    if (!p) {
      p = this.getGltfLoader()
        .then((l) => l.loadAsync(BASE + url))
        .catch(() => {
          this.log.push(`model ${url} failed: procedural fallback`);
          return null;
        });
      this.gltfCache.set(url, p);
    }
    return p;
  }

  /** Flatten a glTF scene into instanceable parts (geometry baked to the model root). */
  private toParts(gltf: GLTF, entry: ModelEntry): InstancePart[] {
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    const box = new Box3().setFromObject(scene);
    const parts: InstancePart[] = [];
    scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      // Ground the model at y=0 and apply the manifest scale.
      g.translate(0, -box.min.y, 0);
      g.scale(entry.scale ?? 1, entry.scale ?? 1, entry.scale ?? 1);
      parts.push({ geometry: g, material: Array.isArray(m.material) ? m.material[0] : (m.material as Material) });
    });
    return parts;
  }

  private async loadModels(kind: 'tree' | 'rock') {
    const entries = this.manifest.models?.[kind] ?? [];
    const loaded: InstancePart[][] = [];
    for (const e of entries) {
      const g = await this.gltf(e.url);
      if (g) loaded.push(this.toParts(g, e));
    }
    if (kind === 'tree') this.treeParts = markShared(loaded.length ? loaded : proceduralTrees());
    else this.rockParts = markShared(loaded.length ? loaded : proceduralRocks(this.material('rock')));
  }

  /** Tree variants, each a list of parts to instance. */
  trees(): InstancePart[][] {
    return this.treeParts ?? (this.treeParts = markShared(proceduralTrees()));
  }

  rocks(): InstancePart[][] {
    return this.rockParts ?? (this.rockParts = markShared(proceduralRocks(this.material('rock'))));
  }

  private async loadRider() {
    const e = this.manifest.models?.rider;
    if (!e) return;
    const g = await this.gltf(e.url);
    if (!g) return;
    const obj = g.scene;
    obj.scale.setScalar(e.scale ?? 1);
    obj.traverse((o) => {
      if ((o as Mesh).isMesh) o.castShadow = true;
    });
    this.riderTemplate = obj;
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

  /** URL of a sound file, or null to use the synth. */
  soundUrl(name: string): string | null {
    const u = this.manifest.sounds?.[name];
    return u ? BASE + u : null;
  }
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
