import { describe, expect, it } from 'vitest';
import { cameraError, guardReady } from '../../src/block-party-frontend/readiness';
import type { TrackerUpdate } from '../../src/game/playerTracker';

function update(valid: boolean, guardInFrame: boolean, guard: boolean): TrackerUpdate {
  return { features: { valid, guardInFrame }, defense: { guard } } as TrackerUpdate;
}

describe('Block Party camera readiness', () => {
  it('requires a valid body, both hands in frame and an actual detected guard', () => {
    expect(guardReady(update(true, true, true))).toBe(true);
    expect(guardReady(update(false, true, true))).toBe(false);
    expect(guardReady(update(true, false, true))).toBe(false);
    expect(guardReady(update(true, true, false))).toBe(false);
    expect(guardReady({ features: null, defense: { guard: true } } as TrackerUpdate)).toBe(false);
  });

  it('gives actionable permission, missing-device, busy-device and tracking errors', () => {
    expect(cameraError(new DOMException('', 'NotAllowedError'))).toContain('Allow camera access');
    expect(cameraError(new DOMException('', 'NotFoundError'))).toContain('No camera found');
    expect(cameraError(new DOMException('', 'NotReadableError'))).toContain('Camera is busy');
    expect(cameraError(new Error('worker failed'))).toContain('keyboard');
  });
});
