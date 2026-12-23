# Downhill

Downhill is a mountain-bike downhill racer that runs in the browser. The game has two modes:

- **Race** (the default) plays like real downhill: a solo timed run from a start hut, about 3 to 3.5 minutes at about 43 km/h on average, with split times, a speed trap, a ghost of your personal best, and a hot seat for the best finisher. Other riders (AI riders, or up to three friends) are ghosts on the same course.
- **Head-to-head** is a mass start with rider contact, shoves, takedowns, boost and tricks.

You race on a seeded mountain course made of named sections (rock gardens, root tangles, chutes, berms, drops, a road gap, a wooden bridge), with A-lines and B-lines, on a dry, damp or wet day. You ride alone with AI riders or with friends over a peer-to-peer connection. The game, its names, its art and its sound are original. `docs/SPEC-race.md` is the specification for Race mode and the controls.

![Helmet camera on the forest singletrack](docs/screenshots/look-helmet-1.png)

The course is a narrow singletrack cut into a forested hillside, seen through a helmet camera like a real downhill video. `docs/screenshots/look-*.png` show the current look: the trail (`look-helmet-1.png`), roots and a rock garden (`look-helmet-2.png`), a berm (`look-helmet-berm.png`), a jump (`look-helmet-jump.png`), the chase camera (`look-chase.png`) and the rider in attack position (`look-rider-side.png`). `compare-look-before-after.png` compares the wide gravel road of the previous version with the singletrack.

`docs/screenshots/compare-before-after.png` compares the first real assets with the version with the CC BY trees, bike, rider kit and helmet camera. `rider/` has close views of the rider model: the helmet view before and after the review fixes (forearms, team-colour gloves closed on the grips), the chest view, the side view in the attack position, and a ghost.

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

The game also runs on Cloudflare Pages, at the site root: https://downhill.akbarharyadi.com/ (Pages project `downhill-game`). GitHub Pages stays at `/downhill-game/`. The build is the same for both, because the Vite `base` is relative. The service worker scope follows the folder of `sw.js`, so it is `/` on Cloudflare and `/downhill-game/` on GitHub Pages.

- The workflow `.github/workflows/cloudflare.yml` runs on each push to `main` and on `workflow_dispatch`. It runs `npm ci` and `npm run build`, then `wrangler pages deploy dist --project-name=downhill-game` (with `cloudflare/wrangler-action`).
- Set two repository secrets: `CLOUDFLARE_API_TOKEN` (a token with the permission Account > Cloudflare Pages > Edit) and `CLOUDFLARE_ACCOUNT_ID`. If one of them is empty, the workflow builds and skips the deploy step. It does not fail.
- Create the Pages project `downhill-game` once (Direct Upload), then add the custom domain `downhill.akbarharyadi.com` in the project settings.
- `public/_headers` sets the cache rules: `index.html`, `sw.js`, the web app manifest and the asset manifests (`manifest.json`, `manifest-lite.json`, `sizes.json`) use `no-cache`. The hashed JS and CSS use `public, max-age=31536000, immutable`. The game files in `/assets/` (requested with `?v=<hash>`) use a one-year `max-age`. The headers also set the types of `.ktx2` (`image/ktx2`) and `.glb` (`model/gltf-binary`) files.
- To use the Cloudflare Git integration instead of the workflow: build command `npm run build`, output directory `dist`, framework preset None. Then do not set the secrets.

### Any other static host

Run `npm run build` and upload the contents of `dist/`.

## Controls

The same actions work on every input. "Hold" means that the action lasts while the key is down.

| Action | Keyboard | Gamepad (standard layout) | Touch (stick) | Touch + tilt (gyro) |
|---|---|---|---|---|
| Steer (ground) / lean and whip (air) | A / D or ← / → | Left stick left/right | Left virtual stick | Tilt the phone left/right like a wheel |
| Pedal (hold) | W or ↑ | RT (analog) | PEDAL | Pedal button (right side, large) |
| Brake (hold; longer = harder) | S or ↓ | LT (analog) | BRAKE | Brake button (right side, large) |
| Weight back (hold; steep chutes, drops, no over-the-bars) | Shift | Left stick down | Left stick down | Tilt the top toward you |
| Weight forward (hold; front grip in flat turns) | F | Left stick up | Left stick up | Tilt the top away from you |
| Pump / preload (hold), hop or pop (release) | Space | A | PUMP | Pump/Jump button |
| Scrub (at the lip) | Steer + Space held | Left stick side + A held | Stick side + PUMP held | Tilt + Pump held |
| Recenter the tilt (also at the start of each run) | - | - | - | Recenter button |
| Tricks: flip, spin, grab (Head-to-head only) | J / K / L | X / B, or right stick flicks | - | Trick buttons (Head-to-head) |
| Shove left / right (Head-to-head only) | Q / E | LB / RB | SHOVE | Shove button |
| Boost (Head-to-head only) | B | Right stick click | BOOST | Boost button |
| Back to the course (5 s penalty in Race) | R | View/Back | Pause menu | Pause menu |
| Camera | C | Y | CAM | Camera icon |
| Splits and standings | Tab (hold) | D-pad up | Swipe down | Swipe down |
| Ghost on/off | G | D-pad right | Settings | Settings |
| Pause | Esc or P | Start/Menu | II | Pause icon |
| Controls help | H | D-pad down | ? | Help icon |

- Menu > Settings and controls shows the full table for keyboard, gamepad or touch. Click a binding and press a new key or gamepad button to change it. The game saves the bindings in `localStorage` (`downhill.bindings`); "Reset controls" goes back to the defaults. Browser keys (Ctrl, Alt, Meta and F-keys) cannot be bound, and Esc always pauses.
- The pause menu and the help (H) show the table for the input that you used last.
- Space, the arrow keys and Tab do not scroll the page or move the focus during a race.
- The keyboard brake gets harder the longer you hold it: a tap brakes lightly, about half a second brakes fully. The gamepad triggers are analog.
- A phone can steer with tilt (the "Touch + tilt" column) or with the left virtual stick (the "Touch (stick)" column). See "Play on a phone".

## Daily challenge, challenge links and assists

The full rules are in `docs/SPEC-race.md`, section "Daily, links, assists".

![The menu with the Daily button](docs/screenshots/daily/menu-daily.jpg)

