#!/usr/bin/env node
/**
 * Builds the rigged, PBR-textured boxing referee (`public/models/referee.glb`) from the CC0
 * realistic adult male base (`realistic-human.glb` from mint.gg).
 *
 * - Normalizes height to 1.80 m with feet planted cleanly on y = 0, facing +Z.
 * - Recolors the white shirt to championship powder-blue with a button placket, pearl buttons,
 *   and a navy/gold boxing commission chest badge; tailors trousers to dark charcoal slacks.
 * - Adds sculpted 3D accessories (dress collar, black silk bow tie, leather belt + silver buckle,
 *   and wristwatch) skinned to the matching bones.
 * - Skins the mesh cleanly to a 17-bone humanoid skeleton and compresses with Meshopt + WebP.
 *
 * Usage: node scripts/build-referee-asset.mjs [input-glb] [output-glb]
 */
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import * as THREE from 'three';

await MeshoptEncoder.ready;

const INPUT = process.argv[2] ?? '/tmp/mint/realistic-human.glb';
const OUTPUT = path.resolve(process.argv[3] ?? 'public/models/referee.glb');
const TARGET_HEIGHT = 1.8;
const TEX_SIZE = 2048;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Deterministic fast 2D hash in [0, 1] for subtle skin pores, stubble, and cloth weave. */
const hash2 = (x, y) => {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return h - Math.floor(h);
};

// 17-bone humanoid hierarchy (world-space rest positions for 1.80 m figure, feet at y = 0, facing +Z).
const BONE_DEFS = [
  { name: 'pelvis', parent: -1, pos: [0, 0.94, -0.02] },
  { name: 'spine', parent: 0, pos: [0, 1.09, -0.02] },
  { name: 'chest', parent: 1, pos: [0, 1.29, -0.02] },
  { name: 'neck', parent: 2, pos: [0, 1.5, 0.0] },
  { name: 'head', parent: 3, pos: [0, 1.59, 0.01] },
  { name: 'upperArmL', parent: 2, pos: [0.185, 1.44, -0.025] },
  { name: 'lowerArmL', parent: 5, pos: [0.255, 1.18, -0.03] },
  { name: 'handL', parent: 6, pos: [0.3, 0.93, -0.01] },
  { name: 'upperArmR', parent: 2, pos: [-0.185, 1.44, -0.025] },
  { name: 'lowerArmR', parent: 8, pos: [-0.255, 1.18, -0.03] },
  { name: 'handR', parent: 9, pos: [-0.3, 0.93, -0.01] },
  { name: 'thighL', parent: 0, pos: [0.095, 0.9, -0.015] },
  { name: 'calfL', parent: 11, pos: [0.105, 0.48, -0.02] },
  { name: 'footL', parent: 12, pos: [0.11, 0.08, -0.01] },
  { name: 'thighR', parent: 0, pos: [-0.095, 0.9, -0.015] },
  { name: 'calfR', parent: 14, pos: [-0.105, 0.48, -0.02] },
  { name: 'footR', parent: 15, pos: [-0.11, 0.08, -0.01] },
];

const BONE = Object.fromEntries(BONE_DEFS.map((b, i) => [b.name, i]));

