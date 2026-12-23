# Asset credits and licences

Most files in `public/assets/` come from CC0 (public domain) sources. CC0 does not require credit, but we credit every source anyway.
Five 3D models and two photogrammetry scans are licensed under CC BY 4.0 and need the credit below. The game also shows them in the menu (Credits).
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
| `leaves_*` | Brown Mud Leaves 01 | Poly Haven | https://polyhaven.com/a/brown_mud_leaves_01 | CC0 | 2K, KTX2, maps packed |
| `grass_*` | Ground 037 | ambientCG | https://ambientcg.com/view?id=Ground037 | CC0 | 2K, KTX2, maps packed |
| `bark_*` | Dead Tree Trunk (its bark texture) | Poly Haven | https://polyhaven.com/a/dead_tree_trunk | CC0 | 1K, KTX2, maps packed |
| `rootbark_*` | Root bark relief (own work) | Our own bake in Blender (`tools/blender/trail_detail.py`), bark colours from Poly Haven Dead Tree Trunk | https://polyhaven.com/a/dead_tree_trunk | CC0 | A sculpted ridged cylinder baked onto a plain one: 512 px albedo, normal and roughness, KTX2, maps packed; source `assets-raw/manual/trail-detail/` |

## Models (`models/`)

All models: meshopt compression, KTX2 textures (1K). Triangle counts are after simplification.

| File | Asset | Author | Source | Licence | Changes |
| ---- | ----- | ------ | ------ | ------- | ------- |
| `rock_07.glb` | Rock 07 | Poly Haven | https://polyhaven.com/a/rock_07 | CC0 | 14.8k to 3k triangles |
| `trail_rocks.glb` | Trail stones (own work) | Our own sculpts and bakes in Blender (`tools/blender/trail_detail.py`) with the Poly Haven Rock Face 03 maps | https://polyhaven.com/a/rock_face_03 | CC0 | Four stones (worn flat tops), 420 triangles each, one 1024 px albedo, normal and roughness atlas, KTX2, meshopt; source `assets-raw/manual/trail-detail/` |
| `rock_09.glb` | Rock 09 | Poly Haven | https://polyhaven.com/a/rock_09 | CC0 | 12.4k to 2.5k triangles |
| `rock_moss_set_01.glb` | Rock Moss Set 01 | Poly Haven | https://polyhaven.com/a/rock_moss_set_01 | CC0 | 63k to 15k triangles (6 rocks) |
| `tree_stump_01.glb` | Tree Stump 01 | Poly Haven | https://polyhaven.com/a/tree_stump_01 | CC0 | 41k to 3.5k triangles |
| `tree_stump_02.glb` | Tree Stump 02 | Poly Haven | https://polyhaven.com/a/tree_stump_02 | CC0 | 62k to 3.5k triangles |
| `dead_tree_trunk.glb` | Dead Tree Trunk | Poly Haven | https://polyhaven.com/a/dead_tree_trunk | CC0 | 102k to 3.5k triangles |
| `pine_roots.glb` | Pine Roots | Poly Haven | https://polyhaven.com/a/pine_roots | CC0 | 163k to 6k triangles |
| `dry_branches_medium_01.glb` | Dry Branches Medium 01 | Poly Haven | https://polyhaven.com/a/dry_branches_medium_01 | CC0 | 17k to 5.4k triangles |
| `fern_02.glb` | Fern 02 (kept as an extra fern variant) | Poly Haven | https://polyhaven.com/a/fern_02 | CC0 | 6.2k to 4.8k triangles |
| `rider_body.glb` | Universal Base Characters (Superhero Male) | Quaternius | https://quaternius.itch.io/universal-base-characters | CC0 | Fallback rider: body mesh and skeleton only, no textures. The game builds a loose jersey and loose pants from the body mesh (skinned to the same skeleton) and adds a helmet, a neck brace and shoes when `rider_mtb.glb` does not load |
| `rider_mtb.glb` | Downhill MTB rider (own model) | Our own work, built in Blender; the body is the MakeHuman / MPFB2 base mesh (CC0) with the `young_caucasian_male` skin (MakeHuman system assets, CC0), on the Quaternius Universal Base Characters skeleton (CC0) | https://static.makehumancommunity.org/mpfb/faq/is_it_really_free.html | CC0 | Own meshes and textures: jersey, shorts, helmet with peak, goggles, neck brace, gloves, shoes, knee pads. Two levels of detail (36.8k and 10.8k triangles), 65 joints, jersey morph `AttackDrape`, clip `Grip_Pose`, 2K KTX2 textures (UASTC), meshopt. The game uses it for all riders and keeps `rider_body.glb` as the fallback when the file does not load |
| `rider_anims.glb` | Universal Animation Library | Quaternius | https://quaternius.com (Universal Animation Library, Standard) | CC0 | Five clips kept: Driving_Loop, Sitting_Idle_Loop, Death01, Sitting_Exit, Hit_Chest. Two clips added, our own keys on the same rig (CC0): GetUp and GetUp_Back, built in Blender by `tools/blender/getup_clips.py` from UAL poses (Death01, Fixing_Kneeling, Crouch_Idle_Loop, Roll, Idle_Loop) turned and blended; source `assets-raw/manual/rider-getup/` |

