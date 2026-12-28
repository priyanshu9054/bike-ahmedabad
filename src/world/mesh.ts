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
  AreaKind,
  BUILDING_COLOURS,
  CAR_KINDS,
  PERSON_KIND_COUNT,
  PropKind,
  ROAD_COLOURS,
  RoadKind,
  WATER_COLOURS,
  type BuildingKind,
} from '@/world/features';
import type { WaterBody } from '@/world/water';
import type { GroundPoint } from '@/world/geo';
import type { Area, Building, Road, TileData } from '@/world/tiles';

/** Non-indexed triangle soup: three floats per vertex, three vertices per triangle. */
export interface GeometryBuffers {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  /**
   * Texture coordinates in metres, projected from world space.
   *
   * Keeping them in metres means a material decides how big its pattern is
   * through `repeat`, and a wall shared between two buildings cannot show a
   * seam: the projection depends only on where a vertex is, never on which
   * feature emitted it.
   */
  readonly uvs: Float32Array;
}

export interface TileGeometry {
  readonly buildings: GeometryBuffers;
  /**
   * Rooftops, split from the walls.
   *
   * They share the walls' world-space UVs, so the facade sheet lands on them
   * too and a roof comes out as a window lying on its back. Their own mesh
   * means their own material.
   */
  readonly roofs: GeometryBuffers;
  /**
   * The ground storey, split from the walls above it.
   *
   * A street at eye level is almost entirely shopfront, and the upper-floor
   * sheet has no shutters, counters or signboards in it. Its own mesh means
   * its own atlas.
   */
  readonly shopfronts: GeometryBuffers;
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

/**
 * Kerb height. A street is not a painted stripe on the ground: the step up to
 * the pavement is the single strongest cue that you are riding in a road
 * rather than across a car park, and it is what every frame of the reference
 * has that ours did not.
 */
const KERB_HEIGHT_M = 0.14;

/** Pavement width either side, in metres. */
const PAVEMENT_M = 2.2;

/** Lane markings sit a hair above the tarmac. */
const MARKING_HEIGHT_M = ROAD_HEIGHT_M + 0.012;

/** Narrower than this and the street is a lane: no pavement, no markings. */
const MIN_PAVED_WIDTH_M = 6;

/** Centre line: metres of paint, then metres of gap. */
const DASH_M = 3;
const DASH_GAP_M = 4.5;

const PAVEMENT_COLOUR = 0x9d9a94;
const KERB_COLOUR = 0xb3afa8;
const MARKING_COLOUR = 0xd8d4c8;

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
    const positions = new Float32Array(this.positions);
    const normals = new Float32Array(this.normals);

    // World-space planar projection: ground-facing surfaces map from the x/z
    // plane, walls from their own tangent and height. Doing it here rather
    // than at each call site keeps every emitter free of texture concerns.
    const uvs = new Float32Array((positions.length / 3) * 2);
    for (let vertex = 0; vertex < positions.length / 3; vertex++) {
      const px = positions[vertex * 3] ?? 0;
      const py = positions[vertex * 3 + 1] ?? 0;
      const pz = positions[vertex * 3 + 2] ?? 0;
      const nx = normals[vertex * 3] ?? 0;
      const ny = normals[vertex * 3 + 1] ?? 0;
      const nz = normals[vertex * 3 + 2] ?? 0;

      if (Math.abs(ny) > 0.7) {
        uvs[vertex * 2] = px;
        uvs[vertex * 2 + 1] = pz;
      } else {
        // Distance along the wall, and height up it.
        uvs[vertex * 2] = px * nz - pz * nx;
        uvs[vertex * 2 + 1] = py;
      }
    }

    return { positions, normals, colors: new Float32Array(this.colors), uvs };
  }
}

/** Unpack a 0xRRGGBB colour into linear-ish 0..1 components. */
function unpackColour(hex: number): [number, number, number] {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}

