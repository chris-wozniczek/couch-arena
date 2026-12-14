import { sound } from '../audio/sound';
import type { InputHub } from '../game/input';
import { Bout, type FightResult } from './bout';
import { Rooftop } from './scene';
import './fight.css';

export type { FightResult, Contact } from './bout';
export interface FightOptions {
  hub?: InputHub;
  input?: 'keyboard' | 'camera';
  onResult?: (result: FightResult) => void;
  onMenu?: () => void;
}
const moves = { a: 'jab', s: 'cross', q: 'hook', x: 'uppercut' } as const;
export function mountBlockPartyFight(root: HTMLElement, options: FightOptions = {}) {
  const el = document.createElement('section');
  el.className = 'bp-fight';
  el.innerHTML = `<div class="bp-frame">
 <canvas width="1600" height="900" aria-label="Roof No. 9: Zip (you) versus Hush (CPU)"></canvas>
 <div class="bp-intro"><span class="bp-rules">1 ROUND &nbsp; / &nbsp; 30 SECONDS</span><button class="bp-go" disabled>Inking…</button></div>
 <div class="bp-controls" hidden>
 ${Object.entries(moves)
   .map(([key, name]) => `<button data-key="${key}"><kbd>${key.toUpperCase()}</kbd>${name}</button>`)
   .join('')}
 <button class="bp-guard" aria-pressed="false"><kbd>G</kbd>Guard</button></div>
 <div class="bp-tools" hidden><button class="bp-audio">Sound on</button><button class="bp-pause">Pause</button></div>
 <div class="bp-sheet" hidden><strong role="status"></strong><span></span><button class="bp-resume"></button><button class="bp-menu">Main menu</button></div>
 </div>`;
  root.append(el);
  const get = <T extends HTMLElement = HTMLButtonElement>(q: string) => el.querySelector<T>(q)!;
  const stage = new Rooftop(get<HTMLCanvasElement>('canvas'));
  const intro = get('.bp-intro'),
    start = get('.bp-go'),
    controls = get('.bp-controls'),
    guard = get('.bp-guard'),
    tools = get('.bp-tools'),
    sheet = get('.bp-sheet'),
    resume = get('.bp-resume'),
    audio = get('.bp-audio');
  const events = new AbortController();
  const { signal } = events;
  let bout = new Bout();
  let ready = false,
    live = false,
    paused = false,
    muted = sound.muted;
  const previousMute = sound.muted;
  let frame = 0,
    last = 0,
    introTime = 0;
  const guarding = new Set<string>();
  function setGuard(source: string, on: boolean) {
    if (on) guarding.add(source);
    else guarding.delete(source);
    bout.guarding = guarding.size > 0;
    guard.setAttribute('aria-pressed', String(bout.guarding));
  }
  function clearGuard() {
    guarding.clear();
    setGuard('key', false);
  }
  function syncAudio() {
    audio.textContent = muted ? 'Sound off' : 'Sound on';
    sound.setMuted(!live || muted || paused);
  }
  function schedule() {
    if (!frame && ready && !signal.aborted && !document.hidden && !paused && (live || !intro.hidden))
      frame = requestAnimationFrame(draw);
  }
  function rematch() {
    if (!ready || signal.aborted) return;
    sound.unlock();
    bout = new Bout();
    clearGuard();
    live = true;
    paused = false;
    last = 0;
    intro.hidden = sheet.hidden = true;
    tools.hidden = controls.hidden = false;
    syncAudio();
    sound.crowd(0.2);
    sound.tick();
    schedule();
  }
  function overlay(title: string, details: string, action: string) {
    get('strong').textContent = title;
    get('.bp-sheet span').textContent = details;
    resume.textContent = action;
    sheet.hidden = false;
    tools.hidden = controls.hidden = true;
    get('.bp-menu').hidden = !options.onMenu;
    clearGuard();
    syncAudio();
  }
  function pause() {
    if (!live) return;
    paused = !paused;
    last = 0;
    if (paused) overlay('Time out!', 'Zip vs Hush  /  Roof No. 9', 'Resume');
    else {
      sheet.hidden = true;
      tools.hidden = controls.hidden = false;
      syncAudio();
      schedule();
    }
  }
  function step(dt: number) {
    const { match: m } = bout;
    const phase = m.phase;
    for (const hit of bout.tick(dt)) {
      sound.impact(hit.type, hit.strength, hit.blocked);
      if (!hit.blocked && hit.strength > 0.6) sound.cheer(hit.strength);
    }
    if (phase !== m.phase) {
      if (m.fighting) sound.bell();
      if (m.phase === 'roundEnd' || m.phase === 'knockdown') sound.bell(2);
    }
  }
  function draw(now: number) {
    frame = 0;
    if (paused || document.hidden) return;
    const elapsed = last ? now - last : 0;
    if (last && elapsed < (live ? 15 : 32)) {
      schedule();
      return;
    }
    let dt = Math.min(0.25, elapsed / 1000);
    last = now;
    if (!live) {
      introTime += dt;
      stage.intro(introTime);
      if (introTime < 4) schedule();
      return;
    }
    while (dt > 0) {
      const slice = Math.min(dt, 1 / 120);
      step(slice);
      dt -= slice;
    }
    stage.fight(bout);
    if (bout.match.phase === 'finished') {
      live = false;
      const result = bout.result();
      overlay(
        result.winner === null ? 'Draw!' : result.winner ? 'Hush wins!' : 'Zip wins!',
        result.method + '  /  Punches landed  ' + result.landed.join(' : '),
        'Rematch',
      );
      options.onResult?.(result);
      return;
    }
    schedule();
  }
  function punch(key: string) {
    if (live && !paused && Object.hasOwn(moves, key) && bout.punch(moves[key as keyof typeof moves]))
      sound.whoosh();
  }
  const unsubscribe =
    options.input === 'camera'
      ? options.hub?.onUpdate((player, update) => {
          if (player !== 0 || !live || paused) return;
          setGuard(
            'camera',
            !!update.features && ['guard', 'highGuard', 'bodyGuard'].includes(update.defenseKind),
          );
          for (const p of update.punches) if (bout.punch(p.type, p.hand, p.target)) sound.whoosh();
        })
      : undefined;
  controls
    .querySelectorAll<HTMLButtonElement>('[data-key]')
    .forEach((btn) => (btn.onclick = () => punch(btn.dataset.key!)));
  guard.onpointerdown = (e) => {
    if (!e.isPrimary) return;
    guard.setPointerCapture(e.pointerId);
    setGuard('touch', true);
  };
  guard.onlostpointercapture = () => setGuard('touch', false);
  guard.onclick = (e) => {
    if (e.detail === 0) setGuard('toggle', !guarding.has('toggle'));
  };
  get('.bp-pause').onclick = pause;
  audio.onclick = () => {
    muted = !muted;
    syncAudio();
  };
  start.onclick = rematch;
  resume.onclick = () => (paused ? pause() : rematch());
  get('.bp-menu').onclick = () => {
    dispose();
    options.onMenu?.();
  };
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if (key === 'escape' && live) {
        if (!e.repeat) pause();
        return;
      }
      if (!live || paused) return;
      if (key === 'g' || Object.hasOwn(moves, key)) {
        e.preventDefault();
        if (e.repeat) return;
        if (key === 'g') setGuard('key', true);
        else punch(key);
      }
    },
    { signal },
  );
  window.addEventListener(
    'keyup',
    (e) => {
      if (e.key.toLowerCase() === 'g') setGuard('key', false);
    },
    { signal },
  );
  window.addEventListener('blur', clearGuard, { signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden && live && !paused) pause();
      else schedule();
    },
    { signal },
  );
  function resize() {
    stage.resize();
    if (!ready) return;
    if (intro.hidden) stage.fight(bout);
    else stage.intro(introTime);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(el);
  void stage
    .load()
    .then(() => {
      if (signal.aborted) return;
      ready = true;
      resize();
      start.textContent = 'Fight as Zip!';
      start.disabled = false;
      schedule();
    })
    .catch(() => {
      start.textContent = 'Art failed — reload';
    });
  function dispose() {
    if (signal.aborted) return;
    events.abort();
    observer.disconnect();
    unsubscribe?.();
    cancelAnimationFrame(frame);
    if (live || intro.hidden) {
      sound.setMuted(previousMute);
      void sound.ctx?.suspend();
    }
    el.remove();
  }
  return { rematch, dispose };
}
