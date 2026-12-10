/**
 * Arena crowd: seated, articulated low-poly people drawn as GPU-instanced geometry in three bands.
 * Near and middle rows are real 3D bodies (two LODs of the same rig) posed per instance in the vertex
 * shader: idle fidgets, clapping when the bout heats up, and standing up with arms raised or a fist
 * pump on big hits, rippling outwards from the ring. Back rows are camera-facing impostors baked at
 * load from the same rig (four builds × seated/cheering), tinted per instance from baked masks.
 * Clothing, skin, hair style and build all vary from a per-instance seed.
 */
import * as THREE from 'three/webgpu';
import {
  Fn,
  attribute,
  cos,
  float,
  floor,
  hash,
  int,
  mix,
  normalLocal,
  normalMap,
  normalWorld,
  positionWorld,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CrowdArchetype, CrowdPivots } from './crowd-assets';
import type { QualityTier } from './engine';

type V3 = THREE.Node<'vec3'>;
type F = THREE.Node<'float'>;

/** Visible people per band (near 3D, middle 3D, back-row impostors) for each tier. */
export const CROWD_COUNTS: Record<QualityTier, readonly [number, number, number]> = {
  low: [90, 340, 800],
  medium: [170, 520, 1020],
  high: [240, 660, 1220],
  ultra: [240, 660, 1220],
};

/** Seating layout shared with the arena's stepped banks. */
export interface Stands {
  rows: number;
  /** Bank distance from the ring centre for row r. */
  dist(r: number): number;
  /** Seat height (world y) for row r. */
  seat(r: number): number;
  /** Slots occupied by arena structures. */
  blocksSlot?(x: number, y: number, z: number): boolean;
  /** Extra candidates to keep the requested crowd count after blocked slots are removed. */
  extraSlots?: number;
}

const BANDS: readonly (readonly [number, number])[] = [
  [0, 3],
  [3, 8],
  [8, 14],
];

// Part ids written into the `part` attribute (and `rig.x` for loaded CC0 archetypes).
const SHIRT = 0;
const SKIN = 1;
const PANTS = 2;
const HAIR = 3;
const SHOES = 4;
const LONG_HAIR = 5;
const BRIM = 6;
const FOREARM = 7;
// Archetype-specific parts (in `crowd.bin`, replacing procedural hair/brim/forearm slots).
const EYES = 5;
const ACCENT = 6;
const IRIS = 8;
const PUPIL = 9;
const TIE = 10;
const SUIT_ARCHETYPE_INDEX = 2;

// Rig pivots (rest pose: arms and legs hanging straight down, origin on the seat, facing +z).
const SHOULDER = [0.215, 0.6] as const;
const ELBOW_Y = 0.34;
const HIP = [0.09, 0.08] as const;
const KNEE_Y = -0.36;

const ATLAS_COLS = 4;
const CELL_W = 0.9;
const CELL_H = 2.2;
const CELL_Y0 = -0.55;

export type RingsidePose = 'seated' | 'standing' | 'crouch' | 'camera' | 'referee';

export interface RingsidePerson {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pose: RingsidePose;
  archetype?: 'suit';
  role?: 'referee';
  scale?: number;
  height?: number;
}

function tag(g: THREE.BufferGeometry, part: number, limb = 0, seg = 0): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  g.setAttribute('part', new THREE.Float32BufferAttribute(new Float32Array(n).fill(part), 1));
  const l = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    l[i * 2] = limb;
    l[i * 2 + 1] = seg;
  }
  g.setAttribute('limb', new THREE.Float32BufferAttribute(l, 2));
  return g;
}

/** A capsule from `a` straight down to `b` (same x/z). */
function bone(x: number, top: number, bottom: number, r: number, cap: number, radial: number) {
  return new THREE.CapsuleGeometry(r, Math.max(0.01, top - bottom - 2 * r), cap, radial).translate(
    x,
    (top + bottom) / 2,
    0,
  );
}

/** One person in the rest pose; `fine` adds face detail and rounder limbs for the front rows. */
export function personGeometry(fine: boolean): THREE.BufferGeometry {
  const cap = fine ? 2 : 1;
  const radial = fine ? 8 : 5;
  const parts: THREE.BufferGeometry[] = [];
  const head = (r: number) => new THREE.SphereGeometry(r, fine ? 10 : 6, fine ? 7 : 4);

  parts.push(
    tag(new THREE.CapsuleGeometry(0.17, 0.27, cap, radial).scale(1, 1, 0.62).translate(0, 0.42, 0), SHIRT),
  );
  parts.push(
    tag(
      new THREE.CapsuleGeometry(0.125, 0.12, cap, radial)
        .rotateZ(Math.PI / 2)
        .scale(1, 0.85, 0.85)
        .translate(0, 0.12, 0),
      PANTS,
    ),
  );
  parts.push(tag(new THREE.CylinderGeometry(0.048, 0.055, 0.09, radial).translate(0, 0.69, 0.005), SKIN));
  parts.push(tag(head(0.105).scale(0.86, 1.16, 0.95).translate(0, 0.8, 0.012), SKIN));
  // Hair cap / beanie crown: upper part of a slightly larger sphere.
  parts.push(
    tag(
      new THREE.SphereGeometry(0.112, fine ? 10 : 6, fine ? 4 : 2, 0, Math.PI * 2, 0, Math.PI * 0.52)
        .scale(0.88, 1.12, 0.98)
        .translate(0, 0.813, 0.004),
      HAIR,
    ),
  );
  parts.push(tag(bone(0, 0.85, 0.66, 0.085, cap, radial).scale(1, 1, 0.6).translate(0, 0, -0.05), LONG_HAIR));
  parts.push(
    tag(
      new THREE.CylinderGeometry(0.085, 0.085, 0.012, radial).scale(1, 1, 1.15).translate(0, 0.87, 0.075),
      BRIM,
    ),
  );
  if (fine) {
    parts.push(tag(new THREE.SphereGeometry(0.022, 6, 4).scale(0.7, 1.1, 1).translate(0, 0.79, 0.11), SKIN));
    for (const s of [-1, 1]) {
      parts.push(
        tag(new THREE.SphereGeometry(0.024, 6, 4).scale(0.5, 1, 0.8).translate(s * 0.09, 0.8, 0), SKIN),
      );
    }
  }
  for (const s of [-1, 1]) {
    const arm = s < 0 ? 1 : 2;
    const x = s * SHOULDER[0];
    parts.push(tag(bone(x, SHOULDER[1] + 0.03, ELBOW_Y - 0.02, 0.052, cap, radial), SHIRT, arm, 0));
    parts.push(tag(bone(x, ELBOW_Y + 0.02, 0.12, 0.043, cap, radial), FOREARM, arm, 1));
    parts.push(tag(head(0.045).scale(0.8, 1.1, 1).translate(x, 0.085, 0.005), SKIN, arm, 1));
    const leg = s < 0 ? 3 : 4;
    const lx = s * HIP[0];
    parts.push(tag(bone(lx, HIP[1] + 0.04, KNEE_Y - 0.03, 0.078, cap, radial), PANTS, leg, 0));
    parts.push(tag(bone(lx, KNEE_Y + 0.03, -0.78, 0.058, cap, radial), PANTS, leg, 1));
    parts.push(tag(new THREE.BoxGeometry(0.1, 0.07, 0.24).translate(lx, -0.8, 0.05), SHOES, leg, 1));
  }
  for (const p of parts) {
    p.deleteAttribute('uv');
    if (p.index === null) p.setIndex([...Array(p.getAttribute('position').count).keys()]);
  }
  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return merged;
}

