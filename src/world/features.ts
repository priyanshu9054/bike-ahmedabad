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

/**
 * Wall tints, multiplied over the photographed facade sheet.
 *
 * Near-white on purpose. These used to be the whole colour of a building, so
 * they carried Ahmedabad's sandstone; now a photograph of brick or plaster
 * does that, and tinting it by sandstone only turns every wall muddy. What
 * is left is a nudge per kind — and, just as importantly, the channel the
 * baked contact shading and storey banding ride on.
 */
export const BUILDING_COLOURS: Readonly<Record<BuildingKind, number>> = {
  [BuildingKind.Generic]: 0xeae6de,
  [BuildingKind.Residential]: 0xeee7db,
  [BuildingKind.Commercial]: 0xe6e8ea,
  [BuildingKind.Civic]: 0xeeebe3,
  [BuildingKind.Worship]: 0xf2ece0,
  [BuildingKind.Industrial]: 0xe2e2e0,
  [BuildingKind.Heritage]: 0xf0ddc6,
};

export const ROAD_COLOURS: Readonly<Record<RoadKind, number>> = {
  [RoadKind.Lane]: 0x8c8781,
  [RoadKind.Residential]: 0x807b76,
  [RoadKind.Secondary]: 0x6f6b67,
  [RoadKind.Primary]: 0x615e5b,
  [RoadKind.Cycleway]: 0x6b7a63,
  [RoadKind.Footway]: 0x9a948c,
};

/**
 * Land cover. These are what stop the city floating on one endless brown
 * plane: parks, blocks, the sand of the riverbed. They are drawn as flat
 * polygons under everything else.
 */
export const AreaKind = {
  Park: 0,
  Grass: 1,
  Pitch: 2,
  Residential: 3,
  Commercial: 4,
  Industrial: 5,
  Institutional: 6,
  /** Sabarmati riverbed and other exposed sand. */
  Sand: 7,
  Parking: 8,
} as const;

export type AreaKind = (typeof AreaKind)[keyof typeof AreaKind];

/** Ground tints, kept dusty and warm — this is Gujarat, not northern Europe. */
export const AREA_COLOURS: Readonly<Record<AreaKind, number>> = {
  [AreaKind.Park]: 0x7f9a62,
  [AreaKind.Grass]: 0x90a56c,
  [AreaKind.Pitch]: 0x6f8f5a,
  [AreaKind.Residential]: 0xab9e8a,
  [AreaKind.Commercial]: 0xb5b1aa,
  [AreaKind.Industrial]: 0xa29e96,
  [AreaKind.Institutional]: 0xc0b7a3,
  [AreaKind.Sand]: 0xc3b285,
  [AreaKind.Parking]: 0x8d8a85,
};

/**
 * Which street-prop model a placement refers to. Order is part of the tile
 * protocol, so append rather than renumber.
 *
 * Eight people rather than one: a pavement of identical figures reads worse
 * than an empty one, and variety is the cheapest realism there is.
 */
export const PropKind = {
  Person0: 0,
  Person1: 1,
  Person2: 2,
  Person3: 3,
  Person4: 4,
  Person5: 5,
  Person6: 6,
  Person7: 7,
  Rickshaw: 8,
  TreeSmall: 9,
  TreeLarge: 10,
  Car0: 11,
  Car1: 12,
  Car2: 13,
  Van: 14,
} as const;

export type PropKind = (typeof PropKind)[keyof typeof PropKind];

/** How many of the kinds above are people. */
export const PERSON_KIND_COUNT = 8;

/** The car kinds, as a contiguous run. */
export const CAR_KINDS = [11, 12, 13, 14] as const;

/**
 * Object names in `props.glb`, indexed by {@link PropKind}.
 *
 * The stand-ins only carry four figures; the eight person kinds map onto them
 * in pairs. They are the fallback for when the authored characters are
 * missing, where having four is already better than the alternative.
 */
export const PROP_MODEL_NAMES: readonly string[] = [
  'person_0',
  'person_1',
  'person_2',
  'person_3',
  'person_0',
  'person_1',
  'person_2',
  'person_3',
  'rickshaw',
  'tree_0',
  'tree_1',
  'car_0',
  'car_1',
  'car_2',
  // No primitive stand-in for the van: it only ever appears as an authored
  // model, and an empty name simply yields no instance.
  '',
];

export const PROP_KIND_COUNT = PROP_MODEL_NAMES.length;

/** Floats per placement: kind, x, z, rotation about y, scale. */
export const PLACEMENT_STRIDE = 5;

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