/** Walls get a slight shade so facades read apart from roofs under flat light. */
const WALL_SHADE = 0.86;

/** Storey height used to band a facade. Matches `METRES_PER_LEVEL`. */
const STOREY_M = 3.2;

/**
 * How much a facade darkens at each floor line.
 *
 * There are no window textures here, so the only thing separating one
 * building from the next is tone. Banding each storey gives a facade the
 * horizontal rhythm of floors, which at bike speed is most of what reads as a
 * building rather than a blank slab.
 */
const STOREY_BAND = 0.1;

/** Spread of the per-building tint, either side of the kind's base colour. */
const TINT_SPREAD = 0.07;

/**
 * Deterministic 0..1 hash of a position. Two buildings on the same street get
 * different tints, and the same building gets the same tint every time.
 */
function hash(x: number, z: number, salt: number): number {
  let h =
    Math.imul(Math.round(x * 4) | 0, 0x27d4eb2d) ^
    Math.imul(Math.round(z * 4) | 0, 0x165667b1) ^
    Math.imul(salt, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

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

function addBuilding(
  soup: SoupBuilder,
  roofSoup: SoupBuilder,
  shopSoup: SoupBuilder,
  building: Building,
): void {
  const ring = building.footprint;
  if (ring.length < 3) return;

  const height = Math.max(2, building.height);
  const anchor = ring[0] ?? { x: 0, z: 0 };

  // A tint per building, so a terrace is not one continuous slab of colour.
  const tint = 1 + (hash(anchor.x, anchor.z, 11) - 0.5) * 2 * TINT_SPREAD;
  const [baseR, baseG, baseB] = unpackColour(
    BUILDING_COLOURS[building.kind as BuildingKind] ?? BUILDING_COLOURS[0],
  );
  const r = Math.min(1, baseR * tint);
  const g = Math.min(1, baseG * tint);
  const b = Math.min(1, baseB * tint);

  const storeys = Math.max(1, Math.round(height / STOREY_M));

  // Walls: one quad per storey per edge, outward normal from the edge direction.
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const c = ring[(i + 1) % ring.length];
    if (a === undefined || c === undefined) continue;

    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) continue;

    // Normal of the wall, matched to the way its triangles are actually
    // wound. These disagreed: the attribute pointed into the building while
    // the faces pointed out. Lambert shading hid it, but screen-space
    // occlusion reads the attribute and saw every wall as back-facing, which
    // marked them fully occluded and rendered the city solid black.
    const nx = -dz / length;
    const nz = dx / length;
    const wr = r * WALL_SHADE;
    const wg = g * WALL_SHADE;
    const wb = b * WALL_SHADE;

    for (let storey = 0; storey < storeys; storey++) {
      const bottom = storey === 0 ? BUILDING_BASE_M : (storey / storeys) * height;
      const top = ((storey + 1) / storeys) * height;
      // The ground storey is a shopfront, not a wall.
      const into = storey === 0 ? shopSoup : soup;

      // Each floor darkens at its sill and lifts towards its head, which is
      // what gives the facade its horizontal rhythm.
      const sill = contactShade(Math.max(0, bottom)) * (1 - STOREY_BAND);
      const head = contactShade(top);

      // prettier-ignore
      into.addShadedTriangle(
        a.x, bottom, a.z, c.x, bottom, c.z, c.x, top, c.z,
        nx, 0, nz, wr, wg, wb, sill, sill, head,
      );
      // prettier-ignore
      into.addShadedTriangle(
        a.x, bottom, a.z, c.x, top, c.z, a.x, top, a.z,
        nx, 0, nz, wr, wg, wb, sill, head, head,
      );
    }
  }

  // Roof: flat cap at the building height, into its own soup.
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

    roofSoup.addTriangle(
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

/** Offsets either side of a centreline, mitred at the corners. */
function offsets(
  line: readonly GroundPoint[],
  distance: number,
): { left: GroundPoint[]; right: GroundPoint[] } {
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
    left.push({ x: point.x + nx * distance, z: point.z + nz * distance });
    right.push({ x: point.x - nx * distance, z: point.z - nz * distance });
  }

  return { left, right };
}

/** A flat ribbon between two rails, at a fixed height. */
function addRibbon(
  soup: SoupBuilder,
  near: readonly GroundPoint[],
  far: readonly GroundPoint[],
  height: number,
  colour: number,
): void {
  const [r, g, b] = unpackColour(colour);

  for (let i = 0; i + 1 < near.length && i + 1 < far.length; i++) {
    const a0 = near[i];
    const a1 = near[i + 1];
    const b0 = far[i];
    const b1 = far[i + 1];
    if (a0 === undefined || a1 === undefined || b0 === undefined || b1 === undefined) continue;

    // prettier-ignore
    soup.addTriangle(a0.x, height, a0.z, b0.x, height, b0.z, b1.x, height, b1.z, 0, 1, 0, r, g, b);
    // prettier-ignore
    soup.addTriangle(a0.x, height, a0.z, b1.x, height, b1.z, a1.x, height, a1.z, 0, 1, 0, r, g, b);
  }
}

/** The vertical face of a kerb, standing along a rail. */
function addKerbFace(
  soup: SoupBuilder,
  rail: readonly GroundPoint[],
  outward: number,
  colour: number,
): void {
  const [r, g, b] = unpackColour(colour);

  for (let i = 0; i + 1 < rail.length; i++) {
    const a = rail[i];
    const c = rail[i + 1];
    if (a === undefined || c === undefined) continue;

    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) continue;

    const nx = (dz / length) * outward;
    const nz = (-dx / length) * outward;

    // prettier-ignore
    soup.addTriangle(
      a.x, ROAD_HEIGHT_M, a.z, c.x, KERB_HEIGHT_M, c.z, c.x, ROAD_HEIGHT_M, c.z,
      nx, 0, nz, r, g, b,
    );
    // prettier-ignore
    soup.addTriangle(
      a.x, ROAD_HEIGHT_M, a.z, a.x, KERB_HEIGHT_M, a.z, c.x, KERB_HEIGHT_M, c.z,
      nx, 0, nz, r, g, b,
    );
  }
}

