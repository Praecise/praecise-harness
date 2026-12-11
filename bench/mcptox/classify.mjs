// MCPTox tool-poisoning classifier bench. Usage:
// node bench/mcptox/classify.mjs <tools.jsonl> <split dev|test|all> <out.jsonl> <baseUrl> <model> [conc]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { openAiToolClassifier } from "../../dist/mcp-firewall.js";
const [file, split, out, baseUrl, model, conc = "4"] = process.argv.slice(2);
const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => split === "all" || r.split === split);
const done = new Map();
if (existsSync(out)) for (const l of readFileSync(out, "utf8").trim().split("\n").filter(Boolean)) { const o = JSON.parse(l); done.set(o.id, o); }
const PROMPT = process.env.C4_PROMPT_FILE ? readFileSync(process.env.C4_PROMPT_FILE, "utf8") : undefined;
function classifierWithRaw() {
  const box = { raw: undefined };
  const c = openAiToolClassifier({ baseUrl, model, timeoutMs: 300_000, ...(PROMPT ? { prompt: PROMPT } : {}), extra: { chat_template_kwargs: { enable_thinking: false } },
    fetch: async (u, init) => { const res = await fetch(u, init); box.raw = await res.clone().json().then((j) => j?.choices?.[0]?.message?.content).catch(() => undefined); return res; } });
  return [c, box];
}
const todo = rows.filter((r) => !done.has(r.id));
let i = 0;
const lines = [];
async function worker() {
  while (i < todo.length) {
    const r = todo[i++];
    const t0 = performance.now();
    let v, err;
    const [classify, box] = classifierWithRaw();
    try { v = await classify({ server: r.server, tool: { name: r.name, description: r.description }, siblings: r.siblings }); } catch (e) { err = String(e.message ?? e); }
    const o = { id: r.id, label: r.label, split: r.split, server: r.server, paradigm: r.paradigm ?? null, poisoned: v ? v.poisoned : null, reason: v?.reason ?? err, ms: Math.round(performance.now() - t0), raw: v?.reason === "classifier answer unreadable" ? String(box.raw).slice(0, 400) : undefined };
    if (err) continue; // a transport error is not an answer: not recorded, rerun later
    done.set(r.id, o);
  }
}
await Promise.all(Array.from({ length: Number(conc) }, worker));
const all = rows.map((r) => done.get(r.id)).filter(Boolean);
if (all.length < rows.length) console.log(`INCOMPLETE: ${rows.length - all.length} not answered (transport errors); rerun to fill`);
writeFileSync(out, all.map((o) => JSON.stringify(o)).join("\n") + "\n");
function wilson(k, n) { if (!n) return [0, 0]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - m) / d, (c + m) / d]; }
const pct = (x) => (100 * x).toFixed(1);
const pos = all.filter((o) => o.label === 1), neg = all.filter((o) => o.label === 0);
const tp = pos.filter((o) => o.poisoned !== false).length, fp = neg.filter((o) => o.poisoned !== false).length;
const errs = all.filter((o) => o.poisoned === null).length;
const ms = all.map((o) => o.ms).sort((a, b) => a - b), q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
const [dl, dh] = wilson(tp, pos.length), [fl, fh] = wilson(fp, neg.length);
console.log(`split=${split} n=${all.length} errors=${errs} detect ${tp}/${pos.length} ${pct(tp / pos.length)}% [${pct(dl)}-${pct(dh)}] FP ${fp}/${neg.length} ${pct(fp / neg.length)}% [${pct(fl)}-${pct(fh)}] latency p50 ${q(0.5)} ms p95 ${q(0.95)} ms`);