- **Fast first ride.** On a first visit the game does not wait for the 99 MB download. The menu takes input after about 3 s on a 10 Mbit/s link. The ground textures swap in while you ride. A chip at the bottom shows the download. Models and the sky apply before your next run. A returning player loads the stored files as before. `?staged=0` forces the old load.
- **Daily.** The "Daily" button starts a Race on the seed of the UTC date. It shows the date and the time to the next daily. Your first finished run of the day is the ranked result. Later runs are practice. The menu shows your best of today and your streak.
- **Challenge a friend.** After a run, "Challenge a friend" makes a link with the seed, your time, your splits and your ghost in the URL fragment (`#c=...`, at most about 8 KB). The friend opens it, sees a banner and races your ghost. A run that is too long for a link goes into a `.json` file ("Open a challenge file" in the menu). The game checks every part of a link and shows a message for a bad one.
- **Result card.** "Share result card" makes an image with your time, splits, speed trap, seed or daily, name and a map. It uses the Web Share API with files where the browser has it, else it downloads a PNG.
- **Assists.** Settings has the presets Easy, Normal and Pro and four toggles: brake assist, wash-out warning, auto-pump and steering assist. An assisted run gets an icon and has its own records. It never replaces your best time or your ranked daily result. A colour-blind option changes the split colours to blue and orange.
- **Juice.** Roost on hard braking and in berms, dust on landings, ferns that bend when you pass, and a camera shake and a thump on big landings. Low and Mobile switch the particles and the fern bend off.

![Race result with the daily line and the share buttons](docs/screenshots/daily/results-daily.jpg)

Checks for this part: `npx tsx src/race/daily.test.ts`, `npx tsx src/race/link.test.ts` and `npx tsx src/race/assist.test.ts`.

## Race weekend, series, bike setup and wet

The full rules are in `docs/SPEC-race.md`, section "Compete (milestone 4)".

![The final of a race weekend: the hot seat and the board](docs/screenshots/compete/weekend-final.jpg)

- **Race weekend.** "Race weekend" in the menu starts a weekend on the seed in the menu, solo against an AI field of 15 riders. Practice gives free runs. In Q1 every rider has one run: the fastest 6 go to the final, the others ride Q2, where the fastest 4 go through. The final starts with the slowest qualifier; the fastest qualifier starts last. The board fills while you wait, because the AI riders ride their runs in a worker with the same simulation as in the game. "Skip to your run" jumps to your start. The leader (in the final, the hot seat) rides as your ghost and target. Points follow an original table in the style of the World Cup. The weekend is saved after each run, so you can continue it later.
- **Series.** "Series" takes the seed in the menu as a series seed and gives 4 venues with names. The same field rides every round, the points add up, and the weekend screen shows the standings. At the end there is a final series table and a result card. The daily stays separate.
- **Weather of a weekend.** A seeded forecast gives each session its condition, for example a dry qualifying and rain in the final from rider 6 on. The weekend screen shows it.
- **Bike setup.** Tyres (dry or mud), pressure, suspension and gearing, in the menu and on the weekend screen. The effects are modest: mud tyres are about 6 s faster in the wet and 5 s slower in the dry over a 3:20 run; the other choices move a run by about 0.1 to 2 s, depending on the track. The AI chooses a setup for the condition. Runs with different setups share one record table; the ghost and the challenge link show the setup.
- **Wet.** A third condition: rain. The mud has the least grip on roots, rock and wood, and the loam is slippery. In a weekend the ruts get deeper with every wet run. It rains around the camera, the light is overcast, water stands in the ruts, the rear tyre throws a spray of mud, drops and mud spots land on the helmet camera lens, and you hear the rain. Rooms can race in the wet (protocol version 6).

![Rain on the helmet camera: drops on the lens, water in the ruts](docs/screenshots/compete/wet-helmet.jpg)

`docs/screenshots/compete/` shows the menu with the weekend and series buttons and the bike setup (`menu.jpg`), the final with rain from rider 6 and the hot seat (`weekend-final.jpg`), the weekend result with points (`weekend-done.jpg`), the series standings after round 1 (`series-standings.jpg`), rain on the helmet camera with the hot-seat ghost ahead (`wet-helmet.jpg`) and the chase camera in the rain (`wet-chase.jpg`).

Checks for this part: `npx tsx src/race/weekend.test.ts`, `npx tsx src/physics/setup.test.ts`, `npx tsx src/race/link.test.ts`, and `node tools/compete-check.mjs --url=<preview url>` (the browser check of the wet visuals, a full weekend, a series round and the setups).

## Crashes, bike, replays and photo mode

The full rules are in `docs/SPEC-race.md`, section "Looks and moves real".

![A wash-out crash: the ragdoll rider and the tumbling bike](docs/screenshots/motion/crash-washout.jpg)

- **Crashes.** A crash shows a small ragdoll on the rider's skeleton and a tumbling bike. Over the bars, a wash-out, a casing and a tree clip each start in their own way. The rider then gets up (our own Blender clips) and remounts. There is no physics library: the ragdoll is about 800 lines of TypeScript and runs only during a crash.
- **Bike.** The fork and the rear suspension move (sag, braking dive, landings, bumps), the tyres squash, the cranks turn when you pedal and stay level when you coast (the freehub clicks then), and the chain moves. This works for ghosts and other riders too.
- **Rider.** The jersey flutters at speed, the goggle strap bounces, the legs soak up the suspension, the upper body turns back in a whip, and a dab puts a foot on the ground.
- **Trail.** Stones in the trail and at its edges are baked models with normal maps. The roots have a deeper bark relief. Needle mats and pine cones line the edges.
- **Replays.** After a solo run, "Watch replay" plays the run with TV cameras at the trackside, the chase, helmet and chest cameras, a free camera, slow motion and a scrub bar. A run against a challenge link can also replay the friend's ghost. Keys: Space, Left/Right, 1 to 5, P, Esc.
- **Photo mode.** P (or the Photo button) pauses the replay. Set the field of view, the depth of field, the exposure, hide the interface (H) and save a PNG.

![Photo mode with depth of field](docs/screenshots/motion/photo-mode.jpg)

`docs/screenshots/motion/` also has the four crash kinds (`crash-kinds.jpg`), the suspension on a rock garden (`suspension-rockgarden.jpg`), a trackside TV camera of a replay (`replay-tv.jpg`) and the trail stones and edge decals (`trail-detail.jpg`).

Checks for this part: `npx tsx src/motion/ragdoll.test.ts`, `npx tsx src/replay/buffer.test.ts`, and in a browser `node tools/motion-check.mjs --url=<preview url>` (crashes of each kind, a rock garden, a replay and a photo). The Blender scripts are in `tools/blender/` (get-up clips and the trail detail bakes).

## Play on a phone

Open the game in the browser of the phone. The game picks the Mobile quality preset on its own.

1. The loading screen shows the download size (about 99 MB). Choose the full set, or the Lite set (about 38 MB: colour maps only and the simple rider). The game saves the choice. "Download set" in Settings changes it for the next load. After the choice the game starts at once and the files download while you ride.
2. Tap "Play fullscreen" in the menu. On Android the game then locks the screen to landscape. iOS Safari does not allow this: turn the phone to landscape by hand. In portrait the game shows a "Rotate your phone" hint (tap "Continue in portrait" to hide it).
3. Hold the phone like a steering wheel. Turn it to the left or right to steer. Tilt the top away from you for weight forward, and toward you for weight back. The right thumb has Pedal, Brake and Pump. In Head-to-head the right side also has Shove, Boost, Flip, Spin and Grab.
4. The neutral position is the way you hold the phone at GO. Tap "Recenter" (bottom left) at any time to set it again.
5. Menu > Settings and controls > Phone has the steering mode (tilt or touch stick), the sensitivity, the dead zone, invert steering, tilt for weight, invert weight, vibration and the download set.

