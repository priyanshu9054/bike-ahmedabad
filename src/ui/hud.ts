/**
 * The riding overlay: speed, where you are, and how much city is loaded.
 *
 * Deliberately plain DOM. Text over a canvas costs nothing, stays crisp at any
 * device pixel ratio, and is readable by a screen reader, which a sprite-sheet
 * HUD would not be.
 */

import { LANDMARKS } from '@/config/city';
import type { BikeState } from '@/bike/physics';
import { groundDistance, project, type GroundPoint } from '@/world/geo';
import type { StreamerStats } from '@/world/streamer';

/** Landmarks projected once, since they never move. */
const PLACED_LANDMARKS = LANDMARKS.map((landmark) => ({
  name: landmark.name,
  at: project(landmark),
}));

/** Beyond this the HUD stops claiming you are anywhere in particular. */
const NEARBY_RADIUS_M = 700;

export interface NearestPlace {
  readonly name: string;
  readonly distance: number;
}

/** Closest landmark within {@link NEARBY_RADIUS_M}, if any. */
export function nearestLandmark(point: GroundPoint): NearestPlace | undefined {
  let best: NearestPlace | undefined;

  for (const landmark of PLACED_LANDMARKS) {
    const distance = groundDistance(point, landmark.at);
    if (distance > NEARBY_RADIUS_M) continue;
    if (best === undefined || distance < best.distance) {
      best = { name: landmark.name, distance };
    }
  }

  return best;
}

export class Hud {
  private readonly root: HTMLElement;
  private readonly speedValue: HTMLElement;
  private readonly placeValue: HTMLElement;
  private readonly loadValue: HTMLElement;

  private lastPlace = '';
  private lastSpeed = -1;
  private lastLoad = '';

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.setAttribute('aria-live', 'polite');

    this.root.innerHTML = `
      <div class="hud__speed"><strong></strong><span>km/h</span></div>
      <div class="hud__place"></div>
      <div class="hud__load"></div>
    `;

    const speedValue = this.root.querySelector('.hud__speed strong');
    const placeValue = this.root.querySelector<HTMLElement>('.hud__place');
    const loadValue = this.root.querySelector<HTMLElement>('.hud__load');
    if (!(speedValue instanceof HTMLElement) || placeValue === null || loadValue === null) {
      throw new Error('HUD markup did not build as expected');
    }

    this.speedValue = speedValue;
    this.placeValue = placeValue;
    this.loadValue = loadValue;

    parent.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hud--visible', visible);
  }

  /** Refresh the readouts, writing to the DOM only when a value has changed. */
  update(bike: BikeState, stats: StreamerStats): void {
    const kph = Math.round(bike.speed * 3.6);
    if (kph !== this.lastSpeed) {
      this.speedValue.textContent = String(kph);
      this.lastSpeed = kph;
    }

    const place = nearestLandmark(bike);
    const label = place === undefined ? '' : `${place.name} · ${Math.round(place.distance)} m`;
    if (label !== this.lastPlace) {
      this.placeValue.textContent = label;
      this.lastPlace = label;
    }

    const load = stats.pending > 0 ? `loading ${stats.pending} tiles` : '';
    if (load !== this.lastLoad) {
      this.loadValue.textContent = load;
      this.lastLoad = load;
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
