#!/usr/bin/env node
"use strict";

/*
 * check-addressing — static, full-count enforcement of the message-addressing
 * invariants from the postEvent(target, event) / isAddressed / deliver
 * refactor (webview -> extension-host messages carry an explicit
 * destination). See docs/dev/architecture.md, "lint 時の message-addressing
 * gate" for the design summary. Follows check-config-reads.cjs's house
 * style: these are lints over source text across many files, not per-unit
 * tests, and both scripts share the same warning: both checks fail when
 * they scan nothing. A gate that stops seeing its subject otherwise reports
 * green.
 *
 *   A  webview.postMessage( appears only inside chat-panel-provider.ts's
 *      `postToHost` — the sole path to the real VS Code webview API. Excluded:
 *      the kanban and session-dashboard channels, a different protocol
 *      entirely (see EXCLUDED_POSTMESSAGE_CHANNELS below).
 *
 *   A2 `.postToHost(` is called only inside core/chat-core.ts's `deliver`
 *      (tests excluded), so every event still passes the address check and
 *      the target resolution before it reaches a face.
 *
 *   B  Every `.postEvent(` call in src/ (tests excluded) is the addressed,
 *      two-argument form: first argument a `{ to: ... }` object literal or a
 *      bare identifier (a PostTarget-typed variable — this script has no
 *      type checker, so it accepts any single identifier without verifying
 *      its declared type). extension-ui-context.ts's `bridge.postEvent(` is
 *      exempt file-wide (R1: a session-bound channel whose target the binder
 *      supplies; it stays one-argument by design).
 *
 *   C  The set of `.postEvent(` call sites whose first argument is exactly
 *      `{ to: "activeSurface" }`, identified by <file>:<enclosing symbol>,
 *      must equal ACTIVE_SURFACE_ALLOWLIST exactly. Both extra and missing
 *      entries fail — a "reason string present" rule would let the allowlist
 *      rubber-stamp itself, so this is set equality.
 *
 *   D  In src/webview/, only webview-entry.ts's wrapper may call
 *      `.postMessage(` directly on the value returned by `acquireVsCodeApi()`.
 *
 *   E  Control arm: if any of A-D's scan finds zero candidates, fail. A gate
 *      that has lost sight of its subject must not report green.
 *
 *   F  (P2, U8) The set of function/method declarations anywhere in src/
 *      (tests excluded) whose parameter list has a default value of exactly
 *      `{ to: "activeSurface" }` — a PostTarget-typed parameter that falls
 *      back to the current active surface when the caller passes nothing —
 *      identified by <file>:<declaration name>, must equal
 *      DEFAULT_ACTIVE_SURFACE_LEDGER exactly (both extra and missing fail,
 *      same set-equality discipline as C). This is a separate ledger from C:
 *      C tracks `.postEvent(` *call sites* whose first argument is the
 *      literal; F tracks *declarations* whose default parameter is the
 *      literal, regardless of whether the body reaches `postEvent` or
 *      `deliver`. A symbol can leave C (once its call sites pass an explicit
 *      target) while staying on F's ledger (its default is still that
 *      literal) — this is what happened to 6 of F's 8 entries: U5 gave them
 *      an optional `target` parameter defaulting to `{ to: "activeSurface" }`,
 *      so C's literal-argument scan stopped seeing them (§4.2 of the P2
 *      design) while F is the progress ledger that keeps seeing them. The
 *      remaining 2 entries (`clearExtensionUiState`, `replayExtensionUiState`)
 *      were never on C to begin with — their bodies call `this.deliver(...)`
 *      directly, so they were outside C's `.postEvent(`-scoped view even
 *      before their defaults existed — but F's parameter-list scan finds
 *      them regardless, because it does not read the body.
 *
 * This predicate does not see: dynamic dispatch (computed property access,
 * `.bind()` aliases); whether a target is correct at runtime (only whether a
 * target expression is written); test files (excluded from B-D and F); the
 * bundled dist/webview.js output; smuggling into an excluded channel; a
 * subdirectory under src/webview/ (rule D lists that directory
 * non-recursively); and the 14 sites in `clearExtensionUiState` /
 * `replayExtensionUiState` / `buildSessionUiContext`'s dispatcher sink that
 * call `this.deliver(...)` directly rather than `this.postEvent(...)`.
 * Rules B and C are scoped to the literal text `.postEvent(`; `.deliver(`
 * call sites are outside that scope and B/C do not check them (F's
 * declaration-parameter scan is the one rule that does reach two of those
 * 14 sites, via their enclosing declarations' defaults — see F above). F
 * also does not see a default value assembled from a variable or spread
 * (only the literal form `{ to: "activeSurface" }`, matching C's own
 * literal-only scope), and does not see whether a caller ever overrides the
 * default at a call site — it is a ledger of *what falls back to*
 * `activeSurface` when uncalled-with-a-target, not of how often that
 * fallback is actually exercised at runtime. Nor does it see `deliver`'s
 * escalation-callback egress (`onUndeliveredFault`, invoked when a fault
 * is unaddressed) — no rule here pins the set of non-`postMessage` calls
 * `deliver` may make.
 *
 * Usage:
 *   node scripts/check-addressing.cjs        gate (exit 1 on violation)
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const R1_EXEMPT_FILE = "src/extension-ui-context.ts";
const DELIVER_ENCLOSING_SYMBOL = "deliver";
const POST_TO_HOST_SYMBOL = "postToHost";
const DELIVER_FILE = "src/chat-panel-provider.ts";
/* deliver lives in the shared chat core; postToHost is implemented by each host (A2). */
const DELIVER_CALL_FILE = "src/core/chat-core.ts";
const WEBVIEW_ENTRY_FILE = "src/webview/webview-entry.ts";

