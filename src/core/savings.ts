import { AttemptRecord, RequestType, TierConfig } from './types';

export interface Store {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}
type Thenable<T> = { then(onfulfilled?: (value: T) => unknown): unknown };

export interface SavingsData {
  day: string;
  freeToday: number;
  paidToday: number;
  freeTotal: number;
  paidTotal: number;
  byTier: Record<string, number>;
  /** How often the free models could not do a kind of request, used by the router's pastEscalations signal. */
  escalations: Record<string, number>;
}

const KEY = 'verityLadder.savings';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export class Savings {
  constructor(private store: Store) {}

  data(): SavingsData {
    const d = this.store.get<SavingsData>(KEY) ?? {
      day: today(),
      freeToday: 0,
      paidToday: 0,
      freeTotal: 0,
      paidTotal: 0,
      byTier: {},
      escalations: {},
    };
    if (d.day !== today()) return { ...d, day: today(), freeToday: 0, paidToday: 0 };
    return d;
  }

  async record(winnerTier: TierConfig | undefined, type: RequestType, signature: string, attempts: AttemptRecord[]): Promise<void> {
    const d = this.data();
    if (winnerTier) {
      const paid = !!winnerTier.paid;
      if (paid) {
        d.paidToday++;
        d.paidTotal++;
      } else {
        d.freeToday++;
        d.freeTotal++;
      }
      d.byTier[winnerTier.name] = (d.byTier[winnerTier.name] ?? 0) + 1;
    }
    // Only when the free models could not do it. A free model that needed its retry, or a second free
    // model that solved it, says nothing about needing a paid one.
    const solvedFree = !!winnerTier && !winnerTier.paid;
    const escalated = !solvedFree && attempts.some((a) => a.produced && !a.ok);
    const k = `${type}:${signature}`;
    if (escalated) d.escalations[k] = (d.escalations[k] ?? 0) + 1;
    await this.store.update(KEY, d);
  }

  pastEscalations(type: RequestType, signature: string): number {
    return this.data().escalations[`${type}:${signature}`] ?? 0;
  }

  async resetEscalations(): Promise<void> {
    const d = this.data();
    d.escalations = {};
    await this.store.update(KEY, d);
  }

  summary(): string {
    const d = this.data();
    const total = d.freeTotal + d.paidTotal;
    const pct = total ? Math.round((d.freeTotal / total) * 100) : 0;
    const tiers = Object.entries(d.byTier)
      .map(([t, n]) => `${t}: ${n}`)
      .join(', ');
    return (
      `**${d.freeToday}** requests handled for free today (${d.paidToday} needed a paid model). ` +
      `All time: ${d.freeTotal} of ${total} free (${pct}%).` +
      (tiers ? ` By tier: ${tiers}.` : '')
    );
  }
}
