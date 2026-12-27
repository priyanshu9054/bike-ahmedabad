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
  /** Height of the wheels above the road, in metres. Zero when grounded. */
  readonly height: number;
  /** Vertical speed, in m/s. Positive is up. */
  readonly vertical: number;
  /** Nose-up angle, in radians. Zero is both wheels down. */
  readonly pitch: number;
}

export interface BikeInput {
  /** +1 pedals, -1 brakes. */
  readonly throttle: number;
  /** +1 steers right, -1 steers left. */
  readonly steer: number;
  /** Held to hop. Only bites while the wheels are down. */
  readonly jump: boolean;
  /** Held to lift the front wheel. Needs speed to do anything. */
  readonly wheelie: boolean;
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

/**
 * Hop height is set by the launch speed: 3.4 m/s clears about 59 cm, which
 * is a kerb and a bit. Enough to be useful, not enough to be a trampoline.
 */
const JUMP_SPEED = 3.4;

/** Below this, a hop is just a bounce and the landing reads as a stumble. */
const MIN_JUMP_HEIGHT_M = 0.04;

/** A wheelie needs momentum; at a crawl the front wheel just drops again. */
const WHEELIE_MIN_SPEED = 2.6;

/** How far the nose comes up, and how quickly it gets there and back. */
const WHEELIE_MAX_PITCH = 0.62;
const WHEELIE_RISE = 2.4;
const WHEELIE_FALL = 4.5;

/**
 * Obstacles stop mattering once the wheels are this far up.
 *
 * This is the whole point of the hop: a kerb you would otherwise scrape
 * along can be cleared. Deliberately lower than the kerb itself, so it
 * takes a real jump rather than a hopeful tap.
 */
const AIRBORNE_CLEARANCE_M = 0.2;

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
  return { x, z, heading, speed: 0, lean: 0, height: 0, vertical: 0, pitch: 0 };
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

  // Vertical: a hop launches from the ground, then gravity has it back.
  const grounded = state.height <= MIN_JUMP_HEIGHT_M;
  let vertical = state.vertical;
  if (grounded && input.jump && state.vertical <= 0) vertical = JUMP_SPEED;
  else vertical -= GRAVITY * dt;

  let height = state.height + vertical * dt;
  if (height <= 0) {
    height = 0;
    vertical = 0;
  }

  // Wheelie: the nose comes up while it is asked for and there is speed to
  // hold it, and drops faster than it rises when either stops.
  const wanted = input.wheelie && speed > WHEELIE_MIN_SPEED ? WHEELIE_MAX_PITCH : 0;
  const pitchRate = wanted > state.pitch ? WHEELIE_RISE : WHEELIE_FALL;
  const pitch = state.pitch + (wanted - state.pitch) * Math.min(1, pitchRate * dt);

  const forward = headingVector(heading);
  const stepX = forward.x * speed * dt;
  const stepZ = forward.z * speed * dt;

  let x = state.x;
  let z = state.z;
  let blocked = false;

  // In the air, nothing is in the way. Clearing a kerb is the reward for
  // timing the hop.
  const airborne = height > AIRBORNE_CLEARANCE_M;
  const inTheWay = airborne ? [] : obstacles;

  if (!hitsObstacle(x + stepX, z, BIKE.radius, inTheWay)) {
    x += stepX;
  } else {
    blocked = true;
  }

  if (!hitsObstacle(x, z + stepZ, BIKE.radius, inTheWay)) {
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
    height,
    vertical,
    pitch,
  };
}
