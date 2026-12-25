/**
 * Bicycle dynamics.
 *
 * A kinematic bicycle model: the rider steers a front wheel and the frame
 * follows. Yaw rate is `v * tan(steer) / wheelbase`, which gives the behaviour
 * that makes a bike feel like a bike — it barely turns at walking pace and
 * carves at speed — without simulating contact patches.
 *
 * Lean is cosmetic but derived honestly from the turn: the angle at which
 * gravity and centripetal acceleration balance, `atan(v * yawRate / g)`.
 *
 * `step` is pure, so the whole model is testable without a renderer.
 */

/** Heading is measured clockwise from north, which is -z in world space. */
export interface BikeState {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** Forward speed in m/s. Never negative: this bike has no reverse gear. */
  readonly speed: number;
  /** Visual roll into a turn, in radians. */
  readonly lean: number;
}

export interface BikeInput {
  /** +1 pedals, -1 brakes. */
  readonly throttle: number;
  /** +1 steers right, -1 steers left. */
  readonly steer: number;
}

/**
 * Packed building footprints, one `Float32Array` per tile.
 *
 * Each building is `minX, minZ, maxX, maxZ, count, x0, z0, x1, z1, ...`: the
 * bounding box first as a cheap reject, then the real outline. Testing the box
 * alone is not good enough — a box around a building set at an angle to the
 * street swallows the street, and with synthesised frontage on both sides that
 * closes the lane entirely.
 */
export type ObstacleBounds = readonly Float32Array[];

/** Squared distance from a point to the segment `a`-`b`. */
function distanceToSegmentSquared(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSquared = dx * dx + dz * dz;

  let t = 0;
  if (lengthSquared > 0) {
    t = ((px - ax) * dx + (pz - az) * dz) / lengthSquared;
    t = Math.min(1, Math.max(0, t));
  }

  const nearestX = ax + dx * t;
  const nearestZ = az + dz * t;
  return (px - nearestX) * (px - nearestX) + (pz - nearestZ) * (pz - nearestZ);
}

const GRAVITY = 9.81;

export const BIKE = {
  /** Front axle to rear axle, in metres. */
  wheelbase: 1.05,
  /** Collision radius around the rider. */
  radius: 0.6,
  /**
   * Hard speed cap, in m/s. Drag normally settles the bike just below this, so
   * the cap is a backstop rather than the thing you ride into.
   */
  maxSpeed: 10,
  pedalAcceleration: 3.6,
  brakeDeceleration: 9,
  /**
   * Quadratic air drag. With the pedal force above, drag and rolling resistance
   * balance it at about 9.4 m/s — a brisk 34 km/h, and under `maxSpeed`.
   */
  dragCoefficient: 0.014,
  /** Linear rolling resistance. */
  rollingResistance: 0.25,
  /**
   * Deceleration while scrubbing along a wall, in m/s². Expressed as a rate
   * rather than a per-step factor: a fixed factor would scale with frame rate
   * and bring the rider to a dead stop the instant they touched anything.
   */
  wallScrubDeceleration: 7,
  /** Steering lock at a standstill, in radians. */
  maxSteerAngle: 0.62,
  /** Steering authority shrinks with speed, so the bike stays stable. */
  steerFalloffSpeed: 7,
  /** How fast the visual lean catches up to its target, per second. */
  leanResponse: 5.5,
  maxLean: 0.62,
} as const;

export function createBike(x: number, z: number, heading = 0): BikeState {
  return { x, z, heading, speed: 0, lean: 0 };
}

/** Forward unit vector for a heading, in world x/z. */
export function headingVector(heading: number): { x: number; z: number } {
  return { x: Math.sin(heading), z: -Math.cos(heading) };
}

/** Steering lock available at a given speed. */
function steerAngleAt(speed: number, steer: number): number {
  const falloff = 1 / (1 + Math.abs(speed) / BIKE.steerFalloffSpeed);
  return steer * BIKE.maxSteerAngle * falloff;
}

