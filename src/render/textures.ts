/** Procedurally generated textures (canvas) so the arena needs no large texture downloads. */
import * as THREE from 'three/webgpu';
import type { QualityTier } from './engine';

const canvas = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
};

function hash(x: number, y: number, s: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

/** Tileable value noise height field 0..1. */
function noiseField(size: number, cells: number, seed: number, octaves = 4): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const c = cells << o;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * c;
        const fy = (y / size) * c;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const h = (i: number, j: number) => hash(((x0 + i) % c) + o * 17, ((y0 + j) % c) + o * 31, seed);
        const v = (h(0, 0) * (1 - sx) + h(1, 0) * sx) * (1 - sy) + (h(0, 1) * (1 - sx) + h(1, 1) * sx) * sy;
        out[y * size + x] = out[y * size + x]! + v * amp;
      }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i]! /= total;
  return out;
}

/** Normal map from a noise height field. */
export function noiseNormalMap(size: number, cells: number, strength: number, seed = 1): THREE.CanvasTexture {
  const hgt = noiseField(size, cells, seed);
  const [c, ctx] = canvas(size, size);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const at = (i: number, j: number) => hgt[((j + size) % size) * size + ((i + size) % size)]!;
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const k = (y * size + x) * 4;
      img.data[k] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[k + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      img.data[k + 2] = (1 / len) * 255;
      img.data[k + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Roughness variation map (grayscale). */
export function noiseRoughness(
  size: number,
  cells: number,
  base: number,
  range: number,
  seed = 2,
): THREE.CanvasTexture {
  const hgt = noiseField(size, cells, seed);
  const [c, ctx] = canvas(size, size);
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < hgt.length; i++) {
    const v = Math.max(0, Math.min(1, base + (hgt[i]! - 0.5) * range)) * 255;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Ring canvas with printed ink, weave, double-stitched seams, corner creases, rosin dust and worn scuffs. */
export function matTexture(size = 2048): THREE.CanvasTexture {
  const [c, ctx] = canvas(size, size);
  // Deep championship canvas blue with subtle radial vignette toward the apron edges.
  const baseGrad = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.72);
  baseGrad.addColorStop(0, '#2a518a');
  baseGrad.addColorStop(0.68, '#234578');
  baseGrad.addColorStop(1, '#1a345c');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, size);

  // Subtle woven cotton-duck horizontal & vertical threads (deterministic via hash).
  for (let i = 0; i < 36000; i++) {
    const x = hash(i, 1, 11) * size;
    const y = hash(i, 2, 11) * size;
    const light = hash(i, 3, 11) > 0.5;
    const alpha = 0.02 + hash(i, 4, 11) * 0.032;
    ctx.fillStyle = light ? `rgba(245,248,255,${alpha})` : `rgba(12,24,44,${alpha})`;
    if (i % 3 === 0) ctx.fillRect(x, y, 1.4, 3 + hash(i, 5, 11) * 8);
    else ctx.fillRect(x, y, 3 + hash(i, 5, 11) * 9, 1.4);
  }

  // Stitched canvas panel seams (double-stitch shadow + thread highlight).
  for (const xFrac of [0.22, 0.5, 0.78]) {
    const sx = size * xFrac;
    ctx.strokeStyle = 'rgba(8, 20, 40, 0.28)';
    ctx.lineWidth = size * 0.0018;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, size);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(180, 205, 240, 0.12)';
    ctx.lineWidth = size * 0.0009;
    ctx.setLineDash([size * 0.004, size * 0.003]);
    ctx.beginPath();
    ctx.moveTo(sx + size * 0.0022, 0);
    ctx.lineTo(sx + size * 0.0022, size);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Subtle radial tension creases pulling toward the four corner turnbuckles.
  for (const [cx0, cy0] of [
    [0, 0],
    [size, 0],
    [0, size],
    [size, size],
  ] as const) {
    for (let k = 0; k < 5; k++) {
      const ang = Math.atan2(size / 2 - cy0, size / 2 - cx0) + (k - 2) * 0.16;
      const len = size * (0.12 + (k % 2) * 0.05);
      const ex = cx0 + Math.cos(ang) * len;
      const ey = cy0 + Math.sin(ang) * len;
      const crease = ctx.createLinearGradient(cx0, cy0, ex, ey);
      crease.addColorStop(0, 'rgba(6, 15, 30, 0.22)');
      crease.addColorStop(0.5, 'rgba(185, 210, 245, 0.06)');
      crease.addColorStop(1, 'rgba(6, 15, 30, 0)');
      ctx.strokeStyle = crease;
      ctx.lineWidth = size * 0.006;
      ctx.beginPath();
      ctx.moveTo(cx0, cy0);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
  }

  // Center perimeter ring line (inner fighting boundary box).
  const inset = size * 0.048;
  ctx.strokeStyle = 'rgba(225, 232, 244, 0.24)';
  ctx.lineWidth = size * 0.0035;
  ctx.strokeRect(inset, inset, size - inset * 2, size - inset * 2);

  // Center championship medallion (screen-printed ink absorbed into canvas).
  const cx = size / 2;
  ctx.save();
  ctx.translate(cx, cx);
  ctx.globalAlpha = 0.88;
  // Outer dark navy halo ring
  ctx.fillStyle = '#152542';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.205, 0, Math.PI * 2);
  ctx.fill();
  // Main crimson championship disc
  ctx.fillStyle = '#992034';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.188, 0, Math.PI * 2);
  ctx.fill();
  // Double metallic-gold championship trim rings
  ctx.lineWidth = size * 0.009;
  ctx.strokeStyle = '#e5c673';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.194, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = size * 0.0025;
  ctx.strokeStyle = 'rgba(255, 241, 200, 0.65)';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.172, 0, Math.PI * 2);
  ctx.stroke();
  // Typography
  ctx.fillStyle = '#f8efe0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${size * 0.068}px "Arial Black", Impact, sans-serif`;
  ctx.fillText('COUCH', 0, -size * 0.044);
  ctx.fillText('ARENA', 0, size * 0.038);
  ctx.fillStyle = '#ebd398';
  ctx.font = `700 ${size * 0.0155}px Arial, sans-serif`;
  ctx.fillText('WORLD CHAMPIONSHIP BOXING', 0, size * 0.106);
  ctx.fillStyle = 'rgba(248, 239, 224, 0.72)';
  ctx.font = `700 ${size * 0.013}px Arial, sans-serif`;
  ctx.fillText('EST. FIGHT NIGHT', 0, -size * 0.112);
  ctx.restore();

  // Broadcast side markings
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(232, 226, 212, 0.84)';
  ctx.font = `800 ${size * 0.028}px Arial, sans-serif`;
  for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    ctx.save();
    ctx.translate(cx, cx);
    ctx.rotate(angle);
    ctx.fillText(angle % Math.PI === 0 ? 'C O U C H   A R E N A' : 'F I G H T   N I G H T', 0, size * 0.345);
    ctx.restore();
  }

  // Fighter corner triangles
  ctx.globalAlpha = 0.86;
  const corner = (x: number, y: number, col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (x ? -1 : 1) * size * 0.135, y);
    ctx.lineTo(x, y + (y ? -1 : 1) * size * 0.135);
    ctx.closePath();
    ctx.fill();
  };
  corner(0, 0, '#1e4696');
  corner(size, size, '#a9182e');
  ctx.globalAlpha = 1;

  // Printed corner sponsor badges (integrated flat ink, no harsh box border)
  const printCornerLogo = (x: number, y: number, name: string, accent: string) => {
    const w = size * 0.19;
    const h = size * 0.062;
    ctx.fillStyle = 'rgba(10, 18, 34, 0.74)';
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = accent;
    ctx.fillRect(x - w / 2, y - h / 2, size * 0.008, h);
    ctx.fillStyle = '#ece6d8';
    ctx.font = `900 ${size * 0.022}px Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, x + size * 0.004, y, w * 0.86);
  };
  printCornerLogo(size * 0.145, size * 0.125, 'VOLTWAVE', '#4b82da');
  printCornerLogo(size * 0.855, size * 0.875, 'NORDKAP', '#d94c5b');
  printCornerLogo(size * 0.855, size * 0.125, 'KESTREL', '#e2be6c');
  printCornerLogo(size * 0.145, size * 0.875, 'ORBIT', '#e2be6c');

  // Rosin chalk dust & boot pivot wear in the center combat zone (drawn OVER graphics for realism)
  const rosin = ctx.createRadialGradient(cx, cx, size * 0.02, cx, cx, size * 0.34);
  rosin.addColorStop(0, 'rgba(232, 236, 244, 0.14)');
  rosin.addColorStop(0.55, 'rgba(220, 228, 240, 0.06)');
  rosin.addColorStop(1, 'rgba(220, 228, 240, 0)');
  ctx.fillStyle = rosin;
  ctx.fillRect(0, 0, size, size);

  // Boot scuffs & pivot smears
  for (let i = 0; i < 520; i++) {
    const a = hash(i, 1, 39) * Math.PI * 2;
    const r = Math.pow(hash(i, 2, 39), 0.75) * size * 0.42;
    const x = cx + Math.cos(a) * r;
    const y = cx + Math.sin(a) * r;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(hash(i, 3, 39) * Math.PI);
    const sx = size * (0.006 + hash(i, 7, 39) * 0.026);
    const sy = size * (0.0018 + hash(i, 8, 39) * 0.003);
    ctx.scale(sx, sy);
    const wear = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    const isChalk = i % 3 === 0;
    wear.addColorStop(0, isChalk ? 'rgba(226, 232, 240, 0.22)' : 'rgba(10, 18, 34, 0.22)');
    wear.addColorStop(1, 'rgba(10, 18, 34, 0)');
    ctx.fillStyle = wear;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  // Subtle dark border shadow right along the apron edge wrap
  const edgeW = size * 0.025;
  const topEdge = ctx.createLinearGradient(0, 0, 0, edgeW);
  topEdge.addColorStop(0, 'rgba(5, 10, 20, 0.42)');
  topEdge.addColorStop(1, 'rgba(5, 10, 20, 0)');
  ctx.fillStyle = topEdge;
  ctx.fillRect(0, 0, size, edgeW);
  const botEdge = ctx.createLinearGradient(0, size, 0, size - edgeW);
  botEdge.addColorStop(0, 'rgba(5, 10, 20, 0.42)');
  botEdge.addColorStop(1, 'rgba(5, 10, 20, 0)');
  ctx.fillStyle = botEdge;
  ctx.fillRect(0, size - edgeW, size, edgeW);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

/** Apron / banner texture with broadcast layout, subtle tension pleats and championship trim. */
export function bannerTexture(text: string, bg: string, fg: string, w = 2048, h = 256): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, bg);
  g.addColorStop(0.75, '#090d1a');
  g.addColorStop(1, '#04050a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Subtle top & bottom broadcast trim stripes
  ctx.fillStyle = 'rgba(230, 200, 130, 0.35)';
  ctx.fillRect(0, h * 0.06, w, Math.max(2, h * 0.02));
  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fillRect(0, h * 0.9, w, Math.max(2, h * 0.015));

  // Subtle vertical tension pleats / vinyl folds
  for (let i = 0; i < 42; i++) {
    const x = (i / 42) * w + (hash(i, 3, 91) - 0.5) * (w / 60);
    const pw = w * (0.008 + hash(i, 5, 91) * 0.012);
    const pleat = ctx.createLinearGradient(x - pw, 0, x + pw, 0);
    pleat.addColorStop(0, 'rgba(0,0,0,0)');
    pleat.addColorStop(0.45, 'rgba(0,0,0,0.16)');
    pleat.addColorStop(0.55, 'rgba(255,255,255,0.045)');
    pleat.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = pleat;
    ctx.fillRect(x - pw, 0, pw * 2, h);
  }

  ctx.fillStyle = fg;
  ctx.font = `900 ${h * 0.38}px "Arial Black", Impact, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const parts = text.split('|');
  parts.forEach((p, i) => {
    const cx = ((i + 0.5) / parts.length) * w;
    ctx.fillText(p, cx, h * 0.5, (w / parts.length) * 0.86);
    if (i < parts.length - 1) {
      const divX = ((i + 1) / parts.length) * w;
      ctx.fillStyle = 'rgba(230, 200, 130, 0.4)';
      ctx.fillRect(divX - 2, h * 0.28, 4, h * 0.44);
      ctx.fillStyle = fg;
    }
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Upper-bowl luxury suite / skybox fascia texture: dark tinted glass bays with warm scattered interior glow. */
export function suiteWallTexture(w = 1024, h = 256): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  ctx.fillStyle = '#090b12';
  ctx.fillRect(0, 0, w, h);
  // Top and bottom concrete fascia slabs
  ctx.fillStyle = '#141822';
  ctx.fillRect(0, 0, w, h * 0.18);
  ctx.fillRect(0, h * 0.82, w, h * 0.18);
  const bays = 16;
  const bayW = w / bays;
  for (let i = 0; i < bays; i++) {
    const x = i * bayW + 6;
    const bw = bayW - 12;
    const by = h * 0.22;
    const bh = h * 0.56;
    const lit = hash(i, 7, 131);
    const glass = ctx.createLinearGradient(0, by, 0, by + bh);
    if (lit > 0.52) {
      // Subtle warm lounge interior behind dark tinted glass
      const warm = 0.16 + (lit - 0.52) * 0.26;
      glass.addColorStop(0, `rgba(255, 204, 142, ${warm * 0.7})`);
      glass.addColorStop(0.55, `rgba(180, 128, 86, ${warm * 0.42})`);
      glass.addColorStop(1, 'rgba(18, 22, 34, 0.92)');
    } else {
      glass.addColorStop(0, 'rgba(34, 48, 78, 0.28)');
      glass.addColorStop(1, 'rgba(10, 13, 22, 0.95)');
    }
    ctx.fillStyle = glass;
    ctx.fillRect(x, by, bw, bh);
    // Mullion highlight
    ctx.strokeStyle = 'rgba(70, 82, 108, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, by, bw, bh);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** Flanking LED stage wall graphics for the walkout entrance portal. */
export function stageScreenTexture(side: 'left' | 'right', w = 1024, h = 768): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  if (side === 'left') {
    bg.addColorStop(0, '#070c1a');
    bg.addColorStop(0.45, '#13244a');
    bg.addColorStop(1, '#091022');
  } else {
    bg.addColorStop(0, '#18080e');
    bg.addColorStop(0.45, '#42121f');
    bg.addColorStop(1, '#0c0814');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle diagonal championship light streaks
  ctx.save();
  ctx.globalAlpha = 0.24;
  for (let i = 0; i < 6; i++) {
    const x = w * (0.1 + i * 0.17);
    const streak = ctx.createLinearGradient(x, 0, x + w * 0.12, h);
    const accent = side === 'left' ? '92, 154, 255' : '255, 118, 92';
    streak.addColorStop(0, `rgba(${accent}, 0)`);
    streak.addColorStop(0.5, `rgba(${accent}, 0.7)`);
    streak.addColorStop(1, `rgba(${accent}, 0)`);
    ctx.fillStyle = streak;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + w * 0.08, 0);
    ctx.lineTo(x - w * 0.14, h);
    ctx.lineTo(x - w * 0.22, h);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Championship emblem & typography
  ctx.strokeStyle = side === 'left' ? 'rgba(130, 178, 255, 0.55)' : 'rgba(255, 148, 112, 0.55)';
  ctx.lineWidth = 6;
  ctx.strokeRect(24, 24, w - 48, h - 48);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e7c982';
  ctx.font = '700 32px Arial, sans-serif';
  ctx.fillText('WORLD CHAMPIONSHIP BOXING', w / 2, h * 0.28);

  ctx.fillStyle = '#f5f2ea';
  ctx.font = '900 104px "Arial Black", Impact, sans-serif';
  ctx.fillText('FIGHT', w / 2, h * 0.47);
  ctx.fillText('NIGHT', w / 2, h * 0.61);

  ctx.fillStyle = side === 'left' ? '#8ab8ff' : '#ff9c7a';
  ctx.font = '800 30px Arial, sans-serif';
  ctx.fillText('COUCH ARENA  ·  LIVE', w / 2, h * 0.77);

  // Subtle LED pixel scanlines
  ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
  for (let y = 0; y < h; y += 6) ctx.fillRect(0, y, w, 2);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Broadcast monitor texture for ringside press & timekeeper laptops/monitors. */
export function monitorFeedTexture(w = 256, h = 160): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  ctx.fillStyle = '#09101c';
  ctx.fillRect(0, 0, w, h);
  // Top live bar
  ctx.fillStyle = '#b31b34';
  ctx.fillRect(10, 10, 44, 16);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 10px Arial, sans-serif';
  ctx.fillText('LIVE', 18, 22);
  ctx.fillStyle = '#a8c2e0';
  ctx.fillText('RD 02 · 02:14', 64, 22);
  // Mock broadcast preview box & telemetry bars
  const preview = ctx.createLinearGradient(10, 34, 155, 118);
  preview.addColorStop(0, '#1c345e');
  preview.addColorStop(1, '#0b1426');
  ctx.fillStyle = preview;
  ctx.fillRect(10, 34, 146, 84);
  ctx.strokeStyle = 'rgba(130, 175, 235, 0.4)';
  ctx.strokeRect(10, 34, 146, 84);
  // Right-side stat bars
  for (let i = 0; i < 5; i++) {
    const y = 38 + i * 16;
    ctx.fillStyle = '#1b2840';
    ctx.fillRect(166, y, 78, 8);
    ctx.fillStyle = i % 2 === 0 ? '#5c9bff' : '#e05a68';
    ctx.fillRect(166, y, 28 + ((i * 19) % 44), 8);
  }
  // Bottom ticker
  ctx.fillStyle = '#121d30';
  ctx.fillRect(10, 128, 236, 22);
  ctx.fillStyle = '#e4cfa0';
  ctx.font = '700 9px Arial, sans-serif';
  ctx.fillText('VOLKOV 14-0   vs   REYES 12-1', 18, 142);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function portraitBackdropTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 1024);
  const g = ctx.createLinearGradient(0, 0, 512, 1024);
  g.addColorStop(0, '#25283a');
  g.addColorStop(0.48, '#121622');
  g.addColorStop(1, '#07090e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
  const glow = ctx.createRadialGradient(256, 410, 40, 256, 430, 470);
  glow.addColorStop(0, 'rgba(120, 150, 205, 0.26)');
  glow.addColorStop(1, 'rgba(8, 10, 16, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function portraitLabelTexture(name: string, record: string, accent: string): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 512);
  const top = 350;
  const g = ctx.createLinearGradient(0, top, 0, c.height);
  g.addColorStop(0, 'rgba(5, 7, 12, 0)');
  g.addColorStop(0.18, 'rgba(5, 7, 12, 0.78)');
  g.addColorStop(1, 'rgba(5, 7, 12, 0.97)');
  ctx.fillStyle = g;
  ctx.fillRect(0, top, c.width, c.height - top);
  ctx.fillStyle = accent;
  ctx.fillRect(22, 403, 212, 7);
  ctx.fillStyle = '#fff2d7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 32px "Arial Black", Impact, sans-serif';
  ctx.fillText(name, 128, 448, 224);
  ctx.fillStyle = '#c5c7d0';
  ctx.font = '700 15px Arial, sans-serif';
  ctx.fillText(record, 128, 482, 224);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function ledPixelGridTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(16, 16);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  for (let y = 0; y < c.height; y += 4) {
    for (let x = 0; x < c.width; x += 4) ctx.fillRect(x, y, 1, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

export function hazeSpriteTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 3, 64, 64, 62);
  g.addColorStop(0, 'rgba(225, 239, 255, 0.7)');
  g.addColorStop(0.35, 'rgba(174, 205, 255, 0.32)');
  g.addColorStop(1, 'rgba(120, 165, 255, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function ropeSleeveTexture(base: string, ink: string): THREE.CanvasTexture {
  const w = 1024;
  const h = 256;
  const [c, ctx] = canvas(w, h);
  // Subtle cylindrical shading & vinyl sheen variation
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, base);
  grad.addColorStop(0.5, base);
  grad.addColorStop(1, base);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle longitudinal stitched seam along the underside of the rope sleeve
  ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
  ctx.fillRect(0, h - 14, w, 6);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 8]);
  ctx.beginPath();
  ctx.moveTo(0, h - 8);
  ctx.lineTo(w, h - 8);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp broadcast sponsor print (less stretched, slightly absorbed into vinyl)
  ctx.save();
  ctx.globalAlpha = 0.88;
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 5;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 44px Arial, sans-serif';
  for (const [x, name] of [
    [w * 0.25, 'VOLTWAVE'],
    [w * 0.75, 'KESTREL'],
  ] as const) {
    const y = h * 0.48;
    ctx.beginPath();
    ctx.arc(x - 128, y, 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 142, y);
    ctx.lineTo(x - 128, y - 12);
    ctx.lineTo(x - 114, y);
    ctx.lineTo(x - 128, y + 12);
    ctx.closePath();
    ctx.fill();
    ctx.fillText(name, x + 26, y, 240);
  }
  ctx.restore();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

export function turnbuckleTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const w = 256;
  const h = 1024;
  const [c, ctx] = canvas(w, h);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal padding creases & top/bottom compression shading
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, 'rgba(0,0,0,0.28)');
  shade.addColorStop(0.08, 'rgba(0,0,0,0)');
  shade.addColorStop(0.92, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.32)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);

  // Stitched vertical leather piping along left & right edges
  for (const px of [12, w - 12]) {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.32)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(px + (px < w / 2 ? 5 : -5), 0);
    ctx.lineTo(px + (px < w / 2 ? 5 : -5), h);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Subtle horizontal compression folds at the 4 rope strap positions
  for (const frac of [0.16, 0.39, 0.62, 0.85]) {
    const fy = h * frac;
    const fold = ctx.createLinearGradient(0, fy - 14, 0, fy + 14);
    fold.addColorStop(0, 'rgba(0,0,0,0)');
    fold.addColorStop(0.5, 'rgba(0,0,0,0.16)');
    fold.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = fold;
    ctx.fillRect(0, fy - 14, w, 28);
  }

  // Center championship badge panel
  ctx.fillStyle = 'rgba(7, 10, 18, 0.48)';
  ctx.fillRect(14, h * 0.42, w - 28, h * 0.16);
  ctx.strokeStyle = 'rgba(232, 206, 146, 0.85)';
  ctx.lineWidth = 4;
  ctx.strokeRect(18, h * 0.42 + 4, w - 36, h * 0.16 - 8);

  const lines = text === 'ORBIT CHAMPIONSHIP' ? ['ORBIT', 'CHAMPIONSHIP'] : [text];
  ctx.fillStyle = fg;
  ctx.font = `900 ${lines.length > 1 ? 26 : 36}px Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) =>
    ctx.fillText(line, w / 2, h * 0.5 + (i - (lines.length - 1) / 2) * 32, w * 0.82),
  );
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const photoLoader = new THREE.TextureLoader();
const photos = new Map<string, THREE.Texture>();

/** Largest scanned-map size each tier may stream; every map is further capped by PHOTO_MAX. */
export const PHOTO_RES: Record<QualityTier, number> = { low: 512, medium: 1024, high: 2048, ultra: 2048 };

/** Largest size shipped per map in public/textures/{512,1k,2k} (mirrors scripts/fetch-textures.mjs). */
export const PHOTO_MAX: Record<string, number> = {
  leather_red_02_nor_gl: 1024,
  leather_red_02_rough: 1024,
  rough_linen_nor_gl: 2048,
  rough_linen_rough: 1024,
  crepe_satin_nor_gl: 1024,
  crepe_satin_rough: 1024,
  fabric_leather_02_nor_gl: 1024,
  fabric_leather_02_rough: 1024,
  hangar_concrete_floor_diff: 2048,
  hangar_concrete_floor_nor_gl: 2048,
  hangar_concrete_floor_rough: 2048,
  fabric031_nor_gl: 1024,
  fabric031_rough: 1024,
};

const PHOTO_DIRS: Record<number, string> = { 512: '512', 1024: '1k', 2048: '2k' };
let photoRes = PHOTO_RES.medium;

/** Picks the scanned-map resolution for the startup tier; call before building materials. */
export function setPhotoTier(tier: QualityTier): void {
  photoRes = PHOTO_RES[tier];
}

export function photoUrl(name: string, res = photoRes): string {
  const max = PHOTO_MAX[name];
  if (!max) throw new Error(`Unknown scanned texture ${name}`);
  return `${import.meta.env.BASE_URL}textures/${PHOTO_DIRS[Math.min(res, max)]}/${name}.webp`;
}

/**
 * Photo-scanned PBR map from `public/textures` (CC0, Poly Haven / ambientCG; see LICENSES.md there).
 * Returns immediately; the image streams in and the material updates when it arrives.
 */
export function photoTexture(
  name: string,
  srgb = false,
  repeat: number | [number, number] = 1,
): THREE.Texture {
  const [rx, ry] = typeof repeat === 'number' ? [repeat, repeat] : repeat;
  const key = `${name}/${srgb}/${rx}/${ry}`;
  const existing = photos.get(key);
  if (existing) return existing;
  const t = photoLoader.load(photoUrl(name));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 16;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.repeat.set(rx, ry);
  photos.set(key, t);
  return t;
}
