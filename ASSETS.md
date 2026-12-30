# Assets and licences

Everything the game loads, where it came from, and under what terms.

## Generated in this repository

| File           | Built by                         |
| -------------- | -------------------------------- |
| `props.glb`    | `scripts/models/build-props.py`  |
| `rickshaw.glb` | `scripts/models/build-actors.py` |

These are produced headlessly by Blender from the scripts in
`scripts/models/`. Rerun either script to rebuild its outputs. They carry no
third-party rights.

## Third party

| Files            | Source                                                                                                                                                  | Licence                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `bike.glb`       | [mint.gg City Commuter Bicycle](https://mint.gg/free-3d-models/city-commuter-bicycle) — 19,042 triangles, PBR                                           | CC0 1.0                           |
| `vehicles/*.glb` | [mint.gg](https://mint.gg/free-3d-models/collection/cars) — Indian auto-rickshaw, teal city car, beige hatchback, blue electric hatchback, delivery van | CC0 1.0                           |
| `people/*.glb`   | [kayquer/low-poly-characters-rigged-animated](https://github.com/kayquer/low-poly-characters-rigged-animated)                                           | CC0 1.0 Universal (public domain) |

The foliage atlas at `public/textures/foliage.png` is composited by
`scripts/models/build-foliage.py` from [ambientCG LeafSet024](https://ambientcg.com/view?id=LeafSet024),
also CC0: individual photographed leaves, arranged here into sprays. The
arrangement and the bark panel beside it are ours.

Eight of that collection's twenty-four crowd characters, unmodified. Each is
rigged, textured, and carries ten animation clips; the game plays `andar`
(walk). CC0 waives copyright entirely, so no attribution is required and none
is claimed — this table exists so anyone reading the repository can see what
is and is not ours.

## Textures

| File                                | Source                                                                                                                                                                                                                                | Licence |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `public/textures/facade*.jpg`       | composited by `scripts/models/build-facades.py` from ambientCG [Bricks094](https://ambientcg.com/view?id=Bricks094), [Plaster001](https://ambientcg.com/view?id=Plaster001), [Concrete034](https://ambientcg.com/view?id=Concrete034) | CC0 1.0 |
| `public/textures/road*.jpg`         | ambientCG [Asphalt026A](https://ambientcg.com/view?id=Asphalt026A), resized                                                                                                                                                           | CC0 1.0 |
| `public/textures/ground*.jpg`       | ambientCG [Ground054](https://ambientcg.com/view?id=Ground054), resized                                                                                                                                                               | CC0 1.0 |
| `public/hdri/clarens_midday_2k.hdr` | [Poly Haven — Clarens Midday](https://polyhaven.com/a/clarens_midday)                                                                                                                                                                 | CC0 1.0 |
| `public/textures/foliage.png`       | composited by `scripts/models/build-foliage.py` from ambientCG [LeafSet024](https://ambientcg.com/view?id=LeafSet024)                                                                                                                 | CC0 1.0 |

Each surface ships albedo, normal and roughness. Colour alone is what made
the city look flat.

## How a hero asset is made

Reference images of the real thing, an image-to-3D pass to get a shell, then
segmentation to cut the shell into the parts that have to move:

1. **Reference.** Gather photographs of the actual vehicle from several
   angles. Provenance of every image is recorded in the table below before
   anything is generated from it — see the rights note at the end of this
   section, which is not a formality.
2. **Image to 3D.** Feed the images to [Tripo](https://www.tripo3d.ai/) and
   export GLB.
3. **Segment the wheels.** What comes back is one welded shell: a single
   mesh, a single node, nothing that can turn.
   `scripts/models/segment-wheels.py` cuts the wheels off it and leaves them
   as named children of the body, each with its origin on its own hub:

   ```bash
   blender --background --python scripts/models/segment-wheels.py -- \
       --input public/models/vehicles/NAME.glb --dry-run   # measure first
   blender --background --python scripts/models/segment-wheels.py -- \
       --input public/models/vehicles/NAME.glb
   ```

   The hubs are measured, not assumed. A tyre's contact patch sits directly
   below its hub and is exactly as wide as the tyre, which gives the axle's
   position and the cut's width; the tyre's chord at a known height above the
   ground gives the radius. `--wheels 2|3|4` picks the layout, `--dry-run`
   prints every measurement and writes nothing. It is a first pass — open the
   result in Blender before committing it.

   It wants the dense mesh, so run it before step 4 and not after. Measured
   against the one-piece models already here: on `bike.glb` at its full
   19,042 faces the two radii agree to within a percent (0.346 m and
   0.350 m); on the cars, already decimated to 2,000, the four readings of
   one wheel spread from 0.133 m to 0.203 m, which is why the median is what
   gets used and why a spread that wide prints a warning. The auto-rickshaw
   is the known failure: its front wheel is found and its rear pair is not,
   the rear wheels being tucked inside a tall shell that the measurement
   cannot see past.

4. **Decimate.** `scripts/models/decimate-vehicles.py`, for the reasons in
   the section above: a parked car is scenery, and there are 10,798 of them
   inside the streaming radius.

### The node names are the contract

A segmented vehicle exports as a `body` node with wheels parented to it,
named `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr` — or `wheel_f` and
`wheel_r` for a bicycle, `wheel_f`, `wheel_rl`, `wheel_rr` for a rickshaw.
Each wheel's origin is its hub, so spinning one is a rotation about its own
local axle and steering the front pair is a rotation of the same node. No
further rigging, and nothing for the renderer to guess.

Nothing in `src/` reads these names yet. The models in
`public/models/vehicles/` are all still one-piece, which is why no wheel in
the game turns; the script is the half of that fix which belongs to the
asset pipeline.

### Rights, which are the hard part here

Everything else in this file is CC0 by deliberate choice, and that is what
makes a public repository safe to clone. A model generated from reference
images is not automatically in that position:

- The images carry their photographer's rights. Found on a social network is
  not a licence, and a 3D model is a derivative work of what it was
  generated from.
- Tripo's own terms govern what may be done with its outputs, by plan.
- An asset whose provenance cannot be stated belongs nowhere near a public
  repository, however good it looks.

So: use images that are CC0, public domain, or yours; record the source of
each one in the table above alongside everything else; and if neither is
possible for a given vehicle, it does not ship. This is the same standard the
rest of this file already holds to, applied to a newer tool.

## Known gap: hero assets are still primitives

`rickshaw.glb`, `car_0-2` and `tree_0-1` are still generated from Blender
primitives, which the brief rules out for hero assets. They are placeholders
and are flagged here rather than passed off as finished.

The bicycle, the auto-rickshaw and the cars are all sourced CC0 models now.
I was wrong that no CC0 auto-rickshaw existed — mint.gg has several, and an
Indian one at that.

Every vehicle is decimated from about 19,500 triangles to 2,000 by
`scripts/models/decimate-vehicles.py`, and only drawn within 220 m. Both are
necessary, not tidying: there are 10,798 parked vehicles inside the
streaming radius, so at their download weight the street would have cost
210 million triangles against roughly 270,000 for every building, road and
pavement in range put together. Textures are untouched, which is where a
parked car's detail actually lives.

Trees are a deliberate exception. Poly Haven's CC0 trees are 45-65 MB each
even at 1K — unusable in a browser that also streams a city — so the canopy
stays alpha-cut cards built from a CC0 leaf scan, which is the technique the
reference uses too.

## Why not Unreal, MetaHuman or a scanned human

MetaHuman's licence now permits use outside Unreal Engine, but the rigs run
to gigabytes and are built for an offline renderer, not for a browser that
also has to stream a city. Photoreal scanned humans that are free _and_
redistributable in a public repository essentially do not exist; the ones
that look the part carry licences that would follow this repository around.

The compromise is the one above: CC0 characters that are rigged, animated and
varied, and everything else generated from source we control.
