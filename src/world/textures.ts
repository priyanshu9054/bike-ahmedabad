/**
 * Surface maps: albedo, relief and gloss for every material in the city.
 *
 * Colour alone is what made this look flat. A wall needs relief — the recess
 * a window sits in, the lip of a sill, the mortar between bricks — and that
 * is carried by a normal map, not by paint. Roughness matters nearly as much:
 * glass must not scatter light the way plaster does, and damp tarmac must not
 * look like dry dust.
 *
 * Everything here is a photographed CC0 scan, composited offline by
 * `scripts/models/build-facades.py` or copied by hand from ambientCG. See
 * `public/models/CREDITS.md`.
 *
 * UVs are baked in world-space metres (see `mesh.ts`), so `repeat` is simply
 * the inverse of how large one tile of the pattern is in the world.
 */

import { RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from 'three';

/** One window bay and one storey, in metres. Must match `build-facades.py`. */
const BAY_WIDTH_M = 2.4;
const STOREY_M = 3.2;

/** Bays and storeys across the facade sheet. */
const FACADE_BAYS = 4;
const FACADE_STOREYS = 4;

/** Bays across the shopfront sheet. */
const SHOPFRONT_BAYS = 4;

/** World size of one tile of the road and ground scans. */
const ROAD_TILE_M = 6;
const GROUND_TILE_M = 9;
const ROOF_TILE_M = 7;

export interface SurfaceMaps {
  readonly map: Texture;
  readonly normalMap: Texture;
  readonly roughnessMap: Texture;
}

const loader = new TextureLoader();

function tile(path: string, metres: number, colour: boolean): Texture {
  const texture = loader.load(`textures/${path}`);
  // Only albedo is colour data; relief and gloss are measurements and must
  // not be pushed through the sRGB transfer function.
  if (colour) texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(1 / metres, 1 / metres);
  texture.anisotropy = 8;
  return texture;
}

function surface(name: string, metres: number): SurfaceMaps {
  return {
    map: tile(`${name}.jpg`, metres, true),
    normalMap: tile(`${name}-normal.jpg`, metres, false),
    roughnessMap: tile(`${name}-rough.jpg`, metres, false),
  };
}

/**
 * Walls: photographed brick, plaster and concrete with window bays cut in.
 *
 * Non-square repeat, unlike every other surface here: the sheet is four bays
 * wide by four storeys tall, and a bay is not as tall as it is wide.
 */
export function facadeSurface(): SurfaceMaps {
  const maps = surface('facade', 1);
  for (const texture of [maps.map, maps.normalMap, maps.roughnessMap]) {
    texture.repeat.set(1 / (BAY_WIDTH_M * FACADE_BAYS), 1 / (STOREY_M * FACADE_STOREYS));
  }
  return maps;
}

/**
 * Ground-floor shopfronts: shutters, counters, doors, signboards, plinth.
 *
 * Four bays across and exactly one storey tall, so a building's lowest
 * 3.2 m lands on it squarely.
 */
export function shopfrontSurface(): SurfaceMaps {
  const maps = surface('shopfront', 1);
  for (const texture of [maps.map, maps.normalMap, maps.roughnessMap]) {
    texture.repeat.set(1 / (BAY_WIDTH_M * SHOPFRONT_BAYS), 1 / STOREY_M);
  }
  return maps;
}

/** Tarmac. */
export function roadSurface(): SurfaceMaps {
  return surface('road', ROAD_TILE_M);
}

/** Open ground: dust and scrub. */
export function groundSurface(): SurfaceMaps {
  return surface('ground', GROUND_TILE_M);
}

/**
 * Rooftops.
 *
 * The ground scan again, at a different scale. A flat roof in this city is
 * dust over concrete, which is close enough to the ground it was swept off,
 * and reusing it keeps one more download out of the payload.
 */
export function roofSurface(): SurfaceMaps {
  return surface('ground', ROOF_TILE_M);
}
