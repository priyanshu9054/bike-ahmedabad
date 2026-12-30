"""
Segment the wheels out of a one-piece vehicle model.

Run with:

    blender --background --python scripts/models/segment-wheels.py -- \
        --input public/models/vehicles/teal-city-car.glb --dry-run

Image-to-3D hands back a single welded shell: one mesh, one node, no moving
parts. Every vehicle in `public/models/vehicles/` arrived that way, which is
why none of their wheels turn. A car that slides down the road on frozen
wheels reads as wrong from two metres away on a bike, and that is exactly the
distance the player sees it from.

This cuts the wheels off the shell and leaves them as named siblings of the
body — `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr` — each with its origin
at its own hub, so a renderer can spin them on their local axis and steer the
front pair without any further rigging.

Nothing here is guessed from a table of typical cars. The hubs are measured
off the geometry: a tyre's contact patch sits directly below its hub, so the
patch gives the axle position, and the width of the tyre at a known height
above the ground gives a chord of the wheel's circle, which gives the radius.
For a circle of radius r resting on the ground, a chord at height h has
half-width x with x^2 = 2rh - h^2, so r = (x^2 + h^2) / 2h.

It is a first pass, not an oracle. Run it with `--dry-run` first: it prints
every hub it found, in metres, and refuses to write anything. Open the result
in Blender before committing it.
"""

from __future__ import annotations

import argparse
import math
import os
import sys

import bpy
from mathutils import Vector

#: Wheels live in the bottom of the model. Geometry above this fraction of
#: the overall height is never considered part of one.
DEFAULT_BAND = 0.55

#: Height above the ground, as a fraction of wheel radius, at which the tyre
#: is measured to recover that radius. Low enough to be tyre and not arch.
CHORD_HEIGHT = 0.08

#: Faces within this multiple of the measured radius are cut away as wheel.
#: Slightly over 1 because a tyre is not a perfect circle and the measurement
#: is taken near the bottom, where it is squarest.
DEFAULT_TOLERANCE = 1.12

#: How far past the measured tyre width the cut reaches along the axle, to
#: catch the rim's dish and the hub cap. A wheel is thin in this direction,
#: and anything much wider is chassis.
DEFAULT_WIDTH_SLACK = 1.4

#: Sanity bounds on radius, as a fraction of the vehicle's length.
MIN_RADIUS_FRACTION = 0.05
MAX_RADIUS_FRACTION = 0.25

#: Which wheels each layout has: (name, front?, side) where side is -1, +1 or
#: 0 for "spans the centreline".
LAYOUTS: dict[int, tuple[tuple[str, bool, int], ...]] = {
    2: (("wheel_f", True, 0), ("wheel_r", False, 0)),
    3: (("wheel_f", True, 0), ("wheel_rl", False, -1), ("wheel_rr", False, 1)),
    4: (
        ("wheel_fl", True, -1),
        ("wheel_fr", True, 1),
        ("wheel_rl", False, -1),
        ("wheel_rr", False, 1),
    ),
}


def script_args() -> argparse.Namespace:
    """Blender hands the script everything after a bare `--`."""
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []

    parser = argparse.ArgumentParser(prog="segment-wheels")
    parser.add_argument("--input", required=True, help="GLB to segment")
    parser.add_argument(
        "--output",
        help="where to write (default: alongside the input, as NAME.segmented.glb)",
    )
    parser.add_argument(
        "--wheels",
        type=int,
        default=4,
        choices=sorted(LAYOUTS),
        help="how many wheels the vehicle has (default: 4)",
    )
    parser.add_argument(
        "--front",
        choices=("+", "-"),
        default="-",
        help=(
            "which end of the long axis is the front. Only changes names, and "
            "only matters for 2- and 3-wheel layouts (default: -)"
        ),
    )
    parser.add_argument(
        "--per-wheel-radius",
        action="store_true",
        help=(
            "keep each wheel's own measured radius instead of the median. Only "
            "for a vehicle whose wheels really do differ"
        ),
    )
    parser.add_argument("--band", type=float, default=DEFAULT_BAND)
    parser.add_argument("--tolerance", type=float, default=DEFAULT_TOLERANCE)
    parser.add_argument("--width-slack", type=float, default=DEFAULT_WIDTH_SLACK)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="measure and report, write nothing",
    )
    return parser.parse_args(argv)


