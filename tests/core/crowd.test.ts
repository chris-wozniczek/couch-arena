import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { CROWD_COUNTS, Crowd, cpuRand, personGeometry } from '../../src/render/crowd';
import { TIERS } from '../../src/render/engine';

const stands = { rows: 14, dist: (r: number) => 6.2 + r * 0.9, seat: (r: number) => -0.65 + r * 0.42 };

describe('arena crowd', () => {
  it('keeps every tier bounded and Low the cheapest', () => {
    const tris = (fine: boolean) => personGeometry(fine).index!.count / 3;
    const cost = (t: (typeof TIERS)[number]) => {
      const [near, mid, far] = CROWD_COUNTS[t];
      return near * tris(true) + mid * tris(false) + far * 2;
    };
    for (const t of TIERS) expect(cost(t)).toBeLessThan(800_000);
    expect(cost('low')).toBeLessThan(350_000);
    expect(cost('low')).toBeLessThan(cost('medium'));
    expect(cost('medium')).toBeLessThan(cost('high'));
  });

  it('tags every vertex with a body part and limb for the vertex-shader rig', () => {
    const g = personGeometry(false);
    const n = g.getAttribute('position').count;
    expect(g.getAttribute('part').count).toBe(n);
    expect(g.getAttribute('limb').count).toBe(n);
    const limbs = new Set(
      Array.from(g.getAttribute('limb').array as Float32Array).filter((_, i) => i % 2 === 0),
    );
    expect([...limbs].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('fills distinct seats and thins evenly when the tier drops', () => {
    const crowd = new Crowd(new THREE.Group(), stands, new THREE.UniformNode(0.3) as never);
    const bands = crowd.group.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    expect(bands).toHaveLength(3);
    for (const [i, mesh] of bands.entries()) {
      const pos = mesh.geometry.getAttribute('iPos');
      const seats = new Set<string>();
      for (let k = 0; k < pos.count; k++) seats.add(`${pos.getX(k).toFixed(1)},${pos.getZ(k).toFixed(1)}`);
      expect(seats.size).toBe(pos.count);
      expect(pos.count).toBe(CROWD_COUNTS.high[i]);
      expect(pos.count).toBeGreaterThan(CROWD_COUNTS.low[i]!);
    }
    crowd.setTier('low');
    expect(bands.map((b) => b.geometry.instanceCount)).toEqual([...CROWD_COUNTS.low]);
  });

  it('mirrors the shader hash on the CPU (impostor cells cover every hair style)', () => {
    const h = Array.from({ length: 2000 }, (_, i) => cpuRand(i / 2000, 6));
    expect(Math.min(...h)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...h)).toBeLessThan(1);
    expect(h.filter((v) => v < 0.12).length).toBeGreaterThan(100);
    expect(h.filter((v) => v >= 0.85).length).toBeGreaterThan(150);
  });
});