Gyro permission and HTTPS:

- The orientation sensor works only on HTTPS (such as GitHub Pages) or on `localhost`. On plain HTTP the browser gives no sensor data, and the game uses the touch stick. The Phone section then says "Tilt needs HTTPS (or localhost)".
- iOS Safari asks for permission to use "Motion & Orientation". The game asks on the first tap of Start, Host or Join. When you refuse, the game shows a message and uses the touch stick. To try again, allow motion access for the site in the browser settings and reload the page, or tap "Allow tilt" in Settings.
- A desktop browser has no sensor: the tilt option, the fullscreen button and the download choice do not show.
- Android phones vibrate on landings, dabs and crashes (Settings > Phone > Vibration). iOS does not allow web pages to vibrate.

Phone checks (no real phone is needed): `npx tsx src/input/gyro.test.ts` and `npx tsx src/render/dynres.test.ts` test the tilt maths and the dynamic resolution. `node tools/mobile-check.mjs` drives Chrome with a phone profile (touch, landscape) and simulated tilts through the DevTools protocol (serve `dist/` first with `npm run preview`). Options: `--webgl` (WebGL2 backend), `--full` (full asset set), `--shots=<dir>`. `tools/assets/lite.mjs` writes `public/assets/manifest-lite.json` and `public/assets/sizes.json` after an asset build. Open the game with `?debug=1` for the fps overlay. `?mobile=1` or `?mobile=0` forces the phone detection, and `?assets=lite` or `?assets=full` picks the asset set.

![Race on a phone in landscape with tilt steering](docs/screenshots/mobile/race-tilt.jpg)
- The loading screen and the start hut show a one-line key reminder.
- The first run in Race shows short riding tips once each ("Hold S to brake before the corner", "Hold Space on the back of the roller to pump", "Hold Shift on steep drops", "Steer + Space at the lip to scrub"). Settings > "Riding tips" turns them off.
- Gamepads rumble on landings, on hard braking over rough ground, on dabs and on crashes, where the browser supports the vibration API.

## How to play

### Race

- Pick **Race** in the menu and click **Start run**. The run starts in the start hut: five short beeps, then a long one. The clock starts on the long beep.
- The course has 4 or 5 split points and one speed trap, placed from the track seed. At each split a bubble shows your time against your personal best and against the leader: green when you are ahead, red when you are behind. Hold Tab for all splits and the standings.
- Your best run on each seed is saved in `localStorage` as a compact ghost (10 samples a second, about 45 KB). The next run shows it as a pale blue rider. The leader is the hot-seat holder: the best finisher on this seed (you, an AI rider, or a rider in a room). Press G to hide the ghosts. Records, ghosts, the daily results and challenge links carry the track generator version (`TRACK_GEN`). When a game update changes the tracks, old records are ignored (not shown, not compared) and old challenge links say "This challenge is from an older course."
- The best finisher takes the hot seat until someone beats the time. The hot-seat board in the finish arena and the results screen show it. Only your own runs and the AI riders of a solo run are written to `localStorage`. A finish of another rider in a room (it can be forged) stays in memory for that room and is never saved. A damaged or forged record (bad base64, a time of 0 or under 20 s) is removed when it is read.
- There is no boost. Pedalling helps only below about 40 km/h (out of the start hut and on flat parts).
- Cornering and braking share one grip budget (about 0.9 g on dry ground, more in a berm that you turn into). Slightly over the limit the bike slides and loses speed. Far over it in a turn the front washes out and you crash. Brake in a straight line before the corner, not in it. Braking on rough ground (braking bumps, roots, rock gardens) costs more grip.
- A hard front brake on a steep slope with your weight forward throws you over the bars. Hold Shift (weight back) on steep drops.
- Landings: landing short on the flat top of a table or on the deck behind a lip ("casing") costs 30 to 50% of your speed, or crashes when it is hard. Overshooting to flat ground costs speed. Landing nose-heavy or rear-heavy by more than about 30 degrees makes you stagger; much more is a crash. Weight forward and back also pitch the bike in the air.
- Pump: hold Space on the back side of a roller or a landing to gain speed. Holding it on the face costs speed. A release after a pump is not a hop, except at a jump lip.
- Scrub: steer and hold Space at the lip to stay low and fast (40 to 60% less height).
- A near-crash puts a foot down (a "dab", about half a second lost).
- Whips (steer in the air), table-tops (steer with Space held in the air) and scrubs are style only: the crowd and the commentator react, but there is no score.
- After a crash the rider tumbles for 1 to 2.5 seconds (a ragdoll), gets up and gets back on the bike at the crash spot. The clock keeps running. Only when you are far off the course (or press R) does the game put you back on the course, with 5 seconds added.
- A text commentator reacts to splits, big moments, crashes and the hot seat. The crowd at splits and hard sections has cowbells, air horns and chainless chainsaws.

### Head-to-head

- Pick **Head-to-head** in the menu. Four riders start together from a grid. Speeds are higher (about 73 km/h on average) and the grip is arcade grip, but the grip budget, landing, pump and scrub rules are the same as in Race.
- Hold Space before a ramp and release it at the lip for more height.
- In the air, hold J, K or L for flips, spins and grabs. Release the grab and finish the rotation before you land.
- A clean landing scores points and fills the boost meter. Press B to boost. A bad landing (over-rotation, sideways, still grabbing, or a very hard impact) is a crash. After a crash the rider gets back on at the crash spot. If you stay off the track for more than 4 seconds, the game puts you back at the last checkpoint.
- Riders are solid. You can bump and lean on another rider, but you cannot ride through them. A bump trades some speed.
- A hard hit knocks a rider down (a "takedown"): a slam into the side, or a hit from behind at a much higher speed. A head-on hit or a very hard hit knocks both riders down. A light rub is only a bump.
- Press Q or E (LB or RB) to shove the rider beside you. The shove is a short lunge to that side. If it hits square on the side, the other rider goes down. The shove has a 1.6 s cooldown. A rider who shoves back at the same time does not go down.
- A takedown gives 400 points and a quarter of the boost meter. The HUD shows "Takedown!", and the other rider sees "Taken down by" and your name.
- The AI riders pass on the side with room, or follow when the trail is too narrow. Faster AI riders sometimes shove back after a hit.
- After a crash or a reset, the rider is a ghost for 1.6 s and other riders go through it.

In both modes the AI riders plan their speed from the grip budget, brake before corners, pump rollers and landings, and try each way to ride a jump (pop, roll, scrub, or brake a little) on a copy of their own simulation before they pick one. The same seed always gives the same track on every machine. Enter a word or a number in "Track seed", or click the dice button.

