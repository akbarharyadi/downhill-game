# Free assets plan (researched 2026-12-22)

## Race venue (2026-12-23, branch feat/venue)

Start gate, finish arena, course dressing, ten spectators and the impostor atlas: our own Blender work on CC0 inputs (MakeHuman / MPFB, Quaternius skeleton, Poly Haven and ambientCG textures). The pipeline step is `tools/assets/venue.mjs`; the credits are in `public/assets/CREDITS.md`. The files add about 40 MB to `public/assets` (start 7.2 MB, finish 6.8 MB, course dressing 6.6 MB, crowd 15.5 MB, impostor atlases 1.4 and 2.9 MB).

## Status (2026-12-22, branch feat/real-assets)

Used, CC0: Poly Haven `rocky_trail`, `forest_ground_04`, `rocks_ground_01`, `forest_leaves_04`, `rock_face_03`, `brown_mud_02`, `brown_mud_leaves_01` (leaf litter at the trail edges); ambientCG `Ground037`; Poly Haven models `rock_07`, `rock_09`, `rock_moss_set_01`, `tree_stump_01`, `tree_stump_02`, `dead_tree_trunk` (also the bark texture), `pine_roots`, `dry_branches_medium_01`, `fern_02`; HDRI `kloofendal_48d_partly_cloudy_puresky` (2K); Quaternius Universal Base Characters and Universal Animation Library; Freesound 321851, 156996, 267899, 504626, 678544; OpenGameArt "Super Wreck Roadway".

Used, CC BY 4.0 (credit needed; see public/assets/CREDITS.md and the menu Credits): the models `bike_enduro_dh` (Res1n), `conifer_sereib` (Sereib), `pine_wenedi` (Oskar "K1TT3N" Adamczyk), `birch_evolveduk` (evolveduk) and `fern_polypody` (PlantCatalog). The licence files of these downloads are in `assets-raw/manual/<name>/license.txt` and are listed in `assets-raw/MANIFEST.md`.

Used, CC BY 4.0 scans (branch feat/realism-2, round 3): "Jurassic MTB Trail (Top Section)" by matthewhilton and "Hall Ranch Bitter Brush Trail - The Rock Garden" by Michael.Lohr (Sketchfab). `tools/assets/scan-bake.mjs` bakes one tread tile and one rock slab tile from them; the meshes are not shipped. The Hall Ranch scan is a drone scan of a whole hillside (its units are about 10 m), so its texture is coarse (about 1.3 cm per texel) and only the rock slab band is useful.

Downloaded but not used: `aerial_grass_rock`, `dirt_floor`, `gravel_floor_02`, `leaves_forest_ground`, `lichen_rock`, ambientCG `Grass004`, HDRIs `alps_field` and `kloofendal_misty_morning`. The Scots pine (`scots-pine`) is also not used.

Not done from this plan: Blender LODs and impostors (the pipeline makes LODs with meshoptimizer and the game bakes the impostor at runtime), wooden ramp models (kickers are built in code with the bark texture). The bike is the CC BY model `bike_enduro_dh`; the procedural bike is only the fallback when that file does not load. The total is about 75 MB instead of 35 to 47 MB, because the surface sets are 2K KTX2.

The pipeline is in `tools/assets/`; see the README section "Asset pipeline". Credits are in `public/assets/CREDITS.md`.

All licences were checked on the asset page unless marked "search only". Prefer CC0. CC-BY needs a line in `public/assets/CREDITS.md`.

## Terrain textures — Poly Haven, CC0
- Trail: `forest_ground_04`, `rocky_trail`, `dirt_floor`
- Forest floor: `forest_leaves_04`, `leaves_forest_ground`
- Mud: `brown_mud_leaves_01`, `brown_mud_02`, `brown_mud_03`
- Gravel: `gravel_floor_02`
- Rock: `rock_face_03`, `rocks_ground_01`, `lichen_rock`
- Grass/moss: `aerial_grass_rock`; ambientCG `Ground037`, `Grass004` (CC0)

## Sky — Poly Haven, CC0
- `kloofendal_48d_partly_cloudy_puresky` (main), `alps_field`, `kloofendal_misty_morning`

## Vegetation
- CC0: Poly Haven `fern_02`. The Scots pine (noobozkurt, CC0) was dropped: its crumpled opaque sheets looked worse than the alpha-tested CC BY trees.
- CC-BY: "Conifer (medium-Poly)" by Sereib (38fb9cc46832422fb9bded278134ad83); "Pine Tree [Game-ready]" by Wenedi (dc3fbd9205cf4027a4455d1f415e0478, far LOD); "Birch tree" by evolveduk (aa842dffd9654d33b8b91170ce83c172, search only); PlantCatalog polypody fern (891b474098c54e8db9d5fb07b372e2c9)
- Grass: shader-instanced in code

## Rocks and wood — Poly Haven, CC0 (decimate to 2–5k faces)
- `rock_07`, `rock_09`, `rock_moss_set_01`, `rock_moss_set_02`, `tree_stump_01`, `tree_stump_02`, `dead_tree_trunk`, `pine_roots`, `root_cluster_01`, `dry_branches_medium_01`
- Ramps, CC-BY (search only): "Wooden Bridge Ramp" by alexgimson (899fd82b1fc94473b899825611222fc2), "Game Ready Wooden Stunt Ramp" (29088719bd8049ceba68ebae15238736)
- Start gate, tape, banners: build in code with Poly Haven wood textures

## Bike and rider
- Bike, CC-BY: "Enduro bicycle DH" by Res1n (79dfd2109aee44c8a0ec27dfb1d41c04). Provenance risk: same account uploaded branded bikes.
- Rider, CC0: Quaternius Universal Base Characters + Universal Animation Library; or a MakeHuman export (CC0)
- Do not commit Mixamo, Pixabay or Sonniss raw files to a public repo.

## Sound — Freesound, CC0
- Tyres on gravel: 321851 (GordoH); freehub: 156996 (donkpow); wind: 267899 (ChemiCatz); body fall on dirt: 504626 (leonelmail); crowd loop: 678544 (mglennsound); chain: 442377 / 441256 (search only)
- Music: "Super Wreck Roadway" by Umplix, OpenGameArt, CC0 (search only)

## Budget and pipeline
- Target about 35–47 MB total.
- `gltf-transform optimize` with meshopt, KTX2 (ETC1S albedo, UASTC normals); Blender for decimation, LODs and impostors.
- Trees: InstancedMesh/BatchedMesh, 2–3 LODs, impostors past about 80 m. Terrain: splat map with 4–6 layers. HDRI through PMREM at 1–2K.
