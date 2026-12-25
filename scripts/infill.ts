/**
 * Synthesised street frontage, for the two thirds of Ahmedabad OpenStreetMap
 * has not traced.
 *
 * Manhattan is mapped lot by lot, so a bike ride through it needs nothing but
 * the data. Ahmedabad is not: the median 500 m tile here holds 26 buildings,
 * 67 tiles hold fewer than ten and 24 hold none at all. Ride into the walled
 * city — the densest part of the real place — and OSM puts three buildings
 * within 200 m of Teen Darwaza. The streets are all there; the walls along
 * them are missing.
 *
 * So we build those walls. For every road the mapped data gives us, this
 * places a row of plausible frontage down both sides, set back behind a
 * pavement, skipping anywhere already occupied by a real building, water, a
 * park or another street. The street network, the parks and every real
 * building stay exactly as mapped — this only fills the gaps between them.
 *
 * Output is deterministic: the same input always produces the same city, so
 * the committed tiles do not churn between fetches.
 */

import { RoadKind, BuildingKind, AreaKind } from '../src/world/features.ts';
import type { GroundPoint } from '../src/world/geo.ts';
import type { Area, Building, Road } from '../src/world/tiles.ts';
import type { WaterBody } from '../src/world/water.ts';

/** Occupancy raster resolution. Four metres is under the narrowest frontage. */
const CELL_M = 4;

/** Clearance kept between a frontage and the kerb. */
const PAVEMENT_M = 2.5;

/**
 * How far past the carriageway edge the road is marked unbuildable.
 *
 * Deliberately less than {@link PAVEMENT_M}: frontage is already set back by
 * the full pavement, so leaving a sliver of unmarked ground between the two
 * is what lets a building sit against the street at all. Mark the whole
 * pavement and every candidate overlaps the very road it fronts onto.
 */
const CARRIAGEWAY_CLEARANCE_M = 1;

/**
 * Street frontage, by the kind of street it fronts onto.
 *
 * Ahmedabad is not one city. The pols of the walled city are rows of two- and
 * three-storey houses with minimal frontage and shared side walls, built
 * narrow and tall so the lanes stay shaded through the afternoon; 50 to 100 of
 * them make up a single pol. The arterial roads west of the river carry
 * something else entirely. Generating one average building for both gives a
 * city that is neither.
 *
 * `gap` is what keeps that distinction honest: party walls in the old city
 * mean essentially none, while a modern plot stands apart from its neighbour.
 */
interface Frontage {
  readonly width: { min: number; max: number };
  readonly depth: { min: number; max: number };
  readonly gap: { min: number; max: number };
  readonly height: { min: number; max: number };
  readonly kind: BuildingKind;
}

const FRONTAGE_BY_ROAD: Readonly<Record<number, Frontage>> = {
  // The pols: party-wall row houses, two to three storeys.
  [RoadKind.Lane]: {
    width: { min: 4, max: 7 },
    depth: { min: 9, max: 14 },
    gap: { min: 0, max: 0.4 },
    height: { min: 6, max: 10.5 },
    kind: BuildingKind.Heritage,
  },
  [RoadKind.Residential]: {
    width: { min: 7, max: 13 },
    depth: { min: 10, max: 16 },
    gap: { min: 0.4, max: 2 },
    height: { min: 7, max: 14 },
    kind: BuildingKind.Residential,
  },
  [RoadKind.Secondary]: {
    width: { min: 9, max: 18 },
    depth: { min: 12, max: 18 },
    gap: { min: 1, max: 3 },
    height: { min: 9, max: 19 },
    kind: BuildingKind.Commercial,
  },
  [RoadKind.Primary]: {
    width: { min: 12, max: 24 },
    depth: { min: 14, max: 22 },
    gap: { min: 1.5, max: 4 },
    height: { min: 11, max: 26 },
    kind: BuildingKind.Commercial,
  },
};

/**
 * Plot depths to try, as a fraction of what the street class would like.
 * A shallower building still walls the street; no building leaves a hole.
 */
const DEPTH_ATTEMPTS = [1, 0.7, 0.5] as const;

/** Below this a plot reads as a free-standing wall rather than a building. */
const MIN_DEPTH_M = 6;

/** Existing buildings are kept clear by this much. */
const RESPECT_M = 2;

