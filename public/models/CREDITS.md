# Model provenance

Everything the game loads from this directory, and where it came from.

## Generated in this repository

| File           | Built by                         |
| -------------- | -------------------------------- |
| `props.glb`    | `scripts/models/build-props.py`  |
| `rickshaw.glb` | `scripts/models/build-actors.py` |
| `rider.glb`    | `scripts/models/build-actors.py` |

These are produced headlessly by Blender from the scripts in
`scripts/models/`. Rerun either script to rebuild its outputs. They carry no
third-party rights.

## Third party

| Files          | Source                                                                                                        | Licence                           |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------- |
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

## Why not Unreal, MetaHuman or a scanned human

MetaHuman's licence now permits use outside Unreal Engine, but the rigs run
to gigabytes and are built for an offline renderer, not for a browser that
also has to stream a city. Photoreal scanned humans that are free _and_
redistributable in a public repository essentially do not exist; the ones
that look the part carry licences that would follow this repository around.

The compromise is the one above: CC0 characters that are rigged, animated and
varied, and everything else generated from source we control.
