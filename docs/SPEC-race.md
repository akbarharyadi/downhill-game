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

## Later rounds

- Section-based track generator (start straight, fast open with rollers and doubles, woods tech with roots and off-camber, rock garden, steep chute, berm series, flat turns, drops and step-downs, road gap, wooden features, compression, finish jump) with A-lines and B-lines, still seeded and deterministic.
- Weather (dry, damp, wet), flat tyres, Jam mode, replays, a qualifying and final weekend.
