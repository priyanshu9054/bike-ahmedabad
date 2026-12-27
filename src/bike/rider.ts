/**
 * The bike and rider you see from behind.
 *
 * Built from primitives rather than a loaded model: at chase distance the
 * silhouette is what reads, and this keeps the download to nothing. The wheels
 * roll at the true rate for the current speed, which is the detail that stops
 * the bike looking like it is skating.
 */

import {
  AnimationMixer,
  Box3,
  BoxGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  type Object3D,
} from 'three';

import type { LoadedModel } from '@/world/models';

import { type BikeState } from '@/bike/physics';

const WHEEL_RADIUS_M = 0.34;

/**
 * Where a seated rider sits on the authored bicycle.
 *
 * This is the height of the character's *root*, which sits at their feet,
 * not of their hips — in the sitting clip the hips ride roughly half a metre
 * above the root, so the root goes well below the saddle to put them on it.
 */
const SADDLE_HEIGHT_M = 0.46;
const SADDLE_SETBACK_M = 0.14;

/** Shared materials: one of each, reused by every part. */
const MATERIALS = {
  frame: new MeshStandardMaterial({ color: 0x1f6f8b, roughness: 0.5, metalness: 0.3 }),
  tyre: new MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.9 }),
  metal: new MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.35, metalness: 0.7 }),
  shirt: new MeshStandardMaterial({ color: 0xe4572e, roughness: 0.8 }),
  skin: new MeshStandardMaterial({ color: 0x9c6644, roughness: 0.75 }),
} as const;

function wheel(): Mesh {
  const mesh = new Mesh(new TorusGeometry(WHEEL_RADIUS_M, 0.045, 8, 20), MATERIALS.tyre);
  // A torus lies in the xy plane; stand it up to roll along z.
  mesh.rotation.y = Math.PI / 2;
  return mesh;
}

export class Rider {
  readonly object = new Group();

  private readonly lean = new Group();
  /** Every primitive part, so an authored model can switch the lot off. */
  private readonly primitives = new Group();
  private readonly frontWheel = new Group();
  private readonly rearWheel: Mesh;
  private readonly frontWheelMesh: Mesh;
  private readonly handlebars: Object3D;

  private rollAngle = 0;

  /** Set once an authored rider model replaces the primitives. */
  private mixer: AnimationMixer | undefined;
  private modelRoot: Object3D | undefined;

  constructor() {
    this.object.add(this.lean);
    this.lean.add(this.primitives);

    // Rear wheel sits behind the bottom bracket.
    this.rearWheel = wheel();
    this.rearWheel.position.set(0, WHEEL_RADIUS_M, 0.52);
    this.primitives.add(this.rearWheel);

    // Front wheel hangs off a steering group so the bars can turn with it.
    this.frontWheelMesh = wheel();
    this.frontWheelMesh.position.y = WHEEL_RADIUS_M;
    this.frontWheel.position.set(0, 0, -0.53);
    this.frontWheel.add(this.frontWheelMesh);
    this.primitives.add(this.frontWheel);

    const downTube = new Mesh(new CapsuleGeometry(0.035, 0.85, 4, 8), MATERIALS.frame);
    downTube.position.set(0, 0.6, 0.02);
    downTube.rotation.x = Math.PI / 2.35;
    this.primitives.add(downTube);

    const seatTube = new Mesh(new CapsuleGeometry(0.033, 0.42, 4, 8), MATERIALS.frame);
    seatTube.position.set(0, 0.73, 0.33);
    seatTube.rotation.x = -0.25;
    this.primitives.add(seatTube);

    const saddle = new Mesh(new BoxGeometry(0.1, 0.05, 0.26), MATERIALS.tyre);
    saddle.position.set(0, 0.97, 0.33);
    this.primitives.add(saddle);

    const forks = new Mesh(new CapsuleGeometry(0.028, 0.72, 4, 8), MATERIALS.metal);
    forks.position.set(0, 0.38, -0.02);
    forks.rotation.x = -0.18;
    this.frontWheel.add(forks);

    this.handlebars = new Mesh(new CylinderGeometry(0.022, 0.022, 0.52, 8), MATERIALS.metal);
    this.handlebars.position.set(0, 0.98, 0.05);
    this.handlebars.rotation.z = Math.PI / 2;
    this.frontWheel.add(this.handlebars);

    // Rider: a torso leaning onto the bars, with a head above it.
    const torso = new Mesh(new CapsuleGeometry(0.17, 0.42, 4, 10), MATERIALS.shirt);
    torso.position.set(0, 1.18, 0.2);
    torso.rotation.x = 0.46;
    this.primitives.add(torso);

    const head = new Mesh(new CapsuleGeometry(0.11, 0.08, 4, 10), MATERIALS.skin);
    head.position.set(0, 1.49, 0.02);
    this.primitives.add(head);

    // The rider's own shadow on the road is most of what sells the bike as
    // being on the ground rather than hovering over it.
    this.object.traverse((part) => {
      if ((part as Mesh).isMesh === true) part.castShadow = true;
    });
  }

