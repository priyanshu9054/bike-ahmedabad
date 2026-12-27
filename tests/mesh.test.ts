import { describe, expect, it } from 'vitest';

import { AreaKind, BuildingKind, RoadKind } from '@/world/features';
import type { GroundPoint } from '@/world/geo';
import { buildTileGeometry, triangulate } from '@/world/mesh';
import type { TileData } from '@/world/tiles';

const SQUARE: GroundPoint[] = [
  { x: 0, z: 0 },
  { x: 10, z: 0 },
  { x: 10, z: 10 },
  { x: 0, z: 10 },
];

/** An L, which has one reflex vertex and so cannot be fan-triangulated blindly. */
const L_SHAPE: GroundPoint[] = [
  { x: 0, z: 0 },
  { x: 20, z: 0 },
  { x: 20, z: 8 },
  { x: 8, z: 8 },
  { x: 8, z: 20 },
  { x: 0, z: 20 },
];

/** Area of a triangle fan built from an index list. */
function triangulatedArea(ring: readonly GroundPoint[], indices: readonly number[]): number {
  let total = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = ring[indices[i] ?? -1];
    const b = ring[indices[i + 1] ?? -1];
    const c = ring[indices[i + 2] ?? -1];
    if (a === undefined || b === undefined || c === undefined) continue;
    total += Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)) / 2;
  }
  return total;
}

/**
 * Upward component of a triangle's face normal. Positive means the face is
 * wound to be seen from above, which is the only way a cap survives culling.
 */
function upwardNormal(
  ring: readonly GroundPoint[],
  indices: readonly number[],
  at: number,
): number {
  const a = ring[indices[at] ?? -1];
  const b = ring[indices[at + 1] ?? -1];
  const c = ring[indices[at + 2] ?? -1];
  if (a === undefined || b === undefined || c === undefined) return 0;
  return (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
}

describe('triangulate', () => {
  it('ignores degenerate rings', () => {
    expect(triangulate([])).toEqual([]);
    expect(triangulate([{ x: 0, z: 0 }])).toEqual([]);
    expect(triangulate(SQUARE.slice(0, 2))).toEqual([]);
  });

  it('cuts a square into two triangles', () => {
    const indices = triangulate(SQUARE);
    expect(indices).toHaveLength(6);
    expect(triangulatedArea(SQUARE, indices)).toBeCloseTo(100, 6);
  });

  it('produces n-2 triangles for a convex ring', () => {
    const pentagon: GroundPoint[] = [
      { x: 0, z: 0 },
      { x: 10, z: -4 },
      { x: 18, z: 4 },
      { x: 9, z: 12 },
      { x: -2, z: 7 },
    ];
    expect(triangulate(pentagon)).toHaveLength((pentagon.length - 2) * 3);
  });

  it('preserves the area of a concave ring', () => {
    const indices = triangulate(L_SHAPE);
    // The L is 20x8 plus 8x12 = 160 + 96.
    expect(triangulatedArea(L_SHAPE, indices)).toBeCloseTo(256, 6);
  });

  it('gives the same result whichever way the ring winds', () => {
    const clockwise = [...SQUARE].reverse();
    expect(triangulatedArea(clockwise, triangulate(clockwise))).toBeCloseTo(100, 6);
  });

  it('winds every triangle to face upwards', () => {
    // A cap wound the other way is invisible: three.js culls it, and the
    // Sabarmati renders as bare ground.
    for (const ring of [SQUARE, [...SQUARE].reverse(), L_SHAPE]) {
      const indices = triangulate(ring);
      expect(indices.length).toBeGreaterThan(0);
      for (let at = 0; at + 2 < indices.length; at += 3) {
        expect(upwardNormal(ring, indices, at)).toBeGreaterThan(0);
      }
    }
  });

  it('returns indices that are all in range', () => {
    for (const index of triangulate(L_SHAPE)) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(L_SHAPE.length);
    }
  });
});

