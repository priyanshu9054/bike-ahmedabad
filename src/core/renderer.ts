/**
 * Renderer and camera setup, plus the resize handling they need.
 *
 * This uses three's WebGL renderer rather than its WebGPU one. WebGPU would
 * suit the workload, but it is still absent on Safari and on much of the
 * Android fleet this is most likely to be opened on, and the city is cheap
 * enough to draw that WebGL2 is not the bottleneck — tile streaming is.
 *
 * Pixel ratio is capped: a phone at 3x would render nine times the pixels for a
 * difference nobody sees at bicycle speed.
 */

import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';

const FIELD_OF_VIEW_DEGREES = 68;
const NEAR_PLANE_M = 0.25;
const FAR_PLANE_M = 7_500;
const MAX_PIXEL_RATIO = 2;

/**
 * Ahmedabad's afternoon light is strong enough to clip without a filmic curve;
 * ACES also stops the sunlit facades reading as flat white paper.
 */
const EXPOSURE = 1.05;

export interface Viewport {
  readonly renderer: WebGLRenderer;
  readonly camera: PerspectiveCamera;
  readonly scene: Scene;
  readonly dispose: () => void;
}

export function createViewport(canvas: HTMLCanvasElement): Viewport {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;

  // One sun, one shadow map. Soft filtering costs little at this map size and
  // is what keeps a 7 cm texel from reading as a staircase along a kerb.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;

  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD_OF_VIEW_DEGREES, 1, NEAR_PLANE_M, FAR_PLANE_M);

  const resize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  };

  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  return {
    renderer,
    camera,
    scene,
    dispose: () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      renderer.dispose();
    },
  };
}
