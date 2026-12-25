/**
 * Fixed-timestep game loop.
 *
 * Physics runs on a fixed step so the bike behaves identically on a 60 Hz
 * laptop and a 144 Hz monitor; rendering runs once per animation frame. A long
 * frame — a tab coming back from the background, or a big tile landing — is
 * clamped rather than simulated in full, which would otherwise teleport the
 * rider through a wall.
 */

export interface LoopHandlers {
  /** Advance simulation by exactly `step` seconds. */
  readonly update: (step: number) => void;
  /** Draw the current state. `dt` is the real elapsed frame time. */
  readonly render: (dt: number) => void;
}

export interface LoopOptions {
  /** Simulation step in seconds. */
  readonly step?: number;
  /** Longest real interval fed to the simulation in one frame. */
  readonly maxFrameSeconds?: number;
}

const DEFAULT_STEP = 1 / 120;
const DEFAULT_MAX_FRAME = 0.25;

export class GameLoop {
  private readonly step: number;
  private readonly maxFrameSeconds: number;

  private accumulator = 0;
  private lastTime = 0;
  private frameHandle: number | undefined;

  constructor(
    private readonly handlers: LoopHandlers,
    options: LoopOptions = {},
  ) {
    this.step = options.step ?? DEFAULT_STEP;
    this.maxFrameSeconds = options.maxFrameSeconds ?? DEFAULT_MAX_FRAME;
  }

  start(): void {
    if (this.frameHandle !== undefined) return;
    this.lastTime = performance.now();
    this.frameHandle = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (this.frameHandle === undefined) return;
    cancelAnimationFrame(this.frameHandle);
    this.frameHandle = undefined;
  }

  private readonly tick = (now: number): void => {
    this.frameHandle = requestAnimationFrame(this.tick);

    const elapsed = Math.min((now - this.lastTime) / 1000, this.maxFrameSeconds);
    this.lastTime = now;
    this.accumulator += elapsed;

    while (this.accumulator >= this.step) {
      this.handlers.update(this.step);
      this.accumulator -= this.step;
    }

    this.handlers.render(elapsed);
  };
}