/** True when a disc of `radius` at `x, z` overlaps any building footprint. */
export function hitsObstacle(
  x: number,
  z: number,
  radius: number,
  obstacles: ObstacleBounds,
): boolean {
  const radiusSquared = radius * radius;

  for (const packed of obstacles) {
    let at = 0;
    while (at + 4 < packed.length) {
      const minX = packed[at];
      const minZ = packed[at + 1];
      const maxX = packed[at + 2];
      const maxZ = packed[at + 3];
      const count = packed[at + 4];
      if (
        minX === undefined ||
        minZ === undefined ||
        maxX === undefined ||
        maxZ === undefined ||
        count === undefined
      ) {
        break;
      }

      const ring = at + 5;
      const next = ring + count * 2;

      // Cheap reject on the bounding box before touching the outline.
      if (x + radius > minX && x - radius < maxX && z + radius > minZ && z - radius < maxZ) {
        let inside = false;
        let touches = false;

        for (let i = 0, j = count - 1; i < count; j = i++) {
          const ix = packed[ring + i * 2];
          const iz = packed[ring + i * 2 + 1];
          const jx = packed[ring + j * 2];
          const jz = packed[ring + j * 2 + 1];
          if (ix === undefined || iz === undefined || jx === undefined || jz === undefined) break;

          if (iz > z !== jz > z && x < ((jx - ix) * (z - iz)) / (jz - iz) + ix) inside = !inside;
          if (distanceToSegmentSquared(x, z, ix, iz, jx, jz) <= radiusSquared) touches = true;
        }

        if (inside || touches) return true;
      }

      at = next;
    }
  }
  return false;
}

/** Speed after one step of pedalling, braking, drag and rolling resistance. */
function integrateSpeed(speed: number, throttle: number, dt: number): number {
  const drive =
    throttle >= 0 ? throttle * BIKE.pedalAcceleration : throttle * BIKE.brakeDeceleration;
  const resistance = BIKE.dragCoefficient * speed * speed + BIKE.rollingResistance * speed;

  const next = speed + (drive - resistance) * dt;
  return Math.min(BIKE.maxSpeed, Math.max(0, next));
}

/**
 * Advance the bike by `dt` seconds.
 *
 * Movement is applied axis by axis so that clipping a wall slides the rider
 * along it instead of stopping them dead, which is what keeps the narrow lanes
 * of the old city ridable.
 */
export function step(
  state: BikeState,
  input: BikeInput,
  dt: number,
  obstacles: ObstacleBounds = [],
): BikeState {
  const steer = Math.max(-1, Math.min(1, input.steer));
  const throttle = Math.max(-1, Math.min(1, input.throttle));

  const speed = integrateSpeed(state.speed, throttle, dt);
  const steerAngle = steerAngleAt(speed, steer);
  const yawRate = (speed * Math.tan(steerAngle)) / BIKE.wheelbase;
  const heading = state.heading + yawRate * dt;

  const targetLean = Math.max(
    -BIKE.maxLean,
    Math.min(BIKE.maxLean, Math.atan((speed * yawRate) / GRAVITY)),
  );
  const leanBlend = Math.min(1, BIKE.leanResponse * dt);
  const lean = state.lean + (targetLean - state.lean) * leanBlend;

  const forward = headingVector(heading);
  const stepX = forward.x * speed * dt;
  const stepZ = forward.z * speed * dt;

  let x = state.x;
  let z = state.z;
  let blocked = false;

  if (!hitsObstacle(x + stepX, z, BIKE.radius, obstacles)) {
    x += stepX;
  } else {
    blocked = true;
  }

  if (!hitsObstacle(x, z + stepZ, BIKE.radius, obstacles)) {
    z += stepZ;
  } else {
    blocked = true;
  }

  return {
    x,
    z,
    heading,
    // Scrubbing a wall bleeds speed rather than halting the rider outright.
    speed: blocked ? Math.max(0, speed - BIKE.wallScrubDeceleration * dt) : speed,
    lean,
  };
}
