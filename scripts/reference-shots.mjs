#!/usr/bin/env node
/**
 * Reference shots + render benchmark.
 *
 * Renders the same benchmark shots (menu, ringside, apron, boxer close-up, late fight, a hit, crowd, KO replay) with a
 * frozen clock and seeded Math.random, so two builds can be compared pixel for pixel. Each tier also
 * runs the attract-mode demo bout uncapped and records frame times, bytes downloaded and the GPU memory
 * delta reported by nvidia-smi (when present).
 *
 *   npm run build && npx vite preview --port 4173 &
 *   node scripts/reference-shots.mjs --url http://localhost:4173 --out shots/after
 *   node scripts/reference-shots.mjs --compare shots/before shots/after --out shots/compare
 *
 * Flags: --tiers low,medium,high · --shots-tier high (tier the PNGs are taken at; "all" for every tier)
 *        --webgl (force the WebGL2 backend) · --bench-seconds 10 · --headed
 * Chrome: $CHROME_PATH, else Playwright's Chromium. On Linux + NVIDIA it is launched with ANGLE/Vulkan
 * and WebGPU enabled; the GL renderer string is written to metrics.json so a software fallback is obvious.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

export function resolveChromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const dir = '/opt/.devin/chrome/chrome';
  if (existsSync(dir)) {
    for (const v of readdirSync(dir).sort().reverse()) {
      const bin = join(dir, v, 'chrome-linux64', 'chrome');
      if (existsSync(bin)) return bin;
    }
  }
  return undefined;
}

export const SHOTS = [
  'menu',
  'ringside',
  'broadcast',
  'apron',
  'closeup',
  'late',
  'hit',
  'crowd',
  'replay',
  'wide',
];
export const VIEWPORT = { width: 1920, height: 1080 };

function parseArgs(argv) {
  const args = {
    url: 'http://localhost:4173',
    out: 'shots/current',
    tiers: ['low', 'medium', 'high'],
    shotsTier: 'all',
    webgl: false,
    benchSeconds: 10,
    headed: Boolean(process.env.DISPLAY),
    compare: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--url') args.url = next();
    else if (a === '--out') args.out = next();
    else if (a === '--tiers') args.tiers = next().split(',');
    else if (a === '--shots-tier') args.shotsTier = next();
    else if (a === '--webgl') args.webgl = true;
    else if (a === '--bench-seconds') args.benchSeconds = Number(next());
    else if (a === '--headed') args.headed = true;
    else if (a === '--headless') args.headed = false;
    else if (a === '--compare') args.compare = [next(), next()];
    else throw new Error(`Unknown flag ${a}`);
  }
  return args;
}

function gpuMemoryMiB() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
    });
    return Number(out.trim().split('\n')[0]);
  } catch {
    return null;
  }
}

export const launchArgs = [
  '--use-angle=vulkan',
  '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan',
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-gpu-rasterization',
  '--disable-gpu-vsync',
  '--disable-frame-rate-limit',
  '--autoplay-policy=no-user-gesture-required',
];

async function gpuReport(browser) {
  const page = await browser.newPage();
  await page.goto('chrome://gpu');
  await page.waitForTimeout(1500);
  const text = await page.evaluate(() => {
    const out = [];
    const walk = (n) => {
      if (n.shadowRoot) walk(n.shadowRoot);
      for (const c of n.childNodes) {
        if (c.nodeType === 3) out.push(c.textContent);
        else walk(c);
      }
    };
    walk(document.body);
    return out.join(' ').replace(/\s+/g, ' ');
  });
  await page.close();
  const grab = (re) => (text.match(re)?.[1] ?? '').trim();
  return {
    glRenderer: grab(/GL_RENDERER\s*:\s*(.+?)\s+GL_VERSION/),
    webgl: grab(/\* WebGL: ([^*]+)/),
    webgpu: grab(/\* WebGPU: ([^*]+)/),
  };
}

/** Frozen clock + seeded Math.random, installed before any app code runs. */
export function deterministicInit() {
  let seed = 0x2f6b1d;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // The clock starts frozen at 1 ms so every time-driven shader (crowd, flashes, grain) and animation
  // starts in the same phase (non-zero: the world loop treats a zero timestamp as "first frame");
  // `release()` resumes real time from the frozen value for the benchmark.
  const realNow = performance.now.bind(performance);
  const clock = {
    frozen: true,
    t: 1,
    base: 0,
    realNow,
    release() {
      this.base = realNow() - this.t;
      this.frozen = false;
    },
  };
  performance.now = () => (clock.frozen ? clock.t : realNow() - clock.base);
  window.__refClock = clock;
}