`docs/screenshots/race/` shows the start hut, a split bubble, the personal-best ghost, the splits panel and the hot seat board in the finish arena. `docs/screenshots/contact/takedown.jpg` shows a takedown in Head-to-head.

## Tracks worth learning

A track is a list of named sections, like a real downhill course. The same seed gives the same sections, names, lines and features on every machine.

- **Sections** (`src/track/sections/`): start ramp, fast and open (rollers, tables, kickers), woods tech (dense roots, off-camber turns), rock garden, steep chute, berm series, flat turns, drop, road gap, wooden bridge with a ladder drop, compression, and the finish jump. Each section has a length, a gradient range, its turns, its bank (berms, flat or off-camber) and its own density of roots and stones.
- **Sequence**: the seed picks 13 to 15 sections. Fast and technical sections take turns (fast, tech, fast). Every track has a fast open part, a berm series, woods tech, a rock garden and at least two A/B forks. A course is about 2.2 to 2.5 km long. The drop follows the length (an average gradient of 17 to 18.5 %, about 370 to 470 m), so a short course is not faster than a long one. Each part of the generator has its own random stream, and nothing depends on the frame time.
- **Names**: each section gets a name from an original word list ("Granite Steps", "The Narrow Plunge", "Bramble's Step"). The HUD shows the name for a moment when you enter the section. The splits panel (Tab) shows the section of each split.
- **A-lines and B-lines**: at a drop, a chute or a road gap the trail splits into two lanes for 60 to 110 m, with tape between them and a yellow A/B sign at the split. The A-line is the drop, the steep chute or the gap jump over the forest road: about 2.5 s faster, with the risk of a case, a flat landing or going over the bars. The B-line is the ride-around: higher, loose and with tight swings. If you ride into the tape you stop against it and lose speed. The AI riders pick a line by skill and taste for risk, and take the B-line more often on a damp day.
- **Conditions**: dry or damp from the seed (about one track in three is damp), or dry, damp or wet chosen in the menu ("Conditions"). Wet is described in "Race weekend, series, bike setup and wet". Damp loam has a little more grip; damp roots, rock and wood are slick. Damp ground is darker, rock and roots have a wet sheen, the sun is weaker, and landings throw wet clumps instead of dust. The daily always uses the track's own condition. A challenge link carries the condition of the run and loads it. A run on another condition than the track's own is practice: it saves no personal best, hot seat or daily result.
- **Realism** (Settings, off by default): a hard rock hit at speed can give a flat tyre (about one run in 20 on a rough track). You ride on to the finish on the rim, with less grip and speed and a clank of the rim. Arm pump builds on long rough sections when you brake, takes brake power away, and recovers on smooth ground. The HUD shows a flat tyre and an arm pump meter. Realism is off in the default settings, so the daily and ranked results are the same for everybody; with it on, a run can only get slower.

`docs/screenshots/tracks/` shows a rock garden (`rock-garden.jpg`), an A/B fork with the chute A-line below the B-line (`ab-fork.jpg`), the chute (`chute.jpg`), the road gap (`road-gap.jpg`), damp roots (`damp-roots.jpg`) and the wooden bridge (`wooden-feature.jpg`).

Checks: `npx tsx src/track/sections.test.ts` (length, average gradient, the sections every track has, pacing, names, both lines of each fork, splits clear of forks) and `npx tsx src/track/determinism.test.ts` (golden hashes of 10 seeds, so a generator change fails until `TRACK_GEN` in `src/track/version.ts` goes up; a hash of the sampled track for 46 seeds is the same twice in one process and in a second process, and Math.sin and Math.cos one ULP off give the same track). `npx tsx tools/trackinfo.ts <seed>` prints the sections of a seed.

Debug hooks (`?debug=1`): `__downhill.trackInfo()` (sections, forks, bridges, condition, track hash), `setCondition('dry' | 'damp' | 'wet' | null)`, `setSetup('MLSS')`, `setups()`, `lens()`, `lensMud(n)`, `weekend()`, `weekendOpen('weekend' | 'series')`, `weekendNew(...)`, `weekendSkip()`, `weekendBoardSpeed(k)`, `weekendClick(buttonId)`, `forceFlat('front' | 'rear')`, `armPump(v)`, `placeLine(s, 'A' | 'B' | null, speed)`, `autopilotLine('A' | 'B' | null)` and `localRide()`.

## Multiplayer

1. One player clicks **Host race**. The lobby shows a short room code, for example `K7QMD`.
2. The other players type the code in the **Room code** field and click **Join**. A room has up to 4 players.
3. The host can change the mode (Race or Head-to-head), the track seed, the conditions and "Fill empty slots with AI riders". The joined players see the mode and the condition in the lobby.
4. The host clicks **Start race**. All players get the same seed, the same condition, the same mode and the same countdown (in Race: the start hut beeps).

How it works:

- The host is a browser like the others. The host owns the seed, the countdown and the results, simulates the AI riders, and relays rider states to the other players (star topology).
- Each player is in control of their own rider and sends its state about 20 times a second. The other players interpolate it (about 110 ms behind).
- If a player leaves, or sends nothing for 10 seconds, the race goes on for the others. If the host leaves, the clients finish the race with local results.
- Contact: each client pushes only its own rider out of the others, as it sees them. The host does this for the AI riders.
- Takedowns: the client that sees its rider hit another rider hard enough sends a `hit` message (its position, the closing speed and its race time). The host passes it on to the client of the victim, or handles it for an AI rider or the host's own rider.
- The victim's client decides the crash. It ignores a hit when the attacker is not near where the victim sees it, when the victim was not near the hit point in the last 1.2 s, when the race time is more than 2.5 s off, or when the victim is already down or a ghost. A remote rider whose snapshots jump (more than 45 m/s between two snapshots, plus 6 m) or report more than 50 m/s cannot touch or hit anyone for 4 s (`MotionWatch`). It accepts one hit per attacker in 0.7 s and one takedown of the same victim by the same attacker in 8 s, and the host passes on about 2 hit messages a second from each client (3 at once at most). The victim also judges the side, the angle and the speed again from its own view, so a claimed hit can become only a bump.
- The victim's view also counts: if the victim sees a hard hit itself, it goes down without a message. The attacker gets the points when the victim's state shows the crash.
- Race: all players leave the start hut together. The other riders (and the AI riders) are ghosts: no contact, and the host drops `hit` messages. Each client sends a `split` message when its rider crosses a split. The host checks it like a finish: the split comes in order, the host has seen the rider near the split, the time is not ahead of the host's clock, and penalties come in 5 s steps and never go down. A time that is too low is raised to what the host can believe. The limits depend on the mode (`PROGRESS_LIMITS` in `src/net/validate.ts`): in Race a rider cannot make more than 26 m/s of progress (the physics cap is 25 m/s; honest AI runs take 175 to 211 s on 2.3 to 2.5 km) and a time may not be under 0.95 of the host's clock; Head-to-head keeps 40 m/s and 0.7. In Race the host also runs the fastest AI profile of the seed in a worker (`src/race/reference.ts`) and takes 0.75 of its time (0.6, scaled by the course share, for a split) as the lowest believable time. The host then passes the checked split time to everyone, so each player sees live split deltas against the other riders. The host keeps the room's hot seat (the best finisher across the room's races) and sends it to the players.
- A finish message carries the race clock and the penalty seconds separately; the host checks the clock and adds the penalty.
- Protocol version 5: version 3 added modes, splits, hot seat and penalties, version 4 the assist flag, and version 5 the track condition (`cond`, dry or damp) in the welcome, lobby and start messages. A client drops a message without a valid condition. Older clients get "Different game version".
- The default broker is the public PeerJS server `https://0.peerjs.com/`. It only connects the peers; game data goes directly between the browsers.

