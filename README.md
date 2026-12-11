# Galaxy Colonizer

A game of exploring, colonizing and terraforming a galaxy. Every world is generated from a seed;
every colony is a city whose citizens live their own lives.

This build is stage 1, **build your home world**, through to the first colony:

- **Three levels, one zoom.** The home star system, the home planet from orbit, and its first city.
  Zooming in jumps down a level once the whole of what is below is framed with space around it;
  zooming all the way out jumps back up.
- **A busy city that runs itself.** Every citizen has a home, maybe a job, and needs (food, rest, fun,
  health). They decide for themselves where to go, so the streets fill at rush hour and in the evening.
  How happy they are sets how hard they work, whether people move in, and what taxes bring in.
- **You build.** Roads, homes, shops, offices, services, parks, utilities: pick one and click near a
  road (it snaps into place). Construction takes time. Bulldoze what you don't want.
- **Industry.** Ore, rare elements, fertile land and water lie around the city. Mines, farms and pumps
  extract them; smelters, refineries and works turn them into alloys, fuel, rations, electronics, and
  at the top, habitat modules, life support, atmosphere processors and FTL cores. Trucks carry it all.
- **The home system.** Survey telescopes study the other worlds: gravity, temperature, air. Each one is
  habitable, terraformable, fit only for sealed habitats, or a gas giant (whose moons may do).
- **The first colony.** Build a spaceport (which also sells surplus goods) and a shipyard, gather the
  cargo and forty volunteers, and launch. The colony is a new city of its own: domes until the air can
  be breathed, atmosphere processors if you are terraforming, and supply ships from home to keep it
  going until it can.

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

| | System | Orbit | City |
| --- | --- | --- | --- |
| Scroll | Zoom; into home (or a colony) to go down | Zoom; all the way out for the system | Zoom; all the way out to go up |
| Drag | Turn | Turn the world | Pan (also WASD) |
| Right-drag | | | Turn and tilt |
| Click | A world: its panel | The city flies you down | Place with the selected tool |
| Keys | Enter goes down | Enter flies to the city, Esc goes up | R road, B bulldoze, H happiness, Esc cancels then goes up |

Space pauses, 1/2/3 set the speed. One game day is four minutes at normal speed.

### The zoom jump

Zooming in on the planet jumps into the city only once the **whole** city is on screen, with a
margin of space around it, and fills at least 60% of the screen's shorter side. Zooming out of
the city past its widest view lands back in orbit with the city at 50%, so one more notch in
doesn't bounce straight back; the next one does. The rule lives in `src/ui/framing.ts`.

## How it is built

- `src/sim/`: the simulation. No browser code. Integers only, seeded random streams, a fixed tick (10 a
  second), and every player action is a command in a log, so a seed and a log rebuild any moment.
  - `planet.ts`, `city.ts`, `system.ts`: the home planet, its cities, and the star system.
  - `catalog.ts`: every building and good as plain data. `build.ts`: the player's commands and rules.
  - `traffic.ts`, `needs.ts`, `growth.ts`: citizens on the move, their needs and mood, newcomers, jobs,
    construction, the treasury.
  - `production.ts`: deposits, recipes, cargo. `survey.ts`, `race.ts`: what is out there, and who can
    live there. `colony.ts`: spaceport trade, colony ships, colonies, supply ships, terraforming.
  - `world.ts`: settlements (home and colonies alike), the step, commands, replay, the state hash.
- `src/ui/`: drawing with Three.js; nothing here feeds back into the simulation. `systemView.ts`,
  `planetView.ts`, `cityView.ts` for the three levels; `tools.ts` for building; `bodyPanel.ts` for a
  world's details; `art.ts` for textures painted from the seed; `framing.ts` for the zoom-jump rule.

### Testing hooks

- Any moment by URL: `?seed=1&view=city&tick=850&speed=0` (`view` is `system`, `planet` or `city`,
  `speed` is 0, 1, 2 or 4).
- State from the page: `window.galaxyColonizer` (`world`, `view()`, `tick()`, `hash()`, `issue(command)`,
  `credits()`, `stock()`, `select(world)`, `enterSystem()`, `enterColony(i)`, `setSpeed(n)` and more).
- Every element a test needs has a `data-testid`.
