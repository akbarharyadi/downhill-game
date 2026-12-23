# Downhill — real downhill race spec (v2, 2026-12-22)

The game must play like real downhill (DHI) racing. Real DHI is a solo time trial: about 2–4 minutes, about 500 m of drop, about 40–45 km/h average, and wins by fractions of a second. Research sources are in the PR that implements this spec.

## Modes

1. Race (default). A solo timed run from a start hut with a beep start (5 short beeps, 1 long; the clock starts on the long beep). The run has 4–5 split points and one speed trap. You ride against a ghost of your personal best and a ghost of the current leader. Multiplayer: all peers start together, other riders are non-colliding ghosts, split deltas show in green (ahead) or red (behind). The best finisher takes the "hot seat" until someone beats the time.
2. Head-to-head. The current mass start with contact, shoves and takedowns, and boost.
3. Jam (later). Free riding with flips, spins and grabs on jump lines, scored for style.

## Race feel (PR 1 and PR 2)

- No boost in Race. Target average 40–45 km/h, top about 65–70 km/h. Pedalling matters only at low speed (gate, flat parts).
- Crashes do not teleport. The rider tumbles for 1–2.5 s and remounts at the crash point; the clock keeps running (3–6 s lost). Checkpoint reset only when far off course, with a 5 s penalty.
- Grip budget: cornering and braking share one grip limit (dry about 0.9 g, berms more). Slightly over the limit the bike slides and loses speed; far over it the front washes out and you crash.
- Braking: brake before corners and features. Braking on rough ground or in a corner costs grip. A hard front brake on a steep slope with weight forward throws you over the bars.
- Landings: casing (landing short on the flat top or the lip) costs 30–50% speed or crashes; overshooting to flat ground hurts; nose-heavy or rear-heavy landings stagger or crash.
- Pump: pushing down on the back side of rollers and landings gains speed; on the face it loses speed. Scrub: lean the bike at the lip to stay low and fast.
- Dab: a near-crash puts a foot down (0.3–0.6 s lost).
- Style in Race: whips, table-tops and scrubs are style only; they get the crowd and commentator going but give no score.

## Controls

The same actions on every input. Hold means the action lasts while the key is down.

| Action | Keyboard | Gamepad (standard layout) | Touch (stick) | Touch + tilt (gyro) |
|---|---|---|---|---|
| Steer (ground) / lean and whip (air) | A / D or ← / → | Left stick left/right | Left virtual stick | Tilt the phone left/right like a wheel |
| Pedal (hold) | W or ↑ | RT (analog) | Pedal button | Pedal button (right side, large) |
| Brake (hold; longer = harder) | S or ↓ | LT (analog) | Brake button | Brake button (right side, large) |
| Weight back (hold; steep chutes, drops, avoid over-the-bars) | Shift | Left stick down | Left stick down | Tilt the top toward you |
| Weight forward (hold; front grip in flat turns) | F | Left stick up | Left stick up | Tilt the top away from you |
| Pump / preload (hold), hop or pop (release) | Space | A | Pump/Jump button | Pump/Jump button |
| Scrub (at the lip) | Steer + Space held | Left stick side + A held | Stick side + Pump held | Tilt + Pump held |
| Recenter the tilt (also at the start of each run) | - | - | - | Recenter button |
| Tricks: flip, spin, grab (Head-to-head and Jam only) | J / K / L | X / B, or right stick flicks | Trick buttons (Head-to-head and Jam) | Trick buttons (Head-to-head and Jam) |
| Shove left / right (Head-to-head only) | Q / E | LB / RB | Shove button | Shove button |
| Boost (Head-to-head only) | B | Right stick click | Boost button | Boost button |
| Back to the course (5 s penalty in Race) | R | View/Back | Menu | Pause menu |
| Camera: helmet / chest / chase | C | Y | Camera icon | Camera icon |
| Splits and standings | Tab (hold) | D-pad up | Swipe down | Swipe down |
| Ghost on/off | G | D-pad right | Settings | Settings |
| Pause | Esc or P | Start/Menu | Pause icon | Pause icon |
| Controls help | H | D-pad down | Help icon | Help icon |

