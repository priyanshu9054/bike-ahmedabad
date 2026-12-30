/**
 * The modelled street props, and how a tile asks for them.
 *
 * People, rickshaws and trees are no longer emitted into tile geometry. They
 * are built in Blender (`scripts/models/build-props.py`), shipped as one
 * 94 kB glTF, and drawn with one instanced mesh per kind per tile. A tile
 * therefore sends placements rather than vertices: five floats apiece, which
 * is a few kilobytes where the geometry was hundreds.
 *
 * That buys the silhouette as well as the saving — a person with limbs and a
 * rickshaw with a canopy, rather than the stack of boxes these were before.
 */

import {
  Box3,
  DoubleSide,
  MeshStandardMaterial,
  type BufferGeometry,
  type Mesh,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { PropKind, PROP_MODEL_NAMES } from '@/world/features';

export const PROPS_PATH = 'models/props.glb';

/**
 * Authored vehicles, and how long each really is.
 *
 * These arrive normalised to a unit bounding box — every one of them is
 * exactly 1.9 units nose to tail, whether it is a city car or a van — so a
 * real length has to be supplied or the whole street comes out the same
 * size. They are also centred on their own middle rather than standing on
 * the ground, so each is measured and dropped onto its wheels.
 */
const VEHICLES: readonly { kind: number; file: string; lengthM: number }[] = [
  { kind: PropKind.Rickshaw, file: 'indian-auto-rickshaw', lengthM: 2.6 },
  { kind: PropKind.Car0, file: 'teal-city-car', lengthM: 3.6 },
  { kind: PropKind.Car1, file: 'beige-hatchback-car', lengthM: 4.2 },
  { kind: PropKind.Car2, file: 'blue-electric-hatchback', lengthM: 4.1 },
  { kind: PropKind.Van, file: 'delivery-van', lengthM: 5.4 },
];

/**
 * Load the prop geometries, indexed by kind.
 *
 * Returns an empty array if the file is missing or unreadable: the city is
 * still perfectly ridable without street furniture, and a failed decoration
 * should never cost anyone the game.
 */
export interface PropModel {
  readonly geometry: BufferGeometry;
  readonly material: MeshStandardMaterial;
}

/**
 * Load the prop models, indexed by kind.
 *
 * Each kind keeps the material it was exported with rather than sharing one:
 * a tree's canopy is a sheet of alpha-cut cards and needs its atlas, while
 * the rest ride on vertex colour. Anything with a texture is clipped rather
 * than blended — a canopy sorted per fragment flickers as the rider moves —
 * and drawn double-sided, since a card seen from behind is still a leaf.
 */
/**
 * Pull one authored vehicle into the instanced prop system.
 *
 * Scaled to its real length, grounded on its wheels, and flattened into a
 * single geometry with the node transform baked in, because instancing
 * composes its own matrix and never reads the node.
 */
/**
 * Collapse every mesh in a loaded vehicle into one geometry.
 *
 * A one-piece model has exactly one mesh and this is a clone. A segmented
 * one — body plus `wheel_*`, which is what `scripts/models/segment-wheels.py`
 * produces — has five: the body is the scene's only root and the wheels hang
 * off it. Taking the first mesh found therefore keeps the body and silently
 * drops every wheel, and grounds what is left on the body's underside rather
 * than on a tyre. So all of them are baked into world space and merged.
 *
 * Merging is right for scenery and only for scenery: a parked car has
 * nothing to spin, and instancing composes its own matrix and never reads a
 * node anyway. Traffic would want those wheels kept apart, and that is a
 * different loader rather than a flag on this one.
 */
export function flattenVehicle(root: Object3D): BufferGeometry | undefined {
  root.updateMatrixWorld(true);

  const found: Mesh[] = [];
  root.traverse((node: Object3D) => {
    const mesh = node as Mesh;
    if (mesh.isMesh === true) found.push(mesh);
  });
  if (found.length === 0) return undefined;

  const baked = found.map((mesh) => {
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    return geometry;
  });
  const first = baked[0];
  if (first === undefined) return undefined;
  if (baked.length === 1) return first;

  // Merging needs every geometry to agree on its attributes, and parts cut
  // from one shell do agree — but a model that arrived another way may not,
  // so keep what they all have and drop the rest rather than refusing.
  const shared = Object.keys(first.attributes).filter((name) =>
    baked.every((geometry) => geometry.getAttribute(name) !== undefined),
  );
  for (const geometry of baked) {
    for (const name of Object.keys(geometry.attributes)) {
      if (!shared.includes(name)) geometry.deleteAttribute(name);
    }
  }

  // Indexed and non-indexed cannot be merged together either.
  const parts = baked.some((geometry) => geometry.index === null)
    ? baked.map((geometry) => (geometry.index === null ? geometry : geometry.toNonIndexed()))
    : baked;

  // A null merge means they disagreed in some way not handled above. The
  // biggest part is the body, which is a worse car but still a car.
  return (
    mergeGeometries(parts, false) ??
    parts.reduce((biggest, geometry) =>
      geometry.getAttribute('position').count > biggest.getAttribute('position').count
        ? geometry
        : biggest,
    )
  );
}

async function loadVehicle(
  loader: GLTFLoader,
  entry: (typeof VEHICLES)[number],
): Promise<PropModel | undefined> {
  const gltf = await loader.loadAsync(`models/vehicles/${entry.file}.glb`);

  const geometry = flattenVehicle(gltf.scene);
  if (geometry === undefined) return undefined;

  let found: Mesh | undefined;
  gltf.scene.traverse((node: Object3D) => {
    const mesh = node as Mesh;
    if (mesh.isMesh !== true) return;
    // The body carries the paint; a wheel would hand back tyre black.
    if (found === undefined || mesh.name === 'body') found = mesh;
  });
  if (found === undefined) return undefined;

  const bounds = new Box3().setFromBufferAttribute(geometry.getAttribute('position') as never);
  const length = bounds.max.z - bounds.min.z;
  const scale = length > 0 ? entry.lengthM / length : 1;

  geometry.scale(scale, scale, scale);
  geometry.translate(0, -bounds.min.y * scale, 0);
  geometry.computeBoundingSphere();

  const source = Array.isArray(found.material) ? found.material[0] : found.material;
  const material = (source as MeshStandardMaterial).clone();
  material.vertexColors = false;

  return { geometry, material };
}

export async function loadPropModels(
  path: string = PROPS_PATH,
): Promise<readonly (PropModel | undefined)[]> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(path);

  const byName = new Map<string, PropModel>();
  gltf.scene.updateMatrixWorld(true);

  gltf.scene.traverse((node: Object3D) => {
    const mesh = node as Mesh;
    if (mesh.isMesh !== true) return;

    // Bake the node's transform into the geometry. Instancing composes its
    // own matrix from a placement and never looks at the node, so a model
    // exported with its origin anywhere but (0, 0, 0) would otherwise be
    // drawn at the wrong height — sunk into the pavement, usually.
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.computeBoundingSphere();

    const source = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const material = new MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0,
    });

    const textured = source as MeshStandardMaterial | undefined;
    if (textured?.map !== null && textured?.map !== undefined) {
      material.map = textured.map;
      material.alphaTest = 0.45;
      material.transparent = false;
      material.side = DoubleSide;
      // The atlas carries the colour, but vertex colour still carries the
      // baked shading — dropping it is what left trunks reading as black.
      material.vertexColors = true;
    }

    byName.set(node.name, { geometry, material });
  });

  const models = PROP_MODEL_NAMES.map((name) => byName.get(name));

  // Authored vehicles replace their primitive stand-ins. A failure here
  // leaves the stand-in in place rather than emptying the street.
  const vehicles = await Promise.all(
    VEHICLES.map((entry) =>
      loadVehicle(loader, entry).catch((error: unknown) => {
        console.warn(`vehicle ${entry.file} unavailable:`, error);
        return undefined;
      }),
    ),
  );

  vehicles.forEach((vehicle, index) => {
    const entry = VEHICLES[index];
    if (vehicle === undefined || entry === undefined) return;
    models[entry.kind] = vehicle;
  });

  return models;
}
