import { sound } from '../audio/sound';
import type { SynthAction } from '../core/synthetic';
import { InputHub } from '../game/input';
import { listCameras, openCamera, stopCamera, type OpenCamera } from '../tracking/camera';
import { h } from '../ui/dom';
import { drawCamera, drawSkeleton } from '../ui/skeleton';
import { cameraError, guardReady } from './readiness';
import './styles.css';

export interface BlockPartyReady {
  mode: 'solo' | 'local' | 'online';
  input: 'camera' | 'keyboard';
  hub: InputHub;
  camera: OpenCamera | null;
}

export interface BlockPartyFrontendOptions {
  onReady: (ready: BlockPartyReady) => void | Promise<void>;
}

const ART = `${import.meta.env.BASE_URL}block-party/frontend/`;
const KEYS: Record<string, SynthAction> = {
  a: 'jab',
  s: 'cross',
  q: 'leadHook',
  w: 'rearHook',
  z: 'leadUpper',
  x: 'rearUpper',
  arrowleft: 'slipLeft',
  arrowright: 'slipRight',
  arrowdown: 'duck',
  e: 'dropGuard',
};

const button = (label: string, action: () => void, primary = false) =>
  h(
    'button',
    { type: 'button', class: `bp-button${primary ? ' bp-primary' : ''}`, onclick: action },
    h('span', {}, label),
    h('span', { 'aria-hidden': 'true' }, '»'),
  );

/** Lightweight, opt-in frontend. No WebGL renderer or fighter models boot behind these menus.
 * The hub/camera remain owned here until showMenu/dispose; onReady may use them during the fight.
 */
