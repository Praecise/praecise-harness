// SPDX-License-Identifier: MIT OR Apache-2.0
// The one way a repository takes kernel code: a pinned copy with a lock file.
//
//   node <kernel checkout>/tools/vendor-kernel.ts <consumer root> [--verifier <dir with verifier.wasm, verifier.js, verifier.d.ts>]
//   node <dir>/kernel/tools/vendor-kernel.ts --check [<consumer root>]        (default: the working directory)
//
// The consumer names what it takes in kernel.vendor.json at its root:
//
//   { "dir": "vendor", "paths": ["common/canonical.ts", "trusted-view/host", ...] }
//
// `paths` are kernel paths (files or directories). They are copied to <dir>/kernel/ under the same relative
// paths, together with the licence files and this script, so the check runs without a kernel checkout. With
// --verifier the built verifier is put in <dir>/verifier-core/. <dir>/kernel.lock.json records the kernel
// commit and the SHA-256 of every vendored file; --check compares the files with it and changes nothing.
// Nothing under <dir>/kernel or <dir>/verifier-core is edited by hand.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ALWAYS = ["LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "tools/vendor-kernel.ts"];
const VERIFIER_FILES = ["verifier.wasm", "verifier.js", "verifier.d.ts"];

const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}
/** The consumer manifest: where vendored files live and which kernel paths are taken. */
export function manifest(root: string): { dir: string; paths: string[] } {
  const m = JSON.parse(readFileSync(join(root, "kernel.vendor.json"), "utf8")) as { dir?: unknown; paths?: unknown };
  if (typeof m.dir !== "string" || !Array.isArray(m.paths) || m.paths.some((p: unknown) => typeof p !== "string")) throw new Error("kernel.vendor.json: { dir, paths[] } expected");
  return { dir: join(root, m.dir), paths: [...new Set([...ALWAYS, ...(m.paths as string[])])] };
}
/** Every vendored file, as a path relative to the vendor directory with forward slashes, with its hash. */
export function vendoredFiles(root: string = process.cwd()): Record<string, string> {
  const { dir } = manifest(root);
  const files = [...walk(join(dir, "kernel")), ...walk(join(dir, "verifier-core"))];
  return Object.fromEntries(files.map((f) => [relative(dir, f).split("\\").join("/"), sha256(f)]));
}
/** Differences between the lock and the files; empty when they agree. */
export function checkLock(root: string = process.cwd()): string[] {
  const lock = JSON.parse(readFileSync(join(manifest(root).dir, "kernel.lock.json"), "utf8")) as { files: Record<string, string> };
  const now = vendoredFiles(root);
  const problems: string[] = [];
  for (const [f, h] of Object.entries(lock.files)) if (now[f] !== h) problems.push(now[f] === undefined ? `missing: ${f}` : `changed: ${f}`);
  for (const f of Object.keys(now)) if (lock.files[f] === undefined) problems.push(`not in the lock: ${f}`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--check") {
    const problems = checkLock(resolve(args[1] ?? "."));
    for (const p of problems) console.error(p);
    console.log(problems.length ? `vendor: ${problems.length} difference(s) from kernel.lock.json` : "vendor: matches kernel.lock.json");
    process.exit(problems.length ? 1 : 0);
  }
  const kernel = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const root = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
  if (!root || !existsSync(join(root, "kernel.vendor.json")) || !existsSync(join(kernel, "spec", "SPEC.md"))) {
    console.error("usage: node <kernel checkout>/tools/vendor-kernel.ts <consumer root with kernel.vendor.json> [--verifier <dir>] | --check [<consumer root>]");
    process.exit(2);
  }
  const git = (...a: string[]): string => spawnSync("git", ["-C", kernel, ...a], { encoding: "utf8" }).stdout.trim();
  if (git("status", "--porcelain", "--untracked-files=no") !== "") { console.error("the kernel checkout has uncommitted changes"); process.exit(1); }
  const { dir, paths } = manifest(root);
  rmSync(join(dir, "kernel"), { recursive: true, force: true });
  for (const p of paths) {
    // Only files the kernel tracks: build output lying in the checkout is not kernel code.
    const tracked = git("ls-files", "--", p).split("\n").filter(Boolean);
    if (tracked.length === 0) { console.error(`the kernel has no ${p}`); process.exit(1); }
    for (const f of tracked) {
      const to = join(dir, "kernel", f);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(kernel, f), to);
    }
  }
  const vi = args.indexOf("--verifier");
  if (vi >= 0) {
    mkdirSync(join(dir, "verifier-core"), { recursive: true });
    const vdir = args[vi + 1];
    if (!vdir) { console.error("--verifier needs a directory"); process.exit(2); }
    for (const f of VERIFIER_FILES) cpSync(join(resolve(vdir), f), join(dir, "verifier-core", f));
  }
  const files = vendoredFiles(root);
  const lock = { kernel_commit: git("rev-parse", "HEAD"), note: "Written by the kernel tool tools/vendor-kernel.ts. Do not edit the vendored files by hand.", files };
  writeFileSync(join(dir, "kernel.lock.json"), JSON.stringify(lock, null, 1) + "\n");
  const v = files["verifier-core/verifier.wasm"];
  console.log(`vendored kernel ${lock.kernel_commit.slice(0, 12)}: ${Object.keys(files).length} files${v ? `, verifier ${v.slice(0, 12)}` : ""}`);
}
