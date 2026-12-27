/**
 * Keyboard and touch controls, normalised to the throttle/steer pair the bike
 * model expects.
 *
 * Touch uses a split screen rather than a virtual joystick: the left half
 * steers by where you hold it, the right half pedals. That survives being
 * played one-handed on a phone, which is how most people will try it.
 */

import type { BikeInput } from '@/bike/physics';

const PEDAL_KEYS = new Set(['KeyW', 'ArrowUp']);
const BRAKE_KEYS = new Set(['KeyS', 'ArrowDown']);
const LEFT_KEYS = new Set(['KeyA', 'ArrowLeft']);
const RIGHT_KEYS = new Set(['KeyD', 'ArrowRight']);
const JUMP_KEYS = new Set(['Space']);
const WHEELIE_KEYS = new Set(['ShiftLeft', 'ShiftRight']);

interface TouchPoint {
  /** -1 at the left screen edge, +1 at the right. */
  readonly steer: number;
  readonly pedalling: boolean;
}

export class Controls {
  private readonly held = new Set<string>();
  private readonly touches = new Map<number, TouchPoint>();
  private readonly detach: (() => void)[] = [];

  /** Set once on any input, so the intro can dismiss itself. */
  private engaged = false;

  constructor(private readonly surface: HTMLElement) {
    this.listen(window, 'keydown', (event) => {
      const key = event as KeyboardEvent;
      if (this.isGameKey(key.code)) {
        key.preventDefault();
        this.held.add(key.code);
        this.engaged = true;
      }
    });

    this.listen(window, 'keyup', (event) => {
      this.held.delete((event as KeyboardEvent).code);
    });

    // A tab switch drops keyup events, which would leave the bike pedalling.
    this.listen(window, 'blur', () => this.held.clear());

    for (const name of ['pointerdown', 'pointermove'] as const) {
      this.listen(surface, name, (event) => this.onPointer(event as PointerEvent));
    }
    for (const name of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      this.listen(surface, name, (event) => {
        this.touches.delete((event as PointerEvent).pointerId);
      });
    }
  }

  /** Current control state. */
  sample(): BikeInput {
    let throttle = 0;
    let steer = 0;

    for (const code of this.held) {
      if (PEDAL_KEYS.has(code)) throttle += 1;
      if (BRAKE_KEYS.has(code)) throttle -= 1;
      if (LEFT_KEYS.has(code)) steer -= 1;
      if (RIGHT_KEYS.has(code)) steer += 1;
    }

    for (const touch of this.touches.values()) {
      if (touch.pedalling) throttle += 1;
      else steer += touch.steer;
    }

    let jump = false;
    let wheelie = false;
    for (const code of this.held) {
      if (JUMP_KEYS.has(code)) jump = true;
      if (WHEELIE_KEYS.has(code)) wheelie = true;
    }

    // A second finger on the left half lifts the nose, which is the only
    // spare gesture a two-thumb grip leaves.
    if (this.touches.size > 1) wheelie = true;

    return {
      throttle: Math.max(-1, Math.min(1, throttle)),
      steer: Math.max(-1, Math.min(1, steer)),
      jump,
      wheelie,
    };
  }

  hasEngaged(): boolean {
    return this.engaged;
  }

  dispose(): void {
    for (const off of this.detach) off();
    this.detach.length = 0;
    this.held.clear();
    this.touches.clear();
  }

  private isGameKey(code: string): boolean {
    return (
      PEDAL_KEYS.has(code) ||
      BRAKE_KEYS.has(code) ||
      LEFT_KEYS.has(code) ||
      RIGHT_KEYS.has(code) ||
      JUMP_KEYS.has(code) ||
      WHEELIE_KEYS.has(code)
    );
  }

  private onPointer(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.buttons === 0) return;

    const rect = this.surface.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    const onRightHalf = fraction > 0.5;

    this.touches.set(event.pointerId, {
      // Within the left half, map the horizontal position to full steering lock.
      steer: onRightHalf ? 0 : (fraction / 0.5) * 2 - 1,
      pedalling: onRightHalf,
    });
    this.engaged = true;
  }

  private listen<K extends string>(
    target: EventTarget,
    name: K,
    handler: (event: Event) => void,
  ): void {
    target.addEventListener(name, handler, { passive: false });
    this.detach.push(() => {
      target.removeEventListener(name, handler);
    });
  }
}
