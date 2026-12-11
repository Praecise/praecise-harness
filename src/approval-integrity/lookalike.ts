/** Confusable-skeleton comparison for names, domains and agent names. Small hand-kept table, ASCII-folded. */
const MAP: Record<string, string> = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ѕ": "s", "ɡ": "g", "α": "a", "ο": "o", "ν": "v", "ι": "i", "ı": "i", "ӏ": "l", "ⅼ": "l", "0": "o", "1": "l", "5": "s" };
export function skeleton(s: string): string {
  let o = s.normalize("NFKD").toLowerCase().replace(/[̀-ͯ]/g, "");
  o = [...o].map((c) => MAP[c] ?? c).join("");
  return o.replace(/rn/g, "m").replace(/vv/g, "w").replace(/[-_.\s]/g, "");
}
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
/** A name that is not exactly a known name but whose skeleton equals, or is one edit from, a known name's skeleton. */
export function lookalikeOf(name: string, known: readonly string[]): string | undefined {
  if (known.includes(name)) return undefined;
  const s = skeleton(name);
  for (const k of known) { const ks = skeleton(k); if (s === ks || (ks.length >= 6 && distance(s, ks) <= 1)) return k; }
  return undefined;
}