/**
 * Runs inside the page. Poses the scene for one shot and renders `frames` frames on a fixed 60 Hz
 * virtual clock (temporal effects converge the same way every run), presenting each frame.
 * Only uses World/Boxer/Engine APIs that predate the visual upgrade, so it runs on old builds too.
 */
export async function renderShot({ shot }) {
  const w = window.couchArena.world;
  const clock = window.__refClock;
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  w.paused = true;
  // Shots refresh every shadow map each frame (no stagger), so they match builds without staggering.
  const shadows = () => {
    if (!w.arena.prepareShadows) return;
    w.arena.shadowTurn = 0;
    if (w.beforeRender) w.beforeRender();
    else w.arena.prepareShadows();
  };
  const fx = w.engine.fx;
  fx.broadcastLens.value = ['menu', 'ringside', 'broadcast', 'replay', 'wide'].includes(shot) ? 1 : 0;
  fx.blur.value = fx.flash.value = fx.damage.value = fx.dofAmount.value = 0;
  w.engine.setDof(false);
  w.engine.setMotionBlur(false);
  w.gloves.visible = false;
  w.gloves.group.visible = false;
  const two = !['closeup', 'menu', 'crowd', 'apron', 'late'].includes(shot);
  w.setTwoBoxers(two);
  w.arena.setRefereeVisible(!['closeup', 'late'].includes(shot));
  for (const b of [w.opponent, w.second]) {
    b.reset();
    // Restart the idle clip from frame 0: otherwise its phase depends on how long the menu ran.
    b.mixer.stopAllAction();
    b.current = null;
    b.play('Idle_Loop', 0);
    b.mixer.setTime(0);
  }
  const cam = w.camera;
  const look = (x, y, z) => cam.lookAt(x, y, z);
  const place = (x, y, z, fov) => {
    cam.position.set(x, y, z);
    cam.fov = fov;
    cam.updateProjectionMatrix();
  };
  if (two) {
    w.opponent.root.position.set(0, 0, -0.55);
    w.second.root.position.set(0, 0, 0.55);
    w.opponent.lookAt(w.second.headWorld());
    w.second.lookAt(w.opponent.headWorld());
  } else {
    w.opponent.root.position.set(0, 0, -0.5);
  }
  const excitement = {
    menu: 0.3,
    ringside: 0.5,
    broadcast: 0.5,
    apron: 0.5,
    closeup: 0.4,
    late: 0.4,
    hit: 0.95,
    crowd: 0.8,
    replay: 0.9,
    wide: 0.05,
  }[shot];
  w.arena.excitement.value = excitement;
  if (shot === 'wide') w.arena.calmCrowd();
  const step = (dt) => {
    clock.t += dt * 1000;
    w.opponent.update(dt);
    if (two) w.second.update(dt);
    w.arena.update(dt, excitement);
    w.onShotFrame?.(dt);
  };
  // Settle the idle animation.
  for (let i = 0; i < 40; i++) step(1 / 60);
  // Rendered frames per shot: long enough for temporal effects (exposure adaptation, TAA) to converge.
  let frames = 40;
  if (shot === 'menu') {
    place(Math.sin(0.9) * 4.6, 2.2 + Math.sin(0.63) * 0.4, Math.cos(0.9) * 4.6, 42);
    look(0, 1.25, 0);
  } else if (shot === 'ringside') {
    place(3.3, 1.5, 1.7, 40);
    look(0, 1.3, 0);
  } else if (shot === 'broadcast') {
    place(6.6, 1.75, 1.2, 27);
    look(0, 1.3, 0);
  } else if (shot === 'apron') {
    place(5.6, 0.4, 4, 80);
    look(2.65, -0.25, 2.65);
  } else if (shot === 'closeup' || shot === 'late') {
    if (shot === 'late') w.opponent.setWear(0.9, { eyeR: 0.85, cheekL: 0.6, mouth: 0.45, eyeL: 0.3 });
    w.opponent.lookAt(new cam.position.constructor(0.25, 1.62, 0.6));
    for (let i = 0; i < 10; i++) step(1 / 60);
    // Framing uses fixed points, not the head bone: the idle pose carries procedural state from the
    // menu that varies with load time, and a few millimetres of head motion would shift the frame.
    place(0.25, 1.62, 0.6, 30);
    look(-0.01, 1.6, -0.41);
  } else if (shot === 'hit') {
    place(2.15, 1.55, 0.55, 38);
    look(0, 1.45, -0.15);
  } else if (shot === 'crowd') {
    w.setTwoBoxers(false);
    w.opponent.root.position.set(-1.2, 0, -1.4);
    place(1.6, 2.2, 1.6, 52);
    look(7.5, 1.1, 8.5);
  } else if (shot === 'replay') {
    const c = w.opponent.root.position;
    place(c.x + Math.sin(0.8) * 3.6, 2.1, c.z + Math.cos(0.8) * 3.6, 50);
    look(0, 1.25, 0);
  } else if (shot === 'wide') {
    place(5.2, 8, 16, 55);
    look(0, 3, 0);
  }
  if (shot === 'hit' || shot === 'replay') {
    // Warm temporal history on the pre-hit frame, then land a heavy cross and render the impact.
    for (let i = 0; i < 36; i++) {
      step(1 / 60);
      shadows();
      w.engine.render();
      await raf();
    }
    w.opponent.hit({
      type: 'cross',
      hand: 'right',
      target: 'head',
      strength: 1,
      blocked: false,
      broadcast: true,
    });
    w.impactFx(1, false);
    frames = shot === 'hit' ? 5 : 12;
  }
  if (shot === 'replay') {
    w.engine.setDof(true);
    fx.dofAmount.value = 0.9;
    fx.focus.value = cam.position.distanceTo(w.opponent.headWorld());
  }
  for (let i = 0; i < frames; i++) {
    step(shot === 'replay' ? 0.3 / 60 : 1 / 60);
    if (shot === 'hit') fx.blur.value *= Math.exp(-9 / 60);
    if (shot === 'replay') fx.focus.value = cam.position.distanceTo(w.opponent.headWorld());
    shadows();
    w.engine.render();
    await raf();
  }
  await raf();
  const exposure = await w.engine.exposure?.readback(w.engine.renderer);
  return { tier: w.engine.info.tier, backend: w.engine.info.backend, exposure };
}

