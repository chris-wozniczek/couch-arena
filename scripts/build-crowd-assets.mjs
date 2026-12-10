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
  { file: 'realistic-bearded-man.glb', height: 1.79, female: false, suit: false },
  { file: 'realistic-bald-man.glb', height: 1.81, female: false, suit: false },
  { file: 'groom-in-black-tuxedo.glb', height: 1.79, female: false, suit: true },
  { file: 'realistic-young-arab-man.glb', height: 1.77, female: false, suit: false },
  { file: 'realistic-man.glb', height: 1.8, female: false, suit: false },
  { file: 'realistic-male-character.glb', height: 1.78, female: false, suit: false },
  { file: 'realistic-female-character.glb', height: 1.66, female: true, suit: false },
  { file: 'woman-in-casual-clothes.glb', height: 1.67, female: true, suit: false },
];

const LOD_TARGETS = [1250, 535];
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

  // Arms: strictly outside torso width, between fingertips (~0.43 H) and shoulder (~0.84 H).
  // Below the armpit (yf <= 0.72), the entire arm cross-section gets rigid limbW = 1.0 so the
  // inner and outer surfaces of the sleeve/forearm rotate together as one solid cylinder instead
  // of shearing into dark wedges. Smooth shoulder blending is restricted to the deltoid cap.
  const baseTorsoHalf = female ? 0.165 : 0.186;
  const armSideX = baseTorsoHalf + smoothstep(0.68, 0.81, yf) * 0.025;
  if (yf > 0.42 && yf < 0.84 && ax > armSideX) {
    const limbId = x >= 0 ? 1 : 2;
    const shoulderBlend = smoothstep(0.72, 0.78, yf);
    const xRamp = smoothstep(armSideX, armSideX + 0.04, ax);
    const topFade = 1 - smoothstep(0.8, 0.84, yf);
    const limbW = (1 - shoulderBlend + shoulderBlend * xRamp) * topFade;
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

function weldVertices(verts, tris, H, preserveAllHeadSeams) {
  // Preserve UV seams on the head/face (all head seams on LOD 0; front-face skin only on LOD 1
  // so high-poly hair UV seams never starve mid-row arms of triangles) and keep hanging arm
  // vertices separate from torso/hip vertices strictly below the armpit (yf < 0.72).
  const map = new Map();
  const outVerts = [];
  const remap = new Int32Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    const yf = (v.y - FLOOR_Y) / H;
    const keepUvSeam = preserveAllHeadSeams && yf > 0.78;
    const key = keepUvSeam
      ? `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)},${Math.round(v.u * 2048)},${Math.round(v.v * 2048)}`
      : yf < 0.72
        ? `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)},${v.limbId}`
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
    // Cut fused photogrammetry bridge triangles between hanging arms and torso/hips strictly below
    // the armpit (avgYf < 0.68) so male and female shoulder joints remain attached.
    const va = outVerts[a],
      vb = outVerts[b],
      vc = outVerts[c];
    const limbs = [va.limbId, vb.limbId, vc.limbId];
    const hasArm = limbs.some((l) => l === 1 || l === 2);
    const hasNonArm = limbs.some((l) => l === 0 || l === 3 || l === 4);
    const avgYf = ((va.y + vb.y + vc.y) / 3 - FLOOR_Y) / H;
    if (hasArm && hasNonArm && avgYf < 0.71) continue;
    outTris.push(a, b, c);
  }
  return { verts: outVerts, tris: outTris };
}

function deformPoseVertex(v, pivots, arm, elbow, spread) {
  let px = v.x,
    py = v.y,
    pz = v.z;
  const id = v.limbId;
  if (id !== 1 && id !== 2) return [px, py, pz];
  const side = id === 1 ? 1 : -1;
  // Exact rotX / rotZ formulas from src/render/crowd.ts archetypeRig.
  const bend = elbow * v.lowerW;
  const jy = pivots[3];
  {
    const dy = py - jy;
    const c = Math.cos(bend),
      s = Math.sin(bend);
    const ny = dy * c + pz * s;
    const nz = pz * c - dy * s;
    py = ny + jy;
    pz = nz;
  }
  const swing = arm * v.limbW;
  const abd = spread * v.limbW;
  const rx = side * pivots[0],
    ry = pivots[1];
  {
    const dx = px - rx,
      dy = py - ry;
    const cz = Math.cos(abd),
      sz = Math.sin(abd);
    const tx = dx * cz - dy * sz * side;
    const ty = dy * cz + dx * sz * side;
    const cx = Math.cos(swing),
      sx = Math.sin(swing);
    px = tx + rx;
    py = ty * cx + pz * sx + ry;
    pz = pz * cx - ty * sx;
  }
  return [px, py, pz];
}