/** Computes smooth 4-bone skin weights for a vertex in normalized 1.80 m space. */
function computeSkinWeights(x, y, _z) {
  const weights = new Float32Array(BONE_DEFS.length);
  const absX = Math.abs(x);
  const isLeft = x >= 0;

  // Arm mask: placed in the measured 4-5.7 cm air gap between hips/waist and hanging arms/hands.
  const armThresholdX = y > 1.24 ? 0.172 : y > 1.08 ? 0.193 : y > 0.96 ? 0.214 : 0.228;
  const xHalfBand = y > 1.24 ? 0.024 : 0.008;
  const armMask =
    smoothstep(armThresholdX - xHalfBand, armThresholdX + xHalfBand, absX) *
    smoothstep(0.63, 0.68, y) *
    (1 - smoothstep(1.52, 1.58, y));

  if (armMask > 0.001) {
    const uIdx = isLeft ? BONE.upperArmL : BONE.upperArmR;
    const lIdx = isLeft ? BONE.lowerArmL : BONE.lowerArmR;
    const hIdx = isLeft ? BONE.handL : BONE.handR;
    const elbowBlend = 1 - smoothstep(1.12, 1.24, y);
    const wristBlend = 1 - smoothstep(0.9, 0.97, y);
    const wHand = wristBlend;
    const wLower = Math.max(0, elbowBlend - wristBlend);
    const wUpper = Math.max(0, 1 - elbowBlend);
    weights[uIdx] += armMask * wUpper;
    weights[lIdx] += armMask * wLower;
    weights[hIdx] += armMask * wHand;
  }

  const coreMask = 1 - armMask;
  if (coreMask > 0.001) {
    if (y >= 0.91) {
      // Torso / neck / head smooth blend.
      const wHead = smoothstep(1.54, 1.62, y);
      const wNeck = smoothstep(1.46, 1.53, y) * (1 - wHead);
      const wChest = smoothstep(1.16, 1.28, y) * (1 - smoothstep(1.46, 1.54, y));
      const wSpine = smoothstep(0.97, 1.07, y) * (1 - smoothstep(1.16, 1.28, y));
      const wPelvis = 1 - smoothstep(0.97, 1.07, y);
      weights[BONE.head] += coreMask * wHead;
      weights[BONE.neck] += coreMask * wNeck;
      weights[BONE.chest] += coreMask * wChest;
      weights[BONE.spine] += coreMask * wSpine;
      weights[BONE.pelvis] += coreMask * wPelvis;
    } else {
      // Legs / pelvis blend.
      const tIdx = isLeft ? BONE.thighL : BONE.thighR;
      const cIdx = isLeft ? BONE.calfL : BONE.calfR;
      const fIdx = isLeft ? BONE.footL : BONE.footR;
      const wPelvis = smoothstep(0.82, 0.91, y) * (1 - smoothstep(0.06, 0.14, absX) * 0.45);
      const legRem = 1 - wPelvis;
      const kneeBlend = 1 - smoothstep(0.42, 0.54, y);
      const ankleBlend = 1 - smoothstep(0.06, 0.12, y);
      weights[BONE.pelvis] += coreMask * wPelvis;
      weights[tIdx] += coreMask * legRem * (1 - kneeBlend);
      weights[cIdx] += coreMask * legRem * Math.max(0, kneeBlend - ankleBlend);
      weights[fIdx] += coreMask * legRem * ankleBlend;
    }
  }

  // Pick top 4 non-zero weights and normalize.
  const entries = [];
  for (let i = 0; i < weights.length; i++) {
    if (weights[i] > 1e-4) entries.push([i, weights[i]]);
  }
  entries.sort((a, b) => b[1] - a[1]);
  const top = entries.slice(0, 4);
  const sum = top.reduce((s, e) => s + e[1], 0) || 1;
  const joints = [0, 0, 0, 0];
  const wOut = [0, 0, 0, 0];
  for (let i = 0; i < top.length; i++) {
    joints[i] = top[i][0];
    wOut[i] = top[i][1] / sum;
  }
  if (!top.length) {
    joints[0] = BONE.pelvis;
    wOut[0] = 1;
  }
  return { joints, weights: wOut };
}

