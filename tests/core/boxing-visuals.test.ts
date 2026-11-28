import { describe, expect, it } from 'vitest';
import { snapshotPose } from '../../src/render/animators';
import { stanceFoot } from '../../src/render/footwork';
import { gloveGeometry } from '../../src/render/gloves';

describe('boxing visual assets', () => {
  it('shares a compact glove sculpt with distinct leather, wrap and seam groups', () => {
    const g = gloveGeometry();
    g.computeBoundingBox();
    expect(g.boundingBox!.max.z - g.boundingBox!.min.z).toBeCloseTo(0.25, 1);
    expect(g.boundingBox!.max.x - g.boundingBox!.min.x).toBeLessThan(0.15);
    expect(g.groups).toHaveLength(3);
    expect(g.index).not.toBeNull();
    expect(g).toBe(gloveGeometry());
  });

  it('stages the feet and lifts only the swinging foot during a step', () => {
    const lead = stanceFoot(true, 0.8, 0.8, 0.5);
    const trail = stanceFoot(false, 0.8, 0.8, 0.5);
    expect(lead.y).toBeGreaterThan(0.04);
    expect(trail.y).toBe(0);
    expect(lead.z).toBeGreaterThan(0);
    expect(trail.z).toBeLessThan(0);
    expect(trail.pivot).toBeGreaterThan(lead.pivot);
    const stationary = stanceFoot(true, 0, 0.9, 0);
    expect(stationary.x).toBeCloseTo(0);
    expect(stationary.y).toBe(0);
  });

  it('derives mirrored torso turns from remote punches without changing packet wrist reach', () => {
    const pose = (l: number, r: number) =>
      snapshotPose(
        {
          t: 'pose',
          seq: 0,
          ts: 0,
          w: [-0.14, 0, l, 0.14, 0, r],
          e: [0, 0, 0, 0, 0, 0],
          h: [0, 0],
          d: 0,
        },
        0.6,
      );
    const right = pose(0.22, 0.58);
    expect(right.right.wrist.z).toBeCloseTo(0.58);
    expect(right.twist).toBeGreaterThan(0.3);
    expect(pose(0.58, 0.22).twist).toBeCloseTo(-right.twist);
    expect(pose(0.22, 0.27).twist).toBe(0);
  });
});
