// Linux, headed. Run after "npx vite build src/block-party" and "npx vite preview src/block-party --port 4199".
// Measure the isolated browser, including GPU and audio processes, not the load driver or Vite.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { resolveChromePath, VIEWPORT } from './reference-shots.mjs';

const browser = await chromium.launch({
  executablePath: resolveChromePath(),
  headless: false,
  args: ['--use-angle=gl-egl', '--ignore-gpu-blocklist'],
});
const cdp = await browser.newBrowserCDPSession();
async function sample() {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const time = performance.now();
  let pss = 0;
  for (const { id } of processInfo) {
    try {
      const maps = readFileSync('/proc/' + id + '/smaps_rollup', 'utf8');
      pss += Number(maps.match(/^Pss:\s+(\d+)/m)[1]);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { time, pssMiB: pss / 1024, cpu: new Map(processInfo.map((p) => [p.id, p.cpuTime])) };
}
function summarize(samples) {
  const seconds = (samples.at(-1).time - samples[0].time) / 1000;
  let cpu = 0;
  for (let i = 1; i < samples.length; i++) {
    for (const [pid, value] of samples[i].cpu)
      cpu += Math.max(0, value - (samples[i - 1].cpu.get(pid) ?? value));
  }
  return {
    seconds,
    cpuPctOneCore: (100 * cpu) / seconds,
    peakMiB: Math.max(...samples.map((s) => s.pssMiB)),
    endMiB: samples.at(-1).pssMiB,
  };
}
function pacing(frames) {
  expect(frames.length).toBeGreaterThan(100);
  const gaps = frames
    .slice(1)
    .map((v, i) => v - frames[i])
    .sort((a, b) => a - b);
  const pct = (p) => gaps[Math.ceil(p * gaps.length) - 1];
  return {
    frames: frames.length,
    fps: (gaps.length * 1000) / (frames.at(-1) - frames[0]),
    medianMs: pct(0.5),
    p95Ms: pct(0.95),
    p99Ms: pct(0.99),
    maxMs: pct(1),
    over25ms: gaps.filter((g) => g > 25).length,
  };
}
try {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // One sky draw per fight frame. Count actual canvas submissions, not skipped rAF callbacks.
  await page.addInitScript(() => {
    window.draws = [];
    const proto = CanvasRenderingContext2D.prototype;
    const draw = proto.drawImage;
    proto.drawImage = function (image, ...args) {
      if (image.naturalWidth === 1680 && image.naturalHeight === 816) window.draws.push(performance.now());
      return draw.call(this, image, ...args);
    };
  });
  await page.goto('http://localhost:4199');
  const start = page.getByRole('button', { name: 'Fight as Zip!' });
  await expect(start).toBeEnabled();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  console.log(
    JSON.stringify({
      browser: browser.version(),
      viewport: VIEWPORT,
      renderer: gpu.auxAttributes.glRenderer,
      canvas: gpu.featureStatus.canvas,
      numCores: await page.evaluate(() => navigator.hardwareConcurrency),
    }),
  );
  await delay(4500);
  const idle = await sample();
  await delay(2000);
  console.log(JSON.stringify({ title: summarize([idle, await sample()]) }));
  const rematch = page.getByRole('button', { name: 'Rematch' });
  for (let round = 1; round <= 3; round++) {
    const samples = [await sample()];
    await (round === 1 ? start : rematch).click();
    await expect(rematch).toBeHidden();
    let step = 0;
    while (!(await rematch.isVisible())) {
      if (step > 65) throw Error('Round did not end');
      const key = 'aqsxg'[step++ % 5];
      if (key === 'g') await page.keyboard.down('g');
      else await page.keyboard.press(key);
      await delay(640);
      if (key === 'g') await page.keyboard.up('g');
      samples.push(await sample());
    }
    const draws = await page.evaluate(() => window.draws.splice(0));
    console.log(
      JSON.stringify({
        round,
        ...pacing(draws),
        ...summarize(samples),
        result: await page.locator('.bp-sheet').innerText(),
      }),
    );
  }
  expect(errors).toEqual([]);
} finally {
  await browser.close();
}
