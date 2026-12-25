import { describe, expect, it } from 'vitest';

import { CITY_BOUNDS, CITY_ORIGIN } from '@/config/city';
import { groundDistance, project, unproject } from '@/world/geo';

describe('project', () => {
  it('puts the city origin at the local origin', () => {
    const at = project(CITY_ORIGIN);
    expect(at.x).toBeCloseTo(0, 6);
    expect(at.z).toBeCloseTo(0, 6);
  });

  it('maps north to -z and east to +x', () => {
    const north = project({ lat: CITY_ORIGIN.lat + 0.01, lon: CITY_ORIGIN.lon });
    const east = project({ lat: CITY_ORIGIN.lat, lon: CITY_ORIGIN.lon + 0.01 });

    expect(north.z).toBeLessThan(0);
    expect(north.x).toBeCloseTo(0, 6);
    expect(east.x).toBeGreaterThan(0);
    expect(east.z).toBeCloseTo(0, 6);
  });

  it('round-trips through unproject across the whole map', () => {
    const corners = [
      { lat: CITY_BOUNDS.minLat, lon: CITY_BOUNDS.minLon },
      { lat: CITY_BOUNDS.maxLat, lon: CITY_BOUNDS.maxLon },
      { lat: CITY_BOUNDS.minLat, lon: CITY_BOUNDS.maxLon },
    ];

    for (const corner of corners) {
      const back = unproject(project(corner));
      expect(back.lat).toBeCloseTo(corner.lat, 9);
      expect(back.lon).toBeCloseTo(corner.lon, 9);
    }
  });

  it('scales a degree of latitude to about 111 km', () => {
    const away = project({ lat: CITY_ORIGIN.lat + 1, lon: CITY_ORIGIN.lon });
    expect(Math.abs(away.z)).toBeCloseTo(111_320, 0);
  });

  it('makes a degree of longitude shorter than one of latitude at this latitude', () => {
    const north = project({ lat: CITY_ORIGIN.lat + 0.1, lon: CITY_ORIGIN.lon });
    const east = project({ lat: CITY_ORIGIN.lat, lon: CITY_ORIGIN.lon + 0.1 });
    expect(east.x).toBeLessThan(Math.abs(north.z));
  });
});

describe('groundDistance', () => {
  it('measures a plain Euclidean distance', () => {
    expect(groundDistance({ x: 0, z: 0 }, { x: 3, z: 4 })).toBeCloseTo(5, 9);
  });
});
