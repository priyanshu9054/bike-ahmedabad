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
  ROAD_COLOURS,
  WATER_COLOURS,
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
  readonly roads: GeometryBuffers;
  readonly areas: GeometryBuffers;
  /** Trees and people: everything scattered rather than mapped. */
  readonly props: GeometryBuffers;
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
const TINT_SPREAD = 0.16;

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

function addBuilding(soup: SoupBuilder, building: Building): void {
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

    const nx = dz / length;
    const nz = -dx / length;
    const wr = r * WALL_SHADE;
    const wg = g * WALL_SHADE;
    const wb = b * WALL_SHADE;

    for (let storey = 0; storey < storeys; storey++) {
      const bottom = storey === 0 ? BUILDING_BASE_M : (storey / storeys) * height;
      const top = ((storey + 1) / storeys) * height;

      // Each floor darkens at its sill and lifts towards its head, which is
      // what gives the facade its horizontal rhythm.
      const sill = contactShade(Math.max(0, bottom)) * (1 - STOREY_BAND);
      const head = contactShade(top);

      // prettier-ignore
      soup.addShadedTriangle(
        a.x, bottom, a.z, c.x, bottom, c.z, c.x, top, c.z,
        nx, 0, nz, wr, wg, wb, sill, sill, head,
      );
      // prettier-ignore
      soup.addShadedTriangle(
        a.x, bottom, a.z, c.x, top, c.z, a.x, top, a.z,
        nx, 0, nz, wr, wg, wb, sill, head, head,
      );
    }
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

/**
 * Street life: trees in the open ground, people along the pavements.
 *
 * Both are scattered from data the tile already carries — park outlines and
 * road centrelines — rather than shipped as extra features, so they cost no
 * bytes and no format change. Placement is hashed from position, so the same
 * tree stands in the same spot on every load and across every reload.
 *
 * They are built low-poly and untextured on purpose: at bike speed what reads
 * is a canopy breaking the skyline and a figure standing at the kerb, and
 * neither survives being drawn as a flat card.
 */

/** Roughly one tree per this much park, in square metres. */
const TREE_SPACING_M = 260;

/** Pavement spacing between people, in metres. */
const PEOPLE_SPACING_M = 13;

/** Fraction of those spots that actually get someone standing in them. */
const PEOPLE_CHANCE = 0.5;

/** Nobody is placed on a road wider than this; those are not for walking. */
const MAX_PEOPLE_ROAD_WIDTH_M = 18;

const TRUNK_COLOUR = 0x6b5440;

/** Neem and peepal, the trees that actually line these streets. */
const CANOPY_COLOURS = [0x4f6f3a, 0x5c7b42, 0x44632f, 0x68854d] as const;

/** Clothes, roughly the range you would see on an Ahmedabad street. */
const CLOTH_COLOURS = [
  0xb8432e, 0x2f4f7a, 0xd9a441, 0x3f6b4f, 0x8c3f6b, 0xcfc4b0, 0x45484f,
] as const;

const SKIN_COLOUR = 0x8d5a3b;

/**
 * Auto-rickshaw livery: black body, yellow-green canopy. Nothing says
 * Ahmedabad on sight faster than a row of these parked at a kerb.
 */
const RICKSHAW_BODY = 0x1f1f23;
const RICKSHAW_CANOPY = 0xc8d44a;

/** Metres of road between parked rickshaws, before the dice. */
const RICKSHAW_SPACING_M = 47;

/** Lanes too narrow for one; they stay on the wider streets. */
const MIN_RICKSHAW_ROAD_WIDTH_M = 6;

/** One upright box, used for every part of a tree or a person. */
function addBox(
  soup: SoupBuilder,
  cx: number,
  cz: number,
  halfX: number,
  halfZ: number,
  bottom: number,
  top: number,
  colour: number,
  shade: number,
): void {
  const [r, g, b] = unpackColour(colour);
  const x0 = cx - halfX;
  const x1 = cx + halfX;
  const z0 = cz - halfZ;
  const z1 = cz + halfZ;

  const side = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    nx: number,
    nz: number,
    face: number,
  ): void => {
    // Wound so the face points along its own normal: a box built the other
    // way round is entirely invisible, being all back faces.
    // prettier-ignore
    soup.addShadedTriangle(
      ax, bottom, az, bx, top, bz, bx, bottom, bz,
      nx, 0, nz, r, g, b, face * shade, face, face * shade,
    );
    // prettier-ignore
    soup.addShadedTriangle(
      ax, bottom, az, ax, top, az, bx, top, bz,
      nx, 0, nz, r, g, b, face * shade, face, face,
    );
  };

  // Four walls, each with its own flat tone so the form reads without a light.
  side(x0, z0, x1, z0, 0, -1, 1);
  side(x1, z0, x1, z1, 1, 0, 0.92);
  side(x1, z1, x0, z1, 0, 1, 0.84);
  side(x0, z1, x0, z0, -1, 0, 0.92);

  // Cap, wound to face the sky.
  // prettier-ignore
  soup.addTriangle(x0, top, z0, x1, top, z1, x1, top, z0, 0, 1, 0, r, g, b);
  // prettier-ignore
  soup.addTriangle(x0, top, z0, x0, top, z1, x1, top, z1, 0, 1, 0, r, g, b);
}

