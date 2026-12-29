"""
Step 2: the whole shot in plain boxes, to test timing before detail.

    blender --background --python scripts/film/blockout.py

Nothing here is meant to look like anything. Every building is a cuboid and
every vehicle is a slab. The only question this answers is whether the
thirty seconds hold together: does the rickshaw pass when it should, is the
turn readable, does the camera arrive at the front before the ambulance,
does anything collide.

Getting that wrong is cheap now and ruinous after the city is modelled,
which is why the brief puts it before everything else.

The route is the Ahmedabad version of the reference timeline:

  0:00  behind the bike on the riverfront promenade
  0:04  an auto-rickshaw passes on the right
  0:06  a city bus goes by
  0:09  a delivery van overtakes on the left
  0:12  the bike turns right into a pol lane and stops for people crossing
  0:19  side view past the shopfronts, camera swings to the front
  0:24  a second rickshaw passes
  0:28  the bike rides through a water tanker's spray, camera rises

Outputs: renders/blockout/f####.png — eight stills across the timeline.
"""

from __future__ import annotations

import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
HDRI = os.path.join(ROOT, "public", "hdri", "clarens_midday_2k.hdr")
OUT = os.path.join(ROOT, "renders", "blockout")

FPS = 30
SECONDS = 30
FRAMES = FPS * SECONDS
WIDTH, HEIGHT = 1440, 900

#: Stills to render, in seconds. One per beat, plus the opening.
CHECK_AT = (0, 4, 6, 9, 12, 19, 24, 28)

ROAD_WIDTH = 9.0
LANE = ROAD_WIDTH / 4


def at(second: float) -> int:
    return int(second * FPS) + 1


def reset() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = FRAMES
    scene.render.fps = FPS


def box(name, size, location, colour):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    material = bpy.data.materials.new(f"{name}_mat")
    material.use_nodes = True
    material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = colour
    material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.7
    obj.data.materials.append(material)
    return obj


def key(obj, frame: int, location=None, rotation_z=None) -> None:
    if location is not None:
        obj.location = Vector(location)
        obj.keyframe_insert("location", frame=frame)
    if rotation_z is not None:
        obj.rotation_euler.z = rotation_z
        obj.keyframe_insert("rotation_euler", frame=frame)


def linear_keys() -> None:
    """Insert keys with constant speed between them.

    Set as the preference rather than walked afterwards: Blender 5 moved
    f-curves behind the layered Action API, where `action.fcurves` no
    longer exists, and reaching through layers and slots to flip an
    interpolation flag is far more machinery than this needs.
    """
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"


def world_and_ground() -> None:
    world = bpy.data.worlds.new("sky")
    bpy.context.scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    nodes.clear()
    env = nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(HDRI)
    bg = nodes.new("ShaderNodeBackground")
    out = nodes.new("ShaderNodeOutputWorld")
    links.new(env.outputs["Color"], bg.inputs["Color"])
    links.new(bg.outputs["Background"], out.inputs["Surface"])

    box("ground", (400, 400, 0.1), (0, 0, -0.05), (0.07, 0.07, 0.075, 1.0))


def street() -> None:
    """A promenade running north, a pol lane turning east off it.

    Buildings are cuboids of varying height and depth. Their only job is to
    frame the street and give the camera something to pass.
    """
    # The avenue the ride starts on, running +Y.
    box("avenue", (ROAD_WIDTH, 170, 0.04), (0, 60, 0.02), (0.12, 0.12, 0.13, 1.0))
    # The lane it turns into at the junction, running +X.
    box("pol_lane", (90, 5.0, 0.04), (46, 128, 0.02), (0.12, 0.12, 0.13, 1.0))

    for index in range(26):
        y = -12 + index * 7.0
        for side in (-1, 1):
            height = 7 + ((index * 37) % 5) * 3.2
            depth = 7 + ((index * 53) % 3) * 2.0
            box(
                f"block_{side}_{index}",
                (depth, 6.4, height),
                (side * (ROAD_WIDTH / 2 + depth / 2 + 2.2), y, height / 2),
                (0.3 + (index % 3) * 0.08, 0.27, 0.24, 1.0),
            )

    # Shopfronts down the pol lane, closer in and lower.
    for index in range(16):
        x = 12 + index * 5.5
        for side in (-1, 1):
            height = 5 + ((index * 29) % 4) * 2.4
            box(
                f"pol_{side}_{index}",
                (5.0, 5.0, height),
                (x, 128 + side * 5.6, height / 2),
                (0.34, 0.3, 0.26, 1.0),
            )

    # Parked vehicles down both kerbs of the avenue.
    for index in range(22):
        y = -8 + index * 7.4
        for side in (-1, 1):
            box(
                f"parked_{side}_{index}",
                (1.8, 4.2, 1.5),
                (side * (ROAD_WIDTH / 2 - 1.2), y, 0.75),
                (0.2, 0.2, 0.22, 1.0),
            )