Rules:
- Never use keys the browser takes (Ctrl+W, Ctrl+T, Alt, F5, F11). Prevent page scroll on Space and arrow keys.
- Players can rebind keys and gamepad buttons in Settings; the game saves the choice in localStorage.
- The Settings screen and the pause menu show the full controls table for the input in use (keyboard, gamepad or touch, detected from the last input).
- The first run in Race shows short contextual prompts once each: "Hold S to brake before the corner", "Hold Space on the back of the roller to pump", "Hold Shift on steep drops", "Steer + Space at the lip to scrub". A setting turns prompts off.
- The loading screen and the start hut show a one-line key reminder.
- Gamepad rumble on landings, hard braking on rough ground, dabs and crashes. A phone vibrates on landings, dabs and crashes where the browser supports it (Android).

## Phone play (touch + tilt)

- Tilt steering: the player holds the phone like a steering wheel. A turn to the right steers right. The top of the phone away from the player shifts the weight forward. The top toward the player shifts the weight back.
- The tilt works in both landscape orientations (screen angle 90 and 270) and in portrait. When the screen turns, the neutral position is set again.
- The neutral position is set at the start of each run (when the run starts and again at GO) and when the player taps Recenter.
- Settings: steering (tilt or touch stick), sensitivity (50% to 200%), dead zone (0 to 12 degrees), invert steering, tilt for weight on or off, invert weight. The sensor value is smoothed (time constant 50 ms) to remove jitter.
- The tilt option shows only when the device has an orientation sensor. A desktop browser does not show it.
- iOS Safari needs a permission. The game asks on the first tap of Start, Host or Join when tilt is on. When the player refuses, the game shows a message and uses the touch stick.
- The sensor works only on HTTPS or on localhost.
- Touch layout with tilt: the right side has Pedal and Brake (large), Pump/Jump, and in Head-to-head the Shove, Boost and trick buttons. The left side is free (a Recenter button and a tilt marker). With the touch stick, the stick is on the left side.
- The touch layer supports many touches at the same time, never zooms or scrolls the page, and keeps the controls inside the safe area of the screen (notch, rounded corners, home bar).
- Mobile quality preset (the default on a phone): a lower render scale that follows the frame rate (about 30 to 60 fps), no ambient occlusion, bloom, motion blur, TRAA or god rays, a 1024 shadow map, fewer trees and less grass, and KTX2 textures one mip level smaller.
- Fullscreen: a "Play fullscreen" button requests fullscreen and locks the screen to landscape where the browser supports it (Android). On a phone in portrait the game shows a "Rotate your phone" hint that the player can dismiss.
- The loading screen of a phone shows the total download size before it starts. The player can choose the Lite set (colour maps only and the simple rider, about 38 MB instead of about 99 MB). The choice is saved.
- `?debug=1` shows an overlay with the fps, the backend, the quality preset, the render scale and the tilt values.

## Presentation

- Start hut, beep countdown, split delta bubble, speed trap readout, hot-seat board in the finish arena.
- Text commentator lines on events ("in the green by 0.8 at split 2", "big moment!", "takes the hot seat").
- Crowd at hard sections and splits with cowbells, air horns and chainless chainsaws.

## Daily, links, assists

### Fast first ride

