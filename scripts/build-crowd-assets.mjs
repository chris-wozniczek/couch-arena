#!/usr/bin/env node
/**
 * Builds `public/models/crowd.bin` + photogrammetry face atlases (`crowd-atlas.webp`,
 * `crowd-normal.webp`) for 8 realistic arena crowd archetypes with two LODs each:
 * - UV-seam-preserved photogrammetry heads from mint.gg on BOTH LOD 0 and LOD 1
 * - Watertight, anatomically lofted articulated bodies/arms/hands/legs with rigid per-segment
 *   rig weights (`limbW`/`lowerW` in {0, 1}) so cheering/clapping poses have zero triangle stretch,
 *   zero sleeve wedges, and zero seam holes at any distance or LOD.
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
const ATLAS_DIFFUSE_OUT = path.resolve('public/models/crowd-atlas.webp');
const ATLAS_NORMAL_OUT = path.resolve('public/models/crowd-normal.webp');
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;
const TILE_SIZE = 512;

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
  {
    file: 'realistic-bearded-man.glb',
    height: 1.79,
    female: false,
    suit: false,
    build: 1.04,
    shortSleeve: false,
  },
  {
    file: 'realistic-bald-man.glb',
    height: 1.81,
    female: false,
    suit: false,
    build: 1.08,
    shortSleeve: true,
  },
  {
    file: 'groom-in-black-tuxedo.glb',
    height: 1.79,
    female: false,
    suit: true,
    build: 1.0,
    shortSleeve: false,
  },
  {
    file: 'realistic-young-arab-man.glb',
    height: 1.77,
    female: false,
    suit: false,
    build: 0.96,
    shortSleeve: true,
  },
  { file: 'realistic-man.glb', height: 1.8, female: false, suit: false, build: 1.02, shortSleeve: false },
  {
    file: 'realistic-male-character.glb',
    height: 1.78,
    female: false,
    suit: false,
    build: 0.98,
    shortSleeve: false,
  },
  {
    file: 'realistic-female-character.glb',
    height: 1.66,
    female: true,
    suit: false,
    build: 0.88,
    shortSleeve: false,
  },
  {
    file: 'woman-in-casual-clothes.glb',
    height: 1.67,
    female: true,
    suit: false,
    build: 0.9,
    shortSleeve: true,
  },
];

const HEAD_TARGETS = [380, 175];
const POS_SCALE = 4096;
const FLOOR_Y = -0.76;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function classifyHeadPart(nx, ny, nz, r, g, b, arch) {
  const H = arch.height;
  const yf = ny / H;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0.01 ? (maxC - minC) / maxC : 0;
  const isSkinColor = r > g * 1.04 && g > b * 1.02 && lum > 0.16 && lum < 0.88 && sat > 0.09 && sat < 0.65;

  if (yf > 0.84) {
    if (yf > 0.945 && !isSkinColor) return PART.HAIR;
    if (nz < -0.015 && !isSkinColor) return PART.HAIR;
    if (yf > 0.89 && lum < 0.26) return PART.HAIR;
    if (!isSkinColor && lum < 0.24) return PART.HAIR;
    if (arch.female && nz < 0.02 && !isSkinColor) return PART.HAIR;
    return PART.SKIN;
  }
  if (arch.female && nz < -0.035 && !isSkinColor && lum < 0.45) return PART.HAIR;
  return PART.SKIN;
}

function weldHeadVertices(verts, tris, lodIdx) {
  const map = new Map();
  const outVerts = [];
  const remap = new Int32Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    const keepUvSeam = lodIdx === 0 || (v.part === PART.SKIN && v.z >= 0.0) || v.z >= 0.035;
    const uvQuant = lodIdx === 0 ? 2048 : 64;
    const key = keepUvSeam
      ? `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)},${Math.round(v.u * uvQuant)},${Math.round(v.v * uvQuant)}`
      : `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)}`;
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
    if (a === b || b === c || a === c) continue;
    outTris.push(a, b, c);
  }
  return { verts: outVerts, tris: outTris };
}

function simplifyHead(verts, tris, targetTris, lodIdx) {
  const posArr = new Float32Array(verts.length * 3);
  const attrArr = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    posArr[i * 3] = v.x;
    posArr[i * 3 + 1] = v.y;
    posArr[i * 3 + 2] = v.z;
    attrArr[i * 3] = v.u;
    attrArr[i * 3 + 1] = v.v;
    attrArr[i * 3 + 2] = v.part * 0.12;
  }
  const idxArr = new Uint32Array(tris);
  const uvW = lodIdx === 0 ? 0.5 : 0.25;
  const partW = lodIdx === 0 ? 0.6 : 0.3;
  const maxErr = lodIdx === 0 ? 0.25 : 1.5;
  const [simplified] = MeshoptSimplifier.simplifyWithAttributes(
    idxArr,
    posArr,
    3,
    attrArr,
    3,
    [uvW, uvW, partW],
    null,
    targetTris * 3,
    maxErr,
  );

  const remap = new Int32Array(verts.length).fill(-1);
  const tmpVerts = [];
  const tmpIdx = [];
  for (let i = 0; i < simplified.length; i += 3) {
    const ia = simplified[i],
      ib = simplified[i + 1],
      ic = simplified[i + 2];
    for (const old of [ia, ib, ic]) {
      let nv = remap[old];
      if (nv === -1) {
        nv = tmpVerts.length;
        remap[old] = nv;
        tmpVerts.push({ ...verts[old], nx: 0, ny: 0, nz: 0 });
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
    const rx = (v.nx / len) * 0.5 + v.onx * 0.5;
    const ry = (v.ny / len) * 0.5 + v.ony * 0.5;
    const rz = (v.nz / len) * 0.5 + v.onz * 0.5;
    const rlen = Math.hypot(rx, ry, rz) || 1;
    v.nx = rx / rlen;
    v.ny = ry / rlen;
    v.nz = rz / rlen;
  }

  // Uniform part ID per triangle so GPU interpolation never passes through SKIN between parts.
  const outVerts = [];
  const outIdx = [];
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
      outIdx.push(nv);
    }
  }
  return { verts: outVerts, idx: outIdx };
}

/**
 * Generates a watertight, outward-facing closed anatomical loft along a sequence of elliptical
 * cross-section rings, with smooth vertex normals and exact rigid rig weights.
 */