/** Rasterizes triangle world-Y/X/Z into a UV map so texture edits align accurately with 3D anatomy. */
function buildUvPositionMaps(positions, uvs, indices, size) {
  const mapX = new Float32Array(size * size);
  const mapY = new Float32Array(size * size).fill(-999);
  const mapZ = new Float32Array(size * size);

  const triCount = indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

    const u0 = uvs[i0 * 2] * (size - 1);
    const v0 = uvs[i0 * 2 + 1] * (size - 1);
    const u1 = uvs[i1 * 2] * (size - 1);
    const v1 = uvs[i1 * 2 + 1] * (size - 1);
    const u2 = uvs[i2 * 2] * (size - 1);
    const v2 = uvs[i2 * 2 + 1] * (size - 1);

    const minU = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1);
    const maxU = Math.min(size - 1, Math.ceil(Math.max(u0, u1, u2)) + 1);
    const minV = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1);
    const maxV = Math.min(size - 1, Math.ceil(Math.max(v0, v1, v2)) + 1);

    const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
    if (Math.abs(denom) < 1e-6) continue;

    const x0 = positions[i0 * 3],
      y0 = positions[i0 * 3 + 1],
      z0 = positions[i0 * 3 + 2];
    const x1 = positions[i1 * 3],
      y1 = positions[i1 * 3 + 1],
      z1 = positions[i1 * 3 + 2];
    const x2 = positions[i2 * 3],
      y2 = positions[i2 * 3 + 1],
      z2 = positions[i2 * 3 + 2];

    for (let py = minV; py <= maxV; py++) {
      for (let px = minU; px <= maxU; px++) {
        const w0 = ((v1 - v2) * (px - u2) + (u2 - u1) * (py - v2)) / denom;
        const w1 = ((v2 - v0) * (px - u2) + (u0 - u2) * (py - v2)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.06 || w1 < -0.06 || w2 < -0.06) continue;
        const idx = py * size + px;
        mapX[idx] = w0 * x0 + w1 * x1 + w2 * x2;
        mapY[idx] = w0 * y0 + w1 * y1 + w2 * y2;
        mapZ[idx] = w0 * z0 + w1 * z1 + w2 * z2;
      }
    }
  }
  return { mapX, mapY, mapZ };
}

/** Converts a Three.js BufferGeometry into a glTF-Transform Primitive skinned to fixed bones. */
function buildAccessoryPrimitive(doc, buffer, geom, material, boneWeights) {
  const nonIndexed = geom.index ? geom : geom;
  const posAttr = nonIndexed.getAttribute('position');
  const norAttr = nonIndexed.getAttribute('normal');
  const idxAttr = nonIndexed.getIndex();
  const count = posAttr.count;

  const joints = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < boneWeights.length && k < 4; k++) {
      joints[i * 4 + k] = boneWeights[k][0];
      weights[i * 4 + k] = boneWeights[k][1];
    }
  }

  const prim = doc.createPrimitive();
  prim.setAttribute(
    'POSITION',
    doc.createAccessor().setType('VEC3').setArray(new Float32Array(posAttr.array)).setBuffer(buffer),
  );
  prim.setAttribute(
    'NORMAL',
    doc.createAccessor().setType('VEC3').setArray(new Float32Array(norAttr.array)).setBuffer(buffer),
  );
  prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(joints).setBuffer(buffer));
  prim.setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(weights).setBuffer(buffer));
  if (idxAttr) {
    prim.setIndices(
      doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idxAttr.array)).setBuffer(buffer),
    );
  }
  prim.setMaterial(material);
  return prim;
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.encoder': MeshoptEncoder,
});
const doc = await io.read(INPUT);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const baseMesh = root.listMeshes()[0];
const basePrim = baseMesh.listPrimitives()[0];

// 1. Normalize mesh position so feet sit at y = 0, height = 1.80 m, centered X/Z.
const posAcc = basePrim.getAttribute('POSITION');
const uvAcc = basePrim.getAttribute('TEXCOORD_0');
const idxAcc = basePrim.getIndices();
const vCount = posAcc.getCount();
const posArr = new Float32Array(posAcc.getArray());
let minY = Infinity,
  maxY = -Infinity,
  minX = Infinity,
  maxX = -Infinity,
  minZ = Infinity,
  maxZ = -Infinity;
for (let i = 0; i < vCount; i++) {
  const x = posArr[i * 3],
    y = posArr[i * 3 + 1],
    z = posArr[i * 3 + 2];
  minX = Math.min(minX, x);
  maxX = Math.max(maxX, x);
  minY = Math.min(minY, y);
  maxY = Math.max(maxY, y);
  minZ = Math.min(minZ, z);
  maxZ = Math.max(maxZ, z);
}
const scale = TARGET_HEIGHT / (maxY - minY);
const cx = (minX + maxX) * 0.5;
const cz = (minZ + maxZ) * 0.5;
for (let i = 0; i < vCount; i++) {
  posArr[i * 3] = (posArr[i * 3] - cx) * scale;
  posArr[i * 3 + 1] = (posArr[i * 3 + 1] - minY) * scale;
  posArr[i * 3 + 2] = (posArr[i * 3 + 2] - cz) * scale;
}
posAcc.setArray(posArr);

