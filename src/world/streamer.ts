/**
 * Keeps the city around the rider loaded and everything else unloaded.
 *
 * Tiles are fetched as needed, handed to a small pool of workers for geometry
 * building, and added to the scene as one mesh each of buildings, roads and
 * land cover.
 * Tiles that fall outside the keep radius are disposed. The streamer also owns
 * the obstacle bounds the bike collides against, since they arrive with the
 * same worker reply as the geometry.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshStandardMaterial,
  type Material,
  type Object3D,
} from 'three';

import { TILE_SIZE_M } from '@/config/city';
import type { GroundPoint } from '@/world/geo';
import type { GeometryBuffers } from '@/world/mesh';
import { facadeTexture, groundTexture, roadTexture } from '@/world/textures';
import {
  isInsideGrid,
  tileKey,
  tileOrigin,
  tilePath,
  tilesWithin,
  type TileId,
} from '@/world/tiles';
import type { WorkerRequest, WorkerResponse } from '@/workers/protocol';

/** How far from the rider tiles are fetched. */
export const LOAD_RADIUS_M = 1_100;

/** Tiles are kept a little past the load radius so edge wobble does not thrash. */
export const KEEP_RADIUS_M = LOAD_RADIUS_M + 400;

/** Workers in flight at once. More than this just queues behind the network. */
const MAX_WORKERS = 4;

interface LoadedTile {
  readonly buildings: Mesh | undefined;
  readonly roads: Mesh | undefined;
  readonly areas: Mesh | undefined;
  readonly props: Mesh | undefined;
  /** Footprint bounds, four floats per building. */
  readonly obstacles: Float32Array;
}

export interface StreamerStats {
  readonly loaded: number;
  readonly pending: number;
}