function appendLoft(outVerts, outIdx, rings, radialSegs, opts) {
  const { limbId, limbW, lowerW, u, v, partFn, capBottom = true, capTop = true } = opts;
  const ringStart = [];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const base = outVerts.length;
    ringStart.push(base);
    for (let s = 0; s < radialSegs; s++) {
      const theta = (s / radialSegs) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      // Optional front (+Z) / back (-Z) asymmetry for natural chest/back contours.
      const rz = sin >= 0 ? (ring.rzFront ?? ring.rz) : (ring.rzBack ?? ring.rz);
      const x = ring.cx + cos * ring.rx;
      const y = ring.y;
      const z = ring.cz + sin * rz;
      const part = partFn ? partFn(x, y, z, r, theta) : (ring.part ?? PART.SHIRT);
      outVerts.push({ x, y, z, nx: 0, ny: 0, nz: 0, u, v, part, limbId, limbW, lowerW });
    }
  }

  const tris = [];
  const triParts = [];
  for (let r = 0; r < rings.length - 1; r++) {
    const a0 = ringStart[r];
    const b0 = ringStart[r + 1];
    const stripPart = rings[r].stripPart ?? rings[r].part;
    for (let s = 0; s < radialSegs; s++) {
      const sn = (s + 1) % radialSegs;
      const i00 = a0 + s;
      const i01 = a0 + sn;
      const i10 = b0 + s;
      const i11 = b0 + sn;
      // Assign both triangles of the quad the same part so collar/waist/cuff lines are crisp and straight.
      let qPart = stripPart;
      if (partFn) {
        const mx = (outVerts[i00].x + outVerts[i01].x + outVerts[i10].x + outVerts[i11].x) * 0.25;
        const my = (outVerts[i00].y + outVerts[i01].y + outVerts[i10].y + outVerts[i11].y) * 0.25;
        const mz = (outVerts[i00].z + outVerts[i01].z + outVerts[i10].z + outVerts[i11].z) * 0.25;
        qPart = partFn(mx, my, mz, r, ((s + 0.5) / radialSegs) * Math.PI * 2);
      }
      // Outward CCW winding when rings ascend in +Y (theta: 0=+X, PI/2=+Z, PI=-X, 3PI/2=-Z).
      tris.push(i00, i10, i01);
      triParts.push(qPart ?? PART.SHIRT);
      tris.push(i01, i10, i11);
      triParts.push(qPart ?? PART.SHIRT);
    }
  }

  if (capBottom && rings.length > 0) {
    const r0 = rings[0];
    const cIdx = outVerts.length;
    const part = partFn ? partFn(r0.cx, r0.y, r0.cz, 0, 0) : (r0.part ?? PART.SHIRT);
    outVerts.push({
      x: r0.cx,
      y: r0.y - (r0.capDrop ?? 0),
      z: r0.cz,
      nx: 0,
      ny: -1,
      nz: 0,
      u,
      v,
      part,
      limbId,
      limbW,
      lowerW,
    });
    const a0 = ringStart[0];
    for (let s = 0; s < radialSegs; s++) {
      const sn = (s + 1) % radialSegs;
      tris.push(cIdx, a0 + s, a0 + sn);
      triParts.push(part);
    }
  }

  if (capTop && rings.length > 0) {
    const rl = rings[rings.length - 1];
    const cIdx = outVerts.length;
    const part = partFn ? partFn(rl.cx, rl.y, rl.cz, rings.length - 1, 0) : (rl.part ?? PART.SHIRT);
    outVerts.push({
      x: rl.cx,
      y: rl.y + (rl.capLift ?? 0),
      z: rl.cz,
      nx: 0,
      ny: 1,
      nz: 0,
      u,
      v,
      part,
      limbId,
      limbW,
      lowerW,
    });
    const b0 = ringStart[rings.length - 1];
    for (let s = 0; s < radialSegs; s++) {
      const sn = (s + 1) % radialSegs;
      tris.push(cIdx, b0 + sn, b0 + s);
      triParts.push(part);
    }
  }

  // Compute smooth normals for this watertight segment.
  const segStart = ringStart[0];
  for (let i = 0; i < tris.length; i += 3) {
    const a = outVerts[tris[i]];
    const b = outVerts[tris[i + 1]];
    const c = outVerts[tris[i + 2]];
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
  for (let i = segStart; i < outVerts.length; i++) {
    const vt = outVerts[i];
    const len = Math.hypot(vt.nx, vt.ny, vt.nz) || 1;
    vt.nx /= len;
    vt.ny /= len;
    vt.nz /= len;
  }

  // Enforce uniform part ID per triangle without blending SKIN across SHIRT/PANTS seams.
  const splitMap = new Map();
  for (let i = 0; i < tris.length; i += 3) {
    const triPart = triParts[i / 3];
    for (const vi of [tris[i], tris[i + 1], tris[i + 2]]) {
      if (outVerts[vi].part === triPart) {
        outIdx.push(vi);
      } else {
        const key = `${vi}:${triPart}`;
        let nv = splitMap.get(key);
        if (nv === undefined) {
          nv = outVerts.length;
          splitMap.set(key, nv);
          outVerts.push({ ...outVerts[vi], part: triPart });
        }
        outIdx.push(nv);
      }
    }
  }
}