// 2. Compute smooth 17-bone skinning weights.
const jointsArr = new Uint16Array(vCount * 4);
const weightsArr = new Float32Array(vCount * 4);
for (let i = 0; i < vCount; i++) {
  const { joints, weights } = computeSkinWeights(posArr[i * 3], posArr[i * 3 + 1], posArr[i * 3 + 2]);
  jointsArr.set(joints, i * 4);
  weightsArr.set(weights, i * 4);
}
basePrim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(jointsArr).setBuffer(buffer));
basePrim.setAttribute(
  'WEIGHTS_0',
  doc.createAccessor().setType('VEC4').setArray(weightsArr).setBuffer(buffer),
);

// 3. Recolor diffuse + ORM textures into authentic championship boxing referee attire.
const { mapX, mapY, mapZ } = buildUvPositionMaps(posArr, uvAcc.getArray(), idxAcc.getArray(), TEX_SIZE);
const textures = root.listTextures();
const diffuseTex = textures.find((t) => t.getName().toLowerCase().includes('diffuse')) ?? textures[0];
const ormTex = textures.find((t) => t.getName().toLowerCase().includes('orm')) ?? textures[1];
const normalTex = textures.find((t) => t.getName().toLowerCase().includes('normal')) ?? textures[2];

const diffRaw = await sharp(Buffer.from(diffuseTex.getImage()))
  .resize(TEX_SIZE, TEX_SIZE)
  .ensureAlpha()
  .raw()
  .toBuffer();
const ormRaw = await sharp(Buffer.from(ormTex.getImage()))
  .resize(TEX_SIZE, TEX_SIZE)
  .ensureAlpha()
  .raw()
  .toBuffer();
const normRaw = await sharp(Buffer.from(normalTex.getImage()))
  .resize(TEX_SIZE, TEX_SIZE)
  .ensureAlpha()
  .raw()
  .toBuffer();

