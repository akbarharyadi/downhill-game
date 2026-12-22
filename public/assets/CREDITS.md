# Asset credits and licences

Every file in `public/assets/` comes from a CC0 (public domain) source. CC0 does not require credit, but we credit every source anyway.
The source list and the licence evidence are in `assets-raw/MANIFEST.md` (outside the repository). `tools/assets/` converted the files; the "Changes" column says what the pipeline did.

## Textures (`textures/`)

Each set is two KTX2 files: `<id>_albedo.ktx2` (colour) and `<id>_nra.ktx2` (normal XY, roughness and ambient occlusion in one map).

| Files | Asset | Author | Source | Licence | Changes |
| ----- | ----- | ------ | ------ | ------- | ------- |
| `trail_*` | Rocky Trail | Poly Haven | https://polyhaven.com/a/rocky_trail | CC0 | 2K, KTX2, maps packed |
| `dirt_*` | Forest Ground 04 | Poly Haven | https://polyhaven.com/a/forest_ground_04 | CC0 | 2K, KTX2, maps packed |
| `gravel_*` | Rocks Ground 01 | Poly Haven | https://polyhaven.com/a/rocks_ground_01 | CC0 | 2K, KTX2, maps packed |
| `forest_*` | Forest Leaves 04 | Poly Haven | https://polyhaven.com/a/forest_leaves_04 | CC0 | 2K, KTX2, maps packed |
| `rock_*` | Rock Face 03 | Poly Haven | https://polyhaven.com/a/rock_face_03 | CC0 | 2K, KTX2, maps packed |
| `mud_*` | Brown Mud 02 | Poly Haven | https://polyhaven.com/a/brown_mud_02 | CC0 | 2K, KTX2, maps packed |
| `grass_*` | Ground 037 | ambientCG | https://ambientcg.com/view?id=Ground037 | CC0 | 2K, KTX2, maps packed |
| `bark_*` | Dead Tree Trunk (its bark texture) | Poly Haven | https://polyhaven.com/a/dead_tree_trunk | CC0 | 1K, KTX2, maps packed |

## Models (`models/`)

All models: meshopt compression, KTX2 textures (1K). Triangle counts are after simplification.

| File | Asset | Author | Source | Licence | Changes |
| ---- | ----- | ------ | ------ | ------- | ------- |
| `rock_07.glb` | Rock 07 | Poly Haven | https://polyhaven.com/a/rock_07 | CC0 | 14.8k to 3k triangles |
| `rock_09.glb` | Rock 09 | Poly Haven | https://polyhaven.com/a/rock_09 | CC0 | 12.4k to 2.5k triangles |
| `rock_moss_set_01.glb` | Rock Moss Set 01 | Poly Haven | https://polyhaven.com/a/rock_moss_set_01 | CC0 | 63k to 15k triangles (6 rocks) |
| `tree_stump_01.glb` | Tree Stump 01 | Poly Haven | https://polyhaven.com/a/tree_stump_01 | CC0 | 41k to 3.5k triangles |
| `tree_stump_02.glb` | Tree Stump 02 | Poly Haven | https://polyhaven.com/a/tree_stump_02 | CC0 | 62k to 3.5k triangles |
| `dead_tree_trunk.glb` | Dead Tree Trunk | Poly Haven | https://polyhaven.com/a/dead_tree_trunk | CC0 | 102k to 3.5k triangles |
| `pine_roots.glb` | Pine Roots | Poly Haven | https://polyhaven.com/a/pine_roots | CC0 | 163k to 6k triangles |
| `dry_branches_medium_01.glb` | Dry Branches Medium 01 | Poly Haven | https://polyhaven.com/a/dry_branches_medium_01 | CC0 | 17k to 5.4k triangles |
| `fern_02.glb` | Fern 02 | Poly Haven | https://polyhaven.com/a/fern_02 | CC0 | 6.2k to 4.8k triangles |
| `scots_pine.glb` | Realistic Scots Pine | noobozkurt | https://sketchfab.com/models/9c716f65aec34024aac58cf814800db7 | CC0 | Three LODs (22.7k, 6.4k, 1k triangles), textures 2K to 1K |
| `rider_body.glb` | Universal Base Characters (Superhero Male) | Quaternius | https://quaternius.itch.io/universal-base-characters | CC0 | Body mesh and skeleton only, no textures (the game colours the kit) |
| `rider_anims.glb` | Universal Animation Library | Quaternius | https://quaternius.com (Universal Animation Library, Standard) | CC0 | Five clips kept: Driving_Loop, Sitting_Idle_Loop, Death01, Sitting_Exit, Hit_Chest |

## Sky (`hdri/`)

| File | Asset | Author | Source | Licence | Changes |
| ---- | ----- | ------ | ------ | ------- | ------- |
| `kloofendal_48d_partly_cloudy_puresky_2k.hdr` | Kloofendal 48d Partly Cloudy (Pure Sky) | Poly Haven | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | CC0 | None |

## Sounds (`sounds/`)

Each sound is in Ogg Opus and MP3. The game uses the first format the browser can play.

| Files | Asset | Author | Source | Licence | Changes |
| ----- | ----- | ------ | ------ | ------- | ------- |
| `tyres.*` | 2015.09.11 Mountain bike on gravel.wav | GordoH | https://freesound.org/s/321851/ | CC0 | 20 s cut (56 s to 76 s), loudness normalised, crossfaded loop |
| `freehub.*` | Freewheel clicks.wav | donkpow | https://freesound.org/s/156996/ | CC0 | 12 s cut, loudness normalised, crossfaded loop |
| `wind.*` | air_rush.wav | ChemiCatz | https://freesound.org/s/267899/ | CC0 | 30 s cut, loudness normalised, crossfaded loop |
| `land.*` | BODY FALL - V HVY - DIRT | leonelmail | https://freesound.org/s/504626/ | CC0 | Loudness normalised, mono |
| `crowd.*` | AF Crowd Cheer LOOP .wav | mglennsound | https://freesound.org/s/678544/ | CC0 | 18 s cut, loudness normalised, crossfaded loop |
| `music.*` | Super Wreck Roadway (loop version) | Umplix | https://opengameart.org/content/super-wreck-roadway | CC0 | Encoded at 128 kbit/s |

The Freesound files are the HQ MP3 previews (the originals need a login).

## How to add an asset

1. Put the raw file in `assets-raw/` and record its source and licence in `assets-raw/MANIFEST.md`.
2. Add it to `tools/assets/catalog.mjs` and run `node tools/assets/build.mjs`. The script writes the file into the matching folder and updates `manifest.json`.
3. Add a row to the matching table above. Use CC0 or CC-BY files only (CC-BY needs an attribution line here).
