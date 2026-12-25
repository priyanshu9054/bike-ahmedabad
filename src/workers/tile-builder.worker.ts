/**
 * Decodes tile files and builds their geometry off the main thread.
 *
 * Extruding a few hundred footprints takes long enough to drop frames if done
 * while riding, so every tile goes through here. The worker is stateless: one
 * request in, one reply out.
 */

import { buildTileGeometry } from '@/world/mesh';
import { decodeTile, type TileData } from '@/world/tiles';
import { transferablesOf, type WorkerRequest, type WorkerResponse } from '@/workers/protocol';

/** Footprint bounds for collision, four floats per building. */
function obstaclesOf(tile: TileData): Float32Array {
  const bounds = new Float32Array(tile.buildings.length * 4);

  tile.buildings.forEach((building, index) => {
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;

    for (const point of building.footprint) {
      if (point.x < minX) minX = point.x;
      if (point.z < minZ) minZ = point.z;
      if (point.x > maxX) maxX = point.x;
      if (point.z > maxZ) maxZ = point.z;
    }

    const at = index * 4;
    bounds[at] = minX;
    bounds[at + 1] = minZ;
    bounds[at + 2] = maxX;
    bounds[at + 3] = maxZ;
  });

  return bounds;
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type !== 'build') return;

  let response: WorkerResponse;
  try {
    const tile = decodeTile(request.id, request.buffer);
    const geometry = buildTileGeometry(tile);
    response = {
      type: 'built',
      id: request.id,
      buildings: geometry.buildings,
      roads: geometry.roads,
      areas: geometry.areas,
      obstacles: obstaclesOf(tile),
    };
  } catch (error) {
    response = {
      type: 'failed',
      id: request.id,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  self.postMessage(response, { transfer: transferablesOf(response) });
});
