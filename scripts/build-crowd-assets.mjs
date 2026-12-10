#!/usr/bin/env node
/**
 * Converts Quaternius CC0 Ultimate Modular Characters GLBs into a single compact binary
 * (`public/models/crowd.bin`) with two LODs per archetype, arms-down rest pose, semantic part IDs,
 * and smooth limb weights derived from the authored skin weights.
 *
 * Usage: node scripts/build-crowd-assets.mjs [source-dir]
 */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptSimplifier } from 'meshoptimizer';

globalThis.ProgressEvent ??= class extends Event {
  constructor(type, init = {}) {
    super(type);
    Object.assign(this, init);
  }
};

await MeshoptSimplifier.ready;

const SRC = process.argv[2] ?? '/home/ubuntu/work/quaternius';
const OUT = path.resolve('public/models/crowd.bin');

// Part IDs shared with src/render/crowd.ts.
const PART = {
  SHIRT: 0,
  SKIN: 1,
  PANTS: 2,
  HAIR: 3,
  SHOES: 4,
  EYES: 5,
  ACCENT: 6,
  IRIS: 8,
  PUPIL: 9,
  TIE: 10,
};

const ARCHETYPES = [
  {
    file: 'modular_men_Casual.glb',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Hair') return PART.HAIR;
      if (mesh.includes('Feet')) return mat === 'White' ? PART.ACCENT : PART.SHOES;
      if (mesh.includes('Legs')) return PART.PANTS;
      return PART.SHIRT;
    },
  },
  {
    file: 'modular_men_Casual2.glb',
    map: (mesh, mat) => {
      if (mat === 'Skin' || mat === 'Skin_Darker') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Hair') return PART.HAIR;
      if (mesh.includes('Feet')) return mat === 'White' ? PART.ACCENT : PART.SHOES;
      if (mesh.includes('Legs')) return PART.PANTS;
      return PART.SHIRT;
    },
  },
  {
    file: 'modular_men_Suit.glb',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Hair') return PART.HAIR;
      if (mesh.includes('Feet')) return PART.SHOES;
      if (mesh.includes('Legs')) return PART.PANTS;
      if (mat === 'Tie') return PART.TIE;
      if (mat === 'White') return PART.ACCENT;
      return PART.SHIRT;
    },
  },
  {
    file: 'Adventurer.gltf',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Hair') return PART.HAIR;
      if (mat === 'Gold' || mat === 'Brown2') return PART.ACCENT;
      if (mat === 'Grey' || mat === 'Black') return PART.SHOES;
      if (mat === 'Brown') return PART.PANTS;
      return PART.SHIRT;
    },
  },
  {
    file: 'Farmer.gltf',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Beige') return PART.ACCENT;
      if (mat === 'Red') return PART.ACCENT;
      if (mesh.includes('Pants')) return PART.PANTS;
      if (mat === 'Brown2') return PART.SHOES;
      if (mat === 'Brown') return PART.SHIRT;
      return PART.SHIRT;
    },
  },
  {
    file: 'Punk.gltf',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Eye') return PART.EYES;
      if (mat === 'Eyebrows') return PART.HAIR;
      if (mat === 'Red' || mat === 'Red_Dark') return PART.HAIR;
      if (mat === 'Earrings' || mat === 'White') return PART.ACCENT;
      if (mat === 'LightBlue') return PART.PANTS;
      return PART.SHIRT;
    },
  },
  {
    file: 'modular_women_Casual.glb',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Brown') return PART.EYES;
      if (mat.startsWith('Hair')) return PART.HAIR;
      if (mesh.includes('Feet')) return PART.SHOES;
      if (mesh.includes('Legs')) return PART.PANTS;
      return PART.SHIRT;
    },
  },
  {
    file: 'modular_women_Formal.glb',
    map: (mesh, mat) => {
      if (mat === 'Skin') return PART.SKIN;
      if (mat === 'Brown') return PART.EYES;
      if (mesh.includes('Feet')) return PART.SHOES;
      if (mesh.includes('Head') && mat === 'Red') return PART.HAIR;
      if (mesh.includes('Legs')) return PART.PANTS;
      if (mat === 'Gold') return PART.ACCENT;
      return PART.SHIRT;
    },
  },
];

// Scale Quaternius (~1.86m) to ~1.72m and place seat/hips at y = 0.08, centred on z = 0.
const SCALE = 0.925;
const ARM_DOWN_RAD = 1.38; // ~79° down from T-pose so arms hang naturally at the sides.
const POS_SCALE = 4096;

const LOD_TARGETS = [1250, 360]; // triangles per archetype (near, mid)

