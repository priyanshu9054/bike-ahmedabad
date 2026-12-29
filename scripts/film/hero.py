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

    # Sit the rider so the hips land on the saddle, not the root.
    for obj in rider:
        if obj.parent is None:
            obj.parent = hero
            obj.location.y += SADDLE[1]
            obj.location.z += SADDLE[2] - HIP_ABOVE_ROOT_M

    pose_for_cycling(rider, hero)
    return hero


#: Contact points on the bicycle, in Blender space, measured off the mesh.
#:
#: Measured from the glTF buffer rather than after import, which is what
#: finally made them make sense: earlier probes put the grips and the pedals
#: both at the middle of a 1.9 m bike, because the filters were catching the
#: stem and the crank housing. In glTF the bike is x wide, y up, z long and
#: faces -z; Blender's importer maps that to x, -z, y.
GRIP = {"E": (-0.30, 0.336, 1.26), "D": (0.30, 0.336, 1.26)}

#: Pedals at opposite ends of the stroke, so the legs are caught mid-turn
#: rather than frozen symmetrically.
PEDAL = {"E": (-0.11, 0.02, 0.45), "D": (0.11, -0.16, 0.25)}

#: Saddle top, and how far the hips ride above the character's root.
#:
#: The root is at the feet. The bind pose puts the hips 0.89 m above it, but
#: the sitting clip drops them a good deal further than its hip channel
#: suggests, so the usable figure was found by bracketing: 0.52 left him
#: standing over the frame, 0.89 sank him below the saddle.
#: Shifted back from the saddle's top centre so the rider sits behind its
#: nose rather than through it.
SADDLE = (0.0, -0.345, 0.98)

#: Forward lean at the waist and chest, in degrees.
#:
#: Safe to rotate directly where the limbs were not: the arm and leg chains
#: are two bones each, so they stop below the spine and the IK simply
#: re-solves to keep the hands on the grips as the shoulders come forward.
SPINE_LEAN = {"Coluna": -16.0, "Peito": -8.0, "Pescoco": 14.0, "Cabeca": 10.0}
HIP_ABOVE_ROOT_M = 0.68


def ik_target(name: str, location, parent):
    """An empty for an IK chain to reach for."""
    empty = bpy.data.objects.new(name, None)
    empty.empty_display_size = 0.05
    empty.location = Vector(location)
    bpy.context.scene.collection.objects.link(empty)
    empty.parent = parent
    return empty


def pose_for_cycling(objects, hero) -> None:
    """Put the hands on the grips and the feet on the pedals, with IK.

    None of the ten clips these characters ship is a cycling pose — `sentar`
    is a kitchen chair — and posing the bones by hand failed three times.
    Euler angles threw the arms out like a diving pose, because the rig
    rests with its arms raised. Aiming each bone cascaded through its
    children and tore the mesh when the spine moved.

    Inverse kinematics is the tool for this: name the two points a limb has
    to reach, let the solver find the joint angles, and leave the spine
    alone. Two bones per chain, which is what an arm and a leg are.
    """
    for obj in objects:
        if obj.type != "ARMATURE":
            continue

        # The sitting clip gets the torso roughly right; IK fixes the limbs.
        if obj.animation_data is not None:
            for action in bpy.data.actions:
                if action.name.lower().endswith("sentar"):
                    obj.animation_data.action = action
                    break

        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="POSE")

        # Lean onto the bars. Done before the IK is added so the solver sees
        # the leaned shoulders when it reaches for the grips.
        for name, degrees in SPINE_LEAN.items():
            bone = obj.pose.bones.get(name)
            if bone is None:
                continue
            bone.rotation_mode = "XYZ"
            bone.rotation_euler.x += math.radians(degrees)

        chains = (
            ("Antebraco_E", GRIP["E"], "grip_l"),
            ("Antebraco_D", GRIP["D"], "grip_r"),
            ("Canela_E", PEDAL["E"], "pedal_l"),
            ("Canela_D", PEDAL["D"], "pedal_r"),
        )
        for bone_name, location, label in chains:
            bone = obj.pose.bones.get(bone_name)
            if bone is None:
                continue
            constraint = bone.constraints.new("IK")
            constraint.target = ik_target(label, location, hero)
            # Two bones: the limb and the one above it. More would drag the
            # spine along, which is what wrecked the earlier attempts.
            constraint.chain_count = 2

        bpy.ops.object.mode_set(mode="OBJECT")
        bpy.context.view_layer.update()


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
