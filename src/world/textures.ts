/**
 * Surface detail, drawn at startup rather than downloaded.
 *
 * Flat vertex colour is what makes an extruded city read as foam: a wall with
 * no windows is not a wall, and tarmac with no grain is not a road. Every
 * texture here is generated on a canvas in a few milliseconds, so the look
 * costs nothing in the payload and nothing in a round trip.
 *
 * They are all multiplied over the per-vertex colour, so each one is mostly
 * white and carries only the variation — the hue still comes from the feature
 * kind and the per-building tint.
 *
 * UVs are baked in metres (see `mesh.ts`), so `repeat` here is the inverse of
 * the real-world size of one tile of the pattern.
 */

import { RepeatWrapping, SRGBColorSpace, Texture, TextureLoader } from 'three';

/** One window bay: 2.4 m across, one storey tall. */
const BAY_WIDTH_M = 2.4;
const STOREY_M = 3.2;

/** Bays and storeys in the facade sheet. Must match `build-facades.py`. */
const FACADE_BAYS = 4;
const FACADE_STOREYS = 4;

const FACADE_PATH = 'textures/facade.png';

/** Deterministic noise, so a reload does not reshuffle the grain. */
function noise(x: number, y: number, salt: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

function canvas(size: number): { element: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const element = document.createElement('canvas');
  element.width = size;
  element.height = size;
  const context = element.getContext('2d');
  if (context === null) throw new Error('2d canvas is unavailable');
  return { element, context };
}

function finish(element: HTMLCanvasElement, repeatX: number, repeatY: number): Texture {
  const texture = new Texture(element);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Fine speckle, used to break up any flat surface. */
function speckle(
  context: CanvasRenderingContext2D,
  size: number,
  amount: number,
  salt: number,
): void {
  const image = context.getImageData(0, 0, size, size);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const pixel = i / 4;
    const shift = (noise(pixel % size, Math.floor(pixel / size), salt) - 0.5) * amount;
    data[i] = Math.max(0, Math.min(255, (data[i] ?? 0) + shift));
    data[i + 1] = Math.max(0, Math.min(255, (data[i + 1] ?? 0) + shift));
    data[i + 2] = Math.max(0, Math.min(255, (data[i + 2] ?? 0) + shift));
  }
  context.putImageData(image, 0, 0);
}

/**
 * The facade sheet: photographed brick, plaster and concrete with windows.
 *
 * Built offline by `scripts/models/build-facades.py` rather than drawn here,
 * because a wall is the one surface a rider passes close enough to read, and
 * a drawn one reads as a spreadsheet pinned to a box.
 *
 * The sheet covers four bays by four storeys. UVs are world-space metres, so
 * two buildings in different places land on different parts of it and come
 * out looking different without any per-building work.
 */
export function facadeTexture(): Texture {
  const texture = new TextureLoader().load(FACADE_PATH);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(1 / (BAY_WIDTH_M * FACADE_BAYS), 1 / (STOREY_M * FACADE_STOREYS));
  texture.anisotropy = 8;
  return texture;
}

/**
 * Rooftops: dust, patches and the odd water tank's shadow.
 *
 * Deliberately featureless. In a city of flat roofs you see a great many of
 * them from any bridge or flyover, and anything regular up there tiles into
 * an obvious grid.
 */
export function roofTexture(): Texture {
  const size = 128;
  const { element, context } = canvas(size);

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);

  for (let i = 0; i < 18; i++) {
    const x = noise(i, 41, 13) * size;
    const y = noise(i, 43, 14) * size;
    const r = 4 + noise(i, 47, 15) * 22;
    context.fillStyle = `rgba(0, 0, 0, ${(0.03 + noise(i, 53, 16) * 0.06).toFixed(3)})`;
    context.beginPath();
    context.ellipse(x, y, r, r * 0.8, noise(i, 59, 17) * Math.PI, 0, Math.PI * 2);
    context.fill();
  }

  speckle(context, size, 20, 18);
  return finish(element, 1 / 7, 1 / 7);
}

/** Tarmac: grain, plus the odd patch and crack. */
export function roadTexture(): Texture {
  const size = 128;
  const { element, context } = canvas(size);

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);

  // Broad patches, as resurfacing leaves them.
  for (let i = 0; i < 9; i++) {
    const x = noise(i, 3, 2) * size;
    const y = noise(i, 7, 3) * size;
    const r = 8 + noise(i, 11, 4) * 26;
    context.fillStyle = `rgba(0, 0, 0, ${(0.03 + noise(i, 13, 5) * 0.05).toFixed(3)})`;
    context.beginPath();
    context.ellipse(x, y, r, r * 0.7, noise(i, 17, 6) * Math.PI, 0, Math.PI * 2);
    context.fill();
  }

  speckle(context, size, 26, 7);
  return finish(element, 1 / 6, 1 / 6);
}

/** Open ground: dust and scrub, nothing regular enough to tile visibly. */
export function groundTexture(): Texture {
  const size = 128;
  const { element, context } = canvas(size);

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);

  for (let i = 0; i < 26; i++) {
    const x = noise(i, 23, 8) * size;
    const y = noise(i, 29, 9) * size;
    const r = 3 + noise(i, 31, 10) * 16;
    const dark = noise(i, 37, 11) > 0.5;
    context.fillStyle = dark ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.05)';
    context.beginPath();
    context.arc(x, y, r, 0, Math.PI * 2);
    context.fill();
  }

  speckle(context, size, 16, 12);
  return finish(element, 1 / 9, 1 / 9);
}
