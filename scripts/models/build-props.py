"""
Build the street props as low-poly meshes and export them as one glTF.

Run with:

    blender --background --python scripts/models/build-props.py

Everything the city scatters — people, auto-rickshaws, trees — used to be
axis-aligned boxes emitted straight into the tile geometry. Boxes read as
Minecraft at any distance you can actually see them from, and baking them into
tile buffers meant every copy paid for its own vertices.

These are still low-poly, deliberately: they are seen from a moving bike, at
three to thirty metres, in a browser that also has a city to stream. What
changes is that a person now has limbs and a silhouette, a rickshaw has a
canopy and three wheels, and the runtime draws each kind as one instanced mesh
rather than thousands of copies of a cuboid.

Colour is baked per vertex, so the whole set shares one material and the
exporter emits one primitive per object.

Output: public/models/props.glb
"""

from __future__ import annotations

import math
import os
import sys

import bpy

# Metres. Blender's default unit matches the game's.
OUTPUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "models", "props.glb")

SKIN = (0.55, 0.35, 0.23, 1.0)
HAIR = (0.09, 0.07, 0.06, 1.0)
TRUNK = (0.42, 0.33, 0.25, 1.0)

# Clothing, roughly the range an Ahmedabad street actually shows.
OUTFITS = [
    {"top": (0.72, 0.26, 0.18, 1.0), "legs": (0.16, 0.18, 0.24, 1.0)},
    {"top": (0.85, 0.84, 0.80, 1.0), "legs": (0.22, 0.26, 0.36, 1.0)},
    {"top": (0.18, 0.31, 0.48, 1.0), "legs": (0.26, 0.24, 0.22, 1.0)},
    {"top": (0.84, 0.64, 0.25, 1.0), "legs": (0.19, 0.20, 0.21, 1.0)},
]

CANOPY_GREENS = [(0.26, 0.40, 0.19, 1.0), (0.31, 0.45, 0.22, 1.0)]


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in list(bpy.data.meshes):
        bpy.data.meshes.remove(block)


def box(name, size, location, colour, rotation=(0.0, 0.0, 0.0)):
    """An axis-aligned box of the given full size, centred on `location`."""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location, rotation=rotation)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[1], size[2])
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    paint(obj, colour)
    return obj


def cylinder(name, radius, depth, location, colour, rotation=(0.0, 0.0, 0.0), vertices=8):
    bpy.ops.mesh.primitive_cylinder_add(
        radius=radius, depth=depth, location=location, rotation=rotation, vertices=vertices
    )
    obj = bpy.context.active_object
    obj.name = name
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    paint(obj, colour)
    return obj


def sphere(name, radius, location, colour, subdivisions=1, scale=(1.0, 1.0, 1.0)):
    bpy.ops.mesh.primitive_ico_sphere_add(radius=radius, subdivisions=subdivisions, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    paint(obj, colour)
    return obj


def paint(obj, colour) -> None:
    """Fill the object's colour attribute, so one material serves every part."""
    mesh = obj.data
    attribute = mesh.color_attributes.get("Col")
    if attribute is None:
        attribute = mesh.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="CORNER")
    for element in attribute.data:
        element.color = colour


def join(name, parts):
    """Join parts into one object, with its origin at the world origin.

    `join` would otherwise leave the origin wherever the first part sat, so
    the mesh is stored relative to that and the node carries the difference.
    Instancing reads geometry without its node transform, which would put
    every copy at the wrong height.
    """
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()

    obj = bpy.context.active_object
    obj.name = name
    obj.data.color_attributes.active_color_index = 0

    bpy.context.scene.cursor.location = (0.0, 0.0, 0.0)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    return obj


def build_person(index: int):
    """A standing figure with limbs: head, torso, two arms, two legs."""
    outfit = OUTFITS[index % len(OUTFITS)]
    # A little variation in build, so a crowd is not one person repeated.
    height = 1.62 + (index % 3) * 0.06
    scale = height / 1.70

    hip = 0.86 * scale
    shoulder = 1.38 * scale

    parts = [
        # Legs, set slightly apart.
        box(f"leg_l_{index}", (0.13, 0.15, hip), (-0.085, 0, hip / 2), outfit["legs"]),
        box(f"leg_r_{index}", (0.13, 0.15, hip), (0.085, 0, hip / 2), outfit["legs"]),
        # Torso, tapering by being slightly narrower at the top.
        box(f"torso_{index}", (0.34, 0.20, shoulder - hip), (0, 0, (hip + shoulder) / 2), outfit["top"]),
        # Arms hanging at the sides.
        box(f"arm_l_{index}", (0.09, 0.11, 0.52 * scale), (-0.21, 0, shoulder - 0.3 * scale), outfit["top"]),
        box(f"arm_r_{index}", (0.09, 0.11, 0.52 * scale), (0.21, 0, shoulder - 0.3 * scale), outfit["top"]),
        # Hands.
        box(f"hand_l_{index}", (0.08, 0.09, 0.11), (-0.21, 0, shoulder - 0.58 * scale), SKIN),
        box(f"hand_r_{index}", (0.08, 0.09, 0.11), (0.21, 0, shoulder - 0.58 * scale), SKIN),
        # Neck and head.
        box(f"neck_{index}", (0.09, 0.09, 0.06), (0, 0, shoulder + 0.03), SKIN),
        sphere(f"head_{index}", 0.105 * scale, (0, 0, shoulder + 0.16 * scale), SKIN, 1, (0.92, 1.0, 1.12)),
        sphere(f"hair_{index}", 0.108 * scale, (0, -0.01, shoulder + 0.19 * scale), HAIR, 1, (0.92, 0.95, 0.72)),
    ]
    return join(f"person_{index}", parts)