- A first visit has nothing in the asset store. The game does not wait for the download. It starts on the procedural fallbacks (ground, trees, rock, sky, simple rider and bike). The menu takes input after about 3 s on a 10 Mbit/s link, and the Race can start at once.
- The real files download in the background, four at a time. The order is: ground textures, sounds, bike, rider, trees, sky, scatter models. A small chip at the bottom shows "Downloading 43% · 38 MB / 99 MB".
- Ground textures swap into the materials while the player rides. One surface swaps per frame, and only when the last frame took less than 30 ms. The texture nodes of a surface are registered in its `SurfaceSet` (`surfaceTexture` in `render/materials.ts`), so no material is built again. The fallback uses the texture scale of the manifest, so the mapping does not change at the swap.
- Models, the sky and the sounds do not swap during a run. The models and the sky stay as bytes until a run ends. In the menu, or before the next run, the game decodes them one file at a time, builds the world again and shows "Loading the new models…". The sounds are decoded when the last sound file arrives (`GameAudio.reloadSamples`). This way no frame has to parse a large model file.
- A returning player (the files are stored) loads as before. `?staged=0` forces the old load, `?staged=1` forces the background mode. `window.__boot` (debug) has the boot times: `menu`, `frame1`, `frame2`, `go`.

### Daily challenge

- The daily seed is the hash of the text `DAILY-YYYY-MM-DD` with the UTC date (`race/daily.ts`). Every player on the same UTC date gets the same track. The seed does not depend on the time zone.
- The menu has a "Daily" button. It shows the UTC date, the time to the next daily, the best time of today and the streak.
- The first finished run of a day on the daily seed is the ranked result. It is stored in `localStorage` (`downhill.daily`) with the track generator version of the day (`g`). A day stored by another generator version is ignored: the track of that day is not the same. Later finished runs of that day are practice. They can improve "best today". They never change the ranked result.
- The streak is the number of days in a row with a ranked result. A day that is not finished yet does not break it.
- The results screen says if the run was ranked or practice.

### Challenge links and the result card

- "Challenge a friend" makes a URL with the seed, the mode, the day (for a daily), the track condition, the track generator version, your time, splits, speed trap and your ghost. The data is in the fragment: `#c=<base64url>`. The fragment never goes to a server.
- Format: a gzip container (`CompressionStream`) with a magic number, a JSON header and the ghost samples (17 bytes each), written as base64url. The ghost is sampled every 2nd, 3rd, 4th ... sample until the value is at most 8000 characters. A real 3 min 20 s run needs about 7400 characters (2 samples a second).
- If the ghost is too long for a link, the game saves a `.json` file with the full ghost. The friend opens it with "Open a challenge file" in the menu.
- A link is untrusted input. `decodeChallenge` checks the characters, the length (at most 16000 characters), the size after gzip (at most 600 KB), the magic number and link version (version 2), the generator version, the condition (`dry` or `damp`), every field of the header (type, range), the number of splits, the exact size of the ghost data, every position (inside 50 km) and that the ghost length fits the time. A name loses control characters and markup. Any failure gives a short message: "This challenge link is damaged or not from Downhill." A link or file of version 1, or of another generator version, gets this message: "This challenge is from an older course." A link of a newer version says to reload the game. The game does not run on a bad link.
- A good link shows a banner in the menu: "NAME rode the daily of DATE in 3:12.45". "Race this challenge" loads that seed and that condition. A run on a condition other than the track's own is practice for the friend too: no record is saved, but the ghost and the splits compare. The friend's ghost rides as the target. The split bubble and the Tab panel compare with the friend's splits ("TARGET NAME"). The results screen says who was faster.
- The result card is a 1200 x 630 canvas image: time, splits, speed trap, daily date or seed, rider name, ranked or practice, an assisted mark, and a small map of the course with the split points. "Share result card" shares the image as a file with the Web Share API where the browser supports files. Else it downloads a PNG.

### Assists and difficulty