const rotX = (v: V3, a: F): V3 =>
  vec3(v.x, v.y.mul(cos(a)).add(v.z.mul(sin(a))), v.z.mul(cos(a)).sub(v.y.mul(sin(a))));
/** Abduction: tilts a hanging limb outwards (side = ±1). */
const rotZ = (v: V3, a: F, side: F): V3 =>
  vec3(v.x.mul(cos(a)).sub(v.y.mul(sin(a)).mul(side)), v.y.mul(cos(a)).add(v.x.mul(sin(a)).mul(side)), v.z);
const rotY = (v: V3, a: F): V3 =>
  vec3(v.x.mul(cos(a)).add(v.z.mul(sin(a))), v.y, v.z.mul(cos(a)).sub(v.x.mul(sin(a))));

const isPart = (part: F, k: number): F => step(k - 0.5, part).mul(step(part, k + 0.5));
const rand = (seed: F, k: number): F => hash(seed.mul(7919).add(k));

/** CPU mirror of TSL `hash` (PCG) composed as in `rand`. */
export function cpuRand(seed: number, k: number): number {
  const x = Math.fround(Math.fround(seed * 7919) + k) >>> 0;
  const state = (Math.imul(x, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return (((word >>> 22) ^ word) >>> 0) / 2 ** 32;
}
const pick = (colors: readonly number[], h: F): V3 =>
  uniformArray(colors.map((c) => new THREE.Color(c))).element(
    int(h.mul(colors.length).min(colors.length - 1)),
  ) as unknown as V3;

/** Limb angles (radians) for one frame of one person. */
interface Pose {
  /** Upper-arm swing forward/up, left and right. */
  armL: F;
  armR: F;
  /** Elbow bend. */
  elbowL: F;
  elbowR: F;
  /** Abduction (outwards +, inwards −). */
  spread: F;
  /** 0 seated … 1 standing. */
  stand: F;
  lean: F;
  bob: F;
}

interface CrowdBand {
  parts: Array<{ mesh: THREE.Mesh; geometry: THREE.InstancedBufferGeometry; ranks: number[] }>;
}

export class Crowd {
  /** Seconds, advanced by `update` (shader animation clock; deterministic with the game loop). */
  readonly clock = uniform(0);
  /** Lit crowd materials (the arena points them at a lights list without the ring's probe grid). */
  readonly materials: THREE.NodeMaterial[] = [];
  private readonly hitAt = uniform(-100);
  private readonly hitStrength = uniform(0);
  /** Per band, one mesh per archetype with all stand sides instanced together. */
  private readonly bands: CrowdBand[] = [];
  private readonly ringsideParts: CrowdBand['parts'] = [];
  private readonly refereeParts: CrowdBand['parts'] = [];
  private refereeVisible = true;
  private refereeBowtie?: THREE.Mesh;
  private readonly bandSlots: number[][][];
  private archetypes: CrowdArchetype[] | null = null;
  private tier: QualityTier = 'high';
  private atlas: THREE.RenderTarget | null = null;
  private readonly atlasNode = texture(new THREE.Texture());
  private readonly farMaterial: THREE.NodeMaterial;

  constructor(
    readonly group: THREE.Group,
    private readonly stands: Stands,
    private readonly excitement: THREE.UniformNode<'float', number>,
  ) {
    this.bandSlots = BANDS.map(([from, to], i) => this.slots(from, to, CROWD_COUNTS.high[i]!));
    const max = CROWD_COUNTS.high;
    this.addBand(personGeometry(true), this.bandSlots[0]!, max[0], this.bodyMaterial());
    this.addBand(personGeometry(false), this.bandSlots[1]!, max[1], this.bodyMaterial());
    const quad = new THREE.PlaneGeometry(CELL_W, CELL_H).translate(0, CELL_Y0 + CELL_H / 2, 0);
    this.farMaterial = this.impostorMaterial();
    this.addBand(quad, this.bandSlots[2]!, max[2], this.farMaterial);
    this.setBandVisible(2, false);
  }

  /**
   * Replaces the procedural fallback bands (near & mid 3D crowd) with rigged CC0 human archetypes.
   * Call before `setTier`, `bakeImpostors` and `bakeBounceLight`.
   */
  useArchetypes(archetypes: CrowdArchetype[], tier: QualityTier = this.tier): void {
    if (!archetypes.length) return;
    this.archetypes = archetypes;
    this.tier = tier;
    const max = CROWD_COUNTS.high;
    for (let b = 0; b < 2; b++) {
      const old = this.bands[b]!;
      for (const part of old.parts) {
        this.group.remove(part.mesh);
        part.geometry.dispose();
        const mat = part.mesh.material as THREE.NodeMaterial;
        if (mat !== this.farMaterial) {
          const idx = this.materials.indexOf(mat);
          if (idx >= 0) this.materials.splice(idx, 1);
        }
      }
      old.parts.length = 0;
      const slots = this.bandSlots[b]!;
      const n = Math.min(max[b]!, slots.length);
      if (b === 1 && tier === 'low') {
        const quad = new THREE.PlaneGeometry(CELL_W, CELL_H).translate(0, CELL_Y0 + CELL_H / 2, 0);
        const sides = [{ ranks: Array.from({ length: n }, (_, i) => i), slots: slots.slice(0, n) }];
        this.populateBandParts(old, b, quad, sides, this.farMaterial);
        continue;
      }
      for (let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const mat = this.archetypeMaterial(arch, false, undefined, false, b === 0);
        this.materials.push(mat);
        const sides: Array<{ ranks: number[]; slots: number[][] }> = Array.from({ length: 4 }, () => ({
          ranks: [],
          slots: [],
        }));
        for (let i = a; i < n; i += archetypes.length) {
          const [x, , z] = slots[i]!;
          const side = Math.abs(z!) >= Math.abs(x!) ? (z! > 0 ? 0 : 2) : x! > 0 ? 1 : 3;
          sides[side]!.ranks.push(i);
          sides[side]!.slots.push(slots[i]!);
        }
        this.populateBandParts(old, b, arch.lods[b]!, sides, mat);
      }
    }
  }

  addRingside(people: RingsidePerson[]): void {
    if (!this.archetypes?.length || !people.length || this.ringsideParts.length) return;
    const groups = new Map<
      string,
      {
        archetype: CrowdArchetype;
        pose: RingsidePose;
        referee: boolean;
        sides: Array<{ ranks: number[]; slots: number[][] }>;
      }
    >();
    for (const [index, person] of people.slice(0, 24).entries()) {
      const archetypeIndex =
        person.archetype === 'suit' && this.archetypes.length > SUIT_ARCHETYPE_INDEX
          ? SUIT_ARCHETYPE_INDEX
          : index % this.archetypes.length;
      const archetype = this.archetypes[archetypeIndex]!;
      const referee = person.role === 'referee';
      if (referee) {
        this.refereeBowtie ??= this.createRefereeBowtie();
        this.group.add(this.refereeBowtie);
        this.refereeBowtie.visible = this.refereeVisible;
        this.positionRefereeBowtie(new THREE.Vector3(person.x, person.y, person.z), person.yaw);
      }
      const key = `${archetypeIndex}:${person.pose}:${referee ? 'referee' : ''}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          archetype,
          pose: person.pose,
          referee,
          sides: Array.from({ length: 4 }, () => ({ ranks: [], slots: [] })),
        };
        groups.set(key, group);
      }
      const side = Math.abs(person.z) >= Math.abs(person.x) ? (person.z > 0 ? 0 : 2) : person.x > 0 ? 1 : 3;
      const seed = ((index * 37 + archetypeIndex * 17) % 97) / 97;
      group.sides[side]!.ranks.push(index);
      group.sides[side]!.slots.push([
        person.x,
        person.y,
        person.z,
        person.yaw,
        person.scale ?? 0.94 + (index % 3) * 0.03,
        person.height ?? 0.96 + (index % 4) * 0.025,
        seed,
        0,
      ]);
    }
    for (const group of groups.values()) {
      const material = this.archetypeMaterial(group.archetype, false, group.pose, group.referee);
      this.materials.push(material);
      const band: CrowdBand = { parts: [] };
      this.populateBandParts(band, -1, group.archetype.lods[0], group.sides, material);
      for (const part of band.parts) {
        part.mesh.userData.ringside = true;
        part.mesh.userData.ringsidePose = group.pose;
        part.mesh.castShadow = group.pose === 'standing' || group.referee;
        this.ringsideParts.push(part);
        if (group.referee) {
          part.mesh.userData.referee = true;
          part.mesh.frustumCulled = false;
          part.mesh.visible = this.refereeVisible;
          this.refereeParts.push(part);
        }
      }
    }
  }

  setRefereeVisible(visible: boolean): void {
    this.refereeVisible = visible;
    for (const part of this.refereeParts) part.mesh.visible = visible;
    if (this.refereeBowtie) this.refereeBowtie.visible = visible;
  }

  updateRefereeTransform(position: THREE.Vector3, yaw: number): void {
    for (const part of this.refereeParts) {
      const iPos = part.geometry.getAttribute('iPos') as THREE.InstancedBufferAttribute;
      iPos.setXYZW(0, position.x, position.y, position.z, yaw);
      iPos.needsUpdate = true;
    }
    this.positionRefereeBowtie(position, yaw);
  }

  private createRefereeBowtie(): THREE.Mesh {
    const shape = new THREE.Shape();
    shape.moveTo(-0.06, 0.022);
    shape.lineTo(-0.014, 0.009);
    shape.lineTo(0, 0.012);
    shape.lineTo(0.014, 0.009);
    shape.lineTo(0.06, 0.022);
    shape.lineTo(0.052, 0);
    shape.lineTo(0.06, -0.022);
    shape.lineTo(0.014, -0.009);
    shape.lineTo(0, -0.012);
    shape.lineTo(-0.014, -0.009);
    shape.lineTo(-0.06, -0.022);
    shape.lineTo(-0.052, 0);
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.008,
      bevelEnabled: true,
      bevelSegments: 1,
      bevelSize: 0.001,
      bevelThickness: 0.001,
      steps: 1,
    });
    geometry.translate(0, 0, -0.004);
    const material = new THREE.MeshStandardMaterial({
      color: 0x101116,
      roughness: 0.86,
      side: THREE.DoubleSide,
    });
    const bowtie = new THREE.Mesh(geometry, material);
    bowtie.castShadow = true;
    bowtie.receiveShadow = true;
    bowtie.frustumCulled = false;
    return bowtie;
  }

  private positionRefereeBowtie(position: THREE.Vector3, yaw: number): void {
    if (!this.refereeBowtie) return;
    this.refereeBowtie.position.set(
      position.x + Math.sin(yaw) * 0.13,
      position.y + 1,
      position.z + Math.cos(yaw) * 0.13,
    );
    this.refereeBowtie.rotation.y = yaw;
  }

  /** Seats are spread evenly along each row so every tier covers the same footprint. */
  private slots(from: number, to: number, count: number): number[][] {
    let s = 7 + from;
    const rng = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    const out: number[][] = [];
    const candidateCount = count + (this.stands.extraSlots ?? 0);
    const groups: Array<{ row: number; distance: number; side: number; seats: number; remainder: number }> =
      [];
    for (let r = from; r < to; r++) {
      const d = this.stands.dist(r);
      for (let side = 0; side < 4; side++) groups.push({ row: r, distance: d, side, seats: 0, remainder: 0 });
    }
    const totalLength = groups.reduce((sum, group) => sum + 2 * group.distance - 0.7, 0);
    let allocated = 0;
    for (const group of groups) {
      const exact = (candidateCount * (2 * group.distance - 0.7)) / totalLength;
      group.seats = Math.floor(exact);
      group.remainder = exact - group.seats;
      allocated += group.seats;
    }
    groups.sort((a, b) => b.remainder - a.remainder);
    for (let i = 0; i < candidateCount - allocated; i++) groups[i]!.seats++;
    for (const group of groups) {
      const { row, distance: d, side, seats } = group;
      const a = (side * Math.PI) / 2;
      const spacing = (2 * d - 0.7) / seats;
      for (let i = 0; i < seats; i++) {
        const along = -d + 0.35 + (i + 0.5) * spacing;
        const x = Math.sin(a) * d + Math.cos(a) * along;
        const z = Math.cos(a) * d - Math.sin(a) * along;
        const yaw = a + Math.PI + (rng() - 0.5) * 0.5;
        const scale = 0.9 + rng() * 0.2;
        const height = 0.9 + rng() * 0.18;
        const delay = (d - this.stands.dist(0)) * 0.035 + rng() * 0.22;
        const slotX = x + (rng() - 0.5) * 0.08;
        const slotY = this.stands.seat(row);
        const seed = rng();
        if (this.stands.blocksSlot?.(slotX, slotY, z)) continue;
        out.push([slotX, slotY, z, yaw, scale, height, seed, delay]);
      }
    }
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }

  private addBand(
    base: THREE.BufferGeometry,
    slots: number[][],
    count: number,
    material: THREE.NodeMaterial,
  ) {
    this.materials.push(material);
    const n = Math.min(count, slots.length);
    // Keep the global rank so a lower tier draws exactly the first `count` people across all sides.
    const sides: Array<{ ranks: number[]; slots: number[][] }> = Array.from({ length: 4 }, () => ({
      ranks: [],
      slots: [],
    }));
    for (let i = 0; i < n; i++) {
      const [x, , z] = slots[i]!;
      const side = Math.abs(z!) >= Math.abs(x!) ? (z! > 0 ? 0 : 2) : x! > 0 ? 1 : 3;
      sides[side]!.ranks.push(i);
      sides[side]!.slots.push(slots[i]!);
    }
    const band: CrowdBand = { parts: [] };
    this.populateBandParts(band, this.bands.length, base, sides, material);
    this.bands.push(band);
  }

  private populateBandParts(
    band: CrowdBand,
    bandIndex: number,
    base: THREE.BufferGeometry,
    sides: Array<{ ranks: number[]; slots: number[][] }>,
    material: THREE.NodeMaterial,
  ): void {
    const instances: Array<{ rank: number; slot: number[] }> = [];
    for (const side of sides) {
      for (const [i, slot] of side.slots.entries()) instances.push({ rank: side.ranks[i]!, slot });
    }
    instances.sort((a, b) => a.rank - b.rank);
    const k = instances.length;
    if (k === 0) return;
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    for (const [name, attr] of Object.entries(base.attributes)) g.setAttribute(name, attr);
    const pos = new Float32Array(k * 4);
    const meta = new Float32Array(k * 4);
    const box = new THREE.Box3();
    for (let i = 0; i < k; i++) {
      const { slot } = instances[i]!;
      pos.set(slot.slice(0, 4), i * 4);
      meta.set(slot.slice(4, 8), i * 4);
      box.expandByPoint(new THREE.Vector3(slot[0], slot[1], slot[2]));
    }
    // People stand up to ~2.3 m above their seat with arms raised, and lean or reach ~0.8 m.
    box.max.y += 2.4;
    box.expandByScalar(0.8);
    g.boundingBox = box;
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    g.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 4));
    g.setAttribute('iMeta', new THREE.InstancedBufferAttribute(meta, 4));
    g.instanceCount = k;
    const mesh = new THREE.Mesh(g, material);
    mesh.userData.crowdBand = bandIndex;
    band.parts.push({ mesh, geometry: g, ranks: instances.map(({ rank }) => rank) });
    this.group.add(mesh);
  }

  private setBandVisible(index: number, visible: boolean): void {
    for (const part of this.bands[index]!.parts) part.mesh.visible = visible;
  }

  /** 0..1 response wave from hits and high excitement, staggered outwards from the ring. */
  private reaction(seed: F, delay: F): F {
    const t = this.clock.sub(this.hitAt).sub(delay);
    const joins = step(rand(seed, 3), this.hitStrength.mul(0.75).add(this.excitement.mul(0.2)));
    const hitWave = smoothstep(0, 0.22, t)
      .mul(smoothstep(2.6, 1.1, t))
      .mul(joins) as F;
    const excitementWave = smoothstep(0.55, 0.9, this.excitement)
      .mul(step(rand(seed, 31), 0.58))
      .mul(smoothstep(0.45, 0.86, sin(this.clock.sub(delay).mul(1.8)).mul(0.5).add(0.5)));
    return hitWave.max(excitementWave) as F;
  }

  private pose(seed: F, react: F, clock: F, excitement: F): Pose {
    const h = rand(seed, 1);
    const t = clock.add(rand(seed, 2).mul(50));
    // Idle: natural relaxed seated posture (arms down/hands in lap), occasional leaning or clapping.
    const clapper = step(rand(seed, 4), excitement.mul(0.28).add(0.04));
    const leaner = step(0.68, rand(seed, 21)).mul(clapper.oneMinus());
    const clap = sin(t.mul(15)).mul(0.5).add(0.5);
    const idleArm = mix(mix(float(0.14), float(0.32), leaner), float(0.68), clapper);
    const idleElbow = mix(mix(float(1.12), float(1.38), leaner), float(0.82), clapper);
    const idleSpread = mix(float(0.02), float(-0.14).add(clap.mul(0.1)), clapper);
    // Reactions: natural fist pumps and cheers without extreme shoulder stretching.
    const both = step(h, 0.55);
    const pump = sin(t.mul(12.5)).mul(0.22);
    const upR = mix(float(1.65).add(pump), float(1.95), both);
    const upL = mix(float(0.42), float(1.95), both);
    const elbowUpR = mix(float(0.65), float(0.45), both);
    const elbowUpL = mix(float(1.1), float(0.45), both);
    const stands = step(rand(seed, 5), 0.78);
    return {
      armL: mix(idleArm, upL, react),
      armR: mix(idleArm, upR, react),
      elbowL: mix(idleElbow, elbowUpL, react),
      elbowR: mix(idleElbow, elbowUpR, react),
      spread: mix(idleSpread, float(0.28), react.mul(both)),
      stand: react.mul(stands),
      lean: excitement
        .mul(-0.12)
        .sub(leaner.mul(0.12))
        .sub(sin(t.mul(0.85)).mul(0.035)),
      bob: sin(t.mul(float(5.5).add(h.mul(3.5))))
        .max(0)
        .mul(excitement.mul(0.026).add(0.004)),
    };
  }

  private ringsidePose(kind: RingsidePose, seed: F): Pose {
    const breathe = sin(this.clock.mul(2.2).add(rand(seed, 29).mul(6.28))).mul(0.009);
    const pose = {
      seated: [0.18, 0.18, 0.82, 0.82, -0.06, 0, -0.03],
      standing: [0.03, 0.03, 0.2, 0.2, 0.04, 1, 0],
      crouch: [0.65, 0.65, 0.55, 0.55, 0.16, 0.3, 0.2],
      camera: [1.3, 1.3, 0.45, 0.45, -0.08, 0.22, 0.16],
      referee: [0.05, 0.05, 0.25, 0.25, 0.03, 1, -0.07],
    }[kind]!;
    return {
      armL: float(pose[0]!),
      armR: float(pose[1]!),
      elbowL: float(pose[2]!),
      elbowR: float(pose[3]!),
      spread: float(pose[4]!),
      stand: float(pose[5]!),
      lean: float(pose[6]!),
      bob: breathe,
    };
  }

  /** Poses the rest-pose rig, applies the per-instance seat transform and writes the deformed normal. */
  private rig(pose: Pose, seed: F, iPos: THREE.Node<'vec4'>, iMeta: THREE.Node<'vec4'>) {
    return Fn(() => {
      const p0 = attribute<'vec3'>('position', 'vec3');
      const n0 = attribute<'vec3'>('normal', 'vec3');
      const part = attribute<'float'>('part', 'float');
      const limb = attribute<'vec2'>('limb', 'vec2');
      const id = limb.x;
      const seg = limb.y;
      const isArm = step(0.5, id).mul(step(id, 2.5));
      const isLeg = step(2.5, id);
      const side = mix(id.sub(1.5), id.sub(3.5), isLeg).mul(2);
      const right = step(1.5, id);

      // Hair style: 0 bald, 1 short, 2 long, 3 cap.
      const hs = rand(seed, 6);
      const bald = step(hs, 0.12);
      const long = step(0.6, hs).mul(step(hs, 0.85));
      const capped = step(0.85, hs);
      const hide = isPart(part, HAIR)
        .mul(bald)
        .add(isPart(part, LONG_HAIR).mul(long.oneMinus()))
        .add(isPart(part, BRIM).mul(capped.oneMinus()))
        .clamp(0, 1);
      const headC = vec3(0, 0.8, 0);
      let p: V3 = mix(p0, headC, hide);
      let n: V3 = n0;

      // Lower segments bend at elbow / knee.
      const arm = mix(pose.armL, pose.armR, right);
      const elbow = mix(pose.elbowL, pose.elbowR, right);
      const legSwing = mix(float(1.5), float(0.06), pose.stand);
      const knee = mix(float(-1.5), float(-0.08), pose.stand);
      const bend = seg.mul(isArm.mul(elbow).add(isLeg.mul(knee)));
      const joint = vec3(side.mul(mix(SHOULDER[0], HIP[0], isLeg)), mix(ELBOW_Y, KNEE_Y, isLeg), 0);
      p = rotX(p.sub(joint), bend).add(joint);
      n = rotX(n, bend);
      // Whole limb at shoulder / hip.
      const swing = isArm.mul(arm).add(isLeg.mul(legSwing));
      const spread = isArm.mul(pose.spread);
      const root = vec3(side.mul(mix(SHOULDER[0], HIP[0], isLeg)), mix(SHOULDER[1], HIP[1], isLeg), 0);
      p = rotX(rotZ(p.sub(root), spread, side), swing).add(root);
      n = rotX(rotZ(n, spread, side), swing);
      // Upper body leans from the hips.
      const lean = isLeg.oneMinus().mul(pose.lean);
      const hips = vec3(0, 0.1, 0);
      p = rotX(p.sub(hips), lean).add(hips);
      n = rotX(n, lean);
      p = p.add(vec3(0, pose.stand.mul(0.4).add(pose.bob), pose.stand.mul(-0.06)));

      // Seat transform: build and height, yaw, position.
      const build = mix(float(0.92), float(1.12), rand(seed, 7));
      p = p.mul(vec3(iMeta.x.mul(build), iMeta.x.mul(iMeta.y), iMeta.x));
      p = rotY(p, iPos.w).add(iPos.xyz);
      normalLocal.assign(rotY(n, iPos.w));
      return p;
    })();
  }

  /** Smoothly bends a rigged CC0 archetype using its authored limb weights and skeleton pivots. */
  private archetypeRig(
    pose: Pose,
    pivots: CrowdPivots,
    seed: F,
    iPos: THREE.Node<'vec4'>,
    iMeta: THREE.Node<'vec4'>,
  ) {
    return Fn(() => {
      const p0 = attribute<'vec3'>('position', 'vec3');
      const n0 = attribute<'vec3'>('normal', 'vec3');
      const rig = attribute<'vec4'>('rig', 'vec4');
      const id = rig.y;
      const limbW = rig.z;
      const lowerW = rig.w;
      const isArm = step(0.5, id).mul(step(id, 2.5));
      const isLeg = step(2.5, id);
      // In the Quaternius rest pose (facing +Z), anatomical Left (id 1/3) is +X and Right (id 2/4) is -X.
      const side = mix(float(1.5).sub(id), float(3.5).sub(id), isLeg).mul(2);
      const right = step(1.5, id).mul(step(id, 2.5));

      let p: V3 = p0;
      let n: V3 = n0;

      const arm = mix(pose.armL, pose.armR, right);
      const elbow = mix(pose.elbowL, pose.elbowR, right);
      const legSwing = mix(float(1.45), float(0.06), pose.stand);
      const knee = mix(float(-1.45), float(-0.08), pose.stand);
      const bend = lowerW.mul(isArm.mul(elbow).add(isLeg.mul(knee)));
      const joint = vec3(
        side.mul(mix(float(pivots.elbowX), float(pivots.kneeX), isLeg)),
        mix(float(pivots.elbowY), float(pivots.kneeY), isLeg),
        0,
      );
      p = rotX(p.sub(joint), bend).add(joint);
      n = rotX(n, bend);

      const swing = limbW.mul(isArm.mul(arm).add(isLeg.mul(legSwing)));
      const spread = limbW.mul(isArm.mul(pose.spread));
      const root = vec3(
        side.mul(mix(float(pivots.shoulderX), float(pivots.hipX), isLeg)),
        mix(float(pivots.shoulderY), float(pivots.hipY), isLeg),
        0,
      );
      p = rotX(rotZ(p.sub(root), spread, side), swing).add(root);
      n = rotX(rotZ(n, spread, side), swing);

      const lean = isLeg.oneMinus().mul(pose.lean);
      const hips = vec3(0, float(pivots.hipY), 0);
      p = rotX(p.sub(hips), lean).add(hips);
      n = rotX(n, lean);
      p = p.add(vec3(0, pose.stand.mul(0.38).add(pose.bob), pose.stand.mul(-0.06)));

      const build = mix(float(0.92), float(1.1), rand(seed, 7));
      p = p.mul(vec3(iMeta.x.mul(build), iMeta.x.mul(iMeta.y), iMeta.x));
      p = rotY(p, iPos.w).add(iPos.xyz);
      normalLocal.assign(rotY(n, iPos.w));
      return p;
    })();
  }

  private palette(seed: F) {
    const skin = mix(
      mix(vec3(0.74, 0.52, 0.41), vec3(0.52, 0.33, 0.23), rand(seed, 10).mul(2).min(1)),
      vec3(0.23, 0.13, 0.09),
      rand(seed, 10).mul(2).sub(1).max(0),
    );
    // Fight-night evening crowd: mostly dark jackets, blazers, hoodies and tees with subtle muted accents.
    const shirt = pick(
      [
        0x111215, 0x181a1f, 0x22252b, 0x2c3037, 0x151e2b, 0x1d293a, 0x283649, 0x3b3f45, 0x525559, 0x76746e,
        0x9d978c, 0xc4bdb0, 0x3f3832, 0x353e34, 0x394552, 0x4f2c2d, 0x3e4637, 0x423a4a, 0x594a3c, 0x8a2c24,
      ],
      rand(seed, 11),
    );
    const pants = pick(
      [0x111216, 0x1b1d22, 0x25282e, 0x16202e, 0x243040, 0x3c3e42, 0x58544d, 0x4c4438, 0x353c34, 0x2e3b4b],
      rand(seed, 12),
    );
    const hair = pick([0x0a0706, 0x18100a, 0x321f12, 0x6f5430, 0x6e6e6c, 0x4a1f10], rand(seed, 13));
    const hat = pick(
      [
        0x121418, 0x1c1e23, 0x26292f, 0x32353b, 0x172130, 0x222e40, 0x324052, 0x505256, 0x706e68, 0x948e84,
        0xb8b1a4, 0x4f483e, 0x3c342c, 0x232528, 0x404b3b, 0x454f5c, 0x553c3a, 0x50553f, 0x5c5348, 0x8a2c24,
      ],
      rand(seed, 14),
    );
    const capped = step(0.86, rand(seed, 6));
    const sleeves = step(0.62, rand(seed, 15));
    const shoes = pick([0x141417, 0x18181b, 0x28292d, 0x4c4339, 0x706d67], rand(seed, 16));
    return { skin, shirt, pants, hair: mix(hair, hat, capped), hat, sleeves, shoes };
  }

  /**
   * Directional fight-night arena lighting: warm ring-rig spill and crisp top/shoulder rim on the
   * near rows, falling smoothly into dramatic dark stadium depth with warm house-light pools.
   */
  private shade(albedo: V3, material: THREE.MeshStandardNodeMaterial, seed?: F) {
    const y = positionWorld.y;
    const radial = positionWorld.x.mul(positionWorld.x).add(positionWorld.z.mul(positionWorld.z)).pow(0.5);
    const nearRing = float(1).sub(smoothstep(4.2, 11.5, radial));
    const farRows = smoothstep(7.0, 18.5, radial);
    const heightFalloff = float(1).sub(smoothstep(-0.4, 5.6, y).mul(0.62));

    // Directional key from the overhead ring rig (0, 6.8, 0) + subtle top-down shoulder/head rim.
    const toRig = vec3(0, 6.8, 0).sub(positionWorld).normalize();
    const ndotl = normalWorld.dot(toRig).mul(0.58).add(0.42).clamp(0.14, 1.0);
    const topRim = smoothstep(0.2, 0.88, normalWorld.y).mul(0.32);
    const sideWrap = normalWorld.dot(toRig).negate().max(0).mul(0.12);

    // Modulate upper-stand house light into arena-rig pools so rows have natural light/shadow rhythm.
    const pool = sin(positionWorld.x.mul(0.42))
      .mul(cos(positionWorld.z.mul(0.42)))
      .mul(0.48)
      .add(0.58)
      .clamp(0.18, 1.12);

    const depthAtten = mix(float(0.95), float(0.26), farRows).mul(heightFalloff);
    material.colorNode = albedo.mul(depthAtten);

    // Warm ring-spill directional bounce on faces/chests + cool arena ambient + warm house pools.
    const keyLight = albedo
      .mul(vec3(1.18, 1.06, 0.94))
      .mul(ndotl)
      .mul(nearRing.mul(0.62).add(0.18))
      .mul(heightFalloff);
    const rimLight = albedo
      .mul(vec3(0.95, 0.98, 1.08))
      .mul(topRim)
      .mul(mix(float(0.55), float(0.28), farRows));
    const houseLight = albedo
      .mul(vec3(0.62, 0.56, 0.48))
      .mul(ndotl.mul(0.65).add(0.35))
      .mul(pool)
      .mul(farRows.mul(0.22).add(0.1))
      .mul(heightFalloff);
    const coolAmbient = albedo
      .mul(vec3(0.08, 0.1, 0.15))
      .mul(sideWrap.add(0.55))
      .mul(depthAtten);
    void seed;
    material.emissiveNode = keyLight.add(rimLight).add(houseLight).add(coolAmbient);
  }

  private bodyMaterial(bake = false): THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial {
    const iPos = attribute<'vec4'>('iPos', 'vec4');
    const iMeta = attribute<'vec4'>('iMeta', 'vec4');
    const seed = iMeta.z;
    const react = bake ? iMeta.w : this.reaction(seed, iMeta.w);
    const pose = bake
      ? this.pose(seed, react, float(0), float(0))
      : this.pose(seed, react, this.clock, this.excitement);
    const part = attribute<'float'>('part', 'float');
    if (bake) {
      // Impostor masks: R lit shade, G shirt, B skin (rest is trousers/hair), A coverage.
      const m = new THREE.MeshBasicNodeMaterial();
      m.positionNode = this.rig(pose, seed, iPos, iMeta);
      const shade = normalWorld
        .dot(vec3(0.3, 0.75, 0.6).normalize())
        .max(0)
        .mul(0.75)
        .add(0.25);
      const shirt = isPart(part, SHIRT).add(isPart(part, FOREARM).mul(0.5));
      const skin = isPart(part, SKIN).add(isPart(part, FOREARM).mul(0.5));
      m.colorNode = vec4(shade, shirt, skin, 1);
      return m;
    }
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
    m.positionNode = this.rig(pose, seed, iPos, iMeta);
    const c = this.palette(seed);
    let albedo: V3 = c.pants;
    albedo = mix(albedo, c.shirt, isPart(part, SHIRT));
    albedo = mix(albedo, c.skin, isPart(part, SKIN));
    albedo = mix(albedo, c.hair, isPart(part, HAIR).add(isPart(part, LONG_HAIR)));
    albedo = mix(albedo, c.hat, isPart(part, BRIM));
    albedo = mix(albedo, c.shoes, isPart(part, SHOES));
    albedo = mix(albedo, mix(c.skin, c.shirt, c.sleeves), isPart(part, FOREARM));
    this.shade(albedo.mul(0.62), m);
    return m;
  }

  private archetypeMaterial(
    archetype: CrowdArchetype,
    bake: boolean,
    fixedPose?: RingsidePose,
    referee = false,
    useFaceAtlas = true,
  ): THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial {
    const { pivots } = archetype;
    const iPos = attribute<'vec4'>('iPos', 'vec4');
    const iMeta = attribute<'vec4'>('iMeta', 'vec4');
    const seed = iMeta.z;
    const react = bake || fixedPose ? iMeta.w : this.reaction(seed, iMeta.w);
    const pose = fixedPose
      ? this.ringsidePose(fixedPose, seed)
      : bake
        ? this.pose(seed, react, float(0), float(0))
        : this.pose(seed, react, this.clock, this.excitement);
    const part = attribute<'vec4'>('rig', 'vec4').x;
    if (bake) {
      // Impostor masks: R lit shade (with photogrammetry head/face contrast), G shirt, B skin, A coverage.
      const m = new THREE.MeshBasicNodeMaterial();
      m.positionNode = this.archetypeRig(pose, pivots, seed, iPos, iMeta);
      const key = normalWorld.dot(vec3(0.2, 0.82, 0.55).normalize()).max(0);
      const rim = normalWorld
        .dot(vec3(-0.3, 0.5, -0.7).normalize())
        .max(0)
        .mul(0.25);
      const eyeDark = isPart(part, EYES).mul(0.8).oneMinus();
      const accentLift = isPart(part, ACCENT).mul(0.1).add(1);
      let shade = key.mul(0.72).add(rim).add(0.24).mul(eyeDark).mul(accentLift);
      if (archetype.diffuseMap) {
        const restY = attribute<'vec3'>('position', 'vec3').y;
        const headMask = smoothstep(
          archetype.face.center[1] - archetype.face.size[1] * 0.62,
          archetype.face.center[1] - archetype.face.size[1] * 0.48,
          restY,
        );
        const texRgb = texture(archetype.diffuseMap, uv()).rgb;
        const texLuma = texRgb.dot(vec3(0.299, 0.587, 0.114));
        const headDetail = mix(float(1), texLuma.div(0.32).clamp(0.45, 1.35).mul(0.55).add(0.45), headMask);
        shade = shade.mul(headDetail);
      }
      const shirt = isPart(part, SHIRT).add(isPart(part, ACCENT).mul(0.45));
      const skin = isPart(part, SKIN);
      m.colorNode = vec4(shade.clamp(0, 1), shirt, skin, 1);
      return m;
    }
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.78, side: THREE.DoubleSide });
    const rest = attribute<'vec3'>('position', 'vec3');
    const headMask = smoothstep(
      archetype.face.center[1] - archetype.face.size[1] * 0.62,
      archetype.face.center[1] - archetype.face.size[1] * 0.48,
      rest.y,
    );
    if (useFaceAtlas && archetype.normalMap) {
      // Apply the photogrammetry normal map strictly on the head/neck where UV seams are preserved;
      // body vertices are welded by 3D position for compact LOD budgets and use smooth vertex normals.
      m.normalNode = normalMap(texture(archetype.normalMap, uv()), vec2(0.85, 0.85).mul(headMask));
    }
    m.positionNode = this.archetypeRig(pose, pivots, seed, iPos, iMeta);
    const c = this.palette(seed);
    const jacket = referee ? vec3(0.025, 0.028, 0.034) : c.shirt;
    const trousers = referee ? vec3(0.022, 0.024, 0.03) : c.pants;
    const accent = referee ? vec3(0.9, 0.89, 0.84) : mix(vec3(0.68, 0.66, 0.62), c.shirt, 0.12);
    const shoes = referee ? vec3(0.025, 0.027, 0.03) : c.shoes;
    let albedo: V3 = trousers;
    albedo = mix(albedo, jacket, isPart(part, SHIRT));
    albedo = mix(albedo, c.skin, isPart(part, SKIN));
    albedo = mix(albedo, c.hair, isPart(part, HAIR));
    albedo = mix(albedo, shoes, isPart(part, SHOES));
    albedo = mix(albedo, vec3(0.035, 0.03, 0.028), isPart(part, EYES));
    albedo = mix(albedo, accent, isPart(part, ACCENT));
    albedo = mix(albedo, referee ? accent : vec3(0.018, 0.02, 0.027), isPart(part, TIE));

    if (useFaceAtlas && archetype.diffuseMap) {
      // Photogrammetry diffuse atlas: sample real scanned faces (eyes, brows, nose, lips, beards,
      // ears, hair strands) strictly on the UV-seam-preserved head region, while keeping body
      // clothing and hands on the clean per-instance evening palette (no welded body UV sampling).
      const texRgb = texture(archetype.diffuseMap, uv()).rgb;
      const texRich = texRgb.max(vec3(0.001)).pow(1.22);

      const skinShift = c.skin.div(vec3(0.42, 0.29, 0.23)).clamp(0.48, 1.18);
      const photoSkin = texRich
        .mul(vec3(1.0, 0.94, 0.88))
        .mul(mix(vec3(1, 1, 1), skinShift, 0.42))
        .mul(0.82);
      const hairShift = c.hair.div(vec3(0.14, 0.11, 0.09)).clamp(0.45, 1.85);
      const photoHair = mix(texRich, texRich.mul(hairShift), 0.45);

      const faceMask = isPart(part, SKIN).add(isPart(part, EYES)).clamp(0, 1).mul(headMask);
      const hairMask = isPart(part, HAIR).mul(headMask);
      albedo = mix(albedo, photoSkin, faceMask);
      albedo = mix(albedo, photoHair, hairMask);
      this.shade(albedo.mul(0.75), m, seed);
      return m;
    }
    const qx = rest.x.sub(archetype.face.center[0]).div(archetype.face.size[0] * 0.5);
    const qy = rest.y.sub(archetype.face.center[1]).div(archetype.face.size[1] * 0.5);
    const qz = rest.z.sub(archetype.face.center[2]).div(archetype.face.size[2] * 0.5);
    const face = isPart(part, SKIN).mul(smoothstep(0.16, 0.76, qz));
    const browY = float(1).sub(smoothstep(0.014, 0.042, qy.sub(0.22).abs()));
    const browX = float(1).sub(smoothstep(0.12, 0.28, qx.abs().sub(0.24).abs()));
    const brows = face.mul(browY).mul(browX);
    const eyeCenterX =
      archetype.face.eyeCenter?.[0] ?? archetype.face.center[0] + archetype.face.size[0] * 0.115;
    const eyeCenterY =
      archetype.face.eyeCenter?.[1] ?? archetype.face.center[1] + archetype.face.size[1] * 0.1;
    const eyeHalfSizeX = archetype.face.eyeHalfSize?.[0] ?? archetype.face.size[0] * 0.06;
    const eyeHalfSizeY = archetype.face.eyeHalfSize?.[1] ?? archetype.face.size[1] * 0.04;
    const eyeDx = rest.x.abs().sub(eyeCenterX).div(eyeHalfSizeX);
    const eyeDy = rest.y.sub(eyeCenterY).div(eyeHalfSizeY);
    const eyeDistance = eyeDx.mul(eyeDx).add(eyeDy.mul(eyeDy));
    const sockets = float(1).sub(smoothstep(1.1, 7.5, eyeDistance));
    const eyePart = isPart(part, EYES);
    const nose = float(1)
      .sub(smoothstep(0.025, 0.14, qx.abs()))
      .mul(float(1).sub(smoothstep(0.04, 0.3, qy.sub(0.005).abs())));
    const mouth = float(1)
      .sub(smoothstep(0.012, 0.04, qy.add(0.34).abs()))
      .mul(float(1).sub(smoothstep(0.14, 0.32, qx.abs())));
    const chin = smoothstep(0.36, 0.62, qy.negate());
    const shadowTone = vec3(0.3, 0.19, 0.16);
    albedo = mix(albedo, c.hair, brows.mul(0.72));
    albedo = mix(albedo, vec3(0.72, 0.66, 0.56), eyePart);
    albedo = mix(albedo, vec3(0.23, 0.12, 0.055), isPart(part, IRIS));
    albedo = mix(albedo, vec3(0.025, 0.018, 0.014), isPart(part, PUPIL));
    albedo = mix(albedo, shadowTone, face.mul(sockets).mul(0.16));
    albedo = mix(albedo, shadowTone, face.mul(nose).mul(0.1));
    albedo = mix(albedo, vec3(0.38, 0.13, 0.13), face.mul(mouth).mul(0.42));
    albedo = mix(albedo, shadowTone, face.mul(chin).mul(0.1));
    if (archetype.gender === 'male') {
      const beard = smoothstep(0.2, 0.34, qy.negate())
        .mul(float(1).sub(smoothstep(0.52, 0.72, qy.negate())))
        .mul(float(1).sub(smoothstep(0.45, 0.76, qx.abs())))
        .mul(face)
        .mul(step(float(0.75), rand(seed, 26)));
      albedo = mix(albedo, c.hair, beard.mul(0.13));
    }
    this.shade(albedo.mul(0.74), m, seed);
    return m;
  }

  private impostorMaterial(): THREE.MeshStandardNodeMaterial {
    const iPos = attribute<'vec4'>('iPos', 'vec4');
    const iMeta = attribute<'vec4'>('iMeta', 'vec4');
    const seed = iMeta.z;
    const react = this.reaction(seed, iMeta.w);
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    const bob = sin(this.clock.mul(float(6).add(rand(seed, 1).mul(4))).add(rand(seed, 2).mul(50)))
      .max(0)
      .mul(this.excitement.mul(0.03).add(0.004));
    const cheer = step(0.4, react).mul(step(rand(seed, 5), 0.8));
    m.positionNode = Fn(() => {
      const p0 = attribute<'vec3'>('position', 'vec3');
      const p = p0.mul(vec3(iMeta.x, iMeta.x.mul(iMeta.y), iMeta.x)).add(vec3(0, bob, 0));
      normalLocal.assign(rotY(vec3(0, 0, 1), iPos.w));
      return rotY(p, iPos.w).add(iPos.xyz);
    })();
    const cell = floor(rand(seed, 20).mul(ATLAS_COLS)).add(cheer.mul(ATLAS_COLS));
    const col = cell.mod(ATLAS_COLS);
    const row = floor(cell.div(ATLAS_COLS));
    const st = uv();
    const sample = this.atlasNode.sample(
      vec2(col.add(st.x).div(ATLAS_COLS), row.add(st.y).div(2).oneMinus()),
    ) as unknown as THREE.Node<'vec4'>;
    m.maskNode = sample.a.greaterThan(0.5);
    const c = this.palette(seed);
    const other = mix(c.pants, c.hair, 0.3);
    const albedo = mix(mix(other, c.shirt, sample.y), c.skin, sample.z).mul(sample.x);
    this.shade(albedo.mul(0.72), m, seed);
    return m;
  }

  /**
   * Renders the impostor atlas from the middle-LOD rig (all four CC0 archetypes when loaded, or the
   * procedural fallback): four variants in a row, seated in the bottom row and standing/cheering in
   * the top row.
   */
  bakeImpostors(renderer: THREE.WebGPURenderer, tier: QualityTier): void {
    const cellPx = tier === 'low' ? 48 : tier === 'medium' ? 68 : 96;
    const w = cellPx * ATLAS_COLS;
    const h = Math.round(((cellPx * CELL_H) / CELL_W) * 2);
    this.atlas?.dispose();
    const rt = new THREE.RenderTarget(w, h, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const scene = new THREE.Scene();
    const disposables: Array<{ dispose(): void }> = [];
    const seeds = this.seedsForStyles();
    if (this.archetypes && this.archetypes.length >= ATLAS_COLS) {
      for (let col = 0; col < ATLAS_COLS; col++) {
        const arch = this.archetypes[col]!;
        const base = arch.lods[1];
        const g = new THREE.InstancedBufferGeometry();
        g.index = base.index;
        for (const [name, attr] of Object.entries(base.attributes)) g.setAttribute(name, attr);
        const pos = new Float32Array([(col + 0.5) * CELL_W, 0, 0, 0, (col + 0.5) * CELL_W, CELL_H, 0, 0]);
        const meta = new Float32Array([1, 1, seeds[col]!, 0, 1, 1, seeds[col]!, 1]);
        g.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 4));
        g.setAttribute('iMeta', new THREE.InstancedBufferAttribute(meta, 4));
        g.instanceCount = 2;
        const material = this.archetypeMaterial(arch, true);
        const mesh = new THREE.Mesh(g, material);
        mesh.frustumCulled = false;
        scene.add(mesh);
        disposables.push(g, material);
      }
    } else {
      const base = personGeometry(false);
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index;
      for (const [name, attr] of Object.entries(base.attributes)) g.setAttribute(name, attr);
      const pos: number[] = [];
      const meta: number[] = [];
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < ATLAS_COLS; col++) {
          pos.push((col + 0.5) * CELL_W, row * CELL_H, 0, 0);
          meta.push(1, 1, seeds[col]!, row);
        }
      }
      g.setAttribute('iPos', new THREE.InstancedBufferAttribute(new Float32Array(pos), 4));
      g.setAttribute('iMeta', new THREE.InstancedBufferAttribute(new Float32Array(meta), 4));
      g.instanceCount = ATLAS_COLS * 2;
      const material = this.bodyMaterial(true);
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      disposables.push(g, base, material);
    }
    const camera = new THREE.OrthographicCamera(0, CELL_W * ATLAS_COLS, CELL_Y0 + CELL_H * 2, CELL_Y0, -5, 5);
    camera.position.z = 2;
    const target = renderer.getRenderTarget();
    const clear = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(target);
    renderer.setClearColor(clear, alpha);
    for (const d of disposables) d.dispose();
    this.atlas = rt;
    this.atlasNode.value = rt.texture;
    this.setBandVisible(2, true);
  }

  /** Seeds whose hair-style hash lands on bald, short, long and cap respectively (matches `rig`). */
  private seedsForStyles(): number[] {
    const ranges = [
      [0, 0.12],
      [0.12, 0.6],
      [0.6, 0.85],
      [0.85, 1],
    ] as const;
    return ranges.map(([lo, hi], i) => {
      for (let k = 1; ; k++) {
        const seed = Math.fround((i * 211 + k) / 1009);
        const h = cpuRand(seed, 6);
        if (h >= lo && h < hi) return seed;
      }
    });
  }

  /** Big hits make the crowd jump up; overlapping hits re-trigger the wave. */
  react(strength: number): void {
    const t = this.clock.value;
    const elapsed = t - this.hitAt.value;
    const current = elapsed < 2.6 ? this.hitStrength.value * Math.max(0, 1 - elapsed / 2.6) : 0;
    if (strength < 0.25 && current > 0.2) return;
    this.hitAt.value = t;
    this.hitStrength.value = Math.min(1, Math.max(current, strength));
  }

  calm(): void {
    this.hitAt.value = this.clock.value - 10;
    this.hitStrength.value = 0;
  }

  setTier(tier: QualityTier): void {
    if (tier !== this.tier && this.archetypes) this.useArchetypes(this.archetypes, tier);
    this.tier = tier;
    const counts = CROWD_COUNTS[tier];
    for (const [i, band] of this.bands.entries()) {
      for (const part of band.parts) {
        let k = 0;
        while (k < part.ranks.length && part.ranks[k]! < counts[i]!) k++;
        part.geometry.instanceCount = k;
      }
    }
  }

  update(dt: number): void {
    this.clock.value += dt;
  }
}
