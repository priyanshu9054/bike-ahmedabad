/**
 * Tile addressing and the binary tile format.
 *
 * The city is cut into a fixed grid of {@link TILE_SIZE_M} squares, indexed
 * from the south-west corner of {@link CITY_BOUNDS}. Each tile is a standalone
 * `.bin` file so the browser can fetch only what is near the rider and the HTTP
 * cache can keep it.
 *
 * ## Format (little-endian)
 *
 * ```text
 * header  magic u32 'AHMD' | version u16 | buildings u16 | roads u16
 *         | areas u16 | pad u32
 * feature value u16 | kind u8 | pad u8 | points u16 | points * (x i16, z i16)
 * ```
 *
 * Buildings are listed first, then roads, then land-cover areas. Every feature
 * shares one 6-byte prologue; `value` carries height in decimetres for a
 * building, width in decimetres for a road, and nothing for an area.
 *
 * Rivers and lakes are deliberately absent: the Sabarmati is one polygon some
 * 7 km long, which would overflow a tile-local `i16`, and there are few enough
 * water bodies city-wide to ship as a single file. See `world/water.ts`.
 *
 * Coordinates are decimetres relative to the tile's south-west corner, stored
 * as `i16`. That gives 10 cm precision and a ±3.2 km range, so a building whose
 * centroid lands in this tile can spill across the edge without overflowing.
 */

import { CITY_BOUNDS, TILE_SIZE_M } from '@/config/city';
import { project, type GroundPoint } from '@/world/geo';

/** `'AHMD'` as a little-endian u32. */
export const TILE_MAGIC = 0x444d4841;
export const TILE_VERSION = 2;
export const HEADER_BYTES = 16;

/** Decimetres per unit of the stored i16 coordinates. */
const DM_PER_METRE = 10;

/** Bytes in each feature's prologue, before its points. */
const FEATURE_HEADER_BYTES = 6;

export type FeatureKind = number;

export interface TileId {
  readonly tx: number;
  readonly tz: number;
}

export interface Building {
  /** Height in metres. */
  readonly height: number;
  readonly kind: FeatureKind;
  /** Closed footprint ring in local ground metres. */
  readonly footprint: readonly GroundPoint[];
}

export interface Road {
  /** Carriageway width in metres. */
  readonly width: number;
  readonly kind: FeatureKind;
  /** Centreline in local ground metres. */
  readonly centreline: readonly GroundPoint[];
}

/** A patch of land cover: a park, a block, the riverbed. */
export interface Area {
  readonly kind: FeatureKind;
  /** Closed outline in local ground metres. */
  readonly outline: readonly GroundPoint[];
}

export interface TileData {
  readonly id: TileId;
  readonly buildings: readonly Building[];
  readonly roads: readonly Road[];
  readonly areas: readonly Area[];
}

/** South-west corner of the tile grid, in local ground metres. */
const GRID_ORIGIN = project({ lat: CITY_BOUNDS.minLat, lon: CITY_BOUNDS.minLon });

/** Number of tiles spanning the playable area. */
export const GRID_SIZE = (() => {
  const northEast = project({ lat: CITY_BOUNDS.maxLat, lon: CITY_BOUNDS.maxLon });
  return {
    x: Math.ceil((northEast.x - GRID_ORIGIN.x) / TILE_SIZE_M),
    // North is -z, so the north-east corner has the smaller z.
    z: Math.ceil((GRID_ORIGIN.z - northEast.z) / TILE_SIZE_M),
  };
})();

/** South-west corner of a tile, in local ground metres. */
export function tileOrigin({ tx, tz }: TileId): GroundPoint {
  return {
    x: GRID_ORIGIN.x + tx * TILE_SIZE_M,
    z: GRID_ORIGIN.z - tz * TILE_SIZE_M,
  };
}

/** The tile containing a ground point. */
export function tileAt({ x, z }: GroundPoint): TileId {
  return {
    tx: Math.floor((x - GRID_ORIGIN.x) / TILE_SIZE_M),
    tz: Math.floor((GRID_ORIGIN.z - z) / TILE_SIZE_M),
  };
}

export function isInsideGrid({ tx, tz }: TileId): boolean {
  return tx >= 0 && tz >= 0 && tx < GRID_SIZE.x && tz < GRID_SIZE.z;
}

export function tileKey({ tx, tz }: TileId): string {
  return `${tx}_${tz}`;
}

/** Path of a tile's data file, relative to the site root. */
export function tilePath(id: TileId): string {
  return `city/${tileKey(id)}.bin`;
}

/**
 * Tiles within `radius` of `centre`, nearest first, clipped to the grid.
 * Ordering lets the loader prioritise what the rider will reach soonest.
 */
