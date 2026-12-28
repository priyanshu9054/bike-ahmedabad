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
  HalfFloatType,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';

const FIELD_OF_VIEW_DEGREES = 68;
const NEAR_PLANE_M = 0.25;
/**
 * Far plane.
 *
 * It used to be 7,500 m, which only the sky dome needed. That dome is a
 * background texture now and the ground plane stops at 1,500 m, so this can
 * come in to where the fog has already closed — and the depth buffer gets
 * the precision that screen-space occlusion needs to work at all.
 */
const FAR_PLANE_M = 2_000;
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
  /** Draws a frame through the post chain. */
  readonly render: () => void;
  readonly dispose: () => void;
}

/**
 * Ambient occlusion radius, in metres.
 *
 * Half a metre is the scale of the contacts that matter on a street: a kerb
 * meeting tarmac, a tyre meeting the road, the recess a window sits in.
 * Larger and whole facades grey over; smaller and it only darkens seams.
 */
const AO_RADIUS_M = 0.5;

/** Occlusion is rendered at this fraction of the frame and upsampled. */
const AO_SCALE = 0.5;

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

  /**
   * Post chain: scene, then occlusion, then tone mapping.
   *
   * Occlusion runs on linear colour before the filmic curve, so the
   * intermediate targets are half float and `OutputPass` does the tone
   * mapping and sRGB conversion at the very end.
   */
  const composer = new EffectComposer(renderer);
  composer.renderTarget1.texture.type = HalfFloatType;
  composer.renderTarget2.texture.type = HalfFloatType;
  composer.addPass(new RenderPass(scene, camera));

  const ao = new GTAOPass(scene, camera, 1, 1);
  ao.updateGtaoMaterial({ radius: AO_RADIUS_M, samples: 8, distanceExponent: 1, thickness: 1 });
  ao.updatePdMaterial({
    lumaPhi: 10,
    depthPhi: 2,
    normalPhi: 3,
    radius: 4,
    radiusExponent: 1,
    rings: 2,
    samples: 16,
  });
  composer.addPass(ao);
  composer.addPass(new OutputPass());

  const resize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();

    composer.setSize(width, height);
    // Occlusion runs at half resolution and is upsampled. At full size it
    // cost enough to miss the frame budget intermittently — 51 fps with a
    // p95 of 33 ms, which is every other frame dropping to vsync's half
    // step. It is a low-frequency signal; halving it is invisible.
    ao.setSize(
      Math.max(1, Math.floor(width * AO_SCALE)),
      Math.max(1, Math.floor(height * AO_SCALE)),
    );
  };

  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  return {
    renderer,
    camera,
    scene,
    render: () => {
      composer.render();
    },
    dispose: () => {
      composer.dispose();
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      renderer.dispose();
    },
  };
}
