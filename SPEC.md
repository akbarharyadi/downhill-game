# Downhill — game spec (v1)

An original arcade mountain-bike downhill racing game in the browser, in the spirit of PS2-era downhill racers. All names, art, tracks and characters are our own.

## Platform

- Vite + TypeScript + Three.js. Use `WebGPURenderer` (from `three/webgpu`); it falls back to WebGL2 by itself when WebGPU is not available.
- Static site only. `npm run build` writes `dist/`, which any static host can serve (GitHub Pages, Netlify, Cloudflare Pages). Use a relative `base` so it works from a sub-path.
- The dev server binds to `127.0.0.1`.
- Assets are procedural (geometry and canvas textures) or files we make. No downloaded game assets.

## Gameplay

- One rider on a mountain bike races down a mountain track from start gate to finish line.
- The track comes from a seed: a spline down a heightfield mountain, terrain carved along the path, trees, rocks, ramps, berms and jumps, checkpoints. The same seed gives the same track on every machine.
- Arcade physics: speed builds downhill, pedal for speed on flat parts, brake, lean/steer, jump (bunny hop) and pre-load before ramps.
- Tricks in the air: flips, spins and grabs. Clean landings fill a boost meter. A bad landing makes a crash; the rider respawns at the last checkpoint after a short delay.
- Leaving the track for too long resets the rider to the last checkpoint.
- Single player: race against 3 AI riders that follow the spline with some variation.
- HUD: position, lap time, speed, boost meter, trick name and score, countdown, results screen.
- Third-person chase camera with speed effects (FOV change, motion lines or blur).
- Sound: WebAudio synth sounds (wind, tyres, landing, crash) with no audio files needed.

## Controls

- Keyboard: arrows/WASD steer and pedal, Space jump, Shift boost, J/K/L tricks, R reset to checkpoint.
- Gamepad through the Gamepad API, with rumble where the browser supports it.
- Touch controls on mobile.

## Multiplayer (no game server)

- Peer-to-peer WebRTC data channels through PeerJS. The public PeerJS broker is used only to find peers; game data goes directly between browsers.
- The host clicks "Host race" and gets a short room code. Others enter the code to join. Up to 4 players.
- The host decides the seed, starts the countdown and publishes results. Each client is authoritative for its own rider and sends its state about 20 times a second; others interpolate it.
- Empty slots in a multiplayer race can be filled with AI riders (host simulates them).
- If a peer drops, the race continues for the others.
- The broker URL is configurable, so we can run our own PeerJS server later.

## Done means

- `npm run build` and `npx tsc --noEmit` pass.
- The game loads, a race can be finished in single player, and two browser tabs can join one room and see each other ride.
- `README.md` says how to run, build, deploy as a static site and play multiplayer.
