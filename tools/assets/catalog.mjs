// What the pipeline converts, from which raw file, and how the game uses it.
// Most sources are CC0 (see assets-raw/MANIFEST.md); the CCBY_* entries below are CC BY 4.0 and need the credits in public/assets/CREDITS.md.

/**
 * Terrain and surface texture sets. Each becomes two KTX2 files:
 *   <id>_albedo.ktx2  ETC1S, sRGB colour
 *   <id>_nra.ktx2     UASTC + Zstandard, linear: R,G = normal XY (OpenGL), B = roughness, A = ambient occlusion
 * `scale` is the world size in metres of one texture repeat.
 */
export const TEXTURES = [
  { id: 'trail', src: { ph: 'rocky_trail' }, scale: 3.2 },
  { id: 'dirt', src: { ph: 'forest_ground_04' }, scale: 3.0 },
  { id: 'gravel', src: { ph: 'rocks_ground_01' }, scale: 2.4 },
  { id: 'forest', src: { ph: 'forest_leaves_04' }, scale: 2.8 },
  { id: 'grass', src: { acg: 'Ground037' }, scale: 3.6 },
  { id: 'rock', src: { ph: 'rock_face_03' }, scale: 7 },
  { id: 'mud', src: { ph: 'brown_mud_02' }, scale: 3.4 },
  // Leaf litter on mud: the loose edges of the singletrack.
  { id: 'leaves', src: { ph: 'brown_mud_leaves_01' }, scale: 2.6 },
  // Bark for the trees and the kickers, taken from the Poly Haven dead tree trunk scan.
  { id: 'bark', src: { phModel: 'dead_tree_trunk' }, scale: 1.4, size: 1024 },
  // Bark relief of the roots across the trail: baked in Blender (tools/blender/trail_detail.py) on CC0 inputs.
  // u runs along the root (1.2 m a repeat), v once around it.
  { id: 'rootbark', src: { manual: 'trail-detail/root_bark' }, scale: 1.2, size: 512 },
];

/**
 * Stones set into the trail and the rock gardens: four sculpted stones baked onto low-poly meshes (about 420 triangles
 * each) with a 1024 px albedo, normal and roughness atlas, from the Poly Haven rock_face_03 maps (CC0), by
 * tools/blender/trail_detail.py. Group `trailrock` (each mesh is a variant).
 */
export const TRAIL_ROCKS = { id: 'trail_rocks', src: 'manual/trail-detail/trail_rocks.glb', size: 1024 };

/**
 * Models. `target` is the triangle budget per mesh after simplification.
 * `split` makes each mesh node of the file its own variant in the game.
 */
export const MODELS = [
  { id: 'rock_07', src: { phModel: 'rock_07' }, target: 3000, group: 'rock', scale: 9 },
  { id: 'rock_09', src: { phModel: 'rock_09' }, target: 2500, group: 'rock', scale: 16 },
  { id: 'rock_moss_set_01', src: { phModel: 'rock_moss_set_01' }, target: 2500, group: 'rock', split: true, scale: 0.75 },
  { id: 'tree_stump_01', src: { phModel: 'tree_stump_01' }, target: 3500, group: 'stump', scale: 1 },
  { id: 'tree_stump_02', src: { phModel: 'tree_stump_02' }, target: 3500, group: 'stump', scale: 1 },
  { id: 'dead_tree_trunk', src: { phModel: 'dead_tree_trunk' }, target: 3500, group: 'trunk', scale: 1.6 },
  { id: 'pine_roots', src: { phModel: 'pine_roots' }, target: 3000, group: 'root', split: true, scale: 1.2 },
  { id: 'dry_branches_medium_01', src: { phModel: 'dry_branches_medium_01' }, target: 1800, group: 'branch', split: true, scale: 1.4 },
  { id: 'fern_02', src: { phModel: 'fern_02' }, target: 1600, group: 'fern', split: true, scale: 1.1 },
];

/** The Quaternius base character from assets-raw/manual (optional). Only the body mesh and its skeleton are kept. */
export const RIDER = {
  id: 'rider_body',
  dir: 'manual/quaternius-ubc/Universal Base Characters[Standard]/Base Characters/Godot - UE',
  file: 'Superhero_Male_FullBody.gltf',
  keepMesh: /Retopology|SuperHero_Male/i,
};

/**
 * The new rider: our own Blender model (CC0 MakeHuman/MPFB body, CC0 Quaternius skeleton). Source: `--rider-mtb=<file>`,
 * else assets-raw/manual/rider-mtb/rider_mtb.glb. It replaces RIDER (kept as the fallback) when its file loads.
 */
export const RIDER_MTB = {
  id: 'rider_mtb',
  src: 'manual/rider-mtb/rider_mtb.glb',
};

/**
 * The race venue (our own Blender work on CC0 inputs; see assets-raw/manual/venue/SOURCES.md): start, finish, course dressing,
 * the crowd and its impostor atlas. All textures become KTX2 (UASTC for the packed maps, because the blue channel of the ORM map is the
 * team-colour mask) and the meshes get meshopt. The impostor atlas is not square, so it has its own encoder step.
 */