/** Land cover that must stay open. */
const UNBUILDABLE_AREAS: ReadonlySet<number> = new Set([
  AreaKind.Park,
  AreaKind.Grass,
  AreaKind.Pitch,
  AreaKind.Sand,
  AreaKind.Parking,
]);

/** Cell size of the grid used to find what the neighbours' heights are. */
const HEIGHT_SAMPLE_M = 150;

export interface Bounds {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export interface InfillInput {
  readonly roads: readonly Road[];
  readonly buildings: readonly Building[];
  readonly areas: readonly Area[];
  readonly water: readonly WaterBody[];
  readonly bounds: Bounds;
}

/**
 * Deterministic value noise. Seeded by the integer position of whatever is
 * being decided, so a given street always produces the same frontage however
 * the roads happen to be ordered in the fetch.
 */
function noise(a: number, b: number, salt: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(salt, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** A coarse raster of everything a new building must not sit on. */
class Occupancy {
  private readonly cells: Uint8Array;
  private readonly width: number;
  private readonly height: number;

  constructor(private readonly bounds: Bounds) {
    this.width = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / CELL_M));
    this.height = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / CELL_M));
    this.cells = new Uint8Array(this.width * this.height);
  }

  private index(cx: number, cz: number): number {
    return cz * this.width + cx;
  }

  private cellX(x: number): number {
    return Math.floor((x - this.bounds.minX) / CELL_M);
  }

  private cellZ(z: number): number {
    return Math.floor((z - this.bounds.minZ) / CELL_M);
  }

  /** Mark the axis-aligned box covering `points`, grown by `grow` metres. */
  markBounds(points: readonly GroundPoint[], grow: number): void {
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const point of points) {
      if (point.x < minX) minX = point.x;
      if (point.z < minZ) minZ = point.z;
      if (point.x > maxX) maxX = point.x;
      if (point.z > maxZ) maxZ = point.z;
    }
    if (minX > maxX) return;
    this.markBox(minX - grow, minZ - grow, maxX + grow, maxZ + grow);
  }

  markBox(minX: number, minZ: number, maxX: number, maxZ: number): void {
    const x0 = Math.max(0, this.cellX(minX));
    const x1 = Math.min(this.width - 1, this.cellX(maxX));
    const z0 = Math.max(0, this.cellZ(minZ));
    const z1 = Math.min(this.height - 1, this.cellZ(maxZ));

    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) this.cells[this.index(cx, cz)] = 1;
    }
  }

  /**
   * Mark the band of `halfWidth` either side of the segment `a`-`b`.
   *
   * Swept across the segment's own normal rather than stamped as axis-aligned
   * boxes. A box per step paints a diagonal street half as wide again as it
   * really is, and in a grid of lanes twenty metres apart that over-painting
   * is the difference between a dense quarter and an empty plaza.
   */
  markSegment(a: GroundPoint, b: GroundPoint, halfWidth: number): void {
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-6) {
      this.markBox(a.x - halfWidth, a.z - halfWidth, a.x + halfWidth, a.z + halfWidth);
      return;
    }

    const dirX = (b.x - a.x) / length;
    const dirZ = (b.z - a.z) / length;
    const normX = dirZ;
    const normZ = -dirX;

    const alongSteps = Math.max(1, Math.ceil(length / (CELL_M / 2)));
    const acrossSteps = Math.max(1, Math.ceil((halfWidth * 2) / (CELL_M / 2)));

    for (let i = 0; i <= alongSteps; i++) {
      const along = (i / alongSteps) * length;
      for (let j = 0; j <= acrossSteps; j++) {
        const across = -halfWidth + (j / acrossSteps) * halfWidth * 2;
        const x = a.x + dirX * along + normX * across;
        const z = a.z + dirZ * along + normZ * across;
        this.markCell(x, z);
      }
    }
  }

  /** Mark the single cell containing a point. */
  private markCell(x: number, z: number): void {
    const cx = this.cellX(x);
    const cz = this.cellZ(z);
    if (cx < 0 || cz < 0 || cx >= this.width || cz >= this.height) return;
    this.cells[this.index(cx, cz)] = 1;
  }

  /** Mark the interior of a closed ring, by scanline. */
  markPolygon(ring: readonly GroundPoint[]): void {
    if (ring.length < 3) return;

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const point of ring) {
      if (point.z < minZ) minZ = point.z;
      if (point.z > maxZ) maxZ = point.z;
    }

    const z0 = Math.max(0, this.cellZ(minZ));
    const z1 = Math.min(this.height - 1, this.cellZ(maxZ));

    for (let cz = z0; cz <= z1; cz++) {
      const scanZ = this.bounds.minZ + (cz + 0.5) * CELL_M;
      const crossings: number[] = [];

      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const p = ring[i];
        const q = ring[j];
        if (p === undefined || q === undefined) continue;
        if (p.z > scanZ === q.z > scanZ) continue;
        crossings.push(p.x + ((scanZ - p.z) / (q.z - p.z)) * (q.x - p.x));
      }

      crossings.sort((m, n) => m - n);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const from = crossings[i];
        const to = crossings[i + 1];
        if (from === undefined || to === undefined) continue;
        const x0 = Math.max(0, this.cellX(from));
        const x1 = Math.min(this.width - 1, this.cellX(to));
        for (let cx = x0; cx <= x1; cx++) this.cells[this.index(cx, cz)] = 1;
      }
    }
  }

  /** True when every cell under this box is still free. */
  isClear(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    const x0 = this.cellX(minX);
    const x1 = this.cellX(maxX);
    const z0 = this.cellZ(minZ);
    const z1 = this.cellZ(maxZ);
    if (x0 < 0 || z0 < 0 || x1 >= this.width || z1 >= this.height) return false;

    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        if (this.cells[this.index(cx, cz)] === 1) return false;
      }
    }
    return true;
  }
}

