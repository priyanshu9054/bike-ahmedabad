"""
Step 1 of the cinematic: the hero rig on its own.

    blender --background --python scripts/film/hero.py

The brief says build the hero, render it from four sides, and fix it before
touching the city. This is that step. Nothing here is the film — it is a
turntable of the one object the camera will be pointed at for thirty
seconds, lit the way the film will light it, so faults are found now rather
than at frame 600.

The hero is the bicycle the game already ships with one of the game's
characters seated on it, so the film and the game cannot drift apart. The
sky is a CC0 Poly Haven HDRI; see ASSETS.md.

Outputs: renders/hero/{front,side,rear,cabin}.png
"""

from __future__ import annotations

import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
MODELS = os.path.join(ROOT, "public", "models")
HDRI = os.path.join(ROOT, "public", "hdri", "clarens_midday_2k.hdr")
OUT = os.path.join(ROOT, "renders", "hero")

#: Frame size for the film, and so for these checks.
WIDTH, HEIGHT = 1440, 900

#: Where the seated rider sits on the bicycle. Matches `src/bike/rider.ts`,
#: so what the film shows is what the game shows.
SADDLE_HEIGHT_M = 0.46
SADDLE_SETBACK_M = 0.14

#: The character to seat. Any of the eight would do.
RIDER = "people/crowd_spectator_man_blue_tshirt"


def reset() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def world_sky() -> None:
    """Sky HDRI, which is the only light in these checks."""
    world = bpy.data.worlds.new("sky")
    bpy.context.scene.world = world
    world.use_nodes = True

    nodes = world.node_tree.nodes
    links = world.node_tree.links
    nodes.clear()

    env = nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(HDRI)
    background = nodes.new("ShaderNodeBackground")
    output = nodes.new("ShaderNodeOutputWorld")

    links.new(env.outputs["Color"], background.inputs["Color"])
    links.new(background.outputs["Background"], output.inputs["Surface"])


def ground() -> None:
    """A dark, slightly glossy plane. Stands in for the wet street."""
    bpy.ops.mesh.primitive_plane_add(size=40)
    plane = bpy.context.active_object
    plane.name = "ground"

    material = bpy.data.materials.new("asphalt")
    material.use_nodes = True
    bsdf = material.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.045, 0.045, 0.048, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.34
    plane.data.materials.append(material)


def load(path: str):
    """Import a glTF and return the objects it brought in."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def build_hero():
    """Bicycle, grounded, with a rider seated on it."""
    bike = load(os.path.join(MODELS, "bike.glb"))
    rider = load(os.path.join(MODELS, f"{RIDER}.glb"))

    hero = bpy.data.objects.new("hero", None)
    bpy.context.scene.collection.objects.link(hero)

    # Drop the bike onto its tyres: its origin is the centre of its bounding
    # box, not the ground, which is the same correction the game makes.
    meshes = [o for o in bike if o.type == "MESH"]
    lowest = min(
        (o.matrix_world @ Vector(corner)).z for o in meshes for corner in o.bound_box
    )
    for obj in bike:
        if obj.parent is None:
            obj.parent = hero
            obj.location.z -= lowest

    for obj in rider:
        if obj.parent is None:
            obj.parent = hero
            obj.location.y += SADDLE_SETBACK_M
            obj.location.z += SADDLE_HEIGHT_M

    pose_for_cycling(rider)
    return hero


#: Bones the sitting clip leaves wrong for a bicycle, and roughly how far
#: each needs to move. UNUSED — kept as a record of what was tried.
#:
#: Three attempts failed here and the failure is worth writing down.
#:
#: These characters ship ten clips and not one is a cycling pose. `sentar`
#: is a chair: knees together, hands in the lap, back upright. On a bicycle
#: that leaves the hands in mid-air beside the saddle and the feet past the
#: pedals.
#:
#: Posing by Euler angle failed because the rig rests with its arms pointing
#: upward, so a forward rotation threw them out like a diving pose. Aiming
#: each bone at a target direction failed differently: aiming a parent
#: cascades through its children, and aiming the spine tore the mesh apart.
#:
#: What this actually needs is an IK pass — targets at the grips and the
#: pedals, solved down the arm and leg chains, with the spine left alone.
#: That is a real piece of rigging work and it has not been done, so the
#: hero still sits on this bike as though it were a chair.


def pose_for_cycling(objects) -> None:
    """Select the sitting clip, which is the closest of the ten shipped.

    Not a cycling pose. See the note above for why there is not one yet.
    """
    for obj in objects:
        if obj.animation_data is None:
            continue
        for action in bpy.data.actions:
            if action.name.lower().endswith("sentar"):
                obj.animation_data.action = action
                break


def camera_at(location, target) -> None:
    camera = bpy.context.scene.camera
    camera.location = Vector(location)
    direction = Vector(target) - Vector(location)
    camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def setup_render() -> None:
    scene = bpy.context.scene
    # Blender has renamed EEVEE's identifier across versions; take whichever
    # of the modern names this build actually offers.
    for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    scene.render.resolution_x = WIDTH
    scene.render.resolution_y = HEIGHT
    scene.render.film_transparent = False

    eevee = scene.eevee
    eevee.taa_render_samples = 24
    # Raytraced reflections at full resolution, as the brief asks.
    if hasattr(eevee, "use_raytracing"):
        eevee.use_raytracing = True
        if hasattr(eevee, "ray_tracing_options"):
            eevee.ray_tracing_options.resolution_scale = "1"

    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - High Contrast"
    except TypeError:
        # Blender names this look differently between versions; the view
        # transform is the part that matters.
        pass

    camera_data = bpy.data.cameras.new("camera")
    camera_data.lens = 50
    camera = bpy.data.objects.new("camera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera


def render(name: str) -> None:
    os.makedirs(OUT, exist_ok=True)
    bpy.context.scene.render.filepath = os.path.join(OUT, f"{name}.png")
    bpy.ops.render.render(write_still=True)
    print(f"rendered {name}")


def main() -> None:
    reset()
    world_sky()
    ground()
    setup_render()
    build_hero()

    # Four views the brief asks for. Heights chosen to read the silhouette,
    # not to flatter it.
    views = {
        "front": ((0.0, -4.2, 1.25), (0.0, 0.0, 0.95)),
        "side": ((4.4, 0.2, 1.15), (0.0, 0.2, 0.95)),
        "rear": ((0.0, 4.4, 1.3), (0.0, 0.0, 0.95)),
        "cabin": ((1.1, -1.5, 1.55), (0.0, 0.1, 1.15)),
    }
    for name, (location, target) in views.items():
        camera_at(location, target)
        render(name)


if __name__ == "__main__":
    main()
    sys.exit(0)
