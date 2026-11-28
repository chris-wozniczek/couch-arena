import { MathUtils } from 'three/webgpu';
import clips from './boxing-mocap.json';

export type BoxingMotion = keyof typeof clips.footwork;
export type BoxingReaction = keyof typeof clips.reactions;

export const HIPS_Y = 0;
export const LEFT_ANKLE = 1;
export const RIGHT_ANKLE = 4;
export const MOTION_CHANNELS = 7;
export const IDLE_DURATION = clips.footwork.idle.duration;

export const boxingReactionDuration = (kind: BoxingReaction) => clips.reactions[kind].duration;

export function sampleBoxingMotion(
  motion: BoxingMotion,
  phase: number,
  legLength: number,
  out: Float32Array,
) {
  const clip = clips.footwork[motion].values;
  const t = MathUtils.clamp(phase, 0, 1) * (clip.length / MOTION_CHANNELS - 1);
  const frame = Math.floor(t);
  const a = frame * MOTION_CHANNELS;
  const b = Math.min(a + MOTION_CHANNELS, clip.length - MOTION_CHANNELS);
  const scale = legLength / 1000;
  for (let i = 0; i < MOTION_CHANNELS; i++) {
    out[i] = scale * MathUtils.lerp(clip[a + i]!, clip[b + i]!, t - frame);
  }
}

export function sampleBoxingReaction(kind: BoxingReaction, seconds: number) {
  const { duration, values } = clips.reactions[kind];
  const t = MathUtils.clamp(seconds / duration, 0, 1) * (values.length - 1);
  const a = Math.floor(t);
  return MathUtils.lerp(values[a]!, values[Math.min(a + 1, values.length - 1)]!, t - a) / 1000;
}