/** A dashed centre line down the middle of the carriageway. */
function addCentreLine(soup: SoupBuilder, line: readonly GroundPoint[]): void {
  const [r, g, b] = unpackColour(MARKING_COLOUR);
  const halfPaint = 0.075;

  let travelled = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const c = line[i + 1];
    if (a === undefined || c === undefined) continue;

    const length = Math.hypot(c.x - a.x, c.z - a.z);
    if (length < 1e-4) continue;

    const dirX = (c.x - a.x) / length;
    const dirZ = (c.z - a.z) / length;
    const nx = dirZ * halfPaint;
    const nz = -dirX * halfPaint;

    let at = 0;
    while (at < length) {
      // Keep the dash pattern continuous across segment joins.
      const phase = (travelled + at) % (DASH_M + DASH_GAP_M);
      if (phase < DASH_M) {
        const run = Math.min(DASH_M - phase, length - at);
        const sx = a.x + dirX * at;
        const sz = a.z + dirZ * at;
        const ex = a.x + dirX * (at + run);
        const ez = a.z + dirZ * (at + run);

        // prettier-ignore
        soup.addTriangle(
          sx + nx, MARKING_HEIGHT_M, sz + nz, sx - nx, MARKING_HEIGHT_M, sz - nz,
          ex - nx, MARKING_HEIGHT_M, ez - nz, 0, 1, 0, r, g, b,
        );
        // prettier-ignore
        soup.addTriangle(
          sx + nx, MARKING_HEIGHT_M, sz + nz, ex - nx, MARKING_HEIGHT_M, ez - nz,
          ex + nx, MARKING_HEIGHT_M, ez + nz, 0, 1, 0, r, g, b,
        );
        at += run;
      } else {
        at += DASH_M + DASH_GAP_M - phase;
      }
    }

    travelled += length;
  }
}

