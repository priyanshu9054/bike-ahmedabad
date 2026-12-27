/**
 * Decodes tile files and builds their geometry off the main thread.
 *
 * Extruding a few hundred footprints takes long enough to drop frames if done
 * while riding, so every tile goes through here. The worker is stateless: one
 * request in, one reply out.
 */

import { buildTileGeometry, buildTileProps } from '@/world/mesh';
import { decodeTile, type TileData } from '@/world/tiles';
import { transferablesOf, type WorkerRequest, type WorkerResponse } from '@/workers/protocol';

/**
 * Pack footprints for collision: bounding box, vertex count, then the ring.
 *
 * The box alone would be cheaper, but a building set at an angle to its street
 * has a box that covers the street, and the rider would hit a wall in the open.
 */
function obstaclesOf(tile: TileData): Float32Array {
  let floats = 0;
  for (const building of tile.buildings) floats += 5 + building.footprint.length * 2;

  const packed = new Float32Array(floats);
  let at = 0;

  for (const building of tile.buildings) {
    const ring = building.footprint;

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

    packed[at] = minX;
    packed[at + 1] = minZ;
    packed[at + 2] = maxX;
    packed[at + 3] = maxZ;
    packed[at + 4] = ring.length;
    at += 5;

    for (const point of ring) {
      packed[at] = point.x;
      packed[at + 1] = point.z;
      at += 2;
    }
  }

  return packed;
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
      roofs: geometry.roofs,
      shopfronts: geometry.shopfronts,
      roads: geometry.roads,
      areas: geometry.areas,
      props: buildTileProps(tile),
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
