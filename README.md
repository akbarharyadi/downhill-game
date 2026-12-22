# Downhill

Downhill is an arcade mountain-bike downhill racer that runs in the browser. You race down a seeded mountain course against three AI riders, or against up to three friends over a peer-to-peer connection. The game, its names, its art and its sound are original.

![Mid-air trick](docs/screenshots/jump-trick.png)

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
2. Add `.github/workflows/pages.yml`:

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
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist
      - uses: actions/deploy-pages@v4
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

All art and sound in v1 is procedural (geometry, canvas textures and WebAudio synth). The asset layer is ready for real files:

- `public/assets/manifest.json` lists optional files: an HDRI sky, PBR texture sets (albedo, normal, roughness, AO) for dirt, grass, rock and wood, glTF models (trees, rocks, rider with bike) and sound files. A `null` entry uses the procedural fallback.
- glTF files can use Draco, meshopt or KTX2 (Basis) compression. The decoders come with the build.
- On start, a loading screen downloads every listed file and shows the file count, the percent, the megabytes and the current file. Each file gets 3 attempts. If a file still fails, the player can retry or continue with the procedural fallback. The menu opens only after loading ends.
- Files load through `fetch` with the default cache mode, so the browser HTTP cache keeps them for the next visit. For large assets, configure long cache headers for `assets/` on your host.
- Put each file in `public/assets/` and add its source, author and licence to `public/assets/CREDITS.md`. Use CC0 or CC-BY files only.

## Project layout

| Folder | Content |
| --- | --- |
| `src/track` | Seeded track: spline, height profile, kickers, tabletops, rollers, berms, checkpoints, trees and rocks, surface queries |
| `src/physics` | Arcade bike physics, tricks, crashes, checkpoints and tuning numbers |
| `src/ai` | AI rider controller |
| `src/render` | Renderer setup, terrain and track meshes, rider view, chase camera, speed lines |
| `src/assets` | Asset manifest, loader with progress and retry, procedural textures, sky and models |
| `src/net` | PeerJS session, message protocol, snapshot interpolation |
| `src/input` | Keyboard, gamepad and touch |
| `src/ui` | Menus, lobby, HUD, results, loading screen |
| `src/audio` | WebAudio synth and optional sound files |
| `tools` | Headless balance checks |

## Balance check

`npx tsx tools/simcheck.ts 12345 777` races 4 AI riders headless on each seed. It prints finish times, average and top speed, crashes, air time and tricks. `npx tsx tools/simdebug.ts 12345` prints where long jumps and crashes happen.

## Debug hooks

`window.__downhill.state()` returns the game phase, renderer backend, FPS, riders and network state. `?autopilot=1` lets the AI ride the local bike. The automated browser checks use these hooks.
