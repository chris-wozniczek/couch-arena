import * as THREE from 'three/webgpu';

const MAGIC = 0x43525744; // 'CRWD'
const POS_SCALE = 4096;

/** Symmetric positive-side joint pivots (metres, in seat-origin rest space). */
export interface CrowdPivots {
  shoulderX: number;
  shoulderY: number;
  elbowX: number;
  elbowY: number;
  hipX: number;
  hipY: number;
  kneeX: number;
  kneeY: number;
}

export interface CrowdArchetype {
  pivots: CrowdPivots;
  gender: 'male' | 'female';
  face: {
    center: [number, number, number];
    size: [number, number, number];
    eyeCenter?: [number, number];
    eyeHalfSize?: [number, number];
  };
  /** `[near, mid]` LOD geometries with `position`, `normal`, `rig`, and optional `uv`. */
  lods: [THREE.BufferGeometry, THREE.BufferGeometry];
  /** Shared 4x2 photogrammetry diffuse texture atlas (sRGB, `flipY = false`). */
  diffuseMap?: THREE.Texture;
  /** Shared 4x2 photogrammetry normal texture atlas (linear, `flipY = false`). */
  normalMap?: THREE.Texture;
}

const ARCHETYPE_GENDERS = ['male', 'male', 'male', 'male', 'male', 'male', 'female', 'female'] as const;

/** Parses `public/models/crowd.bin` built by `scripts/build-crowd-assets.mjs`. */
export function parseCrowdBinary(buffer: ArrayBuffer): CrowdArchetype[] {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error('Invalid crowd.bin magic');
  const version = dv.getUint32(4, true);
  if (version !== 1 && version !== 2) throw new Error(`Unsupported crowd.bin version ${version}`);
  const hasUv = version >= 2;
  const archCount = dv.getUint32(8, true);
  const lodCount = dv.getUint32(12, true);
  let off = 16;

  const out: CrowdArchetype[] = [];
  for (let a = 0; a < archCount; a++) {
    const pivots: CrowdPivots = {
      shoulderX: dv.getFloat32(off, true),
      shoulderY: dv.getFloat32(off + 4, true),
      elbowX: dv.getFloat32(off + 8, true),
      elbowY: dv.getFloat32(off + 12, true),
      hipX: dv.getFloat32(off + 16, true),
      hipY: dv.getFloat32(off + 20, true),
      kneeX: dv.getFloat32(off + 24, true),
      kneeY: dv.getFloat32(off + 28, true),
    };
    off += 32;

    const lods: THREE.BufferGeometry[] = [];
    for (let l = 0; l < lodCount; l++) {
      const vertCount = dv.getUint32(off, true);
      const idxCount = dv.getUint32(off + 4, true);
      off += 8;

      const pos = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount * 3; i++) {
        pos[i] = dv.getInt16(off + i * 2, true) / POS_SCALE;
      }
      off += vertCount * 6;

      const nor = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount * 3; i++) {
        nor[i] = dv.getInt8(off + i) / 127;
      }
      off += vertCount * 3;

      const rig = new Float32Array(vertCount * 4);
      for (let i = 0; i < vertCount; i++) {
        rig[i * 4] = u8[off + i * 4]!;
        rig[i * 4 + 1] = u8[off + i * 4 + 1]!;
        rig[i * 4 + 2] = u8[off + i * 4 + 2]! / 255;
        rig[i * 4 + 3] = u8[off + i * 4 + 3]! / 255;
      }
      off += vertCount * 4;

      let uvArr: Float32Array | null = null;
      if (hasUv) {
        uvArr = new Float32Array(vertCount * 2);
        for (let i = 0; i < vertCount * 2; i++) {
          uvArr[i] = dv.getUint16(off + i * 2, true) / 65535;
        }
        off += vertCount * 4;
      }

      const idx = new Uint16Array(idxCount);
      for (let i = 0; i < idxCount; i++) {
        idx[i] = dv.getUint16(off + i * 2, true);
      }
      off += idxCount * 2;
      off = (off + 3) & ~3;

      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('rig', new THREE.BufferAttribute(rig, 4));
      if (uvArr) g.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      lods.push(g);
    }
    const near = lods[0]!;
    const pos = near.getAttribute('position');
    const rig = near.getAttribute('rig');
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.count; i++) {
      if (Math.round(rig.getX(i)) !== 1 || pos.getY(i) <= pivots.shoulderY) continue;
      for (let axis = 0; axis < 3; axis++) {
        const value = pos.getComponent(i, axis);
        min[axis] = Math.min(min[axis]!, value);
        max[axis] = Math.max(max[axis]!, value);
      }
    }
    if (!Number.isFinite(min[0])) {
      min.fill(0);
      max.fill(0.02);
    }
    const center = min.map((value, axis) => (value + max[axis]!) / 2) as [number, number, number];
    const size = min.map((value, axis) => Math.max(0.01, max[axis]! - value)) as [number, number, number];
    const eyePositions: [number, number][] = [];
    for (let i = 0; i < pos.count; i++) {
      if (Math.round(rig.getX(i)) !== 5) continue;
      eyePositions.push([Math.abs(pos.getX(i)), pos.getY(i)]);
    }
    const eyeCenter: [number, number] = eyePositions.length
      ? [
          eyePositions.reduce((sum, value) => sum + value[0], 0) / eyePositions.length,
          eyePositions.reduce((sum, value) => sum + value[1], 0) / eyePositions.length,
        ]
      : [center[0] + size[0] * 0.115, center[1] + size[1] * 0.1];
    const eyeHalfSize: [number, number] = eyePositions.length
      ? [
          Math.max(0.002, ...eyePositions.map((value) => Math.abs(value[0] - eyeCenter[0]))),
          Math.max(0.002, ...eyePositions.map((value) => Math.abs(value[1] - eyeCenter[1]))),
        ]
      : [Math.max(0.002, size[0] * 0.06), Math.max(0.002, size[1] * 0.04)];
    out.push({
      pivots,
      gender: ARCHETYPE_GENDERS[a] ?? 'male',
      face: { center, size, eyeCenter, eyeHalfSize },
      lods: [near, lods[1]!],
    });
  }
  return out;
}

const CROWD_ASSET_VERSION = 5;

async function loadAtlasTexture(url: string, srgb: boolean): Promise<THREE.Texture | undefined> {
  try {
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.flipY = false;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return undefined;
  }
}

/** Loads the compact rigged CC0 crowd archetypes + photogrammetry texture atlases (returns `null` if unavailable). */
export async function loadCrowdAssets(base: string): Promise<CrowdArchetype[] | null> {
  try {
    const [res, diffuseMap, normalMap] = await Promise.all([
      fetch(`${base}models/crowd.bin?v=${CROWD_ASSET_VERSION}`),
      loadAtlasTexture(`${base}models/crowd-atlas.webp?v=${CROWD_ASSET_VERSION}`, true),
      loadAtlasTexture(`${base}models/crowd-normal.webp?v=${CROWD_ASSET_VERSION}`, false),
    ]);
    if (!res.ok) return null;
    const archetypes = parseCrowdBinary(await res.arrayBuffer());
    for (const a of archetypes) {
      a.diffuseMap = diffuseMap;
      a.normalMap = normalMap;
    }
    return archetypes;
  } catch {
    return null;
  }
}
