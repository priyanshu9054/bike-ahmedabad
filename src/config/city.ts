/**
 * Everything specific to Ahmedabad lives here: the patch of the city the game
 * covers, how tall an unlabelled building is assumed to be, and the landmarks
 * the HUD names as you ride past them.
 */

/** Geographic bounds of the playable area. */
export interface CityBounds {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
}

export interface Landmark {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
}

/**
 * Sidi Saiyyed Mosque, near the north-east corner of the walled city. Used as
 * the projection origin so local coordinates stay small over the whole map.
 */
export const CITY_ORIGIN = { lat: 23.0276, lon: 72.5806 } as const;

/**
 * Roughly 6.7 km north-south by 8.2 km east-west, spanning the walled city,
 * the Sabarmati riverfront and the western neighbourhoods out to IIM.
 */
export const CITY_BOUNDS: CityBounds = {
  minLat: 23.0,
  maxLat: 23.06,
  minLon: 72.54,
  maxLon: 72.62,
};

/** Edge length of one streamed tile, in metres. */
export const TILE_SIZE_M = 500;

/**
 * Where the fly-in ends and the ride begins: the riverfront cycle promenade,
 * 15 m from the water with 400 m of clear path in either direction.
 *
 * Worth keeping those two properties if this ever moves. Picking a riverfront
 * point by eye lands you either in the riverbed itself — 100 m from the nearest
 * road — or on a street boxed in by a building six metres ahead.
 */
export const SPAWN = { lat: 23.02905, lon: 72.5757 } as const;

/** Storeys are not always tagged; Ahmedabad averages a little over 3 m each. */
export const METRES_PER_LEVEL = 3.2;

/** Fallback heights (metres) when OSM gives neither height nor level count. */
export const DEFAULT_HEIGHTS: Readonly<Record<string, number>> = {
  house: 6,
  residential: 9,
  apartments: 15,
  commercial: 12,
  retail: 8,
  industrial: 10,
  warehouse: 8,
  school: 9,
  hospital: 15,
  temple: 12,
  mosque: 12,
  civic: 12,
  office: 18,
  yes: 8,
};

export const FALLBACK_HEIGHT_M = 8;

export const LANDMARKS: readonly Landmark[] = [
  { name: 'Sidi Saiyyed Mosque', lat: 23.0276, lon: 72.5806 },
  { name: 'Teen Darwaza', lat: 23.0244, lon: 72.5873 },
  { name: 'Bhadra Fort', lat: 23.0247, lon: 72.5848 },
  { name: 'Jama Masjid', lat: 23.0244, lon: 72.5879 },
  { name: 'Manek Chowk', lat: 23.0225, lon: 72.5897 },
  { name: 'Kankaria Lake', lat: 22.9969, lon: 72.6008 },
  { name: 'Sabarmati Riverfront', lat: 23.0305, lon: 72.5745 },
  { name: 'Law Garden', lat: 23.0225, lon: 72.5589 },
  { name: 'Gujarat University', lat: 23.0369, lon: 72.5466 },
  { name: 'IIM Ahmedabad', lat: 23.0333, lon: 72.5286 },
  { name: 'Sabarmati Ashram', lat: 23.0608, lon: 72.5806 },
  { name: 'Ellis Bridge', lat: 23.0225, lon: 72.5736 },
  { name: 'Riverfront Flower Park', lat: 23.0442, lon: 72.5797 },
] as const;