for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
  const y = mapY[i];
  if (y < -100) continue;
  const x = mapX[i];
  const z = mapZ[i];
  const p = i * 4;
  const px = i % TEX_SIZE;
  const py = (i - px) / TEX_SIZE;
  const r = diffRaw[p] / 255;
  const g = diffRaw[p + 1] / 255;
  const b = diffRaw[p + 2] / 255;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const sat = Math.max(r, g, b) - Math.min(r, g, b);

  const isHand = y < 0.99 && Math.abs(x) > 0.22;
  const isSkinTone = r > b + 0.06 && r > g * 0.94 && sat > 0.065;
  const isHead = y > 1.51;
  const isHair = isHead && !isSkinTone && (y > 1.66 || z < 0.02 || lum < 0.34);

  if (y >= 0.94 && y <= 1.53 && !isHand && !(y > 1.46 && isSkinTone)) {
    // Shirt region: refined Undisputed steel chambray powder-blue dress shirt calibrated for bright overhead ring spots.
    if (lum > 0.38 && sat < 0.2) {
      const shade = clamp(lum / 0.88, 0.32, 1.08);
      // Fine woven chambray/oxford cloth micro-texture.
      const weave = (Math.sin(x * 780) * Math.sin(y * 780) * 0.5 + (hash2(px, py) - 0.5) * 0.6) * 0.028;
      let sr = (0.31 + weave) * shade;
      let sg = (0.45 + weave) * shade;
      let sb = (0.62 + weave) * shade;

      // Subtle vertical button placket seam down center front.
      if (z > 0.04 && Math.abs(x) < 0.017 && y < 1.475 && y > 0.96) {
        const edge = smoothstep(0.011, 0.017, Math.abs(x));
        const darken = 1 - edge * 0.18;
        sr *= darken;
        sg *= darken;
        sb *= darken;
        // Pearl buttons with tiny drop shadow every 7.4 cm.
        const btnSpacing = 0.074;
        const btnPhase = (((y - 1.0) % btnSpacing) + btnSpacing) % btnSpacing;
        const distBtn = Math.hypot(x, btnPhase - btnSpacing * 0.5);
        if (distBtn < 0.0085) {
          if (distBtn < 0.0062) {
            const btn = 1 - smoothstep(0.0038, 0.0062, distBtn);
            sr = sr * (1 - btn) + 0.86 * btn;
            sg = sg * (1 - btn) + 0.89 * btn;
            sb = sb * (1 - btn) + 0.93 * btn;
          } else {
            sr *= 0.78;
            sg *= 0.78;
            sb *= 0.78;
          }
        }
      }

      // Tailored left-chest dress pocket outline behind the commission crest.
      if (z > 0.05 && x > 0.042 && x < 0.128 && y > 1.225 && y < 1.345) {
        const nearEdge =
          Math.abs(x - 0.042) < 0.0035 ||
          Math.abs(x - 0.128) < 0.0035 ||
          Math.abs(y - 1.225) < 0.0035 ||
          Math.abs(y - 1.345) < 0.0045;
        if (nearEdge) {
          sr *= 0.82;
          sg *= 0.82;
          sb *= 0.82;
        }
      }

      // Left-chest boxing commission shield patch (anatomical left = +X).
      if (z > 0.05 && x > 0.052 && x < 0.118 && y > 1.252 && y < 1.33) {
        const bx = (x - 0.085) / 0.031;
        const by = (y - 1.291) / 0.036;
        const shield = bx * bx + by * by * (by < 0 ? 1.18 : 0.84);
        if (shield < 1.0) {
          if (shield > 0.72) {
            // Gold embroidered border.
            sr = 0.78 * shade;
            sg = 0.63 * shade;
            sb = 0.24 * shade;
          } else if (bx * bx + (by - 0.05) * (by - 0.05) < 0.18) {
            // Gold center crest.
            sr = 0.86 * shade;
            sg = 0.72 * shade;
            sb = 0.3 * shade;
          } else {
            // Deep navy commission shield background.
            sr = 0.05 * shade;
            sg = 0.085 * shade;
            sb = 0.18 * shade;
          }
        }
      }

      // Subtle collar shadow, armpit crease AO, and waist tuck shadow above the belt.
      const tuck = smoothstep(0.94, 1.0, y);
      const collarShadow = 1 - (1 - smoothstep(1.45, 1.495, y)) * 0.16 * smoothstep(1.43, 1.46, y);
      const pitAO =
        1 -
        smoothstep(0.12, 0.17, Math.abs(x)) * (1 - smoothstep(1.26, 1.36, Math.abs(y - 1.33) + 1.26)) * 0.18;
      const mul = (0.74 + 0.26 * tuck) * collarShadow * pitAO;
      diffRaw[p] = Math.round(clamp(sr * mul, 0, 1) * 255);
      diffRaw[p + 1] = Math.round(clamp(sg * mul, 0, 1) * 255);
      diffRaw[p + 2] = Math.round(clamp(sb * mul, 0, 1) * 255);
      // Crisp cotton fabric roughness (~0.86) and subtle woven normal perturbation.
      ormRaw[p] = Math.round(clamp(ormRaw[p] * mul, 120, 255));
      ormRaw[p + 1] = Math.round(clamp(ormRaw[p + 1] * 0.4 + 220 * 0.6, 195, 244));
      const wn = Math.round(Math.sin(x * 780) * 5 + Math.cos(y * 780) * 5);
      normRaw[p] = clamp(normRaw[p] + wn, 0, 255);
      normRaw[p + 1] = clamp(normRaw[p + 1] - wn, 0, 255);
    }
  } else if (y >= 0.085 && y < 0.96 && !isHand) {
    // Tailored deep charcoal/obsidian referee slacks with subtle twill texture.
    const shade = clamp(lum / 0.32, 0.4, 1.25);
    const twill = (hash2(px, py) - 0.5) * 0.012;
    diffRaw[p] = Math.round(clamp(0.068 * shade + twill, 0, 1) * 255);
    diffRaw[p + 1] = Math.round(clamp(0.072 * shade + twill, 0, 1) * 255);
    diffRaw[p + 2] = Math.round(clamp(0.086 * shade + twill, 0, 1) * 255);
    ormRaw[p + 1] = Math.round(clamp(224, 200, 242));
  } else if (y < 0.085) {
    // Polished black leather boxing-referee dress shoes.
    const shade = clamp(lum / 0.18, 0.45, 1.35);
    diffRaw[p] = Math.round(clamp(0.042 * shade, 0, 1) * 255);
    diffRaw[p + 1] = Math.round(clamp(0.044 * shade, 0, 1) * 255);
    diffRaw[p + 2] = Math.round(clamp(0.052 * shade, 0, 1) * 255);
    ormRaw[p + 1] = 74; // polished leather specular sheen
  } else if (isHair) {
    // Natural dark espresso hair with subtle silver temple flecks and matte-natural roughness.
    const strand = (hash2(Math.floor(px * 0.5), py) - 0.5) * 0.055;
    const temple =
      smoothstep(0.055, 0.078, Math.abs(x)) * smoothstep(1.62, 1.66, y) * (1 - smoothstep(1.69, 1.73, y));
    const silver = temple * (hash2(px, py) > 0.72 ? 0.14 : 0);
    diffRaw[p] = Math.round(clamp(r * 0.72 + strand + silver, 0.04, 0.45) * 255);
    diffRaw[p + 1] = Math.round(clamp(g * 0.68 + strand + silver, 0.035, 0.42) * 255);
    diffRaw[p + 2] = Math.round(clamp(b * 0.65 + strand + silver, 0.03, 0.4) * 255);
    ormRaw[p + 1] = 222; // matte hair, never shiny clay
  } else if (isSkinTone || isHand || (y > 1.5 && lum > 0.22)) {
    // Calibrated rich warm athletic skin tone matching the MetaHuman boxers under overhead ring spotlights.
    const pore = (hash2(px, py) - 0.5) * 0.032;
    let sr = r * 0.61 + 0.025 + pore;
    let sg = g * 0.52 + 0.012 + pore * 0.85;
    let sb = b * 0.45 + 0.005 + pore * 0.7;
    let rough = 144; // ~0.56 natural skin roughness

    if (isHead && z > 0.02) {
      // Anatomical facial depth: subtle eye-socket AO, brow contrast, lip tone, and refined 5-o'clock stubble.
      const eyeDistL = Math.hypot((x - 0.033) / 0.022, (y - 1.652) / 0.014);
      const eyeDistR = Math.hypot((x + 0.033) / 0.022, (y - 1.652) / 0.014);
      const eyeDist = Math.min(eyeDistL, eyeDistR);
      const socketAO = (1 - smoothstep(0.45, 1.35, eyeDist)) * 0.18;
      // Darken upper lash line / iris center for crisp gaze readability under spotlights.
      const pupil = (1 - smoothstep(0.18, 0.42, eyeDist)) * (lum < 0.52 ? 0.35 : 0.12);
      // Subtle under-jaw & neck shadow.
      const jawAO = (1 - smoothstep(1.535, 1.585, y)) * smoothstep(1.49, 1.535, y) * 0.16;
      // Subtle 5-o'clock stubble along lower cheeks/jaw/chin.
      const stubbleZone =
        smoothstep(1.56, 1.585, y) *
        (1 - smoothstep(1.615, 1.635, y)) *
        (1 - smoothstep(0.05, 0.078, Math.abs(x))) *
        smoothstep(0.03, 0.07, z);
      const stubble = stubbleZone * (0.075 + hash2(px, py) * 0.065);
      // Forehead & nose bridge subtle natural oil sheen (slightly lower roughness).
      const tZone =
        (1 - smoothstep(0.02, 0.055, Math.abs(x))) * smoothstep(1.625, 1.71, y) * smoothstep(0.05, 0.09, z);
      rough = Math.round(142 - tZone * 24 - (1 - smoothstep(0.2, 0.55, eyeDist)) * 45);
      const faceMul = 1 - socketAO - pupil - jawAO - stubble;
      sr *= faceMul;
      sg *= faceMul * (1 - stubble * 0.25);
      sb *= faceMul * (1 - stubble * 0.35);
    }

    diffRaw[p] = Math.round(clamp(sr, 0, 1) * 255);
    diffRaw[p + 1] = Math.round(clamp(sg, 0, 1) * 255);
    diffRaw[p + 2] = Math.round(clamp(sb, 0, 1) * 255);
    ormRaw[p + 1] = clamp(Math.round(ormRaw[p + 1] * 0.3 + rough * 0.7), 92, 178);
    // Subtle micro-pore normal bump on face/hands.
    const pn = Math.round((hash2(px, py) - 0.5) * 9);
    normRaw[p] = clamp(normRaw[p] + pn, 0, 255);
    normRaw[p + 1] = clamp(normRaw[p + 1] - pn, 0, 255);
  }
}

