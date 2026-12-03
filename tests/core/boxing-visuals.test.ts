import { describe, expect, it } from 'vitest';
import {
  Bone,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
} from 'three/webgpu';
import { defenseAccent, snapshotPose } from '../../src/render/animators';
import { addBoxingKit } from '../../src/render/boxer-kit';
import {
  HIPS_Y,
  LEFT_ANKLE,
  MOTION_CHANNELS,
  RIGHT_ANKLE,
  boxingReactionDuration,
  sampleBoxingMotion,
  sampleBoxingReaction,
} from '../../src/render/boxing-mocap';
import { AUTO_TIER, hasArenaPost, hasTemporalAA, renderPixelRatio, TIERS } from '../../src/render/engine';
import { stanceFoot } from '../../src/render/footwork';
import { gloveGeometry } from '../../src/render/gloves';

describe('boxing visual assets', () => {
  it('reserves GTAO and bloom for Medium and High', () => {
    expect(TIERS.filter(hasArenaPost)).toEqual(['high', 'medium']);
  });
  it('runs temporal AA only on Medium and High, keeping Low on single-pass SMAA', () => {
    expect(TIERS.filter(hasTemporalAA)).toEqual(['high', 'medium']);
  });
  it('shows the full dodge before contact on short and long defense windows', () => {
    for (const duration of [150, 185, 420]) {
      expect(defenseAccent(0, duration)).toBe(0);
      expect(defenseAccent(90, duration)).toBe(1);
      expect(defenseAccent(duration, duration)).toBe(0);
    }
  });
  it('bounds physical render pixels on a high-DPI display at every tier', () => {
    const width = 3840;
    const height = 2160;
    const pixels = TIERS.map((tier) => width * height * renderPixelRatio(tier, 2, width, height) ** 2);
    expect(pixels.map(Math.round)).toEqual([3_686_400, 2_073_600, 1_440_000, 518_400]);
    expect(renderPixelRatio(AUTO_TIER, 2, 1280, 720)).toBe(1);
  });
  it('shares a compact glove sculpt with distinct leather, wrap and seam groups', () => {
    const g = gloveGeometry();
    g.computeBoundingBox();
    expect(g.boundingBox!.max.z - g.boundingBox!.min.z).toBeCloseTo(0.25, 1);
    expect(g.boundingBox!.max.x - g.boundingBox!.min.x).toBeLessThan(0.15);
    expect(g.groups).toHaveLength(3);
    expect(g.index).not.toBeNull();
    expect(g).toBe(gloveGeometry());
  });

  it('fits independent trunk legs to the thigh joints with normalized weights', () => {
    const model = new Group();
    const bones: Record<string, Bone> = {};
    for (const [name, x, y, z] of [
      ['pelvis', 0, 1, 0],
      ['spine_01', 0, 1.05, 0],
      ['thigh_l', 0.1, 1, 0],
      ['thigh_r', -0.1, 1, 0],
      ['calf_l', 0.12, 0.52, 0],
      ['calf_r', -0.12, 0.52, 0],
      ['foot_l', 0.14, 0.09, 0],
      ['foot_r', -0.14, 0.09, 0],
      ['ball_l', 0.14, 0.01, 0.15],
      ['ball_r', -0.14, 0.01, 0.15],
    ] as const) {
      const bone = new Bone();
      bone.position.set(x, y, z);
      model.add(bone);
      bones[name] = bone;
    }
    const skin = new BufferGeometry();
    skin.setIndex([0, 2, 1, 1, 2, 3, 4, 6, 5, 5, 6, 7]);
    skin.setAttribute(
      'position',
      new Float32BufferAttribute(
        [
          0.04, 0.6, 0.08, 0.18, 0.6, 0.08, 0.04, 1.18, 0.08, 0.18, 1.18, 0.08, -0.18, 0.6, 0.08, -0.04, 0.6,
          0.08, -0.18, 1.18, 0.08, -0.04, 1.18, 0.08,
        ],
        3,
      ),
    );
    skin.setAttribute(
      'normal',
      new Float32BufferAttribute(Array.from({ length: 8 }, () => [0, 0, 1]).flat(), 3),
    );
    skin.setAttribute(
      'skinIndex',
      new Uint16BufferAttribute(Array.from({ length: 8 }, (_, i) => [0, 0, i < 4 ? 2 : 3, 0]).flat(), 4),
    );
    skin.setAttribute(
      'skinWeight',
      new Float32BufferAttribute(Array.from({ length: 8 }, () => [0, 0, 1, 0]).flat(), 4),
    );
    const body = new SkinnedMesh(skin);
    model.add(body);
    model.updateMatrixWorld(true);
    body.bind(new Skeleton(Object.values(bones)));
    addBoxingKit(model, bones, 0xa91e37, body);
    const trunks = model.getObjectByName('Boxing trunks') as SkinnedMesh;
    expect(trunks.isSkinnedMesh).toBe(true);
    expect(trunks.skeleton).toBe(body.skeleton);
    const pos = trunks.geometry.getAttribute('position');
    const weight = trunks.geometry.getAttribute('skinWeight');
    const joint = trunks.geometry.getAttribute('skinIndex');
    const hems = new Set<number>();
    for (let i = 0; i < pos.count; i++) {
      expect(weight.getX(i) + weight.getY(i) + weight.getZ(i)).toBeCloseTo(1, 5);
      expect(pos.getY(i)).toBeGreaterThan(0.72);
      expect(pos.getZ(i) - 0.08).toBeGreaterThan(0);
      expect(pos.getZ(i) - 0.08).toBeLessThan(0.032);
      if (pos.getY(i) < 0.75) {
        expect(weight.getX(i)).toBe(1);
        hems.add(joint.getX(i));
      }
    }
    expect([...hems]).toEqual([2, 3]);
    bones['thigh_l']!.rotateX(-1);
    bones['thigh_r']!.rotateX(0.6);
    model.updateMatrixWorld(true);
    const p = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      const bone = bones[joint.getX(i) === 2 ? 'thigh_l' : 'thigh_r']!;
      const bodyPlane = new Vector3(pos.getX(i), pos.getY(i), 0.08)
        .sub(bone.position)
        .applyQuaternion(bone.quaternion)
        .add(bone.position);
      const normal = new Vector3(0, 0, 1).applyQuaternion(bone.quaternion);
      expect(trunks.getVertexPosition(i, p).sub(bodyPlane).dot(normal)).toBeGreaterThan(0);
    }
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
