/**
 * Shape of public/assets/manifest.json (written by tools/assets/build.mjs). Every entry is
 * optional: a null or missing entry (or a file that fails to load) uses the procedural fallback.
 * Paths are relative to public/assets/.
 */
export interface TextureEntry {
  /** Colour map (sRGB). .ktx2, .jpg, .png or .webp. */
  albedo?: string;
  /** Packed linear map: R,G = normal XY (OpenGL convention), B = roughness, A = ambient occlusion. */
  nra?: string;
  /** World metres covered by one texture repeat. */
  scale?: number;
}

export interface ModelEntry {
  /** .glb/.gltf path. Draco, meshopt and KTX2 (Basis) compressed files are supported. */
  url: string;
  /** Uniform scale applied after loading. */
  scale?: number;
  /** Scale the model so that its longest horizontal side is this many metres. */
  size?: number;
  /** Scale the model so that it is this many metres high. */
  height?: number;
  /** Each mesh node of the file is a separate variant. */
  split?: boolean;
  /** The file has the nodes LOD0, LOD1 and LOD2 (high to low detail). */
  lods?: boolean;
  /** Rider only: a .glb with animation clips for the same skeleton. */
  anims?: string;
  /** Rider only: the new rider model (LOD0/LOD1 meshes, team-colour mask, morph, grip pose). The old rider is the fallback. */
  mtb?: string;
  /** Trees: the species name, and its share of the trees near the trail and in the far forest. */
  species?: string;
  weight?: { near: number; far: number };
  /** The model is already in metres with its origin at the base: no centring or grounding. */
  native?: boolean;
}

/** The race venue (start, finish, course dressing and crowd). Every file is optional: the code-made props are the fallback. */
export interface VenueEntry {
  start?: string;
  finish?: string;
  dressing?: string;
  /** Skinned spectators and props (one skeleton, six clips). */
  crowd?: string;
  /** Impostor atlases of the spectators: sRGB colour with coverage, and view-space normal with the team mask in alpha. */
  impostorAlbedo?: string;
  impostorNormal?: string;
}

/** Surface texture sets the game uses. */
export const SURFACES = ['trail', 'dirt', 'gravel', 'forest', 'grass', 'rock', 'mud', 'leaves', 'bark', 'tread', 'slab', 'rootbark'] as const;
export type Surface = (typeof SURFACES)[number];

/** Model groups the game scatters. */
export const SCATTER_GROUPS = ['rock', 'stump', 'trunk', 'root', 'branch', 'fern', 'trailrock'] as const;
export type ScatterGroup = (typeof SCATTER_GROUPS)[number];

export interface AssetManifest {
  version?: number;
  /** Equirectangular .hdr sky, used as background and image-based lighting. The sun direction is found in it. */
  hdri?: string | null;
  textures?: Partial<Record<Surface, TextureEntry | null>>;
  models?: Partial<Record<ScatterGroup | 'tree', ModelEntry[]>> & {
    /** A skinned humanoid (Quaternius/UE5-style bone names) that rides the procedural bike. */
    rider?: ModelEntry | null;
    /** The downhill bike (nodes Frame, Cranks, WheelR, ForkPivot > Steer, anchors). */
    bike?: ModelEntry | null;
  };
  venue?: VenueEntry | null;
  /** Sound files by name. A list gives alternative formats; the first one the browser can play is used. */
  sounds?: Record<string, string | string[] | null>;
  /** Content hash and size of every file under assets/ (written by tools/assets/hash.mjs). The download store keys files by it. */
  files?: Record<string, { hash: string; bytes: number }>;
}

export const EMPTY_MANIFEST: AssetManifest = {
  version: 2,
  hdri: null,
  textures: {},
  models: { tree: [], rock: [], rider: null },
  sounds: {},
};