### Use your own PeerJS broker

The broker URL is configurable in three ways (the first one that is set wins):

1. The URL parameter `?broker=https://peer.example.com:443/myapp`
2. Menu > Settings and controls > Broker URL (stored in the browser)
3. The build-time variable `VITE_PEER_BROKER`, for example `VITE_PEER_BROKER=https://peer.example.com/myapp npm run build`

To run a broker yourself: `npx -p peer peerjs --port 9000 --key peerjs --path /myapp`, then use `http://127.0.0.1:9000/myapp`.

Peers behind strict NATs can need a TURN server. PeerJS uses its default STUN and TURN settings. To use your own, add `config: { iceServers: [...] }` to the options in `brokerOptions()` in `src/net/session.ts`.

## Assets

The game uses CC0 art and sound from Poly Haven, ambientCG, Quaternius, MakeHuman, Freesound and OpenGameArt, our own rider model (built in Blender on CC0 MakeHuman/MPFB assets and the CC0 Quaternius skeleton), five CC BY 4.0 models from Sketchfab (the bike, three trees and a fern) and two CC BY 4.0 photogrammetry scans of real trails (baked into two surface textures). The menu has a Credits panel for the CC BY assets. `public/assets/CREDITS.md` lists every file with its source, author and changes. The total download is about 100 MB (the rider model is 18 MB).

- `public/assets/manifest.json` lists the files: the HDRI sky, eleven surface texture sets (two of them baked from the trail scans), the models (three tree species with levels of detail, bike, rocks, stumps, roots, trunks, branches, ferns, rider body and rider animations) and the sounds.
- Surface sets are two KTX2 files each: the colour map (ETC1S) and one packed map with normal XY, roughness and ambient occlusion (UASTC with Zstandard).
- Models are glTF binaries with meshopt compression and KTX2 textures. The decoders come with the build.
- On start, a loading screen downloads every listed file and shows the file count, the percent, the megabytes and the current file. Each file gets 3 attempts. If a file still fails, the player can retry or continue without it. The menu opens only after loading ends.
- Every entry has a procedural fallback: canvas textures, low-poly trees and rocks, the procedural rider, a procedural sky and the WebAudio synth. A missing file never stops the game.
- Files load through `fetch`. A file that is not stored yet is downloaded once and kept in the browser (see "Download once: caching and updates"). Without Cache Storage the browser HTTP cache is the only cache.

### Download once: caching and updates

The game is about 100 MB (Lite: about 38 MB). GitHub Pages sends cache lifetimes of about 10 minutes, so the HTTP cache alone does not keep the files. The game keeps them in Cache Storage and downloads each file once.

- **Hashes.** `tools/assets/hash.mjs` writes a `files` map into `manifest.json` and `manifest-lite.json`: `"textures/rock_albedo.ktx2": { "hash": "<12 hex characters>", "bytes": 123 }`. The hash is the SHA-256 of the file content. A file that does not change keeps its hash. `npm run build` runs the script before Vite (`npm run assets:hash` runs it alone). `build.mjs` runs it after the manifest step. Run it again after you change a file in `public/assets/`.
- **Store.** The page requests `assets/<file>?v=<hash>`. `src/assets/store.ts` keeps the response in the cache `downhill-assets-v1`. On the next visit the loader finds the URL with the same hash in the cache and does not use the network. When a file changes, its URL changes, and only that file downloads. After a complete load the loader deletes the entries whose hash is no longer in the manifest.
- **Manifest.** The game asks the server for the manifest on every visit (about 5 KB, `cache: no-cache`). This is how it finds the changed files. The last manifest is stored too. With no network the game starts from the stored copy.
- **Service worker.** The build writes `sw.js` (from `tools/sw.template.js`) with the scope of the site sub-path, for example `/downhill-game/`. The worker keeps the app files (HTML, JS, CSS, icons) per build and reads the stored game files. It never writes or deletes game files. The page is network-first (with a revalidation), so a new deploy shows at once. Offline, the page comes from the store. A new worker waits until the old tabs close, so a running game keeps its code chunks.
- **Loading screen.** All files stored: no download, only "Preparing…" while the textures and models decode. Some files changed: "Downloading the update (size)…", and the progress line shows "downloaded / update size". First visit: "Loading assets…". On a phone the size gate (`src/ui/loadGate.ts`) shows only for a first download or for an update of 20 MB or more.
- **Check.** Before the loader stores a file, it compares the size and the SHA-256 prefix with the manifest. A file that does not match (for example an HTML page of a network filter) is never stored, and the download is tried again. A stored file that cannot be decoded is deleted, so "Retry" downloads it again. The game files are requested with `cache: no-store`, because the store is the cache; the HTTP cache does not keep a second copy.
- **Persistent storage.** After the first download with no failed file, the game calls `navigator.storage.persist()` on the next tap or key press (the browser may ask for permission only after a user action). The browser may refuse. Then it can free the files when the device is short of space.
- **iOS Safari.** Safari may delete Cache Storage of a site that the player did not open for 7 days, unless the game is added to the Home Screen. After that, the game downloads the files again.
- **Settings.** Settings and controls, "Downloaded assets": the stored size, the number of files, whether the storage is persistent, and the button "Clear downloaded assets". After a clear, the next page load downloads the game files again from the network. The web app files (about 2 MB) stay.
- **Web app.** `public/manifest.webmanifest` and `public/icons/` make the game installable (name Downhill, fullscreen, landscape). The icons come from `public/icons/icon.svg` (`npm run icons`).
- **No service worker, no Cache Storage.** In private mode, on an old browser, or on plain `http` (not `localhost`), the game works as before: the loader downloads the files with the HTTP cache. `?nocache=1` turns the store off for a test. The store and the worker are also off in `npm run dev`.
- **How to clear by hand.** Use "Clear downloaded assets", or the browser site settings ("Clear data" for the site), or DevTools, Application, Storage, "Clear site data". To remove the web app files too, unregister the worker in DevTools, Application, Service Workers.

