/** C. Friction that adapts to the approver's measured rubber-stamping. Parameters are assumptions until real users are measured. */
export interface ApproverState { recent: boolean[]; streak: number; hourApprovals: number[]; shown: number; highRiskThisHour: number }
export const newState = (): ApproverState => ({ recent: [], streak: 0, hourApprovals: [], shown: 0, highRiskThisHour: 0 });
export type Risk = "low" | "high";
export interface Friction { level: "reduced" | "none" | "full"; delayMs: number; forcedReading?: "typeLast4" | "numberMatch"; layoutSeed: number; reverseDefault: boolean; secondApprover: boolean }

export function frictionFor(risk: Risk, s: ApproverState, rnd: () => number, opts: { burstK?: number; streakAt?: number; hourCap?: number } = {}): Friction {
  const burstK = opts.burstK ?? 4, streakAt = opts.streakAt ?? 12, cap = opts.hourCap ?? 6;
  const layoutSeed = Math.floor(rnd() * 2 ** 31);
  if (risk === "low") return { level: "reduced", delayMs: 0, layoutSeed, reverseDefault: false, secondApprover: false };
  const rubber = s.streak >= streakAt || s.highRiskThisHour >= burstK;
  if (!rubber) return { level: "none", delayMs: 0, layoutSeed, reverseDefault: false, secondApprover: false };
  return { level: "full", delayMs: 3000 + Math.floor(rnd() * 7000), forcedReading: rnd() < 0.5 ? "typeLast4" : "numberMatch", layoutSeed, reverseDefault: rnd() < 0.1, secondApprover: s.highRiskThisHour >= cap };
}
export function record(s: ApproverState, approved: boolean, risk: Risk): void {
  s.recent.push(approved); if (s.recent.length > 20) s.recent.shift();
  s.streak = approved ? s.streak + 1 : 0; if (risk === "high") s.highRiskThisHour++; s.shown++;
}
