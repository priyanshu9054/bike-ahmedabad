/**
 * Build-time city data pipeline.
 *
 * Pulls building footprints and the road network for the playable area from the
 * Overpass API, classifies them, and writes one binary tile per grid square
 * into `public/city/` plus a `index.json` manifest.
 *
 * Run with `npm run city:fetch`. Output is gitignored: it is derived data, and
 * re-running picks up newer OpenStreetMap edits.
 *
 * OpenStreetMap data is © OpenStreetMap contributors, ODbL 1.0.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CITY_BOUNDS,
  DEFAULT_HEIGHTS,
  FALLBACK_HEIGHT_M,
  METRES_PER_LEVEL,
} from '../src/config/city.ts';
import { AreaKind, BuildingKind, ROAD_WIDTHS, RoadKind, WaterKind } from '../src/world/features.ts';
import { project, type GroundPoint } from '../src/world/geo.ts';
import {
  encodeTile,
  GRID_SIZE,
  isInsideGrid,
  tileAt,
  tileKey,
  type Area,
  type Building,
  type Road,
  type TileData,
} from '../src/world/tiles.ts';
import type { WaterBody } from '../src/world/water.ts';
import { synthesiseFrontage } from './infill.ts';

const OVERPASS_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'bike-ahmedabad/0.1 (+https://github.com/priyanshu9054/bike-ahmedabad)';

/** Latitude bands the area is fetched in, to stay inside Overpass's limits. */
const FETCH_BANDS = 6;

/** Overpass asks callers not to hammer it; pause between requests. */
const PAUSE_BETWEEN_REQUESTS_MS = 2_000;

const OUTPUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'city');

const ROAD_FILTER =
  '^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street|service|pedestrian|cycleway|footway)$';

/** Rivers and lakes are fetched once for the whole map, not per band. */
/** Land cover worth drawing. `natural=water` is excluded: it ships separately. */
const LAND_COVER_NATURAL = 'sand|beach|scrub|wood|grassland|bare_rock';

const WATER_QUERY = (): string => {
  const bbox = `${CITY_BOUNDS.minLat},${CITY_BOUNDS.minLon},${CITY_BOUNDS.maxLat},${CITY_BOUNDS.maxLon}`;
  return `[out:json][timeout:300];
(
  way["natural"="water"](${bbox});
  way["waterway"="riverbank"](${bbox});
);
out geom;`;
};

interface OverpassWay {
  readonly type: 'way';
  readonly id: number;
  readonly tags?: Readonly<Record<string, string>>;
  readonly geometry?: readonly { readonly lat: number; readonly lon: number }[];
}

interface OverpassResponse {
  readonly elements: readonly OverpassWay[];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** POST one Overpass QL query, retrying on the rate limit and gateway errors. */
async function runQuery(query: string, attempt = 1): Promise<OverpassResponse> {
  const response = await fetch(OVERPASS_ENDPOINT, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'text/plain' },
    body: query,
  });

  if (response.ok) return (await response.json()) as OverpassResponse;

  const retryable = response.status === 429 || response.status === 504 || response.status >= 500;
  if (retryable && attempt < 4) {
    const backoff = PAUSE_BETWEEN_REQUESTS_MS * 2 ** attempt;
    console.warn(`  Overpass returned ${response.status}; retrying in ${backoff / 1000}s`);
    await sleep(backoff);
    return runQuery(query, attempt + 1);
  }

  throw new Error(`Overpass request failed with ${response.status} ${response.statusText}`);
}

function bandQuery(minLat: number, maxLat: number): string {
  const bbox = `${minLat},${CITY_BOUNDS.minLon},${maxLat},${CITY_BOUNDS.maxLon}`;
  return `[out:json][timeout:600];
(
  way["building"](${bbox});
  way["highway"~"${ROAD_FILTER}"](${bbox});
  way["landuse"](${bbox});
  way["leisure"](${bbox});
  way["natural"~"${LAND_COVER_NATURAL}"](${bbox});
  way["amenity"="parking"](${bbox});
);
out geom;`;
}

/** Parse OSM's `height` tag, which may carry a unit suffix. */
function parseHeight(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const metres = Number.parseFloat(raw.replace(/[^\d.]/g, ''));
  return Number.isFinite(metres) && metres > 0 ? metres : undefined;
}

/**
 * Deterministic 0..1 value from a way id. Untagged buildings would otherwise
 * all share one height and flatten the skyline; this varies them without
 * inventing data that changes between builds.
 */
