/**
 * Defensive posture recognition: guard (hands up near face), slip left/right (head lateral lean relative
 * to the hips or calibrated neutral) and duck (head drops). All with enter/exit hysteresis.
 */
import type { BodyFeatures } from './body';
import type { CalibrationProfile } from './calibration';
import { DEFAULT_PROFILE } from './calibration';
import type { DefenseKind, DefenseState } from './types';

export interface DefenseTuning {
  slipEnter: number;
  slipExit: number;
  duckEnter: number;
  duckExit: number;
  /** Guard: max wrist distance below the nose (shoulder widths). */
  guardLow: number;
  /** Guard: max wrist horizontal distance from the nose (shoulder widths). */
  guardWide: number;
  /** Extra margin to leave guard. */
  guardHyst: number;
}

export const DEFAULT_DEFENSE_TUNING: DefenseTuning = {
  slipEnter: 0.42,
  slipExit: 0.26,
  duckEnter: 0.4,
  duckExit: 0.24,
  guardLow: 0.85,
  guardWide: 0.95,
  guardHyst: 0.15,
};

export class DefenseDetector {
  state: DefenseState = { guard: false, bodyGuard: false, slip: 0, duck: false, headOffset: { x: 0, y: 0 } };
  constructor(
    public profile: CalibrationProfile = DEFAULT_PROFILE,
    public tuning: DefenseTuning = DEFAULT_DEFENSE_TUNING,
  ) {}

  reset(): void {
    this.state = { guard: false, bodyGuard: false, slip: 0, duck: false, headOffset: { x: 0, y: 0 } };
  }

  update(b: BodyFeatures): DefenseState {
    if (!b.valid) return this.state;
    const T = this.tuning;
    const P = this.profile;
    const Sn = Math.max(0.02, b.img.shoulderWidth);
    let ox: number;
    if (b.img.hipMid && P.neutralNoseRelHip)
      ox = (b.img.nose.x - b.img.hipMid.x - P.neutralNoseRelHip.x) / Sn;
    else ox = (b.img.nose.x - P.neutralNose.x) / Sn;
    const oy = (b.img.nose.y - P.neutralNose.y) / Sn;
    const st = this.state;
    st.headOffset = { x: ox, y: oy };

    if (st.slip === 0) {
      if (ox > T.slipEnter) st.slip = 1;
      else if (ox < -T.slipEnter) st.slip = -1;
    } else if (Math.abs(ox) < T.slipExit || Math.sign(ox) !== st.slip) st.slip = 0;

    if (!st.duck && oy > T.duckEnter) st.duck = true;
    else if (st.duck && oy < T.duckExit) st.duck = false;

    const hyst = st.guard ? T.guardHyst : 0;
    const nose = b.img.nose;
    const arms = [b.arms.left, b.arms.right];
    const bent = (a: BodyFeatures['arms']['left']) =>
      a.wristVisible && Math.min(a.extension, a.imageExtension) < 0.7 + hyst;
    const height = (a: BodyFeatures['arms']['left']) => (a.wristImg.y - nose.y) / Sn;
    const centered = (a: BodyFeatures['arms']['left']) =>
      Math.abs(a.wrist.x - b.head.x) / P.shoulderWidth < T.guardWide + hyst;
    st.guard = arms.every(
      (a) => bent(a) && centered(a) && height(a) < T.guardLow + hyst && height(a) > -0.9 - hyst,
    );
    const tuck = st.bodyGuard ? T.guardHyst : 0;
    st.bodyGuard =
      arms.every(
        (a) =>
          a.elbowVisible &&
          bent(a) &&
          centered(a) &&
          Math.abs(a.elbowImg.x - b.img.shoulderMid.x) / Sn < 0.8 + tuck &&
          (a.elbowImg.y - b.img.shoulderMid.y) / Sn > 0.26 - tuck,
      ) &&
      (st.guard ||
        arms.every(
          (a) =>
            height(a) > 0.75 - tuck &&
            height(a) < 1.35 + tuck &&
            (a.elbowImg.y - a.wristImg.y) / Sn > 0.3 - tuck * 0.5,
        ));
    return st;
  }

  /** Dominant defense for resolution purposes (slip/duck beat guard). */
  kind(): DefenseKind {
    return defenseKind(this.state);
  }
}

export function defenseKind(s: DefenseState): DefenseKind {
  if (s.duck) return 'duck';
  if (s.slip < 0) return 'slipLeft';
  if (s.slip > 0) return 'slipRight';
  if (s.guard) return s.bodyGuard ? 'guard' : 'highGuard';
  if (s.bodyGuard) return 'bodyGuard';
  return 'none';
}
