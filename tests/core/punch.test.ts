import { describe, expect, it } from 'vitest';
import { PunchDetector } from '../../src/core/punch';
import type { SynthAction } from '../../src/core/synthetic';
import type { PunchEvent } from '../../src/core/types';
import { runScript } from './helpers';

const detect = (actions: Array<[SynthAction, number]>, dur = 1500, opts = {}, fps = 30): PunchEvent[] => {
  const d = new PunchDetector();
  return runScript(actions, dur, opts, fps).flatMap((b) => d.update(b));
};

describe('PunchDetector', () => {
  it('stays silent while idling in guard', () => {
    expect(detect([], 4000)).toEqual([]);
  });

  it.each([
    ['jab', 'jab', 'left'],
    ['cross', 'cross', 'right'],
    ['leadHook', 'hook', 'left'],
    ['rearHook', 'hook', 'right'],
    ['leadUpper', 'uppercut', 'left'],
    ['rearUpper', 'uppercut', 'right'],
  ] as const)('classifies %s', (action, type, hand) => {
    const ev = detect([[action, 300]]);
    expect(ev.map((e) => [e.type, e.hand])).toEqual([[type, hand]]);
  });

  it('works at 60 fps and with landmark noise', () => {
    const ev = detect(
      [
        ['jab', 300],
        ['cross', 800],
        ['leadHook', 1400],
      ],
      2200,
      { noise: 0.004 },
      60,
    );
    expect(ev.map((e) => e.type)).toEqual(['jab', 'cross', 'hook']);
  });

  it('distinguishes a wide haymaker and a low body cross', () => {
    expect(
      detect([['leadHook', 300]], 1200, { hookWidth: 0.52 }).map(({ type, target }) => [type, target]),
    ).toEqual([['haymaker', 'head']]);
    expect(
      detect([['cross', 300]], 1200, { straightDrop: 0.27 }).map(({ type, target }) => [type, target]),
    ).toEqual([['cross', 'body']]);
  });

  it('mirrors hands for southpaw', () => {
    const d = new PunchDetector({ ...new PunchDetector().profile, stance: 'southpaw' });
    const ev = runScript([['jab', 300]], 1200, { stance: 'southpaw' }).flatMap((b) => d.update(b));
    expect(ev.map((e) => [e.type, e.hand])).toEqual([['jab', 'right']]);
  });

  it('fires once per punch in a fast combo', () => {
    const ev = detect(
      [
        ['jab', 200],
        ['jab', 540],
        ['cross', 880],
      ],
      1900,
    );
    expect(ev.map((e) => e.type)).toEqual(['jab', 'jab', 'cross']);
  });

  it('ignores defensive movement', () => {
    expect(
      detect(
        [
          ['slipLeft', 200],
          ['slipRight', 900],
          ['duck', 1600],
        ],
        2600,
      ),
    ).toEqual([]);
  });

  it('latency from motion start to recognition is short', () => {
    const ev = detect([['jab', 300]]);
    expect(ev[0]!.time - 300).toBeLessThan(200);
  });

  it.each([0.8, 1.2])(
    'recognizes close-range straights at %s m when world depth is attenuated',
    (distance) => {
      const detector = new PunchDetector();
      const frames = runScript(
        [
          ['jab', 300],
          ['cross', 900],
        ],
        1500,
        { distance, hfov: 100 },
      );
      const guard = frames[0]!;
      const events = frames.flatMap((b) => {
        const arms = { ...b.arms };
        for (const hand of ['left', 'right'] as const) {
          const f = b.arms[hand];
          const idle = guard.arms[hand];
          arms[hand] = {
            ...f,
            forward: idle.forward + 0.1 * (f.forward - idle.forward),
            wrist: {
              x: idle.wrist.x + 0.1 * (f.wrist.x - idle.wrist.x),
              y: idle.wrist.y + 0.1 * (f.wrist.y - idle.wrist.y),
              z: idle.wrist.z + 0.1 * (f.wrist.z - idle.wrist.z),
            },
          };
        }
        return detector.update({ ...b, arms });
      });
      expect(events.map((e) => e.type)).toEqual(['jab', 'cross']);
    },
  );

  it('does not count depth jumps across hidden wrist samples', () => {
    const detector = new PunchDetector();
    const events = runScript([], 2000).flatMap((b) => {
      const f = b.arms.left;
      return detector.update({
        ...b,
        arms: {
          ...b.arms,
          left: {
            ...f,
            wristVisible: b.time < 400 || b.time > 650,
            imageForward: f.imageForward + (b.time > 400 ? 0.7 : 0),
            imageExtension: b.time > 400 ? 0.95 : f.imageExtension,
          },
        },
      });
    });
    expect(events).toEqual([]);
  });
});
