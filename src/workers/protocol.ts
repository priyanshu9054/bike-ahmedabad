/**
 * Message contract between the main thread and the tile builder worker.
 *
 * The worker receives a raw tile file and returns vertex buffers. Every
 * `Float32Array` in a reply is listed as transferable, so the main thread
 * adopts the memory instead of copying it.
 */

import type { GeometryBuffers } from '@/world/mesh';
import type { TileId } from '@/world/tiles';

export interface BuildTileRequest {
  readonly type: 'build';
  readonly id: TileId;
  /** The tile's `.bin` contents. Transferred, so the sender loses access. */
  readonly buffer: ArrayBuffer;
}

export interface BuildTileResponse {
  readonly type: 'built';
  readonly id: TileId;
  readonly buildings: GeometryBuffers;
  readonly roofs: GeometryBuffers;
  readonly shopfronts: GeometryBuffers;
  readonly roads: GeometryBuffers;
  readonly areas: GeometryBuffers;
  /**
   * Street furniture as placements rather than geometry: five floats each —
   * kind, x, z, rotation, scale — drawn later as instanced models.
   */
  readonly props: Float32Array;
  /**
   * Axis-aligned footprint bounds, four floats per building
   * (`minX, minZ, maxX, maxZ`), used for collision without re-reading the tile.
   */
  readonly obstacles: Float32Array;
}

export interface BuildTileFailure {
  readonly type: 'failed';
  readonly id: TileId;
  readonly reason: string;
}

export type WorkerRequest = BuildTileRequest;
export type WorkerResponse = BuildTileResponse | BuildTileFailure;

/** Collect the transferable buffers in a reply. */
export function transferablesOf(response: WorkerResponse): Transferable[] {
  if (response.type === 'failed') return [];
  return [
    response.buildings.positions.buffer,
    response.buildings.normals.buffer,
    response.buildings.colors.buffer,
    response.buildings.uvs.buffer,
    response.roofs.positions.buffer,
    response.roofs.normals.buffer,
    response.roofs.colors.buffer,
    response.roofs.uvs.buffer,
    response.shopfronts.positions.buffer,
    response.shopfronts.normals.buffer,
    response.shopfronts.colors.buffer,
    response.shopfronts.uvs.buffer,
    response.roads.positions.buffer,
    response.roads.normals.buffer,
    response.roads.colors.buffer,
    response.roads.uvs.buffer,
    response.areas.positions.buffer,
    response.areas.normals.buffer,
    response.areas.colors.buffer,
    response.areas.uvs.buffer,
    response.props.buffer,
    response.obstacles.buffer,
  ] as Transferable[];
}
