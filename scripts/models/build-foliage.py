"""
Compose a foliage spray atlas from individual photographed leaves.

Run with:

    python3 scripts/models/build-foliage.py path/to/LeafSet_Color.png \\
        path/to/LeafSet_Opacity.png

Trees were solid low-poly blobs, which is the single most obviously fake
thing in a street scene: a real canopy is mostly holes. The way games solve
this — and the way the reference this project chases solves it — is to draw
the canopy as a few dozen alpha-cut cards, each carrying a photograph of a
small spray of leaves, scattered over a branch skeleton.

This script builds those cards. It takes a grid of individual leaves and
composites them into four sprays: a twig with leaves rotated, scaled and
overlapped along it, on transparency. `build-props.py` then UV-maps each
canopy card onto one of the four.

Working from single leaves rather than shipping a ready-made spray keeps the
source honest — the input is a plain CC0 leaf scan, and the arrangement is
ours and reproducible.

Output: public/textures/foliage.png (RGBA, one spray per quadrant)
"""

from __future__ import annotations

import math
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT = os.path.join(HERE, "..", "..", "public", "textures", "foliage.png")

#: Output atlas size. A 2x2 grid: three foliage sprays and one panel of bark.
#:
#: Bark shares the sheet so a whole tree — trunk, branches and canopy — is one
#: material and therefore one instanced mesh. Splitting them would give the
#: mesh two primitives, which an InstancedMesh cannot draw.
ATLAS = 1024
CELL = ATLAS // 2
SPRAY_COUNT = 3

#: The leaf source is a 3x3 grid of individual leaves.
LEAF_GRID = 3

#: Leaves per spray.
#:
#: A card is about 1.2 m across in the world, so at 22 leaves each one came
#: out over a metre wide. Packing many more, much smaller leaves into the
#: same card is what makes a canopy read as leaves rather than as cabbage.
LEAVES_PER_SPRAY = 110

#: Twig colour, drawn under the leaves.
#:
#: Thin, and drawn only in the lower half. At card scale a 7 px stem became a
#: 7 cm by 5 m black pole hanging in the sky, which is what all those dark
#: streaks through the canopy were.
TWIG = (74, 58, 40, 215)
TWIG_WIDTH = 2
TWIG_BRANCH_WIDTH = 1


def deterministic(seed: int):
    """A tiny LCG, so the same atlas comes out of every run."""
    state = seed & 0xFFFFFFFF

    def next_float() -> float:
        nonlocal state
        state = (1664525 * state + 1013904223) & 0xFFFFFFFF
        return state / 0x100000000

    return next_float


def cut_leaves(colour_path: str, opacity_path: str) -> list[Image.Image]:
    """Split the source grid into individual leaves with real alpha."""
    colour = Image.open(colour_path).convert("RGB")
    opacity = Image.open(opacity_path).convert("L")
    if opacity.size != colour.size:
        opacity = opacity.resize(colour.size, Image.LANCZOS)

    combined = colour.copy()
    combined.putalpha(opacity)

    width, height = combined.size
    step_x = width // LEAF_GRID
    step_y = height // LEAF_GRID

    leaves = []
    for row in range(LEAF_GRID):
        for column in range(LEAF_GRID):
            leaf = combined.crop(
                (column * step_x, row * step_y, (column + 1) * step_x, (row + 1) * step_y)
            )
            # Trim to the leaf itself so rotation does not spin a lot of empty
            # space, and so scale means the leaf rather than its padding.
            box = leaf.getbbox()
            if box is not None:
                leaf = leaf.crop(box)
            leaves.append(leaf)
    return leaves


def draw_twig(spray: Image.Image, rng) -> list[tuple[int, int, float]]:
    """Draw a stem up the cell, returning points to hang leaves from."""
    from PIL import ImageDraw

    draw = ImageDraw.Draw(spray)
    base = (CELL // 2, CELL - 10)
    tip = (CELL // 2 + int((rng() - 0.5) * CELL * 0.22), 24)

    draw.line([base, tip], fill=TWIG, width=TWIG_WIDTH)

    points = []
    for index in range(LEAVES_PER_SPRAY):
        # Walk up the stem, thinning towards the tip.
        t = (index + 0.5) / LEAVES_PER_SPRAY
        x = base[0] + (tip[0] - base[0]) * t
        y = base[1] + (tip[1] - base[1]) * t

        side = -1 if index % 2 else 1
        spread = CELL * 0.42 * (1.0 - t * 0.35) * (0.35 + rng() * 0.95)
        angle = side * (35 + rng() * 45)

        leaf_x = x + side * spread * (0.4 + rng() * 0.6)
        leaf_y = y - CELL * 0.04 * rng()

        # A short side stem out to the leaf.
        # Only the lowest stems are drawn; higher up the leaves hide them
        # anyway and every visible one reads as a stick from below.
        if t < 0.45:
            draw.line([(x, y), (leaf_x, leaf_y)], fill=TWIG, width=TWIG_BRANCH_WIDTH)
        points.append((int(leaf_x), int(leaf_y), angle))

    return points


def build_spray(leaves: list[Image.Image], seed: int) -> Image.Image:
    rng = deterministic(seed)
    spray = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))

    for leaf_x, leaf_y, angle in draw_twig(spray, rng):
        leaf = leaves[int(rng() * len(leaves)) % len(leaves)]

        scale = (CELL * 0.085 * (0.7 + rng() * 0.6)) / max(leaf.width, leaf.height)
        sized = leaf.resize(
            (max(8, int(leaf.width * scale)), max(8, int(leaf.height * scale))), Image.LANCZOS
        )
        turned = sized.rotate(angle + (rng() - 0.5) * 24, expand=True, resample=Image.BICUBIC)

        spray.alpha_composite(
            turned, (leaf_x - turned.width // 2, leaf_y - turned.height // 2)
        )

    return spray


def build_bark() -> Image.Image:
    """A panel of bark: vertical streaks, which is all a trunk needs."""
    from PIL import ImageDraw

    rng = deterministic(4242)
    bark = Image.new("RGBA", (CELL, CELL), (86, 68, 50, 255))
    draw = ImageDraw.Draw(bark)

    for _ in range(420):
        x = rng() * CELL
        y = rng() * CELL
        length = CELL * (0.08 + rng() * 0.3)
        width = 1 + int(rng() * 4)
        shade = int(40 + rng() * 70)
        draw.line(
            [(x, y), (x + (rng() - 0.5) * 6, y + length)],
            fill=(shade, int(shade * 0.82), int(shade * 0.62), 255),
            width=width,
        )

    return bark


def main() -> None:
    if len(sys.argv) < 3:
        raise SystemExit("usage: build-foliage.py <leaf colour png> <leaf opacity png>")

    leaves = cut_leaves(sys.argv[1], sys.argv[2])
    atlas = Image.new("RGBA", (ATLAS, ATLAS), (0, 0, 0, 0))

    for index in range(SPRAY_COUNT):
        spray = build_spray(leaves, seed=1000 + index * 977)
        atlas.alpha_composite(spray, ((index % 2) * CELL, (index // 2) * CELL))

    # Bottom-right quadrant is bark.
    atlas.alpha_composite(build_bark(), (CELL, CELL))

    os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
    atlas.save(OUTPUT)

    opaque = sum(1 for pixel in atlas.getdata() if pixel[3] > 128)
    print(f"wrote {OUTPUT} ({ATLAS}x{ATLAS}, {opaque * 100 // (ATLAS * ATLAS)}% covered)")


if __name__ == "__main__":
    main()
