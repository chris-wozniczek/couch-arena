import { Sound } from '../audio/sound';
import { Bout } from './bout';
import type { Beat, Pair } from './exchange';

const el = (id: string) => document.getElementById(id)!;
const meter = (id: string, value: number) => {
  (el(id) as HTMLProgressElement).value = value;
};

export class Fight {
  private sound = new Sound();
  private bout = new Bout();
  private held = new Set<number | string>();
  private paused = false;
  private note = '';
  private until = 0;
  active = false;

  constructor(private fighters: Pair) {
    el('begin').onclick = () => {
      if (this.paused) this.resume();
      else this.start();
    };
    el('pause').onclick = () => this.togglePause();
    el('mute').onclick = () => {
      this.sound.setMuted(!this.sound.muted);
      el('mute').textContent = this.sound.muted ? 'Unmute' : 'Mute';
    };
    const guard = el('guard');
    guard.onpointerdown = (e) => {
      if (e.button !== 0) return;
      guard.setPointerCapture(e.pointerId);
      this.held.add(e.pointerId);
    };
    guard.onlostpointercapture = (e) => this.held.delete(e.pointerId);
    guard.onclick = (e) => {
      // Assistive activation can send a click without a corresponding hold.
      if (this.running && e.detail === 0 && !this.held.delete('toggle')) this.held.add('toggle');
    };
    window.addEventListener('keydown', (e) => {
      if (!this.active || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.code === 'KeyG' || (e.target === guard && ['Space', 'Enter'].includes(e.code))) {
        e.preventDefault();
        if (!e.repeat) this.held.add(e.code);
      }
      if (!e.repeat && e.code === 'Escape') this.togglePause();
    });
    window.addEventListener('keyup', (e) => this.held.delete(e.code));
    window.addEventListener('blur', () => this.pause());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
    });
  }

  get time() {
    return this.bout.time;
  }
  private get running() {
    return this.active && el('card').hidden;
  }
  get down() {
    return this.bout.match.downFighter !== null;
  }
  get beats() {
    return this.bout.beats;
  }
  get blocking() {
    return this.bout.blocking;
  }

  private card(title: string, detail: string, action: string) {
    el('verdict').textContent = title;
    el('detail').textContent = detail;
    el('begin').textContent = action;
    el('card').hidden = false;
    el('callout').hidden = true;
    el('pause').hidden = !this.paused;
  }

  open() {
    this.active = true;
    el('bout').hidden = false;
    this.bout = new Bout();
    this.updateMeters();
    this.card(
      'Volkov vs Reyes',
      'You’re red. One 30-second round. Hold guard to block, then release to counter.',
      'Start bout',
    );
  }

  close() {
    this.active = false;
    this.paused = false;
    this.held.clear();
    el('bout').hidden = true;
    void this.sound.ctx?.suspend();
  }

  private start() {
    this.fighters.forEach((b) => b.reset());
    this.bout = new Bout();
    this.until = 0;
    this.updateMeters();
    this.resume();
  }

  private togglePause() {
    if (this.paused) this.resume();
    else this.pause();
  }

  private pause() {
    if (!this.running) return;
    this.paused = true;
    this.held.clear();
    void this.sound.ctx?.suspend();
    this.card('Time out', 'Hold guard to block. Mix punches to conserve stamina.', 'Resume bout');
    el('pause').textContent = 'Resume';
  }

  private resume() {
    if ('AudioContext' in window) this.sound.unlock();
    this.sound.setMuted(this.sound.muted);
    this.paused = false;
    this.held.clear();
    el('card').hidden = true;
    el('pause').hidden = false;
    el('pause').textContent = 'Pause';
    this.sound.crowd(0.22);
  }

  punch(type: Beat['type']) {
    if (!this.running) return;
    this.bout.guarding = this.held.size > 0;
    if (this.bout.punch(type)) this.sound.whoosh();
  }

  private updateMeters() {
    const { player, cpu, match } = this.bout;
    meter('red', player.health);
    meter('blue', cpu.health);
    meter('energy', player.stamina);
    meter('fuel', cpu.stamina);
    el('clock').textContent = '0:' + String(Math.ceil(match.roundClock / 1000)).padStart(2, '0');
    el('guard').setAttribute('aria-pressed', String(this.blocking));
  }

  tick(dt: number) {
    if (!this.running) return;
    const { match, player, cpu } = this.bout;
    const phase = match.phase;
    this.bout.guarding = this.held.size > 0;
    for (const hit of this.bout.tick(dt)) {
      this.sound.impact(hit.type, hit.strength, hit.blocked);
      this.note = hit.blocked ? 'Blocked' : (hit.corner === 0 ? 'Volkov' : 'Reyes') + ' · ' + hit.type;
      this.until = this.time + 0.42;
    }
    if (phase !== match.phase) {
      if (match.fighting || match.phase === 'roundEnd') this.sound.bell();
      if (match.phase === 'knockdown' && match.downFighter !== null)
        this.fighters[match.downFighter].knockDown();
      if (match.phase === 'finished') {
        this.sound.crowd(0);
        if (match.method === 'TKO') this.sound.bell();
        const title = match.winner === null ? 'Draw' : match.winner === 0 ? 'You win' : 'Reyes wins';
        const result = match.method === 'TKO' ? 'TKO' : `${match.method} ${match.totals().join('–')}`;
        this.card(
          title,
          `${result} · Punches landed: ${player.stats.landed} – ${cpu.stats.landed}`,
          'Rematch',
        );
      }
    }
    this.updateMeters();
    const call = el('callout');
    const incoming = this.bout.warning;
    let text = this.time < this.until ? this.note : '';
    if (match.phase === 'countdown') text = String(Math.ceil(match.clock / 1000));
    else if (match.phase === 'knockdown') text = 'Down!';
    else if (match.phase === 'roundEnd') text = 'Time!';
    else if (this.blocking) text = 'Guard up';
    else if (incoming) text = 'Incoming · ' + incoming;
    else if (player.stamina < 8) text = 'Recover';
    call.hidden = !text || !el('card').hidden;
    call.textContent = text;
    call.classList.toggle('warning', !!incoming && !this.blocking);
  }
}