## Race venue (`models/`)

Our own work, built in Blender with scripts, on CC0 inputs. No credit is needed; we list every source anyway. No real brand, logo or sponsor name is in any texture. The banner and tape graphics are generic patterns made by shader code.

| File | Asset | Author | Source | Licence | Changes |
| ---- | ----- | ------ | ------ | ------- | ------- |
| `venue_start.glb` | Start gate: deck, hut, gate bar with timing beam, countdown clock with six lamps | Our own work | Poly Haven rough_wood, weathered_brown_planks, plywood, metal_plate, corrugated_iron (CC0), baked into one atlas | CC0 | KTX2 textures (UASTC), meshopt |
| `venue_finish.glb` | Finish arena: arch, barriers, hay bales, crash pads, timing board, marshal tent, hot seat | Our own work | Poly Haven textures as above, ambientCG ThatchedRoof001A (CC0) | CC0 | KTX2 textures (UASTC), meshopt |
| `course_dressing.glb` | Split arch, fence post, tape, mesh fence, flags, banner panels, hay bale, crash pad, barrier | Our own work | Poly Haven textures as above | CC0 | KTX2 textures (UASTC), meshopt |
| `crowd_spectators.glb` | Ten spectators (clothes, caps, props) on one skeleton with six animation clips | Our own work. The bodies are the MakeHuman / MPFB2 base mesh with MakeHuman system assets (skins, eyes, eyebrows, hair), CC0; the skeleton is from the Quaternius Universal Base Characters (CC0); cloth detail from Poly Haven denim_fabric and knitted_fleece (CC0). Clothes, hats, props and clips are our own | https://static.makehumancommunity.org/mpfb/faq/is_it_really_free.html, https://quaternius.itch.io/universal-base-characters | CC0 | KTX2 textures (UASTC), meshopt |
| `crowd_impostor_albedo.ktx2`, `crowd_impostor_normal.ktx2` | Impostor atlas of the spectators (8 directions, 8 frames, 20 rows) | Our own work: rendered from `crowd_spectators.glb` | as above | CC0 | KTX2 (ETC1S colour, UASTC normal and team mask) |

The source files and the licence evidence are in `assets-raw/manual/venue/` (`SOURCES.md`, `USAGE.md`), outside the repository.

## CC BY 4.0 models (`models/`)

