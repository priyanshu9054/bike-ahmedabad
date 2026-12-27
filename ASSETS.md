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

| Files          | Source                                                                                                        | Licence                           |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `bike.glb`     | [mint.gg City Commuter Bicycle](https://mint.gg/free-3d-models/city-commuter-bicycle) — 19,042 triangles, PBR | CC0 1.0                           |
| `people/*.glb` | [kayquer/low-poly-characters-rigged-animated](https://github.com/kayquer/low-poly-characters-rigged-animated) | CC0 1.0 Universal (public domain) |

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

| File                          | Source                                                                                                                                                                                                                                | Licence |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `public/textures/facade*.jpg` | composited by `scripts/models/build-facades.py` from ambientCG [Bricks094](https://ambientcg.com/view?id=Bricks094), [Plaster001](https://ambientcg.com/view?id=Plaster001), [Concrete034](https://ambientcg.com/view?id=Concrete034) | CC0 1.0 |
| `public/textures/road*.jpg`   | ambientCG [Asphalt026A](https://ambientcg.com/view?id=Asphalt026A), resized                                                                                                                                                           | CC0 1.0 |
| `public/textures/ground*.jpg` | ambientCG [Ground054](https://ambientcg.com/view?id=Ground054), resized                                                                                                                                                               | CC0 1.0 |
| `public/textures/foliage.png` | composited by `scripts/models/build-foliage.py` from ambientCG [LeafSet024](https://ambientcg.com/view?id=LeafSet024)                                                                                                                 | CC0 1.0 |

Each surface ships albedo, normal and roughness. Colour alone is what made
the city look flat.

## Known gap: hero assets are still primitives

`rickshaw.glb`, `car_0-2` and `tree_0-1` are still generated from Blender
primitives, which the brief rules out for hero assets. They are placeholders
and are flagged here rather than passed off as finished.

The player's bicycle is no longer among them: it is a CC0 scan-quality model
with a CC0 character seated on it. What remains unsolved is the
auto-rickshaw, for which no CC0 model appears to exist, and the cars.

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