def ride():
    """The bike: north up the avenue, right into the lane, stop, go on."""
    bike = box("bike", (0.6, 1.8, 1.7), (0, 0, 0.85), (0.85, 0.55, 0.1, 1.0))

    # Up the avenue at about 6 m/s.
    key(bike, at(0), (0, 0, 0.85), 0.0)
    key(bike, at(11), (0, 118, 0.85), 0.0)
    # Into the turn, nose swinging east.
    key(bike, at(12), (1.2, 125, 0.85), 0.0)
    key(bike, at(13.5), (7.0, 128, 0.85), -math.pi / 2)
    # Stopped for people crossing.
    key(bike, at(15), (11.0, 128, 0.85), -math.pi / 2)
    key(bike, at(19), (11.4, 128, 0.85), -math.pi / 2)
    # Away again, down the lane past the shopfronts.
    key(bike, at(24), (42, 128, 0.85), -math.pi / 2)
    key(bike, at(30), (86, 128, 0.85), -math.pi / 2)

    return bike


def traffic() -> None:
    """Vehicles timed to the beats, each in its own lane."""
    beats = (
        # name,          size,               colour,                   lane x, start y, end y, t0, t1
        ("rickshaw_a", (1.3, 2.6, 1.9), (0.8, 0.75, 0.15, 1.0), LANE, -30, 150, 2.0, 7.0),
        ("bus", (2.5, 11.0, 3.2), (0.6, 0.2, 0.15, 1.0), LANE, -60, 160, 4.0, 10.0),
        ("van", (2.1, 5.6, 2.6), (0.75, 0.75, 0.78, 1.0), -LANE, -40, 170, 7.5, 13.0),
        ("rickshaw_b", (1.3, 2.6, 1.9), (0.8, 0.75, 0.15, 1.0), 0, 150, -20, 22.0, 27.0),
    )
    for name, size, colour, lane_x, y0, y1, t0, t1 in beats:
        vehicle = box(name, size, (lane_x, y0, size[2] / 2), colour)
        key(vehicle, at(t0), (lane_x, y0, size[2] / 2))
        key(vehicle, at(t1), (lane_x, y1, size[2] / 2))

    # The tanker the ride finishes past, parked in the lane with its spray.
    box("tanker", (2.4, 7.0, 3.0), (72, 132.5, 1.5), (0.3, 0.45, 0.6, 1.0))
    box("spray", (3.2, 3.2, 2.2), (72, 129.5, 1.1), (0.8, 0.86, 0.9, 1.0))


def crossing() -> None:
    """People stepping over the lane in front of the stopped bike."""
    for index in range(7):
        walker = box(
            f"walker_{index}",
            (0.5, 0.4, 1.7),
            (14 + index * 0.9, 120, 0.85),
            (0.5, 0.45, 0.5, 1.0),
        )
        # Each sets off in their own time, as people do.
        start = 11.5 + index * 0.45
        key(walker, at(start), (14 + index * 0.9, 121, 0.85))
        key(walker, at(start + 6.0), (14 + index * 0.9, 136, 0.85))


def chase_camera(bike) -> None:
    """Behind the bike, orbiting slowly, rising at the end."""
    camera_data = bpy.data.cameras.new("camera")
    camera_data.lens = 40
    camera = bpy.data.objects.new("camera", camera_data)
    bpy.context.scene.collection.objects.link(camera)
    bpy.context.scene.camera = camera

    # Track the bike so the framing cannot drift off it.
    track = camera.constraints.new("TRACK_TO")
    track.target = bike
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    # Orbit: behind at first, swinging round to the side and then the front.
    path = (
        (0, (0.0, -6.5, 2.6)),
        (9, (-2.6, -6.0, 2.4)),
        (12, (-5.0, -4.0, 2.4)),
        (19, (-6.5, 1.0, 2.2)),
        (22, (-4.0, 6.0, 2.3)),
        (24, (0.5, 7.5, 2.4)),
        (28, (3.0, 6.5, 3.4)),
        (30, (4.0, 5.0, 7.0)),
    )
    for second, offset in path:
        frame = at(second)
        bpy.context.scene.frame_set(frame)
        key(camera, frame, Vector(bike.matrix_world.translation) + Vector(offset))


def setup_render() -> None:
    scene = bpy.context.scene
    for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    scene.render.resolution_x = WIDTH
    scene.render.resolution_y = HEIGHT
    scene.eevee.taa_render_samples = 16
    scene.view_settings.view_transform = "AgX"


def main() -> None:
    reset()
    linear_keys()
    world_and_ground()
    street()
    bike = ride()
    traffic()
    crossing()
    chase_camera(bike)
    setup_render()

    os.makedirs(OUT, exist_ok=True)
    for second in CHECK_AT:
        frame = at(second)
        bpy.context.scene.frame_set(frame)
        bpy.context.scene.render.filepath = os.path.join(OUT, f"f{frame:04d}_{second:02d}s.png")
        bpy.ops.render.render(write_still=True)
        print(f"checked {second:02d}s")


if __name__ == "__main__":
    main()
    sys.exit(0)
