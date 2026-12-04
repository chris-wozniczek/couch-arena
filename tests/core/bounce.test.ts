import { describe, expect, it } from 'vitest';
import type { Vector3 } from 'three/webgpu';
import { ArenaBounce } from '../../src/render/bounce';

const settle = (b: ArenaBounce, seconds: number, excitement = 0.3) => {
  for (let t = 0; t < seconds; t += 1 / 60) b.update(1 / 60, excitement);
};

const energy = (colors: Vector3[]) =>
  colors.reduce((sum, color) => sum + Math.abs(color.x) + Math.abs(color.y) + Math.abs(color.z), 0);

describe('ArenaBounce', () => {
  it('keeps the baked bounce neutral when idle', () => {
    const b = new ArenaBounce();
    expect(b.base.toArray()).toEqual([1, 1, 1]);
    expect(energy(b.ledColors)).toBe(0);
    expect(energy([b.flashColor])).toBe(0);
  });

  it('raises directional LED and flash terms on a hit', () => {
    const b = new ArenaBounce();
    b.hit(1);
    b.update(1 / 60, 0.9);
    expect(energy(b.ledColors)).toBeGreaterThan(0);
    expect(energy([b.flashColor])).toBeGreaterThan(0);
    expect(b.ledBrightness.every((brightness) => brightness > 1.5)).toBe(true);
    expect(b.flashDir.length()).toBeCloseTo(1, 6);
    expect(b.flashDir.y).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const a = new ArenaBounce();
    const b = new ArenaBounce();
    settle(a, 4, 0.8);
    settle(b, 4, 0.8);
    expect(a.ledBrightness).toEqual(b.ledBrightness);
    expect(a.ledColors.map((color) => color.toArray())).toEqual(b.ledColors.map((color) => color.toArray()));
    expect(a.flashColor.toArray()).toEqual(b.flashColor.toArray());
    expect(a.flashDir.toArray()).toEqual(b.flashDir.toArray());
  });
});