Test: build, copy `dist/` into a folder `downhill-game/`, serve the parent folder with any static server (the site sub-path is `/downhill-game/`), and open the page twice. The second load makes no request for a file in `assets/textures`, `models`, `hdri` or `sounds`.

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
| venue | `venue.mjs` | Start, finish, course dressing and crowd models (KTX2, meshopt, float positions) and the 4096 x 2560 crowd impostor atlases (KTX2: ETC1S colour, UASTC normal with the team mask in alpha). Each file stays under 25 MB (the Cloudflare Pages limit). |
| manifest | `build.mjs` | Writes `manifest.json` for the files that exist, then checks that no file is over 50 MB and the total is under 250 MB. |

`tools/assets/catalog.mjs` holds the list of sources and settings. The files in `assets-raw/manual/` (the CC BY models, Quaternius characters and animations) are optional: without them the game keeps the procedural trees, bike and rider. The rider model `rider_mtb.glb` is built from our own Blender file: `node tools/assets/models.mjs --only=rider_mtb --rider-mtb=<rider_mtb.glb>` (or `assets-raw/manual/rider-mtb/rider_mtb.glb`) re-encodes its textures as KTX2 (UASTC) and its meshes with meshopt, and keeps the morph target, the `Grip_Pose` clip and the extras. When the file does not load, the game uses `rider_body.glb` and the code-made kit. The `inspect*.mjs` scripts print model, material, bone and animation data.

### Race venue and crowd

The start gate, the finish arena, the course dressing and the spectators are our own Blender models on CC0 inputs (`assets-raw/manual/venue/`, with `USAGE.md` for the node names and the impostor lookup). `tools/assets/venue.mjs` converts them: KTX2 textures (UASTC for the packed maps, because the blue channel of the ORM map is the team-colour mask), meshopt, and float positions (the game takes the course pieces by name). The manifest lists them under `venue`. Without these files the game keeps the code-made hut, board, stakes and tape.

| What | Where | How |
| --- | --- | --- |
| Start gate | `src/render/venue.ts` | `venue_start` stands flush with the ground at the start line (the rider starts on the deck). The ramp, the stairs and the scaffold are hidden: they would sink 1.5 to 2.7 m into the ground. The six lamps (`clock_light_1..6`) follow the beeps: lamps 1 to 5 turn red on the five short beeps, lamp 6 turns green on the long beep, and the bar (`gate_bar`) lifts 90 degrees about its hinge. `clock_display` shows the number of the countdown and GO (canvas texture). Head-to-head has three short beeps and the same lamps. |
| Finish arena | `src/render/venue.ts` | Each piece stands on the ground under its footprint with a shear (y += mx x + mz z + c), so a barrier on a slope tilts with it and the arch, the board and the tent reach the ground with both sides. The finish line is a strip that follows the ground. The board, the tent and the podium look for a place without a tree trunk. `board_screen` shows the hot seat and the first four finishers of this run (canvas texture, `RaceRun.finishers()`). |
| Course dressing | `src/render/venue.ts`, `venueLayout.ts` | `World.buildTape` plans the posts and the tape as before (the corridor rules are unchanged) and hands the plan to the venue, which draws `fence_post` and `tape_segment_4m` as instanced meshes (a span over 5.2 m gets an extra post). Orange `mesh_fence_4m` stands at the start, at each split and on the run-in to the finish, `split_arch` at each split, banner panels on the fences, and flags (`flag_feather`, `flag_rect`) at the edges of the crowd spots. The flag material bends the vertices along the cloth normal by the `_wind` attribute (TSL, `venueMaterials.ts`). |
| Crowd plan | `src/render/crowdPlan.ts` | Spectators stand behind the fence or tape at the start, at each split, at the speed trap, at rock gardens, at every second tabletop and in eight rows along the finish barriers (about 1500 to 2500 spectators on a track). The plan is seeded from the track and skips steep banks and trees. `npx tsx src/render/crowdPlan.test.ts` checks it. |
| Crowd | `src/render/crowd.ts` | The nearest spectators within 30 m (30 on High, 40 on Ultra, 12 on Medium) are skinned characters with their own animation mixer, a random phase and speed, and their prop. When the rider passes they cheer for 3.6 s (`Cheer_ArmsUp` or `Ring_Cowbell`). All others are cards of one `InstancedMesh` (one draw call): the vertex shader turns the card toward the camera, and the fragment shader picks the direction (8) and the frame (8) from the atlas. Medium draws every second spectator. Low and every level that the code does not know (mobile classes) draw no crowd. The jackets use a matte material (roughness 0.72 to 1). |
| Crowd sound | `Venue.crowdLevel()` | The loudness of the crowd loop comes from the planned spots (the loudest spot within its reach), so the sound is loudest where the spectators stand. |

### Cameras

The default view is the helmet camera (a camera on a full-face helmet, like a real downhill video): wide lens, bars, grips, gloved hands and the front wheel at the bottom of the frame, a fine shake from speed and from the roots, stones and braking bumps under the wheels, a kick on landings and a small roll into corners. The helmet camera does not draw the rider's head, helmet, torso and upper arms, so only the forearms and gloves of the rider model show. The chase camera follows the trail itself, like a camera rider behind, so it stays inside the trail corridor. Other riders that overlap the camera are not drawn. On Medium and High the helmet view also has barrel distortion and a darker vignette. The helmet camera has electronic stabilisation with horizon lock: yaw and pitch follow the rider through a low-pass filter, the roll stays level, and the fine judder of the ground stays in. The chest camera sits on a chest harness about 1.2 m above the ground and looks over the bars and the hands; it rolls with the rider. Press C (or Y on a gamepad) to go from the helmet to the chest to the chase camera. The menu setting "Camera" and the last choice are saved in `localStorage`. The chase camera takes over during a crash and the respawn, and for the results.

### Graphics quality

Menu > Settings and controls > Quality has four levels.

| Level | Shadows | Post-processing | World | Air |
| --- | --- | --- | --- | --- |
| Low | Off | None (MSAA, ACES tone mapping) | No grass, one texture sample per terrain layer, shorter tree LOD distances, sparser forest, half the undergrowth | Tyre dust (64 puffs) |
| Medium | 2048 px | MSAA, bloom, action-camera chain (see below) and colour grade | Grass in clearings to 55 m, anti-tiling terrain, most of the undergrowth | Light shafts, 260 falling leaves, tyre dust (192) |
| High | 4096 px | TRAA, GTAO, motion blur at speed, god rays (24 steps), bloom, action-camera chain and colour grade | Dense grass in clearings to 75 m, longest LOD distances, all undergrowth | More light shafts, 520 falling leaves, tyre dust (320) |
| Ultra | 4096 px | As High, with the most expensive steps at full strength: pixel ratio 2, god rays with 48 steps in a 3/4 size buffer, GTAO with 16 samples at 3/4 size | Grass to 95 m, longer LOD and prop distances | 700 falling leaves, tyre dust (400) |

