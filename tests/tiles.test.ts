import { describe, expect, it } from 'vitest';

import { TILE_SIZE_M } from '@/config/city';
import { AreaKind, BuildingKind, RoadKind } from '@/world/features';
import {
  decodeTile,
  encodeTile,
  GRID_SIZE,
  isInsideGrid,
  TileFormatError,
  tileAt,
  tileKey,
  tileOrigin,
  tilePath,
  tilesWithin,
  type TileData,
} from '@/world/tiles';

const SAMPLE_ID = { tx: 4, tz: 7 };

function sampleTile(): TileData {
  const origin = tileOrigin(SAMPLE_ID);
  return {
    id: SAMPLE_ID,
    buildings: [
      {
        height: 18.4,
        kind: BuildingKind.Residential,
        footprint: [
          { x: origin.x + 10, z: origin.z - 10 },
          { x: origin.x + 30, z: origin.z - 10 },
          { x: origin.x + 30, z: origin.z - 40 },
          { x: origin.x + 10, z: origin.z - 40 },
        ],
      },
    ],
    roads: [
      {
        width: 11.5,
        kind: RoadKind.Secondary,
        centreline: [
          { x: origin.x, z: origin.z - 60 },
          { x: origin.x + 120, z: origin.z - 62 },
          { x: origin.x + 240, z: origin.z - 55 },
        ],
      },
    ],
    areas: [
      {
        kind: AreaKind.Park,
        outline: [
          { x: origin.x + 60, z: origin.z - 100 },
          { x: origin.x + 160, z: origin.z - 100 },
          { x: origin.x + 160, z: origin.z - 180 },
          { x: origin.x + 60, z: origin.z - 180 },
        ],
      },
    ],
  };
}

describe('tile addressing', () => {
  it('round-trips a point through tileAt and tileOrigin', () => {
    const origin = tileOrigin(SAMPLE_ID);
    // A point a little inside the tile must resolve back to that tile.
    const inside = { x: origin.x + 1, z: origin.z - 1 };
    expect(tileAt(inside)).toEqual(SAMPLE_ID);
  });

  it('places the next tile east exactly one tile away', () => {
    const here = tileOrigin({ tx: 2, tz: 2 });
    const east = tileOrigin({ tx: 3, tz: 2 });
    expect(east.x - here.x).toBeCloseTo(TILE_SIZE_M, 6);
  });

  it('advances tz southwards, which is +z', () => {
    const here = tileOrigin({ tx: 2, tz: 2 });
    const south = tileOrigin({ tx: 2, tz: 3 });
    expect(south.z - here.z).toBeCloseTo(-TILE_SIZE_M, 6);
  });

  it('rejects tiles outside the grid', () => {
    expect(isInsideGrid({ tx: 0, tz: 0 })).toBe(true);
    expect(isInsideGrid({ tx: -1, tz: 0 })).toBe(false);
    expect(isInsideGrid({ tx: GRID_SIZE.x, tz: 0 })).toBe(false);
    expect(isInsideGrid({ tx: 0, tz: GRID_SIZE.z })).toBe(false);
  });

  it('builds stable keys and paths', () => {
    expect(tileKey(SAMPLE_ID)).toBe('4_7');
    expect(tilePath(SAMPLE_ID)).toBe('city/4_7.bin');
  });
});

