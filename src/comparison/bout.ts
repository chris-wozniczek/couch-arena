import { AI_PROFILES, OpponentAI } from '../core/ai';
import { ArcadePunchPacing } from '../core/arcadePunches';
import { Fighter, PUNCH_STAMINA_COST, resolvePunch } from '../core/combat';
import { DEFAULT_MATCH, Match } from '../core/match';
import type { PunchEvent } from '../core/types';
import { strike, type Beat } from './exchange';

interface Attempt {
  beat: Beat;
  punch: PunchEvent;
  factor: number;
}

export class Bout {
  readonly player = new Fighter('Volkov');
  readonly cpu = new Fighter('Reyes');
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

  punch(type: Beat['type']) {
    if (
      !this.match.fighting ||
      this.guarding ||
      this.time < this.readyAt ||
      this.player.stamina < PUNCH_STAMINA_COST[type]
    )
      return false;
    const beat = strike(this.time + (type === 'jab' ? 0.16 : 0.23), 0, type);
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
    this.contacts.push(beat);
    this.match.recordDamage(beat.corner, result.damage);
  }

  tick(dt: number) {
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
        this.incoming = strike(action.end / 1000, 1, action.punch.type, this.blocking, action.punch.target);
        this.incoming.hand = action.punch.hand;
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
    return this.contacts.slice(priorContacts);
  }
}
