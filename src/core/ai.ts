/**
 * Opponent AI for single player. Deterministic given a seed. Produces telegraphed punches (wind-up then
 * impact) the player can read and defend, reacts to incoming punches with difficulty-dependent
 * probability, manages its own stamina, and exposes continuous state for animation.
 */
import type { Fighter } from './combat';
import { clamp } from './math';
import { Rng } from './rng';
import type { DefenseKind, Hand, PunchEvent, PunchType, Target } from './types';

export interface AiProfile {
  id: string;
  name: string;
  /** Average attacks initiated per second while idle. */
  aggression: number;
  /** Telegraph (wind-up) duration in ms: shorter = harder to defend. */
  windupMs: number;
  /** Probability to evade/block a punch it is not committed against. */
  defense: number;
  /** Probability the guard is up while idle. */
  guardiness: number;
  /** Max punches per combo. */
  maxCombo: number;
  /** Damage multiplier for its punches. */
  damageScale: number;
  /** Health multiplier (applied by the game setup). */
  toughness: number;
  /** Player damage multiplier in arcade, before repetition and tempo penalties. */
  playerDamageScale: number;
  /** Timing and initiative for expert counter-fighters. */
  expert?: boolean;
}

export const AI_PROFILES: Record<'rookie' | 'contender' | 'champion' | 'legend', AiProfile> = {
  rookie: {
    id: 'rookie',
    name: 'Rookie Rocco',
    aggression: 0.45,
    windupMs: 720,
    defense: 0.18,
    guardiness: 0.35,
    maxCombo: 2,
    damageScale: 0.7,
    toughness: 0.8,
    playerDamageScale: 0.88,
  },
  contender: {
    id: 'contender',
    name: 'Iron Ivan',
    aggression: 0.9,
    windupMs: 510,
    defense: 0.43,
    guardiness: 0.5,
    maxCombo: 3,
    damageScale: 0.95,
    toughness: 1,
    playerDamageScale: 0.78,
  },
  champion: {
    id: 'champion',
    name: 'Champ "Cobra" Cole',
    aggression: 1.1,
    windupMs: 420,
    defense: 0.52,
    guardiness: 0.62,
    maxCombo: 4,
    damageScale: 1.15,
    toughness: 1.2,
    playerDamageScale: 0.68,
  },
  legend: {
    id: 'legend',
    name: 'The Legend',
    aggression: 1.65,
    windupMs: 260,
    defense: 0.91,
    guardiness: 0.85,
    maxCombo: 6,
    damageScale: 1.55,
    toughness: 1.4,
    playerDamageScale: 0.56,
    expert: true,
  },
};

export type AiActionKind = 'idle' | 'windup' | 'recover' | 'defend' | 'hurt' | 'down' | 'taunt';

export interface AiAction {
  kind: AiActionKind;
  start: number;
  end: number;
  punch?: { type: PunchType; hand: Hand; target: Target };
  defense?: DefenseKind;
  heavy?: boolean;
  counter?: boolean;
}

const COMBOS: ReadonlyArray<ReadonlyArray<[PunchType, Target]>> = [
  [['jab', 'head']],
  [
    ['jab', 'head'],
    ['cross', 'head'],
  ],
  [
    ['jab', 'head'],
    ['jab', 'head'],
    ['cross', 'head'],
  ],
  [
    ['jab', 'head'],
    ['haymaker', 'head'],
  ],
  [
    ['cross', 'head'],
    ['hook', 'head'],
    ['cross', 'head'],
  ],
  [
    ['jab', 'body'],
    ['uppercut', 'head'],
  ],
  [
    ['hook', 'body'],
    ['haymaker', 'head'],
  ],
  [
    ['jab', 'head'],
    ['cross', 'body'],
    ['hook', 'head'],
    ['cross', 'head'],
  ],
  [
    ['uppercut', 'head'],
    ['hook', 'head'],
  ],
  [
    ['jab', 'head'],
    ['cross', 'head'],
    ['hook', 'body'],
    ['uppercut', 'head'],
    ['cross', 'head'],
  ],
  [
    ['jab', 'head'],
    ['cross', 'body'],
    ['hook', 'head'],
    ['jab', 'body'],
    ['uppercut', 'head'],
    ['hook', 'head'],
  ],
];
const LONG_COMBOS = COMBOS.filter((combo) => combo.length >= 3);

