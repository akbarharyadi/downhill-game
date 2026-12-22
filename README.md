# Downhill

Downhill is an arcade mountain-bike downhill racer that runs in the browser. You race down a seeded mountain course against three AI riders, or against up to three friends over a peer-to-peer connection. The game, its names, its art and its sound are original.

![Helmet camera on the forest singletrack](docs/screenshots/look-helmet-1.png)

The course is a narrow singletrack cut into a forested hillside, seen through a helmet camera like a real downhill video. `docs/screenshots/look-*.png` show the current look: the trail (`look-helmet-1.png`), roots and a rock garden (`look-helmet-2.png`), a berm (`look-helmet-berm.png`), a jump (`look-helmet-jump.png`), the chase camera (`look-chase.png`) and the rider in attack position (`look-rider-side.png`). `compare-look-before-after.png` compares the wide gravel road of the previous version with the singletrack.

`docs/screenshots/compare-before-after.png` compares the first real assets with the version with the CC BY trees, bike, rider kit and helmet camera. `fix-*.png` in the same folder are the new screenshots (`fix-helmet-cam.png` and `fix-helmet-jump.png` show the helmet view).

- Engine: Vite, TypeScript and Three.js `WebGPURenderer` (from `three/webgpu`). The renderer uses WebGL2 when WebGPU is not available.
- The output is a static site in `dist/`. There is no game server.
- Multiplayer uses WebRTC data channels through PeerJS. The PeerJS broker only connects the peers.

## Requirements

- Node.js 20 or later (tested with Node 22).
- A current desktop or mobile browser with WebGL2 or WebGPU.

## Run

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5173/. The dev server binds to `127.0.0.1` only.

## Build

```sh
npm run build      # type check (tsc --noEmit), then vite build into dist/
npm run preview    # serve dist/ on http://127.0.0.1:4173/
```

The build uses a relative `base` (`./`). Thus `dist/` works from the domain root and from a sub-path such as `https://user.github.io/downhill/`.

## Deploy as a static site

Every host below serves the contents of `dist/`. No server code or rewrites are necessary.

### GitHub Pages

1. In the repository settings, set Pages > Source to "GitHub Actions".
2. The workflow is in `.github/workflows/pages.yml`:

```yaml
name: Deploy to GitHub Pages
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: github-pages
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run build
      - uses: actions/upload-pages-artifact@v5
        with:
          path: dist
      - uses: actions/deploy-pages@v5
```

### Netlify

- Build command: `npm run build`
- Publish directory: `dist`

### Cloudflare Pages

- Framework preset: None (or Vite)
- Build command: `npm run build`
- Build output directory: `dist`

### Any other static host

Run `npm run build` and upload the contents of `dist/`.

## Controls

| Action | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Steer | A / D or Left / Right | Left stick or D-pad | Left and right buttons |
| Pedal | W or Up | RT | PEDAL |
| Brake | S or Down | LT | BRAKE |
| Jump | Hold Space to pre-load, release at the lip | A | JUMP |
| Boost | Shift | RB | BOOST |
| Flip (in the air) | J (hold S for a front flip) | X | FLIP |
| Spin (in the air) | K (steer sets the direction) | B | SPIN |
| Grab (in the air) | L | Y | GRAB |
| Reset to checkpoint | R | Back / Select | - |
| Camera (helmet or chase) | C | R3 (right stick click) | - |
| Pause | Esc | - | - |

Gamepads rumble on landings and crashes where the browser supports the vibration API. Touch buttons show on touch devices.

## How to play

- Speed builds on steep parts. Pedal on flat parts.
- Hold Jump before a ramp and release it at the lip for more height.
- In the air, hold J, K or L for flips, spins and grabs. Release the grab and finish the rotation before you land.
- A clean landing scores points and fills the boost meter. A bad landing (over-rotation, sideways, still grabbing, or a very hard impact) is a crash. After a crash, the rider starts again at the last checkpoint.
- If you stay off the track for more than 4 seconds, the game puts you back at the last checkpoint.
- The same seed always gives the same track on every machine. Enter a word or a number in "Track seed", or click the dice button.

## Multiplayer

1. One player clicks **Host race**. The lobby shows a short room code, for example `K7QMD`.
2. The other players type the code in the **Room code** field and click **Join**. A room has up to 4 players.
3. The host can change the track seed and choose "Fill empty slots with AI riders".
4. The host clicks **Start race**. All players get the same seed and the same countdown.

How it works:

- The host is a browser like the others. The host owns the seed, the countdown and the results, simulates the AI riders, and relays rider states to the other players (star topology).
- Each player is in control of their own rider and sends its state about 20 times a second. The other players interpolate it (about 110 ms behind).
- If a player leaves, or sends nothing for 10 seconds, the race goes on for the others. If the host leaves, the clients finish the race with local results.
- The default broker is the public PeerJS server `https://0.peerjs.com/`. It only connects the peers; game data goes directly between the browsers.

### Use your own PeerJS broker

The broker URL is configurable in three ways (the first one that is set wins):

1. The URL parameter `?broker=https://peer.example.com:443/myapp`
2. Menu > Settings and controls > Broker URL (stored in the browser)
3. The build-time variable `VITE_PEER_BROKER`, for example `VITE_PEER_BROKER=https://peer.example.com/myapp npm run build`

To run a broker yourself: `npx -p peer peerjs --port 9000 --key peerjs --path /myapp`, then use `http://127.0.0.1:9000/myapp`.

Peers behind strict NATs can need a TURN server. PeerJS uses its default STUN and TURN settings. To use your own, add `config: { iceServers: [...] }` to the options in `brokerOptions()` in `src/net/session.ts`.

## Assets

The game uses CC0 art and sound from Poly Haven, ambientCG, Quaternius, Freesound and OpenGameArt, five CC BY 4.0 models from Sketchfab (the bike, three trees and a fern) and two CC BY 4.0 photogrammetry scans of real trails (baked into two surface textures). The menu has a Credits panel for the CC BY assets. `public/assets/CREDITS.md` lists every file with its source, author and changes. The total download is about 84 MB.

- `public/assets/manifest.json` lists the files: the HDRI sky, eleven surface texture sets (two of them baked from the trail scans), the models (three tree species with levels of detail, bike, rocks, stumps, roots, trunks, branches, ferns, rider body and rider animations) and the sounds.
- Surface sets are two KTX2 files each: the colour map (ETC1S) and one packed map with normal XY, roughness and ambient occlusion (UASTC with Zstandard).
- Models are glTF binaries with meshopt compression and KTX2 textures. The decoders come with the build.
- On start, a loading screen downloads every listed file and shows the file count, the percent, the megabytes and the current file. Each file gets 3 attempts. If a file still fails, the player can retry or continue without it. The menu opens only after loading ends.
- Every entry has a procedural fallback: canvas textures, low-poly trees and rocks, the procedural rider, a procedural sky and the WebAudio synth. A missing file never stops the game.
- Files load through `fetch` with the default cache mode, so the browser HTTP cache keeps them for the next visit. For large assets, configure long cache headers for `assets/` on your host.

### Asset pipeline

`tools/assets/` converts the raw downloads into `public/assets/`. It needs only the npm dev dependencies (gltf-transform, meshoptimizer, sharp, ktx2-encoder, ffmpeg-static and fflate); no native tools.

```sh
node tools/assets/build.mjs                          # all steps, raw files from ../assets-raw
node tools/assets/build.mjs --raw=D:/assets-raw      # or set ASSETS_RAW
node tools/assets/build.mjs --steps=models,manifest  # only some steps
node tools/assets/build.mjs --hdri-4k                # also copy the 4K sky and use it
```

| Step | Script | What it does |
| --- | --- | --- |
| textures | `textures.mjs` | 2K colour map to KTX2 ETC1S (sRGB). Normal, roughness and AO packed into one map, KTX2 UASTC (linear). |
| models | `models.mjs` | Simplifies the Poly Haven scans to 2k to 6k triangles per mesh, re-encodes textures as KTX2, compresses with meshopt. Keeps only the rider body mesh and five animation clips. |
| models (CC BY) | `models-ccby.mjs` | Bakes the node transforms of the Sketchfab sources, scales them (trees in metres, the bike to a 1.25 m wheelbase), makes the LOD nodes, fills the colour under transparent texels and encodes foliage textures as KTX2 with alpha. Splits the bike into frame, cranks, wheels and a steering fork with anchor nodes for the grips, pedals and seat. |
| hdri | `hdri.mjs` | Copies the 2K Radiance HDR sky (and the 4K one with `--hdri-4k`). |
| audio | `audio.mjs` | Cuts the loops, normalises the loudness, crossfades the loop points, writes Ogg Opus and MP3. |
| scans | `scan-bake.mjs` | Projects the colour texture and the surface height of the two CC BY trail scans straight down onto a grid, cuts one piece of each (`scan-tiles.json`: the trail tread and a rock slab), makes it seamless and writes a surface set (colour, normal, roughness, height). The scan meshes are read as data only and are not shipped. |
| manifest | `build.mjs` | Writes `manifest.json` for the files that exist, then checks that no file is over 50 MB and the total is under 250 MB. |