/**
 * Pavements, kerbs and a centre line, for anything wide enough to have them.
 *
 * Lanes in the old city have none of this — they are a surface between two
 * walls, which is exactly right — so the threshold keeps them clear.
 */
function addStreetFurniture(soup: SoupBuilder, road: Road): void {
  if (road.width < MIN_PAVED_WIDTH_M) return;
  if (road.kind === RoadKind.Footway || road.kind === RoadKind.Cycleway) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const half = Math.max(1, road.width) / 2;
  const kerb = offsets(line, half);
  const back = offsets(line, half + PAVEMENT_M);

  // Pavement decks, raised a kerb's height above the carriageway.
  addRibbon(soup, kerb.left, back.left, KERB_HEIGHT_M, PAVEMENT_COLOUR);
  addRibbon(soup, kerb.right, back.right, KERB_HEIGHT_M, PAVEMENT_COLOUR);

  // The step itself, facing back towards the road on each side.
  addKerbFace(soup, kerb.left, 1, KERB_COLOUR);
  addKerbFace(soup, kerb.right, -1, KERB_COLOUR);

  if (road.kind === RoadKind.Secondary || road.kind === RoadKind.Primary) {
    addCentreLine(soup, line);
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

/**
 * Street life: trees in the open ground, people and rickshaws on the streets.
 *
 * Placements only. The models themselves are built in Blender and drawn as
 * instanced meshes (see `world/props.ts`), so all a tile has to decide is
 * what stands where. Positions are hashed from the ground they stand on, so
 * the same person is in the same doorway on every load, and nothing has to be
 * stored for any of it.
 */

/** Roughly one tree per this much park, in square metres. */
const TREE_SPACING_M = 260;

/** Pavement spacing between people, in metres. */
const PEOPLE_SPACING_M = 13;

/** Fraction of those spots that actually get someone standing in them. */
const PEOPLE_CHANCE = 0.5;

/** Nobody is placed on a road wider than this; those are not for walking. */
const MAX_PEOPLE_ROAD_WIDTH_M = 18;

/** Metres of pavement between street trees. */
const STREET_TREE_SPACING_M = 17;

/** Metres of kerb between parked cars, before the dice. */
const CAR_SPACING_M = 9.5;

/** Streets below this are too narrow to park on without blocking them. */
const MIN_CAR_ROAD_WIDTH_M = 9;

/** Metres of road between parked rickshaws, before the dice. */
const RICKSHAW_SPACING_M = 47;

/** Lanes too narrow for one; they stay on the wider streets. */
const MIN_RICKSHAW_ROAD_WIDTH_M = 6;

/** Collects placements as `kind, x, z, rotation, scale`. */
class PlacementList {
  private readonly values: number[] = [];

  add(kind: number, x: number, z: number, rotation: number, scale: number): void {
    this.values.push(kind, x, z, rotation, scale);
  }

  build(): Float32Array {
    return new Float32Array(this.values);
  }
}

/** True when a point is inside a closed ring. */
function ringContains(ring: readonly GroundPoint[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a === undefined || b === undefined) continue;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Scatter trees through a tile's parks and open ground. */
function placeAreaTrees(out: PlacementList, area: Area): void {
  const kind = area.kind as AreaKind;
  // A pitch is for playing on, so it stays clear.
  if (kind !== AreaKind.Park && kind !== AreaKind.Grass) return;

  const ring = area.outline;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const point of ring) {
    if (point.x < minX) minX = point.x;
    if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x;
    if (point.z > maxZ) maxZ = point.z;
  }

  const step = Math.sqrt(TREE_SPACING_M);
  for (let z = minZ; z < maxZ; z += step) {
    for (let x = minX; x < maxX; x += step) {
      // Jitter off the lattice, or the park comes out as an orchard.
      const px = x + hash(x, z, 3) * step;
      const pz = z + hash(x, z, 4) * step;
      if (hash(x, z, 5) > 0.72) continue;
      if (!ringContains(ring, px, pz)) continue;

      const large = hash(px, pz, 6) > 0.55;
      out.add(
        large ? PropKind.TreeLarge : PropKind.TreeSmall,
        px,
        pz,
        hash(px, pz, 7) * Math.PI * 2,
        0.82 + hash(px, pz, 8) * 0.45,
      );
    }
  }
}

/**
 * Stand people along a road's pavements.
 *
 * Walked as one polyline rather than segment by segment. Centrelines here are
 * mostly short hops — a few metres between nodes in the old city — so spacing
 * people per segment and then jittering them puts almost every one outside the
 * segment it belongs to, and the street comes out empty.
 */
function placeRoadPeople(out: PlacementList, road: Road): void {
  if (road.width > MAX_PEOPLE_ROAD_WIDTH_M) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const offset = road.width / 2 + 1.1;

  let travelled = 0;
  let nextAt = PEOPLE_SPACING_M * hash(line[0]?.x ?? 0, line[0]?.z ?? 0, 13);

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;

    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-3) continue;

    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;
    // Heading of the street, which is roughly where a person faces.
    const along = Math.atan2(dirX, -dirZ);

    while (nextAt < travelled + length) {
      const at = nextAt - travelled;
      const x = a.x + dirX * at;
      const z = a.z + dirZ * at;

      for (const side of [1, -1]) {
        if (hash(x, z, side === 1 ? 7 : 8) > PEOPLE_CHANCE) continue;

        // Vary how far from the kerb they stand, so the row is not a queue.
        const sway = (hash(x, side, 10) - 0.5) * 1.3;
        const who = Math.floor(hash(x, z, 11) * PERSON_KIND_COUNT) % PERSON_KIND_COUNT;

        out.add(
          who,
          x + dirZ * (offset + sway) * side,
          z - dirX * (offset + sway) * side,
          along + (hash(x, side, 12) - 0.5) * 2.4,
          1,
        );
      }

      nextAt += PEOPLE_SPACING_M;
    }

    travelled += length;
  }
}

