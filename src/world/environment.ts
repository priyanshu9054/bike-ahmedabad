/**
 * Sky, ground and light.
 *
 * The streamed city covers only a kilometre or so around the rider, so the
 * horizon has to be sold rather than built: a gradient dome, fog tuned to the
 * same haze colour as the sky's lower band, and a ground plane that follows the
 * camera. Together they hide the edge where tiles stop.
 *
 * Lighting is a hemisphere fill plus one directional sun, which is what
 * `MeshLambertMaterial` is cheapest and best behaved under.
 */

import {
  EquirectangularReflectionMapping,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PMREMGenerator,
  PlaneGeometry,
  SRGBColorSpace,
  Texture,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';

import { groundSurface } from '@/world/textures';

/** Afternoon haze over the city; also the fog and sky-horizon colour. */
const HAZE = 0xc9ccc8;
const GROUND = 0xa49682;

/**
 * Sky colour as the hemisphere light sees it.
 *
 * Deliberately not {@link ZENITH}: the sky fill is all a shadowed surface
 * receives, so the dome's real blue turns every shadow on the road a flat
 * cyan. Ahmedabad's shade is warm and grey, bounced off dust and sandstone.
 */
const SKY_FILL = 0xaebdc4;
const GROUND_BOUNCE = 0xb8a890;

/** Fog starts well beyond the bike and closes before the tile edge. */
const FOG_NEAR_M = 260;
const FOG_FAR_M = 1_150;

/**
 * Radius of the ground plane that travels with the camera.
 *
 * Only has to outrun the fog, which closes at 1,150 m. It used to reach four
 * kilometres, which forced the far plane out with it for ground nobody could
 * see through the haze.
 */
const GROUND_RADIUS_M = 1_500;

/**
 * Half-width of the sun's shadow frustum, in metres.
 *
 * Everything inside this box around the rider casts a shadow and nothing
 * outside it does, so it trades shadow distance against texel size: at 150 m
 * and a 2048 map that is a little over 7 cm per texel, fine enough for a kerb.
 */
const SHADOW_EXTENT_M = 150;
const SHADOW_MAP_SIZE = 2048;

/** Where the sun sits relative to the rider. Mid-afternoon, from the south-west. */
const SUN_OFFSET = { east: -320, height: 520, south: 280 } as const;

/**
 * The sky, as a canvas gradient.
 *
 * Used two ways: directly as the scene background, and pre-filtered as the
 * environment that standard materials reflect. Both come from one painting,
 * so the light in the scene always matches the sky behind it.
 *
 * It used to be a 6 km dome of geometry. That dome was the only thing in the
 * world needing a far plane past about two kilometres, and that far plane
 * was starving the depth buffer — which is what made ambient occlusion
 * impossible. A background texture sits at infinity and costs no depth at
 * all.
 */
function skyTexture(): Texture {
  const element = document.createElement('canvas');
  element.width = 8;
  element.height = 256;
  const context = element.getContext('2d');
  if (context === null) throw new Error('2d canvas is unavailable');

  const gradient = context.createLinearGradient(0, 0, 0, element.height);
  gradient.addColorStop(0, '#6f9ec4');
  gradient.addColorStop(0.46, '#c9ccc8');
  gradient.addColorStop(0.54, '#bdb0a0');
  gradient.addColorStop(1, '#8d8071');
  context.fillStyle = gradient;
  context.fillRect(0, 0, element.width, element.height);

  const texture = new Texture(element);
  texture.mapping = EquirectangularReflectionMapping;
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Pre-filter the sky so rough materials have something to reflect. */
function skyEnvironment(renderer: WebGLRenderer, sky: Texture): Texture {
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromEquirectangular(sky);
  pmrem.dispose();
  return target.texture;
}

export class Environment {
  readonly sun: DirectionalLight;

  private readonly ground: Mesh;
  private readonly sky: Texture;
  private readonly environmentMap: Texture;

  constructor(
    private readonly scene: Scene,
    renderer: WebGLRenderer,
  ) {
    scene.fog = new Fog(HAZE, FOG_NEAR_M, FOG_FAR_M);

    this.sky = skyTexture();
    scene.background = this.sky;
    this.environmentMap = skyEnvironment(renderer, this.sky);
    scene.environment = this.environmentMap;

    this.ground = new Mesh(
      new PlaneGeometry(GROUND_RADIUS_M * 2, GROUND_RADIUS_M * 2),
      // The backdrop is most of what a rider sees on the riverfront, so it
      // gets the same scanned ground as the mapped land cover rather than a
      // flat fill. Tinted, because the plane stands in for everything the
      // tiles do not describe and should not out-shout what they do.
      new MeshStandardMaterial({
        color: GROUND,
        roughness: 1,
        metalness: 0,
        ...groundSurface(),
      }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    // Bottom of the stack, by a wide enough margin that nothing z-fights with
    // it: backdrop -0.30, land cover -0.20, water -0.10, roads +0.03. Building
    // walls start below this plane, so no gap shows where one meets the ground.
    this.ground.position.y = -0.3;
    this.ground.receiveShadow = true;
    scene.add(this.ground);

    // Sky fill. This is the only light a north-facing wall gets, so it cannot
    // go much lower without the shaded side of every building reading as
    // black — which, under a filmic curve, is exactly what happens.
    // Lower than it was: the environment map now does most of the ambient
    // work, and stacking both over-lights every shaded face.
    scene.add(new HemisphereLight(SKY_FILL, GROUND_BOUNCE, 0.55));

    // Mid-afternoon sun from the south-west, the direction Ahmedabad's light
    // comes from for most of the riding day.
    this.sun = new DirectionalLight(0xfff2de, 2.1);
    this.sun.position.set(SUN_OFFSET.east, SUN_OFFSET.height, SUN_OFFSET.south);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);

    const frustum = this.sun.shadow.camera;
    frustum.left = -SHADOW_EXTENT_M;
    frustum.right = SHADOW_EXTENT_M;
    frustum.top = SHADOW_EXTENT_M;
    frustum.bottom = -SHADOW_EXTENT_M;
    // The light sits ~680 m from its target, so the slab has to reach past it
    // and still contain the tallest tower casting into frame.
    frustum.near = 200;
    frustum.far = 1_400;
    frustum.updateProjectionMatrix();

    // Enough bias to kill acne on the sunlit walls, and no more. At 0.25 the
    // shadow lookup was displaced a quarter of a metre along the surface
    // normal, which detaches the contact shadow under anything person-sized
    // and leaves pedestrians hovering over their own shadows.
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.02;

    scene.add(this.sun);
    scene.add(this.sun.target);
  }

  /** Keep the sky and ground centred on the viewer so neither edge is reachable. */
  follow(viewer: Object3D): void {
    this.ground.position.x = viewer.position.x;
    this.ground.position.z = viewer.position.z;

    // Keep the sun's shadow frustum (and its direction) anchored to the rider.
    this.sun.target.position.set(viewer.position.x, 0, viewer.position.z);
    this.sun.target.updateMatrixWorld();
    this.sun.position.set(
      viewer.position.x + SUN_OFFSET.east,
      SUN_OFFSET.height,
      viewer.position.z + SUN_OFFSET.south,
    );
  }

  dispose(): void {
    this.scene.environment = null;
    this.scene.background = null;
    this.environmentMap.dispose();
    this.sky.dispose();
    for (const mesh of [this.ground]) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material.dispose();
    }
  }
}