def build_rickshaw():
    """An auto-rickshaw: one wheel at the front, two at the back, canopy over."""
    body = (0.11, 0.11, 0.13, 1.0)
    canopy = (0.78, 0.83, 0.29, 1.0)
    seat = (0.20, 0.18, 0.17, 1.0)

    parts = [
        # Floor pan and lower body.
        box("rick_body", (1.26, 2.25, 0.46), (0, 0, 0.46), body),
        # Bench seat behind.
        box("rick_seat", (1.14, 0.72, 0.36), (0, 0.52, 0.86), seat),
        # Canopy roof, carried on four posts.
        box("rick_roof", (1.30, 2.05, 0.09), (0, -0.05, 1.82), canopy),
        box("rick_post_fl", (0.07, 0.07, 1.0), (-0.58, -0.92, 1.3), canopy),
        box("rick_post_fr", (0.07, 0.07, 1.0), (0.58, -0.92, 1.3), canopy),
        box("rick_post_bl", (0.07, 0.07, 1.0), (-0.58, 0.9, 1.3), canopy),
        box("rick_post_br", (0.07, 0.07, 1.0), (0.58, 0.9, 1.3), canopy),
        # Rear panel, which is what you actually see from behind on the road.
        box("rick_back", (1.22, 0.08, 0.86), (0, 1.06, 1.26), canopy),
        # Wheels: one under the nose, two at the back.
        cylinder("rick_wheel_f", 0.26, 0.16, (0, -0.86, 0.26), body, (0, math.radians(90), 0)),
        cylinder("rick_wheel_bl", 0.28, 0.17, (-0.6, 0.72, 0.28), body, (0, math.radians(90), 0)),
        cylinder("rick_wheel_br", 0.28, 0.17, (0.6, 0.72, 0.28), body, (0, math.radians(90), 0)),
        # Headlamp.
        sphere("rick_lamp", 0.11, (0, -1.08, 0.86), (0.85, 0.83, 0.70, 1.0), 1),
    ]
    return join("rickshaw", parts)


def build_tree(index: int):
    """Trunk with a layered canopy.

    The clear trunk matters more than the canopy does. A street tree whose
    foliage starts at head height reads as a bush dropped on the pavement and
    fills the rider's view; a real one is pruned clear of the footway, so the
    canopy sits above everything and the street stays open underneath.
    """
    green = CANOPY_GREENS[index % len(CANOPY_GREENS)]
    clear_trunk = 3.0 + index * 0.45
    spread = 1.95 + index * 0.4
    crown = clear_trunk + spread * 0.95

    parts = [
        cylinder("tree_trunk", 0.13 + index * 0.02, clear_trunk + 0.6,
                 (0, 0, (clear_trunk + 0.6) / 2), TRUNK, vertices=7),
        # Three overlapping masses rather than one ball, so the silhouette has
        # some structure against the sky.
        sphere("tree_canopy_a", spread, (0, 0, crown), green, 2, (1.0, 1.0, 0.66)),
        sphere("tree_canopy_b", spread * 0.68, (spread * 0.42, spread * 0.1, crown + spread * 0.34),
               green, 2, (1.0, 1.0, 0.72)),
        sphere("tree_canopy_c", spread * 0.58, (-spread * 0.44, spread * 0.26, crown + spread * 0.16),
               green, 2, (1.0, 1.0, 0.78)),
        sphere("tree_canopy_d", spread * 0.5, (spread * 0.05, -spread * 0.42, crown - spread * 0.22),
               green, 2, (1.0, 1.0, 0.8)),
    ]
    return join(f"tree_{index}", parts)


def main() -> None:
    clear_scene()

    for index in range(len(OUTFITS)):
        build_person(index)
    build_rickshaw()
    for index in range(2):
        build_tree(index)

    # One shared material; all colour rides on the vertex attribute.
    #
    # The colour attribute has to be wired into the shader, not merely present:
    # the glTF exporter walks the node tree to decide what to emit, and drops
    # an unused colour layer with only a warning.
    material = bpy.data.materials.new(name="props")
    material.use_nodes = True
    tree = material.node_tree
    principled = tree.nodes.get("Principled BSDF")
    colour_node = tree.nodes.new("ShaderNodeVertexColor")
    colour_node.layer_name = "Col"
    tree.links.new(colour_node.outputs["Color"], principled.inputs["Base Color"])
    principled.inputs["Roughness"].default_value = 0.85
    principled.inputs["Metallic"].default_value = 0.0

    for obj in bpy.data.objects:
        obj.data.materials.clear()
        obj.data.materials.append(material)

    os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_vertex_color="MATERIAL",
        export_normals=True,
        export_texcoords=False,
        export_materials="EXPORT",
        export_yup=True,
    )
    print(f"wrote {OUTPUT}")


if __name__ == "__main__":
    main()
    sys.exit(0)
