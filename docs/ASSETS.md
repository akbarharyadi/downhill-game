# Free assets plan (researched 2026-12-22)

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
- CC0: "Realistic Scots Pine" by noobozkurt (Sketchfab 9c716f65aec34024aac58cf814800db7, 22.7k faces); Poly Haven `fern_02`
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