function triangleStretches(va, vb, vc, pivots) {
  const restEdges = [
    Math.hypot(vb.x - va.x, vb.y - va.y, vb.z - va.z),
    Math.hypot(vc.x - vb.x, vc.y - vb.y, vc.z - vb.z),
    Math.hypot(va.x - vc.x, va.y - vc.y, va.z - vc.z),
  ];
  // Track each edge individually across both max cheering and clapping/idle elbow bend.
  for (const [arm, elbow, spread] of [
    [1.95, 0.45, 0.28],
    [0.68, 1.38, -0.14],
  ]) {
    const pa = deformPoseVertex(va, pivots, arm, elbow, spread);
    const pb = deformPoseVertex(vb, pivots, arm, elbow, spread);
    const pc = deformPoseVertex(vc, pivots, arm, elbow, spread);
    const poseEdges = [
      Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]),
      Math.hypot(pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]),
      Math.hypot(pa[0] - pc[0], pa[1] - pc[1], pa[2] - pc[2]),
    ];
    for (let e = 0; e < 3; e++) {
      if (poseEdges[e] > restEdges[e] * 1.65 && poseEdges[e] - restEdges[e] > 0.045) return true;
    }
  }
  return false;
}

function simplifyMesh(verts, tris, targetTris, H, headBoost, lodIdx, pivots) {
  // Prioritize facial/head geometry during simplification by inflating head coordinates around the
  // head center in the temporary position array passed to Meshopt; real positions stay untouched.
  const headCenterY = FLOOR_Y + H * 0.91;
  const armBoost = lodIdx === 1 ? 1.25 : 1.15;
  const posArr = new Float32Array(verts.length * 3);
  const attrArr = new Float32Array(verts.length * 5);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    const yf = (v.y - FLOOR_Y) / H;
    const boost = 1 + smoothstep(0.82, 0.87, yf) * (headBoost - 1);
    const isArm = v.limbId === 1 || v.limbId === 2;
    const s = isArm ? armBoost : boost;
    const cy = isArm ? pivots[3] : headCenterY;
    posArr[i * 3] = v.x * s;
    posArr[i * 3 + 1] = cy + (v.y - cy) * s;
    posArr[i * 3 + 2] = v.z * s;
    attrArr[i * 5] = v.u;
    attrArr[i * 5 + 1] = v.v;
    attrArr[i * 5 + 2] = v.limbW;
    attrArr[i * 5 + 3] = v.lowerW;
    attrArr[i * 5 + 4] = v.part * 0.12;
  }
  const idxArr = new Uint32Array(tris);
  const uvW = lodIdx === 0 ? 0.35 : 0.15;
  const limbAttrW = 2.5;
  const lowerAttrW = 2.2;
  const partAttrW = lodIdx === 0 ? 0.8 : 0.4;
  const maxErr = lodIdx === 0 ? 0.35 : 0.6;
  const [simplified] = MeshoptSimplifier.simplifyWithAttributes(
    idxArr,
    posArr,
    3,
    attrArr,
    5,
    [uvW, uvW, limbAttrW, lowerAttrW, partAttrW],
    null,
    targetTris * 3,
    maxErr,
  );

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
    // Drop any residual arm-to-torso bridge or cheering/clapping stretch shard triangles.
    const limbs = [va.limbId, vb.limbId, vc.limbId];
    const hasArm = limbs.some((l) => l === 1 || l === 2);
    const hasNonArm = limbs.some((l) => l === 0 || l === 3 || l === 4);
    const avgYf = ((va.y + vb.y + vc.y) / 3 - FLOOR_Y) / H;
    const wSpan = Math.max(va.limbW, vb.limbW, vc.limbW) - Math.min(va.limbW, vb.limbW, vc.limbW);
    if (
      hasArm &&
      ((hasNonArm && avgYf < 0.71) || (wSpan > 0.55 && avgYf < 0.74) || triangleStretches(va, vb, vc, pivots))
    ) {
      continue;
    }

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

