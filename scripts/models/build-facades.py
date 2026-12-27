"""
Compose a facade atlas from photographed wall materials.

Run with:

    python3 scripts/models/build-facades.py <wall colour jpgs...>

Buildings were flat colour with a drawn window grid, which reads as a
spreadsheet pinned to a box. Real walls are photographs: brick with mortar,
plaster with stains, concrete with pour lines. This takes CC0 wall scans and
builds window bays on top of them — frame, reveal, sill, glass, and the
occasional balcony or air-conditioner, because the clutter is what stops a
street looking like an architect's render.

## Why the atlas is four bays by four storeys

Geometry UVs are world-space metres (see `mesh.ts`), so a material decides
its own scale through `repeat` and nothing has to be unwrapped. One bay would
tile perfectly and every building in the city would be identical. At four by
four, the tile is 9.6 m by 12.8 m, and because the projection is absolute,
two buildings in different places land on different parts of the sheet and
come out looking different for free.

## Three maps, not one

Colour alone is why the city looked flat. A wall needs relief — the recess a
window sits in, the lip of a sill, the mortar between bricks — and that is
carried by a normal map, not by paint. Roughness matters nearly as much:
glass and wet-looking stone must not scatter light the way plaster does.

So each cell is drawn three times over: albedo, a height field that becomes
the normal, and a roughness mask.

Outputs:
  public/textures/facade.jpg         albedo
  public/textures/facade-normal.jpg  relief
  public/textures/facade-rough.jpg   gloss
"""

from __future__ import annotations

import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "..", "public", "textures")

#: How much the drawn relief (window recess, sill, frame) bends the normal,
#: against how much the photographed wall grain does.
RELIEF_STRENGTH = 2.6
GRAIN_STRENGTH = 0.55

#: One window bay, in metres. The runtime repeat must match.
BAY_W_M = 2.4
STOREY_M = 3.2

#: Bays across and storeys up in the sheet.
COLUMNS = 4
ROWS = 4

#: Pixels per bay. 512 keeps a window crisp at the distance you pass it.
CELL_W = 512
CELL_H = 512

ATLAS_W = CELL_W * COLUMNS
ATLAS_H = CELL_H * ROWS


def deterministic(seed: int):
    state = seed & 0xFFFFFFFF

    def next_float() -> float:
        nonlocal state
        state = (1664525 * state + 1013904223) & 0xFFFFFFFF
        return state / 0x100000000

    return next_float


def load_set(path: str) -> dict:
    """A wall and whatever of its PBR maps sit beside it."""
    base = path.replace("_Color.jpg", "")
    out = {"colour": Image.open(path).convert("RGB").resize((CELL_W, CELL_H), Image.LANCZOS)}
    for key, suffix in (("normal", "_NormalGL.jpg"), ("rough", "_Roughness.jpg")):
        candidate = base + suffix
        if os.path.exists(candidate):
            mode = "RGB" if key == "normal" else "L"
            out[key] = Image.open(candidate).convert(mode).resize((CELL_W, CELL_H), Image.LANCZOS)
    return out


def load_walls(paths: list[str]) -> list[dict]:
    walls = [load_set(path) for path in paths]
    if not walls:
        raise SystemExit("no wall textures given")
    return walls


