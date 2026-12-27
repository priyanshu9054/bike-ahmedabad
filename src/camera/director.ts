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

/** Chase from behind, or through the rider's own eyes. */
export type CameraView = 'chase' | 'first-person';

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

/**
 * The first-person rig: eye height, and how far forward of the saddle.
 *
 * The rider's own mesh is hidden in this view. It is one merged model, so
 * there is no way to keep the handlebars while dropping the head — and a
 * camera inside someone's skull sees the back of their face.
 */
const EYES = {
  height: 1.52,
  ahead: 0.35,
  lookAhead: 14,
  lookHeight: 1.3,
  /** Snappier than the chase rig: a head does not trail its body. */
  response: 11,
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
  private view: CameraView = 'chase';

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

  currentView(): CameraView {
    return this.view;
  }

  /** Swap between the chase rig and the rider's eyes. */
  toggleView(): CameraView {
    this.view = this.view === 'chase' ? 'first-person' : 'chase';
    return this.view;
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
      const response = this.view === 'first-person' ? EYES.response : CHASE.response;
      const blend = 1 - Math.exp(-response * dt);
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

    if (this.view === 'first-person') {
      this.desiredPosition.set(
        bike.x + forward.x * EYES.ahead,
        EYES.height + bike.height,
        bike.z + forward.z * EYES.ahead,
      );
      this.desiredTarget.set(
        bike.x + forward.x * EYES.lookAhead,
        EYES.lookHeight,
        bike.z + forward.z * EYES.lookAhead,
      );
      return;
    }

    // Follow a hop, but only partly: a camera that tracks every centimetre
    // of air makes the jump invisible, because the bike never moves in frame.
    const lift = bike.height * 0.55;

    this.desiredPosition.set(
      bike.x - forward.x * CHASE.behind,
      CHASE.height + lift,
      bike.z - forward.z * CHASE.behind,
    );
    this.desiredTarget.set(
      bike.x + forward.x * CHASE.lookAhead,
      CHASE.lookHeight + lift,
      bike.z + forward.z * CHASE.lookAhead,
    );
  }
}
