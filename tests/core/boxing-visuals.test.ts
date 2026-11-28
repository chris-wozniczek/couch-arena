import { describe, expect, it } from 'vitest';
import { snapshotPose } from '../../src/render/animators';
import {
  HIPS_Y,
  LEFT_ANKLE,
  MOTION_CHANNELS,
  RIGHT_ANKLE,
  boxingReactionDuration,
  sampleBoxingMotion,
  sampleBoxingReaction,
} from '../../src/render/boxing-mocap';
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

  it('retargets the captured bounce and step lifts without copying root travel', () => {
    const pose = new Float32Array(MOTION_CHANNELS);
    sampleBoxingMotion('idle', 0.17, 0.9, pose);
    expect(pose[HIPS_Y]).toBeGreaterThan(0.035);
    sampleBoxingMotion('forward', 0.64, 0.9, pose);
    expect(pose[RIGHT_ANKLE + 1]).toBeGreaterThan(pose[LEFT_ANKLE + 1]!);
    const lift = pose[RIGHT_ANKLE + 1]!;
    sampleBoxingMotion('forward', 0.64, 0.45, pose);
    expect(pose[RIGHT_ANKLE + 1]).toBeCloseTo(lift * 0.5);
    sampleBoxingMotion('forward', 1, 0.9, pose);
    for (const ankle of [LEFT_ANKLE, RIGHT_ANKLE]) {
      expect(pose[ankle]).toBe(0);
      expect(pose[ankle + 2]).toBe(0);
    }
  });

  it('uses different captured spine shapes for a straight head hit and a body hit', () => {
    expect(sampleBoxingReaction('head', 0.2)).toBeLessThan(-0.25);
    expect(sampleBoxingReaction('body', 0.2)).toBeGreaterThan(0.25);
    for (const reaction of ['head', 'body'] as const) {
      expect(sampleBoxingReaction(reaction, 0)).toBe(0);
      expect(sampleBoxingReaction(reaction, boxingReactionDuration(reaction))).toBe(0);
    }
  });
});
