"""
Compose a ground-floor shopfront atlas from photographed CC0 materials.

Run with:

    python3 scripts/models/build-shopfronts.py <shutter> <wood> <tiles> <sign>

Every building in the city met the pavement with blank wall, which at eye
level on a bike is the most un-citylike thing left in the frame. A real
Ahmedabad street at ground level is almost entirely shopfront: steel roller
shutters, painted signboards over the lintel, a tiled plinth taking the
splash, and the dark open mouth of a shop with a counter across it.

Four bays, one per variant:

  0  shutter down, sign above
  1  shop open, counter and dark interior
  2  doorway with a timber door
  3  shutter down, grubbier, no sign

The geometry side mirrors the facade sheet: the ground storey is emitted as
its own mesh, UVs are world-space metres, and this material maps one bay to
2.4 m across and one storey to 3.2 m up. Nothing is unwrapped by hand.

Outputs:
  public/textures/shopfront.jpg
  public/textures/shopfront-normal.jpg
  public/textures/shopfront-rough.jpg
"""

from __future__ import annotations

import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "..", "public", "textures")

BAY_W_M = 2.4
STOREY_M = 3.2

COLUMNS = 4
CELL = 512
ATLAS_W = CELL * COLUMNS
ATLAS_H = CELL

#: Bands up the bay, as fractions of its height, measured from the top.
SIGN_BAND = (0.0, 0.26)
OPENING_BAND = (0.26, 0.88)
PLINTH_BAND = (0.88, 1.0)

RELIEF_STRENGTH = 2.2

#: Shop board colours. Saturated paint, as these actually are.
SIGN_COLOURS = [(176, 42, 36), (27, 82, 134), (22, 104, 72), (168, 116, 24)]


def deterministic(seed: int):
    state = seed & 0xFFFFFFFF

    def nxt() -> float:
        nonlocal state
        state = (1664525 * state + 1013904223) & 0xFFFFFFFF
        return state / 0x100000000

    return nxt


def fit(path: str, size: tuple[int, int]) -> Image.Image:
    return Image.open(path).convert("RGB").resize(size, Image.LANCZOS)


def band(fraction: tuple[float, float]) -> tuple[int, int]:
    return int(fraction[0] * CELL), int(fraction[1] * CELL)


