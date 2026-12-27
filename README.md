# bike-ahmedabad

Ride a bike through Ahmedabad — real OpenStreetMap geometry, rendered in the
browser with three.js. Drop onto the Sabarmati riverfront and ride anywhere: the
pols of the walled city, Kankaria, Law Garden, out west past IIM.

Inspired by [bikenyc](https://bikenyc.netlify.app/), rebuilt for the city I live
in.

## Controls

| Key       | Action                                             |
| --------- | -------------------------------------------------- |
| `W` / `↑` | pedal                                              |
| `S` / `↓` | brake                                              |
| `A` / `D` | steer                                              |
| `Space`   | hop — clears a kerb if you time it                 |
| `Shift`   | wheelie, once you have some speed                  |
| `V`       | swap between the chase camera and the rider's eyes |

On a phone: hold the right half of the screen to pedal, the left half to
steer. A second finger lifts the front wheel.

## Running it

```bash
npm install
npm run dev
```

The city data is checked in under `public/city/`, so there is nothing to fetch
to get riding. To refresh it from OpenStreetMap, or to cover a different
bounding box — both bounds and spawn live in `src/config/city.ts` — run:

```bash
npm run city:fetch   # pulls Ahmedabad from the Overpass API, ~1-2 minutes
```

```bash
npm run check        # format, lint, typecheck, test
npm run build        # production bundle into dist/
npm run preview      # serve the production build
```

## How it works

The city is too big to hand to the GPU at once, so it is cut up at build time
and streamed at run time.

**Build time** — `scripts/fetch-city-data.ts` queries Overpass for buildings,
roads and water inside the bounds, projects everything onto a local tangent
plane (metres east as `+x`, metres north as `-z`), and writes one `.bin` per
500 m tile. The format is deliberately small: a 16-byte header, then features as
`i16` decimetre offsets from the tile's south-west corner. Rivers and lakes skip
the grid entirely — the Sabarmati is a single 7 km polygon — and ship as one
`water.json`.

**Run time** — `CityStreamer` keeps the tiles within 1.1 km of the rider loaded
and drops the rest. Each tile's bytes go to one of four workers, which decode it
and build the building and road geometry off the main thread, then hand back
transferable buffers. The horizon is sold rather than built: a gradient dome,
fog that closes before the tile edge, and a ground plane that follows the
camera.

The bike is a kinematic bicycle model on a fixed 120 Hz timestep, with lean
derived from yaw rate and speed. Movement resolves one axis at a time, so
clipping a wall slides you along it instead of stopping you dead — which is what
keeps the narrow lanes of the old city ridable.

## Layout

```
scripts/fetch-city-data.ts   Overpass → tiles (build time)
src/config/city.ts           bounds, spawn, landmarks, height defaults
src/world/                   projection, tile format, geometry, streaming
src/workers/                 tile decode + geometry build, off the main thread
src/bike/                    physics and the rider mesh
src/camera/                  fly-in and chase rig
src/core/                    renderer, input, game loop
src/ui/                      intro card and HUD
```

## Models

Street actors live in `public/models`. The vehicles and the rider are
generated headlessly by Blender from `scripts/models/`:

```bash
blender --background --python scripts/models/build-actors.py
blender --background --python scripts/models/build-props.py
```

The pedestrians are CC0 characters from
[kayquer/low-poly-characters-rigged-animated](https://github.com/kayquer/low-poly-characters-rigged-animated),
rigged and animated. `ASSETS.md` records what came from where, and under what licence.

Any model is optional. A missing file logs a warning and the game falls back
to the low-poly stand-in in `props.glb`, so the city is always ridable.

## Licence

MIT. Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright)
contributors, available under the Open Database License. Bundled models are
covered by `ASSETS.md`.