function jitter(id: number): number {
  const mixed = Math.sin(id * 12.9898) * 43758.5453;
  return mixed - Math.floor(mixed);
}

function buildingHeight(way: OverpassWay): number {
  const tags = way.tags ?? {};

  const tagged = parseHeight(tags.height);
  if (tagged !== undefined) return tagged;

  const levels = Number.parseFloat(tags['building:levels'] ?? '');
  if (Number.isFinite(levels) && levels > 0) return levels * METRES_PER_LEVEL;

  const base = DEFAULT_HEIGHTS[tags.building ?? 'yes'] ?? FALLBACK_HEIGHT_M;
  return base * (0.8 + jitter(way.id) * 0.5);
}

function classifyBuilding(tags: Readonly<Record<string, string>>): BuildingKind {
  const building = tags.building ?? 'yes';

  if (tags.historic !== undefined || building === 'heritage') return BuildingKind.Heritage;
  if (tags.amenity === 'place_of_worship' || ['mosque', 'temple', 'church'].includes(building)) {
    return BuildingKind.Worship;
  }
  if (['industrial', 'warehouse', 'factory'].includes(building)) return BuildingKind.Industrial;
  if (['commercial', 'retail', 'office', 'supermarket'].includes(building)) {
    return BuildingKind.Commercial;
  }
  if (['school', 'hospital', 'university', 'civic', 'government'].includes(building)) {
    return BuildingKind.Civic;
  }
  if (['house', 'residential', 'apartments', 'detached', 'terrace'].includes(building)) {
    return BuildingKind.Residential;
  }
  return BuildingKind.Generic;
}

/**
 * Map OSM land tags onto the small set of ground tints the renderer knows.
 *
 * Returns undefined for anything not worth a polygon — an outline with no
 * tint is just overdraw.
 */
function classifyArea(tags: Readonly<Record<string, string>>): AreaKind | undefined {
  const { landuse, leisure, natural, amenity } = tags;

  if (amenity === 'parking') return AreaKind.Parking;

  if (leisure !== undefined) {
    if (leisure === 'pitch' || leisure === 'track' || leisure === 'stadium') return AreaKind.Pitch;
    if (leisure === 'park' || leisure === 'garden' || leisure === 'nature_reserve') {
      return AreaKind.Park;
    }
    if (leisure === 'sports_centre' || leisure === 'recreation_ground') return AreaKind.Grass;
    return undefined;
  }

  if (natural !== undefined) {
    if (natural === 'sand' || natural === 'beach' || natural === 'bare_rock') return AreaKind.Sand;
    return AreaKind.Grass;
  }

  switch (landuse) {
    case 'grass':
    case 'meadow':
    case 'village_green':
    case 'recreation_ground':
      return AreaKind.Grass;
    case 'forest':
    case 'cemetery':
      return AreaKind.Park;
    case 'residential':
      return AreaKind.Residential;
    case 'commercial':
    case 'retail':
      return AreaKind.Commercial;
    case 'industrial':
    case 'railway':
    case 'construction':
      return AreaKind.Industrial;
    case 'education':
    case 'religious':
    case 'institutional':
    case 'military':
      return AreaKind.Institutional;
    default:
      return undefined;
  }
}

function classifyWater(tags: Readonly<Record<string, string>>): WaterKind {
  const water = tags.water ?? '';
  if (water === 'river' || tags.waterway === 'riverbank') return WaterKind.River;
  if (water === 'pond') return WaterKind.Pond;
  return WaterKind.Lake;
}

function classifyRoad(tags: Readonly<Record<string, string>>): RoadKind {
  const highway = tags.highway ?? '';

  if (highway === 'cycleway') return RoadKind.Cycleway;
  if (highway === 'footway' || highway === 'pedestrian') return RoadKind.Footway;
  if (
    highway.startsWith('motorway') ||
    highway.startsWith('trunk') ||
    highway.startsWith('primary')
  )
    return RoadKind.Primary;
  if (highway.startsWith('secondary') || highway.startsWith('tertiary')) return RoadKind.Secondary;
  if (highway === 'residential' || highway === 'unclassified') return RoadKind.Residential;
  return RoadKind.Lane;
}