export interface AiContext {
  now: number;
  self: Fighter;
  /** The player's current defense (AI prefers attacking openings). */
  playerDefense: DefenseKind;
}

export class OpponentAI {
  action: AiAction = { kind: 'idle', start: 0, end: 0 };
  guardUp = true;
  /** Lateral stepping target in meters (-0.4..0.4), for animation/footwork. */
  stepX = 0;
  private queue: Array<[PunchType, Target]> = [];
  private nextThink = 0;
  private nextStep = 0;
  private counter: [PunchType, Target] | null = null;
  private rng: Rng;
  private lead: Hand = 'left';

  constructor(
    public profile: AiProfile,
    seed = 1,
  ) {
    this.rng = new Rng(seed);
  }

  reset(now: number): void {
    this.action = { kind: 'idle', start: now, end: now };
    this.queue = [];
    this.counter = null;
    this.stepX = 0;
    this.nextStep = now + 350;
    this.guardUp = true;
    this.nextThink = now + 1200;
  }

  /** Current effective defense for resolving a punch landing right now. */
  defenseNow(now: number): DefenseKind {
    const a = this.action;
    if (a.kind === 'defend' && now < a.end) return a.defense ?? 'guard';
    if (a.kind === 'idle' && this.guardUp) return 'guard';
    return 'none';
  }

  private handFor(type: PunchType): Hand {
    const rear: Hand = this.lead === 'left' ? 'right' : 'left';
    if (type === 'jab') return this.lead;
    if (type === 'cross') return rear;
    return this.rng.chance(0.5) ? this.lead : rear;
  }

  private startPunch(now: number, type: PunchType, target: Target, windupScale = 1, counter = false): void {
    const tempo = type === 'jab' ? 0.8 : type === 'cross' ? 1 : type === 'haymaker' ? 1.36 : 1.12;
    const w = this.profile.windupMs * windupScale * tempo;
    this.action = {
      kind: 'windup',
      start: now,
      end: now + w,
      punch: { type, hand: this.handFor(type), target },
      counter,
    };
  }

  /**
   * Advance the AI. Returns a punch event when a wind-up reaches its impact moment.
   */
  update(ctx: AiContext): PunchEvent | null {
    const { now, self } = ctx;
    const a = this.action;
    if (self.down) {
      if (a.kind !== 'down') {
        this.action = { kind: 'down', start: now, end: now + 1e9 };
        this.queue = [];
        this.counter = null;
      }
      return null;
    }
    if (a.kind === 'down') this.action = { kind: 'idle', start: now, end: now };

    if (a.kind === 'windup' && now >= a.end) {
      const p = a.punch!;
      this.action = {
        kind: 'recover',
        start: now,
        end:
          now +
          ((p.type === 'haymaker' ? 310 : 175) + this.rng.range(0, 100)) * (this.profile.expert ? 0.75 : 1),
      };
      return {
        hand: p.hand,
        type: p.type,
        target: p.target,
        speed: 5,
        power: clamp(0.75 + this.rng.range(0, 0.35) * (self.stamina / 100), 0.3, 1.5),
        time: now,
      };
    }
    if (
      (a.kind === 'recover' || a.kind === 'defend' || a.kind === 'hurt' || a.kind === 'taunt') &&
      now >= a.end
    ) {
      const followUp = a.kind === 'recover' ? this.queue.shift() : a.kind === 'defend' ? this.counter : null;
      this.counter = null;
      if (followUp && self.stamina > 16) {
        const counter = a.kind === 'defend';
        this.startPunch(now, followUp[0], followUp[1], counter ? 0.52 : 0.75, counter);
        return null;
      }
      this.queue = [];
      this.action = { kind: 'idle', start: now, end: now };
    }

    if ((this.action.kind === 'idle' || this.action.kind === 'recover') && now >= this.nextStep) {
      const side = this.stepX === 0 ? (this.rng.chance(0.5) ? -1 : 1) : -Math.sign(this.stepX);
      this.stepX = side * this.rng.range(0.18, 0.39);
      this.nextStep = now + this.rng.range(730, 1200) / Math.sqrt(this.profile.aggression);
    }
    if (this.action.kind === 'idle' && now >= this.nextThink) this.think(ctx);
    return null;
  }

