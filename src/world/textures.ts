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

import { RepeatWrapping, SRGBColorSpace, Texture } from 'three';

/** One window bay: 2.4 m across, one storey tall. */
const BAY_WIDTH_M = 2.4;
const STOREY_M = 3.2;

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
 * A facade bay: window, sill, and the wall around it.
 *
 * The window is dark rather than reflective because these are Lambert-lit
 * boxes seen from a bike — what matters is that a building has a grid of
 * openings and a floor line, not that the glass is convincing.
 */
export function facadeTexture(): Texture {
  const size = 128;
  const { element, context } = canvas(size);

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);

  // Floor line along the bottom of the bay.
  context.fillStyle = 'rgba(0, 0, 0, 0.17)';
  context.fillRect(0, size - 7, size, 7);
  context.fillStyle = 'rgba(255, 255, 255, 0.55)';
  context.fillRect(0, size - 11, size, 4);

  // The opening, inset from the bay so neighbouring windows keep a pier.
  const left = Math.round(size * 0.26);
  const width = Math.round(size * 0.48);
  const top = Math.round(size * 0.2);
  const height = Math.round(size * 0.46);

  context.fillStyle = 'rgba(0, 0, 0, 0.52)';
  context.fillRect(left, top, width, height);

  // Reveal on the sunlit side and a sill under it, which is what gives the
  // opening depth without any geometry.
  context.fillStyle = 'rgba(255, 255, 255, 0.5)';
  context.fillRect(left - 3, top, 3, height);
  context.fillRect(left - 4, top + height, width + 8, 4);

  speckle(context, size, 10, 1);
  return finish(element, 1 / BAY_WIDTH_M, 1 / STOREY_M);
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
