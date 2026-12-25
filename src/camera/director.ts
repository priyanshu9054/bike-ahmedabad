/**
 * Camera staging: the descent into the city, then the chase view.
 *
 * The opening shot starts high over the Sabarmati looking back at the walled
 * city and eases down onto the rider's shoulder. It exists to give the tile
 * streamer time to fill in the city before anyone is close enough to notice,
 * so the duration is a loading budget as much as a flourish.
 */

import { MathUtils, Vector3, type PerspectiveCamera } from 'three';

import { headingVector, type BikeState } from '@/bike/physics';

export type CameraPhase = 'approach' | 'riding';

/** Seconds the opening descent lasts. */
const APPROACH_SECONDS = 9;

/** Chase rig offsets, in metres. */
const CHASE = {
  behind: 3.7,
  height: 1.85,
  lookAhead: 7.5,
  lookHeight: 1.45,
  /** Position smoothing per second; higher snaps tighter to the bike. */
  response: 4.5,
} as const;

/** Where the descent begins, relative to the spawn point. */
const APPROACH_START = { east: -420, north: -900, height: 780 } as const;

/** Smoothly ease a 0..1 progress value. */
function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class CameraDirector {
  private elapsed = 0;
  private phase: CameraPhase = 'approach';

  private readonly start: Vector3;
  /** What the opening shot frames before it settles onto the rider. */
  private readonly cityFocus: Vector3;
  private readonly position = new Vector3();
  private readonly target = new Vector3();
  private readonly desiredPosition = new Vector3();
  private readonly desiredTarget = new Vector3();

  private initialised = false;

  constructor(
    private readonly camera: PerspectiveCamera,
    spawn: { readonly x: number; readonly z: number },
  ) {
    this.start = new Vector3(
      spawn.x + APPROACH_START.east,
      APPROACH_START.height,
      spawn.z + APPROACH_START.north,
    );
    // Aimed a little above the ground so the skyline, not the tarmac, fills the
    // opening frame.
    this.cityFocus = new Vector3(spawn.x, 40, spawn.z);
  }

  currentPhase(): CameraPhase {
    return this.phase;
  }

  /** Progress through the descent, 0 at the top and 1 once riding. */
  approachProgress(): number {
    return Math.min(1, this.elapsed / APPROACH_SECONDS);
  }

  /** Cut the descent short, for a rider who would rather just go. */
  skipApproach(): void {
    this.elapsed = APPROACH_SECONDS;
    this.phase = 'riding';
  }

  update(bike: BikeState, dt: number): void {
    this.computeChase(bike);

    if (this.phase === 'approach') {
      this.elapsed += dt;
      const t = easeInOut(this.approachProgress());

      this.position.lerpVectors(this.start, this.desiredPosition, t);
      // Hold on the skyline through the first half of the descent, then hand the
      // frame over to the rider.
      const handover = easeInOut(Math.min(1, Math.max(0, (t - 0.35) / 0.65)));
      this.target.lerpVectors(this.cityFocus, this.desiredTarget, handover);

      if (this.approachProgress() >= 1) this.phase = 'riding';
    } else if (!this.initialised) {
      this.position.copy(this.desiredPosition);
      this.target.copy(this.desiredTarget);
    } else {
      // Exponential smoothing, frame-rate independent.
      const blend = 1 - Math.exp(-CHASE.response * dt);
      this.position.lerp(this.desiredPosition, blend);
      this.target.lerp(this.desiredTarget, blend);
    }

    this.initialised = true;
    this.camera.position.copy(this.position);
    this.camera.lookAt(this.target);

    // A touch of roll sold from the rider's lean, kept well under the real angle.
    this.camera.rotateZ(MathUtils.clamp(bike.lean * 0.35, -0.2, 0.2));
  }

  private computeChase(bike: BikeState): void {
    const forward = headingVector(bike.heading);

    this.desiredPosition.set(
      bike.x - forward.x * CHASE.behind,
      CHASE.height,
      bike.z - forward.z * CHASE.behind,
    );
    this.desiredTarget.set(
      bike.x + forward.x * CHASE.lookAhead,
      CHASE.lookHeight,
      bike.z + forward.z * CHASE.lookAhead,
    );
  }
}