These models are licensed under Creative Commons Attribution 4.0 International (http://creativecommons.org/licenses/by/4.0/). We changed them: the "Changes" column lists what we did to each one.

| File | Asset | Author | Source | Licence | Changes |
| ---- | ----- | ------ | ------ | ------- | ------- |
| `bike_enduro_dh.glb` | "Enduro bicycle DH" | Res1n (https://sketchfab.com/Res1n) | https://sketchfab.com/3d-models/enduro-bicycle-dh-79dfd2109aee44c8a0ec27dfb1d41c04 | CC BY 4.0 | Modified: converted (meshopt, KTX2); split into frame, cranks, wheels and fork; for the moving suspension and drivetrain also split into swing arm, seatstays, rocker, shock, fork lowers (the legs cut at the top of the lowers) and pedal bodies, the front caliper moved onto the fork lowers and the brake rotors given their own material (`tools/assets/models-ccby.mjs`); scaled to a wheelbase of 1.25 m; cranks turned level; frame lettering removed; clearcoat dropped; the frame is recoloured in the game for each rider; the game hides the model's chain and draws a moving one |
| `conifer_sereib.glb` | "Conifer (medium-Poly)" | Sereib (https://sketchfab.com/Sereib) | https://sketchfab.com/3d-models/conifer-medium-poly-38fb9cc46832422fb9bded278134ad83 | CC BY 4.0 | Converted (meshopt, KTX2 with alpha); scaled to 15 m; two levels of detail (7.7k and 1.8k triangles); recoloured (tint) and given soft crown normals in the game |
| `pine_wenedi.glb` | "Pine Tree [Game-ready]" | Oskar "K1TT3N" Adamczyk (https://sketchfab.com/K1TT3N) | https://sketchfab.com/3d-models/pine-tree-game-ready-dc3fbd9205cf4027a4455d1f415e0478 | CC BY 4.0 | Converted (meshopt, KTX2 with alpha); scaled to 18 m and narrowed; three levels of detail (1650, 897 and 254 triangles); recoloured and given soft crown normals in the game |
| `birch_evolveduk.glb` | "Birch tree" | evolveduk (https://sketchfab.com/evolveduk) | https://sketchfab.com/3d-models/birch-tree-aa842dffd9654d33b8b91170ce83c172 | CC BY 4.0 | Converted (meshopt, KTX2 with alpha); scaled to 11 m; three levels of detail (7.4k, 2.8k and 0.7k triangles); recoloured and given soft crown normals in the game |
| `fern_polypody.glb` | "Realistic HD Common polypody fern (43/55)" | PlantCatalog (https://sketchfab.com/PlantCatalog) | https://sketchfab.com/3d-models/realistic-hd-common-polypody-fern-4355-891b474098c54e8db9d5fb07b372e2c9 | CC BY 4.0 | Converted (meshopt, KTX2 with alpha); specular-glossiness material changed to base colour; scaled to 1 m; recoloured in the game |

## CC BY 4.0 scans (`textures/`)

Licensed under Creative Commons Attribution 4.0 International (http://creativecommons.org/licenses/by/4.0/). We changed them: `tools/assets/scan-bake.mjs` projects the scan's colour texture and its surface height straight down onto a grid, cuts one piece (`tools/assets/scan-tiles.json`), makes it seamless, evens out the baked light, and writes a colour map and a packed normal, roughness and height map. The scan meshes are not included.

| Files | Asset | Author | Source | Licence | Changes |
| ----- | ----- | ------ | ------ | ------- | ------- |
| `tread_*` | "Jurassic MTB Trail (Top Section)" | matthewhilton (https://sketchfab.com/matthewhilton) | https://sketchfab.com/3d-models/jurassic-mtb-trail-top-section-d4f7dde2126944deb6b68f527e3b348c | CC BY 4.0 | A 2.4 m piece of the trail tread, 512 px, KTX2; normal map from the height (the 0.6 m average removed) |
| `slab_*` | "Hall Ranch Bitter Brush Trail - The Rock Garden" | Michael.Lohr (https://sketchfab.com/Michael.Lohr) | https://sketchfab.com/3d-models/hall-ranch-bitter-brush-trail-the-rock-garden-faf077c665b84beaaa5ae237f04e3a11 | CC BY 4.0 | A 3 m piece of the rock slab band (scan units taken as 10 m), 512 px, KTX2; normal map from the height |

The bike has no brand logos. The source frame carried the generic word "BICYCLE" as a decal; we removed it.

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
