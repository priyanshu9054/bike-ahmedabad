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
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type Material,
  type Object3D,
} from 'three';

import { TILE_SIZE_M } from '@/config/city';
import type { GroundPoint } from '@/world/geo';
import type { GeometryBuffers } from '@/world/mesh';
import {
  facadeSurface,
  groundSurface,
  roadSurface,
  roofSurface,
  shopfrontSurface,
} from '@/world/textures';
import { PLACEMENT_STRIDE, PROP_KIND_COUNT, PropKind } from '@/world/features';
import type { PropModel } from '@/world/props';
import type { ActorPlacement } from '@/world/crowd';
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

/**
 * How far out vehicles are drawn.
 *
 * Authored vehicles are 2,000 triangles each against 20 or so for a person's
 * stand-in, and there are nearly eleven thousand parked inside the streaming
 * radius. Drawn everywhere that is 21 million triangles, against roughly
 * 270,000 for every building, road and pavement in range put together. A
 * parked car half a kilometre away is a few pixels; beyond this radius they
 * simply are not built.
 */
export const VEHICLE_RADIUS_M = 220;

/** Prop kinds subject to that radius. */
const VEHICLE_KINDS: ReadonlySet<number> = new Set([
  PropKind.Rickshaw,
  PropKind.Car0,
  PropKind.Car1,
  PropKind.Car2,
  PropKind.Van,
]);

/** Workers in flight at once. More than this just queues behind the network. */
const MAX_WORKERS = 4;

