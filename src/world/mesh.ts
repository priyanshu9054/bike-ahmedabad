/**
 * Turns tile features into raw vertex buffers.
 *
 * This module is deliberately free of three.js imports so it can run inside a
 * worker: it speaks only `Float32Array`s, which transfer to the main thread
 * without a copy. One tile becomes one buffer set, and therefore one draw call,
 * with material differences carried in per-vertex colour.
 */

import {
  AREA_COLOURS,
  BUILDING_COLOURS,
  ROAD_COLOURS,
  WATER_COLOURS,
  type AreaKind,
  type BuildingKind,
  type RoadKind,
} from '@/world/features';
import type { WaterBody } from '@/world/water';
import type { GroundPoint } from '@/world/geo';
import type { Area, Building, Road, TileData } from '@/world/tiles';

/** Non-indexed triangle soup: three floats per vertex, three vertices per triangle. */
export interface GeometryBuffers {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
}

export interface TileGeometry {
  readonly buildings: GeometryBuffers;
  readonly roads: GeometryBuffers;
  readonly areas: GeometryBuffers;
}

/**
 * The vertical stack, bottom to top. Everything flat lives in its own slice so
 * nothing ever z-fights: the backdrop plane is at -0.30 (see `environment`),
 * then land cover, then water, then roads. Buildings start below the backdrop
 * so no gap is ever visible under a wall.
 */
const AREA_HEIGHT_M = -0.2;
const WATER_HEIGHT_M = -0.1;
const ROAD_HEIGHT_M = 0.03;
const BUILDING_BASE_M = -0.35;

/** Signed area doubled. Positive means counter-clockwise in our x/z plane. */
function signedArea2(ring: readonly GroundPoint[]): number {
  let total = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const current = ring[i];
    const previous = ring[j];
    if (current === undefined || previous === undefined) continue;
    total += previous.x * current.z - current.x * previous.z;
  }
  return total;
}

function isConvex(a: GroundPoint, b: GroundPoint, c: GroundPoint): boolean {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x) > 0;
}

function containsPoint(a: GroundPoint, b: GroundPoint, c: GroundPoint, p: GroundPoint): boolean {
  const d1 = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
  const d2 = (c.x - b.x) * (p.z - b.z) - (c.z - b.z) * (p.x - b.x);
  const d3 = (a.x - c.x) * (p.z - c.z) - (a.z - c.z) * (p.x - c.x);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

/**
 * Ear-clipping triangulation of a simple polygon, returning index triples into
 * `ring`. OSM footprints are occasionally self-intersecting; rather than fail,
 * we fall back to a triangle fan, which for a roof seen from street level is
 * indistinguishable from correct.
 *
 * Triples are wound to face +y, so the caps built from them survive back-face
 * culling. Every caller uses these for a horizontal surface looked at from
 * above — a roof or a water body — so the contract belongs here rather than at
 * each call site.
 */
export function triangulate(ring: readonly GroundPoint[]): number[] {
  if (ring.length < 3) return [];

  // Work counter-clockwise so `isConvex` has a consistent meaning.
  const indices = ring.map((_, index) => index);
  if (signedArea2(ring) < 0) indices.reverse();

  const triangles: number[] = [];
  let guard = indices.length * indices.length;

  while (indices.length > 3 && guard-- > 0) {
    let clipped = false;

    for (let i = 0; i < indices.length; i++) {
      const prevIndex = indices[(i + indices.length - 1) % indices.length];
      const earIndex = indices[i];
      const nextIndex = indices[(i + 1) % indices.length];
      if (prevIndex === undefined || earIndex === undefined || nextIndex === undefined) continue;

      const a = ring[prevIndex];
      const b = ring[earIndex];
      const c = ring[nextIndex];
      if (a === undefined || b === undefined || c === undefined) continue;
      if (!isConvex(a, b, c)) continue;

      const blocked = indices.some((other) => {
        if (other === prevIndex || other === earIndex || other === nextIndex) return false;
        const point = ring[other];
        return point !== undefined && containsPoint(a, b, c, point);
      });
      if (blocked) continue;

      triangles.push(prevIndex, earIndex, nextIndex);
      indices.splice(i, 1);
      clipped = true;
      break;
    }

    if (!clipped) break;
  }

  if (indices.length === 3) {
    const [a, b, c] = indices;
    if (a !== undefined && b !== undefined && c !== undefined) triangles.push(a, b, c);
  } else if (indices.length > 3) {
    const anchor = indices[0];
    if (anchor !== undefined) {
      for (let i = 1; i + 1 < indices.length; i++) {
        const b = indices[i];
        const c = indices[i + 1];
        if (b !== undefined && c !== undefined) triangles.push(anchor, b, c);
      }
    }
  }

  // Clipping runs counter-clockwise in the 2D x/z plane, where z grows
  // southward. Viewed from +y that reads as clockwise, which three.js culls as
  // a back face — a river that renders as bare ground. Flip on the way out.
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const middle = triangles[i + 1];
    const last = triangles[i + 2];
    if (middle === undefined || last === undefined) continue;
    triangles[i + 1] = last;
    triangles[i + 2] = middle;
  }

  return triangles;
}

