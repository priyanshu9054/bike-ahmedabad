"""
Decimate the downloaded vehicles to a weight a street can afford.

Run with:

    blender --background --python scripts/models/decimate-vehicles.py

The sourced vehicles are about 19,500 triangles each, which is a sensible
weight for one hero car and a disastrous one for a city. There are 10,798
parked vehicles inside the streaming radius: drawn as supplied that is 210
million triangles, against roughly 270,000 for every building, road and
pavement put together.

A parked car is scenery. It is seen from a bike, from a few metres away at
most, and never opened or driven. Two thousand triangles carries its
silhouette, its wheels and its glass perfectly well, and the textures —
which is where the detail actually lives — are untouched.

This rewrites the files in place, so it is safe to re-run after a download.
"""

from __future__ import annotations

import glob
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
VEHICLES = os.path.join(HERE, "..", "..", "public", "models", "vehicles")

#: Triangles to keep per vehicle.
TARGET_TRIS = 2000


def decimate(path: str) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    before = sum(len(o.data.loop_triangles) for o in meshes if o.data.loop_triangles) or sum(
        len(o.data.polygons) for o in meshes
    )

    for obj in meshes:
        obj.data.calc_loop_triangles()
        tris = len(obj.data.loop_triangles)
        if tris <= TARGET_TRIS:
            continue

        modifier = obj.modifiers.new(name="decimate", type="DECIMATE")
        modifier.ratio = TARGET_TRIS / tris
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)

    after = 0
    for obj in meshes:
        obj.data.calc_loop_triangles()
        after += len(obj.data.loop_triangles)

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
    )
    print(f"{os.path.basename(path)}: {before} -> {after} triangles")


def main() -> None:
    for path in sorted(glob.glob(os.path.join(VEHICLES, "*.glb"))):
        decimate(path)


if __name__ == "__main__":
    main()
    sys.exit(0)
