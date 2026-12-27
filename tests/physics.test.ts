import { describe, expect, it } from 'vitest';

import {
  BIKE,
  createBike,
  headingVector,
  hitsObstacle,
  step,
  type BikeInput,
} from '@/bike/physics';

const COAST = { throttle: 0, steer: 0, jump: false, wheelie: false } as const;
const PEDAL = { throttle: 1, steer: 0, jump: false, wheelie: false } as const;
const DT = 1 / 60;

/** Run the model for `seconds`, which is how the loop drives it. */
function run(
  state: ReturnType<typeof createBike>,
  input: BikeInput,
  seconds: number,
  obstacles: Float32Array[] = [],
): ReturnType<typeof createBike> {
  let current = state;
  for (let elapsed = 0; elapsed < seconds; elapsed += DT) {
    current = step(current, input, DT, obstacles);
  }
  return current;
}

describe('headingVector', () => {
  it('points north at heading zero', () => {
    const forward = headingVector(0);
    expect(forward.x).toBeCloseTo(0, 9);
    expect(forward.z).toBeCloseTo(-1, 9);
  });

  it('points east at a quarter turn', () => {
    const forward = headingVector(Math.PI / 2);
    expect(forward.x).toBeCloseTo(1, 9);
    expect(forward.z).toBeCloseTo(0, 9);
  });
});

describe('step', () => {
  it('accelerates when pedalling', () => {
    const moving = step(createBike(0, 0), PEDAL, DT);
    expect(moving.speed).toBeGreaterThan(0);
  });

  it('settles at a top speed near the configured maximum', () => {
    const fast = run(createBike(0, 0), PEDAL, 60);
    expect(fast.speed).toBeGreaterThan(BIKE.maxSpeed * 0.6);
    expect(fast.speed).toBeLessThanOrEqual(BIKE.maxSpeed);
  });

  it('coasts to a stop through drag and rolling resistance', () => {
    const rolling = run(createBike(0, 0), PEDAL, 10);
    const stopped = run(rolling, COAST, 40);
    expect(stopped.speed).toBeLessThan(0.1);
  });

  it('never goes into reverse, however hard you brake', () => {
    const braked = run(
      createBike(0, 0),
      { throttle: -1, steer: 0, jump: false, wheelie: false },
      5,
    );
    expect(braked.speed).toBe(0);
  });

  it('brakes harder than it coasts', () => {
    const rolling = run(createBike(0, 0), PEDAL, 10);
    const braked = run(rolling, { throttle: -1, steer: 0, jump: false, wheelie: false }, 1);
    const coasted = run(rolling, COAST, 1);
    expect(braked.speed).toBeLessThan(coasted.speed);
  });

  it('does not turn while stationary, as a real bike does not', () => {
    const turned = step(
      createBike(0, 0),
      { throttle: 0, steer: 1, jump: false, wheelie: false },
      DT,
    );
    expect(turned.heading).toBeCloseTo(0, 9);
  });

  it('turns right for positive steer once moving', () => {
    const rolling = run(createBike(0, 0), PEDAL, 4);
    const turned = step(rolling, { throttle: 1, steer: 1, jump: false, wheelie: false }, DT);
    expect(turned.heading).toBeGreaterThan(rolling.heading);
  });

  it('turns left for negative steer', () => {
    const rolling = run(createBike(0, 0), PEDAL, 4);
    const turned = step(rolling, { throttle: 1, steer: -1, jump: false, wheelie: false }, DT);
    expect(turned.heading).toBeLessThan(rolling.heading);
  });

  it('travels north when pedalling from heading zero', () => {
    const moved = run(createBike(0, 0), PEDAL, 3);
    expect(moved.z).toBeLessThan(-1);
    expect(moved.x).toBeCloseTo(0, 6);
  });

  it('leans into a turn, and the other way for the other direction', () => {
    const rolling = run(createBike(0, 0), PEDAL, 6);
    const right = run(rolling, { throttle: 1, steer: 1, jump: false, wheelie: false }, 1.5);
    const left = run(rolling, { throttle: 1, steer: -1, jump: false, wheelie: false }, 1.5);

    expect(right.lean).toBeGreaterThan(0.02);
    expect(left.lean).toBeLessThan(-0.02);
    expect(Math.abs(right.lean)).toBeLessThanOrEqual(BIKE.maxLean);
  });

  it('stays upright riding straight', () => {
    const straight = run(createBike(0, 0), PEDAL, 6);
    expect(Math.abs(straight.lean)).toBeLessThan(0.01);
  });

  it('clamps inputs beyond the valid range', () => {
    const sane = step(createBike(0, 0), { throttle: 1, steer: 1, jump: false, wheelie: false }, DT);
    const silly = step(
      createBike(0, 0),
      { throttle: 99, steer: 99, jump: false, wheelie: false },
      DT,
    );
    expect(silly.speed).toBeCloseTo(sane.speed, 9);
  });

  it('steers less at speed than from a standstill', () => {
    const slow = run(createBike(0, 0), PEDAL, 1);
    const fast = run(createBike(0, 0), PEDAL, 30);

    const slowTurn =
      step(slow, { throttle: 0, steer: 1, jump: false, wheelie: false }, DT).heading - slow.heading;
    const fastTurn =
      step(fast, { throttle: 0, steer: 1, jump: false, wheelie: false }, DT).heading - fast.heading;

    // Faster still covers more ground per radian, so compare curvature.
    expect(slowTurn / slow.speed).toBeGreaterThan(fastTurn / fast.speed);
  });
});