describe('buildTileGeometry', () => {
  const tile: TileData = {
    id: { tx: 0, tz: 0 },
    buildings: [{ height: 12, kind: BuildingKind.Residential, footprint: SQUARE }],
    roads: [
      {
        width: 8,
        kind: RoadKind.Residential,
        centreline: [
          { x: 0, z: 40 },
          { x: 50, z: 40 },
          { x: 100, z: 45 },
        ],
      },
    ],
    areas: [{ kind: AreaKind.Park, outline: L_SHAPE }],
  };

  it('emits matching position, normal and colour counts', () => {
    const { buildings, roads } = buildTileGeometry(tile);

    for (const buffers of [buildings, roads]) {
      expect(buffers.positions.length).toBe(buffers.normals.length);
      expect(buffers.positions.length).toBe(buffers.colors.length);
      // Three floats per vertex, three vertices per triangle.
      expect(buffers.positions.length % 9).toBe(0);
    }
  });

  it('builds a wall quad per upper storey per edge', () => {
    const { buildings } = buildTileGeometry(tile);
    // The fixture is 12 m tall, so four storeys at 3.2 m apiece. The ground
    // one is a shopfront and the roof is its own cap, so three remain here:
    // 4 edges x 3 storeys x 2 triangles, at 9 floats each.
    const storeys = Math.round(12 / 3.2);
    expect(buildings.positions.length).toBe(4 * (storeys - 1) * 2 * 9);
  });

  it('puts the ground storey in the shopfront buffer, down to the base', () => {
    const { shopfronts } = buildTileGeometry(tile);

    expect(shopfronts.positions.length).toBe(4 * 2 * 9);

    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 1; i < shopfronts.positions.length; i += 3) {
      const y = shopfronts.positions[i] ?? 0;
      lowest = Math.min(lowest, y);
      highest = Math.max(highest, y);
    }

    // Still sunk below the backdrop so no gap shows at the pavement, and
    // reaching exactly one storey up.
    expect(lowest).toBeCloseTo(-0.35, 6);
    expect(highest).toBeCloseTo(3, 6);
  });

  it('caps the roof in its own buffer, flat at the building height', () => {
    // Roofs carry the same world-space UVs as the walls, so sharing a mesh
    // would land the facade sheet on them and turn every roof into a window
    // lying on its back.
    const { roofs } = buildTileGeometry(tile);

    expect(roofs.positions.length).toBe(2 * 9);
    for (let i = 1; i < roofs.positions.length; i += 3) {
      expect(roofs.positions[i]).toBeCloseTo(12, 6);
    }
  });

  it('tints buildings apart from one another', () => {
    // Two identical buildings in different places must not come out the same
    // colour, or a terrace reads as one slab.
    const near = buildTileGeometry({
      ...tile,
      buildings: [{ height: 12, kind: BuildingKind.Residential, footprint: SQUARE }],
    });
    const far = buildTileGeometry({
      ...tile,
      buildings: [
        {
          height: 12,
          kind: BuildingKind.Residential,
          footprint: SQUARE.map((p) => ({ x: p.x + 400, z: p.z + 400 })),
        },
      ],
    });

    expect(near.buildings.colors[0]).not.toBeCloseTo(far.buildings.colors[0] ?? -1, 5);
  });

  it('starts the upper walls at the shopfront and extrudes to the height', () => {
    const { buildings } = buildTileGeometry(tile);

    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 1; i < buildings.positions.length; i += 3) {
      const y = buildings.positions[i] ?? 0;
      lowest = Math.min(lowest, y);
      highest = Math.max(highest, y);
    }

    // The shopfront below carries the wall down past the backdrop, so the
    // upper walls begin exactly where it ends.
    expect(lowest).toBeCloseTo(3, 6);
    expect(highest).toBeCloseTo(12, 6);
  });

  it('lays land cover flat, below the water and the roads', () => {
    const { areas } = buildTileGeometry(tile);

    expect(areas.positions.length).toBeGreaterThan(0);
    for (let i = 1; i < areas.positions.length; i += 3) {
      expect(areas.positions[i]).toBeCloseTo(-0.2, 6);
    }
  });

  it('winds land cover to face the sky', () => {
    const { areas } = buildTileGeometry(tile);

    for (let i = 0; i + 8 < areas.positions.length; i += 9) {
      const ax = areas.positions[i] ?? 0;
      const az = areas.positions[i + 2] ?? 0;
      const bx = areas.positions[i + 3] ?? 0;
      const bz = areas.positions[i + 5] ?? 0;
      const cx = areas.positions[i + 6] ?? 0;
      const cz = areas.positions[i + 8] ?? 0;
      expect((bz - az) * (cx - ax) - (bx - ax) * (cz - az)).toBeGreaterThan(0);
    }
  });

  it('keeps a narrow lane flat, with no kerb or pavement', () => {
    // Below the paved threshold a street is just a surface between two
    // walls, which is what the lanes of the old city actually are.
    const { roads } = buildTileGeometry({
      ...tile,
      roads: [
        {
          width: 4,
          kind: RoadKind.Lane,
          centreline: [
            { x: 0, z: 40 },
            { x: 60, z: 40 },
          ],
        },
      ],
    });

    expect(roads.positions.length).toBeGreaterThan(0);
    for (let i = 1; i < roads.positions.length; i += 3) {
      expect(roads.positions[i]).toBeCloseTo(0.03, 6);
    }
  });

  it('raises a pavement behind a kerb on a wide street', () => {
    const { roads } = buildTileGeometry({
      ...tile,
      roads: [
        {
          width: 11,
          kind: RoadKind.Secondary,
          centreline: [
            { x: 0, z: 40 },
            { x: 60, z: 40 },
          ],
        },
      ],
    });

    let carriageway = 0;
    let pavement = 0;
    let highest = -Infinity;

    for (let i = 1; i < roads.positions.length; i += 3) {
      const y = roads.positions[i] ?? 0;
      highest = Math.max(highest, y);
      if (Math.abs(y - 0.03) < 1e-6) carriageway++;
      if (Math.abs(y - 0.14) < 1e-6) pavement++;
      // Nothing may sit below the tarmac or above the kerb.
      expect(y).toBeGreaterThanOrEqual(0.03 - 1e-6);
      expect(y).toBeLessThanOrEqual(0.14 + 1e-6);
    }

    expect(carriageway).toBeGreaterThan(0);
    expect(pavement).toBeGreaterThan(0);
    expect(highest).toBeCloseTo(0.14, 6);
  });

  it('produces normalised normals', () => {
    const { buildings } = buildTileGeometry(tile);

    for (let i = 0; i + 2 < buildings.normals.length; i += 3) {
      const length = Math.hypot(
        buildings.normals[i] ?? 0,
        buildings.normals[i + 1] ?? 0,
        buildings.normals[i + 2] ?? 0,
      );
      expect(length).toBeCloseTo(1, 6);
    }
  });

  it('returns empty buffers for an empty tile', () => {
    const { buildings, roads } = buildTileGeometry({
      id: { tx: 0, tz: 0 },
      buildings: [],
      roads: [],
      areas: [],
    });
    expect(buildings.positions).toHaveLength(0);
    expect(roads.positions).toHaveLength(0);
  });

  it('enforces a minimum building height so nothing is flat', () => {
    // A building this short is a single storey, so all of it is shopfront
    // and the upper-wall buffer is legitimately empty. The height floor
    // still has to apply, or the roof would sit on the pavement.
    const { buildings, shopfronts, roofs } = buildTileGeometry({
      id: { tx: 0, tz: 0 },
      buildings: [{ height: 0, kind: BuildingKind.Generic, footprint: SQUARE }],
      roads: [],
      areas: [],
    });

    expect(buildings.positions.length).toBe(0);

    let highest = -Infinity;
    for (let i = 1; i < shopfronts.positions.length; i += 3) {
      highest = Math.max(highest, shopfronts.positions[i] ?? 0);
    }
    expect(highest).toBeGreaterThan(1);

    for (let i = 1; i < roofs.positions.length; i += 3) {
      expect(roofs.positions[i]).toBeCloseTo(2, 6);
    }
  });
});