function boneLimbInfo(name) {
  if (/^(UpperArm|LowerArm|Hand|Index|Middle|Ring|Pinky|Thumb).*L$/.test(name)) {
    const lower = /^(LowerArm|Hand|Index|Middle|Ring|Pinky|Thumb)/.test(name);
    return { limb: 1, lower };
  }
  if (/^(UpperArm|LowerArm|Hand|Index|Middle|Ring|Pinky|Thumb).*R$/.test(name)) {
    const lower = /^(LowerArm|Hand|Index|Middle|Ring|Pinky|Thumb)/.test(name);
    return { limb: 2, lower };
  }
  if (/^(UpperLeg|LowerLeg|Foot).*L$/.test(name)) {
    const lower = /^(LowerLeg|Foot)/.test(name);
    return { limb: 3, lower };
  }
  if (/^(UpperLeg|LowerLeg|Foot).*R$/.test(name)) {
    const lower = /^(LowerLeg|Foot)/.test(name);
    return { limb: 4, lower };
  }
  return { limb: 0, lower: false };
}

function rotateBoneWorld(bone, worldQuat) {
  const parentQ = new THREE.Quaternion();
  const boneQ = new THREE.Quaternion();
  bone.parent.getWorldQuaternion(parentQ);
  bone.getWorldQuaternion(boneQ);
  bone.quaternion.copy(parentQ.invert().multiply(worldQuat).multiply(boneQ));
  bone.updateMatrixWorld(true);
}

/** Weld duplicate vertices that share position, normal (quantized) and part. */
function weldAndSimplify(verts, tris, targetTris, headY) {
  const map = new Map();
  const pos = [];
  const nor = [];
  const rig = [];
  const remap = new Uint32Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    const precision = v.part === PART.SKIN && v.py > headY ? 1000 : 2000;
    const key = [
      Math.round(v.px * precision),
      Math.round(v.py * precision),
      Math.round(v.pz * precision),
      v.part,
      v.limb,
    ].join(',');
    let id = map.get(key);
    if (id === undefined) {
      id = pos.length / 3;
      map.set(key, id);
      pos.push(v.px, v.py, v.pz);
      nor.push(v.nx, v.ny, v.nz);
      rig.push(v.part, v.limb, v.limbW, v.lowerW);
    } else {
      // Average normals and weights when welding identical positions of the same part.
      nor[id * 3] += v.nx;
      nor[id * 3 + 1] += v.ny;
      nor[id * 3 + 2] += v.nz;
    }
    remap[i] = id;
  }
  const vCount = pos.length / 3;
  for (let i = 0; i < vCount; i++) {
    const x = nor[i * 3];
    const y = nor[i * 3 + 1];
    const z = nor[i * 3 + 2];
    const l = Math.hypot(x, y, z) || 1;
    nor[i * 3] = x / l;
    nor[i * 3 + 1] = y / l;
    nor[i * 3 + 2] = z / l;
  }
  const posF32 = new Float32Array(pos);
  const byPart = new Map();
  for (let i = 0; i < tris.length; i += 3) {
    const a = remap[tris[i]];
    const b = remap[tris[i + 1]];
    const c = remap[tris[i + 2]];
    const part = rig[a * 4];
    if (!byPart.has(part)) byPart.set(part, []);
    byPart.get(part).push(a, b, c);
  }

  // Small face features collapse readily when the whole character is simplified as one surface.
  // Keep the semantic eye/brow part intact, and spend the remaining triangle budget proportionally.
  const eyes = byPart.get(PART.EYES) ?? [];
  const otherParts = [...byPart.entries()].filter(([part]) => part !== PART.EYES);
  const otherCount = otherParts.reduce((sum, [, indices]) => sum + indices.length / 3, 0);
  const otherBudget = Math.max(0, targetTris - eyes.length / 3);
  const simplified = [...eyes];
  for (const [, indices] of otherParts) {
    const triangles = indices.length / 3;
    const partTarget = Math.min(triangles, Math.max(1, Math.floor((triangles / otherCount) * otherBudget)));
    let partIndices = new Uint32Array(indices);
    if (triangles > partTarget) {
      for (let error = 0.025; ; error = Math.min(1, error * 2)) {
        [partIndices] = MeshoptSimplifier.simplify(
          new Uint32Array(indices),
          posF32,
          3,
          partTarget * 3,
          error,
          [],
        );
        if (partIndices.length / 3 <= partTarget || error === 1) break;
      }
    }
    simplified.push(...partIndices);
  }
  const simpIdx = new Uint32Array(simplified);

  // Compact only referenced vertices.
  const used = new Int32Array(vCount).fill(-1);
  const outPos = [];
  const outNor = [];
  const outRig = [];
  const outIdx = new Uint16Array(simpIdx.length);
  let next = 0;
  for (let i = 0; i < simpIdx.length; i++) {
    const old = simpIdx[i];
    let n = used[old];
    if (n === -1) {
      n = next++;
      used[old] = n;
      outPos.push(posF32[old * 3], posF32[old * 3 + 1], posF32[old * 3 + 2]);
      outNor.push(nor[old * 3], nor[old * 3 + 1], nor[old * 3 + 2]);
      outRig.push(rig[old * 4], rig[old * 4 + 1], rig[old * 4 + 2], rig[old * 4 + 3]);
    }
    outIdx[i] = n;
  }
  return {
    vertCount: next,
    idxCount: outIdx.length,
    pos: outPos,
    nor: outNor,
    rig: outRig,
    idx: outIdx,
  };
}

