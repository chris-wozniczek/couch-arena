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

/** Ring canvas with printed ink, weave, seams and worn scuffs. */
export function matTexture(size = 1024): THREE.CanvasTexture {
  const [c, ctx] = canvas(size, size);
  ctx.fillStyle = '#264a80';
  ctx.fillRect(0, 0, size, size);
  // weave
  for (let i = 0; i < 22000; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.fillStyle = `rgba(${Math.random() < 0.5 ? '60,55,50' : '255,255,250'},${0.03 + Math.random() * 0.04})`;
    ctx.fillRect(x, y, 2 + Math.random() * 6, 1.2);
  }
  ctx.strokeStyle = 'rgba(9, 27, 51, 0.21)';
  ctx.lineWidth = size * 0.0015;
  for (const x of [0.22, 0.78]) {
    ctx.beginPath();
    ctx.moveTo(size * x, 0);
    ctx.lineTo(size * x, size);
    ctx.stroke();
  }
  // scuffs around the center
  for (let i = 0; i < 260; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * size * 0.35;
    ctx.fillStyle = `rgba(14,30,52,${0.025 + Math.random() * 0.065})`;
    ctx.beginPath();
    ctx.ellipse(
      size / 2 + Math.cos(a) * r,
      size / 2 + Math.sin(a) * r,
      5 + Math.random() * 30,
      2 + Math.random() * 7,
      Math.random() * 3,
      0,
      7,
    );
    ctx.fill();
  }
  const cx = size / 2;
  ctx.save();
  ctx.translate(cx, cx);
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = '#9f263a';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = size * 0.012;
  ctx.strokeStyle = '#f1d27a';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.185, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#fff6e0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${size * 0.075}px "Arial Black", Impact, sans-serif`;
  ctx.fillText('COUCH', 0, -size * 0.04);
  ctx.fillText('ARENA', 0, size * 0.045);
  ctx.font = `700 ${size * 0.018}px Arial, sans-serif`;
  ctx.fillText('WORLD WEBCAM BOXING', 0, size * 0.12);
  ctx.restore();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e2d6ba';
  ctx.font = `800 ${size * 0.032}px Arial, sans-serif`;
  for (const angle of [Math.PI / 2, Math.PI * 1.5]) {
    ctx.save();
    ctx.translate(cx, cx);
    ctx.rotate(angle);
    ctx.fillText('F I G H T   N I G H T', 0, size * 0.34);
    ctx.restore();
  }
  // corner marks
  ctx.globalAlpha = 0.85;
  const corner = (x: number, y: number, col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (x ? -1 : 1) * size * 0.14, y);
    ctx.lineTo(x, y + (y ? -1 : 1) * size * 0.14);
    ctx.fill();
  };
  corner(0, 0, '#244c9c');
  corner(size, size, '#b3122a');
  ctx.globalAlpha = 1;
  const printCornerLogo = (x: number, y: number, name: string, bg: string) => {
    const w = size * 0.21;
    const h = size * 0.075;
    ctx.fillStyle = 'rgba(7, 12, 24, 0.82)';
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = bg;
    ctx.lineWidth = size * 0.003;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = '#f3ecd9';
    ctx.font = `900 ${size * 0.025}px Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, x, y, w * 0.9);
  };
  printCornerLogo(size * 0.12, size * 0.12, 'VOLTWAVE', '#4b82da');
  printCornerLogo(size * 0.88, size * 0.88, 'NORDKAP', '#d94c5b');
  for (let i = 0; i < 420; i++) {
    const x = hash(i, 5, 39);
    const y = hash(i, 11, 39);
    if (Math.hypot(x - 0.5, y - 0.5) > 0.47) continue;
    ctx.save();
    ctx.translate(x * size, y * size);
    ctx.rotate(hash(i, 3, 39) * Math.PI);
    ctx.scale(size * (0.008 + hash(i, 7, 39) * 0.031), size * 0.0025);
    const wear = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    wear.addColorStop(0, i % 3 ? '#10182736' : '#d0ccbe4a');
    wear.addColorStop(1, '#10182700');
    ctx.fillStyle = wear;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

/** Apron / banner texture with repeated sponsor-style text. */
export function bannerTexture(text: string, bg: string, fg: string, w = 2048, h = 256): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, bg);
  g.addColorStop(1, '#05060a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = fg;
  ctx.font = `900 ${h * 0.46}px "Arial Black", Impact, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const parts = text.split('|');
  parts.forEach((p, i) => ctx.fillText(p, ((i + 0.5) / parts.length) * w, h / 2));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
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
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 8;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 62px Arial, sans-serif';
  for (const [x, name] of [
    [w * 0.25, 'VOLTWAVE'],
    [w * 0.75, 'KESTREL'],
  ] as const) {
    const y = h / 2;
    ctx.beginPath();
    ctx.arc(x - 146, y, 38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x - 146, y, 25, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 164, y);
    ctx.lineTo(x - 146, y - 17);
    ctx.lineTo(x - 128, y);
    ctx.lineTo(x - 146, y + 17);
    ctx.closePath();
    ctx.fill();
    ctx.fillText(name, x + 42, y, 305);
  }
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
  ctx.fillStyle = 'rgba(7, 10, 18, 0.36)';
  ctx.fillRect(0, h * 0.43, w, h * 0.14);
  ctx.strokeStyle = 'rgba(238, 226, 197, 0.88)';
  ctx.lineWidth = 5;
  ctx.strokeRect(4, h * 0.43 + 2, w - 8, h * 0.14 - 4);
  const lines = text === 'ORBIT CHAMPIONSHIP' ? ['ORBIT', 'CHAMPIONSHIP'] : [text];
  ctx.fillStyle = fg;
  ctx.font = `900 ${lines.length > 1 ? 29 : 39}px Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) =>
    ctx.fillText(line, w / 2, h * 0.5 + (i - (lines.length - 1) / 2) * 34, w * 0.91),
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