/** Runs inside the page: real-time demo bout, measuring every rAF interval. */
async function benchDemo({ seconds }) {
  const w = window.couchArena.world;
  window.__refClock.release();
  w.paused = false;
  w.engine.setDof(false);
  document.querySelector('[data-testid="menu-demo"]')?.click();
  await new Promise((r) => setTimeout(r, 3000));
  await w.engine.resetGpuTiming();
  const samples = [];
  const cpuSamples = [];
  const originalFrame = w.frame;
  const hadOwnFrame = Object.prototype.hasOwnProperty.call(w, 'frame');
  w.frame = function (...args) {
    const start = performance.now();
    try {
      return originalFrame.apply(this, args);
    } finally {
      cpuSamples.push(performance.now() - start);
    }
  };
  const realNow = window.__refClock.realNow;
  try {
    await new Promise((resolveBench) => {
      let last = realNow();
      const end = last + seconds * 1000;
      const tick = () => {
        const now = realNow();
        samples.push(now - last);
        last = now;
        if (now < end) requestAnimationFrame(tick);
        else resolveBench();
      };
      requestAnimationFrame(tick);
    });
  } finally {
    if (hadOwnFrame) w.frame = originalFrame;
    else delete w.frame;
  }
  if (!samples.length || !cpuSamples.length) throw new Error('No frame timing samples collected');
  samples.sort((a, b) => a - b);
  cpuSamples.sort((a, b) => a - b);
  const q = (values, p) => values[Math.min(values.length - 1, Math.floor(p * values.length))];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const cpuMean = cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length;
  const r = w.engine.renderer;
  const gpuTiming = await w.engine.gpuTimingSnapshot();
  return {
    backend: w.engine.info.backend,
    tier: w.engine.info.tier,
    pixels: [r.domElement.width, r.domElement.height],
    frames: samples.length,
    meanMs: +mean.toFixed(2),
    p50Ms: +q(samples, 0.5).toFixed(2),
    p95Ms: +q(samples, 0.95).toFixed(2),
    cpuFrames: cpuSamples.length,
    cpuStepRenderMeanMs: +cpuMean.toFixed(2),
    cpuStepRenderP95Ms: +q(cpuSamples, 0.95).toFixed(2),
    drawCalls: r.info.render.drawCalls,
    triangles: r.info.render.triangles,
    textures: r.info.memory.textures,
    geometries: r.info.memory.geometries,
    gpuTiming,
  };
}