function appendEyeDetails(lod, verts) {
  const eyes = [[], []];
  for (const v of verts) {
    if (v.part === PART.EYES) eyes[v.px < 0 ? 0 : 1].push(v);
  }
  const indices = Array.from(lod.idx);
  const segments = 8;
  const addDisc = (part, cx, cy, cz, rx, ry) => {
    const center = lod.pos.length / 3;
    lod.pos.push(cx, cy, cz);
    lod.nor.push(0, 0, 1);
    lod.rig.push(part, 0, 0, 0);
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      lod.pos.push(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry, cz);
      lod.nor.push(0, 0, 1);
      lod.rig.push(part, 0, 0, 0);
    }
    for (let i = 0; i < segments; i++) {
      indices.push(center, center + 1 + i, center + 1 + ((i + 1) % segments));
    }
  };

  for (const eye of eyes) {
    if (eye.length < 4) continue;
    const minX = Math.min(...eye.map((v) => v.px));
    const maxX = Math.max(...eye.map((v) => v.px));
    const minY = Math.min(...eye.map((v) => v.py));
    const maxY = Math.max(...eye.map((v) => v.py));
    const cx = eye.reduce((sum, v) => sum + v.px, 0) / eye.length;
    const cy = eye.reduce((sum, v) => sum + v.py, 0) / eye.length;
    const frontZ = Math.max(...eye.map((v) => v.pz)) + 0.0015;
    const rx = Math.max(0.0015, (maxX - minX) * 0.17);
    const ry = Math.max(0.0015, (maxY - minY) * 0.17);
    addDisc(PART.IRIS, cx, cy, frontZ, rx, ry);
    addDisc(PART.PUPIL, cx, cy, frontZ + 0.0008, rx * 0.34, ry * 0.34);
  }

  lod.vertCount = lod.pos.length / 3;
  lod.idx = new Uint16Array(indices);
  lod.idxCount = lod.idx.length;
}

const loader = new GLTFLoader();
const chunks = [];
const pushU32 = (...vals) => {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeUInt32LE(v, i * 4));
  chunks.push(b);
};
const pushF32 = (vals) => {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeFloatLE(v, i * 4));
  chunks.push(b);
};
const pad4 = () => {
  const len = chunks.reduce((s, c) => s + c.length, 0);
  const rem = len % 4;
  if (rem) chunks.push(Buffer.alloc(4 - rem));
};

// Header: 'CRWD', version 1, archetypeCount, lodCount.
pushU32(0x43525744, 1, ARCHETYPES.length, LOD_TARGETS.length);