function makeMesh(buffers: GeometryBuffers, material: Material, casts: boolean): Mesh | undefined {
  if (buffers.positions.length === 0) return undefined;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(buffers.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(buffers.normals, 3));
  geometry.setAttribute('color', new BufferAttribute(buffers.colors, 3));
  geometry.setAttribute('uv', new BufferAttribute(buffers.uvs, 2));
  geometry.computeBoundingSphere();

  const mesh = new Mesh(geometry, material);
  // Roads are flat on the ground: they receive shadow but casting from them
  // only ever produces z-fighting with the surface they lie on.
  mesh.castShadow = casts;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

export class CityStreamer {
  private readonly loaded = new Map<string, LoadedTile>();
  private readonly inFlight = new Set<string>();
  private readonly queue: TileId[] = [];
  private readonly workers: Worker[] = [];
  private readonly idleWorkers: Worker[] = [];
  private readonly knownTiles: ReadonlySet<string> | undefined;

  /**
   * Standard rather than Lambert, so the sky environment contributes a real
   * ambient and a little sheen. Everything here is rough, unpolished
   * masonry and tarmac, so metalness stays at zero throughout.
   */
  private readonly buildingMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0,
    map: facadeTexture(),
  });

  private readonly roadMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0,
    map: roadTexture(),
  });

  private readonly areaMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    map: groundTexture(),
  });

  private readonly propMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0,
  });

  private disposed = false;

  /**
   * @param root Node the tile meshes are parented to.
   * @param knownTiles Keys present in the manifest. Tiles outside it are empty
   *   city blocks rather than missing files, so we skip the 404.
   */
  constructor(
    private readonly root: Object3D,
    knownTiles?: Iterable<string>,
  ) {
    this.knownTiles = knownTiles === undefined ? undefined : new Set(knownTiles);

    const poolSize = Math.max(1, Math.min(MAX_WORKERS, navigator.hardwareConcurrency || 2));
    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker(new URL('../workers/tile-builder.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
        this.onWorkerReply(worker, event.data);
      });
      this.workers.push(worker);
      this.idleWorkers.push(worker);
    }
  }

  /** Bring the loaded set in line with the rider's position. */
  update(centre: GroundPoint): void {
    if (this.disposed) return;

    const wanted = tilesWithin(centre, LOAD_RADIUS_M);
    const wantedKeys = new Set(wanted.map(tileKey));

    for (const id of wanted) {
      const key = tileKey(id);
      if (this.loaded.has(key) || this.inFlight.has(key)) continue;
      if (this.knownTiles !== undefined && !this.knownTiles.has(key)) continue;
      if (this.queue.some((queued) => tileKey(queued) === key)) continue;
      this.queue.push(id);
    }

    // Drop tiles the rider has left well behind.
    for (const [key, tile] of this.loaded) {
      if (wantedKeys.has(key)) continue;
      const parts = key.split('_');
      const id = { tx: Number(parts[0]), tz: Number(parts[1]) };
      if (this.distanceToTile(id, centre) <= KEEP_RADIUS_M) continue;

      this.disposeTile(tile);
      this.loaded.delete(key);
    }

    this.pump();
  }

  /**
   * Footprint bounds of buildings whose tile is near `point`, as a flat
   * `minX, minZ, maxX, maxZ` sequence per building.
   */
  obstaclesNear(point: GroundPoint): Float32Array[] {
    const nearby: Float32Array[] = [];
    for (const id of tilesWithin(point, 120)) {
      const tile = this.loaded.get(tileKey(id));
      if (tile !== undefined && tile.obstacles.length > 0) nearby.push(tile.obstacles);
    }
    return nearby;
  }

  stats(): StreamerStats {
    return { loaded: this.loaded.size, pending: this.queue.length + this.inFlight.size };
  }

  dispose(): void {
    this.disposed = true;
    for (const worker of this.workers) worker.terminate();
    for (const tile of this.loaded.values()) this.disposeTile(tile);
    this.loaded.clear();
    this.buildingMaterial.map?.dispose();
    this.roadMaterial.map?.dispose();
    this.areaMaterial.map?.dispose();
    this.buildingMaterial.dispose();
    this.roadMaterial.dispose();
    this.areaMaterial.dispose();
    this.propMaterial.dispose();
  }

  private distanceToTile(id: TileId, centre: GroundPoint): number {
    const centreOfTile = tileCentre(id);
    return Math.hypot(centreOfTile.x - centre.x, centreOfTile.z - centre.z);
  }

  /** Hand queued tiles to idle workers, fetching each tile's bytes first. */
  private pump(): void {
    while (this.idleWorkers.length > 0 && this.queue.length > 0) {
      const id = this.queue.shift();
      if (id === undefined) break;
      if (!isInsideGrid(id)) continue;

      const worker = this.idleWorkers.pop();
      if (worker === undefined) break;

      const key = tileKey(id);
      this.inFlight.add(key);
      void this.dispatch(worker, id, key);
    }
  }

  private async dispatch(worker: Worker, id: TileId, key: string): Promise<void> {
    try {
      const response = await fetch(tilePath(id));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const buffer = await response.arrayBuffer();
      if (this.disposed) return;

      const request: WorkerRequest = { type: 'build', id, buffer };
      worker.postMessage(request, [buffer]);
    } catch (error) {
      console.warn(`tile ${key} could not be loaded:`, error);
      this.inFlight.delete(key);
      this.releaseWorker(worker);
    }
  }

  private onWorkerReply(worker: Worker, response: WorkerResponse): void {
    const key = tileKey(response.id);
    this.inFlight.delete(key);

    if (this.disposed) return;

    if (response.type === 'failed') {
      console.warn(`tile ${key} could not be built: ${response.reason}`);
    } else {
      const buildings = makeMesh(response.buildings, this.buildingMaterial, true);
      const roads = makeMesh(response.roads, this.roadMaterial, false);
      const areas = makeMesh(response.areas, this.areaMaterial, false);
      const props = makeMesh(response.props, this.propMaterial, true);
      for (const mesh of [buildings, roads, areas, props]) {
        if (mesh !== undefined) this.root.add(mesh);
      }
      this.loaded.set(key, { buildings, roads, areas, props, obstacles: response.obstacles });
    }

    this.releaseWorker(worker);
    this.pump();
  }

  private releaseWorker(worker: Worker): void {
    if (!this.disposed && !this.idleWorkers.includes(worker)) this.idleWorkers.push(worker);
  }

  private disposeTile(tile: LoadedTile): void {
    for (const mesh of [tile.buildings, tile.roads, tile.areas, tile.props]) {
      if (mesh === undefined) continue;
      this.root.remove(mesh);
      mesh.geometry.dispose();
    }
  }
}

/** Centre of a tile in local ground metres. */
function tileCentre(id: TileId): GroundPoint {
  const origin = tileOrigin(id);
  return { x: origin.x + TILE_SIZE_M / 2, z: origin.z - TILE_SIZE_M / 2 };
}
