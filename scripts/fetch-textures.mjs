#!/usr/bin/env node
/**
 * Downloads the CC0 scanned PBR maps used by the arena and gloves (Poly Haven, ambientCG) and writes
 * tiered WebP copies to public/textures/{512,1k,2k}. Each map is only written up to its cap so heavy
 * tiers stay bounded (the runtime mirror of these caps is PHOTO_MAX in src/render/textures.ts); Low
 * always gets 512 px. Licences and sources are listed in public/textures/LICENSES.md.
 *
 *   node scripts/fetch-textures.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const OUT = new URL('../public/textures/', import.meta.url).pathname;
const SIZES = { 512: 512, '1k': 1024, '2k': 2048 };

const polyHaven = (id, maps) => ({ id, source: 'polyhaven', maps });
const ambientCg = (id, maps) => ({ id, source: 'ambientcg', maps });

/** Source asset → { map: largest size shipped }. */
const TEXTURES = [
  polyHaven('leather_red_02', { nor_gl: 1024, rough: 1024 }),
  polyHaven('rough_linen', { nor_gl: 2048, rough: 1024 }),
  polyHaven('crepe_satin', { nor_gl: 1024, rough: 1024 }),
  polyHaven('fabric_leather_02', { nor_gl: 1024, rough: 1024 }),
  polyHaven('hangar_concrete_floor', { diff: 2048, nor_gl: 2048, rough: 2048 }),
  ambientCg('Fabric031', { nor_gl: 1024, rough: 1024 }),
];

const PH_KEYS = { diff: 'Diffuse', nor_gl: 'nor_gl', rough: 'Rough' };
const ACG_SUFFIX = { diff: 'Color', nor_gl: 'NormalGL', rough: 'Roughness' };

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function polyHavenMaps({ id, maps }) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  const out = {};
  for (const map of Object.keys(maps)) {
    const entry = files[PH_KEYS[map]]['2k'];
    out[map] = await fetchBuffer((entry.png ?? entry.jpg).url);
  }
  return out;
}

async function ambientCgMaps({ id, maps }) {
  const dir = mkdtempSync(join(tmpdir(), 'acg-'));
  try {
    const zip = join(dir, 'm.zip');
    writeFileSync(zip, await fetchBuffer(`https://ambientcg.com/get?file=${id}_2K-PNG.zip`));
    execFileSync('unzip', ['-q', zip, '-d', dir]);
    const names = readdirSync(dir);
    const out = {};
    for (const map of Object.keys(maps)) {
      const file = names.find((n) => n.endsWith(`_${ACG_SUFFIX[map]}.png`));
      if (!file) throw new Error(`${id}: no ${ACG_SUFFIX[map]} map`);
      out[map] = readFileSync(join(dir, file));
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const baseName = (t) => (t.source === 'ambientcg' ? t.id.toLowerCase() : t.id);

async function main() {
  for (const dir of Object.keys(SIZES)) {
    rmSync(join(OUT, dir), { recursive: true, force: true });
    mkdirSync(join(OUT, dir), { recursive: true });
  }
  for (const t of TEXTURES) {
    const sources = t.source === 'polyhaven' ? await polyHavenMaps(t) : await ambientCgMaps(t);
    for (const [map, max] of Object.entries(t.maps)) {
      for (const [dir, px] of Object.entries(SIZES)) {
        if (px > max) continue;
        const file = join(OUT, dir, `${baseName(t)}_${map}.webp`);
        const img = sharp(sources[map]).resize(px, px, { kernel: 'lanczos3' });
        // Normals need more bits than roughness to avoid banding in specular highlights.
        await (
          map === 'nor_gl' ? img.webp({ quality: 88, effort: 6 }) : img.webp({ quality: 78, effort: 6 })
        ).toFile(file);
        console.log(file, px);
      }
    }
  }
}

await main();
