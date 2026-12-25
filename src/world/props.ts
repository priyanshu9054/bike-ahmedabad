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

import type { BufferGeometry, Mesh } from 'three';
import { type Object3D } from 'three';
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
export async function loadPropGeometries(
  path: string = PROPS_PATH,
): Promise<readonly (BufferGeometry | undefined)[]> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(path);

  const byName = new Map<string, BufferGeometry>();
  gltf.scene.traverse((node: Object3D) => {
    const mesh = node as Mesh;
    if (mesh.isMesh !== true) return;
    byName.set(node.name, mesh.geometry);
  });

  return PROP_MODEL_NAMES.map((name) => byName.get(name));
}