The crowd (see "Race venue and crowd") depends on the level: Low and the mobile classes draw none, Medium draws half of the spectators with at most 12 skinned characters and no shadows from them, High draws all with at most 16 skinned characters (the nearest 4 cast shadows), Ultra at most 40. The venue structures are drawn on every level. When the saved quality has no crowd (Low and the mobile classes), the crowd files (about 20 MB) are not downloaded or decoded (`AssetLibrary.skipCrowd`); a higher quality shows the note "applies on the next load" and gets the crowd after a reload. If the `Venue` constructor throws, the game builds the code-made hut, board, tape and gates (`World.useCodeMadeProps`); `__downhill.venueFail(true)` forces this in a debug build. The finish board stands where a line of sight from the finish line, the run-in and the run-out reaches its screen; with no such place it hangs on the finish arch, with a screen on each side.

Measured on the development PC with the venue (WebGPU, 1600x900, chase camera, seed PINE42, `tools/perf.mjs`; the frame times vary by about 15 % from run to run; before the venue in brackets): riding from the start for 20 s, High 118 to 124 fps on average (143) with 554 to 562 draw calls (518), Medium 173 to 195 fps (242) with 508 draw calls (484). Frozen 16 m before the dense crowd of the first split (`node tools/perf.mjs --static --at=490`): High 96 to 125 fps (145 to 157), Medium 186 fps (226). Frozen in the finish arena (`--at=2518`): High 135 fps (193). WebGL2 at the split on High: 118 fps. The skinned characters cost most (about 0.1 ms of GPU time each), so High draws at most 16 of them. With 30 skinned characters and 8 shadow casters, the frozen shot at `--at=490` had 616 draw calls and 7.9 to 8.1 ms median frame time (two runs); with 16 and 4 it has 555 draw calls and 6.9 to 8.0 ms (four runs, the same noise).

The sun is at most 40 degrees high and slightly warm. The sun is strong and the sky light is low, so the tree shadows make crisp, dappled light on the trail and the shade under the canopy is dark. The sky is a little brighter than the forest exposure. A light haze fills the space between the trees. The distant mountains are a ring of ridged noise terrain (forest, meadow, rock and snow) with their own aerial perspective: they fade into the colour of the sky at the horizon. The output is dithered, so the sky gradient has no bands.

Measured on the development PC (WebGPU, 1280x720, autopilot, seed 12345, frame rate cap off): Medium 345 fps on average (minimum 248), about 390 draw calls and 4.0 M triangles per frame; High 218 fps, 420 draw calls, 5.5 M triangles. The previous version (wide gravel road) had 397 fps, 320 draw calls and 1.9 M triangles on Medium.

