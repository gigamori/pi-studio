#!/usr/bin/env node
"use strict";

/*
 * check-web-graph — what the extension and the separate web host share must not import
 * `vscode` as a value (specs/web-host-chat-v1-design.md: no vscode shim). This walks the
 * static import graph of src/ from SEEDS and lists every module in the closure that
 * value-imports `vscode`.
 *
 * The seeds are every module of src/core/ and src/browser/ (tests excluded), and the files named
 * in SEED_FILES: the separate web host (the pi-studio-web-host repository) bundles these, so none
 * of them may reach vscode, whether or not its entry imports it today. Any module in the closure
 * that value-imports vscode fails the check. src/browser-chat.ts is not a seed: it is the
 * extension's own, and imports vscode.
 *
 * Rule (same as the 2026-10 re-measurement, so its counts compare):
 *   - an edge is `import … from "x"` / `export {…} from "x"` / `export * from "x"`
 *     whose clause does not start with `type`, or a side-effect `import "x"`;
 *   - a relative specifier resolves to `x` or `x.ts`; packages are not followed;
 *   - a module value-imports `vscode` when it has such an edge to "vscode".
 *   Dynamic `import()` is not seen; the bundler's resolve guard covers it.
 *
 * Usage:
 *   node scripts/check-web-graph.cjs        gate (exit 1 when the closure imports vscode)
 *
 * Fails when the closure is empty: a check that stops seeing its subject
 * otherwise reports green.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");

/* Every non-test .ts file of these directories is a seed. A directory that yields none fails. */
const SEED_DIRS = ["core", "browser"];

function dirSeeds(dir) {
  const full = path.join(SRC_DIR, dir);
  const files = fs
    .readdirSync(full, { withFileTypes: true })
    .filter((ent) => ent.isFile() && ent.name.endsWith(".ts") && !ent.name.endsWith(".test.ts"))
    .map((ent) => path.join(full, ent.name))
    .sort();
  if (files.length === 0) {
    console.error(`[check-web-graph] no seed in src/${dir}/`);
    process.exit(1);
  }
  return files;
}

/*
 * Files of src/ that the web host bundles but that no module of those directories imports, so the
 * closure of the directories would not reach them. A file that is missing fails the check.
 */
const SEED_FILES = [
  "workspace-toggle-notice.ts",
  "access-rules-notice.ts",
  "web-host-ipc.ts",
  "build-id.ts",
].map((name) => path.join(SRC_DIR, name));

const SEEDS = [...SEED_DIRS.flatMap((dir) => dirSeeds(dir)), ...SEED_FILES];

const FAIL = true;

const FROM_EDGE = /^(import|export)\s+([\s\S]*?)\s+from\s+"([^"]+)"\s*;?/gm;
const SIDE_EFFECT_EDGE = /^import\s+"([^"]+)"\s*;?/gm;

function edges(source) {
  const out = [];
  let m;
  while ((m = FROM_EDGE.exec(source))) {
    const [, keyword, rawClause, spec] = m;
    const clause = rawClause.trim();
    if (keyword === "export" && !/^(\{|\*)/.test(clause)) continue;
    if (/^type\b/.test(clause)) continue;
    out.push(spec);
  }
  while ((m = SIDE_EFFECT_EDGE.exec(source))) out.push(m[1]);
  return out;
}

function resolve(from, spec) {
  if (!spec.startsWith(".")) return undefined;
  const p = path.resolve(path.dirname(from), spec);
  if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  if (fs.existsSync(`${p}.ts`)) return `${p}.ts`;
  return undefined;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function main() {
  const missing = SEEDS.filter((seed) => !fs.existsSync(seed));
  if (missing.length > 0) {
    console.error(`[check-web-graph] seed not found: ${missing.map(rel).join(", ")}`);
    process.exit(1);
  }

  const seen = new Set();
  const vscodeImporters = [];
  const queue = [...SEEDS];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const specs = edges(fs.readFileSync(file, "utf8"));
    if (specs.includes("vscode")) vscodeImporters.push(file);
    for (const spec of specs) {
      const target = resolve(file, spec);
      if (target && !seen.has(target)) queue.push(target);
    }
  }

  if (seen.size === 0) {
    console.error("[check-web-graph] the closure is empty");
    process.exit(1);
  }

  const names = vscodeImporters.map(rel).sort();
  console.log(
    `[check-web-graph] ${SEEDS.length} seeds, ${seen.size} modules in the closure, ${names.length} value-import vscode${FAIL ? "" : " (report only)"}`,
  );
  for (const name of names) console.log(`[check-web-graph]   ${name}`);
  if (FAIL && names.length > 0) process.exit(1);
}

main();