def draw_window(cell: Image.Image, rng) -> tuple[int, int, int, int]:
    """A window with a reveal, a frame, glass and a sill."""
    draw = ImageDraw.Draw(cell, "RGBA")

    width = int(CELL_W * (0.34 + rng() * 0.16))
    height = int(CELL_H * (0.38 + rng() * 0.16))
    left = (CELL_W - width) // 2 + int((rng() - 0.5) * CELL_W * 0.05)
    top = int(CELL_H * (0.18 + rng() * 0.1))

    # Reveal: the opening is set back, so its top and one side fall in shadow
    # and the opposite side catches the light.
    draw.rectangle([left - 6, top - 6, left + width + 6, top + height + 6], fill=(0, 0, 0, 90))
    draw.rectangle([left - 6, top - 6, left + width + 6, top], fill=(0, 0, 0, 140))
    draw.rectangle([left + width, top, left + width + 6, top + height], fill=(255, 255, 255, 60))

    # Glass, darker at the top where it reflects the sky less.
    for band in range(height):
        shade = 28 + int(42 * (band / max(1, height)))
        draw.line([(left, top + band), (left + width, top + band)], fill=(shade, shade + 6, shade + 12, 255))

    # Frame and a single glazing bar.
    frame = (232, 230, 224, 255)
    draw.rectangle([left, top, left + width, top + height], outline=frame, width=5)
    draw.line([(left + width // 2, top), (left + width // 2, top + height)], fill=frame, width=4)

    # Sill, projecting a little either side with a shadow under it.
    draw.rectangle(
        [left - 10, top + height, left + width + 10, top + height + 11], fill=(214, 210, 201, 255)
    )
    draw.rectangle(
        [left - 10, top + height + 11, left + width + 10, top + height + 20], fill=(0, 0, 0, 70)
    )

    return left, top, width, height


def draw_clutter(cell: Image.Image, rng) -> None:
    """Air-conditioners, a balcony rail, grime. The things renders leave out."""
    draw = ImageDraw.Draw(cell, "RGBA")

    if rng() > 0.68:
        # Split air-conditioner box, bracketed under the window.
        width = int(CELL_W * 0.2)
        height = int(CELL_H * 0.12)
        left = int(CELL_W * (0.18 + rng() * 0.5))
        top = int(CELL_H * 0.66)
        draw.rectangle([left, top, left + width, top + height], fill=(196, 194, 188, 255))
        draw.rectangle([left, top, left + width, top + height], outline=(120, 118, 112, 255), width=2)
        draw.rectangle([left, top + height, left + width, top + height + 7], fill=(0, 0, 0, 80))

    if rng() > 0.72:
        # Balcony rail across the bay.
        top = int(CELL_H * 0.62)
        draw.rectangle([0, top, CELL_W, top + 6], fill=(92, 90, 86, 255))
        for bar in range(0, CELL_W, 18):
            draw.line([(bar, top), (bar, top + int(CELL_H * 0.12))], fill=(92, 90, 86, 230), width=3)

    # Grime running down from the sill, which every wall in a dusty city has.
    if rng() > 0.45:
        for _ in range(int(2 + rng() * 4)):
            x = rng() * CELL_W
            draw.line(
                [(x, CELL_H * 0.55), (x + (rng() - 0.5) * 12, CELL_H)],
                fill=(40, 36, 30, int(22 + rng() * 34)),
                width=int(4 + rng() * 14),
            )


def draw_relief(rng_values, cell_rng) -> "Image.Image":
    """A height field for one bay: wall, window recess, frame, sill."""
    height = Image.new("L", (CELL_W, CELL_H), 128)
    draw = ImageDraw.Draw(height)

    left, top, width, win_h = rng_values

    # The opening is cut back into the wall.
    draw.rectangle([left, top, left + width, top + win_h], fill=70)
    # Frame stands slightly proud of the glass.
    draw.rectangle([left, top, left + width, top + win_h], outline=150, width=5)
    draw.line([(left + width // 2, top), (left + width // 2, top + win_h)], fill=146, width=4)
    # Sill projects furthest of all.
    draw.rectangle([left - 10, top + win_h, left + width + 10, top + win_h + 11], fill=200)

    if cell_rng() > 0.72:
        # Balcony rail, standing off the wall.
        rail = int(CELL_H * 0.62)
        draw.rectangle([0, rail, CELL_W, rail + 6], fill=186)

    return height.filter(ImageFilter.GaussianBlur(1.2))


def draw_roughness(rng_values, cell_rng) -> "Image.Image":
    """Masonry is rough, glass is not, metal sits between."""
    rough = Image.new("L", (CELL_W, CELL_H), 225)
    draw = ImageDraw.Draw(rough)

    left, top, width, win_h = rng_values
    draw.rectangle([left, top, left + width, top + win_h], fill=38)
    draw.rectangle([left, top, left + width, top + win_h], outline=150, width=5)
    draw.rectangle([left - 10, top + win_h, left + width + 10, top + win_h + 11], fill=168)

    if cell_rng() > 0.45:
        # Damp streaks below the sill read glossier than dry plaster.
        for _ in range(3):
            x = cell_rng() * CELL_W
            draw.line([(x, CELL_H * 0.55), (x, CELL_H)], fill=176, width=int(6 + cell_rng() * 14))

    return rough.filter(ImageFilter.GaussianBlur(0.8))


def height_to_normal(height: "Image.Image", strength: float) -> "Image.Image":
    """Sobel the height field into a tangent-space normal map."""
    import numpy as np

    h = np.asarray(height, dtype=np.float32) / 255.0
    # Wrap at the edges so a tiled wall has no seam running down it.
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength

    nx, ny, nz = -dx, dy, np.ones_like(h)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    packed = np.stack(
        [(nx / length * 0.5 + 0.5) * 255, (ny / length * 0.5 + 0.5) * 255, (nz / length * 0.5 + 0.5) * 255],
        axis=-1,
    ).astype(np.uint8)
    return Image.fromarray(packed, "RGB")


def blend_normals(structural: "Image.Image", grain: "Image.Image", amount: float) -> "Image.Image":
    """Lay the photographed grain over the drawn relief."""
    import numpy as np

    a = np.asarray(structural, dtype=np.float32) / 127.5 - 1.0
    b = np.asarray(grain.resize(structural.size), dtype=np.float32) / 127.5 - 1.0

    out = a.copy()
    out[:, :, :2] += b[:, :, :2] * amount
    length = np.linalg.norm(out, axis=-1, keepdims=True)
    length[length == 0] = 1
    return Image.fromarray((((out / length) * 0.5 + 0.5) * 255).astype(np.uint8), "RGB")


def main() -> None:
    walls = load_walls(sys.argv[1:])
    albedo = Image.new("RGB", (ATLAS_W, ATLAS_H))
    relief = Image.new("L", (ATLAS_W, ATLAS_H), 128)
    grain = Image.new("RGB", (ATLAS_W, ATLAS_H), (128, 128, 255))
    rough = Image.new("L", (ATLAS_W, ATLAS_H), 225)
    rng = deterministic(20261227)

    for row in range(ROWS):
        for column in range(COLUMNS):
            source = walls[int(rng() * len(walls)) % len(walls)]

            # Shift the wall sample so neighbouring bays are not clones.
            # Wrapping, not an affine: an affine slides the image off its own
            # canvas and leaves the vacated strip black.
            shift = (int(rng() * CELL_W), int(rng() * CELL_H))
            wall = ImageChops.offset(source["colour"], *shift)

            cell = wall.convert("RGBA")
            box = draw_window(cell, rng)
            draw_clutter(cell, rng)

            at = (column * CELL_W, row * CELL_H)
            albedo.paste(cell.convert("RGB"), at)
            relief.paste(draw_relief(box, rng), at)
            rough.paste(draw_roughness(box, rng), at)
            if "normal" in source:
                grain.paste(ImageChops.offset(source["normal"], *shift), at)
            if "rough" in source:
                # Let the scan's own roughness vary the drawn mask a little.
                scan = ImageChops.offset(source["rough"], *shift)
                rough.paste(
                    Image.blend(rough.crop((at[0], at[1], at[0] + CELL_W, at[1] + CELL_H)), scan, 0.35),
                    at,
                )

    # A whisper of blur hides the seam between the drawn parts and the scan.
    albedo = albedo.filter(ImageFilter.GaussianBlur(0.4))
    normal = blend_normals(height_to_normal(relief, RELIEF_STRENGTH), grain, GRAIN_STRENGTH)

    os.makedirs(OUT_DIR, exist_ok=True)
    albedo.save(os.path.join(OUT_DIR, "facade.jpg"), quality=88)
    normal.save(os.path.join(OUT_DIR, "facade-normal.jpg"), quality=90)
    rough.save(os.path.join(OUT_DIR, "facade-rough.jpg"), quality=86)

    print(
        f"wrote facade.jpg / facade-normal.jpg / facade-rough.jpg "
        f"({ATLAS_W}x{ATLAS_H}, {COLUMNS * BAY_W_M:.1f} m x {ROWS * STOREY_M:.1f} m per tile)"
    )


if __name__ == "__main__":
    main()