  /**
   * Pose the bike for the current state.
   *
   * @param dt Seconds since the last frame, used to roll the wheels.
   */
  /**
   * Replace the primitive bike and rider with authored models.
   *
   * Two models rather than one: a bicycle, and a person sat on it. The bike
   * is a CC0 scan-quality mesh with no rider, and the people are the same
   * rigged characters the pavements use, so the pair is assembled here.
   *
   * Both are expected to face +Z and are turned to match the bike, which
   * travels down -Z at a heading of zero. The bike is also lifted so its
   * tyres meet the road: its origin is at the centre of its bounding box,
   * not on the ground.
   */
  useModels(bike: LoadedModel, person?: LoadedModel): void {
    // The bicycle faces -Z already, which is the way the bike travels at a
    // heading of zero, so it is left alone. Measured, not assumed: splitting
    // the mesh along its length and comparing how high each half reaches
    // puts the handlebars on -Z. Turning it with the rider is what had it
    // riding backwards.
    const frame = bike.scene;

    const bounds = new Box3().setFromObject(frame);
    frame.position.y -= bounds.min.y;

    frame.traverse((node: Object3D) => {
      node.castShadow = true;
    });

    this.primitives.visible = false;
    this.lean.add(frame);
    this.modelRoot = frame;

    if (person === undefined) return;

    // Sit the rider on the saddle. The clip is whichever the model offers
    // for sitting; a walk cycle up here would be worse than a static pose.
    const seated = person.scene;
    seated.rotation.y = Math.PI;
    seated.position.set(0, SADDLE_HEIGHT_M, SADDLE_SETBACK_M);
    seated.traverse((node: Object3D) => {
      node.castShadow = true;
    });
    this.lean.add(seated);

    const clip = person.animations.find((entry) => entry.name.toLowerCase() === 'sentar');
    if (clip === undefined) return;

    this.mixer = new AnimationMixer(seated);
    this.mixer.clipAction(clip).play();
  }

  update(state: BikeState, dt: number, steer: number): void {
    // The whole rig leaves the ground on a hop.
    this.object.position.set(state.x, state.height, state.z);
    // Positive rotation about +y turns anticlockwise seen from above, while
    // heading is measured clockwise from north.
    this.object.rotation.y = -state.heading;

    this.lean.rotation.z = state.lean;
    // Nose up for a wheelie. Positive pitch rotates the nose skyward, and
    // the bike's nose points down -z, so the sign is negative here.
    this.lean.rotation.x = -state.pitch;

    if (this.modelRoot !== undefined) {
      // An authored model carries its own pedalling; the primitive wheels and
      // bars below are hidden, so there is nothing left here to turn.
      this.mixer?.update(dt);
      return;
    }

    this.rollAngle -= (state.speed / WHEEL_RADIUS_M) * dt;
    this.rearWheel.rotation.x = this.rollAngle;
    this.frontWheelMesh.rotation.x = this.rollAngle;

    this.frontWheel.rotation.y = -steer * 0.42;
  }
}
