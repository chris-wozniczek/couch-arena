import { AI_PROFILES, OpponentAI } from '../core/ai';
import { ArcadePunchPacing } from '../core/arcadePunches';
import { Fighter, PUNCH_STAMINA_COST, resolvePunch } from '../core/combat';
import { DEFAULT_MATCH, Match } from '../core/match';
import type { PunchEvent } from '../core/types';
import { damp } from '../core/math';

export type Corner = 0 | 1;
type Move = Pick<PunchEvent, 'hand' | 'type' | 'target'>;
export interface Contact extends Move {
  corner: Corner;
  atMs: number;
  damage: number;
  blocked: boolean;
}
export interface FightResult {
  winner: Corner | null;
  method: 'TKO' | 'draw' | 'decision';
  landed: [number, number];
  scores: [number, number];
  exchange: Contact[];
}
export interface Beat extends Move {
  corner: Corner;
  start: number;
  at: number;
  blocked: boolean;
  strength: number;
}

export function bestExchange(log: Contact[]) {
  let best = -1;
  let selected: Contact[] = [];
  for (const [i, hit] of log.entries()) {
    const window = log.slice(Math.max(0, i - 3), i + 1).filter((b) => hit.atMs - b.atMs <= 2000);
    const score = window.reduce(
      (s, b) => s + (b.corner === 0 ? b.damage + (b.blocked ? 0 : 3) : b.blocked ? 2 : 0),
      0,
    );
    if (score > best) {
      best = score;
      selected = window;
    }
  }
  return selected;
}

interface Attempt {
  beat: Beat;
  punch: PunchEvent;
  factor: number;
}

export class Bout {
  readonly player = new Fighter('Zip');
  readonly cpu = new Fighter('Hush');
  private log: Contact[] = [];
  readonly guard = [0, 0] as [number, number];
  downAt = Infinity;
  readonly match = new Match([this.player, this.cpu], {
    ...DEFAULT_MATCH,
    rounds: 1,
    roundMs: 30_000,
    introMs: 0,
    countdownMs: 2000,
    maxKnockdowns: 1,
    countStepMs: 240,
  });
  private readonly ai: OpponentAI;
  private readonly pacing = new ArcadePunchPacing();
  private pending?: Attempt;
  private readyAt = 0;
  private incoming?: Beat;
  private contacts: Beat[] = [];
  time = 0;
  guarding = false;

  constructor(seed = Math.floor(Math.random() * 1e6)) {
    this.ai = new OpponentAI(AI_PROFILES.contender, seed);
    this.match.update(0);
  }

  get blocking() {
    return this.guarding && this.time >= this.readyAt && this.match.fighting;
  }

  get warning() {
    return this.incoming?.type;
  }

  get beats() {
    const beats = this.contacts.slice();
    if (this.pending) beats.push(this.pending.beat);
    if (this.incoming) beats.push(this.incoming);
    return beats;
  }

  result(): FightResult {
    const { winner, method } = this.match;
    if (method !== 'draw' && method !== 'decision' && method !== 'TKO') throw new Error('Round not finished');
    return {
      winner,
      method,
      scores: this.match.totals(),
      landed: [this.player.stats.landed, this.cpu.stats.landed],
      exchange: bestExchange(this.log),
    };
  }

  punch(
    type: Beat['type'],
    hand: Move['hand'] = type === 'jab' || type === 'hook' ? 'left' : 'right',
    target: Move['target'] = 'head',
  ) {
    if (
      !this.match.fighting ||
      this.guarding ||
      this.time < this.readyAt ||
      this.player.stamina < PUNCH_STAMINA_COST[type]
    )
      return false;
    const beat: Beat = {
      start: this.time,
      at: this.time + (type === 'jab' ? 0.16 : 0.23),
      corner: 0,
      type,
      hand,
      target,
      blocked: false,
      strength: 0,
    };
    const punch: PunchEvent = {
      type,
      hand: beat.hand,
      target: beat.target,
      speed: 5,
      power: 1,
      time: this.time * 1000,
    };
    beat.blocked = this.ai.defenseNow(punch.time) === 'guard';
    this.pending = { beat, punch, factor: this.player.throwPunch(punch) };
    this.readyAt = beat.at + (type === 'jab' ? 0.22 : 0.35);
    return true;
  }

  private contact({ beat, punch, factor }: Attempt) {
    const [attacker, defender] = beat.corner === 0 ? [this.player, this.cpu] : [this.cpu, this.player];
    const now = this.time * 1000;
    const scale = beat.corner === 0 ? this.pacing.damageScale(1.55, punch, now) : 1;
    const result = resolvePunch(
      attacker,
      defender,
      punch,
      beat.blocked ? 'guard' : 'none',
      factor,
      now,
      scale,
    );
    beat.strength = result.impact;
    this.contacts.push(beat);
    const { type, hand, target, blocked, corner } = beat;
    this.log.push({
      type,
      hand,
      target,
      blocked,
      corner,
      damage: result.damage,
      atMs: Math.round(this.match.elapsedFightMs),
    });
    this.match.recordDamage(beat.corner, result.damage);
    if (this.match.downFighter !== null) this.downAt = this.time;
  }

  tick(dt: number) {
    // Match closes scoring on the bell. Resolve the open part of that last step first.
    const left = this.match.roundClock / 1000;
    if (this.match.fighting && dt >= left) {
      const before = Math.max(0, left - 1e-9);
      return this.advance(before).concat(this.advance(dt - before));
    }
    return this.advance(dt);
  }

  private advance(dt: number) {
    const hits: Attempt[] = [];
    this.time += dt;
    const now = this.time * 1000;
    const fighting = this.match.fighting;
    this.match.update(dt * 1000);
    this.contacts = this.contacts.filter((b) => this.time - b.at < 0.6);
    const priorContacts = this.contacts.length;
    if (!fighting && this.match.fighting) this.ai.reset(now);
    if (this.match.fighting) {
      this.player.tick(dt * 1000, now, this.blocking);
      this.cpu.tick(dt * 1000, now, this.ai.guardUp);
      const attack = this.ai.update({ now, self: this.cpu, playerDefense: this.blocking ? 'guard' : 'none' });
      const action = this.ai.action;
      if (action.kind === 'windup' && action.punch && !this.incoming) {
        this.incoming = {
          ...action.punch,
          start: action.start / 1000,
          at: action.end / 1000,
          corner: 1,
          blocked: this.blocking,
          strength: 0,
        };
      }
      if (this.incoming) this.incoming.blocked = this.blocking;
      if (this.pending) this.pending.beat.blocked = this.ai.defenseNow(now) === 'guard';
      if (this.pending && this.pending.beat.at <= this.time) {
        hits.push(this.pending);
        this.pending = undefined;
      }
      if (attack && this.incoming) {
        hits.push({ beat: this.incoming, punch: attack, factor: this.cpu.throwPunch(attack) });
        this.incoming = undefined;
      }
      // The first stoppage cancels any later contact in the same frame.
      for (const hit of hits.sort((a, b) => a.beat.at - b.beat.at)) {
        if (!this.match.fighting) break;
        this.contact(hit);
      }
    }
    if (!this.match.fighting) {
      this.incoming = undefined;
      this.pending = undefined;
    }
    const ease = damp(28, dt);
    this.guard[0] += (Number(this.blocking) - this.guard[0]) * ease;
    this.guard[1] +=
      (Number(this.match.fighting && this.ai.defenseNow(now) === 'guard') - this.guard[1]) * ease;
    return this.contacts.slice(priorContacts);
  }
}