// Header: 'CRWD', version 2 (includes per-vertex UVs into the 4x2 photogrammetry atlas), archetypeCount, lodCount.
pushU32(0x43525744, 2, ARCHETYPES.length, LOD_TARGETS.length);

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

  // Decode baseColor texture to 256x256 for fast semantic part classification.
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
  const gutter = 2 / TILE_SIZE;
  for (let i = 0; i < posAttr.getCount(); i++) {
    posAttr.getElement(i, tmp);
    norAttr.getElement(i, nrm);
    const nx = (tmp[0] - cx) * scale;
    const ny = (tmp[1] - minY) * scale;
    const nz = (tmp[2] - cz) * scale;

    let r = 0.5,
      g = 0.5,
      b = 0.5;
    let au = (col + 0.5) / ATLAS_COLS;
    let av = (row + 0.5) / ATLAS_ROWS;
    if (uvAttr) {
      uvAttr.getElement(i, uv);
      const lu = ((uv[0] % 1) + 1) % 1;
      const lv = ((uv[1] % 1) + 1) % 1;
      au = (col + clamp(lu, gutter, 1 - gutter)) / ATLAS_COLS;
      // glTF UV v=0 is top of image; Three.js Texture flipY=false matches glTF image-top-down directly.
      av = (row + clamp(lv, gutter, 1 - gutter)) / ATLAS_ROWS;
      if (texRaw) {
        const px = clamp(Math.floor(lu * S), 0, S - 1);
        const py = clamp(Math.floor(lv * S), 0, S - 1);
        const off = (py * S + px) * 4;
        r = texRaw[off] / 255;
        g = texRaw[off + 1] / 255;
        b = texRaw[off + 2] / 255;
      }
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
      u: au,
      v: av,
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
  const actualCounts = [];

  for (let l = 0; l < LOD_TARGETS.length; l++) {
    const welded = weldVertices(verts, tris, H, l === 0);
    const targetTris = LOD_TARGETS[l];
    const headBoost = l === 0 ? 2.2 : 1.45;
    const lod = simplifyMesh(welded.verts, welded.tris, targetTris, H, headBoost, l, pivots);
    actualCounts.push(lod.idx.length / 3);
    const vCount = lod.verts.length;
    const iCount = lod.idx.length;
    pushU32(vCount, iCount);

    const posBuf = Buffer.alloc(vCount * 6);
    const norBuf = Buffer.alloc(vCount * 3);
    const rigBuf = Buffer.alloc(vCount * 4);
    const uvBuf = Buffer.alloc(vCount * 4);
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
      uvBuf.writeUInt16LE(clamp(Math.round(v.u * 65535), 0, 65535), i * 4);
      uvBuf.writeUInt16LE(clamp(Math.round(v.v * 65535), 0, 65535), i * 4 + 2);
    }
    const idxBuf = Buffer.alloc(iCount * 2);
    for (let i = 0; i < iCount; i++) idxBuf.writeUInt16LE(lod.idx[i], i * 2);
    chunks.push(posBuf, norBuf, rigBuf, uvBuf, idxBuf);
    pad4();
  }
  console.log(`${arch.file.padEnd(32)} -> LODs ${actualCounts.join('/')} tris`);
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT, out);
console.log(`Wrote ${OUT} (${out.length} bytes)`);

const atlasW = ATLAS_COLS * TILE_SIZE;
const atlasH = ATLAS_ROWS * TILE_SIZE;
await sharp({
  create: { width: atlasW, height: atlasH, channels: 4, background: { r: 40, g: 36, b: 34, alpha: 1 } },
})
  .composite(diffuseComposites)
  .webp({ quality: 84 })
  .toFile(ATLAS_DIFFUSE_OUT);
await sharp({
  create: { width: atlasW, height: atlasH, channels: 4, background: { r: 128, g: 128, b: 255, alpha: 1 } },
})
  .composite(normalComposites)
  .webp({ quality: 82 })
  .toFile(ATLAS_NORMAL_OUT);
console.log(
  `Wrote ${ATLAS_DIFFUSE_OUT} (${fs.statSync(ATLAS_DIFFUSE_OUT).size} bytes) and ${ATLAS_NORMAL_OUT} (${fs.statSync(ATLAS_NORMAL_OUT).size} bytes)`,
);
