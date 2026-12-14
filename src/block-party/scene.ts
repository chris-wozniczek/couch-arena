import { clamp, lerp, smoothstep } from '../core/math';
import type { Bout, Corner } from './bout';

const ink = '#100e22',
  paper = '#fff6df',
  gold = '#ffdc27',
  red = '#ff403c',
  cyan = '#35f5ff';
const { sin, cos } = Math;
const art = import.meta.glob<string>('./art/*.webp', { eager: true, query: '?url', import: 'default' });

export class Rooftop {
  private images = new Map<string, HTMLImageElement>();
  private c: CanvasRenderingContext2D;
  constructor(readonly canvas: HTMLCanvasElement) {
    this.c = canvas.getContext('2d', { alpha: false })!;
  }
  async load() {
    await Promise.all([
      document.fonts.load('64px Rooftop'),
      ...Object.entries(art).map(async ([path, url]) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        this.images.set(path.slice(6, -5), image);
      }),
    ]);
  }
  resize() {
    const w = Math.min(1600, Math.round(this.canvas.clientWidth * devicePixelRatio));
    this.canvas.width = w;
    this.canvas.height = Math.round((w * 9) / 16);
    this.c.scale(w / 1600, this.canvas.height / 900);
    this.c.textBaseline = 'middle';
    this.c.textAlign = 'center';
    this.c.lineJoin = 'round';
  }
  private sprite(name: string, x: number, y: number, w: number, h: number) {
    this.c.drawImage(this.images.get(name)!, x, y, w, h);
  }
  private words(s: string, x: number, y: number, size: number, color = paper, angle = 0) {
    const c = this.c;
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    c.font = size + 'px Rooftop';
    c.strokeStyle = ink;
    c.lineWidth = size * 0.15;
    c.strokeText(s, 0, 4);
    c.strokeText(s, 0, 0);
    c.fillStyle = color;
    c.fillText(s, 0, 0);
    c.restore();
  }
  intro(t: number) {
    const c = this.c;
    const push = 1 + 0.07 * (1 - Math.exp(-t * 0.6));
    this.sprite('wide', 800 * (1 - push), 590 * (1 - push), 1600 * push, 915 * push);
    c.save();
    c.translate(-50, 334);
    c.rotate(-0.008);
    c.fillStyle = ink;
    c.fillRect(0, -28, 1800, 60);
    for (let i = 0; i < 10; i++)
      this.words('BLOCK PARTY   /', i * 211 - ((t * 33) % 211), 0, 36, i % 2 ? gold : cyan);
    c.restore();
    this.sprite('roof', -980 * (1 - smoothstep(0, 0.48, t)), 8 + sin(3 * t) * 6, 1000, 342);
    for (let i = 0; i < 62; i++) {
      c.save();
      c.translate((i * 233 + t * 48) % 1600, ((i * 129 + t * (85 + i)) % 930) - 16);
      c.rotate(t * 3 + i);
      c.fillStyle = [gold, red, cyan, paper][i % 4]!;
      c.fillRect(0, 0, 9 * cos(t * 6 + i), 18);
      c.restore();
    }
    this.sprite('left', -490 * (1 - smoothstep(0.18, 0.62, t)), 370 + sin(8 * t) * 10, 495, 555);
    this.sprite('right', 1150 + 460 * (1 - smoothstep(0.32, 0.78, t)), 370 + cos(8 * t) * 10, 450, 555);
  }

  // Local coordinates face right. The two bones meet at a bent elbow that opens toward contact.
  private arm(
    i: Corner,
    near: boolean,
    sx: number,
    sy: number,
    gx: number,
    gy: number,
    rotation: number,
    bend: number,
    compression: number,
  ) {
    const c = this.c;
    const wx = gx - 130 * sin(rotation),
      wy = gy + 130 * cos(rotation);
    const dx = wx - sx,
      dy = wy - sy;
    const length = Math.max(1, Math.hypot(dx, dy));
    const bow = bend * Math.sqrt(Math.max(0, 246 ** 2 - (length * 0.5) ** 2));
    const ex = sx + dx * 0.52 - (dy * bow) / length,
      ey = sy + dy * 0.52 + (dx * bow) / length;
    const size = near ? 1 : 0.9;
    c.save();
    c.translate(sx, sy);
    c.rotate(Math.atan2(ey - sy, ex - sx));
    this.sprite('upper' + i, -90 * size, -101 * size, Math.hypot(ey - sy, ex - sx) + 152 * size, 202 * size);
    if (near) this.sprite('ink' + i, -58, i ? -80 : -64, i ? 116 : 156, i ? 158 : 115);
    c.restore();
    c.save();
    c.translate(ex, ey);
    c.rotate(Math.atan2(wy - ey, wx - ex));
    this.sprite('lower' + i, -60 * size, -75 * size, Math.hypot(wy - ey, wx - ex) + 121 * size, 150 * size);
    c.restore();
    c.save();
    c.translate(gx, gy);
    c.rotate(rotation);
    c.scale((i ? -1 : 1) * size * (1 + 0.09 * compression), size * (1 - 0.12 * compression));
    this.sprite(i ? 'blue' : 'red', -118, -125, 235, 303);
    c.restore();
  }

  private boxer(b: Bout, i: Corner) {
    const c = this.c,
      t = b.time;
    const beats = b.beats;
    const attack = beats.findLast((h) => h.corner === i);
    const hit = beats.findLast((h) => h.corner !== i && h.at <= t);
    const age = hit ? t - hit.at : 1;
    const recoil =
      (hit?.strength ?? 0) *
      smoothstep(0, 0.065, age) *
      (1 - smoothstep(0.07, 0.38, age)) *
      (hit?.blocked ? 0.38 : 1);
    const fall = b.match.downFighter === i ? smoothstep(0.06, 0.92, t - b.downAt) : 0;
    const guard = b.guard[i];
    const phase = t * (i ? 5.2 : 6.8) + i * 3;
    const d = attack ? t - attack.at : 1;
    const wind = attack ? smoothstep(attack.start, attack.at - 0.09, t) * (1 - smoothstep(-0.1, 0, d)) : 0;
    const reach = attack
      ? smoothstep(Math.max(attack.start, attack.at - 0.16), attack.at, t) * (1 - smoothstep(0.026, 0.25, d))
      : 0;
    const hook = attack?.type === 'hook' || attack?.type === 'haymaker';
    const up = attack?.type === 'uppercut';
    const lean = reach * 155 - wind * 57 - recoil * 112;
    const bob = sin(phase) * (i ? 11 : 17) + sin(phase * 2) * 4;
    const x = 226 + (i ? 22 : 0) + cos(phase * 0.55) * 23 + lean;
    const y = 480 + bob + guard * 22 + wind * (up ? 85 : 24) - reach * 31 + fall * 870;
    c.save();
    if (i) {
      c.translate(1600, 0);
      c.scale(-1, 1);
    }
    c.translate(x, y);
    c.rotate(-0.08 + reach * 0.19 - recoil * 0.22 - fall * 0.54 + 0.037 * sin(phase));
    const hand = (near: boolean) => {
      const active = near === (attack?.hand === 'right');
      const a = active ? reach : 0;
      const load = active ? wind : 0;
      const shoulder = near ? -94 : 153;
      const restX = near ? 152 + guard * 68 : 338 - guard * 55;
      const restY =
        (near ? 102 : 3) + (i ? -26 : 7) + sin(phase + (near ? 2 : 0)) * 17 - guard * (near ? 159 : 112);
      // Inverse torso rotation keeps the glove on the opponent's chin as the hips turn.
      const targetX = (attack?.blocked ? 990 : 1128) - x;
      const targetY = (attack?.target === 'body' ? 600 : 422) - y;
      const turn = 0.11 + 0.037 * sin(phase);
      const gx = lerp(restX - load * (hook ? 163 : 72), targetX * cos(turn) + targetY * sin(turn), a);
      const gy =
        lerp(restY + load * (up ? 129 : 12), targetY * cos(turn) - targetX * sin(turn), a) -
        sin(a * Math.PI) * (hook ? 141 : up ? -75 : 28);
      this.arm(
        i,
        near,
        shoulder + (near ? 141 : 12) * a,
        near ? 45 : 28,
        gx,
        gy,
        lerp(near ? 0.2 : 0.39, up ? 0.84 : 1.57, a),
        1 - 0.88 * a,
        active ? clamp(1 - Math.abs(d) / 0.065) : 0,
      );
    };
    hand(false);
    c.save();
    c.transform(1, 0, -lean / 615, 1, 0, 0);
    this.sprite('body' + i, -253, -148, 493, 730);
    c.restore();
    c.save();
    c.translate(77 + reach * 33 - recoil * 47, -74 - 27 * recoil + 10 * cos(phase));
    c.rotate(-0.35 * recoil + 0.045 * sin(phase * 0.76) + guard * 0.12);
    if (i) c.scale(-1, 1);
    if (i) this.sprite('hush', -157, -235, 313, 352);
    else this.sprite('zip', -115, -284, 361, 400);
    c.restore();
    hand(true);
    c.restore();
  }
  private ringside(t: number, cheer: number) {
    const c = this.c;
    this.sprite('sky', -30 + 9 * cos(t), -115, 1660, 806);
    const fans = this.images.get('stands')!;
    const edges = [0, 154, 307, 451, 624, 774, 904, 1013, 1145, 1284];
    for (let i = 0; i < edges.length - 1; i++) {
      const jump = (1 + sin(t * 7 + i * 13.7)) * (5 + 23 * cheer);
      const left = edges[i]!,
        width = edges[i + 1]! - left;
      c.drawImage(fans, left, 0, width, 438, left * 1.31 - 40, 441 - jump, width * 1.31 + 1, 538);
    }
    for (const [k, color] of [red, paper, '#299eff'].entries()) {
      c.fillStyle = ink;
      c.fillRect(-40, 612 + k * 129, 1690, 33);
      c.fillStyle = color;
      c.fillRect(-40, 619 + k * 129, 1690, 19);
      c.fillStyle = paper;
      c.fillRect(-40, 619 + k * 129, 1690, 5);
    }
    c.save();
    c.translate(800 + sin(t * 1.9) * 68, 940);
    c.rotate(0.09 * sin(t * 4));
    c.scale(1 + 0.11 * cheer, 1 + 0.18 * cheer);
    c.translate(0, -337 + 9 * cos(t * 8) - cheer * 18);
    for (const side of [-1, 1]) {
      c.save();
      c.translate(61 * side, 303);
      c.rotate(side * (0.1 * sin(t * 8 + side) + 0.26 * cheer));
      this.sprite(side < 0 ? 'fistL' : 'fistR', -161 - 72 * side, -311, 322, 399);
      c.restore();
    }
    this.sprite('ref', -161, 0, 322, 391);
    c.translate(0, 199);
    c.rotate(0.085 * cos(t * 3));
    this.sprite('hair', -161, -191, 322, 391);
    c.restore();
  }
  private meters(b: Bout) {
    const c = this.c;
    for (const i of [0, 1] as const) {
      const f = b.match.fighters[i],
        color = i ? cyan : red;
      c.save();
      if (i) {
        c.translate(1600, 0);
        c.scale(-1, 1);
      }
      c.transform(1, 0, -0.28, 1, 0, 0);
      c.fillStyle = ink;
      c.fillRect(-12, 8, 335, 63);
      c.fillRect(36, 60, 706, 57);
      c.fillRect(-6, 115, 421, 39);
      for (let j = 0; j < 10; j++) {
        c.fillStyle = '#35273e';
        c.fillRect(46 + j * 68, 68, 63, 41);
        c.fillRect(74 + j * 33, 120, 29, 24);
        c.fillStyle = color;
        c.fillRect(46 + j * 68, 68, 63 * clamp(f.health / 10 - j), 41);
        c.fillStyle = gold;
        c.fillRect(74 + j * 33, 120, 29 * clamp(f.stamina / 10 - j), 24);
      }
      c.restore();
      this.words(i ? 'HUSH' : 'ZIP', i ? 1490 : 87, 38, 61);
      this.words(i ? 'CPU' : 'YOU', i ? 1354 : 226, 37, 35, color);
    }
    c.fillStyle = ink;
    c.strokeStyle = paper;
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(685, 8);
    c.lineTo(915, 8);
    c.lineTo(880, 142);
    c.lineTo(720, 142);
    c.closePath();
    c.fill();
    c.stroke();
    this.words('ROUND 1', 800, 41, 35, gold);
    this.words('0:' + String(Math.ceil(b.match.roundClock / 1000)).padStart(2, '0'), 800, 98, 69);
  }
  fight(b: Bout) {
    const c = this.c,
      t = b.time;
    const hit = b.beats.findLast((h) => h.at <= t);
    const age = hit ? t - hit.at : 1;
    const kick = (hit?.strength ?? 0) * (1 - smoothstep(0, 0.17, age));
    const cheer = (hit?.strength ?? 0) * sin(clamp(age / 0.6) * Math.PI);
    c.save();
    const zoom = 1 + kick * 0.045 + 0.14 * (1 - smoothstep(0, 0.76, t));
    c.translate(800 + sin(t * 150) * kick * 11, 450 + cos(t * 109) * kick * 10);
    c.scale(zoom, zoom);
    c.translate(-800, -450);
    this.ringside(t, cheer);
    const front = b.beats.findLast((h) => h.at - t < 0.16 && t - h.at < 0.25)?.corner ?? 0;
    this.boxer(b, front ? 0 : 1);
    this.boxer(b, front);
    if (hit && age < 0.32) {
      const x = hit.corner ? 460 : 1140,
        y = hit.target === 'body' ? 600 : 417;
      const size = (hit.blocked ? 340 : 540) * (1 + age * 1.6);
      c.globalAlpha = 1 - smoothstep(0.065, 0.23, age);
      this.sprite('flash', x - size / 2, y - size / 2, size, size);
      c.globalAlpha = 1 - smoothstep(0.22, 0.32, age);
      this.words(
        hit.blocked ? 'CLAK!' : hit.type === 'jab' ? 'PAK!' : 'KRAK!',
        hit.corner ? 688 : 912,
        298 - age * 254,
        hit.blocked ? 110 : 154,
        hit.blocked ? paper : gold,
        -0.18,
      );
    }
    c.restore();
    this.meters(b);
    const m = b.match;
    if (m.phase === 'countdown' || (m.fighting && m.elapsedFightMs < 430)) {
      this.words(
        m.fighting ? 'FIGHT!' : m.clock > 1000 ? 'READY?' : 'SET!',
        800,
        401,
        176 + sin(8 * t) * 8,
        gold,
        -0.12,
      );
    } else if (m.phase === 'knockdown' || m.phase === 'roundEnd') {
      this.words(m.phase === 'knockdown' ? 'DOWN! ' + (m.count || '') : 'TIME!', 800, 377, 165, gold, -0.1);
    } else if (b.warning || b.blocking) {
      this.words(b.blocking ? 'GUARD' : b.warning + '!', 800, 508, 70, b.blocking ? cyan : gold, -0.08);
    }
  }
}