/** Width from the `width`/`lanes` tags when present, else the class default. */
function roadWidth(tags: Readonly<Record<string, string>>, kind: RoadKind): number {
  const tagged = parseHeight(tags.width);
  if (tagged !== undefined) return Math.min(40, tagged);

  const lanes = Number.parseFloat(tags.lanes ?? '');
  if (Number.isFinite(lanes) && lanes > 0) return Math.min(40, lanes * 3.4);

  return ROAD_WIDTHS[kind];
}

/** Signed area of a ring; used to drop degenerate footprints. */
function ringArea(points: readonly GroundPoint[]): number {
  let doubled = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const current = points[i];
    const previous = points[j];
    if (current === undefined || previous === undefined) continue;
    doubled += previous.x * current.z - current.x * previous.z;
  }
  return Math.abs(doubled) / 2;
}

function centroid(points: readonly GroundPoint[]): GroundPoint {
  let x = 0;
  let z = 0;
  for (const point of points) {
    x += point.x;
    z += point.z;
  }
  return { x: x / points.length, z: z / points.length };
}

interface Collected {
  readonly buildings: Map<string, Building[]>;
  readonly roads: Map<string, Road[]>;
  readonly areas: Map<string, Area[]>;
}

/** Pull the water bodies, which live in one file rather than in the tiles. */
async function fetchWater(): Promise<WaterBody[]> {
  const response = await runQuery(WATER_QUERY());
  const bodies: WaterBody[] = [];

  for (const way of response.elements) {
    const geometry = way.geometry;
    if (geometry === undefined || geometry.length < 4) continue;

    const ring = geometry.map((node) => project(node)).slice(0, -1);
    if (ring.length < 3 || ringArea(ring) < 200) continue;

    const tags = way.tags ?? {};
    bodies.push({ name: tags.name, kind: classifyWater(tags), outline: ring });
  }

  return bodies;
}

/**
 * File a feature under its tile, dropping anything outside the grid.
 *
 * Overpass returns every way that *intersects* the bounding box, so features
 * just beyond the playable area come back too. Their centroids land on tiles
 * the runtime would refuse to load, so writing them would ship dead files.
 */
function fileUnderTile<T>(bucket: Map<string, T[]>, centre: GroundPoint, value: T): void {
  const id = tileAt(centre);
  if (!isInsideGrid(id)) return;

  const key = tileKey(id);
  const existing = bucket.get(key);
  if (existing === undefined) bucket.set(key, [value]);
  else existing.push(value);
}

function collect(ways: readonly OverpassWay[], into: Collected): void {
  for (const way of ways) {
    const geometry = way.geometry;
    if (geometry === undefined || geometry.length < 2) continue;

    const tags = way.tags ?? {};
    const points = geometry.map((node) => project(node));

    if (tags.building !== undefined) {
      // Overpass repeats the first node to close the ring; the mesh builder
      // closes it itself, so drop the duplicate.
      const ring = points.slice(0, -1);
      if (ring.length < 3) continue;
      // Tiny slivers cost a draw call and show up as z-fighting specks.
      if (ringArea(ring) < 8) continue;

      fileUnderTile(into.buildings, centroid(ring), {
        height: buildingHeight(way),
        kind: classifyBuilding(tags),
        footprint: ring,
      });
      continue;
    }

    if (tags.highway !== undefined) {
      const kind = classifyRoad(tags);
      fileUnderTile(into.roads, centroid(points), {
        width: roadWidth(tags, kind),
        kind,
        centreline: points,
      });
      continue;
    }

    const areaKind = classifyArea(tags);
    if (areaKind !== undefined) {
      const ring = points.slice(0, -1);
      if (ring.length < 3) continue;
      // Below a city block's worth of ground, a tint is not worth the vertices.
      if (ringArea(ring) < 150) continue;

      fileUnderTile(into.areas, centroid(ring), { kind: areaKind, outline: ring });
    }
  }
}

