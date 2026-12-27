#!/usr/bin/env node
"use strict";

/*
 * check-test-comments — enforces the LLM-facing test comment policy.
 *
 *   R1  No comments in test files, except the directive allowlist below.
 *       A runner's own configuration is covered too, with one difference: the
 *       pointer template (see POINTER) is the only comment it may carry.
 *   R2  No unreachable references (internal paths, section numbers, commit
 *       hashes, design-doc names) in test titles and assertion messages.
 *
 * Usage:
 *   node scripts/check-test-comments.cjs              gate (exit 1 on violation)
 *   node scripts/check-test-comments.cjs --report     per-file counts, exit 0
 *   node scripts/check-test-comments.cjs --init-allowlist   (re)write the allowlist
 *
 * The allowlist is file-granular on purpose: line-keyed entries break on every
 * edit. A path listed there is exempt from both rules until it is cleaned and
 * removed from the list. Migration is done when the file is deleted.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ALLOWLIST = path.join(__dirname, "test-comments-allowlist.txt");

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  ".git",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  "vendor",
  "coverage",
]);

const DIRECTIVE =
  /@vitest-environment|@ts-expect-error|@ts-ignore|@ts-nocheck|eslint-disable|oxlint-disable|biome-ignore|prettier-ignore|v8 ignore|c8 ignore|istanbul ignore|\bnoqa\b|type:\s*ignore|pragma:|fmt:\s*(on|off)|coding[:=]/;

/*
 * A runner's own configuration and the setup files it names. These assert no
 * contract, so they are not tests, but the same agent reads them and a
 * constraint written here misleads it exactly as one in a test would.
 */
const CONFIG_FILE =
  /(^|\/)(vitest(\.[a-z0-9-]+)?\.config\.[cm]?[jt]s|conftest\.py|test-setup(-[a-z0-9-]+)?\.[cm]?[jt]s)$/;

/*
 * The only comment a config file may carry. A fixed template, not a judgement
 * call: anything measured in sentences is room to restate a constraint, and
 * most constraints fit in one sentence. The named file must exist — a pointer
 * nobody can follow is an unreachable reference. The heading is not verified;
 * checking it would turn documentation drift into a build failure.
 */
const POINTER = /^See ([A-Za-z0-9._/-]+\.md)(?:, "[^"]+")?\.$/;

/*
 * Tuned for these repos. Directory names that the product itself manages
 * (`_projects/`, `project-notes/`) are domain vocabulary, not unreachable
 * references, and are deliberately absent from this list.
 */
const UNREACHABLE = [
  [/§/, "section reference"],
  [/\b\d{4}-\d{2}-\d{2}_[a-z0-9._-]+\.md\b/i, "dated design-doc name"],
  [/\bSPEC:/, "spec pointer"],
  [/\b\d{2}-plan\.md\b/, "design-doc name"],
  [/\bcommit\s+[0-9a-f]{7,}\b/i, "commit hash"],
  [/\btheme\d/i, "internal theme id"],
  [/\b\d+-review\b/, "internal review id"],
  [/\bAC-\d/, "acceptance-criteria id"],
  [/\bdecision\s+\d/i, "design-decision id"],
  [/\bWP-[A-Z]/, "work-package id"],
];

function isTestFile(rel) {
  if (/(^|\/)(scripts)\//.test(rel)) return false;
  if (CONFIG_FILE.test(rel)) return true;
  if (/\.(test|spec)\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(rel)) return true;
  if (/(^|\/)tests?\//.test(rel) && /\.(py|ts|tsx|js|mjs|cjs)$/.test(rel)) return true;
  if (/(^|\/)__tests__\//.test(rel) && /\.(py|ts|tsx|js|mjs|cjs)$/.test(rel)) return true;
  if (/(^|\/)test_[^/]+\.py$/.test(rel)) return true;
  if (/[^/]+_test\.py$/.test(rel)) return true;
  return false;
}

function walk(dir, acc) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), acc);
    } else if (e.isFile()) {
      const rel = path.relative(ROOT, path.join(dir, e.name)).split(path.sep).join("/");
      if (isTestFile(rel)) acc.push(rel);
    }
  }
  return acc;
}

