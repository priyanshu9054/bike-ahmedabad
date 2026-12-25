/**
 * The small vocabulary of feature kinds shared by the build-time fetcher and
 * the runtime. Kinds are stored as a single byte per feature, so the numbers
 * are part of the tile format: append new ones, never renumber.
 */

export const BuildingKind = {
  Generic: 0,
  Residential: 1,
  Commercial: 2,
  Civic: 3,
  Worship: 4,
  Industrial: 5,
  Heritage: 6,
} as const;

export type BuildingKind = (typeof BuildingKind)[keyof typeof BuildingKind];

export const RoadKind = {
  /** Narrow lanes of the walled city's pols. */
  Lane: 0,
  Residential: 1,
  Secondary: 2,
  Primary: 3,
  Cycleway: 4,
  Footway: 5,
} as const;

export type RoadKind = (typeof RoadKind)[keyof typeof RoadKind];

/** Carriageway width in metres, used to build the road ribbons. */
export const ROAD_WIDTHS: Readonly<Record<RoadKind, number>> = {
  [RoadKind.Lane]: 4,
  [RoadKind.Residential]: 7,
  [RoadKind.Secondary]: 11,
  [RoadKind.Primary]: 16,
  [RoadKind.Cycleway]: 3,
  [RoadKind.Footway]: 2.5,
};

/** Rooftop and wall tints, chosen to read as Ahmedabad's sandstone and render stock. */
export const BUILDING_COLOURS: Readonly<Record<BuildingKind, number>> = {
  [BuildingKind.Generic]: 0xc9b8a2,
  [BuildingKind.Residential]: 0xd3bda4,
  [BuildingKind.Commercial]: 0xbdbfc4,
  [BuildingKind.Civic]: 0xcfc9bb,
  [BuildingKind.Worship]: 0xe0d6c3,
  [BuildingKind.Industrial]: 0xa9a9a4,
  [BuildingKind.Heritage]: 0xc08f63,
};

export const ROAD_COLOURS: Readonly<Record<RoadKind, number>> = {
  [RoadKind.Lane]: 0x8c8781,
  [RoadKind.Residential]: 0x807b76,
  [RoadKind.Secondary]: 0x6f6b67,
  [RoadKind.Primary]: 0x615e5b,
  [RoadKind.Cycleway]: 0x6b7a63,
  [RoadKind.Footway]: 0x9a948c,
};

export const WaterKind = {
  /** The Sabarmati and its riverfront channel. */
  River: 0,
  Lake: 1,
  Pond: 2,
} as const;

export type WaterKind = (typeof WaterKind)[keyof typeof WaterKind];

export const WATER_COLOURS: Readonly<Record<WaterKind, number>> = {
  [WaterKind.River]: 0x3b6b7a,
  [WaterKind.Lake]: 0x35697f,
  [WaterKind.Pond]: 0x3f7382,
};
