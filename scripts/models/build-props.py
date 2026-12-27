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
from mathutils import Vector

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



# --------------------------------------------------------------------------
# Trees: a bark skeleton and a canopy of alpha-cut cards.
#
# One material for the lot, reading a 2x2 atlas: three foliage sprays and a
# bark panel. Two materials would give the mesh two primitives, and an
# instanced mesh can only draw one.
# --------------------------------------------------------------------------

FOLIAGE_TEXTURE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "textures", "foliage.png"
)

#: Atlas cells, as (u0, v0) of each quadrant. Three sprays, then bark.
SPRAY_CELLS = [(0.0, 0.5), (0.5, 0.5), (0.0, 0.0)]
BARK_CELL = (0.5, 0.0)
CELL_SIZE = 0.5


def set_uvs(obj, cell, inset=0.0) -> None:
    """Map every face of a part into one cell of the atlas."""
    mesh = obj.data
    layer = mesh.uv_layers.get("UVMap") or mesh.uv_layers.new(name="UVMap")

    u0, v0 = cell
    lo = inset
    hi = CELL_SIZE - inset

    for face in mesh.polygons:
        for index, loop in enumerate(face.loop_indices):
            # Corners of the cell, cycled so each quad covers the whole card.
            corner = index % 4
            u = lo if corner in (0, 3) else hi
            v = lo if corner in (0, 1) else hi
            layer.data[loop].uv = (u0 + u, v0 + v)


def leaf_card(name, centre, direction, size, cell):
    """One alpha-cut card of foliage, facing a given way."""
    bpy.ops.mesh.primitive_plane_add(size=size, location=centre)
    obj = bpy.context.active_object
    obj.name = name
    obj.rotation_euler = Vector(direction).to_track_quat("Z", "Y").to_euler()
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    set_uvs(obj, cell)
    paint(obj, (1.0, 1.0, 1.0, 1.0))
    return obj


def foliage_material():
    """One material, alpha-clipped, reading the spray and bark atlas."""
    material = bpy.data.materials.new(name="foliage")
    material.use_nodes = True
    tree = material.node_tree
    principled = tree.nodes.get("Principled BSDF")

    image = tree.nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(FOLIAGE_TEXTURE)
    tree.links.new(image.outputs["Color"], principled.inputs["Base Color"])
    tree.links.new(image.outputs["Alpha"], principled.inputs["Alpha"])
    principled.inputs["Roughness"].default_value = 0.85
    principled.inputs["Metallic"].default_value = 0.0

    # Cut-out rather than blended: a canopy sorted per fragment would flicker.
    try:
        material.blend_method = "CLIP"
    except (AttributeError, TypeError):
        pass
    return material


CAR_PAINTS = [0x8d9299, 0x9c3a2e, 0x2f4257, 0xcfd2d4, 0x3b4a3c]


def build_car(index: int):
    """A small hatchback, the shape that actually lines these streets.

    Built nose-to-tail along +y so a placement's rotation points it down the
    kerb it is parked at, the same convention the rickshaw uses.
    """
    paint = unpack(CAR_PAINTS[index % len(CAR_PAINTS)])
    glass = (0.22, 0.26, 0.3, 1.0)
    tyre = (0.07, 0.07, 0.08, 1.0)
    lamp = (0.85, 0.82, 0.7, 1.0)

    parts = [
        # Lower body, with the wheel arches implied by its width.
        box("car_body", (1.68, 4.02, 0.62), (0, 0, 0.66), paint),
        box("car_sill", (1.74, 3.5, 0.26), (0, 0, 0.42), paint),
        # Cabin, set in from the body so the shoulder line reads.
        box("car_cabin", (1.5, 2.1, 0.56), (0, 0.12, 1.24), paint),
        box("car_glass_side_l", (1.53, 1.86, 0.4), (0, 0.14, 1.26), glass),
        box("car_windscreen", (1.38, 0.1, 0.5), (0, -0.92, 1.2), glass),
        box("car_rear_glass", (1.34, 0.1, 0.44), (0, 1.16, 1.24), glass),
        # Bonnet and boot.
        box("car_bonnet", (1.6, 1.0, 0.1), (0, -1.46, 0.95), paint),
        box("car_boot", (1.58, 0.8, 0.1), (0, 1.58, 0.98), paint),
        # Lamps and bumpers.
        box("car_lamp_l", (0.34, 0.1, 0.16), (-0.6, -2.0, 0.82), lamp),
        box("car_lamp_r", (0.34, 0.1, 0.16), (0.6, -2.0, 0.82), lamp),
        box("car_tail_l", (0.3, 0.1, 0.2), (-0.62, 2.0, 0.92), (0.6, 0.12, 0.1, 1.0)),
        box("car_tail_r", (0.3, 0.1, 0.2), (0.62, 2.0, 0.92), (0.6, 0.12, 0.1, 1.0)),
        box("car_bumper_f", (1.66, 0.18, 0.3), (0, -2.0, 0.52), (0.2, 0.2, 0.22, 1.0)),
        box("car_bumper_r", (1.66, 0.18, 0.3), (0, 2.0, 0.54), (0.2, 0.2, 0.22, 1.0)),
    ]

    for side, x in (("l", -0.84), ("r", 0.84)):
        for end, y in (("f", -1.26), ("r", 1.32)):
            parts.append(
                cylinder(
                    f"car_wheel_{side}{end}", 0.31, 0.2, (x, y, 0.31), tyre,
                    (0, math.radians(90), 0), vertices=14,
                )
            )

    return join(f"car_{index}", parts)


