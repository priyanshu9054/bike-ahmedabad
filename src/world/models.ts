/**
 * Authored models, loaded from `public/models` and reused.
 *
 * ## The contract a file has to meet
 *
 * - **Scale**: one unit is one metre. A pedestrian is about 1.7 units tall.
 * - **Origin**: on the ground, under the model's centre. Nothing is offset
 *   vertically at runtime, so a model whose origin sits at its waist will be
 *   buried to the waist.
 * - **Facing**: +Z. Placements carry a rotation about Y and assume a model
 *   that looks down +Z at zero.
 * - **Animation**: any clips travel with the file. The first clip is played
 *   on a loop; a walk cycle should be clip zero.
 *
 * ## What happens when a file is absent
 *
 * Nothing breaks. Each kind falls back to the low-poly stand-in built by
 * `scripts/models/build-props.py`, and the miss is logged once. The city is
 * perfectly ridable without authored art, and a decoration that fails should
 * never cost anyone the ride.
 *
 * Every file is fetched once however many actors use it: the loader hands out
 * the same promise to every caller, and callers clone what they need.
 */

import type { AnimationClip, Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/** The authored models the game will use if they are present. */
export const ModelName = {
  /** A walking person. Clip zero should be the walk cycle. */
  Pedestrian: 'pedestrian',
  /** An auto-rickshaw. */
  Rickshaw: 'rickshaw',
  /** A car. */
  Car: 'car',
  /** The rider and their bike, seen from behind. */
  Rider: 'rider',
} as const;

export type ModelName = (typeof ModelName)[keyof typeof ModelName];

export interface LoadedModel {
  readonly scene: Group;
  readonly animations: readonly AnimationClip[];
}

const BASE_PATH = 'models/';

const cache = new Map<string, Promise<LoadedModel | undefined>>();

let loader: GLTFLoader | undefined;

/**
 * Fetch one authored model, or `undefined` if it is not there.
 *
 * Resolves rather than rejects on a miss, because every caller's answer to a
 * missing file is the same: keep the stand-in and carry on.
 */
export function loadModel(name: ModelName): Promise<LoadedModel | undefined> {
  const existing = cache.get(name);
  if (existing !== undefined) return existing;

  loader ??= new GLTFLoader();

  const pending = loader
    .loadAsync(`${BASE_PATH}${name}.glb`)
    .then((gltf) => ({ scene: gltf.scene, animations: gltf.animations }))
    .catch((error: unknown) => {
      console.warn(
        `models/${name}.glb not found, keeping the built-in stand-in:`,
        error instanceof Error ? error.message : error,
      );
      return undefined;
    });

  cache.set(name, pending);
  return pending;
}

/** Load several models at once, in the order asked for. */
export function loadModels(
  names: readonly ModelName[],
): Promise<readonly (LoadedModel | undefined)[]> {
  return Promise.all(names.map((name) => loadModel(name)));
}
