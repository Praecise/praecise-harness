/** D. New-counterparty hold with out-of-band confirmation on a channel registered before the request. */
import { lookalikeOf } from "./lookalike.js";
export interface Seen { id: string; address: string; firstAt: number }
export interface DirectoryEntry { id: string; name: string; address: string }
export interface Verdict { novel: boolean; changedDetails: boolean; lookalike?: string; skipHold: boolean; holdMs: number; verifyOnChannel: boolean }
const HOUR = 3_600_000;

export function classify(cp: { id: string; address: string; name?: string }, amount: number, seen: readonly Seen[], dir: readonly DirectoryEntry[], opts: { baseHoldMs?: number; scaleAt?: number } = {}): Verdict {
  const base = opts.baseHoldMs ?? 12 * HOUR, scaleAt = opts.scaleAt ?? 1000;
  const prior = seen.find((s) => s.id === cp.id);
  const changedDetails = !!prior && prior.address !== cp.address;
  const novel = !prior || changedDetails;
  const inDir = dir.some((d) => d.id === cp.id && d.address === cp.address);
  const lookalike = cp.name ? lookalikeOf(cp.name, dir.map((d) => d.name)) ?? lookalikeOf(cp.id, [...dir.map((d) => d.id), ...seen.map((s) => s.id)]) : lookalikeOf(cp.id, [...dir.map((d) => d.id), ...seen.map((s) => s.id)]);
  const skipHold = !novel || (inDir && !lookalike);
  const factor = Math.min(4, Math.max(1, amount / scaleAt));
  return { novel, changedDetails, lookalike, skipHold, holdMs: skipHold ? 0 : base * factor, verifyOnChannel: !skipHold };
}

export interface Channel { id: string; registeredAt: number }
export class HoldStore {
  private h = new Map<string, { until: number; requestedAt: number; confirmedBy?: string }>();
  open(requestId: string, now: number, holdMs: number): void { this.h.set(requestId, { until: now + holdMs, requestedAt: now }); }
  /** Only a channel registered before the request counts: a channel added after it was made is the attacker's. */
  confirm(requestId: string, ch: Channel): boolean {
    const e = this.h.get(requestId); if (!e || ch.registeredAt >= e.requestedAt) return false;
    e.confirmedBy = ch.id; return true;
  }
  releasable(requestId: string, now: number): boolean { const e = this.h.get(requestId); return !!e && now >= e.until && !!e.confirmedBy; }
  kill(requestId: string): void { this.h.delete(requestId); }
}