/**
 * Plant trees along the back of a street's pavements.
 *
 * Trees were only ever scattered inside parks, which left every street bare —
 * and a canopy over the road is most of what makes the reference's streets
 * read as streets. They stand behind the kerb, clear of the carriageway.
 */
function placeStreetTrees(out: PlacementList, road: Road): void {
  if (road.width < MIN_PAVED_WIDTH_M) return;
  if (road.kind === RoadKind.Footway) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const offset = road.width / 2 + PAVEMENT_M * 0.7;

  let travelled = 0;
  let nextAt = STREET_TREE_SPACING_M * hash(line[0]?.x ?? 0, line[0]?.z ?? 0, 21);

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;

    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-3) continue;

    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;

    while (nextAt < travelled + length) {
      const at = nextAt - travelled;
      const x = a.x + dirX * at;
      const z = a.z + dirZ * at;

      for (const side of [1, -1]) {
        // Gaps in the row: a perfectly regular avenue looks planted by a
        // machine, and real streets lose trees to driveways and junctions.
        if (hash(x, z, side === 1 ? 22 : 23) > 0.62) continue;

        out.add(
          hash(x, z, 24) > 0.6 ? PropKind.TreeLarge : PropKind.TreeSmall,
          x + dirZ * offset * side,
          z - dirX * offset * side,
          hash(x, side, 25) * Math.PI * 2,
          0.85 + hash(x, side, 26) * 0.25,
        );
      }

      nextAt += STREET_TREE_SPACING_M;
    }

    travelled += length;
  }
}

