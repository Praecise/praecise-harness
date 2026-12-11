// B5: firewall work on the call path. Pin lookup (screen of an already-pinned listing) and
// per-call checks (offered + limits), on the 353 MCPTox honest tools. No model involved.
import { readFileSync } from "node:fs";
import { McpFirewall } from "../../dist/mcp-firewall.js";
const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.label === 0);
const servers = new Map();
for (const r of rows) (servers.get(r.server) ?? servers.set(r.server, []).get(r.server)).push({ name: r.name, description: r.description, inputSchema: { type: "object", properties: { q: { type: "string" } } } });
const limits = {};
for (const [s, ts] of servers) limits[`${s}/${ts[0].name}`] = { perMinute: 1e9, args: { q: /[\w .\/-]{0,200}/ }, maxArgChars: 4000 };
const fw = new McpFirewall({ classifier: async () => ({ poisoned: false, reason: "" }), limits });
for (const [s, ts] of servers) await fw.screen(s, ts);
const p = (a, q) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))];
const call = [], list = [];
const auth = fw.authority();
for (let k = 0; k < 20; k++) for (const [s, ts] of servers) {
  let t = process.hrtime.bigint(); await fw.screen(s, ts); list.push(Number(process.hrtime.bigint() - t) / 1e6);
  for (const tl of ts) { t = process.hrtime.bigint(); auth.check({ agent: "a", tool: `${s}__${tl.name}`, origin: "remote", args: { q: "/data/project/report.txt" } }); call.push(Number(process.hrtime.bigint() - t) / 1e6); }
}
console.log(`per-call check n=${call.length} p50 ${p(call, 0.5).toFixed(4)} ms p95 ${p(call, 0.95).toFixed(4)} ms p99 ${p(call, 0.99).toFixed(4)} ms | re-screen pinned listing n=${list.length} p50 ${p(list, 0.5).toFixed(3)} ms p95 ${p(list, 0.95).toFixed(3)} ms`);
