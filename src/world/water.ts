/**
 * The city's rivers and lakes.
 *
 * Unlike buildings these are few, large, and static, so they ship as one JSON
 * file of outlines in local ground metres and become a single mesh at startup.
 * The Sabarmati alone spans the whole map, which is exactly why it does not fit
 * the per-tile format.
 */

import type { WaterKind } from '@/world/features';
import type { GroundPoint } from '@/world/geo';

export interface WaterBody {
  /** Present when OpenStreetMap names the feature. */
  readonly name: string | undefined;
  readonly kind: WaterKind;
  /** Closed outline in local ground metres. */
  readonly outline: readonly GroundPoint[];
}

/** On-disk shape of `city/water.json`. Outlines are `[x, z]` pairs. */
interface WaterFile {
  readonly bodies: readonly {
    readonly name?: string;
    readonly kind: number;
    readonly outline: readonly (readonly [number, number])[];
  }[];
}

export const WATER_PATH = 'city/water.json';

/** Fetch and parse the water file. Returns nothing if it is absent. */
export async function loadWater(path: string = WATER_PATH): Promise<WaterBody[]> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const file = (await response.json()) as WaterFile;
  return file.bodies.map((body) => ({
    name: body.name,
    kind: body.kind as WaterKind,
    outline: body.outline.map(([x, z]) => ({ x, z })),
  }));
}