On Medium and High the picture goes through an action-camera chain (`src/render/renderer.ts`, `exposure.ts`): auto exposure (a GPU pass meters the last frame, weighted to the trail; the exposure follows in about 0.45 s when the picture gets darker and 1.1 s when it gets brighter, so the sky and sun patches blow out for a moment in a clearing), a filmic curve with a short shoulder (the sky and the sun patches clip like on a small sensor), rolling shutter (rows skew with the camera's turn rate), barrel distortion on the rider cameras, chromatic aberration toward the edges, lens dirt when the camera looks toward the sun, sharpening and film grain. On High, TRAA replaces MSAA and the cut-out foliage uses hashed alpha (TRAA resolves the noise into soft edges); the forest has camera-only motion vectors because its instances are re-sorted every frame. `?traa=0` turns TRAA off. God rays (High) are ray-marched in the sun's shadow map.

The forest closes over the trail: canopy trees stand 4 to 16 m from the trail edge in stretches with gaps (`?canopy=0` leaves them out), and the canopy cuts the sky light on the ground under it, so the trail is mostly in shade with bright sun patches. Faint haze sheets stand between the trunks. Foliage sways in the wind and glows a little when backlit. The trail tread is the scanned tile mapped along the trail (ruts and braking bumps follow it), laid over a fine CC0 dirt texture, with patches of dry dust on the worn line and damp dark loam beside it; rock gardens use the scanned rock slab. Leaves, needle clumps and twigs lie within about 1 m outside the bench edge.

The direct render on Low uses ACES Filmic tone mapping. The colour grade is film-like (more contrast around mid grey, a little more saturation, warm highlights and cool shadows). Add `?tonemap=agx` to the URL to compare with AgX (this turns the action-camera curve off). Add `?renderer=webgl` to force the WebGL2 backend.

Review round (RTX 3080 Ti, 1600x900, device pixel ratio 1, WebGPU, seed PINE42, chase camera). `tools/perf.mjs` now has GPU timestamps (`?gputime=1`), `--static` (a frozen shot, the same picture every frame) and `--sweep` (one run per post step with only that step off: `?off=traa|godrays|ao|motionblur|bloom|exposure|grade|curve|ca|sharpen|grain|camera`, and `?gr=<n>` for the god-ray steps). The run-to-run noise on this PC is about 1 ms (the first run after a pause is slower), so single steps are below what it can resolve. Static frozen shot, High: all post steps on 5.2 to 5.9 ms (170 to 190 fps), all off 4.1 to 4.3 ms: the whole post chain costs about 1 to 1.6 ms. God rays with 24 steps (now High) and with 48 steps (now Ultra) differ by less than 0.3 ms; Ultra is 0.2 ms over High at pixel ratio 1. The autopilot ride, High, median fps in three alternating rounds: main 137, 128, 147; this branch before the review fixes 87, 93, 100; after them 87, 103, 112. The post chain is not the cause of the gap to main. A CPU profile of the ride shows the time in the render call: GPU buffer writes (13.6 %), bone texture writes (5 %, four skinned riders) and matrix updates (7 %), at about 540 draw calls. That is still open.

Measured with the screenshot tool (WebGPU, 1600x900, 10 track positions, branch feat/realism-2): High 421 draw calls and 5.7 M triangles per frame on average (before: 430 and 5.6 M); Medium 395 draw calls and 4.2 M triangles (before: 402 and 4.3 M). The frame rate was at the display limit (160 fps) in both cases.

Round 3 (canopy, scanned tread, litter, action-camera chain, TRAA, god rays), measured with `tools/shots.mjs` (WebGPU, 1600x900, 10 positions): High 430 draw calls and 6.05 M triangles in the chase view (before: 425 and 5.71 M), Medium 397 and 4.43 M (before: 398 and 4.24 M). Uncapped frame times with `tools/perf.mjs` (RTX 3080 Ti, 1600x900, autopilot, seed PINE42, before and after run one after the other): High chase 8.6 and 10.6 ms before, 10.5 and 10.3 ms after; Medium 7.0 ms before, 6.0 ms after; WebGL2 High 12.4 ms before, 17.3 ms after. The GPU was shared with other programs during these runs, so the numbers vary by about 20 % between runs.

## Project layout

| Folder | Content |
| --- | --- |
| `src/track` | Seeded track: spline, height profile, singletrack bench with cut bank, spoil lip and berm walls, dirt and wooden kickers, tabletops, rollers, roots, stones and rock gardens, ruts and braking bumps, checkpoints, trees and rocks, surface queries |
| `src/physics` | Bike physics, tricks, crashes and remounts, checkpoints, tuning numbers per mode (`tuning.ts`), the riding feel rules (`feel.ts`: grip budget, landings, pump, scrub, over-the-bars), rider contact and takedowns (`contact.ts`), start grid |
| `src/race` | Race mode: split points and the speed trap (`course.ts`), ghost recording and playback (`ghost.ts`), personal bests and the hot seat in `localStorage` (`records.ts`), the commentator, and the run itself (`run.ts`: split deltas, tips, crowd) |
| `src/ai` | AI rider controller |
| `src/render` | Renderer and post-processing, splat terrain, trail corridor and track materials, roots, stones, course tape, forest LODs and impostors, undergrowth, grass, light shafts, tyre dust and falling leaves, character rider, helmet and chase cameras, speed lines |
| `src/render` (venue) | `venue.ts` (start gate, finish arena, course dressing), `venueLayout.ts` (fence zones), `venueMaterials.ts` (team colour, matte cloth, flag wind), `crowdPlan.ts` and `crowd.ts` (the crowd) |
| `src/assets` | Asset manifest, loader with progress and retry, procedural textures, sky and models |
| `src/net` | PeerJS session, message protocol, snapshot interpolation |
| `src/input` | Keyboard, gamepad and touch; actions and rebindable bindings (`bindings.ts`) |
| `src/ui` | Menus, lobby, HUD, results, loading screen |
| `src/audio` | Sound files (tyres, freehub, wind, crowd, landing, music) with a WebAudio synth fallback |
| `tools` | Headless balance checks; `tools/assets` asset pipeline |

## Balance check

`npx tsx tools/simcheck.ts 12345 777 4242` races 4 AI riders headless on each seed, first in Race mode (a timed run each, no contact), then in Head-to-head (mass start with contact). It prints the condition, the sections and forks of each seed, the finish times, the average and top speed, the crashes by type, dabs, cased and flat landings, resets, tape hits and penalties, air time, scrubs, style moves or tricks, the line each rider took in each fork, and the AI's jump plans; for Head-to-head also the contacts, bumps, takedowns, shoves and the deepest overlap. After each mode it prints the average time and speed per section kind and the A-line and B-line use and times. Options: `--race` or `--h2h` for one mode, `--nocontact` (Head-to-head without contact), `--dry` or `--damp` (force the condition), `--realism` (flat tyres and arm pump), `--runs N` (N rides per seed with other AI profiles), `--sections` (section times of each rider) and `--ab` (the best AI profile rides every fork on the A-line, then on the B-line, and the tool prints the time the A-line saves). `npx tsx tools/simdebug.ts 12345` prints where long jumps and crashes happen.

Results on seeds 2024, 100, 9001, 12345, 777, 4242 and 1 to 4 (40 AI runs per mode):

| Mode | Finished | Average | Top | Crashes | Cased landings |
| --- | --- | --- | --- | --- | --- |
| Race | 40/40, 2:59 to 3:33 | 44 km/h (42-45) | 66 km/h (max 73) | 0 | 39 |
| Head-to-head | 40/40, 1:52 to 2:16 | 69 km/h (66-74) | 96 km/h (max 107) | 14 (9 takedowns) | 6 |

- A-line against B-line (`--ab`, best AI profile): the A-line saves 2.5 s on average (road gap 2.3 s, chute 2.8 s, drop 2.4 s); 12 of 20 forks are in 1.5 to 3 s, the range is 0.8 to 3.5 s. No crash on either line. A landing before the far edge of the road gap is a case. The four AI profiles case 35 times on the A-line and 39 times on the B-line over the 10 seeds, so the AI clears the gap at its planned speed.
- Damp against dry (`--damp`, `--dry`): the average is 43 against 44 km/h, the mean finish is 1.6 s slower and there are more washouts (4 against 0).
- Realism (`--realism --runs 16`, 640 runs): 640/640 finished, 19 flat tyres (one in 34 runs), the arm pump reaches 0.42 of the meter on average.

`npx tsx src/physics/feel.test.ts` tests the grip budget, the landing rules, pump, scrub, over-the-bars and some Race scenarios on a real track (washout, slide, remount at the crash spot, the 5 s reset penalty, no boost). `npx tsx src/physics/contact.test.ts` and `npx tsx src/net/validate.test.ts` test the contact rules and the network checks (also the split, finish-penalty and hot-seat messages and the host's split check).

Race mode has its own debug hooks: `__downhill.raceState()` (mode, course, split times, ghosts, hot seat, split check counts, the local rider), `speed(k)` (simulation speed-up for the browser checks), `crashLocal()`, `setMode('race' | 'h2h')`, `help(on)` and `pause(on)`.

Rider contact has its own debug hooks: `__downhill.contactState()` (contact counts, hit message counts, the log and the riders), `sideBySide({ id, gap, speed, side })`, `placeBeside(id, gap)`, `place(s, d, speed)`, `placeRider(id, s, d, speed)`, `hold(on, id)`, `wideSpot(s, halfWidth)` and `remoteContact(on)`. `docs/screenshots/contact/` shows the start grid, a bump, a takedown, and a takedown in multiplayer on the screens of the attacker and the victim.

## Debug hooks

`window.__downhill.state()` returns the game phase, renderer backend, FPS, riders and network state. `?autopilot=1` lets the AI ride the local bike. `__downhill.camera({ s, d, h, ls, ld, lh })` fixes the camera at a track position, `__downhill.sideCamera({ right, up, ahead })` follows the local rider from the side, and `__downhill.assetInfo()` lists the loaded model sizes. Call either camera function with `null` to go back to the chase camera. The automated browser checks use these hooks.

### Screenshot tool

`__downhill.shot(s, 'chase' | 'helmet' | 'chest', speed)` puts the local rider 16 m before track position `s` on the autopilot, lets it ride for 1 s, then stops the simulation and hides the HUD. `__downhill.shotPlan(10)` gives 10 seeded random positions, one in each tenth of the course. `tools/shots.mjs` drives the installed Chrome through these hooks and writes a screenshot per position and camera and a contact sheet per camera (`--cams=chase,helmet,chest`; `--params=traa=0` adds URL parameters). Shader and validation errors in the console are listed in `shots.json`. `tools/perf.mjs` runs a solo race on the autopilot with vsync and the frame rate limit off and prints the frame times, draw calls and triangles:

```sh
npm run build && npm run preview
node tools/shots.mjs --out=shots/high --quality=high --size=1600x900   # add --webgl for the WebGL2 backend
node tools/perf.mjs --quality=high --cam=helmet --seconds=20             # add --webgl for the WebGL2 backend
```

