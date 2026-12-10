/**
 * Praecise's own API paths carry no version (owner rule, 28 Nov 2026). This check fails when a
 * path in the source carries a /v1 (or any /vN) segment, unless its line says why:
 *   `no-v1: alias`        an old /v1 path from the first release, kept answering;
 *   `no-v1: third-party`  a path another service defines (an OpenAI-compatible route, an
 *                         outside API we call).
 * Absolute URLs to hosts that are not Praecise's are outside services and pass. Comments pass, and so does
 * prose quoting a path inside a template literal (\`/v1/...\`); the code that serves the path is checked.
 * Usage: tsx scripts/check-no-v1.ts [dir ...]   (default: src)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ["src"];
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const VERSION = /\/v\d+(?=[/"'`?$]|$)/g;
const bad: string[] = [];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : SOURCE.test(name) ? [p] : [];
  });
}

for (const file of roots.flatMap((r) => walk(r))) {
  const text = readFileSync(file, "utf8");
  // A route served from its file's place (src/app/api/.../route.ts) carries the path in its folders.
  if (/(^|\/)v\d+\//.test(file.replace(/\\/g, "/")) && !text.includes("no-v1:")) bad.push(`${file}: the file's own path carries a version`);
  text.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("*") || t.startsWith("//") || t.startsWith("/*") || line.includes("no-v1:")) return;
    for (const m of line.matchAll(VERSION)) {
      const at = m.index ?? 0;
      let s = at;
      while (s > 0 && !/[\s"'`(,]/.test(line[s - 1]!)) s--;
      const token = line.slice(s, at + m[0].length);
      // Prose inside a template literal (\`/v1/...\` in a generated guide) names a path; the code serving it is checked.
      if (line[s - 1] === "`" && line[s - 2] === "\\") continue;
      if (token.includes("://") && !/praecise\./i.test(token)) continue;
      bad.push(`${file}:${i + 1}: ${t.slice(0, 140)}`);
    }
  });
}

if (bad.length) {
  console.error("Own API paths carry no /v1. Use the unversioned path; mark a kept alias `no-v1: alias` and an outside service's path `no-v1: third-party`:");
  for (const b of bad) console.error(`  ${b}`);
  process.exit(1);
}
console.log("no-v1: no own path carries a version");
