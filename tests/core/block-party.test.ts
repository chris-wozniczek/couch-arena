import { describe, expect, it } from 'vitest';
import { Bout } from '../../src/block-party/bout';

function start() {
  const bout = new Bout(42);
  expect(bout.punch('jab')).toBe(false);
  for (let i = 0; i < 40; i++) bout.tick(0.05);
  expect(bout.match.fighting).toBe(true);
  return bout;
}

describe('Block Party bout', () => {
  it('charges stamina on input, then resolves each strike once at contact', () => {
    const bout = start();
    expect(bout.punch('hook')).toBe(true);
    expect(bout.punch('jab')).toBe(false);
    expect(bout.player.stamina).toBeLessThan(100);
    bout.tick(0.2);
    expect(bout.cpu.health).toBe(100);
    expect(bout.tick(0.04)).toHaveLength(1);
    const health = bout.cpu.health;
    expect(health).toBeLessThan(100);
    bout.tick(0.4);
    expect(bout.cpu.health).toBe(health);
    expect(bout.punch('jab')).toBe(true);
  });

  it('reads guard at impact, not at windup, and disallows attacks while blocking', () => {
    const bout = start();
    for (let i = 0; i < 150 && !bout.warning; i++) bout.tick(0.05);
    expect(bout.warning).toBeTruthy();
    bout.guarding = true;
    expect(bout.punch('cross')).toBe(false);
    for (let i = 0; i < 20 && !bout.player.stats.blocked; i++) bout.tick(0.05);
    expect(bout.player.stats.blocked).toBe(1);
    expect(bout.cpu.stats.landed).toBe(0);
    bout.guarding = false;
    expect(bout.punch('jab')).toBe(true);
  });

  it.each([229, 230, 231])('scores an uppercut only before the bell with %i ms left', (left) => {
    const bout = start();
    bout.match.update(30_000 - left);
    bout.punch('uppercut');
    bout.tick(0.225);
    expect(bout.tick(0.008)).toHaveLength(left > 230 ? 1 : 0);
    expect(bout.match.phase).toBe('roundEnd');
    expect(bout.match.totals()).toEqual(left > 230 ? [10, 9] : [10, 10]);
  });

  it('ends on points at the bell or via stoppage, with no post-fight damage', () => {
    for (const stoppage of [true, false]) {
      const bout = start();
      if (stoppage) {
        bout.cpu.health = 0.1;
        bout.punch('uppercut');
      } else bout.guarding = true;
      for (let i = 0; i < 660; i++) bout.tick(0.05);
      expect(bout.match.phase).toBe('finished');
      expect(bout.match.method).toBe(stoppage ? 'TKO' : 'decision');
      expect(bout.match.winner).toBe(stoppage ? 0 : 1);
      expect(bout.punch('hook')).toBe(false);
      expect(bout.beats).toEqual([]);
      const result = bout.result();
      expect(result.winner).toBe(bout.match.winner);
      expect(result.scores).toEqual(bout.match.totals());
      const contact = result.exchange[0]!;
      expect(contact.corner).toBe(stoppage ? 0 : 1);
      expect(contact.atMs).toBeGreaterThan(0);
      expect(contact.blocked).toBe(true);
      if (stoppage) expect(contact.type).toBe('uppercut');
    }
  });
});
