/**
 * Animated actors near the rider.
 *
 * Instancing draws thousands of people for almost nothing, but every instance
 * shares one pose, so an instanced crowd can never walk. Skinned clones can,
 * and cost a draw call and a mixer apiece — affordable for the handful close
 * enough to read, ruinous for a city's worth.
 *
 * So the two live together. Every placement is drawn by the instanced meshes
 * in `streamer.ts`; the nearest few are *also* given a cloned, animated actor,
 * and the instance underneath is pushed out of sight for as long as its actor
 * stands in for it. Walk away and the actor is recycled for someone closer.
 *
 * None of this runs unless an authored model is present. With only the
 * low-poly stand-ins there is nothing to animate, and the crowd stays empty.
 */

import type { Object3D } from 'three';
import { AnimationMixer, Group, Matrix4, Quaternion, Vector3 } from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

import type { GroundPoint } from '@/world/geo';
import type { LoadedModel } from '@/world/models';

/** How far from the rider an actor is worth animating. */
const ANIMATE_RADIUS_M = 55;

/** Hard ceiling on animated actors, whatever the density. */
const MAX_ACTORS = 48;

/** Placement as the tiles record it: where something stands and how it faces. */
export interface ActorPlacement {
  readonly x: number;
  readonly z: number;
  readonly rotation: number;
  readonly scale: number;
}

interface Actor {
  readonly root: Object3D;
  readonly mixer: AnimationMixer;
  /** Identifies the placement this actor is currently standing in for. */
  key: string;
}

/** Key a placement by where it stands, to a decimetre. */
export function placementKey(x: number, z: number): string {
  return `${Math.round(x * 10)}:${Math.round(z * 10)}`;
}

export class Crowd {
  readonly object = new Group();

  /** Prop kinds this crowd stands in for. */
  kinds: ReadonlySet<number> = new Set();

  private readonly actors: Actor[] = [];
  private readonly inUse = new Map<string, Actor>();

  /** Keys currently covered by an actor, for the streamer to hide. */
  private readonly covered = new Set<string>();

  constructor(private readonly model: LoadedModel) {
    this.object.name = 'crowd';
  }

  /**
   * Which placements are being animated right now.
   *
   * The streamer hides the instance under each of these, so a person is never
   * drawn twice — once walking and once standing inside themselves.
   */
  coveredKeys(): ReadonlySet<string> {
    return this.covered;
  }

  /**
   * Bring the animated set in line with where the rider is.
   *
   * @param placements every placement in range, nearest first is not assumed.
   * @param centre the rider's position.
   */
  update(placements: readonly ActorPlacement[], centre: GroundPoint, dt: number): void {
    const wanted = placements
      .map((placement) => ({
        placement,
        distance: Math.hypot(placement.x - centre.x, placement.z - centre.z),
      }))
      .filter((entry) => entry.distance <= ANIMATE_RADIUS_M)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, MAX_ACTORS);

    const wantedKeys = new Set(
      wanted.map((entry) => placementKey(entry.placement.x, entry.placement.z)),
    );

    // Release actors whose placement has fallen out of range.
    for (const [key, actor] of this.inUse) {
      if (wantedKeys.has(key)) continue;
      actor.root.visible = false;
      this.inUse.delete(key);
    }

    for (const entry of wanted) {
      const key = placementKey(entry.placement.x, entry.placement.z);
      if (this.inUse.has(key)) continue;

      const actor = this.take(key);
      if (actor === undefined) break;

      place(actor.root, entry.placement);
      actor.root.visible = true;
      this.inUse.set(key, actor);
    }

    this.covered.clear();
    for (const key of this.inUse.keys()) this.covered.add(key);

    for (const actor of this.actors) {
      if (actor.root.visible) actor.mixer.update(dt);
    }
  }

  dispose(): void {
    for (const actor of this.actors) {
      actor.mixer.stopAllAction();
      this.object.remove(actor.root);
    }
    this.actors.length = 0;
    this.inUse.clear();
    this.covered.clear();
  }

  /** An idle actor, cloning a new one if the pool has not filled yet. */
  private take(key: string): Actor | undefined {
    for (const actor of this.actors) {
      if (!actor.root.visible) {
        actor.key = key;
        return actor;
      }
    }

    if (this.actors.length >= MAX_ACTORS) return undefined;

    // SkeletonUtils, not Object3D.clone: a plain clone shares the skeleton,
    // so every copy would walk in lockstep with the original.
    const root = cloneSkinned(this.model.scene);
    root.traverse((node: Object3D) => {
      node.castShadow = true;
    });
    root.visible = false;
    this.object.add(root);

    const mixer = new AnimationMixer(root);
    const clip = this.model.animations[0];
    if (clip !== undefined) {
      const action = mixer.clipAction(clip);
      // Offset each actor into the cycle, or the whole street steps together.
      action.time = Math.random() * clip.duration;
      action.play();
    }

    const actor: Actor = { root, mixer, key };
    this.actors.push(actor);
    return actor;
  }
}

const position = new Vector3();
const rotation = new Quaternion();
const scale = new Vector3();
const matrix = new Matrix4();
const up = new Vector3(0, 1, 0);

function place(root: Object3D, placement: ActorPlacement): void {
  position.set(placement.x, 0, placement.z);
  rotation.setFromAxisAngle(up, placement.rotation);
  scale.setScalar(placement.scale);
  matrix.compose(position, rotation, scale);
  matrix.decompose(root.position, root.quaternion, root.scale);
}