/** Average real building height per coarse cell, so infill matches its street. */
class HeightField {
  private readonly totals = new Map<number, { sum: number; count: number }>();
  private readonly width: number;

  constructor(
    private readonly bounds: Bounds,
    buildings: readonly Building[],
  ) {
    this.width = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / HEIGHT_SAMPLE_M));
    for (const building of buildings) {
      const first = building.footprint[0];
      if (first === undefined) continue;
      const key = this.key(first.x, first.z);
      const entry = this.totals.get(key);
      if (entry === undefined) this.totals.set(key, { sum: building.height, count: 1 });
      else {
        entry.sum += building.height;
        entry.count += 1;
      }
    }
  }

  private key(x: number, z: number): number {
    const cx = Math.floor((x - this.bounds.minX) / HEIGHT_SAMPLE_M);
    const cz = Math.floor((z - this.bounds.minZ) / HEIGHT_SAMPLE_M);
    return cz * this.width + cx;
  }

  /** Local average, or undefined when too few neighbours to be worth trusting. */
  near(x: number, z: number): number | undefined {
    const entry = this.totals.get(this.key(x, z));
    if (entry === undefined || entry.count < 3) return undefined;
    return entry.sum / entry.count;
  }
}

function roadHalfWidth(road: Road): number {
  return road.width / 2;
}

/**
 * Fill the gaps in the mapped city with street frontage.
 *
 * @returns the synthesised buildings only; the caller merges them with the
 *   real ones.
 */
