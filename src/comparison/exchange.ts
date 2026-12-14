import { clamp, smoothstep } from '../core/math';
import { punchPath } from '../render/animators';
import { GUARD_POSE, type Boxer, type HitSpec } from '../render/boxer';

export const DURATION = 15;
const FPS = 60;
type Corner = 0 | 1;
export interface Beat extends HitSpec {
  at: number;
  corner: Corner;
}

export function strike(
  at: number,
  corner: Corner,
  type: Beat['type'],
  blocked = false,
  target: Beat['target'] = 'head',
): Beat {
  return {
    at,
    corner,
    type,
    blocked,
    target,
    hand: type === 'jab' || type === 'hook' ? 'left' : 'right',
    strength: type === 'jab' ? 0.32 : type === 'cross' ? 0.71 : 0.89,
    broadcast: true,
  };
}

export const reel = [
  strike(0.83, 0, 'jab', true),
  strike(1.4, 0, 'cross'),
  strike(2.7, 1, 'jab'),
  strike(3.28, 1, 'jab', true),
  strike(3.95, 1, 'hook', false, 'body'),
  strike(5.35, 0, 'hook'),
  strike(6.74, 1, 'cross', true),
  strike(7.6, 0, 'jab'),
  strike(8.22, 0, 'cross', true),
  strike(9.14, 1, 'uppercut'),
  strike(10.72, 1, 'jab', true),
  strike(11.49, 0, 'hook', false, 'body'),
  strike(12.89, 1, 'cross'),
  strike(14.05, 0, 'hook'),
];

export function compression(age: number) {
  return smoothstep(-0.045, 0, age) * (1 - smoothstep(0, 0.115, age));
}

export function impact(beat: Beat, t: number) {
  return !beat.blocked && beat.strength >= 0.7 && t >= beat.at && t < beat.at + 0.24;
}

export function pose(t: number, corner: Corner, reach: number, beats: Beat[]) {
  const p = GUARD_POSE();
  if (corner === 0) p.right.wrist.y -= 0.075;
  const phase = t * 4.7 + corner * 2;
  p.lean = 0.047 * Math.sin(phase);
  p.duck = 0.017 * (1 + Math.cos(phase * 1.7));
  p.twist = 0.072 * Math.sin(phase * 0.8);
  p.lunge = 0.014 * Math.sin(phase * 1.2);
  for (const beat of beats) {
    const age = t - beat.at;
    if (age < -0.46 || age > 0.39) continue;
    const weight = smoothstep(-0.46, -0.1, age) * (1 - smoothstep(0, 0.39, age));
    if (beat.corner !== corner) {
      if (corner === 0) p.duck += 0.075 * weight;
      if (beat.blocked) {
        for (const hand of [p.left, p.right]) {
          hand.wrist.y += weight * 0.086;
          hand.wrist.z += (0.155 - hand.wrist.z) * weight;
        }
      } else {
        p[beat.hand === 'left' ? 'right' : 'left'].wrist.y -= weight * 0.2;
        p.lean *= 1 - weight;
      }
      continue;
    }
    const arm = p[beat.hand];
    const load = weight * (1 - smoothstep(-0.17, -0.03, age));
    p.twist += (beat.hand === 'left' ? 1 : -1) * load * 0.21;
    p.duck += load * 0.045;
    const u = age < 0 ? 1 + age / (beat.type === 'jab' ? 0.16 : 0.22) : 1 + age / 0.31;
    if (u < 0 || u > 2) continue;
    const f = punchPath(beat.type, beat.hand, beat.target, u, arm.wrist, reach);
    const extension = smoothstep(0, 0.86, u) * (1 - smoothstep(1, 2, u));
    arm.wrist = f.wrist;
    // Volkov has a much higher shoulder line. Reyes steps in and punches up into his guard.
    const lift =
      corner === 0
        ? beat.type === 'hook'
          ? 0.06
          : 0
        : beat.type === 'uppercut'
          ? 0.265
          : beat.type === 'cross'
            ? 0.405
            : 0.34;
    arm.wrist.y += extension * (lift - (beat.target === 'body' ? 0.06 : 0));
    arm.wrist.x -= extension * (beat.type === 'jab' ? 0.075 : beat.type === 'hook' ? 0.055 : 0);
    if (beat.type === 'uppercut') {
      arm.wrist.z += extension * 0.12;
      arm.wrist.x -= extension * 0.076;
    }
    arm.pole = f.pole;
    arm.roll = f.roll;
    p.twist += f.twist;
    p.duck += f.dip;
    p.lunge += f.lunge;
    p[beat.hand === 'left' ? 'right' : 'left'].wrist.z -= 0.08 * extension;
  }
  return p;
}

export type Pair = [Boxer, Boxer];

export function advance(fighters: Pair, previous: number, t: number, beats: Beat[], guarding = false) {
  const orbit = 0.22 * Math.sin(t * 0.92);
  let range = 1.09 + 0.04 * Math.cos(t * 3);
  for (const beat of beats) {
    if (previous < beat.at && beat.at <= t) fighters[beat.corner === 0 ? 1 : 0].hit(beat);
    const close = beat.type === 'hook' || beat.type === 'uppercut' || beat.type === 'haymaker';
    const stepIn = beat.corner === 1 ? (beat.type === 'cross' ? 0.1 : 0.025) : 0;
    const gap =
      (close ? 0.775 : beat.type === 'jab' ? 0.92 : 0.982) -
      stepIn +
      (beat.blocked ? 0.16 : 0) +
      (beat.target === 'body' ? 0.07 : 0);
    const approach = smoothstep(-0.5, -0.04, t - beat.at) * (1 - smoothstep(0.04, 0.52, t - beat.at));
    range += (gap - range) * approach;
  }
  for (const corner of [0, 1] as const) {
    const z = range * (corner - 0.5);
    fighters[corner].root.position.set(
      0.22 * Math.sin(t * 1.1) + z * Math.sin(orbit),
      0,
      0.16 * Math.cos(t * 1.6) + z * Math.cos(orbit),
    );
  }
  for (const corner of [0, 1] as const) {
    const b = fighters[corner];
    b.lookAt(fighters[corner === 0 ? 1 : 0].root.position);
    b.pose = pose(t, corner, b.armLength, beats);
    if (corner === 0 && guarding) {
      for (const hand of [b.pose.left, b.pose.right]) {
        hand.wrist.y = 0.19;
        hand.wrist.z = 0.14;
      }
    }
    b.update(t - previous);
  }
}

// Solve the springs and IK once. Both prints, including backward seeks, use the same bones and expressions.
export function record(fighters: Pair) {
  const faces: number[][] = [];
  fighters.forEach((b) =>
    b.root.traverse((o) => {
      if ('morphTargetInfluences' in o && Array.isArray(o.morphTargetInfluences))
        faces.push(o.morphTargetInfluences);
    }),
  );
  const frames = Array.from({ length: DURATION * FPS + 1 }, (_, i) => {
    advance(fighters, (i - 1) / FPS, i / FPS, reel);
    return { bones: fighters.map((b) => b.snapshot()), faces: faces.map((weights) => weights.slice()) };
  });
  fighters.forEach((b) => b.reset());
  return (t: number) => {
    const cursor = clamp(t, 0, DURATION) * FPS;
    const a = frames[Math.floor(cursor)]!,
      b = frames[Math.ceil(cursor)]!;
    fighters.forEach((fighter, i) => fighter.applySnapshot(a.bones[i]!, b.bones[i]!, cursor % 1));
    faces.forEach((weights, i) => weights.forEach((_, j) => (weights[j] = a.faces[i]![j]!)));
  };
}