/**
 * Builds a complete watertight articulated body (torso + neck bridge + upper/lower arms +
 * sculpted cheering hands/fists + thighs + shins/shoes) tailored to each archetype's proportions.
 * Every limb segment is a closed-cap anatomical solid overlapping its parent socket so joint
 * rotations produce 0.00% triangle stretch and zero gaps at any angle.
 */
function buildArticulatedBody(arch, pivots, lodIdx, neckCtr, tileU, tileV) {
  const fine = lodIdx === 0;
  const H = arch.height;
  const b = arch.build;
  const fem = arch.female;
  const verts = [];
  const idx = [];

  const [shoulderX, shoulderY, elbowX, elbowY, hipX, hipY, kneeX, kneeY] = pivots;
  const yOf = (f) => FLOOR_Y + H * f;
  const neckX = clamp(neckCtr[0], -0.02, 0.02);
  const neckZ = clamp(neckCtr[1], -0.02, 0.025);

  // 1. Torso + pelvis + neck socket (limbId = 0, rigid with upper body lean).
  const torsoPart = (x, y, z) => {
    const yf = (y - FLOOR_Y) / H;
    if (yf < 0.535) return PART.PANTS;
    if (yf > 0.838) return PART.SKIN;
    if (arch.suit && yf >= 0.72 && yf <= 0.838 && z > 0.06) {
      if (Math.abs(x) < 0.018 && yf < 0.82) return PART.TIE;
      if (Math.abs(x) < 0.044 * (0.45 + ((yf - 0.72) / 0.118) * 0.65)) return PART.ACCENT;
    }
    return PART.SHIRT;
  };
  const torsoRings = fine
    ? [
        { y: yOf(0.475), cx: 0, cz: 0.0, rx: (fem ? 0.155 : 0.158) * b, rz: 0.105 * b, capDrop: 0.025 },
        { y: yOf(0.535), cx: 0, cz: 0.004, rx: (fem ? 0.162 : 0.168) * b, rz: 0.112 * b },
        {
          y: yOf(0.615),
          cx: 0,
          cz: 0.008,
          rx: (fem ? 0.142 : 0.168) * b,
          rzFront: 0.115 * b,
          rzBack: 0.1 * b,
        },
        {
          y: yOf(0.71),
          cx: 0,
          cz: 0.008,
          rx: (fem ? 0.165 : 0.195) * b,
          rzFront: (fem ? 0.132 : 0.128) * b,
          rzBack: 0.108 * b,
        },
        {
          y: yOf(0.795),
          cx: 0,
          cz: 0.004,
          rx: (fem ? 0.185 : 0.218) * b,
          rzFront: 0.118 * b,
          rzBack: 0.108 * b,
        },
        { y: yOf(0.836), cx: neckX * 0.75, cz: neckZ * 0.75, rx: (fem ? 0.078 : 0.088) * b, rz: 0.072 * b },
        {
          y: yOf(0.862),
          cx: neckX,
          cz: neckZ,
          rx: (fem ? 0.056 : 0.064) * b,
          rz: (fem ? 0.056 : 0.064) * b,
          capLift: 0.015,
        },
      ]
    : [
        { y: yOf(0.48), cx: 0, cz: 0.0, rx: (fem ? 0.158 : 0.164) * b, rz: 0.108 * b, capDrop: 0.02 },
        { y: yOf(0.63), cx: 0, cz: 0.008, rx: (fem ? 0.148 : 0.172) * b, rz: 0.112 * b },
        { y: yOf(0.795), cx: 0, cz: 0.004, rx: (fem ? 0.185 : 0.218) * b, rz: 0.112 * b },
        {
          y: yOf(0.86),
          cx: neckX,
          cz: neckZ,
          rx: (fem ? 0.058 : 0.066) * b,
          rz: (fem ? 0.058 : 0.066) * b,
          capLift: 0.015,
        },
      ];
  appendLoft(verts, idx, torsoRings, fine ? 12 : 8, {
    limbId: 0,
    limbW: 0,
    lowerW: 0,
    u: tileU,
    v: tileV,
    partFn: torsoPart,
  });

  // 2. Left (+X, limbId=1) and Right (-X, limbId=2) articulated arms.
  // Each upper arm (limbW=1, lowerW=0) and forearm+hand (limbW=1, lowerW=1) is a closed
  // anatomical solid overlapping at the shoulder and elbow pivots -> 0% stretch at any pose.
  const armR = (fem ? 0.044 : 0.054) * b;
  const sleevePart = arch.shortSleeve ? PART.SKIN : PART.SHIRT;
  for (const side of [1, -1]) {
    const limbId = side === 1 ? 1 : 2;
    const sx = side * shoulderX;
    const ex = side * elbowX;
    const wx = side * (elbowX + 0.008);
    const wristY = yOf(0.495);
    const handY = yOf(0.435);

    const upperRings = fine
      ? [
          {
            y: elbowY - 0.018,
            cx: ex,
            cz: 0.0,
            rx: armR * 0.78,
            rz: armR * 0.78,
            capDrop: 0.018,
            part: sleevePart,
          },
          {
            y: elbowY + 0.03,
            cx: sx * 0.2 + ex * 0.8,
            cz: 0.0,
            rx: armR * 0.86,
            rz: armR * 0.88,
            part: sleevePart,
          },
          {
            y: shoulderY - 0.07,
            cx: sx * 0.75 + ex * 0.25,
            cz: 0.0,
            rx: armR * 1.0,
            rz: armR * 1.02,
            part: PART.SHIRT,
          },
          { y: shoulderY, cx: sx, cz: 0.0, rx: armR * 1.12, rz: armR * 1.12, part: PART.SHIRT },
          {
            y: shoulderY + 0.025,
            cx: sx - side * 0.015,
            cz: 0.0,
            rx: armR * 0.82,
            rz: armR * 0.85,
            capLift: 0.02,
            part: PART.SHIRT,
          },
        ]
      : [
          {
            y: elbowY - 0.015,
            cx: ex,
            cz: 0.0,
            rx: armR * 0.8,
            rz: armR * 0.8,
            capDrop: 0.015,
            part: sleevePart,
          },
          {
            y: shoulderY - 0.07,
            cx: sx * 0.7 + ex * 0.3,
            cz: 0.0,
            rx: armR * 0.98,
            rz: armR * 0.98,
            part: PART.SHIRT,
          },
          {
            y: shoulderY + 0.018,
            cx: sx - side * 0.01,
            cz: 0.0,
            rx: armR * 0.96,
            rz: armR * 0.96,
            capLift: 0.022,
            part: PART.SHIRT,
          },
        ];
    appendLoft(verts, idx, upperRings, fine ? 8 : 6, {
      limbId,
      limbW: 1,
      lowerW: 0,
      u: tileU,
      v: tileV,
    });

    const foreRings = fine
      ? [
          { y: handY, cx: wx, cz: 0.014, rx: armR * 0.62, rz: armR * 0.76, capDrop: 0.022, part: PART.SKIN },
          { y: handY + 0.032, cx: wx, cz: 0.012, rx: armR * 0.72, rz: armR * 0.88, part: PART.SKIN },
          { y: wristY, cx: wx, cz: 0.004, rx: armR * 0.56, rz: armR * 0.62, part: sleevePart },
          {
            y: (elbowY + wristY) * 0.5,
            cx: (ex + wx) * 0.5,
            cz: 0.002,
            rx: armR * 0.74,
            rz: armR * 0.76,
            part: sleevePart,
          },
          {
            y: elbowY + 0.014,
            cx: ex,
            cz: 0.0,
            rx: armR * 0.8,
            rz: armR * 0.8,
            capLift: 0.018,
            part: sleevePart,
          },
        ]
      : [
          {
            y: handY + 0.01,
            cx: wx,
            cz: 0.012,
            rx: armR * 0.68,
            rz: armR * 0.8,
            capDrop: 0.022,
            part: PART.SKIN,
          },
          { y: wristY, cx: wx, cz: 0.004, rx: armR * 0.58, rz: armR * 0.62, part: sleevePart },
          {
            y: elbowY + 0.012,
            cx: ex,
            cz: 0.0,
            rx: armR * 0.8,
            rz: armR * 0.8,
            capLift: 0.016,
            part: sleevePart,
          },
        ];
    appendLoft(verts, idx, foreRings, fine ? 8 : 6, {
      limbId,
      limbW: 1,
      lowerW: 1,
      u: tileU,
      v: tileV,
    });
  }

  // 3. Left (+X, limbId=3) and Right (-X, limbId=4) articulated legs + shoes.
  const legR = (fem ? 0.072 : 0.078) * b;
  for (const side of [1, -1]) {
    const limbId = side === 1 ? 3 : 4;
    const hx = side * hipX;
    const kx = side * kneeX;

    const thighRings = fine
      ? [
          {
            y: kneeY - 0.015,
            cx: kx,
            cz: 0.0,
            rx: legR * 0.72,
            rz: legR * 0.76,
            capDrop: 0.018,
            part: PART.PANTS,
          },
          {
            y: (hipY + kneeY) * 0.5,
            cx: (hx + kx) * 0.5,
            cz: 0.0,
            rx: legR * 0.88,
            rz: legR * 0.92,
            part: PART.PANTS,
          },
          {
            y: hipY + 0.015,
            cx: hx,
            cz: 0.0,
            rx: legR * 1.0,
            rz: legR * 1.02,
            capLift: 0.022,
            part: PART.PANTS,
          },
        ]
      : [
          {
            y: kneeY - 0.012,
            cx: kx,
            cz: 0.0,
            rx: legR * 0.72,
            rz: legR * 0.76,
            capDrop: 0.015,
            part: PART.PANTS,
          },
          {
            y: hipY + 0.015,
            cx: hx,
            cz: 0.0,
            rx: legR * 0.98,
            rz: legR * 1.0,
            capLift: 0.02,
            part: PART.PANTS,
          },
        ];
    appendLoft(verts, idx, thighRings, fine ? 7 : 4, {
      limbId,
      limbW: 1,
      lowerW: 0,
      u: tileU,
      v: tileV,
    });

    const shinRings = fine
      ? [
          {
            y: FLOOR_Y + 0.015,
            cx: kx,
            cz: 0.045,
            rx: legR * 0.56,
            rz: legR * 1.08,
            capDrop: 0.015,
            part: PART.SHOES,
          },
          { y: yOf(0.06), cx: kx, cz: 0.01, rx: legR * 0.52, rz: legR * 0.6, part: PART.SHOES },
          {
            y: (kneeY + yOf(0.06)) * 0.5,
            cx: kx,
            cz: 0.0,
            rx: legR * 0.64,
            rz: legR * 0.68,
            part: PART.PANTS,
          },
          {
            y: kneeY + 0.015,
            cx: kx,
            cz: 0.0,
            rx: legR * 0.72,
            rz: legR * 0.76,
            capLift: 0.018,
            part: PART.PANTS,
          },
        ]
      : [
          {
            y: FLOOR_Y + 0.02,
            cx: kx,
            cz: 0.04,
            rx: legR * 0.56,
            rz: legR * 1.02,
            capDrop: 0.015,
            part: PART.SHOES,
          },
          { y: yOf(0.065), cx: kx, cz: 0.008, rx: legR * 0.54, rz: legR * 0.6, part: PART.PANTS },
          {
            y: kneeY + 0.012,
            cx: kx,
            cz: 0.0,
            rx: legR * 0.72,
            rz: legR * 0.76,
            capLift: 0.015,
            part: PART.PANTS,
          },
        ];
    appendLoft(verts, idx, shinRings, fine ? 7 : 4, {
      limbId,
      limbW: 1,
      lowerW: 1,
      u: tileU,
      v: tileV,
    });
  }

  return { verts, idx };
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

// Header: 'CRWD', version 2 (includes per-vertex UVs into the 4x2 photogrammetry atlas), archetypeCount, lodCount.
pushU32(0x43525744, 2, ARCHETYPES.length, HEAD_TARGETS.length);

const diffuseComposites = [];
const normalComposites = [];

for (let archIdx = 0; archIdx < ARCHETYPES.length; archIdx++) {
  const arch = ARCHETYPES[archIdx];
  const col = archIdx % ATLAS_COLS;
  const row = Math.floor(archIdx / ATLAS_COLS);
  const doc = await io.read(path.join(SRC, arch.file));
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const posAttr = prim.getAttribute('POSITION');
  const norAttr = prim.getAttribute('NORMAL');
  const uvAttr = prim.getAttribute('TEXCOORD_0');
  const idxAttr = prim.getIndices();

  // Extract sharpened 512x512 diffuse & normal tiles for the 4x2 photogrammetry atlas.
  const mat = prim.getMaterial();
  const baseTex = mat?.getBaseColorTexture();
  const normTex = mat?.getNormalTexture();
  if (baseTex?.getImage()) {
    const tileDiff = await sharp(Buffer.from(baseTex.getImage()))
      .resize(TILE_SIZE, TILE_SIZE, { kernel: 'lanczos3' })
      .sharpen({ sigma: 0.75, m1: 0.9, m2: 1.4 })
      .png()
      .toBuffer();
    diffuseComposites.push({ input: tileDiff, left: col * TILE_SIZE, top: row * TILE_SIZE });
  }
  if (normTex?.getImage()) {
    const tileNorm = await sharp(Buffer.from(normTex.getImage()))
      .resize(TILE_SIZE, TILE_SIZE, { kernel: 'lanczos3' })
      .png()
      .toBuffer();
    normalComposites.push({ input: tileNorm, left: col * TILE_SIZE, top: row * TILE_SIZE });
  }

  // Decode baseColor texture to 256x256 for fast semantic head/hair classification.
  const S = 256;
  let texRaw = null;
  if (baseTex?.getImage()) {
    texRaw = await sharp(Buffer.from(baseTex.getImage())).resize(S, S).ensureAlpha().raw().toBuffer();
  }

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
  const b = arch.build;
  const pivots = [
    (arch.female ? 0.178 : 0.208) * b, // shoulderX
    FLOOR_Y + H * 0.795, // shoulderY
    (arch.female ? 0.195 : 0.228) * b, // elbowX
    FLOOR_Y + H * 0.635, // elbowY
    (arch.female ? 0.092 : 0.098) * b, // hipX
    FLOOR_Y + H * 0.505, // hipY
    (arch.female ? 0.092 : 0.1) * b, // kneeX
    FLOOR_Y + H * 0.275, // kneeY
  ];
  pushF32(pivots);

  const allVerts = [];
  const uv = [0, 0];
  const nrm = [0, 0, 0];
  const gutter = 2 / TILE_SIZE;
  const tileU = (col + 0.5) / ATLAS_COLS;
  const tileV = (row + 0.5) / ATLAS_ROWS;
  let neckSumX = 0,
    neckSumZ = 0,
    neckCount = 0;

  for (let i = 0; i < posAttr.getCount(); i++) {
    posAttr.getElement(i, tmp);
    norAttr.getElement(i, nrm);
    const nx = (tmp[0] - cx) * scale;
    const ny = (tmp[1] - minY) * scale;
    const nz = (tmp[2] - cz) * scale;
    const yf = ny / H;
    if (yf > 0.82 && yf < 0.86 && Math.abs(nx) < 0.1) {
      neckSumX += nx;
      neckSumZ += nz;
      neckCount++;
    }

    let r = 0.5,
      g = 0.5,
      bCol = 0.5;
    let au = tileU;
    let av = tileV;
    if (uvAttr) {
      uvAttr.getElement(i, uv);
      const lu = ((uv[0] % 1) + 1) % 1;
      const lv = ((uv[1] % 1) + 1) % 1;
      au = (col + clamp(lu, gutter, 1 - gutter)) / ATLAS_COLS;
      av = (row + clamp(lv, gutter, 1 - gutter)) / ATLAS_ROWS;
      if (texRaw) {
        const px = clamp(Math.floor(lu * S), 0, S - 1);
        const py = clamp(Math.floor(lv * S), 0, S - 1);
        const off = (py * S + px) * 4;
        r = texRaw[off] / 255;
        g = texRaw[off + 1] / 255;
        bCol = texRaw[off + 2] / 255;
      }
    }

    const part = classifyHeadPart(nx, ny, nz, r, g, bCol, arch);
    allVerts.push({
      x: nx,
      y: FLOOR_Y + ny,
      z: nz,
      onx: nrm[0],
      ony: nrm[1],
      onz: nrm[2],
      u: au,
      v: av,
      part,
      limbId: 0,
      limbW: 0,
      lowerW: 0,
    });
  }

  // Extract ONLY the photogrammetry head/neck (+ female long back hair) triangles.
  const headVerts = [];
  const headTris = [];
  const headRemap = new Int32Array(allVerts.length).fill(-1);
  for (let i = 0; i < idxAttr.getCount(); i += 3) {
    const a = idxAttr.getScalar(i);
    const bIdx = idxAttr.getScalar(i + 1);
    const c = idxAttr.getScalar(i + 2);
    const va = allVerts[a],
      vb = allVerts[bIdx],
      vc = allVerts[c];
    const avgYf = ((va.y + vb.y + vc.y) / 3 - FLOOR_Y) / H;
    const avgX = Math.abs((va.x + vb.x + vc.x) / 3);
    const avgZ = (va.z + vb.z + vc.z) / 3;
    const isHead = avgYf >= 0.842 && avgX < 0.118;
    const isLongHair =
      arch.female && avgYf >= 0.785 && avgX < 0.125 && avgZ < -0.025 && va.part === PART.HAIR;
    if (!isHead && !isLongHair) continue;
    for (const old of [a, bIdx, c]) {
      let nv = headRemap[old];
      if (nv === -1) {
        nv = headVerts.length;
        headRemap[old] = nv;
        headVerts.push(allVerts[old]);
      }
      headTris.push(nv);
    }
  }

  const neckCtr = neckCount > 0 ? [neckSumX / neckCount, neckSumZ / neckCount] : [0, 0];
  const actualCounts = [];

  for (let l = 0; l < HEAD_TARGETS.length; l++) {
    const weldedHead = weldHeadVertices(headVerts, headTris, l);
    const headLod = simplifyHead(weldedHead.verts, weldedHead.tris, HEAD_TARGETS[l], l);
    const bodyLod = buildArticulatedBody(arch, pivots, l, neckCtr, tileU, tileV);

    // Combine simplified photogrammetry head + watertight articulated body into one mesh.
    const verts = [...headLod.verts, ...bodyLod.verts];
    const bodyOffset = headLod.verts.length;
    const idx = new Uint16Array(headLod.idx.length + bodyLod.idx.length);
    for (let i = 0; i < headLod.idx.length; i++) idx[i] = headLod.idx[i];
    for (let i = 0; i < bodyLod.idx.length; i++) idx[headLod.idx.length + i] = bodyLod.idx[i] + bodyOffset;

    actualCounts.push(`${headLod.idx.length / 3}+${bodyLod.idx.length / 3}=${idx.length / 3}`);
    const vCount = verts.length;
    const iCount = idx.length;
    pushU32(vCount, iCount);

    const posBuf = Buffer.alloc(vCount * 6);
    const norBuf = Buffer.alloc(vCount * 3);
    const rigBuf = Buffer.alloc(vCount * 4);
    const uvBuf = Buffer.alloc(vCount * 4);
    for (let i = 0; i < vCount; i++) {
      const v = verts[i];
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
      uvBuf.writeUInt16LE(clamp(Math.round(v.u * 65535), 0, 65535), i * 4);
      uvBuf.writeUInt16LE(clamp(Math.round(v.v * 65535), 0, 65535), i * 4 + 2);
    }
    const idxBuf = Buffer.alloc(iCount * 2);
    for (let i = 0; i < iCount; i++) idxBuf.writeUInt16LE(idx[i], i * 2);
    chunks.push(posBuf, norBuf, rigBuf, uvBuf, idxBuf);
    pad4();
  }
  console.log(`${arch.file.padEnd(32)} -> LODs ${actualCounts.join(' / ')} tris`);
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT, out);
console.log(`Wrote ${OUT} (${out.length} bytes)`);

const atlasW = ATLAS_COLS * TILE_SIZE;
const atlasH = ATLAS_ROWS * TILE_SIZE;
await sharp({
  create: { width: atlasW, height: atlasH, channels: 4, background: { r: 128, g: 112, b: 96, alpha: 255 } },
})
  .composite(diffuseComposites)
  .webp({ quality: 86, effort: 5 })
  .toFile(ATLAS_DIFFUSE_OUT);

await sharp({
  create: { width: atlasW, height: atlasH, channels: 4, background: { r: 128, g: 128, b: 255, alpha: 255 } },
})
  .composite(normalComposites)
  .webp({ quality: 82, effort: 5 })
  .toFile(ATLAS_NORMAL_OUT);

console.log(
  `Wrote ${ATLAS_DIFFUSE_OUT} (${fs.statSync(ATLAS_DIFFUSE_OUT).size} bytes) and ${ATLAS_NORMAL_OUT} (${fs.statSync(ATLAS_NORMAL_OUT).size} bytes)`,
);