const diffuseWebp = await sharp(diffRaw, { raw: { width: TEX_SIZE, height: TEX_SIZE, channels: 4 } })
  .webp({ quality: 86 })
  .toBuffer();
const ormWebp = await sharp(ormRaw, { raw: { width: TEX_SIZE, height: TEX_SIZE, channels: 4 } })
  .webp({ quality: 84 })
  .toBuffer();
const normalWebp = await sharp(normRaw, { raw: { width: TEX_SIZE, height: TEX_SIZE, channels: 4 } })
  .webp({ quality: 86 })
  .toBuffer();

doc.createExtension(EXTTextureWebP).setRequired(true);
diffuseTex.setImage(new Uint8Array(diffuseWebp)).setMimeType('image/webp');
ormTex.setImage(new Uint8Array(ormWebp)).setMimeType('image/webp');
normalTex.setImage(new Uint8Array(normalWebp)).setMimeType('image/webp');

// 4. Add sculpted 3D referee accessories (collar + pointed flaps, bow tie, belt + silver buckle, chronograph watch).
const collarMat = doc
  .createMaterial('RefCollar')
  .setBaseColorFactor([0.29, 0.43, 0.59, 1])
  .setRoughnessFactor(0.86)
  .setMetallicFactor(0);
const bowtieMat = doc
  .createMaterial('RefBowtie')
  .setBaseColorFactor([0.028, 0.03, 0.038, 1])
  .setRoughnessFactor(0.32)
  .setMetallicFactor(0.06);