/** Growable triangle-soup accumulator. */
class SoupBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];

  addTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
  ): void {
    this.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.colors.push(r, g, b, r, g, b, r, g, b);
  }

  /**
   * As {@link addTriangle}, but with a brightness scale per vertex. Used for
   * the baked occlusion that darkens a wall where it meets the ground.
   */
  addShadedTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    sa: number,
    sb: number,
    sc: number,
  ): void {
    this.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.colors.push(r * sa, g * sa, b * sa, r * sb, g * sb, b * sb, r * sc, g * sc, b * sc);
  }

  build(): GeometryBuffers {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      colors: new Float32Array(this.colors),
    };
  }
}

/** Unpack a 0xRRGGBB colour into linear-ish 0..1 components. */
function unpackColour(hex: number): [number, number, number] {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}

/** Walls get a slight shade so facades read apart from roofs under flat light. */
const WALL_SHADE = 0.86;

/**
 * Baked contact occlusion. A wall is darkest where it meets the ground and
 * recovers by {@link AO_HEIGHT_M}, which is the cheap stand-in for the bounced
 * light a street never gets down at pavement level.
 */
const AO_GROUND_SHADE = 0.62;
const AO_HEIGHT_M = 4;

/** Occlusion factor at a given height up a wall. */
function contactShade(height: number): number {
  const t = Math.min(1, Math.max(0, height / AO_HEIGHT_M));
  return AO_GROUND_SHADE + (1 - AO_GROUND_SHADE) * t;
}

function addBuilding(soup: SoupBuilder, building: Building): void {
  const ring = building.footprint;
  if (ring.length < 3) return;

  const height = Math.max(2, building.height);
  const [r, g, b] = unpackColour(
    BUILDING_COLOURS[building.kind as BuildingKind] ?? BUILDING_COLOURS[0],
  );

  // Walls: one quad per edge, outward normal from the edge direction.
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const c = ring[(i + 1) % ring.length];
    if (a === undefined || c === undefined) continue;

    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) continue;

    const nx = dz / length;
    const nz = -dx / length;
    const wr = r * WALL_SHADE;
    const wg = g * WALL_SHADE;
    const wb = b * WALL_SHADE;

    const low = contactShade(0);
    const high = contactShade(height);

    // prettier-ignore
    soup.addShadedTriangle(
      a.x, BUILDING_BASE_M, a.z, c.x, BUILDING_BASE_M, c.z, c.x, height, c.z,
      nx, 0, nz, wr, wg, wb, low, low, high,
    );
    // prettier-ignore
    soup.addShadedTriangle(
      a.x, BUILDING_BASE_M, a.z, c.x, height, c.z, a.x, height, a.z,
      nx, 0, nz, wr, wg, wb, low, high, high,
    );
  }

  // Roof: flat cap at the building height.
  const roof = triangulate(ring);
  for (let i = 0; i + 2 < roof.length; i += 3) {
    const ia = roof[i];
    const ib = roof[i + 1];
    const ic = roof[i + 2];
    if (ia === undefined || ib === undefined || ic === undefined) continue;

    const a = ring[ia];
    const bPoint = ring[ib];
    const c = ring[ic];
    if (a === undefined || bPoint === undefined || c === undefined) continue;

    soup.addTriangle(
      a.x,
      height,
      a.z,
      bPoint.x,
      height,
      bPoint.z,
      c.x,
      height,
      c.z,
      0,
      1,
      0,
      r,
      g,
      b,
    );
  }
}

/**
 * Lay a flat ribbon along a centreline. Offsets use the averaged normal of the
 * two adjoining segments, so corners join without a visible notch.
 */
