import { describe, expect, it } from 'vitest';
import {
  compression,
  DURATION,
  impact,
  pose,
  reel,
  record,
  type Beat,
  type Pair,
} from '../../src/comparison/exchange';

describe('ringside comparison', () => {
  it('records one reaction per strike even when contact is on an exact frame boundary', () => {
    const hits: Beat[] = [];
    const fighters = [0, 1].map(() => ({
      root: { traverse() {}, position: { set() {} } },
      armLength: 0.6,
      hit: (beat: Beat) => hits.push(beat),
      lookAt() {},
      update() {},
      snapshot() {},
      reset() {},
    })) as unknown as Pair;
    record(fighters);
    expect(hits).toEqual(reel);
  });
  it('fits complete exchanges and recoveries inside the loop', () => {
    expect(DURATION).toBe(15);
    for (const [i, beat] of reel.entries()) {
      expect(beat.at).toBeGreaterThan((reel[i - 1]?.at ?? 0) + 0.5);
      expect(beat.at).toBeLessThan(DURATION - 0.5);
      const guard = pose(beat.at - 0.5, beat.corner, 0.6, []);
      const contact = pose(beat.at, beat.corner, 0.6, reel);
      expect(contact[beat.hand].wrist.z).toBeGreaterThan(guard[beat.hand].wrist.z);
      expect(contact.lunge).toBeGreaterThan(0);
    }
  });
  it('compresses a glove at contact then recovers', () => {
    expect([-0.1, 0, 0.05, 0.12].map(compression)).toEqual([0, 1, expect.any(Number), 0]);
    expect(compression(0.05)).toBeGreaterThan(0);
    expect(compression(0.05)).toBeLessThan(1);
  });
  it('only prints a brief burst on clean heavy shots', () => {
    for (const beat of reel) {
      expect(impact(beat, beat.at - 0.01)).toBe(false);
      expect(impact(beat, beat.at + 0.05)).toBe(!beat.blocked && beat.type !== 'jab');
      expect(impact(beat, beat.at + 0.25)).toBe(false);
    }
  });
});
