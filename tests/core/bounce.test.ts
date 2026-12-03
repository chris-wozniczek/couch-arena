import { describe, expect, it } from 'vitest';
import { ArenaBounce } from '../../src/render/bounce';

const settle = (b: ArenaBounce, seconds: number, excitement = 0.3) => {
  for (let t = 0; t < seconds; t += 1 / 60) b.update(1 / 60, excitement);
};

describe('ArenaBounce', () => {
  it('stays close to the baked (white) bounce at rest', () => {
    const b = new ArenaBounce();
    settle(b, 5);
    for (const c of [b.tint.r, b.tint.g, b.tint.b]) expect(Math.abs(c - 1)).toBeLessThan(0.08);
    expect(b.led).toBeGreaterThan(0.8);
    expect(b.led).toBeLessThan(1.15);
  });

  it('brightens and warms on a hit, then decays back', () => {
    const b = new ArenaBounce();
    settle(b, 2);
    const rest = b.tint.r;
    b.hit(1);
    b.update(1 / 60, 0.9);
    expect(b.tint.r).toBeGreaterThan(rest + 0.2);
    expect(b.tint.r).toBeGreaterThan(b.tint.b);
    expect(b.led).toBeGreaterThan(1.5);
    settle(b, 3);
    expect(b.tint.r).toBeLessThan(rest + 0.1);
  });

  it('is deterministic', () => {
    const a = new ArenaBounce();
    const b = new ArenaBounce();
    settle(a, 4, 0.8);
    settle(b, 4, 0.8);
    expect(a.tint.toArray()).toEqual(b.tint.toArray());
  });
});
