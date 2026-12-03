import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ContactShadows, type ContactCaster } from '../../src/render/contact-shadows';

function caster(footY: number, pelvisY = 0.95): ContactCaster {
  return {
    root: new THREE.Object3D(),
    footWorld(side, ankle, ball) {
      const x = side === 'l' ? -0.15 : 0.15;
      ankle.set(x, footY + 0.08, 0);
      ball.set(x, footY + 0.03, 0.14);
    },
    pelvisWorld(out = new THREE.Vector3()) {
      return out.set(0, pelvisY, 0);
    },
  };
}

describe('contact shadows', () => {
  it('darkens under planted feet and fades as a foot lifts', () => {
    const cs = new ContactShadows(0);
    cs.casters = [caster(0)];
    cs.update();
    const planted = cs.shape[0]!.z;
    expect(planted).toBeGreaterThan(0.4);
    // Footprint points heel → toe (+z here).
    expect(cs.xform[0]!.w).toBeCloseTo(1);
    cs.casters = [caster(0.3)];
    cs.update();
    expect(cs.shape[0]!.z).toBe(0);
  });

  it('grows the body blob near the canvas and switches off for hidden fighters or zero strength', () => {
    const cs = new ContactShadows(0);
    const c = caster(0);
    cs.casters = [c];
    cs.update();
    const standing = cs.shape[2]!.clone();
    cs.casters = [caster(0, 0.3)];
    cs.update();
    expect(cs.shape[2]!.x).toBeGreaterThan(standing.x);
    expect(cs.shape[2]!.z).toBeGreaterThan(standing.z);
    c.root.visible = false;
    cs.casters = [c];
    cs.update();
    expect(cs.shape.every((s) => s.z === 0)).toBe(true);
    c.root.visible = true;
    cs.strength.value = 0;
    cs.update();
    expect(cs.shape.every((s) => s.z === 0)).toBe(true);
  });
});