def unpack(hexcolour: int):
    return (
        ((hexcolour >> 16) & 0xFF) / 255,
        ((hexcolour >> 8) & 0xFF) / 255,
        (hexcolour & 0xFF) / 255,
        1.0,
    )


def build_tree(index: int):
    """A trunk, a few boughs, and a canopy of foliage cards.

    The canopy used to be three overlapping spheres, which is an opaque blob:
    a real one is mostly holes, and the light coming through it is most of
    what makes a street feel like a street. Cards scattered over a shell are
    how games have always solved this, and how the reference solves it.
    """
    clear_trunk = 3.0 + index * 0.5
    spread = 2.3 + index * 0.55
    crown = clear_trunk + spread * 0.75

    parts = [
        cylinder("tree_trunk", 0.15 + index * 0.02, clear_trunk + 0.8,
                 (0, 0, (clear_trunk + 0.8) / 2), TRUNK, vertices=7),
    ]
    for part in parts:
        set_uvs(part, BARK_CELL, inset=0.06)

    rng = _tree_rng(index)

    # A few boughs out of the top of the trunk, so the canopy has something
    # to hang from where it meets the sky.
    for bough in range(4):
        angle = (bough / 4) * math.tau + rng() * 0.6
        reach = spread * 0.5
        limb = cylinder(
            f"tree_bough_{bough}", 0.06, reach,
            (math.cos(angle) * reach * 0.4, math.sin(angle) * reach * 0.4, clear_trunk + 0.5),
            TRUNK,
            (math.radians(52) * math.sin(angle), math.radians(-52) * math.cos(angle), 0),
            vertices=5,
        )
        set_uvs(limb, BARK_CELL, inset=0.06)
        parts.append(limb)

    # Canopy cards over an ellipsoid shell, facing outwards.
    for card in range(26):
        theta = rng() * math.tau
        height = rng()
        radius = spread * (0.45 + 0.55 * math.sin(math.pi * (0.25 + height * 0.7)))

        x = math.cos(theta) * radius
        y = math.sin(theta) * radius
        z = crown + (height - 0.45) * spread * 1.15

        direction = (x + rng() - 0.5, y + rng() - 0.5, (z - crown) * 0.6 + 0.35)
        parts.append(
            leaf_card(
                f"tree_card_{card}",
                (x * 0.72, y * 0.72, z),
                direction,
                spread * (1.0 + rng() * 0.55),
                SPRAY_CELLS[card % len(SPRAY_CELLS)],
            )
        )

    return join(f"tree_{index}", parts)


def _tree_rng(index: int):
    """Deterministic noise, so a rebuild does not reshuffle the canopy."""
    state = (index + 1) * 7919

    def next_float() -> float:
        nonlocal state
        state = (1664525 * state + 1013904223) & 0xFFFFFFFF
        return state / 0x100000000

    return next_float


def main() -> None:
    clear_scene()

    for index in range(len(OUTFITS)):
        build_person(index)
    build_rickshaw()
    for index in range(3):
        build_car(index)
    for index in range(2):
        build_tree(index)

    leaves = foliage_material()
    for obj in bpy.data.objects:
        if obj.name.startswith("tree_"):
            obj.data.materials.clear()
            obj.data.materials.append(leaves)

    # One shared material for the rest; colour rides on the vertex attribute.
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
        if obj.name.startswith("tree_"):
            continue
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
                # UVs are not optional any more: the canopy reads its leaves from an
        # atlas, and without texture coordinates every card samples one texel
        # and alpha-clip erases the whole tree.
        export_texcoords=True,
        export_materials="EXPORT",
        export_yup=True,
    )
    print(f"wrote {OUTPUT}")


if __name__ == "__main__":
    main()
    sys.exit(0)
