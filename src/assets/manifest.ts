/**
 * Shape of public/assets/manifest.json. Every entry is optional: a null or missing
 * entry (or a file that fails to load) uses the procedural fallback.
 * Paths are relative to public/assets/.
 */
export interface TextureEntry {
  albedo?: string;
  normal?: string;
  /** Roughness map (G channel is read, glTF style ORM maps work). */
  roughness?: string;
  /** Ambient occlusion map (R channel). */
  ao?: string;
  /** World metres covered by one texture repeat. */
  scale?: number;
}

export interface ModelEntry {
  /** .glb/.gltf path. Draco, meshopt and KTX2 (Basis) compressed files are supported. */
  url: string;
  /** Uniform scale applied after loading. */
  scale?: number;
}

export interface AssetManifest {
  version?: number;
  /** Equirectangular .hdr sky, used as background and image-based lighting. */
  hdri?: string | null;
  textures?: Partial<Record<'dirt' | 'grass' | 'rock' | 'wood', TextureEntry | null>>;
  models?: {
    /** Tree variants. Each is instanced along the course. */
    tree?: ModelEntry[];
    rock?: ModelEntry[];
    /** Bike and rider in one model, facing -z, origin at ground contact. */
    rider?: ModelEntry | null;
  };
  /** Optional sound files: wind, tyres, land, crash, boost, beep, music. */
  sounds?: Record<string, string | null>;
}

export const EMPTY_MANIFEST: AssetManifest = {
  version: 1,
  hdri: null,
  textures: {},
  models: { tree: [], rock: [], rider: null },
  sounds: {},
};
