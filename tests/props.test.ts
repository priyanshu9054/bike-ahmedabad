import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';

import { flattenVehicle } from '@/world/props';

/** Vertices in a geometry, which is what a merge has to conserve. */
function vertices(mesh: { getAttribute: (name: string) => { count: number } }): number {
  return mesh.getAttribute('position').count;
}

/**
 * A vehicle as `scripts/models/segment-wheels.py` exports one: the body is
 * the scene's only root, the wheels hang off it, and each wheel's origin is
 * its own hub. The wheels stick out past the body and hang below it, so a
 * result that dropped them is a different shape and not merely lighter.
 */
function segmentedVehicle(): { root: Group; expected: number } {
  const root = new Group();
  const body = new Mesh(new BoxGeometry(1.8, 1.4, 4), new MeshStandardMaterial());
  body.name = 'body';
  root.add(body);

  let expected = vertices(body.geometry);
  for (const [name, x, z] of [
    ['wheel_fl', -0.95, -1.3],
    ['wheel_fr', 0.95, -1.3],
    ['wheel_rl', -0.95, 1.3],
    ['wheel_rr', 0.95, 1.3],
  ] as const) {
    const wheel = new Mesh(new BoxGeometry(0.2, 0.6, 0.6), new MeshStandardMaterial());
    wheel.name = name;
    wheel.position.set(x, -0.5, z);
    body.add(wheel);
    expected += vertices(wheel.geometry);
  }

  return { root, expected };
}

describe('flattenVehicle', () => {
  it('keeps every part of a segmented vehicle', () => {
    const { root, expected } = segmentedVehicle();
    const geometry = flattenVehicle(root);

    expect(geometry).toBeDefined();
    expect(vertices(geometry!)).toBe(expected);
  });

  it('reaches past the body, so the wheels are really in there', () => {
    const { root } = segmentedVehicle();
    const geometry = flattenVehicle(root);
    geometry!.computeBoundingBox();
    const box = geometry!.boundingBox!;

    // Body alone: 1.8 wide, bottom at -0.7. With its wheels: 2.1 and -0.8.
    expect(box.max.x - box.min.x).toBeCloseTo(2.1, 5);
    expect(box.min.y).toBeCloseTo(-0.8, 5);
  });

  it('bakes the node transform into the geometry', () => {
    const root = new Group();
    const mesh = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial());
    mesh.position.set(0, 7, 0);
    root.add(mesh);

    const geometry = flattenVehicle(root);
    geometry!.computeBoundingBox();
    expect(geometry!.boundingBox!.min.y).toBeCloseTo(6, 5);
  });

  it('merges parts that disagree about their attributes', () => {
    const { root, expected } = segmentedVehicle();
    let stripped = 0;
    root.traverse((node) => {
      const mesh = node as Mesh;
      if (mesh.isMesh === true && mesh.name.startsWith('wheel_')) {
        mesh.geometry.deleteAttribute('uv');
        stripped += 1;
      }
    });

    expect(stripped).toBe(4);
    const geometry = flattenVehicle(root);
    expect(vertices(geometry!)).toBe(expected);
    expect(geometry!.getAttribute('uv')).toBeUndefined();
  });

  it('returns nothing for a file with no mesh in it', () => {
    expect(flattenVehicle(new Group())).toBeUndefined();
  });
});