const REGEX_PREV = "(,=:[!&|?{};+-*%^~<>";

function jsComments(src) {
  const out = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let prev = "";
  while (i < n) {
    const c = src[i];
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") j++;
      out.push({ line, text: src.slice(i, j) });
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) {
        if (src[j] === "\n") line++;
        j++;
      }
      out.push({ line: startLine, text: src.slice(i, Math.min(j + 2, n)) });
      i = Math.min(j + 2, n);
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      i = skipString(src, i, c, (nl) => {
        line += nl;
      });
      prev = c;
      continue;
    }
    if (c === "/" && (prev === "" || REGEX_PREV.includes(prev))) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const d = src[j];
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === "\n") break;
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) {
          j++;
          break;
        }
        j++;
      }
      i = j;
      prev = "/";
      continue;
    }
    prev = c;
    i++;
  }
  return out;
}

function skipString(src, start, quote, onNewlines) {
  const n = src.length;
  let i = start + 1;
  let nl = 0;
  while (i < n) {
    const c = src[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "\n") {
      nl++;
      i++;
      if (quote !== "`") break;
      continue;
    }
    if (c === quote) {
      i++;
      break;
    }
    if (quote === "`" && c === "$" && src[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") depth--;
        else if (src[i] === "\n") nl++;
        i++;
      }
      continue;
    }
    i++;
  }
  onNewlines(nl);
  return i;
}

function pyComments(src) {
  const out = [];
  const lines = src.split("\n");
  let triple = null;
  for (let k = 0; k < lines.length; k++) {
    const L = lines[k];
    let i = 0;
    if (triple) {
      const idx = L.indexOf(triple);
      if (idx < 0) continue;
      i = idx + 3;
      triple = null;
    }
    let q = null;
    while (i < L.length) {
      const c = L[i];
      if (q) {
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === q) q = null;
        i++;
        continue;
      }
      if (L.startsWith('"""', i) || L.startsWith("'''", i)) {
        const t = L.slice(i, i + 3);
        const close = L.indexOf(t, i + 3);
        if (close >= 0) {
          i = close + 3;
          continue;
        }
        triple = t;
        break;
      }
      if (c === '"' || c === "'") {
        q = c;
        i++;
        continue;
      }
      if (c === "#") {
        out.push({ line: k + 1, text: L.slice(i) });
        break;
      }
      i++;
    }
  }
  return out;
}

function lineOf(src, index) {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i++) if (src[i] === "\n") line++;
  return line;
}

function jsTitles(src) {
  const out = [];
  const re =
    /(?:^|[^\w$.])(?:it|test|describe)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let m;
  while ((m = re.exec(src)) !== null) out.push({ line: lineOf(src, m.index), text: m[2] });
  const msg = /\bexpect\s*\(\s*[^,()]+,\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1\s*\)/g;
  while ((m = msg.exec(src)) !== null) out.push({ line: lineOf(src, m.index), text: m[2] });
  return out;
}

