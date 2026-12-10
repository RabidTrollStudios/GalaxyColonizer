# Galaxy Colonizer

A game of exploring, colonizing and terraforming a galaxy. Every world is generated from a seed;
every colony is a city whose citizens live their own lives.

This build is the start of stage 1, **build your home world**: a seeded home planet seen from
orbit, and its first city, busy with commuters, deliveries, shoppers and lunch crowds. You zoom
from space straight down into the city and back out again.

## Run

```
npm install
npm run dev        # http://localhost:5178
```

Other commands:

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests (Vitest): simulation, generation, the zoom-jump rule |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Typecheck and production build into `dist/` |
| `npm run test:e2e` | Browser tests (Playwright, port 5176) |
| `npm run test:e2e:update` | Make or refresh screenshot baselines for this platform |

Baselines are kept per platform (`tests/e2e/__screenshots__/<platform>/`) and are not checked in:
make them with `npm run test:e2e:update` the first time. Stop any `npm run dev` for this project
before running browser tests: Vite allows one dev server per project.

## Controls

| | Orbit | City |
| --- | --- | --- |
| Scroll | Zoom (toward the cursor) | Zoom; all the way out returns to orbit |
| Drag | Turn the world | Pan |
| Right-drag (or Shift-drag) | | Turn and tilt |
| Click | The city or its marker flies down | |
| Hover | | Names a building |
| Keys | Enter flies to the city | Esc returns to orbit |

Space pauses, 1/2/3 set the speed. One game day is four minutes at normal speed.

### The zoom jump

Zooming in on the planet jumps into the city only once the **whole** city is on screen, with a
margin of space around it, and fills at least 60% of the screen's shorter side. Zooming out of
the city past its widest view lands back in orbit with the city at 50%, so one more notch in
doesn't bounce straight back; the next one does. The rule lives in `src/ui/framing.ts`.

## How it is built

- `src/sim/`: the simulation. No browser code. Integers only, seeded random streams, a fixed
  tick (10 per second), so a seed and a tick always give the same world.
  - `planet.ts`: the home planet (elevation, moisture, biomes, sea level) and the city site.
  - `city.ts`: the starting city: coastline, street grid, zoned buildings, residents and jobs.
  - `traffic.ts`: citizens commuting, running errands and walking to lunch; delivery trucks.
  - `world.ts`: ties them together; `worldHash` fingerprints the state.
- `src/ui/`: drawing with Three.js. Nothing here feeds back into the simulation.
  - `planetView.ts`: the globe, clouds, atmosphere, stars, and the sharper close-up region and
    city patch where you land.
  - `cityView.ts`: buildings (windows light up by time of day), trees, lamps, cars, walkers,
    factory smoke, day and night lighting, and the city camera.
  - `art.ts`: textures painted from the seed. `framing.ts`: the zoom-jump rule.
  - `main.ts`: the loop, input, HUD and the two views.

### Testing hooks

- Any moment by URL: `?seed=1&view=city&tick=850&speed=0` (`view` is `planet` or `city`,
  `speed` is 0, 1, 2 or 4).
- State from the page: `window.galaxyColonizer` (`view()`, `tick()`, `hash()`, `census()`,
  `framing()`, `flyToCity()`, `hoverCity(fill)`, `leaveCity()`, `setSpeed(n)`).
- Every element a test needs has a `data-testid`.