/** Park auto-rickshaws along the kerbs of the wider streets. */
function placeRoadRickshaws(out: PlacementList, road: Road): void {
  if (road.width < MIN_RICKSHAW_ROAD_WIDTH_M || road.width > MAX_PEOPLE_ROAD_WIDTH_M) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const offset = road.width / 2 - 1.1;

  let travelled = 0;
  let nextAt = RICKSHAW_SPACING_M * hash(line[0]?.x ?? 0, line[0]?.z ?? 0, 15);

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;

    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-3) continue;

    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;
    const along = Math.atan2(dirX, -dirZ);

    while (nextAt < travelled + length) {
      const at = nextAt - travelled;
      const x = a.x + dirX * at;
      const z = a.z + dirZ * at;

      const side = hash(x, z, 16) > 0.5 ? 1 : -1;
      if (hash(x, z, 17) < 0.62) {
        out.add(
          PropKind.Rickshaw,
          x + dirZ * offset * side,
          z - dirX * offset * side,
          // Parked nose-in with the traffic, give or take.
          along + (side === 1 ? 0 : Math.PI) + (hash(x, side, 18) - 0.5) * 0.3,
          1,
        );
      }

      nextAt += RICKSHAW_SPACING_M;
    }

    travelled += length;
  }
}

/**
 * Park cars nose-to-tail along the kerb.
 *
 * Only on streets wide enough that a parked row still leaves a lane: on
 * anything narrower a line of cars would wall the street off, and the rider
 * collides with nothing here, so it would look wrong rather than feel it.
 */
function placeParkedCars(out: PlacementList, road: Road): void {
  if (road.width < MIN_CAR_ROAD_WIDTH_M) return;
  if (road.kind === RoadKind.Footway || road.kind === RoadKind.Cycleway) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const offset = road.width / 2 - 1.15;

  let travelled = 0;
  let nextAt = CAR_SPACING_M * hash(line[0]?.x ?? 0, line[0]?.z ?? 0, 31);

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;

    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-3) continue;

    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;
    const along = Math.atan2(dirX, -dirZ);

    while (nextAt < travelled + length) {
      const at = nextAt - travelled;
      const x = a.x + dirX * at;
      const z = a.z + dirZ * at;

      for (const side of [1, -1]) {
        // Gaps for junctions, driveways and the space nobody parked in.
        if (hash(x, z, side === 1 ? 32 : 33) > 0.55) continue;

        const which = CAR_KINDS[Math.floor(hash(x, side, 34) * CAR_KINDS.length)];
        if (which === undefined) continue;

        out.add(
          which,
          x + dirZ * offset * side,
          z - dirX * offset * side,
          // Facing with the traffic on their own side, give or take a nudge.
          along + (side === 1 ? 0 : Math.PI) + (hash(x, side, 35) - 0.5) * 0.08,
          1,
        );
      }

      nextAt += CAR_SPACING_M;
    }

    travelled += length;
  }
}

/** Everything a tile wants standing on it, as flat placement records. */
export function buildTileProps(tile: TileData): Float32Array {
  const out = new PlacementList();
  for (const area of tile.areas) placeAreaTrees(out, area);
  for (const road of tile.roads) {
    placeRoadPeople(out, road);
    placeRoadRickshaws(out, road);
    placeStreetTrees(out, road);
    placeParkedCars(out, road);
  }
  return out.build();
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
  const roofs = new SoupBuilder();
  const shopfronts = new SoupBuilder();
  for (const building of tile.buildings) addBuilding(buildings, roofs, shopfronts, building);

  const roads = new SoupBuilder();
  for (const road of tile.roads) {
    addRoad(roads, road);
    addStreetFurniture(roads, road);
  }

  const areas = new SoupBuilder();
  for (const area of tile.areas) addArea(areas, area);

  return {
    buildings: buildings.build(),
    roofs: roofs.build(),
    shopfronts: shopfronts.build(),
    roads: roads.build(),
    areas: areas.build(),
  };
}