def load(path: str) -> bpy.types.Object:
    """Import `path` and return its geometry as one object with a clean basis."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not meshes:
        raise SystemExit(f"{path}: no mesh in the file")

    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()

    body = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    body.name = "body"
    body.data.name = "body"
    return body


def frame(body: bpy.types.Object) -> tuple[int, int, Vector, Vector]:
    """Work out which axis runs along the vehicle, and its bounding box.

    glTF is Y-up and Blender is Z-up; the importer has already rotated for
    that, so up is Z here. Of the two remaining axes, a road vehicle is
    longer than it is wide, and that is the one we call length.
    """
    coords = [Vector(corner) for corner in body.bound_box]
    low = Vector((min(c[i] for c in coords) for i in range(3)))
    high = Vector((max(c[i] for c in coords) for i in range(3)))

    span = high - low
    length_axis = 0 if span[0] >= span[1] else 1
    width_axis = 1 - length_axis
    return length_axis, width_axis, low, high


def measure_hub(
    verts: list[Vector],
    length_axis: int,
    width_axis: int,
    low: Vector,
    span: Vector,
    side: int,
    front: bool,
    front_sign: int,
    band: float,
) -> tuple[Vector, float, float] | None:
    """Find one wheel's hub, radius and half-width from the vertices around it.

    Returns None when that corner holds nothing that looks like a wheel —
    a three-wheeler asked for four, say.
    """
    length_mid = low[length_axis] + span[length_axis] / 2
    width_mid = low[width_axis] + span[width_axis] / 2
    ground = low[2]

    wanted_end = front_sign if front else -front_sign
    in_cell = []
    for v in verts:
        if v[2] > ground + band * span[2]:
            continue
        if math.copysign(1, v[length_axis] - length_mid) != wanted_end:
            continue
        if side and math.copysign(1, v[width_axis] - width_mid) != side:
            continue
        in_cell.append(v)

    if len(in_cell) < 12:
        return None

    # The contact patch is the lowest slice of the tyre, and it lies directly
    # under the hub, so its centroid gives the axle's position.
    patch = [v for v in in_cell if v[2] <= ground + 0.04 * span[2]]
    if len(patch) < 4:
        return None
    axle_l = sum(v[length_axis] for v in patch) / len(patch)
    axle_w = sum(v[width_axis] for v in patch) / len(patch)

    # Then a chord of the wheel, a little way up the tyre, gives the radius.
    # The 90th percentile rather than the extreme, so one stray sill vertex
    # cannot inflate the whole wheel.
    h = CHORD_HEIGHT * span[2]
    slice_ = [
        abs(v[length_axis] - axle_l)
        for v in in_cell
        if ground + 0.6 * h <= v[2] <= ground + 1.4 * h
    ]
    if len(slice_) < 4:
        return None
    slice_.sort()
    x = slice_[min(len(slice_) - 1, int(0.9 * len(slice_)))]
    if x <= 0:
        return None

    radius = (x * x + h * h) / (2 * h)
    floor = MIN_RADIUS_FRACTION * span[length_axis]
    ceiling = MAX_RADIUS_FRACTION * span[length_axis]
    if not floor <= radius <= ceiling:
        print(f"  radius {radius:.3f} m outside {floor:.3f}-{ceiling:.3f}, clamped")
        radius = min(max(radius, floor), ceiling)

    # The contact patch is as wide as the tyre is, which is the one direction
    # a wheel is thin in and the one the cut has to be bounded along.
    across = sorted(abs(v[width_axis] - axle_w) for v in patch)
    half_width = across[min(len(across) - 1, int(0.9 * len(across)))]
    if half_width <= 0:
        half_width = 0.06 * span[width_axis]

    hub = Vector((0, 0, 0))
    hub[length_axis] = axle_l
    hub[width_axis] = axle_w
    hub[2] = ground + radius
    return hub, radius, half_width


def cut(
    body: bpy.types.Object,
    name: str,
    hub: Vector,
    radius: float,
    half_width: float,
    length_axis: int,
    width_axis: int,
    tolerance: float,
    width_slack: float,
) -> bpy.types.Object | None:
    """Separate the faces inside one wheel's cylinder into their own object."""
    reach = radius * tolerance
    across = half_width * width_slack

    mesh = body.data

    # Edit mode derives its selection from whichever element type is active,
    # and by default that is vertices — so face flags set out here are
    # overwritten by the vertices the importer left selected, and `separate`
    # takes the whole mesh. Switch to face mode and clear all three.
    bpy.context.tool_settings.mesh_select_mode = (False, False, True)
    for vertex in mesh.vertices:
        vertex.select = False
    for edge in mesh.edges:
        edge.select = False
    for polygon in mesh.polygons:
        polygon.select = False

    selected = 0
    for polygon in mesh.polygons:
        centre = polygon.center
        dl = centre[length_axis] - hub[length_axis]
        dz = centre[2] - hub[2]
        if math.hypot(dl, dz) > reach:
            continue
        if abs(centre[width_axis] - hub[width_axis]) > across:
            continue
        polygon.select = True
        selected += 1

    if selected == 0:
        print(f"  {name}: nothing inside the cylinder, skipped")
        return None

    before = set(bpy.data.objects)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="SELECTED")
    bpy.ops.object.mode_set(mode="OBJECT")

    new = [o for o in bpy.data.objects if o not in before]
    if not new:
        print(f"  {name}: separate produced nothing, skipped")
        return None

    wheel = new[0]
    wheel.name = name
    wheel.data.name = name

    # Put the origin on the hub, so a spin is a spin and not an orbit.
    for vertex in wheel.data.vertices:
        vertex.co -= hub
    wheel.location = hub
    print(
        f"  {name}: {len(wheel.data.polygons)} faces, r={radius:.3f} m, "
        f"hub={tuple(round(v, 3) for v in hub)}, body keeps {len(mesh.polygons)}"
    )
    return wheel


