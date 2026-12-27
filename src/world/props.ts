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
  DoubleSide,
  MeshStandardMaterial,
  type BufferGeometry,
  type Mesh,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { PROP_MODEL_NAMES } from '@/world/features';

export const PROPS_PATH = 'models/props.glb';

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

  return PROP_MODEL_NAMES.map((name) => byName.get(name));
}