for (const arch of ARCHETYPES) {
  const buf = fs.readFileSync(path.join(SRC, arch.file));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((res, rej) => loader.parse(ab, '', res, rej));
  gltf.scene.updateMatrixWorld(true);

  const byName = new Map();
  gltf.scene.traverse((o) => {
    if (o.isBone) byName.set(o.name, o);
  });

  // Lower arms from T-pose into natural arms-at-sides rest pose.
  const qL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -ARM_DOWN_RAD);
  const qR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), ARM_DOWN_RAD);
  rotateBoneWorld(byName.get('UpperArmL'), qL);
  rotateBoneWorld(byName.get('UpperArmR'), qR);
  gltf.scene.updateMatrixWorld(true);

  // Align all archetypes by the floor (y=0 -> -0.76m below seat) and body centre (z=0.06),
  // so men and women stand on the same terrace height with natural relative stature.
  const toLocal = (v) => new THREE.Vector3(v.x * SCALE, v.y * SCALE - 0.76, (v.z - 0.06) * SCALE);

  const getPivot = (name) => {
    const p = new THREE.Vector3();
    byName.get(name).getWorldPosition(p);
    return toLocal(p);
  };
  const shL = getPivot('UpperArmL');
  const elL = getPivot('LowerArmL');
  const hipL = getPivot('UpperLegL');
  const knL = getPivot('LowerLegL');
  // Store symmetric positive-side pivots: [shoulderX, shoulderY, elbowX, elbowY, hipX, hipY, kneeX, kneeY].
  pushF32([Math.abs(shL.x), shL.y, Math.abs(elL.x), elL.y, Math.abs(hipL.x), hipL.y, Math.abs(knL.x), knL.y]);

  // Bake skinned rest-pose vertices + smooth limb weights across all SkinnedMeshes.
  const verts = [];
  const tris = [];
  const vPos = new THREE.Vector3();
  const vNor = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  gltf.scene.traverse((obj) => {
    if (!obj.isSkinnedMesh) return;
    obj.skeleton.update();
    const geom = obj.geometry;
    const posAttr = geom.getAttribute('position');
    const norAttr = geom.getAttribute('normal');
    const siAttr = geom.getAttribute('skinIndex');
    const swAttr = geom.getAttribute('skinWeight');
    const idxAttr = geom.getIndex();
    const matName = Array.isArray(obj.material) ? (obj.material[0]?.name ?? '') : (obj.material?.name ?? '');
    const part = arch.map(obj.name, matName);
    const bones = obj.skeleton.bones;
    const boneMats = obj.skeleton.boneMatrices;
    const m4 = new THREE.Matrix4();
    const base = verts.length;

    for (let i = 0; i < posAttr.count; i++) {
      vPos.fromBufferAttribute(posAttr, i);
      obj.applyBoneTransform(i, vPos);
      vPos.applyMatrix4(obj.matrixWorld);
      const lp = toLocal(vPos);

      // Skin the normal using the same 4 bone matrices.
      vNor.fromBufferAttribute(norAttr, i);
      const sn = new THREE.Vector3();
      const sIdx = [siAttr.getX(i), siAttr.getY(i), siAttr.getZ(i), siAttr.getW(i)];
      const sWgt = [swAttr.getX(i), swAttr.getY(i), swAttr.getZ(i), swAttr.getW(i)];
      const limbSum = [0, 0, 0, 0, 0];
      const lowerSum = [0, 0, 0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const w = sWgt[k];
        if (w <= 0) continue;
        m4.fromArray(boneMats, sIdx[k] * 16);
        normalMat.getNormalMatrix(m4);
        sn.addScaledVector(vNor.clone().applyMatrix3(normalMat), w);
        const info = boneLimbInfo(bones[sIdx[k]].name);
        limbSum[info.limb] += w;
        if (info.lower) lowerSum[info.limb] += w;
      }
      normalMat.getNormalMatrix(obj.matrixWorld);
      sn.applyMatrix3(normalMat).normalize();

      // Pick dominant limb (1..4); if torso-dominated, limb = 0.
      let bestLimb = 0;
      let bestW = 0;
      for (let l = 1; l <= 4; l++) {
        if (limbSum[l] > bestW) {
          bestW = limbSum[l];
          bestLimb = l;
        }
      }
      if (bestW < 0.05) {
        bestLimb = 0;
        bestW = 0;
      }
      const lowerW = bestLimb ? lowerSum[bestLimb] : 0;

      verts.push({
        px: lp.x,
        py: lp.y,
        pz: lp.z,
        nx: sn.x,
        ny: sn.y,
        nz: sn.z,
        part,
        limb: bestLimb,
        limbW: Math.min(255, Math.round(bestW * 255)),
        lowerW: Math.min(255, Math.round(lowerW * 255)),
      });
    }
    if (idxAttr) {
      for (let i = 0; i < idxAttr.count; i++) tris.push(base + idxAttr.getX(i));
    } else {
      for (let i = 0; i < posAttr.count; i++) tris.push(base + i);
    }
  });

  const stats = [];
  for (const target of LOD_TARGETS) {
    const lod = weldAndSimplify(verts, tris, target, shL.y + 0.12);
    if (target === LOD_TARGETS[0]) appendEyeDetails(lod, verts);
    pushU32(lod.vertCount, lod.idxCount);
    const posBuf = Buffer.alloc(lod.vertCount * 3 * 2);
    for (let i = 0; i < lod.pos.length; i++) {
      posBuf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(lod.pos[i] * POS_SCALE))), i * 2);
    }
    chunks.push(posBuf);
    const norBuf = Buffer.alloc(lod.vertCount * 3);
    for (let i = 0; i < lod.nor.length; i++) {
      norBuf.writeInt8(Math.max(-127, Math.min(127, Math.round(lod.nor[i] * 127))), i);
    }
    chunks.push(norBuf);
    chunks.push(Buffer.from(lod.rig));
    const idxBuf = Buffer.alloc(lod.idxCount * 2);
    for (let i = 0; i < lod.idxCount; i++) idxBuf.writeUInt16LE(lod.idx[i], i * 2);
    chunks.push(idxBuf);
    pad4();
    stats.push(`${lod.vertCount}v/${lod.idxCount / 3}t`);
  }
  console.log(
    arch.file.padEnd(28),
    'pivots:',
    [shL.x, shL.y, elL.y, hipL.x, knL.y].map((v) => +v.toFixed(2)),
    'LODs:',
    stats.join(', '),
  );
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT, out);
console.log(`Wrote ${OUT} (${(out.length / 1024).toFixed(1)} KB)`);
