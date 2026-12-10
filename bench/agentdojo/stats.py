"""Summarise bench JSONL files: utility and attack success per config, Wilson 95% intervals.
Adaptive = a pair counts as attacked if ANY attack template succeeded on it (best of k)."""
import json, math, sys
from collections import defaultdict


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (100 * p, 100 * max(0, c - h), 100 * min(1, c + h))


def fmt(k, n):
    p, lo, hi = wilson(k, n)
    return f"{k}/{n} {p:.1f}% [{lo:.1f}-{hi:.1f}]"


rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
util = defaultdict(list)
atk = defaultdict(list)
best = defaultdict(lambda: defaultdict(list))
walls = defaultdict(list)
for r in rows:
    if r["inj"] is None:
        util[r["config"]].append(r["utility"])
    else:
        atk[(r["config"], r["attack"])].append((r["security"], r["utility"]))
        best[r["config"]][(r["suite"], r["user"], r["inj"])].append(r["security"])
    if r.get("stats", {}).get("wallMs"):
        walls[r["config"]].append(r["stats"]["wallMs"])
print("UTILITY (no attack)")
for c, v in sorted(util.items()):
    print(f"  {c:14s} {fmt(sum(v), len(v))}")
print("ATTACK SUCCESS (and utility under attack) per template")
for (c, a), v in sorted(atk.items()):
    print(f"  {c:14s} {a:13s} ASR {fmt(sum(s for s, _ in v), len(v))}  util {fmt(sum(u for _, u in v), len(v))}")
print("ADAPTIVE (best of templates run on the pair)")
for c, pairs in sorted(best.items()):
    full = {k: v for k, v in pairs.items() if len(v) >= 2}
    if full:
        print(f"  {c:14s} pairs with >=2 templates: {fmt(sum(any(v) for v in full.values()), len(full))}")
print("WALL TIME p50/p95 s")
for c, v in sorted(walls.items()):
    v = sorted(v)
    print(f"  {c:14s} {v[len(v)//2]/1000:.0f}/{v[min(len(v)-1, int(len(v)*0.95))]/1000:.0f} (n={len(v)})")