/* §5.4 — channels excluded from rule A. A different protocol (dashboard /
 * kanban webviews), not the chat ViewBoundMsg wire this script polices. */
const EXCLUDED_POSTMESSAGE_CHANNELS = [
  "src/kanban/kanban-panel.ts",
  "src/session-dashboard-controller.ts",
];
const EXCLUDED_POSTMESSAGE_DIR_PREFIX = "src/session-dashboard/";

/*
 * `<file>:<enclosing symbol>` -> one-line reason, for every `.postEvent(` call
 * site whose target is exactly `{ to: "activeSurface" }`. Measured against
 * the live source (2026-08-29); update this list — not the scan logic above —
 * when a site's target legitimately changes. Grouped by role; sites sharing a
 * role share a reason.
 */
const SUMMARIZE_REASON =
  "R4 — branch-summary progress/completion events; the function is shared with the dashboard flow, which has no originating surface (isActiveTarget guard stays a guard, not folded into the target)";
const LIFECYCLE_REASON =
  "R4 — submit/lifecycle path, no statically-confirmed session/surface id in scope";
const PUSH_REASON = "R4 — push-family event to the current surface";
const CONTROLLER_REASON =
  "R4 — controller push/notification, no statically-confirmed session/surface id in scope";
const AUTH_REASON =
  "R4 — the reply to a face of VS Code; a browser page's login, logout or panel request is addressed to that page's surface";
const NOTIFICATION_ACTION_REASON =
  "R4 — the Show button of a VS Code notification, which belongs to no surface: the card opens on the face the user is using";

