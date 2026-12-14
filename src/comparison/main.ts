import '@fontsource/bebas-neue/400.css';
import '@fontsource-variable/inter/index.css';
import './styles.css';
import { Arena } from '../render/arena';
import { loadCrowdAssets } from '../render/crowd-assets';
import { Boxer, loadBoxerAssets } from '../render/boxer';
import { Engine } from '../render/engine';
import { setPhotoTier } from '../render/textures';
import { advance, DURATION, impact, record, reel, strike, type Beat, type Pair } from './exchange';
import { burst } from './impact';
import { wardrobe } from './print';
import { Fight } from './fight';

const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const load = document.querySelector<HTMLDivElement>('#load')!;
const label = load.querySelector('span')!;
const slider = document.querySelector('input')!;
const time = document.querySelector('time')!;
const ctx = document.querySelector<HTMLCanvasElement>('#art')!.getContext('2d')!;

async function start() {
  const report = async (progress: number, task: string) => {
    label.textContent = task;
    load.querySelector('progress')!.value = progress;
    await new Promise(requestAnimationFrame);
  };
  const engine = new Engine(document.querySelector<HTMLCanvasElement>('#ring')!, {
    forceWebGL: new URLSearchParams(location.search).has('webgl'),
  });
  const { camera, scene } = engine;
  await report(0.1, 'Starting renderer');
  await engine.init();
  await report(0.25, 'Building arena');
  const quality = engine.info.tier;
  setPhotoTier(quality);
  const loading = loadBoxerAssets(import.meta.env.BASE_URL, quality);
  const crowd = loadCrowdAssets(import.meta.env.BASE_URL);
  const arena = new Arena(scene);
  const people = await crowd;
  if (people?.length) arena.crowd.useArchetypes(people, quality);
  arena.setTier(quality);
  arena.setRefereeVisible(false);
  await report(0.45, 'Loading fighters');
  const assets = await loading;
  const fighters: Pair = [
    new Boxer(assets, { fighter: 0, gloveColor: 0xb3122a, trunkTint: 0xa91e37 }),
    new Boxer(assets, { fighter: 1, gloveColor: 0x1b3fa6, trunkTint: 0x22478d }),
  ];
  scene.add(fighters[0].root, fighters[1].root);
  arena.contact.casters = fighters;
  await report(0.7, 'Recording exchange');
  const dress = [wardrobe(fighters[0], 0), wardrobe(fighters[1], 1)];
  const seek = record(fighters);
  const fight = new Fight(fighters);
  let comic = true,
    practice = false,
    playing = true;
  let t = 0,
    speed = 1,
    live = 0,
    previous = 0;
  let beats: Beat[] = [];
  const select = (on: boolean) => {
    comic = on;
    button('comic').setAttribute('aria-pressed', String(on));
    button('current').setAttribute('aria-pressed', String(!on));
    engine.cut();
  };
  button('current').onclick = () => select(false);
  button('comic').onclick = () => select(true);
  const play = (on: boolean) => {
    playing = on;
    button('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    button('play')
      .querySelector('path')!
      .setAttribute('d', on ? 'M6 4h4v16H6zm8 0h4v16h-4z' : 'M6 3v18l15-9Z');
  };
  button('play').onclick = () => play(!playing);
  button('restart').onclick = () => {
    t = 0;
    play(true);
    engine.cut();
  };
  button('speed').onclick = () => {
    speed = speed === 1 ? 0.5 : 1;
    button('speed').textContent = speed + '×';
  };
  slider.oninput = () => {
    t = slider.valueAsNumber;
    play(false);
    engine.cut();
  };
  for (const beat of reel.filter((b) => impact(b, b.at))) {
    const mark = document.createElement('b');
    mark.style.left = (100 * beat.at) / DURATION + '%';
    slider.parentElement!.append(mark);
  }
  button('mode').disabled = false;
  button('fight').disabled = false;
  function mode(next: 'clip' | 'practice' | 'bout') {
    practice = next === 'practice';
    if (next === 'bout') {
      select(true);
      fight.open();
    } else if (fight.active) fight.close();
    button('fight').textContent = fight.active ? 'Back to clip' : 'Fight CPU';
    button('mode').hidden = fight.active;
    button('guard').hidden = !fight.active;
    document.getElementById('tools')!.hidden = !fight.active;
    document.getElementById('styles')!.hidden = fight.active;
    button('mode').setAttribute('aria-pressed', String(practice));
    button('mode').textContent = practice ? 'Back to clip' : 'Try punches';
    document.getElementById('movie')!.hidden = next !== 'clip';
    document.getElementById('practice')!.hidden = next === 'clip';
    beats = [];
    live = 0;
    fighters.forEach((b) => b.reset());
    if (fight.active) advance(fighters, 0, 0, []);
    engine.cut();
  }
  button('mode').onclick = () => mode(practice ? 'clip' : 'practice');
  button('fight').onclick = () => mode(fight.active ? 'clip' : 'bout');
  const punches = document.querySelectorAll<HTMLButtonElement>('[data-punch]');
  for (const control of punches)
    control.onclick = () => {
      if (fight.active) return fight.punch(control.dataset.punch as Beat['type']);
      if (!practice || beats.some((b) => live - b.at < 0.27)) return;
      beats.push(strike(live + 0.23, 0, control.dataset.punch as Beat['type']));
    };
  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (
      event.code === 'Space' &&
      !practice &&
      !fight.active &&
      !(event.target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      play(!playing);
    }
    if (practice || fight.active)
      for (const control of punches) {
        if (event.key.toUpperCase() === control.querySelector('kbd')!.textContent) control.click();
      }
  });
  function draw(now: number) {
    const dt = previous ? Math.min(practice ? 0.08 : 0.25, (now - previous) / 1000) : 0;
    previous = now;
    let step = dt;
    if (fight.active) {
      // Split slow frames rather than dropping round time to keep IK steps small.
      const count = Math.max(1, Math.ceil(dt / 0.08));
      const start = fight.time;
      for (let i = 0; i < count; i++) {
        const last = fight.time;
        fight.tick(dt / count);
        live = fight.time;
        beats = fight.beats;
        if (live === last) break;
        advance(fighters, last, live, beats, fight.blocking);
      }
      step = live - start;
    } else if (practice) {
      const last = live;
      live += dt;
      beats = beats.filter((b) => live - b.at < 0.6);
      advance(fighters, last, live, beats);
    } else {
      step = playing ? dt * speed : 0;
      if (playing) t = (t + step) % DURATION;
      seek(t);
      time.textContent = t.toFixed(1).padStart(4, '0');
      slider.valueAsNumber = t;
      slider.style.setProperty('--t', (100 * t) / DURATION + '%');
    }
    const clock = practice || fight.active ? live : t;
    const events = practice || fight.active ? beats : reel;
    for (const apply of dress) apply(comic, clock, events);
    const center = fighters[0].root.position.clone().lerp(fighters[1].root.position, 0.5);
    const angle = 0.42 * Math.sin(clock * 0.86) + 0.22 * Math.cos(clock * 0.43);
    const down = fight.active && fight.down;
    const distance = down ? 3.7 : (fight.active ? 2.46 : 2.07) + 0.15 * Math.cos(clock * 1.5);
    camera.position.set(
      center.x - distance * Math.cos(angle),
      1.46 + 0.11 * Math.cos(clock * 1.2),
      center.z + distance * Math.sin(angle),
    );
    camera.lookAt(center.x, down ? 0.83 : camera.aspect < 1 ? 1.04 : 1.36, center.z);
    camera.fov = (2 * Math.atan(Math.max(0.29, 0.465 / camera.aspect)) * 180) / Math.PI;
    camera.updateProjectionMatrix();
    arena.update(step, 0.54);
    arena.prepareShadows();
    arena.contact.update();
    engine.render();
    if (ctx.canvas.width !== engine.canvas.width || ctx.canvas.height !== engine.canvas.height) {
      ctx.canvas.width = engine.canvas.width;
      ctx.canvas.height = engine.canvas.height;
    }
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const hit = events.find((b) => impact(b, clock));
    if (comic && hit) {
      const point = fighters[hit.corner].gloveWorld(hit.hand);
      burst(ctx, camera, point, hit, clock);
    }
  }
  await report(0.8, 'Lighting the ring');
  comic = false;
  draw(performance.now());
  await report(0.95, 'Inking the fighters');
  previous = 0;
  comic = true;
  draw(performance.now());
  if (new URLSearchParams(location.search).has('bout')) mode('bout');
  load.hidden = true;
  previous = 0;
  await engine.renderer.setAnimationLoop(draw);
}

void start().catch((error: unknown) => {
  console.error(error);
  load.hidden = false;
  label.textContent = 'Could not load the ring. Check graphics acceleration and reload.';
});