- Presets: Easy (all four on), Normal (wash-out warning only) and Pro (none). Four toggles change the preset to Custom.
- Brake assist brakes before a corner that is faster than the grip allows. Auto-pump holds pump on the back side of rollers and landings. Steering assist adds a small steer toward the line (the rider's own steering has priority). The wash-out warning rumbles, vibrates and flashes the screen edge when the grip budget is almost used up.
- A run with brake assist, auto-pump or steering assist is an assisted run. The HUD and the results screen show an assist icon. The wash-out warning only informs: it does not mark a run.
- Records are separate. An assisted run saves its own personal best (`downhill.pba.g<gen>.<seed>`, with its ghost and an assist code such as `BPS`). It never replaces the unassisted best. It never takes the hot seat. On the daily it has its own ranked slot, so it never replaces the unassisted ranked result. The assists are fixed when a run starts.
- Defaults: a new player starts on Normal. A player whose saved settings come from before assists existed keeps the old behaviour (every assist off, no warning) until they choose a preset.
- Rooms: a client sends an assist flag with its split and finish messages (protocol version 4). The host passes the flag to the other clients with the split, and puts it in the result rows. An assisted rider never takes the room hot seat. Results and the standings panel (Tab) show the assist icon. The flag is the rider's own word, like the finish time before the host check.
- Auto-pump starts to hold at the same slope where the simulation counts a pump (more than 0.05 rad). It never releases a hold within 2.5 m of a jump lip, so it does not cause a take-off.
- The download starts in the background (the game does not wait) when more than about 10 MB is still missing, so a first visit that ended early does not make the next visit wait.
- The challenge link is the page address without its query string, plus the fragment.
- The colour-blind option changes the split colours to blue (ahead) and orange (behind). The delta text keeps its sign, with a real minus sign.

### Juice

All of these follow the quality level. Mobile and Low have no particles and no fern bend.

| Effect | Ultra / High | Medium | Low / Mobile |
|---|---|---|---|
| Roost (dark loam) on hard braking and in berms, dust on landings | 300 / 200 particles | 110 particles | off |
| Ferns bend away from the rider (vertex offset, `foliagePush`) | on | 80% | off |
| Camera shake and a deep audio thump on a landing harder than 9 m/s | full | 80% | 50% (shake) |

## Tracks worth learning (milestone 2)

Players learn a real course: named sections, lines to choose, and a condition that changes the grip. Research: players complain about procedural sameness and love courses they can learn. Real downhill tracks are made of named sections with A-lines (faster, riskier) and B-lines (slower, safer).

### Sections

- The track is a sequence of sections (`src/track/sections/`): start ramp, fast and open (rollers, tables, kickers), woods tech (dense roots, off-camber turns), rock garden, steep chute, berm series, flat turns, drop, road gap, wooden bridge with a ladder drop, compression, finish jump.
- Each section has a length range, a gradient range, its turns (amplitude and wavelength), a bank factor (1 berms, about 0 flat turns, negative off-camber) and a density of roots and stones. An off-camber turn costs up to 30% of the grip.
- The seed picks 13 to 15 sections. Fast and technical sections take turns. Every track has a fast open part, a berm series, woods tech, a rock garden and at least two A/B forks. The course is 2.15 to 2.55 km. The drop follows the length: the average gradient is 17.2 to 18.5 % (about 370 to 470 m of drop), so a short course is not steeper than a long one and the Race average speed stays at 40 to 45 km/h.
- Generator version: `TRACK_GEN` (`src/track/version.ts`) is the version of the track generator. Every change that makes a seed build another track bumps it. Records (`downhill.pb.g<gen>.<seed>`, `pba`, `hotseat`, the seed list), the ghost (`g`), the daily days and the challenge link carry it. Data of another version is ignored, so an old ghost or time never attaches to a new track. Keys of an older version are removed on the next save. `src/track/determinism.test.ts` holds golden hashes of 10 seeds: a generator change fails there until `TRACK_GEN` goes up.
- Determinism: each part of the generator (plan, names, features, detail, obstacles, condition) has its own Rng stream. Nothing depends on the frame time. A test hashes the sampled track (sections, features, heights in millimetres, positions, obstacles) for 46 seeds twice and in a second process, and checks that Math.sin and Math.cos one ULP off give the same track.
- Names: each section gets a name from an original word list. The HUD shows it for 2.4 s when the rider enters the section. The splits panel shows the section name of each split.

### A-lines and B-lines

- A drop, a chute or a road gap is a fork: the corridor splits into two lanes over 26 m, runs apart for 60 to 110 m, and joins over 26 m.
- A-line: a step-down drop of 2.6 to 3.1 m with a steep landing, a straight chute 4 to 5 m below the B-line, or a kicker over a forest road. B-line: a ride-around that stays higher, swings out three times and is loose (more rolling resistance). The A-line saves about 2.5 s for a good rider. Risks on the A-line: a case at the road gap (a landing before the far edge of the road, in the dip, is a case: the same speed loss and crash rules as a short tabletop landing; a rider at race speed clears it, a slow one cases), a flat landing at the drop, a flat landing or a nose-heavy landing at the drop, over the bars on the chute.
- Each lane has its own surface height. The divider between the lanes is a steep bank with tape on it. A rider who rides into the divider stops at the tape, loses 10% of the speed and is held in the lane. Riding beside a lane counts as off the trail (grass grip and drag).
- A yellow sign at the split shows which side is A and which is B. It stands on the divider, where the divider is at least 2 m wide, never in a lane. Splits, the speed trap and checkpoints are never in a fork, on a bridge or on a road. The crowd at a fork stands outside both lanes, on the A-line side.
- AI riders pick a line per fork from their skill and a taste for risk (a hash, no random draw at run time). Fewer AI riders take the A-line on a damp day or on the chute. They follow the lane, plan their speed with the curvature of the lane, and never aim across the tape.

### Conditions

- Dry or damp. The seed gives the track's own condition (about one track in three is damp). The menu offers "the track's own", dry or damp. The daily always uses the track's own condition. A challenge link carries the condition of the run and loads it.
- Grip factor by surface (times the dry grip): dry loam 1.0, roots 0.9, rock 0.94, wood 0.92, gravel 0.86; damp loam 1.07, roots 0.66, rock 0.74, wood 0.6, gravel 0.88. A wheel within 0.6 m of a root is on roots.
- Rough ground costs speed: rock 1.3 m/s², roots 0.5 m/s², the loose B-line 1.5 m/s² of extra rolling resistance (`SURFACE_ROLLING.loose`).
- The AI plans with the expected grip along its line, keeps more margin on a damp day, and does not brake hard or steer hard on slick ground.
- Look: damp ground is darker, rock, roots and planks have a wet sheen, the sun is weaker and the mist thicker. Dry landings throw dust, damp landings throw wet clumps.
- A run on another condition than the track's own is practice: no personal best, hot seat or daily result is saved. This holds in a room too: a room race on a condition other than the track's own saves nothing on the host or on a client. The lobby condition is for the room only: it does not change the condition setting of the solo menu.
- Rooms: the host chooses the condition. The welcome, lobby and start messages carry it (`cond`, protocol version 5). A client drops a message without a valid condition.

### Realism (flat tyres and arm pump)

- A "Realism" switch in Settings turns on flat tyres and arm pump. It is off by default. With it off (the default), the daily and the ranked results are the same for every player. With it on, a run can only get slower, so records stay fair.
- Flat tyre: a hard hit on a rock at more than 36 km/h, or a landing on rock, can let a tyre go flat (about one run in 20 on a rough track). The rider rides on to the finish on the rim: 26% less grip on a flat front, 20% on a flat rear, 1.6 m/s² more rolling resistance and a lower top speed. A hiss and a clank of the rim play. The HUD shows "FLAT FRONT" or "FLAT REAR".
- Arm pump: a meter that builds on rough ground (more when braking) and recovers on smooth ground. Above 45% it takes up to half of the brake power. The HUD shows the meter. At 75% a message says "Arm pump!".
- Mechanicals use their own Rng stream per rider and run, so they never change the track or the AI choices.

## Later rounds

- Wet condition (mud, standing water), Jam mode, replays, a qualifying and final weekend.
