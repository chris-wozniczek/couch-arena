import { describe, expect, it } from 'vitest';
import { Calibrator } from '../../src/core/calibration';
import { computeBodyFeatures } from '../../src/core/body';
import { LM } from '../../src/core/landmarks';
import { SyntheticBoxer } from '../../src/core/synthetic';
import { runScript } from './helpers';

describe('Calibrator', () => {
  it('measures arm length, shoulder width, stance, distance and punch speed', () => {
    const cal = new Calibrator(16 / 9);
    const punches: Array<['jab' | 'cross', number]> = [];
    for (let t = 5400; t < 9800; t += 700) punches.push([punches.length % 2 ? 'cross' : 'jab', t]);
    for (const b of runScript(punches, 10_500)) cal.push(b);
    expect(cal.done).toBe(true);
    const p = cal.result();
    expect(p.armLength).toBeGreaterThan(0.5);
    expect(p.armLength).toBeLessThan(0.66);
    expect(p.shoulderWidth).toBeCloseTo(0.37, 1);
    expect(p.stance).toBe('orthodox');
    expect(p.distance).toBeGreaterThan(1.4);
    expect(p.distance).toBeLessThan(2.5);
    expect(p.punchSpeed).toBeGreaterThan(1.8);
  });
  it('detects southpaw', () => {
    const cal = new Calibrator(16 / 9);
    for (const b of runScript([], 10_500, { stance: 'southpaw' })) cal.push(b);
    expect(cal.result().stance).toBe('southpaw');
  });

  it.each([0.6, 0.9, 1.2])('calibrates a cropped upper-body guard at %s m', (distance) => {
    const boxer = new SyntheticBoxer({ distance, hfov: 85 });
    const cal = new Calibrator(boxer.opts.aspect);
    const yOffset = 0.24 - boxer.pose(0).landmarks[LM.nose]!.y;
    for (let t = 0; t <= 10_500; t += 50) {
      const pose = boxer.pose(t);
      pose.landmarks.forEach((p, i) => {
        p.y += yOffset;
        if (i >= LM.leftHip) p.visibility = 0;
      });
      const frame = computeBodyFeatures(pose, t, boxer.opts.aspect);
      expect(frame.guardInFrame).toBe(true);
      expect(frame.img.hipMid).toBeNull();
      cal.push(frame);
    }
    expect(cal.done).toBe(true);
  });

  it('does not advance the guard step with a cropped hand or a missing pose', () => {
    const cal = new Calibrator(16 / 9);
    for (const b of runScript([], 2200)) cal.push(b);
    const before = cal.elapsed;
    for (const b of runScript([], 2000)) cal.push({ ...b, time: b.time + 2230, guardInFrame: false });
    cal.pause();
    cal.push({ ...runScript([], 0)[0]!, time: 10_000 });
    expect(cal.state.phase).toBe('guard');
    expect(cal.elapsed).toBe(before);
  });
});
