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

| Action | Keyboard | Gamepad (standard layout) | Touch |
|---|---|---|---|
| Steer (ground) / lean and whip (air) | A / D or ← / → | Left stick left/right | Left virtual stick |
| Pedal (hold) | W or ↑ | RT (analog) | Pedal button |
| Brake (hold; longer = harder) | S or ↓ | LT (analog) | Brake button |
| Weight back (hold; steep chutes, drops, avoid over-the-bars) | Shift | Left stick down | Left stick down |
| Weight forward (hold; front grip in flat turns) | F | Left stick up | Left stick up |
| Pump / preload (hold), hop or pop (release) | Space | A | Pump/Jump button |
| Scrub (at the lip) | Steer + Space held | Left stick side + A held | Stick side + Pump held |
| Tricks: flip, spin, grab (Head-to-head and Jam only) | J / K / L | X / B, or right stick flicks | Trick buttons (Head-to-head and Jam) |
| Shove left / right (Head-to-head only) | Q / E | LB / RB | Shove button |
| Boost (Head-to-head only) | B | Right stick click | Boost button |
| Back to the course (5 s penalty in Race) | R | View/Back | Menu |
| Camera: helmet / chest / chase | C | Y | Camera icon |
| Splits and standings | Tab (hold) | D-pad up | Swipe down |
| Ghost on/off | G | D-pad right | Settings |
| Pause | Esc or P | Start/Menu | Pause icon |
| Controls help | H | D-pad down | Help icon |

Rules:
- Never use keys the browser takes (Ctrl+W, Ctrl+T, Alt, F5, F11). Prevent page scroll on Space and arrow keys.
- Players can rebind keys and gamepad buttons in Settings; the game saves the choice in localStorage.
- The Settings screen and the pause menu show the full controls table for the input in use (keyboard, gamepad or touch, detected from the last input).
- The first run in Race shows short contextual prompts once each: "Hold S to brake before the corner", "Hold Space on the back of the roller to pump", "Hold Shift on steep drops", "Steer + Space at the lip to scrub". A setting turns prompts off.
- The loading screen and the start hut show a one-line key reminder.
- Gamepad rumble on landings, hard braking on rough ground, dabs and crashes.

## Presentation

- Start hut, beep countdown, split delta bubble, speed trap readout, hot-seat board in the finish arena.
- Text commentator lines on events ("in the green by 0.8 at split 2", "big moment!", "takes the hot seat").
- Crowd at hard sections and splits with cowbells, air horns and chainless chainsaws.

## Later rounds

- Section-based track generator (start straight, fast open with rollers and doubles, woods tech with roots and off-camber, rock garden, steep chute, berm series, flat turns, drops and step-downs, road gap, wooden features, compression, finish jump) with A-lines and B-lines, still seeded and deterministic.
- Weather (dry, damp, wet), flat tyres, Jam mode, replays, a qualifying and final weekend.