describe('obstacles', () => {
  /** A 20 m square sitting just north of the origin, packed as the worker ships it. */
  const box = new Float32Array([-10, -30, 10, -10, 4, -10, -30, 10, -30, 10, -10, -10, -10]);

  /** The same square turned 45 degrees about its centre. */
  const diamond = (() => {
    const cx = 0;
    const cz = -20;
    const r = 14.14;
    const ring = [
      [cx, cz - r],
      [cx + r, cz],
      [cx, cz + r],
      [cx - r, cz],
    ];
    return new Float32Array([cx - r, cz - r, cx + r, cz + r, 4, ...ring.flat()]);
  })();

  it('detects an overlap', () => {
    expect(hitsObstacle(0, -20, BIKE.radius, [box])).toBe(true);
  });

  it('ignores a point clear of the box', () => {
    expect(hitsObstacle(40, -20, BIKE.radius, [box])).toBe(false);
  });

  it('accounts for the rider radius at the edge', () => {
    // Just outside the box, but within a radius of it.
    expect(hitsObstacle(0, -9.8, BIKE.radius, [box])).toBe(true);
    expect(hitsObstacle(0, -8, BIKE.radius, [box])).toBe(false);
  });

  it('lets the rider past the corner of an angled building', () => {
    // Inside the bounding box of the diamond but well clear of the building
    // itself — the case that used to wall off every angled street.
    expect(hitsObstacle(-12, -32, BIKE.radius, [diamond])).toBe(false);
    expect(hitsObstacle(0, -20, BIKE.radius, [diamond])).toBe(true);
  });

  it('stops the rider entering a building', () => {
    const blocked = run(createBike(0, 0), PEDAL, 8, [box]);
    expect(blocked.z).toBeGreaterThan(-10 - BIKE.radius - 0.5);
  });

  it('lets the rider pass freely when nothing is in the way', () => {
    const clear = run(createBike(0, 0), PEDAL, 8, []);
    expect(clear.z).toBeLessThan(-20);
  });

  it('scrubs a wall at the same rate whatever the frame rate', () => {
    // prettier-ignore
    const wall = new Float32Array([
      5, -400, 60, 400, 4,
      5, -400, 60, -400, 60, 400, 5, 400,
    ]);

    /** Ride into the wall for two seconds at a given step size. */
    const scrubAt = (dt: number): number => {
      let state = createBike(0, 0, Math.PI / 4);
      for (let elapsed = 0; elapsed < 2; elapsed += dt) {
        state = step(state, PEDAL, dt, [wall]);
      }
      return state.speed;
    };

    // A per-step penalty would make these differ by orders of magnitude.
    expect(scrubAt(1 / 30)).toBeCloseTo(scrubAt(1 / 120), 1);
  });

  it('slides along a wall instead of stopping dead', () => {
    // A long wall to the east; riding north-east should still make progress north.
    // prettier-ignore
    const wall = new Float32Array([
      5, -400, 60, 400, 4,
      5, -400, 60, -400, 60, 400, 5, 400,
    ]);
    const angled = run(createBike(0, 0, Math.PI / 4), PEDAL, 6, [wall]);
    expect(angled.z).toBeLessThan(-5);
    expect(angled.x).toBeLessThan(5 + BIKE.radius + 0.5);
  });
});