/** A trunk with a stepped canopy above it. */
function addTree(soup: SoupBuilder, x: number, z: number, seed: number): void {
  const scale = 0.75 + hash(x, z, seed) * 0.7;
  const trunkTop = 2.2 * scale;
  const canopyTop = trunkTop + 3.4 * scale;
  const spread = 2.1 * scale;
  const colour =
    CANOPY_COLOURS[Math.floor(hash(x, z, seed + 1) * CANOPY_COLOURS.length)] ?? CANOPY_COLOURS[0];

  addBox(soup, x, z, 0.16 * scale, 0.16 * scale, 0, trunkTop, TRUNK_COLOUR, 0.8);
  // Two offset tiers read as a canopy from below without costing much.
  addBox(soup, x, z, spread, spread, trunkTop - 0.4 * scale, canopyTop - 1.1 * scale, colour, 0.78);
  addBox(
    soup,
    x,
    z,
    spread * 0.62,
    spread * 0.62,
    canopyTop - 1.3 * scale,
    canopyTop,
    colour,
    0.78,
  );
}

/** A standing figure: legs, torso, head. */
function addPerson(soup: SoupBuilder, x: number, z: number, seed: number): void {
  const scale = 0.92 + hash(x, z, seed) * 0.2;
  const cloth =
    CLOTH_COLOURS[Math.floor(hash(x, z, seed + 2) * CLOTH_COLOURS.length)] ?? CLOTH_COLOURS[0];

  addBox(soup, x, z, 0.14, 0.11, 0, 0.82 * scale, 0x3a3a42, 0.82);
  addBox(soup, x, z, 0.2, 0.13, 0.78 * scale, 1.42 * scale, cloth, 0.82);
  addBox(soup, x, z, 0.11, 0.1, 1.42 * scale, 1.68 * scale, SKIN_COLOUR, 0.85);
}

/** A parked auto-rickshaw, aligned to the kerb it stands at. */
function addRickshaw(
  soup: SoupBuilder,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  seed: number,
): void {
  // Long axis along the kerb, so the footprint follows the street.
  const halfLength = 1.25;
  const halfWidth = 0.62;
  const halfX = Math.abs(dirX) * halfLength + Math.abs(dirZ) * halfWidth;
  const halfZ = Math.abs(dirZ) * halfLength + Math.abs(dirX) * halfWidth;

  const tint = 0.92 + hash(x, z, seed) * 0.16;
  addBox(soup, x, z, halfX, halfZ, 0.12, 1.05, RICKSHAW_BODY, 0.86);
  addBox(soup, x, z, halfX * 0.92, halfZ * 0.92, 1.05, 1.82 * tint, RICKSHAW_CANOPY, 0.84);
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
function addAreaTrees(soup: SoupBuilder, area: Area): void {
  const kind = area.kind as AreaKind;
  if (kind !== AreaKind.Park && kind !== AreaKind.Grass && kind !== AreaKind.Pitch) return;
  // A pitch is for playing on; trees go round its edge, not across it.
  if (kind === AreaKind.Pitch) return;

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
      addTree(soup, px, pz, 6);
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
function addRoadPeople(soup: SoupBuilder, road: Road): void {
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

    while (nextAt < travelled + length) {
      const along = nextAt - travelled;
      const x = a.x + dirX * along;
      const z = a.z + dirZ * along;

      for (const side of [1, -1]) {
        if (hash(x, z, side === 1 ? 7 : 8) > PEOPLE_CHANCE) continue;

        // Vary how far from the kerb they stand, so the row is not a queue.
        const sway = (hash(x, side, 10) - 0.5) * 1.3;
        addPerson(soup, x + dirZ * (offset + sway) * side, z - dirX * (offset + sway) * side, 12);
      }

      nextAt += PEOPLE_SPACING_M;
    }

    travelled += length;
  }
}

/** Park auto-rickshaws along the kerbs of the wider streets. */
function addRoadRickshaws(soup: SoupBuilder, road: Road): void {
  if (road.width < MIN_RICKSHAW_ROAD_WIDTH_M || road.width > MAX_PEOPLE_ROAD_WIDTH_M) return;

  const line = road.centreline;
  if (line.length < 2) return;

  const offset = road.width / 2 - 0.9;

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

    while (nextAt < travelled + length) {
      const along = nextAt - travelled;
      const x = a.x + dirX * along;
      const z = a.z + dirZ * along;

      const side = hash(x, z, 16) > 0.5 ? 1 : -1;
      if (hash(x, z, 17) < 0.62) {
        addRickshaw(soup, x + dirZ * offset * side, z - dirX * offset * side, dirX, dirZ, 18);
      }

      nextAt += RICKSHAW_SPACING_M;
    }

    travelled += length;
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

  const props = new SoupBuilder();
  for (const area of tile.areas) addAreaTrees(props, area);
  for (const road of tile.roads) {
    addRoadPeople(props, road);
    addRoadRickshaws(props, road);
  }

  return {
    buildings: buildings.build(),
    roads: roads.build(),
    areas: areas.build(),
    props: props.build(),
  };
}
