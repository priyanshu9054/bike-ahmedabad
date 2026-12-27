/**
 * Entry point: wires the city, the bike and the camera together and starts the
 * loop.
 *
 * Startup order matters. The manifest and water file are fetched first so the
 * streamer knows which tiles exist and never asks for one that does not, then
 * the first ring of tiles is requested while the camera is still high over the
 * city. By the time the descent finishes there is a city to land in.
 */

import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial } from 'three';

import '@/styles.css';

import { CITY_BOUNDS, SPAWN } from '@/config/city';
import { createBike, step as stepBike, type BikeState } from '@/bike/physics';
import { Rider } from '@/bike/rider';
import { CameraDirector } from '@/camera/director';
import { Controls } from '@/core/input';
import { GameLoop } from '@/core/loop';
import { createViewport } from '@/core/renderer';
import { project } from '@/world/geo';
import { Environment } from '@/world/environment';
import { buildWaterGeometry } from '@/world/mesh';
import { CityStreamer } from '@/world/streamer';
import { Crowd } from '@/world/crowd';
import type { LoadedModel } from '@/world/models';
import { loadModel, loadModels, PEOPLE_MODELS, VehicleModel } from '@/world/models';
import { loadPropModels } from '@/world/props';
import { loadWater } from '@/world/water';
import { Hud } from '@/ui/hud';
import { Intro } from '@/ui/intro';

/** Shape of `city/index.json`, written by the fetch script. */
interface CityManifest {
  readonly tiles: readonly string[];
}

/** How far out placements are gathered for the animated crowd. */
const CROWD_RADIUS_M = 70;

/** Heading the rider starts on: south, along the riverfront promenade. */
const SPAWN_HEADING = 2.96;

async function loadManifest(): Promise<readonly string[] | undefined> {
  try {
    const response = await fetch('city/index.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = (await response.json()) as CityManifest;
    return manifest.tiles;
  } catch (error) {
    // Without a manifest the streamer still works; it just probes for tiles.
    console.warn('city manifest unavailable, falling back to probing:', error);
    return undefined;
  }
}

function addWaterMesh(parent: Group, bodies: Awaited<ReturnType<typeof loadWater>>): void {
  const buffers = buildWaterGeometry(bodies);
  if (buffers.positions.length === 0) return;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(buffers.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(buffers.normals, 3));
  geometry.setAttribute('color', new BufferAttribute(buffers.colors, 3));
  geometry.setAttribute('uv', new BufferAttribute(buffers.uvs, 2));
  geometry.computeBoundingSphere();

  // Water is the one smooth thing in the city, so it is the one surface that
  // gets a low roughness and picks the sky up off its surface.
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.05 }),
  );
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  parent.add(mesh);
}

/**
 * Where to start, honouring a `?at=lat,lon` override.
 *
 * Riding from the fixed spawn to wherever you want to look at is a slow way
 * to check a change, so the start point is addressable. Anything malformed or
 * outside the mapped bounds falls back to the real spawn.
 */
function spawnPoint(): { lat: number; lon: number } {
  const raw = new URLSearchParams(window.location.search).get('at');
  if (raw === null) return SPAWN;

  const [lat, lon] = raw.split(',').map(Number);
  if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return SPAWN;
  }
  if (lat < CITY_BOUNDS.minLat || lat > CITY_BOUNDS.maxLat) return SPAWN;
  if (lon < CITY_BOUNDS.minLon || lon > CITY_BOUNDS.maxLon) return SPAWN;

  return { lat, lon };
}