describe('hopping', () => {
  const HOP: BikeInput = { throttle: 1, steer: 0, jump: true, wheelie: false };
  const PEDAL_ONLY: BikeInput = { throttle: 1, steer: 0, jump: false, wheelie: false };

  it('leaves the ground and comes back down', () => {
    let state = createBike(0, 0);
    let highest = 0;

    // One frame of jump, then let gravity do the rest.
    state = step(state, HOP, DT);
    for (let i = 0; i < 200; i++) {
      state = step(state, PEDAL_ONLY, DT);
      highest = Math.max(highest, state.height);
    }

    expect(highest).toBeGreaterThan(0.4);
    expect(state.height).toBe(0);
    expect(state.vertical).toBe(0);
  });

  it('cannot be held down to fly', () => {
    // Jump held every frame must not stack: once airborne the input is
    // ignored until the wheels are back down.
    const flying = run(createBike(0, 0), HOP, 3);
    expect(flying.height).toBeLessThan(0.7);
  });

  it('clears a kerb that would stop it on the ground', () => {
    // A kerb's depth, not a wall's: a hop carries about four and a half
    // metres of ground, so it clears a step, not a building.
    // prettier-ignore
    const kerb = new Float32Array([
      -10, -10.6, 10, -10, 4,
      -10, -10.6, 10, -10.6, 10, -10, -10, -10,
    ]);

    const rolling = run(createBike(0, 0), PEDAL_ONLY, 4, [kerb]);
    expect(rolling.z).toBeGreaterThan(-10);

    // Same approach, but hopping at the right moment gets over it.
    let hopped = createBike(0, 0);
    for (let elapsed = 0; elapsed < 4; elapsed += DT) {
      const jump = hopped.z < -7.5 && hopped.z > -8.5 && hopped.height === 0;
      hopped = step(hopped, { throttle: 1, steer: 0, jump, wheelie: false }, DT, [kerb]);
    }
    expect(hopped.z).toBeLessThan(-12);
  });
});

describe('wheelies', () => {
  it('lifts the nose once there is speed, and drops it when released', () => {
    const rolling = run(
      createBike(0, 0),
      { throttle: 1, steer: 0, jump: false, wheelie: false },
      3,
    );
    expect(rolling.pitch).toBeCloseTo(0, 5);

    const up = run(rolling, { throttle: 1, steer: 0, jump: false, wheelie: true }, 2);
    expect(up.pitch).toBeGreaterThan(0.4);

    const down = run(up, { throttle: 0, steer: 0, jump: false, wheelie: false }, 2);
    expect(down.pitch).toBeLessThan(0.05);
  });

  it('will not lift at a crawl', () => {
    // Standing still, asking for a wheelie does nothing: there is no
    // momentum to hold the front wheel up.
    const still = run(createBike(0, 0), { throttle: 0, steer: 0, jump: false, wheelie: true }, 2);
    expect(still.pitch).toBeCloseTo(0, 5);
  });
});