export function mountBlockPartyFrontend(root: HTMLElement, options: BlockPartyFrontendOptions) {
  const host = h('main', { class: 'bp', 'aria-label': 'Couch Arena Block Party' });
  const video = h('video', { playsinline: true, muted: true, autoplay: true, class: 'bp-video' });
  const hub = new InputHub(video);
  root.append(host, video);
  let camera: OpenCamera | null = null;
  let disposeScreen = () => {};
  let disposed = false;
  let generation = 0;
  let handingOff = false;
  let current = 'menu';
  let activeInput: BlockPartyReady['input'] | null = null;

  function stopInput() {
    generation++;
    hub.stop();
    stopCamera(camera);
    camera = null;
    video.srcObject = null;
    activeInput = null;
  }

  function show(name: string, content: HTMLElement) {
    disposeScreen();
    disposeScreen = () => {};
    current = name;
    host.hidden = false;
    host.dataset.screen = name;
    host.replaceChildren(content);
    host.scrollTop = 0;
    const heading = host.querySelector<HTMLElement>('h1, h2');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus({ preventScroll: true });
  }

  function header(section: string) {
    return h(
      'header',
      { class: 'bp-header' },
      h(
        'button',
        { class: 'bp-home', type: 'button', onclick: showMenu, 'aria-label': 'Main menu' },
        h('span', { 'aria-hidden': 'true' }, 'ϟ'),
        ' COUCH ARENA',
      ),
      h('span', { class: 'bp-tab' }, section),
      h('span', { class: 'bp-issue' }, 'ISSUE / 01'),
    );
  }

  function showMenu() {
    if (disposed) return;
    handingOff = false;
    stopInput();
    const art = h('img', {
      class: 'bp-hero-art',
      src: `${ART}zip-rooftop.webp`,
      alt: 'Zip grins behind red boxing gloves above a sunset rooftop ring.',
    });
    const menu = h(
      'section',
      { class: 'bp-menu' },
      h(
        'div',
        { class: 'bp-menu-copy' },
        h('h1', { class: 'bp-logo' }, h('img', { src: `${ART}logo.webp`, alt: 'Couch Arena — Block Party' })),
        h('p', { class: 'bp-eyebrow' }, 'BIG GLOVES. BIGGER PERSONALITIES.'),
        h(
          'nav',
          { class: 'bp-menu-nav', 'aria-label': 'Play modes' },
          button('Fight now', showMatchup, true),
          button('Local versus', () =>
            unavailable(
              'Local versus',
              'Two fighters. One couch. Local versus is not part of this solo Block Party preview.',
            ),
          ),
          button('Online', () =>
            unavailable(
              'Online',
              'The rooftop is local for now. Online matches are not part of this solo Block Party preview.',
            ),
          ),
        ),
        h(
          'div',
          { class: 'bp-menu-links' },
          h(
            'button',
            {
              onclick: () =>
                unavailable(
                  'Leaderboards',
                  'This DEV preview does not submit scores. The leaderboard opens with the full Block Party release.',
                ),
            },
            'Leaderboards',
          ),
          h('span', { 'aria-hidden': 'true' }, '★'),
          h('button', { onclick: settings }, 'Settings'),
        ),
        h('p', { class: 'bp-dev' }, 'DEV PREVIEW · SOLO VS CPU · NOTHING TO INSTALL'),
      ),
      h('div', { class: 'bp-menu-art' }, art),
    );
    show('menu', menu);
  }

  function unavailable(title: string, copy: string) {
    show(
      'support',
      h(
        'section',
        { class: 'bp-support' },
        header(title),
        h(
          'div',
          { class: 'bp-paper' },
          h('p', { class: 'bp-eyebrow' }, 'NOT IN THIS ISSUE'),
          h('h2', {}, title),
          h('p', {}, copy),
          button('Fight Hush instead', showMatchup, true),
          button('Main menu', showMenu),
        ),
      ),
    );
  }

  function settings() {
    const mute = h('input', { type: 'checkbox', 'aria-label': 'Mute sound' });
    mute.checked = sound.muted;
    mute.onchange = () => sound.setMuted(mute.checked);
    show(
      'settings',
      h(
        'section',
        { class: 'bp-support' },
        header('Settings'),
        h(
          'div',
          { class: 'bp-paper' },
          h('h2', {}, 'Your corner'),
          h('label', { class: 'bp-setting' }, mute, 'Mute sound'),
          h('h3', {}, 'Keyboard controls'),
          h(
            'dl',
            { class: 'bp-controls' },
            h('dt', {}, 'A / S'),
            h('dd', {}, 'Jab / cross'),
            h('dt', {}, 'Q / W'),
            h('dd', {}, 'Hooks'),
            h('dt', {}, 'Z / X'),
            h('dd', {}, 'Uppercuts'),
            h('dt', {}, '← / → / ↓'),
            h('dd', {}, 'Slip / duck'),
            h('dt', {}, 'E'),
            h('dd', {}, 'Lower guard'),
          ),
          h(
            'p',
            {},
            'Your camera stays on your device. No microphone is requested. Give your hands some space.',
          ),
          button('Camera check', showCamera),
          button('Main menu', showMenu),
        ),
      ),
    );
  }

  function showMatchup() {
    const fighter = (name: string, description: string, line: string, file: string) =>
      h(
        'article',
        { class: `bp-fighter bp-${name.toLowerCase()}`, 'aria-label': `${name}: ${description}` },
        h('img', { src: ART + file, alt: `${name} in boxing guard` }),
        h('div', { class: 'bp-fighter-caption' }, h('h2', {}, name), h('p', {}, description)),
        h('span', { class: 'bp-sr' }, line),
      );
    show(
      'matchup',
      h(
        'section',
        { class: 'bp-matchup' },
        header('Tale of the tape'),
        h(
          'div',
          { class: 'bp-versus' },
          fighter('Zip', 'Showboat / speed', 'Gimme a smile!', 'zip.webp'),
          h('div', { class: 'bp-vs', 'aria-hidden': 'true' }, 'VS'),
          fighter('Hush', 'Counterpuncher', 'I am.', 'hush.webp'),
        ),
        h(
          'footer',
          { class: 'bp-match-footer' },
          h('p', {}, 'YOU: ZIP', h('span', {}, 'ROOF NO. 9 · CPU: HUSH')),
          button('Camera check', showCamera, true),
        ),
      ),
    );
  }

  async function launch(input: BlockPartyReady['input']) {
    if (handingOff || disposed) return;
    handingOff = true;
    if (input === 'keyboard') {
      stopInput();
      const source = await hub.useSynthetic(1);
      if (disposed || !handingOff) {
        hub.stop();
        return;
      }
      source.autoplay = false;
    }
    activeInput = input;
    disposeScreen();
    disposeScreen = () => {};
    host.hidden = true;
    try {
      await options.onReady({ mode: 'solo', input, hub, camera });
    } catch {
      showMenu();
      unavailable('Hold that bell!', 'The match could not start. Return to the menu and try again.');
    }
  }

  function keyboardSetup() {
    stopInput();
    show(
      'keyboard',
      h(
        'section',
        { class: 'bp-support' },
        header('Keyboard corner'),
        h(
          'div',
          { class: 'bp-paper' },
          h('p', { class: 'bp-eyebrow' }, 'NO CAMERA? NO PROBLEM.'),
          h('h2', {}, 'Keys up!'),
          h(
            'p',
            {},
            'A / S to jab and cross. Q / W to hook. Z / X to uppercut. Arrow keys to slip and duck. Your guard stays up unless you press E.',
          ),
          h('p', {}, 'You are Zip. Hush is the CPU. One rooftop. Settle it.'),
          button('Ring the bell', () => void launch('keyboard'), true),
          button('Use camera instead', showCamera),
          button('Back', showMatchup),
        ),
      ),
    );
  }

  function showCamera() {
    stopInput();
    const token = generation;
    let alive = true;
    let frame = 0;
    let ready = false;
    let readySince = 0;
    let starting = false;
    let tracking = false;
    const canvas = h('canvas', { width: 960, height: 540, 'aria-label': 'Mirrored live camera preview' });
    const placeholder = h(
      'div',
      { class: 'bp-camera-placeholder' },
      h('span', { 'aria-hidden': 'true', class: 'bp-person' }, '◎'),
      h('strong', {}, 'YOUR CORNER. YOUR CAMERA.'),
      h('span', {}, 'Head, shoulders and both hands in frame.'),
    );
    const status = h(
      'p',
      { class: 'bp-camera-status', role: 'status', 'aria-live': 'polite' },
      'Camera is off. Start when you’re ready.',
    );
    const badge = h('span', { class: 'bp-cam-badge' }, '● CAMERA OFF');
    const guard = h('div', { class: 'bp-guard' }, 'LET’S SEE THAT GUARD');
    const select = h('select', { 'aria-label': 'Choose camera', disabled: true });
    const start = button('Enable camera', () => void connect(), true);
    const ring = button(
      'Ring the bell',
      () => {
        if (ready) void launch('camera');
      },
      true,
    );
    ring.disabled = true;
    const check = h(
      'div',
      { class: 'bp-checks', 'aria-label': 'Tracking checks' },
      h('span', { 'data-check': 'camera' }, '○ Camera'),
      h('span', { 'data-check': 'body' }, '○ Upper body'),
      h('span', { 'data-check': 'guard' }, '○ Both hands up'),
    );
    const tickCheck = (key: string, on: boolean, text: string) => {
      const node = check.querySelector<HTMLElement>(`[data-check="${key}"]`)!;
      node.textContent = `${on ? '✓' : '○'} ${text}`;
      node.classList.toggle('bp-pass', on);
    };
    const setStatus = (text: string) => {
      if (status.textContent !== text) status.textContent = text;
    };
    function resetReady() {
      ready = false;
      readySince = 0;
      ring.disabled = true;
    }
    function render(now: number) {
      if (!alive) return;
      frame = requestAnimationFrame(render);
      if (document.hidden) {
        resetReady();
        return;
      }
      const ctx = canvas.getContext('2d')!;
      if (camera) drawCamera(ctx, video);
      const pose = hub.assigned[0];
      if (tracking && pose && hub.trackers[0].present) drawSkeleton(ctx, pose, '#20e5d1');
      const tracker = hub.trackers[0];
      const present = Boolean(tracking && tracker.present && tracker.features?.valid);
      const guarded = present && tracker.features?.guardInFrame && tracker.defense.state.guard;
      if (guarded) {
        readySince ||= now;
        ready = now - readySince >= 700;
      } else resetReady();
      ring.disabled = !ready;
      tickCheck('camera', Boolean(camera && camera.track.readyState === 'live'), 'Camera');
      tickCheck('body', present, 'Upper body');
      tickCheck('guard', Boolean(guarded), 'Both hands up');
      guard.textContent = ready ? 'GUARD LOCKED!' : guarded ? 'HOLD THAT GUARD…' : 'LET’S SEE THAT GUARD';
      guard.classList.toggle('bp-locked', ready);
      if (tracking) {
        const error = hub.mediapipe?.lastError;
        if (camera?.track.readyState !== 'live' || error) {
          resetReady();
          tracking = false;
          start.hidden = false;
          start.disabled = false;
          setStatus(
            error
              ? 'Tracking stopped. Try again, or use keyboard.'
              : 'Camera disconnected. Reconnect and try again, or use keyboard.',
          );
        } else
          setStatus(
            ready
              ? 'Nice guard. Now keep it off the lamp!'
              : present
                ? 'Bring both hands close to your face. Hold for a moment.'
                : 'Step back until your head, shoulders and both hands are visible.',
          );
      }
    }
    async function connect(deviceId?: string) {
      if (starting || !alive) return;
      starting = true;
      tracking = false;
      resetReady();
      start.disabled = true;
      select.disabled = true;
      hub.stop();
      stopCamera(camera);
      camera = null;
      video.srcObject = null;
      setStatus('Waiting for camera permission…');
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
        const opened = await openCamera(deviceId);
        if (!alive || generation !== token) {
          stopCamera(opened);
          return;
        }
        camera = opened;
        video.srcObject = opened.stream;
        await video.play();
        if (!alive || generation !== token) return;
        placeholder.hidden = true;
        badge.textContent = '● CAM 01 · LIVE';
        setStatus('Camera live. Loading body tracking…');
        const cameras = await listCameras();
        if (!alive || generation !== token) return;
        select.replaceChildren(...cameras.map((c) => h('option', { value: c.deviceId }, c.label)));
        select.value = opened.deviceId;
        select.disabled = false;
        hub.setPlayers(1);
        await hub.useCamera('full');
        if (!alive || generation !== token) return;
        tracking = true;
        start.hidden = true;
      } catch (error) {
        if (!alive || generation !== token) return;
        hub.stop();
        stopCamera(camera);
        camera = null;
        video.srcObject = null;
        placeholder.hidden = false;
        badge.textContent = '● CAMERA OFF';
        setStatus(cameraError(error));
        start.querySelector('span')!.textContent = 'Try camera again';
      } finally {
        starting = false;
        if (alive) start.disabled = false;
      }
    }
    select.onchange = () => void connect(select.value);
    show(
      'camera',
      h(
        'section',
        { class: 'bp-camera' },
        header('Camera check'),
        h(
          'div',
          { class: 'bp-camera-layout' },
          h(
            'div',
            { class: 'bp-camera-left' },
            h(
              'div',
              { class: 'bp-viewfinder' },
              canvas,
              placeholder,
              badge,
              h('div', { class: 'bp-frame-corners', 'aria-hidden': 'true' }),
              guard,
            ),
            check,
            h('div', { class: 'bp-camera-tools' }, select, start),
            status,
            h(
              'p',
              { class: 'bp-privacy' },
              'Video stays on your device. No microphone. Clear a little room before you swing.',
            ),
          ),
          h(
            'aside',
            { class: 'bp-coach' },
            h('h2', {}, 'HANDS', h('br'), h('em', {}, 'UP!')),
            h(
              'div',
              { class: 'bp-coach-bottom' },
              h('img', { src: `${ART}coach.webp`, alt: 'The pink-haired referee cheers you on.' }),
              h(
                'div',
                { class: 'bp-coach-actions' },
                h('p', { class: 'bp-bubble' }, 'You bring the hands. I’ll bring the bell.'),
                ring,
                h('button', { class: 'bp-text-button', onclick: keyboardSetup }, 'ϟ Use keyboard'),
                h(
                  'button',
                  {
                    class: 'bp-text-button',
                    onclick: () => {
                      stopInput();
                      showMatchup();
                    },
                  },
                  '← Back',
                ),
              ),
            ),
          ),
        ),
      ),
    );
    // Readiness is based on the actual tracker, never on video playback or a timer alone.
    const unsubscribe = hub.onUpdate((slot, update) => {
      if (slot === 0 && !guardReady(update)) resetReady();
    });
    frame = requestAnimationFrame(render);
    disposeScreen = () => {
      alive = false;
      cancelAnimationFrame(frame);
      unsubscribe();
    };
  }

  const onKey = (event: KeyboardEvent) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLSelectElement ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    if (event.key === 'Escape' && !handingOff) {
      event.preventDefault();
      showMenu();
    }
    if (!handingOff && event.key === 'Enter' && event.target === host.querySelector('h1')) showMatchup();
    if (handingOff && activeInput === 'keyboard') {
      const action = KEYS[event.key.toLowerCase()];
      if (action) {
        event.preventDefault();
        hub.synthetic?.trigger(action, 0);
      }
    }
  };
  window.addEventListener('keydown', onKey);
  const beforeUnload = () => stopInput();
  window.addEventListener('pagehide', beforeUnload);
  showMenu();
  return {
    showMenu,
    get screen() {
      return current;
    },
    dispose() {
      disposed = true;
      handingOff = false;
      disposeScreen();
      stopInput();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', beforeUnload);
      host.remove();
      video.remove();
    },
  };
}