export const VENUE = {
  dir: 'manual/venue',
  models: [
    { id: 'venue_start', file: 'venue_start.glb', size: 2048 },
    { id: 'venue_finish', file: 'venue_finish.glb', size: 2048 },
    { id: 'course_dressing', file: 'course_dressing.glb', size: 2048 },
    { id: 'crowd_spectators', file: 'crowd_spectators.glb', size: 1024 },
  ],
  impostor: {
    albedo: { id: 'crowd_impostor_albedo', file: 'crowd_impostor_albedo.png', mode: 'etc1s-srgb' },
    // RGB: view-space normal; A: team-colour mask (linear data).
    normal: { id: 'crowd_impostor_normal', file: 'crowd_impostor_normal.png', mode: 'uastc-linear' },
  },
};

/** Sky. The 2K file is always used; `--hdri-4k` also copies the 4K file and uses it instead. */
export const HDRI = {
  id: 'kloofendal_48d_partly_cloudy_puresky',
  dir: 'polyhaven/hdri/kloofendal_48d_partly_cloudy_puresky',
};

/**
 * Sounds. Loops get a crossfade at the loop point. Each sound is written as Ogg Opus and MP3;
 * the game picks the first format the browser can play.
 */
export const SOUNDS = [
  { id: 'tyres', src: 'freesound/321851_3204902-hq.mp3', start: 56, dur: 20, loop: true, kbps: 96 },
  { id: 'freehub', src: 'freesound/156996_2284406-hq.mp3', start: 2, dur: 12, loop: true, kbps: 80 },
  { id: 'wind', src: 'freesound/267899_59530-hq.mp3', start: 0, dur: 30, loop: true, kbps: 80 },
  { id: 'land', src: 'freesound/504626_4437257-hq.mp3', start: 0, dur: 1.6, kbps: 96, mono: true },
  { id: 'crowd', src: 'freesound/678544_14787385-hq.mp3', start: 0, dur: 18, loop: true, kbps: 80 },
  { id: 'music', src: 'opengameart/super_wreck_roadway_loop.wav', start: 0, dur: 0, loop: true, kbps: 128, music: true },
];

/**
 * Animation clips (optional, assets-raw/manual). Same rig as RIDER. The source is the Quaternius Universal Animation
 * Library re-exported by tools/blender/getup_clips.py with our two get-up clips added (see manual/rider-getup/SOURCES.md).
 */
export const RIDER_ANIMS = {
  id: 'rider_anims',
  src: 'manual/rider-getup/rider_anims_getup.glb',
  // Driving_Loop: seated base pose for riding (the code bends it into the attack position).
  // Sitting_Idle_Loop: wait at the start gate. Death01: crash without a ragdoll. Sitting_Exit: get up without a ragdoll.
  // Hit_Chest: hard landing. GetUp / GetUp_Back: get up after the ragdoll (lying face down / on the back).
  keep: ['Driving_Loop', 'Sitting_Idle_Loop', 'Death01', 'Sitting_Exit', 'Hit_Chest', 'GetUp', 'GetUp_Back'],
};

/**
 * CC BY 4.0 trees from Sketchfab (assets-raw/manual/<dir>/scene.gltf). Each becomes one .glb with the nodes LOD0, LOD1, ...
 * `height` is the tree height in metres after conversion; `squeeze` narrows the crown (x and z scale).
 * `bark` and `leaf` are triangle ratios per LOD; `sloppy` merges the leaf cards on a grid (far LODs).
 * Foliage textures keep their alpha; `foliageSize` and `barkSize` are the texture sizes.
 */
export const CCBY_TREES = [
  {
    id: 'conifer_sereib',
    dir: 'manual/conifer-sereib',
    height: 15,
    squeeze: 0.92,
    foliageSize: 1024,
    barkSize: 1024,
    lods: [{ bark: 1, leaf: 1 }, { bark: 0.14, leaf: 1, error: 0.12 }],
  },
  {
    id: 'pine_wenedi',
    dir: 'manual/pine-wenedi',
    height: 18,
    squeeze: 0.7,
    foliageSize: 2048,
    barkSize: 512,
    lods: [{ bark: 1, leaf: 1 }, { bark: 0.5, leaf: 0.55, error: 0.08 }, { bark: 0.3, leaf: 0.2, error: 0.3, sloppy: true }],
  },
  {
    id: 'birch_evolveduk',
    dir: 'manual/birch-evolveduk',
    height: 11,
    squeeze: 1,
    foliageSize: 1024,
    barkSize: 512,
    lods: [{ bark: 1, leaf: 1 }, { bark: 0.25, leaf: 0.55, error: 0.08 }, { bark: 0.07, leaf: 0.22, error: 0.3, sloppy: true }],
  },
];

/** CC BY 4.0 fern (ground cover). Three leaf-card meshes in one model; `size` is the longest horizontal side in metres. */
export const CCBY_FERN = { id: 'fern_polypody', dir: 'manual/fern-plantcatalog', size: 1.0, textureSize: 1024 };

/**
 * CC BY 4.0 downhill bike. The pipeline splits it into Frame, Cranks, WheelR, Steer (fork, bars, front wheel) and anchor nodes
 * (GripL/R, PedalL/R, Seat). `scale` makes it a real size: wheelbase 1.25 m, 27.5 inch wheels.
 */
export const CCBY_BIKE = { id: 'bike_enduro_dh', dir: 'manual/bike-enduro-dh', scale: 1.44 };