  private think(ctx: AiContext): void {
    const { now, self } = ctx;
    const P = this.profile;
    this.nextThink = now + (P.expert ? this.rng.range(115, 235) : this.rng.range(220, 420));
    this.guardUp = this.rng.chance(P.guardiness);
    const tired = self.stamina < 25;
    const opening = ctx.playerDefense === 'none' ? 1.25 : 1;
    const pAttack = ((P.aggression * 0.7 * opening) / (tired ? 2.5 : 1)) * (self.stamina > 10 ? 1 : 0);
    if (this.rng.chance(pAttack)) {
      const maxIdx = Math.min(COMBOS.length - 2, 1 + P.maxCombo * 2);
      const chosen = P.expert ? this.rng.pick(LONG_COMBOS) : COMBOS[this.rng.int(0, maxIdx)]!;
      const combo = chosen
        .slice(0, P.maxCombo)
        .map(([type, target], i): [PunchType, Target] => [
          type,
          (ctx.playerDefense === 'highGuard' ||
            ctx.playerDefense === 'duck' ||
            ctx.playerDefense.startsWith('slip')) &&
          type !== 'uppercut' &&
          i === 0
            ? 'body'
            : ctx.playerDefense === 'bodyGuard' && i === 0
              ? 'head'
              : target,
        ]);
      const [first, ...rest] = combo;
      this.queue = rest.map((c) => [c[0], c[1]]);
      this.startPunch(now, first![0], first![1]);
    } else if (this.rng.chance(0.04)) {
      this.action = { kind: 'taunt', start: now, end: now + 1100 };
    }
  }

  /**
   * Called when the player throws a punch. Decides whether the AI evades/blocks and returns the defense
   * to use in resolution (and animates it).
   */
  reactToPunch(p: PunchEvent, now: number, self: Fighter): DefenseKind {
    const a = this.action;
    const expert = this.profile.expert;
    const committed = a.kind === 'windup' && ((expert && a.counter) || a.end - now < (expert ? 100 : 160));
    if (a.kind === 'hurt' || a.kind === 'down' || a.kind === 'defend' || committed)
      return a.kind === 'windup' ? 'none' : this.defenseNow(now);
    const fatigue = expert ? 0.84 + 0.16 * (self.stamina / 100) : 0.6 + 0.4 * (self.stamina / 100);
    // Faster punches are harder to read.
    const readability = clamp(1.25 - 0.35 * p.power, 0.55, 1.1);
    if (this.rng.chance(this.profile.defense * fatigue * readability)) {
      let d: DefenseKind;
      if (p.target === 'body') d = 'bodyGuard';
      else if (p.type === 'hook' || p.type === 'haymaker')
        d = expert && this.rng.chance(0.25) ? 'highGuard' : 'duck';
      else if (p.type === 'uppercut') d = this.rng.chance(0.5) ? 'slipLeft' : 'highGuard';
      else d = this.rng.pick(['slipLeft', 'slipRight', 'highGuard', 'duck'] as const);
      this.queue = [];
      const evade = d === 'duck' || d === 'slipLeft' || d === 'slipRight';
      this.counter = this.rng.chance(
        expert ? (evade ? 0.97 : 0.85) : this.profile.defense * (evade ? 1.6 : 0.8),
      )
        ? d === 'duck'
          ? ['uppercut', 'head']
          : d === 'bodyGuard'
            ? ['cross', 'head']
            : ['hook', 'body']
        : null;
      this.action = {
        kind: 'defend',
        start: now,
        end: now + (this.counter ? (expert ? 150 : 185) : expert ? 290 : 420),
        defense: d,
      };
      return d;
    }
    return this.defenseNow(now);
  }

  onHit(now: number, heavy: boolean): void {
    this.queue = [];
    this.counter = null;
    const recovery = this.profile.expert ? (heavy ? 360 : 145) : heavy ? 520 : 300;
    this.action = { kind: 'hurt', start: now, end: now + recovery, heavy };
    this.nextThink = Math.max(this.nextThink, now + recovery + (heavy ? 180 : 50));
  }
}