def paint_bay(variant: int, mats: dict, rng) -> tuple[Image.Image, Image.Image, Image.Image]:
    """Albedo, height and roughness for one shopfront bay."""
    albedo = Image.new("RGB", (CELL, CELL), (176, 170, 160))
    height = Image.new("L", (CELL, CELL), 128)
    rough = Image.new("L", (CELL, CELL), 210)

    sign_top, sign_bottom = band(SIGN_BAND)
    open_top, open_bottom = band(OPENING_BAND)
    plinth_top, _ = band(PLINTH_BAND)

    hd = ImageDraw.Draw(height)
    rd = ImageDraw.Draw(rough)
    ad = ImageDraw.Draw(albedo, "RGBA")

    # Signboard over the lintel, except on the shuttered-and-grubby variant.
    #
    # Painted rather than photographed: the CC0 sign scans are hazard and
    # warning plates, and a street of them reads as a building site. An
    # Ahmedabad shop board is a flat painted panel in a strong colour with a
    # darker surround, which is what this draws.
    if variant != 3:
        board = SIGN_COLOURS[variant % len(SIGN_COLOURS)]
        ad.rectangle([0, sign_top, CELL, sign_bottom], fill=(*board, 255))
        ad.rectangle(
            [0, sign_top, CELL, sign_bottom],
            outline=(int(board[0] * 0.45), int(board[1] * 0.45), int(board[2] * 0.45), 255),
            width=10,
        )
        # A bar of lettering, legible as text without pretending to be words.
        text_top = sign_top + (sign_bottom - sign_top) // 3
        text_bottom = sign_bottom - (sign_bottom - sign_top) // 3
        x = 46
        while x < CELL - 46:
            w = int(14 + rng() * 30)
            ad.rectangle([x, text_top, min(x + w, CELL - 46), text_bottom], fill=(246, 243, 236, 235))
            x += w + int(10 + rng() * 12)
        hd.rectangle([0, sign_top, CELL, sign_bottom], fill=176)
        rd.rectangle([0, sign_top, CELL, sign_bottom], fill=120)
    else:
        hd.rectangle([0, sign_top, CELL, sign_bottom], fill=136)

    # The opening itself.
    opening = (open_top, open_bottom)
    if variant in (0, 3):
        # Roller shutter, pulled down.
        shutter = fit(mats["shutter"], (CELL - 24, opening[1] - opening[0]))
        albedo.paste(shutter, (12, opening[0]))
        hd.rectangle([12, opening[0], CELL - 12, opening[1]], fill=96)
        rd.rectangle([12, opening[0], CELL - 12, opening[1]], fill=96)
        if variant == 3:
            # Rust and grime down a neglected shutter.
            for _ in range(7):
                x = 12 + rng() * (CELL - 24)
                ad.line(
                    [(x, opening[0]), (x + (rng() - 0.5) * 20, opening[1])],
                    fill=(74, 48, 28, int(28 + rng() * 50)),
                    width=int(5 + rng() * 16),
                )
    elif variant == 1:
        # Open shop: dark interior behind a counter.
        ad.rectangle([16, opening[0], CELL - 16, opening[1]], fill=(26, 22, 20, 255))
        hd.rectangle([16, opening[0], CELL - 16, opening[1]], fill=58)
        rd.rectangle([16, opening[0], CELL - 16, opening[1]], fill=235)
        counter = opening[1] - int((opening[1] - opening[0]) * 0.28)
        wood = fit(mats["wood"], (CELL - 32, opening[1] - counter))
        albedo.paste(wood, (16, counter))
        hd.rectangle([16, counter, CELL - 16, opening[1]], fill=182)
        rd.rectangle([16, counter, CELL - 16, opening[1]], fill=150)
    else:
        # Doorway: a timber door in a recess, wall either side.
        left = int(CELL * 0.28)
        right = int(CELL * 0.72)
        door = fit(mats["wood"], (right - left, opening[1] - opening[0]))
        albedo.paste(door, (left, opening[0]))
        hd.rectangle([left, opening[0], right, opening[1]], fill=86)
        hd.rectangle([left, opening[0], right, opening[1]], outline=170, width=6)
        rd.rectangle([left, opening[0], right, opening[1]], fill=140)

    # Tiled plinth, taking the splash off the road.
    tiles = fit(mats["tiles"], (CELL, CELL - plinth_top))
    albedo.paste(tiles, (0, plinth_top))
    hd.rectangle([0, plinth_top, CELL, CELL], fill=150)
    rd.rectangle([0, plinth_top, CELL, CELL], fill=90)

    return albedo, height.filter(ImageFilter.GaussianBlur(1.1)), rough.filter(
        ImageFilter.GaussianBlur(0.7)
    )


def height_to_normal(height: Image.Image, strength: float) -> Image.Image:
    h = np.asarray(height, dtype=np.float32) / 255.0
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength
    nx, ny, nz = -dx, dy, np.ones_like(h)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    packed = np.stack(
        [
            (nx / length * 0.5 + 0.5) * 255,
            (ny / length * 0.5 + 0.5) * 255,
            (nz / length * 0.5 + 0.5) * 255,
        ],
        axis=-1,
    ).astype(np.uint8)
    return Image.fromarray(packed, "RGB")


def main() -> None:
    if len(sys.argv) < 5:
        raise SystemExit("usage: build-shopfronts.py <shutter> <wood> <tiles> <sign>")

    mats = {
        "shutter": sys.argv[1],
        "wood": sys.argv[2],
        "tiles": sys.argv[3],
        "sign": sys.argv[4],
    }

    albedo = Image.new("RGB", (ATLAS_W, ATLAS_H))
    height = Image.new("L", (ATLAS_W, ATLAS_H), 128)
    rough = Image.new("L", (ATLAS_W, ATLAS_H), 210)
    rng = deterministic(991)

    for variant in range(COLUMNS):
        a, h, r = paint_bay(variant, mats, rng)
        albedo.paste(a, (variant * CELL, 0))
        height.paste(h, (variant * CELL, 0))
        rough.paste(r, (variant * CELL, 0))

    os.makedirs(OUT_DIR, exist_ok=True)
    albedo.save(os.path.join(OUT_DIR, "shopfront.jpg"), quality=88)
    height_to_normal(height, RELIEF_STRENGTH).save(
        os.path.join(OUT_DIR, "shopfront-normal.jpg"), quality=90
    )
    rough.save(os.path.join(OUT_DIR, "shopfront-rough.jpg"), quality=86)

    print(
        f"wrote shopfront.jpg / -normal / -rough "
        f"({ATLAS_W}x{ATLAS_H}, {COLUMNS * BAY_W_M:.1f} m x {STOREY_M:.1f} m per tile)"
    )


if __name__ == "__main__":
    main()
