import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { CROWD_COUNTS, Crowd, cpuRand, personGeometry } from '../../src/render/crowd';
import { parseCrowdBinary } from '../../src/render/crowd-assets';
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

  it('batches each band across sides and thins evenly when the tier drops', () => {
    const crowd = new Crowd(new THREE.Group(), stands, new THREE.UniformNode(0.3) as never);
    const meshes = crowd.group.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    expect(meshes).toHaveLength(3);
    const band = (i: number) => meshes.filter((m) => m.userData.crowdBand === i);
    const drawn = (i: number) => band(i).reduce((n, m) => n + m.geometry.instanceCount, 0);
    for (let i = 0; i < 3; i++) {
      const seats = new Set<string>();
      for (const mesh of band(i)) {
        expect(mesh.frustumCulled).toBe(true);
        const pos = mesh.geometry.getAttribute('iPos');
        const box = mesh.geometry.boundingBox!;
        for (let k = 0; k < pos.count; k++) {
          seats.add(`${pos.getX(k).toFixed(1)},${pos.getZ(k).toFixed(1)}`);
          expect(box.containsPoint(new THREE.Vector3(pos.getX(k), pos.getY(k) + 1.5, pos.getZ(k)))).toBe(
            true,
          );
        }
      }
      expect(seats.size).toBe(CROWD_COUNTS.high[i]);
      expect(drawn(i)).toBe(CROWD_COUNTS.high[i]);
    }
    crowd.setTier('low');
    expect([0, 1, 2].map(drawn)).toEqual([...CROWD_COUNTS.low]);
    for (let i = 0; i < 3; i++) {
      for (const mesh of band(i))
        expect(mesh.geometry.instanceCount).toBeGreaterThan(CROWD_COUNTS.low[i]! / 6);
    }
  });

  it('uses the actual row index when stand distances are nonuniform', () => {
    const nonuniformStands = {
      rows: 14,
      dist: (r: number) => 6.2 + r * 0.9 + (r === 1 ? 0.5 : 0),
      seat: (r: number) => -0.65 + r * 0.42,
    };
    const crowd = new Crowd(new THREE.Group(), nonuniformStands, new THREE.UniformNode(0.3) as never);
    const near = crowd.group.children.filter(
      (mesh) => mesh.userData.crowdBand === 0,
    ) as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    const heights = new Set(
      near.flatMap((mesh) => {
        const pos = mesh.geometry.getAttribute('iPos');
        return Array.from({ length: pos.count }, (_, i) => pos.getY(i).toFixed(2));
      }),
    );
    expect([...heights].sort()).toEqual(['-0.23', '-0.65', '0.19']);
  });

  it('mirrors the shader hash on the CPU (impostor cells cover every hair style)', () => {
    const h = Array.from({ length: 2000 }, (_, i) => cpuRand(i / 2000, 6));
    expect(Math.min(...h)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...h)).toBeLessThan(1);
    expect(h.filter((v) => v < 0.12).length).toBeGreaterThan(100);
    expect(h.filter((v) => v >= 0.85).length).toBeGreaterThan(150);
  });

  it('loads the rigged CC0 crowd archetypes and preserves per-tier seat budgets', () => {
    const raw = readFileSync(resolve('public/models/crowd.bin'));
    const archetypes = parseCrowdBinary(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    expect(archetypes.length).toBeGreaterThanOrEqual(5);
    expect(raw.byteLength).toBeLessThanOrEqual(350 * 1024);
    expect(readFileSync(resolve('public/models/crowd-atlas.webp')).byteLength).toBeGreaterThan(10_000);
    expect(readFileSync(resolve('public/models/crowd-normal.webp')).byteLength).toBeGreaterThan(5_000);
    for (const a of archetypes) {
      expect(a.face.size.every((v) => v > 0)).toBe(true);
      expect(a.lods[0].getAttribute('rig').count).toBe(a.lods[0].getAttribute('position').count);
      expect(a.lods[0].getAttribute('uv').count).toBe(a.lods[0].getAttribute('position').count);
      expect(a.lods[0].index!.count / 3).toBeLessThanOrEqual(1400);
      expect(a.lods[1].index!.count / 3).toBeLessThanOrEqual(550);
    }
    const crowd = new Crowd(new THREE.Group(), stands, new THREE.UniformNode(0.3) as never);
    crowd.useArchetypes(archetypes);
    crowd.addRingside(
      Array.from({ length: 25 }, (_, i) => ({
        x: i * 0.1,
        y: -0.4,
        z: 3.8,
        yaw: Math.PI,
        pose: (['seated', 'standing', 'crouch', 'camera'] as const)[i % 4]!,
      })),
    );
    let meshes = crowd.group.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    expect([0, 1, 2].map((i) => meshes.filter((m) => m.userData.crowdBand === i).length)).toEqual([
      archetypes.length,
      archetypes.length,
      1,
    ]);
    crowd.setTier('low');
    meshes = crowd.group.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    expect([0, 1, 2].map((i) => meshes.filter((m) => m.userData.crowdBand === i).length)).toEqual([
      archetypes.length,
      1,
      1,
    ]);
    expect(meshes.find((m) => m.userData.crowdBand === 1)!.geometry.index!.count / 3).toBe(2);
    const drawn = (i: number) =>
      meshes.filter((m) => m.userData.crowdBand === i).reduce((n, m) => n + m.geometry.instanceCount, 0);
    const ringside = () =>
      meshes.filter((m) => m.userData.ringside).reduce((n, m) => n + m.geometry.instanceCount, 0);
    expect([0, 1, 2].map(drawn)).toEqual([...CROWD_COUNTS.low]);
    expect(ringside()).toBe(24);
    crowd.setTier('high');
    meshes = crowd.group.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    expect([0, 1, 2].map((i) => meshes.filter((m) => m.userData.crowdBand === i).length)).toEqual([
      archetypes.length,
      archetypes.length,
      1,
    ]);
    expect(
      [0, 1, 2].map((i) =>
        meshes.filter((m) => m.userData.crowdBand === i).reduce((n, m) => n + m.geometry.instanceCount, 0),
      ),
    ).toEqual([...CROWD_COUNTS.high]);
    expect(ringside()).toBe(24);
  });
});
