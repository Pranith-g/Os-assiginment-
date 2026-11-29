# Semaphore Junction

**Live preview:** https://claude.ai/artifact/7jw8asJNrwrrrzjE7Wv2Wi
(hosted on claude.ai and private to the account owner until shared from the page's **Share** menu. A public GitHub Pages deploy is one click away; see [Deploy](#deploy).)

An interactive visual simulator for **OS Problem 12: traffic control at a four-way intersection using semaphores**.
It ports the logic of [`traffic_semaphore.py`](traffic_semaphore.py) to JavaScript and animates it: quadrant semaphores
Q0–Q3, lane semaphores, the traffic-light controller, the deadlock watchdog and the four modes
(**unsafe**, **deadlock**, **ordered**, **signal**), all on the same 22 vehicles.

![Signal mode](ui/docs/signal.png)

| Deadlock detected | All four modes side by side |
|---|---|
| ![Deadlock](ui/docs/deadlock.png) | ![Side by side](ui/docs/side-by-side.png) |

## Run it

Needs Node.js 18 or newer.

```bash
cd ui
```

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. Other commands:

| Command | What it does |
|---|---|
| `npm run build` | Production build in `ui/dist/` (static files, open from any web server) |
| `npm run preview` | Serves the production build on http://localhost:4173 |
| `npm run verify` | Headless check of the JS engine against the Python reference (seed 7, or `npm run verify -- 42`) |
| `npm run build:single` | One self-contained HTML file in `ui/dist-single/semaphore-junction.html` (works offline by double-click, fonts fall back if offline) |

Python: `python traffic_semaphore.py` (same output as before, plus a fairness section at the end). New options:

| Command | What it does |
|---|---|
| `python traffic_semaphore.py --runs 5` | Repeats each mode 5 times and shows the spread of the average wait. Ordered varies between runs because the OS schedules the threads; signal does not. |
| `python traffic_semaphore.py --right-turns 0.25` | About 1 in 4 vehicles turns right instead of left (same arrivals and speeds). Default 0 keeps the textbook all-left case |
| `python traffic_semaphore.py --json out.json` | Also saves the vehicles, results and logs as JSON (for the report or other tools) |
| `python -m unittest discover tests` | 13 tests: identical input to the browser port, race condition, deadlock cycle, safe modes, lights respected, signal fairer than ordered (about 4 s) |

## 60-second demo script

Open the page full-screen. Seed stays at 7.

| Time | Do | Say |
|---|---|---|
| 0:00 | Point at the junction. | "The junction is split into four quadrants. Each one is a binary semaphore. A car from the north needs Q0 then Q1, from the east Q1 then Q2, and so on, so the four paths form a closed chain." |
| 0:08 | Press **1** (Unsafe). | "No semaphores at all. Watch the counter: every red burst is two cars in the same quadrant. That's a race condition, 38 collisions on this input." |
| 0:18 | Press **2** (Deadlock). | "Now each car locks its first quadrant, then asks for the second. All four lock one each at t = 0 and wait for the next: N0 → E6 → S11 → W17 → N0. The arrows close into a circle and the watchdog finds the cycle in the wait-for graph after one second." |
| 0:30 | Open **How it works**, hover **Circular wait**. | "These are the four Coffman conditions. Hovering highlights them on the junction. All four hold, so we have deadlock." Close the drawer (Esc). |
| 0:38 | Press **3** (Ordered), speed **3x**. | "Fix: always lock the lower-numbered quadrant first. That breaks circular wait, so no deadlock, but north and west both start with Q0. The glowing cars have waited 30–45 seconds. Safe, but not fair." |
| 0:48 | Press **4** (Signal). | "The main solution adds a traffic-light controller: green, yellow, all-red clearance, and first-come-first-served in each lane. Zero collisions, no deadlock, and waiting is shared." |
| 0:55 | Press **G**, then scroll to the comparison. | "Same 22 vehicles, four strategies. Only ordered and signal finish safely, and signal has the lower average wait: 18.4 s against 20.7 s." |

**Teacher mode** (the button in the header, or **T**) does the pausing for you: it stops at the first collision,
at the deadlock, at the first East-West green and at the first starving car in ordered mode, with a caption of what to say.

Keyboard: `Space` play/pause, `→` step to the next event, `R` restart, `1`–`4` mode, `G` side by side, `D` 3D view, `H` how it works, `T` teacher mode.
URL parameters also work for demos: `?mode=deadlock&view=grid&seed=7&speed=2&teacher=1` (`view` can be `single`, `grid` or `3d`).

## Right turns (Left only / Mixed)

The **Turns** switch next to the seed (or `?turns=mixed`) mixes in right turns. A right turn also crosses two quadrants, but the other way round the chain: N right uses Q0 → Q3, E right Q1 → Q0, S right Q2 → Q1, W right Q3 → Q2. The turn of each car comes from a separate random stream (`random.Random(seed * 7919 + 1)`), so arrivals and speeds are identical to the left-only run, and the browser and `traffic_semaphore.py --right-turns 0.25` pick exactly the same cars (checked for seeds 7, 42 and 999999). Seed 7 mixed: unsafe 39 collisions, deadlock still detected, signal 22/22 with 23.2 s average wait, the same in both. Left only stays the default so the deadlock demo and report numbers are unchanged. Cars blink their indicator on the side they turn to.

## 3D view, timeline and fairness

![3D deadlock](ui/docs/3d-deadlock.png)

- **3D full screen**: click or drag the 3D scene and it grows smoothly to fill the window. Click empty space, press Esc or the × button, or leave it alone for 10 seconds, and it shrinks back into the page. Hover a car for a card (direction, turn, state, wait, quadrants held), and click a car to ride along behind it. The scene has a night sky with stars, lit office windows, glow on lamps, signals and brake lights, a fly-in when the 3D view opens, smooth camera moves between presets, a shockwave and short shake on every collision, and a red ring spinning over a deadlock.
- **3D view** (the **3D** button or **D**): the same simulation in an orbitable 3D city. A held quadrant raises a translucent "lock wall" (amber when held, red for collision or deadlock), so mutual exclusion reads as a physical barrier. Wait-for arrows arc above the walls, and in deadlock they close into a ring. Camera presets: Orbit, Top, Street (driver's view from the north approach), Follow car (a chase camera that rides behind the next car through the junction) and Auto-rotate. Cars have spinning wheels, blinking left indicators, headlight beams and brake lights, and dip when they brake; street lamps light the roads. Three.js is loaded only when the 3D view is opened, so the 2D page stays small. If WebGL is off, it falls back to 2D.
- **Semaphore timeline**: a Gantt chart under the controls with one row per quadrant and one bar per car that held it. An outlined bar means "held while still waiting for the second quadrant" (hold and wait). A solid bar means crossing. In unsafe mode the overlaps are red (each one is a collision), in deadlock the four bars are stuck forever, ordered shows the long Q0 holds that starve N and W, and signal sits under a strip of light phases. Click or drag to jump to any moment (arrow keys work too).
- **Vehicles**: a live roster under the timeline with every car by approach, its turn arrow and its state (dashed = not arrived yet, amber counter = waiting or holding, green "go" = crossing, its final wait once crossed, red = stuck in the deadlock). In 3D, clicking a car here rides along with it. The event log grows to fill the right column, so both columns always end on the same line.
- **Fairness**: Jain's fairness index of the per-direction average waits (1.00 = every direction waits the same). Signal 0.93 against ordered 0.73 on seed 7, which turns "signal is fairer" from a claim into a number. Shown in the comparison and printed by both the Python program and `npm run verify`.

![Timeline](ui/docs/timeline.png)

## What I built

- **Simulation engine** (`ui/src/engine/`), separate from rendering.
  - `random.js`: a Python-compatible Mersenne Twister, so `make_vehicles(seed)` gives exactly the same vehicles as Python (checked for seeds 7, 1, 42, 123456789).
  - `sim.js`: a deterministic discrete-event port of the `Intersection` class. Each Python thread (vehicle, controller, watchdog) is a generator process; `Semaphore.acquire/release`, `Condition.wait_for` and `sleep` become scheduler commands. Every constant (6/5/6/5 vehicles, 20–40 km/h, 20 m, green 10 s, yellow 3 s, all-red 2 s, 0.5 s hold, 1 s watchdog period) is copied from the Python file, and the log lines use the same text.
- **Renderer** (`ui/src/render/`): a 60 fps canvas with cars that accelerate and brake (brake lights included), quadrant semaphores (free = green, held = amber with the vehicle id, contested = pulsing, red for collision or deadlock), animated wait-for arrows, traffic lights with glow and countdown rings, collision bursts, and long-wait halos.
- **UI** (`ui/src/ui/`, `ui/src/main.js`): mode switcher, play/pause/step/restart, speed 0.5x–4x, seed input, single or side-by-side view, live metrics with count-up animation, semaphore table (value, holder, waiting queue), a filterable terminal-style log (ARRIVE, HOLD, CROSSED, SIGNAL, COLLISION, DEADLOCK), the comparison charts with a table view, the "How it works" drawer and Teacher mode.
- Responsive from phone to wide desktop, keyboard accessible with visible focus, respects `prefers-reduced-motion`.

## Verification (seed 7)

`npm run verify` runs all four modes headless:

```
Mode        Crossed  Collisions  Deadlock  AvgWait  MaxWait  Veh/min  Fairness
unsafe        22/22          38        no     0.0s     0.0s     86.7      1.00
deadlock       0/22           0       YES     0.0s     0.0s      0.0      1.00
ordered       22/22           0        no    20.7s    46.2s     22.8      0.73
signal        22/22           0        no    18.4s    48.7s     20.8      0.93
PASS  unsafe has collisions
PASS  deadlock mode deadlocks
PASS  ordered completes all vehicles safely
PASS  signal completes all vehicles safely
PASS  signal has lower average wait than ordered
PASS  signal shares waiting more fairly than ordered (Jain index)
PASS  timeline trace: no two holds of one quadrant overlap in safe modes
```
(Unsafe and deadlock show 1.00 only because nobody waited; the comparison labels them "no waits" and "deadlock".)

`.github/workflows/test.yml` runs the Python tests, `npm run verify` and the build on every push and pull request.

The Python program on the same seed gives unsafe 38 collisions, deadlock detected at t = 1.0 s with the same cycle
text, ordered 22/22 with about 25 s average wait, and signal 22/22 with 18.4 s average wait. Unsafe, deadlock and signal
match. Ordered differs by a few seconds because in Python the order in which waiting threads win a semaphore depends on
OS thread scheduling, so it also varies between Python runs. I also played every mode in the browser at 4x and the live
runs end on exactly the headless numbers. Checks also pass for seeds 1, 42, 99 and 2024.

## Choices I made

- **Stack:** Vite + plain JavaScript modules, no framework. Canvas does the heavy drawing and the panels are simple DOM, so React would only add weight. Dependencies: Vite (dev only) and Three.js (3D view only, loaded on demand).
- **3D reuses the 2D motion.** The 3D renderer runs an off-screen 2D renderer for car kinematics and only places meshes, so both views always agree.
- **Deterministic time instead of threads.** The browser has no threads with blocking semaphores, so I turned each thread into a generator on a discrete-event scheduler. This gives the same behaviour as the Python program, but every run with the same seed is identical, which makes the demo repeatable.
- **Which waiter wins a semaphore.** Python waiters call `acquire(timeout=0.05 s)`, which with `SCALE = 0.025` re-queues them every 2 simulated seconds. The engine reproduces that rule. One addition: cars in the same lane are physically in a queue, so in ordered mode only the front car of each lane can win (Python can, rarely, let a later car in the same lane overtake).
- **Geometry.** Each car takes the path the docstring describes (N: Q0→Q1, E: Q1→Q2, S: Q2→Q3, W: Q3→Q0) as a left turn, with inbound and outbound lanes on one side of each road and a hatched median on the other side. That is the only layout where every path stays inside its two quadrants, and it makes the deadlock look like real gridlock: each stuck car blocks the next car's path.
- **Timing on screen.** 1 simulated second = 0.5 s real time at 1x. Cars drive in for 4 simulated seconds before t = 0 so the first cars reach the stop line on time.
- **After deadlock.** Python's watchdog aborts the run. The four stuck cars stay frozen in their quadrants (dimmed cars behind them never get in), the banner shows the cycle, and the run counts as 0/22.
- **Design clean-up ("de-AI" pass).** I went through a common checklist of signs that a site was AI-generated and removed the ones this UI had: the purple-to-blue gradients (buttons, progress bar), the gradient title text, the small label above the headline, the glowing background blobs and dot grid, the glass blur on every panel, the boxed icon tiles in the mode tabs, the coloured left border on the teacher card, the Inter + Space Grotesk font pair, the speckle texture on the road, and charts that only drew once scrolled into view (they are now complete at rest and animate only on replay or at the end of a run). Faint text was raised from 3.3:1 to 5.4:1 contrast, and card padding and gaps now follow one spacing scale (4/8/12/16/24/32 px). The font is now Overpass, an open-source version of the US road-sign typeface, which suits a traffic junction. The checklist's other items (emojis, shadcn, Lucide, serif italics, em dashes, cursor effects, hover fades) weren't in the UI.
- **Colours.** Cyan/green for free and go, amber for held, red only for collisions and deadlock. The comparison charts use one colour per mode, checked with a colour-vision-deficiency palette validator, and every bar is labelled with the mode name so colour is never the only cue.
- **Max wait.** In this engine signal's maximum wait (48.7 s) is slightly above ordered's (46.2 s), while its average wait is lower. The charts show the numbers as they come out rather than tuning anything.

## Deploy

- **Hosted preview (done):** https://claude.ai/artifact/7jw8asJNrwrrrzjE7Wv2Wi. It is a single-file build of the same app. It is private until you share it from its Share menu.
- **GitHub Pages (not enabled yet):** I couldn't switch on Pages from the cloud session, so I added the workflow `.github/workflows/pages.yml`. To publish: Settings → Pages → Source: **GitHub Actions**, then Actions → "Deploy UI to GitHub Pages" → **Run workflow**. It runs `npm run verify`, builds `ui/` and deploys it. The workflow file has to be on the default branch to show up in the Actions tab, so merge `ui-build` first.
- **Any static host** (Netlify drop, Vercel, Cloudflare Pages): upload `ui/dist/` after `npm run build`. The build uses relative paths, so it works in a sub-folder.

## Repository layout

```
traffic_semaphore.py        Python reference implementation (+ fairness, --runs, --json)
tests/                      Python unit tests
ui/
  index.html                page shell, fonts, SVG icons
  src/engine/               random.js, constants.js, vehicles.js, sim.js  (no DOM)
  src/render/               geometry.js, renderer.js (canvas), renderer3d.js (Three.js)
  src/ui/                   log, metrics count-up, comparison charts, timeline, drawer and teacher texts
  src/main.js               app state, animation loop, controls
  scripts/verify.mjs        headless check against the Python reference
  scripts/single-file.mjs   single-file build for hosting
  PLAN.md                   build plan and design tokens
  docs/                     screenshots
```