export function synthesiseFrontage(input: InfillInput): Building[] {
  const occupancy = new Occupancy(input.bounds);
  const heights = new HeightField(input.bounds, input.buildings);

  // Everything already spoken for: real buildings, the carriageways and their
  // pavements, open land, and water.
  for (const building of input.buildings) occupancy.markBounds(building.footprint, RESPECT_M);
  for (const road of input.roads) {
    const clearance = roadHalfWidth(road) + CARRIAGEWAY_CLEARANCE_M;
    for (let i = 0; i + 1 < road.centreline.length; i++) {
      const a = road.centreline[i];
      const b = road.centreline[i + 1];
      if (a === undefined || b === undefined) continue;
      occupancy.markSegment(a, b, clearance);
    }
  }
  for (const area of input.areas) {
    if (UNBUILDABLE_AREAS.has(area.kind)) occupancy.markPolygon(area.outline);
  }
  for (const body of input.water) occupancy.markPolygon(body.outline);

  const built: Building[] = [];

  for (const road of input.roads) {
    // Footways and cycle paths run through parks and along riverbanks; lining
    // them with shopfronts would invent a city that is not there.
    const plan = FRONTAGE_BY_ROAD[road.kind];
    if (plan === undefined) continue;

    for (let i = 0; i + 1 < road.centreline.length; i++) {
      const a = road.centreline[i];
      const b = road.centreline[i + 1];
      if (a === undefined || b === undefined) continue;

      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < plan.width.min) continue;

      const dirX = (b.x - a.x) / length;
      const dirZ = (b.z - a.z) / length;
      // Left-hand normal in the x/z plane.
      const normX = dirZ;
      const normZ = -dirX;

      for (const side of [1, -1]) {
        const seed = Math.round(a.x) * 31 + Math.round(a.z) * 7 + side;
        let along = noise(seed, i, 1) * plan.width.min;

        while (along + plan.width.min < length) {
          const step = Math.round(along);
          const frontage = lerp(plan.width.min, plan.width.max, noise(seed, step, 2));
          const wanted = lerp(plan.depth.min, plan.depth.max, noise(seed, step, 3));
          const setback = roadHalfWidth(road) + PAVEMENT_M + noise(seed, step, 4) * 1.5;

          if (along + frontage > length) break;

          /**
           * Try the full plot, then shallower ones.
           *
           * Lanes in the old city run 15 to 25 m apart, so a plot of the depth
           * a street of this class would like often reaches across to the back
           * of the next one. Giving up there is what leaves a dense quarter
           * standing in an empty plaza; a shallower building still walls the
           * street, which is all that is seen from a bike.
           */
          let placed: { footprint: GroundPoint[]; box: Bounds } | undefined;

          for (const scale of DEPTH_ATTEMPTS) {
            const depth = Math.max(MIN_DEPTH_M, wanted * scale);
            const mid = along + frontage / 2;
            const offset = setback + depth / 2;
            const cx = a.x + dirX * mid + normX * offset * side;
            const cz = a.z + dirZ * mid + normZ * offset * side;

            const halfFront = frontage / 2;
            const halfDepth = depth / 2;
            const footprint: GroundPoint[] = [
              {
                x: cx - dirX * halfFront - normX * halfDepth * side,
                z: cz - dirZ * halfFront - normZ * halfDepth * side,
              },
              {
                x: cx + dirX * halfFront - normX * halfDepth * side,
                z: cz + dirZ * halfFront - normZ * halfDepth * side,
              },
              {
                x: cx + dirX * halfFront + normX * halfDepth * side,
                z: cz + dirZ * halfFront + normZ * halfDepth * side,
              },
              {
                x: cx - dirX * halfFront + normX * halfDepth * side,
                z: cz - dirZ * halfFront + normZ * halfDepth * side,
              },
            ];

            // The footprint is rotated to the street, so test the box it really
            // covers rather than a symmetric one around its centre: the latter
            // reaches back across the kerb and rejects almost every candidate.
            let minX = Infinity;
            let minZ = Infinity;
            let maxX = -Infinity;
            let maxZ = -Infinity;
            for (const corner of footprint) {
              if (corner.x < minX) minX = corner.x;
              if (corner.z < minZ) minZ = corner.z;
              if (corner.x > maxX) maxX = corner.x;
              if (corner.z > maxZ) maxZ = corner.z;
            }

            if (occupancy.isClear(minX, minZ, maxX, maxZ)) {
              placed = { footprint, box: { minX, minZ, maxX, maxZ } };
              break;
            }
          }

          if (placed !== undefined) {
            const centreX = (placed.box.minX + placed.box.maxX) / 2;
            const centreZ = (placed.box.minZ + placed.box.maxZ) / 2;
            const local = heights.near(centreX, centreZ);
            const height =
              local === undefined
                ? lerp(plan.height.min, plan.height.max, noise(seed, step, 5))
                : Math.max(4, local * lerp(0.75, 1.25, noise(seed, step, 6)));

            built.push({ height, kind: plan.kind, footprint: placed.footprint });
            occupancy.markBox(placed.box.minX, placed.box.minZ, placed.box.maxX, placed.box.maxZ);
          }

          along += frontage + lerp(plan.gap.min, plan.gap.max, noise(seed, step, 7));
        }
      }
    }
  }

  return built;
}