async function boot(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>('#view');
  const overlay = document.querySelector<HTMLElement>('#overlay');
  if (canvas === null || overlay === null) throw new Error('page markup is missing #view/#overlay');

  const { renderer, camera, scene, dispose: disposeViewport } = createViewport(canvas);
  const environment = new Environment(scene, renderer);

  const city = new Group();
  scene.add(city);

  const spawn = project(spawnPoint());
  let bike: BikeState = createBike(spawn.x, spawn.z, SPAWN_HEADING);

  const rider = new Rider();
  scene.add(rider.object);

  const director = new CameraDirector(camera, spawn);
  const controls = new Controls(canvas);
  const hud = new Hud(overlay);
  const intro = new Intro(overlay, { onSkip: () => director.skipApproach() });

  // Fetch the manifest and water before the first tile request.
  const [tiles, water] = await Promise.all([
    loadManifest(),
    loadWater().catch((error: unknown) => {
      console.warn('water data unavailable:', error);
      return [];
    }),
  ]);

  addWaterMesh(city, water);

  const streamer = new CityStreamer(city, tiles);
  streamer.update(bike);

  // The models are decoration: a failure here costs street furniture, not the
  // ride, so the city streams on regardless.
  void loadPropModels()
    .then((models) => {
      streamer.setPropModels(models);
    })
    .catch((error: unknown) => {
      console.warn('street props unavailable:', error);
    });

  /**
   * Authored models, if any are present.
   *
   * Each one that loads takes over its prop kinds from the low-poly
   * stand-ins; each one that is missing leaves them exactly as they are, with
   * a warning. Nothing here is on the critical path to riding.
   */
  const crowds: Crowd[] = [];
  const authored = new Set<number>();

  const adopt = (model: LoadedModel | undefined, kinds: readonly number[]): void => {
    if (model === undefined) return;
    const crowd = new Crowd(model);
    crowd.kinds = new Set(kinds);
    scene.add(crowd.object);
    crowds.push(crowd);
    for (const kind of kinds) authored.add(kind);
  };

  void Promise.all([loadModels(PEOPLE_MODELS), loadModel(VehicleModel.Bike)]).then(
    ([people, bikeModel]) => {
      // One crowd per character, each covering the single person kind whose
      // index it occupies, so a placement always gets the same face.
      people.forEach((person, index) => {
        adopt(person, [index]);
      });

      // Parked vehicles are not crowd actors: they never move and there are
      // far more of them than the animated budget allows, so they stay in
      // the instanced path and are swapped for authored models there.
      //
      // The player rides the authored bicycle with one of the same
      // characters the pavements use sat on it.
      if (bikeModel !== undefined) rider.useModels(bikeModel, people[0]);
      if (authored.size > 0) streamer.setAuthoredKinds(authored);
    },
  );

  const loop = new GameLoop({
    update: (dt) => {
      const input = controls.sample();

      // Nothing to steer until the rider has actually landed.
      if (director.currentPhase() === 'riding') {
        bike = stepBike(bike, input, dt, streamer.obstaclesNear(bike));
      }

      director.update(bike, dt);
    },

    render: (dt) => {
      const input = controls.sample();
      rider.update(bike, dt, input.steer);

      streamer.update(bike);
      environment.follow(camera);

      for (const crowd of crowds) {
        crowd.update(streamer.placementsNear(crowd.kinds, bike, CROWD_RADIUS_M), bike, dt);
      }

      intro.setProgress(director.approachProgress());
      if (!intro.isDismissed() && (controls.hasEngaged() || director.approachProgress() >= 0.92)) {
        intro.dismiss();
      }

      const riding = director.currentPhase() === 'riding';
      hud.setVisible(riding);
      if (riding) hud.update(bike, streamer.stats());

      renderer.render(scene, camera);
    },
  });

  /**
   * V swaps the chase rig for the rider's eyes.
   *
   * Handled here rather than in `Controls`, which exists to turn keys into a
   * throttle and a steering angle; a view toggle is neither.
   */
  const onViewKey = (event: KeyboardEvent): void => {
    if (event.code !== 'KeyV' || event.repeat) return;
    event.preventDefault();
    rider.object.visible = director.toggleView() === 'chase';
  };
  window.addEventListener('keydown', onViewKey);

  loop.start();

  // Release GPU and worker resources if the page is torn down (dev hot reload).
  window.addEventListener('pagehide', () => {
    window.removeEventListener('keydown', onViewKey);
    loop.stop();
    streamer.dispose();
    controls.dispose();
    environment.dispose();
    hud.dispose();
    disposeViewport();
  });
}

void boot();
