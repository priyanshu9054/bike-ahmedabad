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
  BackSide,
  BufferAttribute,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  SphereGeometry,
  type Object3D,
  type Scene,
} from 'three';

/** Afternoon haze over the city; also the fog and sky-horizon colour. */
const HAZE = 0xc9ccc8;
const ZENITH = 0x6f9ec4;
const GROUND = 0xa49682;

/** Fog starts well beyond the bike and closes before the tile edge. */
const FOG_NEAR_M = 260;
const FOG_FAR_M = 1_150;

/** Radius of the ground plane that travels with the camera. */
const GROUND_RADIUS_M = 4_000;

/** Build a dome whose vertex colours fade from zenith to haze at the horizon. */
function makeSkyDome(): Mesh {
  const geometry = new SphereGeometry(6_000, 24, 16);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);

  const zenith = new Color(ZENITH);
  const haze = new Color(HAZE);
  const blended = new Color();

  for (let i = 0; i < position.count; i++) {
    // Normalised height up the dome, biased so the gradient sits near the horizon.
    const height = Math.max(0, position.getY(i) / 6_000);
    blended.copy(haze).lerp(zenith, Math.pow(height, 0.55));
    colors[i * 3] = blended.r;
    colors[i * 3 + 1] = blended.g;
    colors[i * 3 + 2] = blended.b;
  }

  geometry.setAttribute('color', new BufferAttribute(colors, 3));

  // Rendered from the inside, unlit, and never fogged.
  const mesh = new Mesh(
    geometry,
    new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false }),
  );
  mesh.renderOrder = -1;
  return mesh;
}

export class Environment {
  readonly sun: DirectionalLight;

  private readonly dome: Mesh;
  private readonly ground: Mesh;

  constructor(private readonly scene: Scene) {
    scene.background = new Color(HAZE);
    scene.fog = new Fog(HAZE, FOG_NEAR_M, FOG_FAR_M);

    this.dome = makeSkyDome();
    scene.add(this.dome);

    this.ground = new Mesh(
      new PlaneGeometry(GROUND_RADIUS_M * 2, GROUND_RADIUS_M * 2),
      new MeshLambertMaterial({ color: GROUND }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    // Bottom of the stack, by a wide enough margin that nothing z-fights with
    // it: backdrop -0.12, water -0.06, building bases 0, roads +0.03.
    this.ground.position.y = -0.12;
    scene.add(this.ground);

    scene.add(new HemisphereLight(ZENITH, GROUND, 1.35));

    // Mid-afternoon sun from the south-west, the direction Ahmedabad's light
    // comes from for most of the riding day.
    this.sun = new DirectionalLight(0xfff2de, 1.6);
    this.sun.position.set(-320, 520, 280);
    scene.add(this.sun);
    scene.add(this.sun.target);
  }

  /** Keep the sky and ground centred on the viewer so neither edge is reachable. */
  follow(viewer: Object3D): void {
    this.dome.position.set(viewer.position.x, 0, viewer.position.z);
    this.ground.position.x = viewer.position.x;
    this.ground.position.z = viewer.position.z;

    // Keep the sun's shadow frustum (and its direction) anchored to the rider.
    this.sun.target.position.set(viewer.position.x, 0, viewer.position.z);
    this.sun.position.set(viewer.position.x - 320, 520, viewer.position.z + 280);
  }

  dispose(): void {
    for (const mesh of [this.dome, this.ground]) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material.dispose();
    }
  }
}