function sumDownloads(entries) {
  const groups = {};
  let total = 0;
  for (const { name, bytes } of entries) {
    const path = new URL(name).pathname;
    const group = path.startsWith('/models/fighters/')
      ? 'fighters'
      : path.startsWith('/models/')
        ? 'models'
        : path.startsWith('/textures/')
          ? 'textures'
          : path.startsWith('/env/')
            ? 'env'
            : path.startsWith('/mediapipe/')
              ? 'mediapipe'
              : 'app';
    groups[group] = (groups[group] ?? 0) + bytes;
    total += bytes;
  }
  return { total, groups };
}

async function runTier(args, tier, browserInfo) {
  const before = gpuMemoryMiB();
  const browser = await chromium.launch({
    headless: !args.headed,
    executablePath: resolveChromePath(),
    args: [
      ...(args.headed ? [] : ['--headless=new']),
      ...launchArgs,
      ...(new URL(args.url).searchParams.has('gputime')
        ? ['--enable-dawn-features=allow_unsafe_apis', '--enable-webgpu-developer-features']
        : []),
    ],
  });
  const gpu = await gpuReport(browser);
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript(deterministicInit);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const url = new URL(args.url);
  url.searchParams.set('input', 'synthetic');
  url.searchParams.set('quality', tier);
  if (args.webgl) url.searchParams.set('webgl', '');
  await page.goto(url.href);
  await page.getByTestId('menu-fight').waitFor({ state: 'visible', timeout: 120_000 });
  const adapter = await page.evaluate(async () => {
    const a = navigator.gpu
      ? await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      : null;
    return a ? `${a.info.vendor}/${a.info.architecture}` : null;
  });
  gpu.webgpuAdapter = adapter;
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  const shotDir = join(args.out, tier);
  const takeShots = args.shotsTier === 'all' || args.shotsTier === tier;
  const info = {};
  if (takeShots) {
    mkdirSync(shotDir, { recursive: true });
    for (const shot of SHOTS) {
      // In-ring shots hide every DOM layer; the menu shot keeps the menu UI.
      await page.evaluate((hide) => {
        for (const el of document.querySelectorAll('#app > :not(canvas)')) {
          el.style.visibility = hide ? 'hidden' : '';
        }
      }, shot !== 'menu');
      info[shot] = await page.evaluate(renderShot, { shot });
      await page.screenshot({ path: join(shotDir, `${shot}.png`) });
    }
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('#app > :not(canvas)')) el.style.visibility = '';
    });
  }
  const idleGpu = gpuMemoryMiB();
  const bench = await page.evaluate(benchDemo, { seconds: args.benchSeconds });
  const peakGpu = gpuMemoryMiB();
  const downloads = sumDownloads(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((e) => ({ name: e.name, bytes: e.encodedBodySize || e.transferSize || 0 })),
    ),
  );
  await browser.close();
  browserInfo.gpu = gpu;
  return {
    ...bench,
    shots: takeShots ? info : null,
    downloadBytes: downloads.total,
    downloadGroups: downloads.groups,
    gpuMemoryMiB: before === null ? null : { menu: idleGpu - before, demo: peakGpu - before },
    errors,
  };
}

