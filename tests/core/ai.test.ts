import { describe, expect, it } from 'vitest';
import { AI_PROFILES, OpponentAI } from '../../src/core/ai';
import { COUNTER_WINDOW_MS, Fighter } from '../../src/core/combat';
import type { PunchEvent } from '../../src/core/types';

describe('OpponentAI', () => {
  it('moves in both directions and mixes targets while keeping difficulty tiers distinct', () => {
    const run = (profile: keyof typeof AI_PROFILES) => {
      const ai = new OpponentAI(AI_PROFILES[profile], 12);
      const self = new Fighter('CPU');
      const punches: PunchEvent[] = [];
      const steps = new Set<number>();
      ai.reset(0);
      for (let now = 0; now <= 90_000; now += 25) {
        const punch = ai.update({ now, self, playerDefense: 'highGuard' });
        if (punch) punches.push(punch);
        steps.add(Math.sign(ai.stepX));
      }
      return { punches, steps };
    };
    const normal = run('contender');
    expect([...normal.steps]).toEqual(expect.arrayContaining([-1, 1]));
    expect(normal.punches.map((p) => p.type)).toContain('haymaker');
    expect(normal.punches.map((p) => p.target)).toEqual(expect.arrayContaining(['head', 'body']));
    expect(normal.punches.length).toBeGreaterThan(run('rookie').punches.length);
    expect(run('champion').punches.length).toBeGreaterThan(normal.punches.length);
  });

  it('can duck a haymaker and counter before the whiff window closes', () => {
    const self = new Fighter('CPU');
    const seeds = Array.from({ length: 100 }, (_, i) => new OpponentAI(AI_PROFILES.contender, i + 20));
    const now = 1000;
    const opening = seeds.some((ai) => {
      ai.reset(now);
      const p: PunchEvent = { hand: 'left', type: 'haymaker', target: 'head', speed: 4, power: 1, time: now };
      if (ai.reactToPunch(p, now, self) !== 'duck') return false;
      for (let t = now; t < now + 90 + COUNTER_WINDOW_MS; t += 10) {
        if (ai.update({ now: t, self, playerDefense: 'none' })?.type === 'uppercut') return true;
      }
      return false;
    });
    expect(opening).toBe(true);
  });
});
