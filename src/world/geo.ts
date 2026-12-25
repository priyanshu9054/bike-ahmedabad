/**
 * Local tangent-plane projection.
 *
 * The playable area is under 10 km across, so a full map projection buys
 * nothing. We flatten lat/lon onto a plane touching the Earth at
 * {@link CITY_ORIGIN}: metres east become +x, metres north become -z, and +y is
 * up. That matches three.js's right-handed Y-up space, where a camera with no
 * rotation looks down -z — so "forward" is north.
 *
 * Error at the far corner of an 8 km map is a few centimetres, well under the
 * 10 cm quantisation the tile format already applies.
 */

import { CITY_ORIGIN } from '@/config/city';

/** Metres per degree of latitude. Varies by under 1% over the map; a constant is fine. */
const METRES_PER_DEG_LAT = 111_320;

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

/** A point on the local ground plane, in metres from the city origin. */
export interface GroundPoint {
  readonly x: number;
  readonly z: number;
}

/** Metres per degree of longitude shrinks with latitude. */
export function metresPerDegLon(latDeg: number): number {
  return METRES_PER_DEG_LAT * Math.cos((latDeg * Math.PI) / 180);
}

const ORIGIN_METRES_PER_DEG_LON = metresPerDegLon(CITY_ORIGIN.lat);

/** Project geographic coordinates into local ground metres. */
export function project({ lat, lon }: LatLon): GroundPoint {
  return {
    x: (lon - CITY_ORIGIN.lon) * ORIGIN_METRES_PER_DEG_LON,
    z: -(lat - CITY_ORIGIN.lat) * METRES_PER_DEG_LAT,
  };
}

/** Inverse of {@link project}. */
export function unproject({ x, z }: GroundPoint): LatLon {
  return {
    lat: CITY_ORIGIN.lat - z / METRES_PER_DEG_LAT,
    lon: CITY_ORIGIN.lon + x / ORIGIN_METRES_PER_DEG_LON,
  };
}

/** Planar distance in metres between two ground points. */
export function groundDistance(a: GroundPoint, b: GroundPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