interface LoadedTile {
  readonly buildings: Mesh | undefined;
  readonly roofs: Mesh | undefined;
  readonly shopfronts: Mesh | undefined;
  readonly roads: Mesh | undefined;
  readonly areas: Mesh | undefined;
  /** One instanced mesh per prop kind present on this tile. */
  readonly props: readonly InstancedMesh[];
  /** The raw placements, kept so authored actors can be spawned from them. */
  readonly placements: Float32Array;
  /** Whether this tile was close enough to have had its vehicles built. */
  readonly vehiclesBuilt: boolean;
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
  /**
   * Standard materials with relief and gloss, not just colour.
   *
   * `normalScale` is left at one: the sheets were authored at the strength
   * they should be read at, and scaling it here would mean two places to
   * tune the same thing.
   */
  private readonly buildingMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    ...facadeSurface(),
  });

  /** Rooftops: flat, dusty, and nothing like a wall. */
  private readonly roofMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    ...roofSurface(),
  });

  /** The ground storey, where a street is actually read from a bike. */
  private readonly shopfrontMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    ...shopfrontSurface(),
  });

  private readonly roadMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    ...roadSurface(),
  });

  private readonly areaMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    ...groundSurface(),
  });

  private propModels: readonly (PropModel | undefined)[] = [];

  /** Placements held back because the models had not loaded yet. */
  private readonly pendingProps = new Map<string, Float32Array>();

  /**
   * Prop kinds drawn by someone else — an authored, animated model rather
   * than the low-poly stand-in. The streamer skips instancing these so a
   * person is never drawn twice, once walking and once standing inside
   * themselves.
   */
  private authoredKinds: ReadonlySet<number> = new Set();

  private disposed = false;

  /** Last known rider position, for deciding which tiles get vehicles. */
  private centre: GroundPoint = { x: 0, z: 0 };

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

    this.centre = centre;

    const wanted = tilesWithin(centre, LOAD_RADIUS_M);
    const wantedKeys = new Set(wanted.map(tileKey));

    // Build or drop a tile's vehicles as the rider crosses the radius.
    for (const [key, tile] of this.loaded) {
      const parts = key.split('_');
      const id = { tx: Number(parts[0]), tz: Number(parts[1]) };
      const near = this.distanceToTile(id, centre) <= VEHICLE_RADIUS_M;
      if (near === tile.vehiclesBuilt) continue;

      for (const mesh of tile.props) {
        this.root.remove(mesh);
        mesh.dispose();
      }
      const props = this.instanceProps(tile.placements, near);
      for (const mesh of props) this.root.add(mesh);
      this.loaded.set(key, { ...tile, props, vehiclesBuilt: near });
    }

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

  /**
   * Hand the streamer its prop models.
   *
   * Tiles stream in before a 94 kB glTF can land, so any placements that
   * arrived in the meantime are instanced now rather than lost.
   */
  setPropModels(models: readonly (PropModel | undefined)[]): void {
    this.propModels = models;
    if (this.disposed) return;

    for (const [key, placements] of this.pendingProps) {
      const tile = this.loaded.get(key);
      if (tile === undefined) continue;
      const props = this.instanceProps(placements, tile.vehiclesBuilt);
      for (const mesh of props) this.root.add(mesh);
      this.loaded.set(key, { ...tile, props });
    }
    this.pendingProps.clear();
  }

  /**
   * Turn one tile's placements into an instanced mesh per kind.
   *
   * A mesh per kind per tile rather than one pool for the whole city: tiles
   * come and go constantly, and rebuilding a shared pool on every load costs
   * more than the handful of extra draw calls this spends.
   */
  private instanceProps(placements: Float32Array, withVehicles: boolean): InstancedMesh[] {
    if (this.propModels.length === 0 || placements.length === 0) return [];

    const counts = new Array<number>(PROP_KIND_COUNT).fill(0);
    for (let at = 0; at + PLACEMENT_STRIDE - 1 < placements.length; at += PLACEMENT_STRIDE) {
      const kind = placements[at] ?? -1;
      if (kind >= 0 && kind < PROP_KIND_COUNT) counts[kind] = (counts[kind] ?? 0) + 1;
    }

    const meshes: InstancedMesh[] = [];
    const written = new Array<number>(PROP_KIND_COUNT).fill(0);

    for (let kind = 0; kind < PROP_KIND_COUNT; kind++) {
      const count = counts[kind] ?? 0;
      const model = this.propModels[kind];
      if (count === 0 || model === undefined || this.authoredKinds.has(kind)) continue;
      if (!withVehicles && VEHICLE_KINDS.has(kind)) continue;

      const mesh = new InstancedMesh(model.geometry, model.material, count);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      meshes[kind] = mesh;
    }

    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const up = new Vector3(0, 1, 0);

    for (let at = 0; at + PLACEMENT_STRIDE - 1 < placements.length; at += PLACEMENT_STRIDE) {
      const kind = placements[at] ?? -1;
      const mesh = meshes[kind];
      if (mesh === undefined) continue;

      position.set(placements[at + 1] ?? 0, 0, placements[at + 2] ?? 0);
      rotation.setFromAxisAngle(up, placements[at + 3] ?? 0);
      const size = placements[at + 4] ?? 1;
      scale.set(size, size, size);

      matrix.compose(position, rotation, scale);
      const index = written[kind] ?? 0;
      mesh.setMatrixAt(index, matrix);
      written[kind] = index + 1;
    }

    const built = meshes.filter((mesh): mesh is InstancedMesh => mesh !== undefined);
    for (const mesh of built) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    return built;
  }

  /**
   * Say which prop kinds an authored model has taken over.
   *
   * Tiles already on screen are rebuilt, so the stand-ins for those kinds go
   * as soon as the real model lands rather than at the next tile load.
   */
  setAuthoredKinds(kinds: ReadonlySet<number>): void {
    this.authoredKinds = kinds;
    if (this.disposed) return;

    for (const [key, tile] of this.loaded) {
      for (const mesh of tile.props) {
        this.root.remove(mesh);
        mesh.dispose();
      }
      const props = this.instanceProps(tile.placements, tile.vehiclesBuilt);
      for (const mesh of props) this.root.add(mesh);
      this.loaded.set(key, { ...tile, props });
    }
  }

  /**
   * Placements of the given kinds within `radius` of a point.
   *
   * Walked per call rather than indexed: an actor budget of a few dozen means
   * this runs over a few thousand placements a frame at most, which is far
   * cheaper than keeping a spatial index in step with a streaming city.
   */
  placementsNear(
    kinds: ReadonlySet<number>,
    centre: GroundPoint,
    radius: number,
  ): ActorPlacement[] {
    const found: ActorPlacement[] = [];
    const limit = radius * radius;

    for (const id of tilesWithin(centre, radius)) {
      const tile = this.loaded.get(tileKey(id));
      if (tile === undefined) continue;

      const placements = tile.placements;
      for (let at = 0; at + PLACEMENT_STRIDE - 1 < placements.length; at += PLACEMENT_STRIDE) {
        const kind = placements[at] ?? -1;
        if (!kinds.has(kind)) continue;

        const x = placements[at + 1] ?? 0;
        const z = placements[at + 2] ?? 0;
        const dx = x - centre.x;
        const dz = z - centre.z;
        if (dx * dx + dz * dz > limit) continue;

        found.push({ x, z, rotation: placements[at + 3] ?? 0, scale: placements[at + 4] ?? 1 });
      }
    }

    return found;
  }

  stats(): StreamerStats {
    return { loaded: this.loaded.size, pending: this.queue.length + this.inFlight.size };
  }

  dispose(): void {
    this.disposed = true;
    for (const worker of this.workers) worker.terminate();
    for (const tile of this.loaded.values()) this.disposeTile(tile);
    this.loaded.clear();
    for (const material of [
      this.buildingMaterial,
      this.roofMaterial,
      this.shopfrontMaterial,
      this.roadMaterial,
      this.areaMaterial,
    ]) {
      material.map?.dispose();
      material.normalMap?.dispose();
      material.roughnessMap?.dispose();
    }
    this.buildingMaterial.dispose();
    this.roofMaterial.dispose();
    this.shopfrontMaterial.dispose();
    this.roadMaterial.dispose();
    this.areaMaterial.dispose();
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
      const roofs = makeMesh(response.roofs, this.roofMaterial, true);
      const shopfronts = makeMesh(response.shopfronts, this.shopfrontMaterial, true);
      const roads = makeMesh(response.roads, this.roadMaterial, false);
      const areas = makeMesh(response.areas, this.areaMaterial, false);
      for (const mesh of [buildings, roofs, shopfronts, roads, areas]) {
        if (mesh !== undefined) this.root.add(mesh);
      }

      const near = this.distanceToTile(response.id, this.centre) <= VEHICLE_RADIUS_M;
      const props = this.instanceProps(response.props, near);
      for (const mesh of props) this.root.add(mesh);

      if (props.length === 0 && response.props.length > 0) {
        // Models still in flight; replay this tile's placements once they land.
        this.pendingProps.set(key, response.props);
      }

      this.loaded.set(key, {
        buildings,
        roofs,
        shopfronts,
        roads,
        areas,
        props,
        placements: response.props,
        vehiclesBuilt: near,
        obstacles: response.obstacles,
      });
    }

    this.releaseWorker(worker);
    this.pump();
  }

  private releaseWorker(worker: Worker): void {
    if (!this.disposed && !this.idleWorkers.includes(worker)) this.idleWorkers.push(worker);
  }

  private disposeTile(tile: LoadedTile): void {
    for (const mesh of [tile.buildings, tile.roofs, tile.shopfronts, tile.roads, tile.areas]) {
      if (mesh === undefined) continue;
      this.root.remove(mesh);
      mesh.geometry.dispose();
    }

    // Instanced props share their geometry with every other tile, so only the
    // instance buffers go.
    for (const mesh of tile.props) {
      this.root.remove(mesh);
      mesh.dispose();
    }
  }
}

/** Centre of a tile in local ground metres. */
function tileCentre(id: TileId): GroundPoint {
  const origin = tileOrigin(id);
  return { x: origin.x + TILE_SIZE_M / 2, z: origin.z - TILE_SIZE_M / 2 };
}