describe('tilesWithin', () => {
  const centre = tileOrigin({ tx: 5, tz: 5 });

  it('returns the containing tile first', () => {
    const [nearest] = tilesWithin({ x: centre.x + 250, z: centre.z - 250 }, 900);
    expect(nearest).toEqual({ tx: 5, tz: 5 });
  });

  it('orders results by distance', () => {
    const found = tilesWithin({ x: centre.x + 250, z: centre.z - 250 }, 1_200);
    const distances = found.map((id) => {
      const origin = tileOrigin(id);
      return Math.hypot(origin.x + 250 - (centre.x + 250), origin.z - 250 - (centre.z - 250));
    });
    const sorted = [...distances].sort((a, b) => a - b);
    expect(distances).toEqual(sorted);
  });

  it('never leaves the grid', () => {
    const corner = tileOrigin({ tx: 0, tz: 0 });
    for (const id of tilesWithin(corner, 2_000)) {
      expect(isInsideGrid(id)).toBe(true);
    }
  });

  it('grows with the radius', () => {
    const near = tilesWithin({ x: centre.x, z: centre.z }, 600).length;
    const far = tilesWithin({ x: centre.x, z: centre.z }, 1_800).length;
    expect(far).toBeGreaterThan(near);
  });
});

describe('tile encoding', () => {
  it('round-trips buildings and roads within the quantisation step', () => {
    const original = sampleTile();
    const decoded = decodeTile(SAMPLE_ID, encodeTile(original));

    expect(decoded.buildings).toHaveLength(1);
    expect(decoded.roads).toHaveLength(1);

    const building = decoded.buildings[0];
    const source = original.buildings[0];
    expect(building).toBeDefined();
    expect(source).toBeDefined();
    if (building === undefined || source === undefined) return;

    expect(building.kind).toBe(source.kind);
    expect(building.height).toBeCloseTo(source.height, 1);
    expect(building.footprint).toHaveLength(4);
    building.footprint.forEach((point, index) => {
      const expected = source.footprint[index];
      expect(expected).toBeDefined();
      if (expected === undefined) return;
      // 10 cm precision, so half a step of error either way.
      expect(point.x).toBeCloseTo(expected.x, 1);
      expect(point.z).toBeCloseTo(expected.z, 1);
    });

    const road = decoded.roads[0];
    const roadSource = original.roads[0];
    if (road === undefined || roadSource === undefined) return;
    expect(road.kind).toBe(roadSource.kind);
    expect(road.width).toBeCloseTo(roadSource.width, 1);
    expect(road.centreline).toHaveLength(3);
  });

  it('round-trips land cover', () => {
    const original = sampleTile();
    const decoded = decodeTile(SAMPLE_ID, encodeTile(original));

    expect(decoded.areas).toHaveLength(1);
    const area = decoded.areas[0];
    const source = original.areas[0];
    if (area === undefined || source === undefined) return;

    expect(area.kind).toBe(source.kind);
    expect(area.outline).toHaveLength(4);
    area.outline.forEach((point, index) => {
      const expected = source.outline[index];
      if (expected === undefined) return;
      expect(point.x).toBeCloseTo(expected.x, 1);
      expect(point.z).toBeCloseTo(expected.z, 1);
    });
  });

  it('handles an empty tile', () => {
    const decoded = decodeTile(
      SAMPLE_ID,
      encodeTile({ id: SAMPLE_ID, buildings: [], roads: [], areas: [] }),
    );
    expect(decoded.buildings).toHaveLength(0);
    expect(decoded.roads).toHaveLength(0);
  });

  it('rejects a buffer that is too short to hold a header', () => {
    expect(() => decodeTile(SAMPLE_ID, new ArrayBuffer(4))).toThrow(TileFormatError);
  });

  it('rejects a bad magic number', () => {
    const buffer = encodeTile(sampleTile());
    new DataView(buffer).setUint32(0, 0xdeadbeef, true);
    expect(() => decodeTile(SAMPLE_ID, buffer)).toThrow(/magic/);
  });

  it('rejects an unknown version', () => {
    const buffer = encodeTile(sampleTile());
    new DataView(buffer).setUint16(4, 99, true);
    expect(() => decodeTile(SAMPLE_ID, buffer)).toThrow(/version 99/);
  });

  it('rejects a truncated file rather than returning half a tile', () => {
    const buffer = encodeTile(sampleTile());
    expect(() => decodeTile(SAMPLE_ID, buffer.slice(0, buffer.byteLength - 8))).toThrow(
      TileFormatError,
    );
  });
});