const leatherMat = doc
  .createMaterial('RefLeather')
  .setBaseColorFactor([0.038, 0.038, 0.045, 1])
  .setRoughnessFactor(0.32)
  .setMetallicFactor(0.05);
const buckleMat = doc
  .createMaterial('RefBuckle')
  .setBaseColorFactor([0.78, 0.8, 0.84, 1])
  .setRoughnessFactor(0.22)
  .setMetallicFactor(0.9);

// 4a. Folded dress shirt collar band + left/right pointed collar flaps framing the bow tie.
const collarGeo = new THREE.CylinderGeometry(0.072, 0.083, 0.044, 24, 1, false);
collarGeo.scale(1.02, 1, 1.12);
collarGeo.translate(0, 1.498, 0.008);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, collarGeo, collarMat, [
    [BONE.chest, 0.55],
    [BONE.neck, 0.45],
  ]),
);
for (const side of [-1, 1]) {
  const flapShape = new THREE.Shape();
  flapShape.moveTo(0, 0.022);
  flapShape.lineTo(side * 0.052, 0.016);
  flapShape.lineTo(side * 0.044, -0.024);
  flapShape.lineTo(side * 0.008, -0.014);
  flapShape.closePath();
  const flapGeo = new THREE.ExtrudeGeometry(flapShape, { depth: 0.004, bevelEnabled: false });
  flapGeo.rotateY(side * -0.34);
  flapGeo.translate(side * 0.012, 1.486, 0.07);
  baseMesh.addPrimitive(
    buildAccessoryPrimitive(doc, buffer, flapGeo, collarMat, [
      [BONE.chest, 0.6],
      [BONE.neck, 0.4],
    ]),
  );
}