`tools/assets/catalog.mjs` holds the list of sources and settings. The files in `assets-raw/manual/` (the CC BY models, Quaternius characters and animations) are optional: without them the game keeps the procedural trees, bike and rider. The `inspect*.mjs` scripts print model, material, bone and animation data.

### Cameras

The default view is the helmet camera (a camera on a full-face helmet, like a real downhill video): wide lens, bars, grips, gloved hands and the front wheel at the bottom of the frame, a fine shake from speed and from the roots, stones and braking bumps under the wheels, a kick on landings and a small roll into corners. The helmet camera does not draw the rider's head, torso and upper arms, so only the forearms and gloves show. The chase camera follows the trail itself, like a camera rider behind, so it stays inside the trail corridor. Other riders that overlap the camera are not drawn. On Medium and High the helmet view also has barrel distortion and a darker vignette. The helmet camera has electronic stabilisation with horizon lock: yaw and pitch follow the rider through a low-pass filter, the roll stays level, and the fine judder of the ground stays in. The chest camera sits on a chest harness about 1.2 m above the ground and looks over the bars and the hands; it rolls with the rider. Press C (or R3) to go from the helmet to the chest to the chase camera. The menu setting "Camera" and the last choice are saved in `localStorage`. The chase camera takes over during a crash and the respawn, and for the results.

### Graphics quality

Menu > Settings and controls > Quality has three levels.

| Level | Shadows | Post-processing | World | Air |
| --- | --- | --- | --- | --- |
| Low | Off | None (MSAA, ACES tone mapping) | No grass, one texture sample per terrain layer, shorter tree LOD distances, sparser forest, half the undergrowth | Tyre dust (64 puffs) |
| Medium | 2048 px | MSAA, bloom, action-camera chain (see below) and colour grade | Grass in clearings to 55 m, anti-tiling terrain, most of the undergrowth | Light shafts, 260 falling leaves, tyre dust (192) |
| High | 4096 px | TRAA, GTAO, motion blur at speed, god rays, bloom, action-camera chain and colour grade | Dense grass in clearings to 75 m, longest LOD distances, all undergrowth | More light shafts, 520 falling leaves, tyre dust (320) |

The sun is at most 40 degrees high and slightly warm. The sun is strong and the sky light is low, so the tree shadows make crisp, dappled light on the trail and the shade under the canopy is dark. The sky is a little brighter than the forest exposure. A light haze fills the space between the trees. The distant mountains are a ring of ridged noise terrain (forest, meadow, rock and snow) with their own aerial perspective: they fade into the colour of the sky at the horizon. The output is dithered, so the sky gradient has no bands.

Measured on the development PC (WebGPU, 1280x720, autopilot, seed 12345, frame rate cap off): Medium 345 fps on average (minimum 248), about 390 draw calls and 4.0 M triangles per frame; High 218 fps, 420 draw calls, 5.5 M triangles. The previous version (wide gravel road) had 397 fps, 320 draw calls and 1.9 M triangles on Medium.