def main() -> None:
    args = script_args()
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.normpath(os.path.join(here, "..", ".."))
    source = args.input if os.path.isabs(args.input) else os.path.join(root, args.input)
    if not os.path.exists(source):
        raise SystemExit(f"{source}: no such file")

    body = load(source)
    length_axis, width_axis, low, high = frame(body)
    span = high - low
    front_sign = 1 if args.front == "+" else -1
    verts = [v.co.copy() for v in body.data.vertices]

    axis_name = "XYZ"[length_axis]
    print(f"{os.path.basename(source)}: {len(body.data.polygons)} faces")
    print(
        f"  bounds {tuple(round(v, 3) for v in span)} m, long axis {axis_name}, "
        f"front at {args.front}{axis_name}"
    )

    found = []
    for name, front, side in LAYOUTS[args.wheels]:
        measured = measure_hub(
            verts, length_axis, width_axis, low, span, side, front, front_sign, args.band
        )
        if measured is None:
            print(f"  {name}: no wheel found at that corner")
            continue
        hub, radius, half_width = measured
        found.append((name, hub, radius, half_width))

    if len(found) < args.wheels:
        print(f"  warning: asked for {args.wheels} wheels, measured {len(found)}")

    # A chord measured on a decimated tyre is noisy, and a car's four wheels
    # are the same wheel four times. The median of the measurements is a
    # better estimate of that one radius than any single reading, so unless
    # told otherwise every wheel gets it, and sits on the ground accordingly.
    if found and not args.per_wheel_radius:
        radii = sorted(radius for _, _, radius, _ in found)
        median = radii[len(radii) // 2]
        spread = radii[-1] - radii[0]
        print(f"  measured radii {[round(r, 3) for r in radii]} m, using {median:.3f} m")
        if spread > 0.25 * median:
            print("  warning: radii disagree by more than a quarter; check --dry-run output")
        levelled = []
        for name, hub, _, half_width in found:
            hub = hub.copy()
            hub[2] = low[2] + median
            levelled.append((name, hub, median, half_width))
        found = levelled

    if args.dry_run:
        for name, hub, radius, half_width in found:
            print(
                f"  {name}: r={radius:.3f} m, tyre {2 * half_width:.3f} m wide, "
                f"hub={tuple(round(v, 3) for v in hub)}"
            )
        print("  dry run, nothing written")
        return

    wheels = []
    for name, hub, radius, half_width in found:
        wheel = cut(
            body,
            name,
            hub,
            radius,
            half_width,
            length_axis,
            width_axis,
            args.tolerance,
            args.width_slack,
        )
        if wheel is not None:
            wheels.append(wheel)

    if not wheels:
        raise SystemExit("no wheels separated; re-run with --dry-run and check the hubs")

    # Parent so the body carries the wheels, and the wheels keep their place.
    for wheel in wheels:
        wheel.parent = body
        wheel.matrix_parent_inverse = body.matrix_world.inverted()

    destination = args.output or os.path.join(
        os.path.dirname(source), f"{os.path.splitext(os.path.basename(source))[0]}.segmented.glb"
    )
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=destination,
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_yup=True,
    )
    print(f"wrote {destination}: body + {len(wheels)} wheels")


if __name__ == "__main__":
    main()
