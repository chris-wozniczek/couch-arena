import { MathUtils } from 'three/webgpu';

export function stanceFoot(lead: boolean, lateral: number, phase: number, turn: number) {
  const travel = MathUtils.clamp(lateral, -1, 1);
  const beat = (phase + (lead ? 0 : 0.5)) % 1;
  const swing = Math.max(0, (beat - 0.58) / 0.42);
  const ease = swing * swing * (3 - 2 * swing);
  const slide = beat < 0.58 ? 1 - (2 * beat) / 0.58 : 2 * ease - 1;
  return {
    x: travel * slide * 0.12,
    y: Math.abs(travel) * Math.sin(swing * Math.PI) * 0.08,
    z: lead ? 0.15 : -0.17,
    pivot: MathUtils.clamp(turn, -0.6, 0.6) * (lead ? 0.24 : 0.65),
  };
}