export function tilesWithin(centre: GroundPoint, radius: number): TileId[] {
  const middle = tileAt(centre);
  const span = Math.ceil(radius / TILE_SIZE_M);
  const found: { id: TileId; distance: number }[] = [];

  for (let dz = -span; dz <= span; dz++) {
    for (let dx = -span; dx <= span; dx++) {
      const id = { tx: middle.tx + dx, tz: middle.tz + dz };
      if (!isInsideGrid(id)) continue;

      // Distance to the tile's centre, which is good enough for ordering.
      const origin = tileOrigin(id);
      const distance = Math.hypot(
        origin.x + TILE_SIZE_M / 2 - centre.x,
        origin.z - TILE_SIZE_M / 2 - centre.z,
      );
      if (distance <= radius + TILE_SIZE_M) found.push({ id, distance });
    }
  }

  found.sort((a, b) => a.distance - b.distance);
  return found.map((entry) => entry.id);
}

export class TileFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TileFormatError';
  }
}

/** Serialise one tile. Coordinates are quantised to 10 cm. */
export function encodeTile(data: TileData): ArrayBuffer {
  const origin = tileOrigin(data.id);

  let bytes = HEADER_BYTES;
  for (const building of data.buildings)
    bytes += FEATURE_HEADER_BYTES + building.footprint.length * 4;
  for (const road of data.roads) bytes += FEATURE_HEADER_BYTES + road.centreline.length * 4;
  for (const area of data.areas) bytes += FEATURE_HEADER_BYTES + area.outline.length * 4;

  const buffer = new ArrayBuffer(bytes);
  const view = new DataView(buffer);

  view.setUint32(0, TILE_MAGIC, true);
  view.setUint16(4, TILE_VERSION, true);
  view.setUint16(6, data.buildings.length, true);
  view.setUint16(8, data.roads.length, true);
  view.setUint16(10, data.areas.length, true);
  view.setUint32(12, 0, true);

  let at = HEADER_BYTES;

  const writeFeature = (value: number, kind: FeatureKind, points: readonly GroundPoint[]): void => {
    view.setUint16(at, Math.min(0xffff, Math.round(value * DM_PER_METRE)), true);
    view.setUint8(at + 2, kind);
    view.setUint8(at + 3, 0);
    view.setUint16(at + 4, points.length, true);
    at += FEATURE_HEADER_BYTES;

    for (const point of points) {
      view.setInt16(at, Math.round((point.x - origin.x) * DM_PER_METRE), true);
      view.setInt16(at + 2, Math.round((point.z - origin.z) * DM_PER_METRE), true);
      at += 4;
    }
  };

  for (const building of data.buildings) {
    writeFeature(building.height, building.kind, building.footprint);
  }
  for (const road of data.roads) writeFeature(road.width, road.kind, road.centreline);
  for (const area of data.areas) writeFeature(0, area.kind, area.outline);

  return buffer;
}

/** Parse one tile. Throws {@link TileFormatError} on a bad or truncated file. */
export function decodeTile(id: TileId, buffer: ArrayBuffer): TileData {
  if (buffer.byteLength < HEADER_BYTES) {
    throw new TileFormatError(`tile ${tileKey(id)} is shorter than its header`);
  }

  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== TILE_MAGIC) {
    throw new TileFormatError(`tile ${tileKey(id)} has a bad magic number`);
  }

  const version = view.getUint16(4, true);
  if (version !== TILE_VERSION) {
    throw new TileFormatError(
      `tile ${tileKey(id)} is version ${version}, expected ${TILE_VERSION}`,
    );
  }

  const buildingCount = view.getUint16(6, true);
  const roadCount = view.getUint16(8, true);
  const areaCount = view.getUint16(10, true);
  const origin = tileOrigin(id);

  let at = HEADER_BYTES;

  const readFeature = (): { value: number; kind: FeatureKind; points: GroundPoint[] } => {
    if (at + FEATURE_HEADER_BYTES > buffer.byteLength) {
      throw new TileFormatError(`tile ${tileKey(id)} ends mid-feature`);
    }

    const value = view.getUint16(at, true) / DM_PER_METRE;
    const kind = view.getUint8(at + 2);
    const count = view.getUint16(at + 4, true);
    at += FEATURE_HEADER_BYTES;

    if (at + count * 4 > buffer.byteLength) {
      throw new TileFormatError(`tile ${tileKey(id)} ends mid-feature`);
    }

    const points: GroundPoint[] = new Array<GroundPoint>(count);
    for (let i = 0; i < count; i++) {
      points[i] = {
        x: origin.x + view.getInt16(at, true) / DM_PER_METRE,
        z: origin.z + view.getInt16(at + 2, true) / DM_PER_METRE,
      };
      at += 4;
    }

    return { value, kind, points };
  };

  const buildings: Building[] = new Array<Building>(buildingCount);
  for (let i = 0; i < buildingCount; i++) {
    const { value, kind, points } = readFeature();
    buildings[i] = { height: value, kind, footprint: points };
  }

  const roads: Road[] = new Array<Road>(roadCount);
  for (let i = 0; i < roadCount; i++) {
    const { value, kind, points } = readFeature();
    roads[i] = { width: value, kind, centreline: points };
  }

  const areas: Area[] = new Array<Area>(areaCount);
  for (let i = 0; i < areaCount; i++) {
    const { kind, points } = readFeature();
    areas[i] = { kind, outline: points };
  }

  return { id, buildings, roads, areas };
}