// 4b. Sculpted 3D black silk bow tie (left/right wings + center knot) snug at front of collar.
const wingShape = new THREE.Shape();
wingShape.moveTo(-0.056, 0.023);
wingShape.quadraticCurveTo(-0.022, 0.014, -0.008, 0.008);
wingShape.lineTo(0.008, 0.008);
wingShape.quadraticCurveTo(0.022, 0.014, 0.056, 0.023);
wingShape.quadraticCurveTo(0.062, 0, 0.056, -0.023);
wingShape.quadraticCurveTo(0.022, -0.014, 0.008, -0.008);
wingShape.lineTo(-0.008, -0.008);
wingShape.quadraticCurveTo(-0.022, -0.014, -0.056, -0.023);
wingShape.quadraticCurveTo(-0.062, 0, -0.056, 0.023);
const bowtieGeo = new THREE.ExtrudeGeometry(wingShape, {
  depth: 0.012,
  bevelEnabled: true,
  bevelSegments: 2,
  bevelSize: 0.0025,
  bevelThickness: 0.0025,
});
bowtieGeo.translate(0, 1.488, 0.075);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, bowtieGeo, bowtieMat, [
    [BONE.chest, 0.65],
    [BONE.neck, 0.35],
  ]),
);

const knotGeo = new THREE.BoxGeometry(0.018, 0.022, 0.019);
knotGeo.translate(0, 1.488, 0.084);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, knotGeo, bowtieMat, [
    [BONE.chest, 0.65],
    [BONE.neck, 0.35],
  ]),
);

// 4c. Black leather belt + silver buckle around the waist.
const beltGeo = new THREE.TorusGeometry(0.156, 0.015, 8, 28);
beltGeo.rotateX(Math.PI / 2);
beltGeo.scale(1.06, 1.15, 0.78);
beltGeo.translate(0, 0.96, -0.012);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, beltGeo, leatherMat, [
    [BONE.pelvis, 0.75],
    [BONE.spine, 0.25],
  ]),
);

const buckleGeo = new THREE.BoxGeometry(0.044, 0.036, 0.012);
buckleGeo.translate(0, 0.96, 0.114);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, buckleGeo, buckleMat, [
    [BONE.pelvis, 0.75],
    [BONE.spine, 0.25],
  ]),
);

// 4d. Black sport wristwatch on left wrist.
const watchBandGeo = new THREE.TorusGeometry(0.034, 0.006, 6, 16);
watchBandGeo.rotateX(Math.PI / 2);
watchBandGeo.translate(0.296, 0.965, -0.012);
baseMesh.addPrimitive(
  buildAccessoryPrimitive(doc, buffer, watchBandGeo, leatherMat, [
    [BONE.lowerArmL, 0.7],
    [BONE.handL, 0.3],
  ]),
);

// 5. Build glTF skeleton & skin.
const scene = root.listScenes()[0];
const meshNode = root.listNodes().find((n) => n.getMesh() === baseMesh);
meshNode.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);

const jointNodes = BONE_DEFS.map((def) => doc.createNode(def.name));
const ibmData = new Float32Array(BONE_DEFS.length * 16);
for (let i = 0; i < BONE_DEFS.length; i++) {
  const def = BONE_DEFS[i];
  const node = jointNodes[i];
  if (def.parent === -1) {
    node.setTranslation(def.pos);
    scene.addChild(node);
  } else {
    const p = BONE_DEFS[def.parent].pos;
    node.setTranslation([def.pos[0] - p[0], def.pos[1] - p[1], def.pos[2] - p[2]]);
    jointNodes[def.parent].addChild(node);
  }
  const ibm = new THREE.Matrix4().makeTranslation(-def.pos[0], -def.pos[1], -def.pos[2]);
  ibmData.set(ibm.elements, i * 16);
}

const skin = doc.createSkin('RefereeSkin');
for (const jn of jointNodes) skin.addJoint(jn);
skin.setSkeleton(jointNodes[0]);
skin.setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(ibmData).setBuffer(buffer));
meshNode.setSkin(skin);

// 6. Optimize & write Meshopt-compressed GLB.
await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(OUTPUT, doc);
console.log(`Wrote ${OUTPUT} (${(await import('node:fs')).statSync(OUTPUT).size} bytes)`);
