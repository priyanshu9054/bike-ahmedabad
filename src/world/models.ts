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

/**
 * The authored models the game uses when they are present.
 *
 * The eight people are CC0 characters from
 * github.com/kayquer/low-poly-characters-rigged-animated — rigged, textured
 * and carrying ten clips apiece. Eight rather than one because a pavement of
 * identical figures reads worse than an empty one.
 */
export const PEOPLE_MODELS: readonly string[] = [
  'people/crowd_spectator_man_blue_tshirt',
  'people/crowd_spectator_man_white_polo',
  'people/crowd_spectator_woman_pink_tshirt',
  'people/crowd_spectator_woman_green_polo',
  'people/crowd_spectator_old_man_straw_hat',
  'people/crowd_spectator_old_woman_headscarf',
  'people/crowd_spectator_man_white_tshirt_beard',
  'people/crowd_worker_man_light_blue_shirt',
];

/** Vehicles and the player, built by `scripts/models/build-actors.py`. */
export const VehicleModel = {
  Rickshaw: 'rickshaw',
  Car: 'car',
  /** The player's bicycle. A rider is seated on it separately. */
  Bike: 'bike',
} as const;

/**
 * Clip to play, in order of preference.
 *
 * These characters name their clips in Portuguese: `andar` walks, `parado`
 * stands. Clip zero happens to be `acenar` — waving — which is not what a
 * street full of people should be doing, so the choice is by name.
 */
const PREFERRED_CLIPS = ['andar', 'walk', 'parado', 'idle'];

export interface LoadedModel {
  readonly scene: Group;
  readonly animations: readonly AnimationClip[];
  /** The clip to play, chosen by name rather than by index. */
  readonly clip: AnimationClip | undefined;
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
export function loadModel(name: string): Promise<LoadedModel | undefined> {
  const existing = cache.get(name);
  if (existing !== undefined) return existing;

  loader ??= new GLTFLoader();

  const pending = loader
    .loadAsync(`${BASE_PATH}${name}.glb`)
    .then((gltf) => ({
      scene: gltf.scene,
      animations: gltf.animations,
      clip: pickClip(gltf.animations),
    }))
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
  names: readonly string[],
): Promise<readonly (LoadedModel | undefined)[]> {
  return Promise.all(names.map((name) => loadModel(name)));
}

/** The first clip whose name matches a preference, else whatever is first. */
function pickClip(clips: readonly AnimationClip[]): AnimationClip | undefined {
  for (const wanted of PREFERRED_CLIPS) {
    const found = clips.find((clip) => clip.name.toLowerCase() === wanted);
    if (found !== undefined) return found;
  }
  return clips[0];
}
