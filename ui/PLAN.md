# Build plan – Semaphore Junction

## Goal
A showpiece, fully client-side simulator for Problem 12 (traffic control at a four-way
intersection using semaphores). It reproduces `../traffic_semaphore.py` faithfully and
makes each OS concept visible.

## Architecture
```
ui/
  index.html              shell, fonts, SVG icon sprite
  src/engine/random.js    Python-compatible Mersenne Twister (random.Random(seed).uniform)
  src/engine/constants.js every constant copied from traffic_semaphore.py
  src/engine/vehicles.js  make_vehicles(seed) – identical vehicle table to Python
  src/engine/sim.js       deterministic discrete-event port of Intersection:
                          vehicle threads -> generator processes, Semaphore(1) -> P/V
                          with waiter queues, Condition.wait_for -> predicate waits,
                          controller() + watchdog() as processes
  src/render/geometry.js  lane paths through Q0..Q3 (arc-length parametrised)
  src/render/renderer.js  60 fps canvas renderer (cars with accel/brake, quadrant
                          semaphores, wait-for arrows, lights, collisions, highlights)
  src/ui/*.js             controls, log terminal, metrics, comparison charts,
                          side-by-side view, "How it works" drawer, Teacher mode
  scripts/verify.mjs      headless check against the Python reference (seed 7)
```
The engine knows nothing about drawing; the renderer only reads engine state.

## Design tokens
| token | value | use |
|---|---|---|
| --bg-0 | #05070d | page background |
| --bg-1 | #0a0f1c | panels base |
| --glass | #0d1322 | solid panel surface |
| --stroke | #1c2740 | borders |
| --text | #e7ecf7 | primary text |
| --text-dim | #9aa6c2 | secondary text (7.6:1) |
| --cyan | #38e1ff | safe / free semaphore |
| --amber | #ffb547 | held semaphore |
| --red | #ff4d6d | danger only (collision, deadlock) |
| --green | #3cf2a0 | go / green light |
| --hl | #f2f5ff | drawer highlight |
| radius | 18px cards, 12px controls, 999px pills |
| fonts | Overpass (display and text, road-sign style), JetBrains Mono (log, numbers) |
| spacing | 4 / 8 / 12 / 16 / 24 / 32 px |
| motion | spring cubic-bezier(.2,.9,.25,1.15); ease cubic-bezier(.22,1,.36,1); 160–600 ms |

## Steps
1. Engine port + verification script (numbers vs Python).
2. Geometry + renderer.
3. Panels: controls, log, metrics, comparison, side-by-side, drawer, teacher mode.
4. Screenshots at desktop / tablet / phone with Playwright, fix issues.
5. README with run instructions + 60-second demo script, build, deploy preview.