function addRoad(soup: SoupBuilder, road: Road): void {
  const line = road.centreline;
  if (line.length < 2) return;

  const half = Math.max(1, road.width) / 2;
  const [r, g, b] = unpackColour(ROAD_COLOURS[road.kind as RoadKind] ?? ROAD_COLOURS[0]);

  const left: GroundPoint[] = [];
  const right: GroundPoint[] = [];

  for (let i = 0; i < line.length; i++) {
    const point = line[i];
    if (point === undefined) continue;

    const before = line[i - 1] ?? point;
    const after = line[i + 1] ?? point;

    const dx = after.x - before.x;
    const dz = after.z - before.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) continue;

    const nx = dz / length;
    const nz = -dx / length;
    left.push({ x: point.x + nx * half, z: point.z + nz * half });
    right.push({ x: point.x - nx * half, z: point.z - nz * half });
  }

  for (let i = 0; i + 1 < left.length; i++) {
    const l0 = left[i];
    const l1 = left[i + 1];
    const r0 = right[i];
    const r1 = right[i + 1];
    if (l0 === undefined || l1 === undefined || r0 === undefined || r1 === undefined) continue;

    soup.addTriangle(
      l0.x,
      ROAD_HEIGHT_M,
      l0.z,
      r0.x,
      ROAD_HEIGHT_M,
      r0.z,
      r1.x,
      ROAD_HEIGHT_M,
      r1.z,
      0,
      1,
      0,
      r,
      g,
      b,
    );
    soup.addTriangle(
      l0.x,
      ROAD_HEIGHT_M,
      l0.z,
      r1.x,
      ROAD_HEIGHT_M,
      r1.z,
      l1.x,
      ROAD_HEIGHT_M,
      l1.z,
      0,
      1,
      0,
      r,
      g,
      b,
    );
  }
}

/** Flat cap over a water outline, triangulated like a roof. */
function addWater(soup: SoupBuilder, pool: WaterBody): void {
  const ring = pool.outline;
  if (ring.length < 3) return;

  const [r, g, b] = unpackColour(WATER_COLOURS[pool.kind] ?? WATER_COLOURS[0]);

  const surface = triangulate(ring);
  for (let i = 0; i + 2 < surface.length; i += 3) {
    const ia = surface[i];
    const ib = surface[i + 1];
    const ic = surface[i + 2];
    if (ia === undefined || ib === undefined || ic === undefined) continue;

    const a = ring[ia];
    const bPoint = ring[ib];
    const c = ring[ic];
    if (a === undefined || bPoint === undefined || c === undefined) continue;

    soup.addTriangle(
      a.x,
      WATER_HEIGHT_M,
      a.z,
      bPoint.x,
      WATER_HEIGHT_M,
      bPoint.z,
      c.x,
      WATER_HEIGHT_M,
      c.z,
      0,
      1,
      0,
      r,
      g,
      b,
    );
  }
}

/** Flat cap over a land-cover outline. */
function addArea(soup: SoupBuilder, area: Area): void {
  const ring = area.outline;
  if (ring.length < 3) return;

  const [r, g, b] = unpackColour(AREA_COLOURS[area.kind as AreaKind] ?? AREA_COLOURS[0]);

  const surface = triangulate(ring);
  for (let i = 0; i + 2 < surface.length; i += 3) {
    const ia = surface[i];
    const ib = surface[i + 1];
    const ic = surface[i + 2];
    if (ia === undefined || ib === undefined || ic === undefined) continue;

    const a = ring[ia];
    const bPoint = ring[ib];
    const c = ring[ic];
    if (a === undefined || bPoint === undefined || c === undefined) continue;

    // prettier-ignore
    soup.addTriangle(
      a.x, AREA_HEIGHT_M, a.z,
      bPoint.x, AREA_HEIGHT_M, bPoint.z,
      c.x, AREA_HEIGHT_M, c.z,
      0, 1, 0, r, g, b,
    );
  }
}

/** Build the single mesh covering every water body in the city. */
export function buildWaterGeometry(bodies: readonly WaterBody[]): GeometryBuffers {
  const soup = new SoupBuilder();
  for (const pool of bodies) addWater(soup, pool);
  return soup.build();
}

/** Build both meshes for one tile. */
export function buildTileGeometry(tile: TileData): TileGeometry {
  const buildings = new SoupBuilder();
  for (const building of tile.buildings) addBuilding(buildings, building);

  const roads = new SoupBuilder();
  for (const road of tile.roads) addRoad(roads, road);

  const areas = new SoupBuilder();
  for (const area of tile.areas) addArea(areas, area);

  return { buildings: buildings.build(), roads: roads.build(), areas: areas.build() };
}