function pyTitles(src) {
  const out = [];
  const re = /^[ \t]*def[ \t]+(test_\w+)/gm;
  let m;
  while ((m = re.exec(src)) !== null) out.push({ line: lineOf(src, m.index), text: m[1] });
  const msg = /\bassert\b[^\n]*?,[ \t]*(?:f[ \t]*)?(['"])((?:\\.|(?!\1).)*)\1/g;
  while ((m = msg.exec(src)) !== null) out.push({ line: lineOf(src, m.index), text: m[2] });
  return out;
}

function readAllowlist() {
  if (!fs.existsSync(ALLOWLIST)) return new Set();
  return new Set(
    fs
      .readFileSync(ALLOWLIST, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#")),
  );
}

/* Comment markers off, whitespace collapsed, so a block and a line comment compare alike. */
function flattenComment(text) {
  return text
    .replace(/^\/\*+/, "")
    .replace(/\*+\/$/, "")
    .replace(/^\/\//gm, "")
    .replace(/^\s*\*/gm, "")
    .replace(/^\s*#/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function pointerViolation(text) {
  const m = POINTER.exec(flattenComment(text));
  if (!m) return 'not the pointer template `See <path>.md, "<heading>".`';
  if (!fs.existsSync(path.join(ROOT, m[1]))) return `pointer target does not exist: ${m[1]}`;
  return undefined;
}

function inspect(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const py = rel.endsWith(".py");
  const isConfig = CONFIG_FILE.test(rel);
  const comments = (py ? pyComments : jsComments)(src);
  const titles = (py ? pyTitles : jsTitles)(src);
  const violations = [];
  for (const c of comments) {
    if (c.line === 1 && c.text.startsWith("#!")) continue;
    if (DIRECTIVE.test(c.text)) continue;
    if (isConfig) {
      const why = pointerViolation(c.text);
      if (why) violations.push({ rule: "R1", line: c.line, text: why });
      continue;
    }
    violations.push({ rule: "R1", line: c.line, text: c.text.split("\n")[0].slice(0, 100) });
  }
  for (const t of titles) {
    for (const [re, why] of UNREACHABLE) {
      if (re.test(t.text)) {
        violations.push({ rule: "R2", line: t.line, text: `${why}: ${t.text.slice(0, 90)}` });
        break;
      }
    }
  }
  violations.sort((a, b) => a.line - b.line);
  return violations;
}

function main() {
  const mode = process.argv[2] || "--gate";
  const files = walk(ROOT, []).sort();
  const allow = readAllowlist();
  const dirty = [];
  const clean = [];
  for (const rel of files) {
    const v = inspect(rel);
    if (v.length) dirty.push({ rel, v });
    else clean.push(rel);
  }

  if (mode === "--init-allowlist") {
    const body = [
      "# check-test-comments migration allowlist (file-granular).",
      "# Each path is exempt from R1/R2 until it is cleaned and its line removed.",
      "# Migration is complete when this file is deleted.",
      "",
      ...dirty.map((d) => d.rel),
      "",
    ].join("\n");
    fs.writeFileSync(ALLOWLIST, body, "utf8");
    console.log(
      `[check-test-comments] wrote ${dirty.length} paths to ${path.relative(ROOT, ALLOWLIST)}`,
    );
    return;
  }

  if (mode === "--report") {
    console.log(`[check-test-comments] ${files.length} test files scanned`);
    for (const d of dirty) {
      const r1 = d.v.filter((x) => x.rule === "R1").length;
      const r2 = d.v.filter((x) => x.rule === "R2").length;
      console.log(`${String(r1).padStart(4)} R1  ${String(r2).padStart(3)} R2  ${d.rel}`);
    }
    const r1 = dirty.reduce((a, d) => a + d.v.filter((x) => x.rule === "R1").length, 0);
    const r2 = dirty.reduce((a, d) => a + d.v.filter((x) => x.rule === "R2").length, 0);
    console.log(`total: ${r1} R1, ${r2} R2 across ${dirty.length} files (${clean.length} clean)`);
    console.log("not covered: Python docstrings are not checked by R2 in this version");
    return;
  }

  const blocking = dirty.filter((d) => !allow.has(d.rel));
  const stale = [...allow].filter((p) => !dirty.some((d) => d.rel === p));

  if (blocking.length) {
    console.error("[check-test-comments] policy violations:");
    for (const d of blocking) {
      for (const x of d.v) console.error(`  ${d.rel}:${x.line}  ${x.rule}  ${x.text}`);
    }
    console.error("");
    console.error(
      "R1 = comment in a test file (only tool directives are allowed; in a runner config, only the pointer template). R2 = unreachable reference in a test title or assertion message.",
    );
  }
  console.error(
    `[check-test-comments] ${files.length} files scanned, ${allow.size} in allowlist, ${stale.length} allowlist entries now clean (remove them)`,
  );
  console.error(
    "[check-test-comments] pointer-only (runner config, asserts no contract): " +
      (files.filter((f) => CONFIG_FILE.test(f)).join(", ") || "none"),
  );
  console.error(
    "[check-test-comments] not covered: Python docstrings are not checked by R2 in this version",
  );
  if (!files.length) {
    console.error(
      "[check-test-comments] scanned 0 test files — the gate is not seeing the suite (moved directory, changed extension, or a new SKIP_DIRS entry). A green run here would prove nothing.",
    );
    process.exit(1);
  }
  if (blocking.length) process.exit(1);
}

main();