On Medium and High the picture goes through an action-camera chain (`src/render/renderer.ts`, `exposure.ts`): auto exposure (a GPU pass meters the last frame, weighted to the trail; the exposure follows in about 0.45 s when the picture gets darker and 1.1 s when it gets brighter, so the sky and sun patches blow out for a moment in a clearing), a filmic curve with a short shoulder (the sky and the sun patches clip like on a small sensor), rolling shutter (rows skew with the camera's turn rate), barrel distortion on the rider cameras, chromatic aberration toward the edges, lens dirt when the camera looks toward the sun, sharpening and film grain. On High, TRAA replaces MSAA and the cut-out foliage uses hashed alpha (TRAA resolves the noise into soft edges); the forest has camera-only motion vectors because its instances are re-sorted every frame. `?traa=0` turns TRAA off. God rays (High) are ray-marched in the sun's shadow map.

The forest closes over the trail: canopy trees stand 4 to 16 m from the trail edge in stretches with gaps (`?canopy=0` leaves them out), and the canopy cuts the sky light on the ground under it, so the trail is mostly in shade with bright sun patches. Faint haze sheets stand between the trunks. Foliage sways in the wind and glows a little when backlit. The trail tread is the scanned tile mapped along the trail (ruts and braking bumps follow it), laid over a fine CC0 dirt texture, with patches of dry dust on the worn line and damp dark loam beside it; rock gardens use the scanned rock slab. Leaves, needle clumps and twigs lie within about 1 m outside the bench edge.

The direct render on Low uses ACES Filmic tone mapping. The colour grade is film-like (more contrast around mid grey, a little more saturation, warm highlights and cool shadows). Add `?tonemap=agx` to the URL to compare with AgX (this turns the action-camera curve off). Add `?renderer=webgl` to force the WebGL2 backend.

Measured with the screenshot tool (WebGPU, 1600x900, 10 track positions, branch feat/realism-2): High 421 draw calls and 5.7 M triangles per frame on average (before: 430 and 5.6 M); Medium 395 draw calls and 4.2 M triangles (before: 402 and 4.3 M). The frame rate was at the display limit (160 fps) in both cases.

Round 3 (canopy, scanned tread, litter, action-camera chain, TRAA, god rays), measured with `tools/shots.mjs` (WebGPU, 1600x900, 10 positions): High 430 draw calls and 6.05 M triangles in the chase view (before: 425 and 5.71 M), Medium 397 and 4.43 M (before: 398 and 4.24 M). Uncapped frame times with `tools/perf.mjs` (RTX 3080 Ti, 1600x900, autopilot, seed PINE42, before and after run one after the other): High chase 8.6 and 10.6 ms before, 10.5 and 10.3 ms after; Medium 7.0 ms before, 6.0 ms after; WebGL2 High 12.4 ms before, 17.3 ms after. The GPU was shared with other programs during these runs, so the numbers vary by about 20 % between runs.

## Project layout

| Folder | Content |
| --- | --- |
| `src/track` | Seeded track: spline, height profile, singletrack bench with cut bank, spoil lip and berm walls, dirt and wooden kickers, tabletops, rollers, roots, stones and rock gardens, ruts and braking bumps, checkpoints, trees and rocks, surface queries |
| `src/physics` | Arcade bike physics, tricks, crashes, checkpoints and tuning numbers |
| `src/ai` | AI rider controller |
| `src/render` | Renderer and post-processing, splat terrain, trail corridor and track materials, roots, stones, course tape, forest LODs and impostors, undergrowth, grass, light shafts, tyre dust and falling leaves, character rider, helmet and chase cameras, speed lines |
| `src/assets` | Asset manifest, loader with progress and retry, procedural textures, sky and models |
| `src/net` | PeerJS session, message protocol, snapshot interpolation |
| `src/input` | Keyboard, gamepad and touch |
| `src/ui` | Menus, lobby, HUD, results, loading screen |
| `src/audio` | Sound files (tyres, freehub, wind, crowd, landing, music) with a WebAudio synth fallback |
| `tools` | Headless balance checks; `tools/assets` asset pipeline |

## Balance check

`npx tsx tools/simcheck.ts 12345 777` races 4 AI riders headless on each seed. It prints finish times, average and top speed, crashes, air time and tricks. `npx tsx tools/simdebug.ts 12345` prints where long jumps and crashes happen.

## Debug hooks

`window.__downhill.state()` returns the game phase, renderer backend, FPS, riders and network state. `?autopilot=1` lets the AI ride the local bike. `__downhill.camera({ s, d, h, ls, ld, lh })` fixes the camera at a track position, `__downhill.sideCamera({ right, up, ahead })` follows the local rider from the side, and `__downhill.assetInfo()` lists the loaded model sizes. Call either camera function with `null` to go back to the chase camera. The automated browser checks use these hooks.

### Screenshot tool

`__downhill.shot(s, 'chase' | 'helmet' | 'chest', speed)` puts the local rider 16 m before track position `s` on the autopilot, lets it ride for 1 s, then stops the simulation and hides the HUD. `__downhill.shotPlan(10)` gives 10 seeded random positions, one in each tenth of the course. `tools/shots.mjs` drives the installed Chrome through these hooks and writes a screenshot per position and camera and a contact sheet per camera (`--cams=chase,helmet,chest`; `--params=traa=0` adds URL parameters). Shader and validation errors in the console are listed in `shots.json`. `tools/perf.mjs` runs a solo race on the autopilot with vsync and the frame rate limit off and prints the frame times, draw calls and triangles:

```sh
npm run build && npm run preview
node tools/shots.mjs --out=shots/high --quality=high --size=1600x900   # add --webgl for the WebGL2 backend
node tools/perf.mjs --quality=high --cam=helmet --seconds=20             # add --webgl for the WebGL2 backend
```

`docs/screenshots/realism-2/` and `docs/screenshots/realism-3/` have the contact sheets before and after the two rounds of realism changes.
