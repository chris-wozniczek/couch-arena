import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHOTO_MAX, PHOTO_RES } from '../../src/render/textures';
import { TIERS } from '../../src/render/engine';

const root = join(__dirname, '../../public/textures');
const dirs: Record<number, string> = { 512: '512', 1024: '1k', 2048: '2k' };

describe('scanned PBR textures', () => {
  it('ships every map at each size up to its cap and nothing else', () => {
    for (const [size, dir] of Object.entries(dirs)) {
      const expected = Object.keys(PHOTO_MAX)
        .filter((name) => PHOTO_MAX[name]! >= Number(size))
        .map((name) => `${name}.webp`)
        .sort();
      expect(readdirSync(join(root, dir)).sort()).toEqual(expected);
    }
  });

  it('records a CC0 licence for every texture set', () => {
    const licences = readFileSync(join(root, 'LICENSES.md'), 'utf8');
    for (const name of Object.keys(PHOTO_MAX)) {
      const set = name.replace(/_(nor_gl|rough|diff)$/, '');
      expect(licences).toMatch(new RegExp(`\`${set}_\\*\`.*CC0`));
    }
  });

  it('keeps Low under 0.5 MB and every tier under 6 MB of scanned maps', () => {
    const budget = { low: 0.5e6, medium: 6e6, high: 6e6, ultra: 6e6 };
    for (const tier of TIERS) {
      let bytes = 0;
      for (const [name, max] of Object.entries(PHOTO_MAX)) {
        const file = join(root, dirs[Math.min(max, PHOTO_RES[tier])]!, `${name}.webp`);
        expect(existsSync(file)).toBe(true);
        bytes += statSync(file).size;
      }
      expect(bytes).toBeLessThan(budget[tier]);
    }
  });
});
