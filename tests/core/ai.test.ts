import { describe, expect, it } from 'vitest';
import { AI_PROFILES, OpponentAI } from '../../src/core/ai';
import { ArcadePunchPacing } from '../../src/core/arcadePunches';
import { COUNTER_WINDOW_MS, Fighter, resolvePunch } from '../../src/core/combat';
import { Match } from '../../src/core/match';
import type { DefenseKind, PunchEvent } from '../../src/core/types';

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
    expect(run('legend').punches.length).toBeGreaterThan(run('champion').punches.length);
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
  it('reduces repeated hard punches more than variety and restores power after a pause', () => {
    const pacing = new ArcadePunchPacing();
    const p: PunchEvent = { hand: 'left', type: 'haymaker', target: 'head', speed: 4, power: 1, time: 0 };
    const scales = Object.values(AI_PROFILES).map((profile) => profile.playerDamageScale / profile.toughness);
    expect(scales).toEqual([...scales].sort((a, b) => b - a));
    expect(new Set(scales).size).toBe(4);
    const base = AI_PROFILES.legend.playerDamageScale;
    expect(pacing.damageScale(base, p, 0)).toBe(base);
    const repeated = pacing.damageScale(base, { ...p, hand: 'right' }, 400);
    const varied = pacing.damageScale(base, { ...p, target: 'body' }, 800);
    expect(repeated).toBeLessThan(varied);
    expect(varied).toBeLessThan(base);
    expect(pacing.damageScale(base, p, 4000)).toBe(base);
  });

  it('beats a strong repetitive arcade offense across a set of seeded fights', () => {
    let blocks = 0;
    let evades = 0;
    let counters = 0;
    for (const seed of [9, 24, 42, 77, 91]) {
      const profile = AI_PROFILES.legend;
      const player = new Fighter('Player');
      const cpu = new Fighter('Legend');
      const match = new Match([player, cpu]);
      const ai = new OpponentAI(profile, seed);
      const pacing = new ArcadePunchPacing();
      let pending: { p: PunchEvent; defense: DefenseKind; stamina: number; scale: number } | null = null;
      ai.reset(0);
      for (let now = 25; now <= 320_000 && match.phase !== 'finished'; now += 25) {
        match.update(25);
        const playerDefense = now % 2400 < 250 ? 'highGuard' : 'none';
        player.tick(25, now, playerDefense !== 'none');
        cpu.tick(25, now, ai.guardUp);
        if (!match.fighting) {
          pending = null;
          continue;
        }
        if (now % 475 === 0) {
          const p: PunchEvent = {
            hand: now % 950 === 0 ? 'left' : 'right',
            type: now % 1900 === 0 ? 'cross' : 'haymaker',
            target: now % 3800 === 0 ? 'body' : 'head',
            speed: 5,
            power: 1.12,
            time: now,
          };
          pending = {
            p,
            stamina: player.throwPunch(p),
            defense: ai.reactToPunch(p, now, cpu),
            scale: pacing.damageScale(profile.playerDamageScale, p, now) / profile.toughness,
          };
        }
        if (pending && now >= pending.p.time + 90) {
          const { p, defense, stamina, scale } = pending;
          pending = null;
          const hit = resolvePunch(player, cpu, p, defense, stamina, now, scale);
          if (hit.result === 'landed') ai.onHit(now, hit.impact > 0.55);
          match.recordDamage(0, hit.damage);
        }
        if (!match.fighting) continue;
        const punch = ai.update({ now, self: cpu, playerDefense });
        if (!punch) continue;
        const hit = resolvePunch(
          cpu,
          player,
          punch,
          playerDefense,
          cpu.throwPunch(punch),
          now,
          profile.damageScale,
        );
        counters += Number(hit.counter);
        match.recordDamage(1, hit.damage);
      }
      expect(match.winner, `seed ${seed}`).toBe(1);
      blocks += cpu.stats.blocked;
      evades += cpu.stats.evaded;
    }
    expect(blocks).toBeGreaterThan(0);
    expect(evades).toBeGreaterThan(0);
    expect(counters).toBeGreaterThan(0);
  });
});
