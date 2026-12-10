#!/usr/bin/env node
/**
 * Converts realistic CC0 human GLBs from mint.gg into a single compact binary
 * (`public/models/crowd.bin`) with two LODs per archetype, natural arms-down rest pose,
 * texture-guided semantic part IDs, and smooth anatomical limb weights.
 *
 * Usage: node scripts/build-crowd-assets.mjs [source-dir]
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

await MeshoptDecoder.ready;
await MeshoptSimplifier.ready;

const SRC = process.argv[2] ?? '/tmp/mint';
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
  TIE: 10,
};

// Index 2 is SUIT_ARCHETYPE_INDEX in src/render/crowd.ts; indices 6-7 are female.
const ARCHETYPES = [
  { file: 'realistic-bearded-man.glb', height: 1.79, female: false, suit: false },
  { file: 'realistic-bald-man.glb', height: 1.81, female: false, suit: false },
  { file: 'groom-in-black-tuxedo.glb', height: 1.79, female: false, suit: true },
  { file: 'realistic-young-arab-man.glb', height: 1.77, female: false, suit: false },
  { file: 'realistic-man.glb', height: 1.8, female: false, suit: false },
  { file: 'realistic-male-character.glb', height: 1.78, female: false, suit: false },
  { file: 'realistic-female-character.glb', height: 1.66, female: true, suit: false },
  { file: 'woman-in-casual-clothes.glb', height: 1.67, female: true, suit: false },
];

const LOD_TARGETS = [1250, 520];
const POS_SCALE = 4096;
const FLOOR_Y = -0.76;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function classifyPart(nx, ny, nz, r, g, b, arch) {
  // nx, ny, nz in normalized standing coordinates (y in 0..H, feet at 0).
  const H = arch.height;
  const yf = ny / H; // 0 = sole, 1 = crown
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0.01 ? (maxC - minC) / maxC : 0;
  const isSkinColor = r > g * 1.04 && g > b * 1.02 && lum > 0.16 && lum < 0.88 && sat > 0.09 && sat < 0.65;

  // Shoes
  if (yf < 0.068) return PART.SHOES;

  // Head / Hair / Face
  if (yf > 0.84) {
    // Back or top of head, or dark hair/beard regions.
    if (yf > 0.945 && !isSkinColor) return PART.HAIR;
    if (nz < -0.015 && !isSkinColor) return PART.HAIR;
    if (yf > 0.89 && lum < 0.26) return PART.HAIR;
    if (!isSkinColor && lum < 0.24) return PART.HAIR;
    // Female long hair draping around neck/back.
    if (arch.female && nz < 0.02 && !isSkinColor) return PART.HAIR;
    return PART.SKIN;
  }

  // Long hair behind upper back for female archetypes.
  if (arch.female && yf > 0.72 && nz < -0.055 && !isSkinColor && lum < 0.42) {
    return PART.HAIR;
  }

  // Neck
  if (yf > 0.81 && Math.abs(nx) < 0.075) {
    if (isSkinColor) return PART.SKIN;
  }

  // Hands / bare forearms
  if (Math.abs(nx) > 0.19 && yf > 0.4 && yf < 0.68 && isSkinColor) {
    return PART.SKIN;
  }

  // Suit archetype: separate white dress shirt chest V and dark tie.
  if (arch.suit && yf >= 0.56 && yf <= 0.83 && nz > 0.03 && Math.abs(nx) < 0.09) {
    if (Math.abs(nx) < 0.025 && yf > 0.62 && yf < 0.81 && lum < 0.35) {
      return PART.TIE;
    }
    if (lum > 0.52 && sat < 0.18) {
      return PART.ACCENT;
    }
  }

  // Pants / Lower body
  if (yf < 0.525) return PART.PANTS;

  // Shirt / Jacket
  return PART.SHIRT;
}

function computeLimbRig(x, ny, H, female) {
  // Returns [limbId (0..4), limbW (0..1), lowerW (0..1)]
  // 0 = torso/head, 1 = left arm (+X), 2 = right arm (-X), 3 = left leg (+X), 4 = right leg (-X)
  const yf = ny / H;
  const ax = Math.abs(x);

  // Arms: strictly outside torso width, between fingertips (~0.43 H) and shoulder (~0.83 H).
  const baseTorsoHalf = female ? 0.165 : 0.192;
  const armSideX = baseTorsoHalf + smoothstep(0.68, 0.81, yf) * 0.025;
  if (yf > 0.42 && yf < 0.84 && ax > armSideX) {
    const limbId = x >= 0 ? 1 : 2;
    const limbW = smoothstep(armSideX, armSideX + 0.045, ax) * (1 - smoothstep(0.8, 0.84, yf));
    const lowerW = limbW * (1 - smoothstep(0.59, 0.66, yf));
    return [limbId, limbW, lowerW];
  }

  // Legs: below hip (~0.52 H).
  if (yf < 0.53) {
    const limbId = x >= 0 ? 3 : 4;
    const limbW = 1 - smoothstep(0.46, 0.53, yf);
    const lowerW = limbW * (1 - smoothstep(0.24, 0.3, yf));
    return [limbId, limbW, lowerW];
  }

  return [0, 0, 0];
}

function weldVertices(verts, tris) {
  const map = new Map();
  const outVerts = [];
  const remap = new Int32Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    const key = `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = outVerts.length;
      map.set(key, idx);
      outVerts.push(v);
    }
    remap[i] = idx;
  }
  const outTris = [];
  for (let i = 0; i < tris.length; i += 3) {
    const a = remap[tris[i]];
    const b = remap[tris[i + 1]];
    const c = remap[tris[i + 2]];
    if (a !== b && b !== c && a !== c) outTris.push(a, b, c);
  }
  return { verts: outVerts, tris: outTris };
}

function simplifyMesh(verts, tris, targetTris, H) {
  const posArr = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    posArr[i * 3] = verts[i].x;
    posArr[i * 3 + 1] = verts[i].y;
    posArr[i * 3 + 2] = verts[i].z;
  }
  const idxArr = new Uint32Array(tris);
  const [simplified] = MeshoptSimplifier.simplify(idxArr, posArr, 3, targetTris * 3, 0.15);

  // First compact used vertices and compute smooth normals.
  const remap = new Int32Array(verts.length).fill(-1);
  const tmpVerts = [];
  const tmpIdx = [];
  for (let i = 0; i < simplified.length; i += 3) {
    const ia = simplified[i],
      ib = simplified[i + 1],
      ic = simplified[i + 2];
    const va = verts[ia],
      vb = verts[ib],
      vc = verts[ic];
    // Drop fused photogrammetry bridge triangles between arm and torso/hip strictly below the
    // armpit (avgYf < 0.67) so shoulder connections stay intact at every LOD while raising arms
    // never stretches a "bat-wing" web from the waist/hip.
    const limbs = [va.limbId, vb.limbId, vc.limbId];
    const hasArm = limbs.some((l) => l === 1 || l === 2);
    const hasNonArm = limbs.some((l) => l === 0 || l === 3 || l === 4);
    const avgYf = ((va.y + vb.y + vc.y) / 3 - FLOOR_Y) / H;
    const wSpan = Math.max(va.limbW, vb.limbW, vc.limbW) - Math.min(va.limbW, vb.limbW, vc.limbW);
    if (hasArm && ((hasNonArm && avgYf < 0.67) || (wSpan > 0.72 && avgYf < 0.68))) continue;

    for (const old of [ia, ib, ic]) {
      let nv = remap[old];
      if (nv === -1) {
        nv = tmpVerts.length;
        remap[old] = nv;
        const v = verts[old];
        tmpVerts.push({ ...v, nx: 0, ny: 0, nz: 0 });
      }
      tmpIdx.push(nv);
    }
  }

  for (let i = 0; i < tmpIdx.length; i += 3) {
    const a = tmpVerts[tmpIdx[i]];
    const b = tmpVerts[tmpIdx[i + 1]];
    const c = tmpVerts[tmpIdx[i + 2]];
    const abx = b.x - a.x,
      aby = b.y - a.y,
      abz = b.z - a.z;
    const acx = c.x - a.x,
      acy = c.y - a.y,
      acz = c.z - a.z;
    const fnx = aby * acz - abz * acy;
    const fny = abz * acx - abx * acz;
    const fnz = abx * acy - aby * acx;
    a.nx += fnx;
    a.ny += fny;
    a.nz += fnz;
    b.nx += fnx;
    b.ny += fny;
    b.nz += fnz;
    c.nx += fnx;
    c.ny += fny;
    c.nz += fnz;
  }
  for (const v of tmpVerts) {
    const len = Math.hypot(v.nx, v.ny, v.nz) || 1;
    const rx = (v.nx / len) * 0.55 + v.onx * 0.45;
    const ry = (v.ny / len) * 0.55 + v.ony * 0.45;
    const rz = (v.nz / len) * 0.55 + v.onz * 0.45;
    const rlen = Math.hypot(rx, ry, rz) || 1;
    v.nx = rx / rlen;
    v.ny = ry / rlen;
    v.nz = rz / rlen;
  }

  // Split vertices across semantic `part` boundaries so every triangle has a single uniform `part`
  // ID (prevents GPU interpolation from passing through PART.SKIN = 1 between SHIRT = 0 and PANTS = 2).
  const outVerts = [];
  const outIdx = new Uint16Array(tmpIdx.length);
  const splitMap = new Map();
  for (let i = 0; i < tmpIdx.length; i += 3) {
    const ia = tmpIdx[i],
      ib = tmpIdx[i + 1],
      ic = tmpIdx[i + 2];
    const pa = tmpVerts[ia].part,
      pb = tmpVerts[ib].part,
      pc = tmpVerts[ic].part;
    const triPart = pa === pb || pa === pc ? pa : pb === pc ? pb : pa;
    for (let k = 0; k < 3; k++) {
      const vi = tmpIdx[i + k];
      const key = `${vi}:${triPart}`;
      let nv = splitMap.get(key);
      if (nv === undefined) {
        nv = outVerts.length;
        splitMap.set(key, nv);
        outVerts.push({ ...tmpVerts[vi], part: triPart });
      }
      outIdx[i + k] = nv;
    }
  }
  return { verts: outVerts, idx: outIdx };
}

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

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
  const doc = await io.read(path.join(SRC, arch.file));
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const posAttr = prim.getAttribute('POSITION');
  const norAttr = prim.getAttribute('NORMAL');
  const uvAttr = prim.getAttribute('TEXCOORD_0');
  const idxAttr = prim.getIndices();

  // Decode baseColor texture to 256x256 for fast semantic part classification.
  const baseTex = prim.getMaterial()?.getBaseColorTexture();
  const S = 256;
  let texRaw = null;
  if (baseTex?.getImage()) {
    texRaw = await sharp(Buffer.from(baseTex.getImage())).resize(S, S).ensureAlpha().raw().toBuffer();
  }

  // Compute source bounds.
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  const tmp = [0, 0, 0];
  for (let i = 0; i < posAttr.getCount(); i++) {
    posAttr.getElement(i, tmp);
    if (tmp[0] < minX) minX = tmp[0];
    if (tmp[0] > maxX) maxX = tmp[0];
    if (tmp[1] < minY) minY = tmp[1];
    if (tmp[1] > maxY) maxY = tmp[1];
    if (tmp[2] < minZ) minZ = tmp[2];
    if (tmp[2] > maxZ) maxZ = tmp[2];
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const scale = arch.height / (maxY - minY);
  const H = arch.height;

  // Symmetric positive-side pivots in seat-origin rest space (feet at FLOOR_Y = -0.76).
  const pivots = [
    arch.female ? 0.175 : 0.205, // shoulderX
    FLOOR_Y + H * 0.8, // shoulderY
    arch.female ? 0.205 : 0.235, // elbowX
    FLOOR_Y + H * 0.64, // elbowY
    arch.female ? 0.095 : 0.098, // hipX
    FLOOR_Y + H * 0.51, // hipY
    arch.female ? 0.095 : 0.1, // kneeX
    FLOOR_Y + H * 0.275, // kneeY
  ];
  pushF32(pivots);

  const verts = [];
  const uv = [0, 0];
  const nrm = [0, 0, 0];
  for (let i = 0; i < posAttr.getCount(); i++) {
    posAttr.getElement(i, tmp);
    norAttr.getElement(i, nrm);
    const nx = (tmp[0] - cx) * scale;
    const ny = (tmp[1] - minY) * scale;
    const nz = (tmp[2] - cz) * scale;

    let r = 0.5,
      g = 0.5,
      b = 0.5;
    if (texRaw && uvAttr) {
      uvAttr.getElement(i, uv);
      const px = clamp(Math.floor((((uv[0] % 1) + 1) % 1) * S), 0, S - 1);
      const py = clamp(Math.floor((((uv[1] % 1) + 1) % 1) * S), 0, S - 1);
      const off = (py * S + px) * 4;
      r = texRaw[off] / 255;
      g = texRaw[off + 1] / 255;
      b = texRaw[off + 2] / 255;
    }

    const part = classifyPart(nx, ny, nz, r, g, b, arch);
    const [limbId, limbW, lowerW] = computeLimbRig(nx, ny, H, arch.female);
    verts.push({
      x: nx,
      y: FLOOR_Y + ny,
      z: nz,
      onx: nrm[0],
      ony: nrm[1],
      onz: nrm[2],
      part,
      limbId,
      limbW,
      lowerW,
    });
  }

  const tris = [];
  for (let i = 0; i < idxAttr.getCount(); i++) {
    tris.push(idxAttr.getScalar(i));
  }
  const welded = weldVertices(verts, tris);
  const actualCounts = [];

  for (const targetTris of LOD_TARGETS) {
    const lod = simplifyMesh(welded.verts, welded.tris, targetTris, H);
    actualCounts.push(lod.idx.length / 3);
    const vCount = lod.verts.length;
    const iCount = lod.idx.length;
    pushU32(vCount, iCount);

    const posBuf = Buffer.alloc(vCount * 6);
    const norBuf = Buffer.alloc(vCount * 3);
    const rigBuf = Buffer.alloc(vCount * 4);
    for (let i = 0; i < vCount; i++) {
      const v = lod.verts[i];
      posBuf.writeInt16LE(clamp(Math.round(v.x * POS_SCALE), -32768, 32767), i * 6);
      posBuf.writeInt16LE(clamp(Math.round(v.y * POS_SCALE), -32768, 32767), i * 6 + 2);
      posBuf.writeInt16LE(clamp(Math.round(v.z * POS_SCALE), -32768, 32767), i * 6 + 4);
      norBuf.writeInt8(clamp(Math.round(v.nx * 127), -127, 127), i * 3);
      norBuf.writeInt8(clamp(Math.round(v.ny * 127), -127, 127), i * 3 + 1);
      norBuf.writeInt8(clamp(Math.round(v.nz * 127), -127, 127), i * 3 + 2);
      rigBuf[i * 4] = v.part;
      rigBuf[i * 4 + 1] = v.limbId;
      rigBuf[i * 4 + 2] = clamp(Math.round(v.limbW * 255), 0, 255);
      rigBuf[i * 4 + 3] = clamp(Math.round(v.lowerW * 255), 0, 255);
    }
    const idxBuf = Buffer.alloc(iCount * 2);
    for (let i = 0; i < iCount; i++) idxBuf.writeUInt16LE(lod.idx[i], i * 2);
    chunks.push(posBuf, norBuf, rigBuf, idxBuf);
    pad4();
  }
  console.log(`${arch.file.padEnd(32)} -> LODs ${actualCounts.join('/')} tris`);
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT, out);
console.log(`Wrote ${OUT} (${out.length} bytes)`);