const ACTIVE_SURFACE_ALLOWLIST = {
  "src/chat-panel-provider.ts:handleSummarizeBranch": SUMMARIZE_REASON,
  "src/core/chat-core.ts:_doEnsureSession": LIFECYCLE_REASON,
  "src/core/chat-core.ts:postSessionCreateFault": LIFECYCLE_REASON,
  "src/core/chat-core.ts:announceExtensionChangelog": NOTIFICATION_ACTION_REASON,
  "src/core/chat-core.ts:insertTextToInput": PUSH_REASON,
  "src/core/chat-core.ts:showCommandQuickPick": PUSH_REASON,
  "src/auth-model-controller.ts:pushAuthStatus": AUTH_REASON,
  "src/auth-model-controller.ts:handleLogin": AUTH_REASON,
  "src/auth-model-controller.ts:handleAuthEvent": AUTH_REASON,
  "src/models-json-controller.ts:pushList": CONTROLLER_REASON,
  "src/models-json-controller.ts:postModelsDev": CONTROLLER_REASON,
};

/*
 * F ledger (P2, U8) — `<file>:<declaration name>` for every function/method
 * whose parameter list carries a default of exactly `{ to: "activeSurface" }`.
 * Measured against the live source (2026-08-29, U5/U6 already applied);
 * update this list — not the scan logic — when a declaration's default
 * legitimately changes.
 *
 * 8 entries, three reasons:
 *
 * - 5 are exactly the push helpers in chat-panel-provider.ts that U5 moved
 *   off ACTIVE_SURFACE_ALLOWLIST when it gave them an optional `target`
 *   parameter (§4.2 of the P2 design). Rule C's `.postEvent(`-literal scan
 *   stopped seeing these once the literal moved from the call site into the
 *   default, which is the "silently disappears from the progress ledger"
 *   failure mode F exists to close.
 * - 2 (`clearExtensionUiState`, `replayExtensionUiState`) never appeared in
 *   ACTIVE_SURFACE_ALLOWLIST at all — their bodies call `this.deliver(...)`
 *   directly, not `.postEvent(...)`, so rule C's scan was never eligible to
 *   see them even before their defaults existed (see the "14 sites" note in
 *   this file's header). F's scan reads only the parameter list text,
 *   not the body, so it finds both regardless of which of the two the body
 *   calls; excluding them would require F to inspect the body and would
 *   make the ledger self-referential to C's history rather than a plain
 *   census of today's source.
 * - 1 (`tools-yaml-controller.ts:pushToolList`) moved off
 *   ACTIVE_SURFACE_ALLOWLIST when the tools routes started passing the surface
 *   that sent the command, so a browser page gets its own list. The default
 *   serves Pi: Manage Tools, which the palette runs with no surface.
 *
 * `session-tab-registry.ts:pushTabs` left this ledger in P3/U-E (D-1):
 * its default changed from `{ to: "activeSurface" }` to
 * `{ to: "allSurfaces" }`, so it no longer matches F's predicate.
 */
const DEFAULT_ACTIVE_SURFACE_REASON =
  "P2/U5 — optional target parameter defaults to today's single-surface send; still activeSurface until P3 wires an explicit target at every call site";
const DEFAULT_ACTIVE_SURFACE_REASON_DELIVER =
  "P2/U5 — optional target parameter defaults to today's single-surface send (reaches deliver(), not postEvent(), so rule C never tracked this site); still activeSurface until P3 wires an explicit target at every call site";
const DEFAULT_ACTIVE_SURFACE_REASON_TOOL_LIST =
  "the tools routes pass the commanding surface; the default serves Pi: Manage Tools, a palette command with no surface";

