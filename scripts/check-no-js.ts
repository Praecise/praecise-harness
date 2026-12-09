// SPDX-License-Identifier: MIT OR Apache-2.0
// Fails when the repository tracks hand-written JavaScript. Praecise code is TypeScript only.
//   node scripts/check-no-js.ts        (npm run check:no-js)
// A tracked .js, .mjs, .cjs or .jsx file passes only when it is listed in ALLOW with the reason.
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Allowed JavaScript: path relative to the repository root, and why it is not hand-written source. */
const ALLOW: Record<string, string> = {
  // generated: none
  // vendored: none
  // config: none
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const js = tracked.filter((f) => /\.(js|mjs|cjs|jsx)$/.test(f));
const bad = js.filter((f) => !Object.hasOwn(ALLOW, f));
const stale = Object.keys(ALLOW).filter((f) => !js.includes(f));
for (const f of bad) console.error(`JavaScript is not allowed: ${f}`);
for (const f of stale) console.error(`ALLOW lists a file that is not tracked JavaScript: ${f}`);
if (bad.length || stale.length) process.exit(1);
console.log(`check-no-js: ${js.length} JavaScript file(s), all allowed`);