async function main(): Promise<void> {
  console.log(
    `Fetching Ahmedabad data for ${CITY_BOUNDS.minLat}..${CITY_BOUNDS.maxLat} N, ` +
      `${CITY_BOUNDS.minLon}..${CITY_BOUNDS.maxLon} E (${GRID_SIZE.x}x${GRID_SIZE.z} tiles)`,
  );

  const collected: Collected = { buildings: new Map(), roads: new Map(), areas: new Map() };
  const bandHeight = (CITY_BOUNDS.maxLat - CITY_BOUNDS.minLat) / FETCH_BANDS;

  for (let band = 0; band < FETCH_BANDS; band++) {
    const minLat = CITY_BOUNDS.minLat + band * bandHeight;
    const maxLat = minLat + bandHeight;

    console.log(`Band ${band + 1}/${FETCH_BANDS}: ${minLat.toFixed(4)}..${maxLat.toFixed(4)} N`);
    const response = await runQuery(bandQuery(minLat, maxLat));
    console.log(`  ${response.elements.length} ways`);
    collect(response.elements, collected);

    if (band < FETCH_BANDS - 1) await sleep(PAUSE_BETWEEN_REQUESTS_MS);
  }

  console.log('Water bodies');
  await sleep(PAUSE_BETWEEN_REQUESTS_MS);
  const water = await fetchWater();
  console.log(`  ${water.length} rivers and lakes`);

  // OSM has the streets but not the walls along them here, so fill the gaps
  // before tiling: infill has to see the whole city at once to avoid placing
  // a building across a tile seam.
  const everyBuilding = [...collected.buildings.values()].flat();
  const everyRoad = [...collected.roads.values()].flat();
  const everyArea = [...collected.areas.values()].flat();

  const gridOrigin = project({ lat: CITY_BOUNDS.minLat, lon: CITY_BOUNDS.minLon });
  const gridFar = project({ lat: CITY_BOUNDS.maxLat, lon: CITY_BOUNDS.maxLon });

  console.log('Street frontage');
  const synthesised = synthesiseFrontage({
    buildings: everyBuilding,
    roads: everyRoad,
    areas: everyArea,
    water,
    bounds: {
      minX: Math.min(gridOrigin.x, gridFar.x),
      maxX: Math.max(gridOrigin.x, gridFar.x),
      minZ: Math.min(gridOrigin.z, gridFar.z),
      maxZ: Math.max(gridOrigin.z, gridFar.z),
    },
  });
  console.log(`  ${synthesised.length} synthesised, alongside ${everyBuilding.length} mapped`);
  for (const building of synthesised) {
    fileUnderTile(collected.buildings, centroid(building.footprint), building);
  }

  await rm(OUTPUT_DIR, { recursive: true, force: true });
  await mkdir(OUTPUT_DIR, { recursive: true });

  const keys = new Set([
    ...collected.buildings.keys(),
    ...collected.roads.keys(),
    ...collected.areas.keys(),
  ]);
  let totalBuildings = 0;
  let totalRoads = 0;
  let totalAreas = 0;
  let totalBytes = 0;
  const written: string[] = [];

  for (const key of [...keys].sort()) {
    const parts = key.split('_');
    const tx = Number(parts[0]);
    const tz = Number(parts[1]);

    const buildings = collected.buildings.get(key) ?? [];
    const roads = collected.roads.get(key) ?? [];
    const areas = collected.areas.get(key) ?? [];

    // The tile format counts features in a u16 apiece.
    if (buildings.length > 0xffff || roads.length > 0xffff || areas.length > 0xffff) {
      throw new Error(`tile ${key} exceeds the per-tile feature limit`);
    }

    const tile: TileData = { id: { tx, tz }, buildings, roads, areas };
    const encoded = encodeTile(tile);
    await writeFile(join(OUTPUT_DIR, `${key}.bin`), new Uint8Array(encoded));

    totalBuildings += buildings.length;
    totalRoads += roads.length;
    totalAreas += areas.length;
    totalBytes += encoded.byteLength;
    written.push(key);
  }

  await writeFile(
    join(OUTPUT_DIR, 'water.json'),
    `${JSON.stringify({
      bodies: water.map((body) => ({
        ...(body.name === undefined ? {} : { name: body.name }),
        kind: body.kind,
        // Rounded to 10 cm, matching the tile format's precision.
        outline: body.outline.map((point) => [
          Math.round(point.x * 10) / 10,
          Math.round(point.z * 10) / 10,
        ]),
      })),
    })}\n`,
  );

  await writeFile(
    join(OUTPUT_DIR, 'index.json'),
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        bounds: CITY_BOUNDS,
        grid: GRID_SIZE,
        tiles: written,
        water: water.length,
        attribution: '© OpenStreetMap contributors, ODbL 1.0',
      },
      null,
      2,
    )}\n`,
  );

  console.log(
    `\nWrote ${written.length} tiles: ${totalBuildings} buildings ` +
      `(${synthesised.length} synthesised), ${totalRoads} roads, ` +
      `${totalAreas} land-cover areas, ${water.length} water bodies, ` +
      `${(totalBytes / 1024 / 1024).toFixed(2)} MB`,
  );
}

await main();