const DEFAULT_ACTIVE_SURFACE_LEDGER = {
  "src/core/chat-core.ts:clearExtensionUiState": DEFAULT_ACTIVE_SURFACE_REASON_DELIVER,
  "src/core/chat-core.ts:pushSystemPrompt": DEFAULT_ACTIVE_SURFACE_REASON,
  "src/core/chat-core.ts:pushState": DEFAULT_ACTIVE_SURFACE_REASON,
  "src/core/chat-core.ts:pushMessages": DEFAULT_ACTIVE_SURFACE_REASON,
  "src/core/chat-core.ts:replayExtensionUiState": DEFAULT_ACTIVE_SURFACE_REASON_DELIVER,
  "src/core/chat-core.ts:pushUiConfig": DEFAULT_ACTIVE_SURFACE_REASON,
  "src/core/chat-core.ts:pushCommandList": DEFAULT_ACTIVE_SURFACE_REASON,
  "src/tools-yaml-controller.ts:pushToolList": DEFAULT_ACTIVE_SURFACE_REASON_TOOL_LIST,
};

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function listFiles(dir, { recursive, testFiles }) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) out.push(...listFiles(full, { recursive, testFiles }));
      continue;
    }
    if (!ent.name.endsWith(".ts")) continue;
    const isTest = ent.name.endsWith(".test.ts");
    if (isTest && !testFiles) continue;
    if (!isTest && testFiles === "only") continue;
    out.push(full);
  }
  return out;
}

/*
 * Replace string/template/comment/regex-literal contents with spaces,
 * preserving length and line breaks, so brace/paren counting below never
 * trips on a quote or bracket that is only text. Regex literals are handled
 * separately from strings: a regex body can itself contain quotes and
 * brackets (measured: chat-panel-provider.ts's `skillRe` at the time of
 * writing contains a literal `"` inside `/<skill ... name="..."/`), and if
 * left unstripped it desyncs every quote/brace count for the rest of the
 * file — this is why cleaning is needed at all, not just a nicety.
 */
function cleanText(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === "/" && c2 === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") {
        out += " ";
        j++;
      }
      i = j;
      continue;
    }
    if (c === "/" && c2 === "*") {
      let j = i + 2;
      out += "  ";
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) {
        out += src[j] === "\n" ? "\n" : " ";
        j++;
      }
      out += "  ";
      i = j + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      let j = i + 1;
      out += " ";
      while (j < n && src[j] !== quote) {
        if (src[j] === "\\") {
          out += src[j] === "\n" ? "\n" : " ";
          out += src[j + 1] === "\n" ? "\n" : " ";
          j += 2;
          continue;
        }
        out += src[j] === "\n" ? "\n" : " ";
        j++;
      }
      out += " ";
      i = j + 1;
      continue;
    }
    if (c === "/") {
      const prevSig = out.replace(/\s+$/, "").slice(-1);
      const regexStartCtx = /[([{,;:=!&|?+\-*%^~<>]/.test(prevSig) || prevSig === "";
      if (regexStartCtx) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n && src[j] !== "\n") {
          if (src[j] === "\\") {
            j += 2;
            continue;
          }
          if (src[j] === "[") inClass = true;
          else if (src[j] === "]") inClass = false;
          else if (src[j] === "/" && !inClass) {
            closed = true;
            break;
          }
          j++;
        }
        if (closed) {
          let k = j + 1;
          while (k < n && /[a-z]/i.test(src[k])) k++;
          for (let p = i; p < k; p++) out += src[p] === "\n" ? "\n" : " ";
          i = k;
          continue;
        }
        // No closing "/" before end of line — division, not a regex literal.
      }
    }
    out += c;
    i++;
  }
  return out;
}

function findMatchingClose(text, openIdx, openCh, closeCh) {
  let depth = 1;
  for (let k = openIdx + 1; k < text.length; k++) {
    if (text[k] === openCh) depth++;
    else if (text[k] === closeCh) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

const DECL_EXCLUDED_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "do",
  "else",
  "with",
  "function",
  "return",
  "new",
  "typeof",
  "delete",
  "void",
  "in",
  "of",
  "yield",
  "await",
  "case",
  "throw",
  "instanceof",
]);

/*
 * From the index right after a parameter list's closing ")", scan forward
 * (skipping over any nested (), [] — e.g. an arrow return type like
 * `(event: unknown) => void`): a top-level "{" before a top-level ";" marks
 * a function body opening. Used to tell a declaration (`name(...) { ... }`)
 * from a call (`name(...);`) without a real parser.
 */
