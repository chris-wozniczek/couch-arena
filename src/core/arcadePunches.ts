import type { PunchEvent } from './types';

export class ArcadePunchPacing {
  private lastAt = -Infinity;
  private lastPattern = '';
  private load = 0;
  private repetition = 0;

  damageScale(base: number, punch: PunchEvent, now: number): number {
    const elapsed = now - this.lastAt;
    const pattern = `${punch.type}:${punch.target}`;
    this.load = Math.max(0, this.load - elapsed / 650);
    this.repetition = elapsed < 950 && pattern === this.lastPattern ? Math.min(5, this.repetition + 1) : 0;
    const scale = base / (1 + this.load * 0.14 + this.repetition * 0.13);
    this.load = Math.min(5, this.load + 1);
    this.lastPattern = pattern;
    this.lastAt = now;
    return scale;
  }
}