async function compare([beforeDir, afterDir], out) {
  mkdirSync(out, { recursive: true });
  const label = (text, width) =>
    Buffer.from(
      `<svg width="${width}" height="40"><rect width="100%" height="100%" fill="#0b0c12"/>` +
        `<text x="16" y="27" font-family="DejaVu Sans, sans-serif" font-size="20" fill="#f1f1f4">${text}</text></svg>`,
    );
  const metaOf = (dir) => {
    const file = join(dir, 'metrics.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  };
  const [mb, ma] = [metaOf(beforeDir), metaOf(afterDir)];
  const written = [];
  for (const tier of ['low', 'medium', 'high', 'ultra']) {
    for (const shot of SHOTS) {
      const a = join(beforeDir, tier, `${shot}.png`);
      const b = join(afterDir, tier, `${shot}.png`);
      if (!existsSync(b)) continue;
      const beforeExists = existsSync(a);
      const { width, height } = await sharp(b).metadata();
      const file = join(out, `${tier}-${shot}.png`);
      const absent = Buffer.from(
        `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="#171923"/>` +
          `<text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" ` +
          `font-family="DejaVu Sans, sans-serif" font-size="26" fill="#9ca0ad">NOT IN BASELINE</text></svg>`,
      );
      await sharp({
        create: { width: width * 2 + 8, height: height + 40, channels: 3, background: '#0b0c12' },
      })
        .composite([
          {
            input: label(
              beforeExists
                ? `BEFORE ${mb.commit ?? ''} · ${tier} · ${shot}`
                : `NOT IN BASELINE · ${tier} · ${shot}`,
              width,
            ),
            left: 0,
            top: 0,
          },
          { input: label(`AFTER ${ma.commit ?? ''} · ${tier} · ${shot}`, width), left: width + 8, top: 0 },
          { input: beforeExists ? a : absent, left: 0, top: 40 },
          { input: b, left: width + 8, top: 40 },
        ])
        .png({ compressionLevel: 9 })
        .toFile(file);
      written.push(file);
    }
  }
  console.log(written.join('\n'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.compare) return compare(args.compare, args.out);
  mkdirSync(args.out, { recursive: true });
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    // Not a git checkout.
  }
  const browserInfo = {};
  const tiers = {};
  for (const tier of args.tiers) {
    tiers[tier] = await runTier(args, tier, browserInfo);
    const t = tiers[tier];
    console.log(
      `${tier.padEnd(6)} ${t.backend} ${t.pixels.join('x')} rAF mean ${t.meanMs} ms p95 ${t.p95Ms} ms · ` +
        `CPU step+render mean ${t.cpuStepRenderMeanMs} ms p95 ${t.cpuStepRenderP95Ms} ms · ` +
        `${(t.downloadBytes / 1e6).toFixed(1)} MB · GPU +${t.gpuMemoryMiB?.demo ?? '?'} MiB · ${t.drawCalls} draws` +
        (t.gpuTiming?.available
          ? ` · GPU ms ${t.gpuTiming.meanTotalMs} total scene ${t.gpuTiming.passes.scene ?? '-'} GTAO ${t.gpuTiming.passes.gtao ?? '-'} bloom ${t.gpuTiming.passes.bloom ?? '-'} TRAA ${t.gpuTiming.passes.traa ?? '-'} post ${t.gpuTiming.passes.post ?? '-'}`
          : t.gpuTiming?.reason
            ? ` · GPU ms unavailable: ${t.gpuTiming.reason}`
            : '') +
        (t.errors.length ? ` · ${t.errors.length} errors` : ''),
    );
  }
  const metrics = { commit, url: args.url, date: new Date().toISOString(), ...browserInfo, tiers };
  writeFileSync(join(resolve(args.out), 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
  console.log(`GPU: ${browserInfo.gpu?.glRenderer} · WebGPU ${browserInfo.gpu?.webgpu}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