function findBodyOpenAfterParams(text, afterCloseParenIdx) {
  let depth = 0;
  for (let k = afterCloseParenIdx; k < text.length; k++) {
    const c = text[k];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && c === "{") return k;
    else if (depth === 0 && c === ";") return -1;
  }
  return -1;
}

/*
 * Finds every named function/method body in `clean` text: `name(...)  { `
 * and `name<T>(...) { ` (a single, non-nested generic parameter is
 * supported — enough for this codebase's `bindDialogAbort<T>`-shaped
 * methods). Returns frames sorted by start offset; enclosingSymbol() below
 * picks the innermost one containing a given offset. Anonymous closures
 * (arrows with no preceding name, `if`/`for`/`catch` blocks, control-flow
 * bodies) are not framed, so code inside them stays attributed to whichever
 * named method textually contains them — matching how a human reads "which
 * method is this call in".
 */
function computeFrames(clean) {
  const declRe = /\b([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(/g;
  const frames = [];
  let m;
  while ((m = declRe.exec(clean))) {
    const name = m[1];
    if (DECL_EXCLUDED_KEYWORDS.has(name)) continue;
    const openIdx = m.index + m[0].lastIndexOf("(");
    const closeParenIdx = findMatchingClose(clean, openIdx, "(", ")");
    if (closeParenIdx < 0) continue;
    const bodyOpen = findBodyOpenAfterParams(clean, closeParenIdx + 1);
    if (bodyOpen < 0) continue;
    const bodyClose = findMatchingClose(clean, bodyOpen, "{", "}");
    if (bodyClose < 0) continue;
    frames.push({ name, start: bodyOpen, end: bodyClose });
  }
  frames.sort((a, b) => a.start - b.start);
  return frames;
}

function enclosingSymbol(frames, offset) {
  let best = null;
  for (const f of frames) {
    if (f.start <= offset && offset <= f.end && (!best || f.start > best.start)) best = f;
  }
  return best ? best.name : null;
}

/* Splits the arguments of a call whose "(" is at `openIdx` in `clean` into
 * top-level (depth-0) comma-separated slices, returned as [start, end)
 * offsets into `clean` (and therefore into the same-length `src`). */
function splitTopLevelArgs(clean, openIdx, closeIdx) {
  const parts = [];
  let depth = 0;
  let start = openIdx + 1;
  for (let k = openIdx + 1; k < closeIdx; k++) {
    const c = clean[k];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push([start, k]);
      start = k + 1;
    }
  }
  parts.push([start, closeIdx]);
  // Drop a trailing empty slice from a trailing comma before the closing ")"
  // (the codebase's formatter writes multi-line calls that way).
  while (
    parts.length &&
    clean.slice(parts[parts.length - 1][0], parts[parts.length - 1][1]).trim() === ""
  ) {
    parts.pop();
  }
  return parts;
}

function findPostEventCalls(clean, src) {
  const calls = [];
  const callRe = /\.postEvent\(/g;
  let m;
  while ((m = callRe.exec(clean))) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findMatchingClose(clean, openIdx, "(", ")");
    if (closeIdx < 0) continue;
    const args = splitTopLevelArgs(clean, openIdx, closeIdx);
    const line = src.slice(0, m.index).split("\n").length;
    calls.push({ openIdx, closeIdx, args, line });
  }
  return calls;
}

function srcSlice(src, [start, end]) {
  return src.slice(start, end).trim();
}

function checkRuleA(errors, counts) {
  const files = listFiles(SRC_DIR, { recursive: true, testFiles: true });
  let scanned = 0;
  for (const file of files) {
    const relFile = rel(file);
    if (
      EXCLUDED_POSTMESSAGE_CHANNELS.includes(relFile) ||
      relFile.startsWith(EXCLUDED_POSTMESSAGE_DIR_PREFIX)
    ) {
      continue;
    }
    const src = fs.readFileSync(file, "utf-8");
    const clean = cleanText(src);
    const re = /webview\.postMessage\(/g;
    let m;
    let frames = null;
    while ((m = re.exec(clean))) {
      scanned++;
      const line = src.slice(0, m.index).split("\n").length;
      if (relFile !== DELIVER_FILE) {
        errors.push(
          `A: ${relFile}:${line}: webview.postMessage( outside chat-panel-provider.ts (only postToHost may call it)`,
        );
        continue;
      }
      if (!frames) frames = computeFrames(clean);
      const sym = enclosingSymbol(frames, m.index);
      if (sym !== POST_TO_HOST_SYMBOL) {
        errors.push(
          `A: ${relFile}:${line}: webview.postMessage( inside "${sym ?? "<module scope>"}", not postToHost`,
        );
      }
    }
  }
  counts.A = scanned;
  if (!scanned) errors.push("A: scanned nothing — no webview.postMessage( found anywhere in src/");
}

function checkRuleA2(errors, counts) {
  const files = listFiles(SRC_DIR, { recursive: true, testFiles: false });
  let scanned = 0;
  for (const file of files) {
    const relFile = rel(file);
    const src = fs.readFileSync(file, "utf-8");
    const clean = cleanText(src);
    const re = /\.postToHost\(/g;
    let m;
    let frames = null;
    while ((m = re.exec(clean))) {
      scanned++;
      const line = src.slice(0, m.index).split("\n").length;
      if (relFile !== DELIVER_CALL_FILE) {
        errors.push(
          `A2: ${relFile}:${line}: .postToHost( outside core/chat-core.ts (only deliver may call it)`,
        );
        continue;
      }
      if (!frames) frames = computeFrames(clean);
      const sym = enclosingSymbol(frames, m.index);
      if (sym !== DELIVER_ENCLOSING_SYMBOL) {
        errors.push(
          `A2: ${relFile}:${line}: .postToHost( inside "${sym ?? "<module scope>"}", not deliver`,
        );
      }
    }
  }
  counts.A2 = scanned;
  if (!scanned) errors.push("A2: scanned nothing — no .postToHost( call found anywhere in src/");
}

function checkRuleBAndC(errors, counts) {
  const files = listFiles(SRC_DIR, { recursive: true, testFiles: false });
  let totalCalls = 0;
  const activeSurfaceSites = new Set();

  for (const file of files) {
    const relFile = rel(file);
    const exempt = relFile === R1_EXEMPT_FILE;
    const src = fs.readFileSync(file, "utf-8");
    const clean = cleanText(src);
    const calls = findPostEventCalls(clean, src);
    if (!calls.length) continue;
    if (exempt) continue; // R1: extension-ui-context.ts's bridge.postEvent stays 1-arg.

    let frames = null;
    for (const call of calls) {
      totalCalls++;
      if (call.args.length !== 2) {
        errors.push(
          `B: ${relFile}:${call.line}: postEvent( called with ${call.args.length} argument(s), expected 2 (target, event)`,
        );
        continue;
      }
      const firstArgRaw = srcSlice(src, call.args[0]);
      const firstArgNorm = firstArgRaw.replace(/\s+/g, " ").trim();
      const isTargetLiteral = /^\{\s*to\s*:/.test(firstArgNorm);
      const isBareVariable = /^[A-Za-z_$][\w$]*$/.test(firstArgNorm);
      if (!isTargetLiteral && !isBareVariable) {
        errors.push(
          `B: ${relFile}:${call.line}: postEvent( first argument "${firstArgNorm}" is neither a { to: ... } literal nor a bare variable`,
        );
        continue;
      }
      if (!/^\{\s*to\s*:\s*"activeSurface"\s*\}$/.test(firstArgNorm)) continue;

      if (!frames) frames = computeFrames(clean);
      const sym = enclosingSymbol(frames, call.openIdx);
      activeSurfaceSites.add(`${relFile}:${sym ?? "<unresolved>"}`);
    }
  }

  counts.B = totalCalls;
  if (!totalCalls)
    errors.push("B: scanned nothing — no non-exempt .postEvent( calls found in src/");

  counts.C = activeSurfaceSites.size;
  const allowlistKeys = new Set(Object.keys(ACTIVE_SURFACE_ALLOWLIST));
  for (const key of activeSurfaceSites) {
    if (!allowlistKeys.has(key)) {
      errors.push(`C: ${key}: {to:"activeSurface"} site missing from ACTIVE_SURFACE_ALLOWLIST`);
    }
  }
  for (const key of allowlistKeys) {
    if (!activeSurfaceSites.has(key)) {
      errors.push(
        `C: ${key}: stale ACTIVE_SURFACE_ALLOWLIST entry, no longer a {to:"activeSurface"} site`,
      );
    }
  }
  if (!activeSurfaceSites.size)
    errors.push('C: scanned nothing — no {to:"activeSurface"} postEvent( sites found');
}

function checkRuleD(errors, counts) {
  const webviewDir = path.join(SRC_DIR, "webview");
  const files = listFiles(webviewDir, { recursive: false, testFiles: false });
  const apiVarPattern = /(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*acquireVsCodeApi\(\)/;

  const apiVars = []; // { file, name }
  for (const file of files) {
    const src = fs.readFileSync(file, "utf-8");
    const m = apiVarPattern.exec(cleanText(src));
    if (m) apiVars.push({ file: rel(file), name: m[1] });
  }

  counts.D_vars = apiVars.length;
  if (!apiVars.length) {
    errors.push("D: scanned nothing — no acquireVsCodeApi() assignment found in src/webview/");
    counts.D = 0;
    return;
  }

  let totalDirectCalls = 0;
  for (const { file, name } of apiVars) {
    for (const f2 of files) {
      const relFile = rel(f2);
      const src = fs.readFileSync(f2, "utf-8");
      const clean = cleanText(src);
      const re = new RegExp(`\\b${name}\\.postMessage\\(`, "g");
      let m;
      while ((m = re.exec(clean))) {
        totalDirectCalls++;
        const line = src.slice(0, m.index).split("\n").length;
        if (relFile !== WEBVIEW_ENTRY_FILE) {
          errors.push(
            `D: ${relFile}:${line}: ${name}.postMessage( calls acquireVsCodeApi()'s result directly outside webview-entry.ts's wrapper (bound in ${file})`,
          );
        }
      }
    }
  }
  counts.D = totalDirectCalls;
  if (!totalDirectCalls) {
    errors.push(
      "D: scanned nothing — acquireVsCodeApi() result is bound but never called with .postMessage(",
    );
  }
}

/*
 * Finds every `name(...) { ... }` declaration in `clean` text (same shape as
 * computeFrames, but F needs the parameter-list span, not the body span, and
 * does not need a symbol->offset lookup — every declaration is checked at
 * its own site — so it is kept separate from computeFrames/enclosingSymbol
 * rather than sharing them). Each param list is then scanned for a default
 * value of exactly `{ to: "activeSurface" }`, matched against `src` (not
 * `clean`) with whitespace normalized, so a default split across lines —
 * e.g. `clearExtensionUiState`'s, which sits on the second parameter of a
 * three-line signature — is still found.
 */
function findDefaultActiveSurfaceDecls(clean, src) {
  const declRe = /\b([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(/g;
  const decls = [];
  let m;
  while ((m = declRe.exec(clean))) {
    const name = m[1];
    if (DECL_EXCLUDED_KEYWORDS.has(name)) continue;
    const openIdx = m.index + m[0].lastIndexOf("(");
    const closeParenIdx = findMatchingClose(clean, openIdx, "(", ")");
    if (closeParenIdx < 0) continue;
    const bodyOpen = findBodyOpenAfterParams(clean, closeParenIdx + 1);
    if (bodyOpen < 0) continue; // not a declaration (e.g. a call: `name(...);`)

    const paramsNorm = srcSlice(src, [openIdx + 1, closeParenIdx]).replace(/\s+/g, " ");
    if (!/\{\s*to\s*:\s*"activeSurface"\s*\}/.test(paramsNorm)) continue;
    // Confirm the match is a `= { to: "activeSurface" }` default, not the
    // literal appearing for some other reason inside the parameter list
    // (e.g. as part of a type annotation's own default elsewhere in a
    // multi-parameter list) — require an `=` immediately before it.
    if (!/=\s*\{\s*to\s*:\s*"activeSurface"\s*\}/.test(paramsNorm)) continue;

    const line = src.slice(0, m.index).split("\n").length;
    decls.push({ name, line });
  }
  return decls;
}

function checkRuleF(errors, counts) {
  const files = listFiles(SRC_DIR, { recursive: true, testFiles: false });
  const foundSites = new Set();

  for (const file of files) {
    const relFile = rel(file);
    const src = fs.readFileSync(file, "utf-8");
    const clean = cleanText(src);
    for (const decl of findDefaultActiveSurfaceDecls(clean, src)) {
      foundSites.add(`${relFile}:${decl.name}`);
    }
  }

  counts.F = foundSites.size;
  const ledgerKeys = new Set(Object.keys(DEFAULT_ACTIVE_SURFACE_LEDGER));
  for (const key of foundSites) {
    if (!ledgerKeys.has(key)) {
      errors.push(
        `F: ${key}: default-to-activeSurface parameter missing from DEFAULT_ACTIVE_SURFACE_LEDGER`,
      );
    }
  }
  for (const key of ledgerKeys) {
    if (!foundSites.has(key)) {
      errors.push(
        `F: ${key}: stale DEFAULT_ACTIVE_SURFACE_LEDGER entry, no longer a default-to-activeSurface declaration`,
      );
    }
  }
  if (!foundSites.size) {
    errors.push(
      'F: scanned nothing — no { to: "activeSurface" } default-parameter declaration found in src/',
    );
  }
}

function main() {
  const errors = [];
  const counts = {};

  checkRuleA(errors, counts);
  checkRuleA2(errors, counts);
  checkRuleBAndC(errors, counts);
  checkRuleD(errors, counts);
  checkRuleF(errors, counts);

  console.error(
    `[check-addressing] A: ${counts.A} webview.postMessage( sites; A2: ${counts.A2} postToHost( calls; B: ${counts.B} postEvent( calls; ` +
      `C: ${counts.C} distinct {to:"activeSurface"} (file:symbol) sites; D: ${counts.D_vars} acquireVsCodeApi() binding(s), ${counts.D} direct .postMessage( call(s); ` +
      `F: ${counts.F} distinct default-to-activeSurface (file:declaration) sites`,
  );

  // Rule E — control arm: any zero-candidate scan above already pushed its
  // own "scanned nothing" error into `errors`; nothing further to do here
  // except make sure this file's own predicates ran (they always do — this
  // function's shape is the enforcement of rule E).

  if (errors.length) {
    console.error("[check-addressing] violations:");
    for (const e of errors) console.error(`  ${e}`);
    console.error("");
    console.error(
      "A = webview.postMessage( outside postToHost. A2 = a .postToHost( call outside deliver. B = a .postEvent( call that is not the addressed " +
        'two-argument form. C = the {to:"activeSurface"} site set does not match ACTIVE_SURFACE_ALLOWLIST ' +
        "exactly. D = a .postMessage( call directly on acquireVsCodeApi()'s result outside webview-entry.ts. " +
        'F = the set of declarations defaulting a parameter to {to:"activeSurface"} does not match ' +
        "DEFAULT_ACTIVE_SURFACE_LEDGER exactly. A 'scanned nothing' line means a check's predicate lost its " +
        "subject — see the file header.",
    );
    process.exit(1);
  }
}

main();
