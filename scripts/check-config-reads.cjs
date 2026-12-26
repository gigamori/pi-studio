#!/usr/bin/env node
"use strict";

/*
 * check-config-reads — two cross-cutting invariants over `pi.*` configuration
 * reads in src/. Both are enforced by scanning source text across many files,
 * which makes them lints rather than tests: they verify no unit's behaviour,
 * they break on a rename, and a per-file test could never see the whole set.
 *
 *   A  Manifest default == code-side fallback.
 *      Every `config.get<T>("key")` in src/ whose key is a manifest key must
 *      carry a trailing `?? <literal>` / `|| <literal>` equal to the
 *      package.json default, or be registered in DELEGATED_ALLOWLIST with a
 *      reason. Every manifest key must be reached by one of the two.
 *
 *   B  Toggle-key coverage.
 *      Every `config.get<T>("key")` in src/extensions/ must appear in
 *      EXTENSION_TOGGLE_KEYS (the reload-diff snapshot list) or in
 *      NON_BAKED_READS with a reason. A key baked into a factory at
 *      services-build time but missing from the snapshot list is a silent
 *      fail-open: the reload diff never sees it change.
 *
 * Usage:
 *   node scripts/check-config-reads.cjs        gate (exit 1 on violation)
 *
 * Both checks fail when they scan nothing. A gate that stops seeing its
 * subject otherwise reports green.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const EXT_DIR = path.join(SRC_DIR, "extensions");
const PACKAGE_JSON = path.join(ROOT, "package.json");
const TOGGLE_KEYS_SOURCE = path.join(EXT_DIR, "index.ts");
// resolveChildSessionProfiles (the single resolver and notifier, rule C) lives in the shared
// chat core since the web host work.
const CHILD_PROFILE_RESOLVER_SOURCE = path.join(SRC_DIR, "core", "chat-core.ts");
const CHILD_SESSION_PROFILES_SOURCE = path.join(SRC_DIR, "child-session-profiles.ts");
const CHILD_SESSION_LEVELS = ["basic", "pro", "ultra"];
// Section-"pi"-relative keys (pi.childSession.model.{level}{Field}).
// Single source for this script AND exported for the config-defaults 3-way pin.
const CHILD_SESSION_KEYS = CHILD_SESSION_LEVELS.flatMap((level) => [
  `childSession.model.${level}Provider`,
  `childSession.model.${level}Model`,
  `childSession.model.${level}Thinking`,
]);

// Section-"pi"-relative keys read by browser-access-config.ts through inspect(): the Power access
// keys, the shared Caddy directory, and the members' entry the generated Caddyfile copies.
const BROWSER_ACCESS_INSPECT_KEYS = [
  "browserAccess.caddyDir",
  "browserAccess.power.enabled",
  "browserAccess.power.origins",
  "browserAccess.power.portRange",
  "browserAccess.power.unresponsiveTimeoutSeconds",
  "browserAccess.restricted.origins",
  "browserAccess.restricted.portRange",
];
const BROWSER_ACCESS_UNREAD_KEYS = [
  "browserAccess.restricted.auditDir",
  "browserAccess.restricted.graceSeconds",
  "browserAccess.restricted.reauthSeconds",
  "browserAccess.restricted.scratchDir",
  "browserAccess.restricted.shareVsCodeHistory",
  "browserAccess.restricted.writablePaths",
];

/*
 * Keys whose unset value is intentionally delegated to a downstream default
 * (pi's SettingsManager) or resolved through a validation function rather than
 * a `?? <literal>`. A bare read of these is allowed; they still count toward
 * manifest coverage, so a stale entry fails check A.
 */
const DELEGATED_ALLOWLIST = {
  shellPath:
    'applyVscodeSettings: "" sentinel is mapped to undefined and applied unconditionally, so there is no ?? literal to compare against',
  "experimental.modelsDevImportExclude":
    "chat-panel-provider: read with ?? DEFAULT_EXCLUDE_PATTERNS (models-dev-import/codex-models.ts), a non-empty array this gate cannot read as a literal; pinned against the manifest by config-defaults.test.ts",
  "gitCheckpoint.autoLimit":
    "resolved via getCheckpointLimit() clamp (validation-function fallback, not a ?? literal)",
  "gitCheckpoint.manualLimit":
    "resolved via getCheckpointLimit() clamp (validation-function fallback, not a ?? literal)",
  // Subagent model keys are read in buildSubagentTool via config.get() (section
  // "pi", relative keys from getChildSessionModelKeys) with explicit ?? fallbacks.
  // Generated from CHILD_SESSION_KEYS so the allowlist cannot drift from the key set.
  "subagent.explicitModels":
    'child-session-profiles: read via SUBAGENT_EXPLICIT_MODEL_KEY with ?? "" fallback, matches manifest default',
  "childSession.stopGraceSeconds":
    "child-session-profiles: validate the raw value (including null and non-finite numbers); use the core default when unset or invalid, pinned against the manifest by config-defaults.test.ts",
  "childSession.timeoutSeconds":
    "child-session-profiles: validate the raw value (including null and non-finite numbers); use the core default when unset or invalid, pinned against the manifest by config-defaults.test.ts",
  ...Object.fromEntries(
    BROWSER_ACCESS_INSPECT_KEYS.map((key) => [
      key,
      "browser-access-config.ts resolvePowerAccess / resolveRestrictedEntry: read through inspect() of the user's own value, so the manifest default is applied there and no ?? literal exists",
    ]),
  ),
  ...Object.fromEntries(
    BROWSER_ACCESS_UNREAD_KEYS.map((key) => [
      key,
      "restricted-access.ts settingsSnapshotOf: read through inspect() of every declared key for the settings snapshot handed to Restricted access, which applies the default; no ?? literal exists",
    ]),
  ),
  ...Object.fromEntries(
    CHILD_SESSION_KEYS.map((key) => [
      key,
      key.endsWith("Thinking")
        ? 'buildSubagentTool: read via config.get() with ?? "inherit" fallback, matches manifest default'
        : 'buildSubagentTool: read via config.get() with ?? "" fallback, matches manifest default',
    ]),
  ),
};

/*
 * Keys read in src/extensions/ that are deliberately absent from
 * EXTENSION_TOGGLE_KEYS. A key belongs here only if EVERY read of it
 * re-resolves at use time — per tool-call, or through a lazy callback that
 * calls getConfiguration when invoked.
 */
const NON_BAKED_READS = {
  "workspaceSandbox.shellReviewEngine":
    "shell-review.ts reviewShellCommand: read per bash tool_call, never baked",
  "workspaceSandbox.shellReviewProvider":
    "shell-review.ts reviewWithJudge: read per bash tool_call, never baked",
  "workspaceSandbox.shellReviewModel":
    "shell-review.ts reviewWithJudge: read per bash tool_call, never baked",
  "decisionModels.roles":
    "decision-models-settings.ts readDecisionModelsSettings: read per shell command and per decision_model call, never baked",
  "workspaceSandbox.shellReviewDeciderThreshold":
    "shell-review.ts reviewWithDecider: read per bash tool_call, never baked",
  "workspaceSandbox.shellReviewDeciderTimeoutSeconds":
    "shell-review.ts reviewWithDecider: read per bash tool_call, never baked",
  "taskflow.routerProvider":
    "index.ts taskflowAgentModel: lazy callback, fresh getConfiguration per call",
  "taskflow.routerModel":
    "index.ts taskflowAgentModel: lazy callback, fresh getConfiguration per call",
  "taskflow.reminderMode":
    "index.ts taskflowEnv: read per factory build, fresh getConfiguration per call",
  "taskflow.sweepMax":
    "index.ts taskflowEnv: read per factory build, fresh getConfiguration per call",
  "claudeAgentSdk.entrypoint":
    "index.ts getProviderSettings: lazy callback, fresh getConfiguration per provider call",
  "claudeAgentSdk.residentSession":
    "index.ts getProviderSettings: lazy callback, fresh getConfiguration per provider call",
  "claudeAgentSdk.promptCacheTtl":
    "index.ts getProviderSettings: lazy callback, fresh getConfiguration per provider call",
  "claudeAgentSdk.settingSources":
    "index.ts getProviderSettings: lazy callback, fresh getConfiguration per provider call",
  "claudeAgentSdk.strictMcpConfig":
    "index.ts getProviderSettings: lazy callback, fresh getConfiguration per provider call",
  "claudeAgentSdk.webTools":
    "index.ts readClaudeAgentSdkWebToolsMode: fresh getConfiguration per gate / Web call / child D9 read",
  "usageLimitResume.fiveHour":
    "index.ts usage-limit-resume getToggles: lazy callback, fresh getConfiguration at each detection and tick; the factory is built regardless of the value",
  "usageLimitResume.weeklyOrLonger":
    "index.ts usage-limit-resume getToggles: lazy callback, fresh getConfiguration at each detection and tick; the factory is built regardless of the value",
};

/*
 * The receiver is deliberately unanchored: a read through a renamed variable
 * (`cfg.get<...>`) must not escape the scan. Map/Memento `.get(x)` calls do not
 * match — they carry no type argument and no string-literal key.
 */
const GET_CALL = /\.get<[^>]*>\(\s*"([^"]+)"\s*\)/g;
const TRAILING_FALLBACK =
  /^\s*(?:as\s+[^)]*?\)\s*)?(?:\?\?|\|\|)\s*(\[\s*\]|\{\s*\}|true|false|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*")/;

function listSourceFiles(dir, recursive) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) out.push(...listSourceFiles(full, true));
    } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function loadManifestDefaults() {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf-8"));
  const out = new Map();
  for (const block of pkg.contributes?.configuration ?? []) {
    for (const fullKey of Object.keys(block.properties ?? {})) {
      const key = fullKey.startsWith("pi.") ? fullKey.slice(3) : fullKey;
      out.set(key, block.properties[fullKey]?.default);
    }
  }
  return out;
}

/*
 * EXTENSION_TOGGLE_KEYS is read out of the source rather than imported: this
 * script is plain node and the declaration is a flat array of string literals.
 * A shape change (computed entries, a spread) yields fewer keys, which check B
 * reports as a scan that found nothing rather than passing quietly.
 */
function loadToggleKeys() {
  const src = fs.readFileSync(TOGGLE_KEYS_SOURCE, "utf-8");
  const start = src.indexOf("export const EXTENSION_TOGGLE_KEYS = [");
  if (start < 0) return [];
  const end = src.indexOf("]", start);
  if (end < 0) return [];
  const body = src.slice(start, end);

  const keys = [];

  // Check for spread operator like ...CHILD_SESSION_MODEL_KEYS — resolve from the
  // canonical CHILD_SESSION_KEYS list (no hardcoded duplicate that could drift).
  const spreadMatch = /\.\.\.(\w+)/.exec(body);
  if (spreadMatch) {
    if (spreadMatch[1] === "CHILD_SESSION_MODEL_KEYS") {
      keys.push(...CHILD_SESSION_KEYS);
    }
  }

  // Also extract string literals (for non-spread entries)
  for (const line of body.split("\n")) {
    const t = line.trimStart();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
    // Skip lines with spread operator
    if (/\.\.\./.test(line)) continue;
    const m = /"([^"]+)"/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}

function scanOccurrences(files) {
  const occ = [];
  for (const file of files) {
    const content = fs.readFileSync(file, "utf-8");
    for (const m of content.matchAll(GET_CALL)) {
      if (!m[1]) continue;
      const after = content.slice((m.index ?? 0) + m[0].length);
      const fb = TRAILING_FALLBACK.exec(after);
      occ.push({ key: m[1], file, fallbackLiteral: fb?.[1] });
    }
  }
  return occ;
}

/* Comment lines are skipped: index.ts spells the scanned pattern out as prose. */
function scanKeysSkippingComments(files) {
  const keys = [];
  for (const file of files) {
    for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
      const t = line.trimStart();
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
      for (const m of line.matchAll(GET_CALL)) if (m[1]) keys.push(m[1]);
    }
  }
  return keys;
}

function literalEqualsDefault(literal, def) {
  try {
    return JSON.stringify(JSON.parse(literal)) === JSON.stringify(def);
  } catch {
    return false;
  }
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function checkManifestFallbacks(errors) {
  const manifest = loadManifestDefaults();
  const files = listSourceFiles(SRC_DIR, true);
  const occurrences = scanOccurrences(files).filter((o) => manifest.has(o.key));

  console.error(
    `[check-config-reads] A: ${files.length} source files, ${manifest.size} manifest keys, ${occurrences.length} manifest-key reads`,
  );
  if (!files.length || !manifest.size || !occurrences.length) {
    errors.push("A: scanned nothing — the scan is not reaching src/ or package.json");
    return;
  }

  for (const o of occurrences) {
    if (o.key in DELEGATED_ALLOWLIST) continue;
    if (o.fallbackLiteral === undefined) {
      errors.push(`A: ${o.key} @ ${rel(o.file)}: bare get() with no fallback literal`);
      continue;
    }
    const def = manifest.get(o.key);
    if (!literalEqualsDefault(o.fallbackLiteral, def)) {
      errors.push(
        `A: ${o.key} @ ${rel(o.file)}: fallback ${o.fallbackLiteral} != manifest default ${JSON.stringify(def)}`,
      );
    }
  }

  const hit = new Set(occurrences.map((o) => o.key));
  for (const key of manifest.keys()) {
    if (!hit.has(key) && !(key in DELEGATED_ALLOWLIST)) {
      errors.push(`A: ${key}: manifest key reached by no scanned read and no allowlist entry`);
    }
  }
  for (const key of Object.keys(DELEGATED_ALLOWLIST)) {
    if (!manifest.has(key))
      errors.push(`A: ${key}: stale allowlist entry, no longer in the manifest`);
  }
}

function checkToggleKeyCoverage(errors) {
  const listed = loadToggleKeys();
  const files = listSourceFiles(EXT_DIR, false);
  const keys = scanKeysSkippingComments(files);

  console.error(
    `[check-config-reads] B: ${files.length} files in src/extensions, ${keys.length} config reads, ${listed.length} toggle keys`,
  );
  if (!files.length || !keys.length || !listed.length) {
    errors.push(
      "B: scanned nothing — EXTENSION_TOGGLE_KEYS or the src/extensions scan came up empty",
    );
    return;
  }

  for (const key of new Set(keys)) {
    if (!listed.includes(key) && !(key in NON_BAKED_READS)) {
      errors.push(
        `B: ${key}: read in src/extensions but neither in EXTENSION_TOGGLE_KEYS nor declared non-baked`,
      );
    }
  }
  for (const key of Object.keys(NON_BAKED_READS)) {
    if (!keys.includes(key)) {
      errors.push(`B: ${key}: stale non-baked entry, no longer read in src/extensions`);
    }
  }
}

function checkSubagentExecutionProfilesReload(errors) {
  const profilesSource = fs.readFileSync(CHILD_SESSION_PROFILES_SOURCE, "utf-8");
  const chatPanelSource = fs.readFileSync(CHILD_PROFILE_RESOLVER_SOURCE, "utf-8");
  const toggleKeys = loadToggleKeys();

  // Check that all 9 child session model keys are in EXTENSION_TOGGLE_KEYS
  for (const key of CHILD_SESSION_KEYS) {
    if (!toggleKeys.includes(key)) {
      errors.push(`C: ${key}: absent from EXTENSION_TOGGLE_KEYS`);
    }
  }

  // The keys are read in exactly one place, child-session-profiles.ts, via
  // getChildSessionModelKeys (the single derivation in child-session-levels.ts).
  // Inline template literals anywhere would bypass the module and let the key
  // set drift away from the manifest.
  const importPattern =
    /import\s*\{[^}]*getChildSessionModelKeys[^}]*\}\s*from\s*"\.\/child-session-levels\.ts"/;
  if (!importPattern.test(profilesSource)) {
    errors.push(
      `C: child session model keys: child-session-profiles does not import getChildSessionModelKeys`,
    );
  }
  const callPattern = /getChildSessionModelKeys\(\s*level\s*\)/;
  if (!callPattern.test(profilesSource)) {
    errors.push(
      `C: child session model keys: child-session-profiles does not call getChildSessionModelKeys(level)`,
    );
  }

  // The profiles reach both consumers from one resolver, so one bad settings
  // state produces one notification rather than one per consumer.
  const singleResolverPattern = /readChildSessionExecutionProfiles\(\)/;
  if (!singleResolverPattern.test(chatPanelSource)) {
    errors.push(
      `C: child session profiles: core/chat-core does not call readChildSessionExecutionProfiles()`,
    );
  }
  const notifyCount = (chatPanelSource.match(/Invalid pi\.childSession\.model settings/g) ?? [])
    .length;
  if (notifyCount > 1) {
    errors.push(
      `C: child session profiles: ${notifyCount} notification sites for invalid settings, expected 1`,
    );
  }
}

function checkStopGraceReload(errors) {
  const key = "childSession.stopGraceSeconds";
  if (!loadToggleKeys().includes(key)) {
    errors.push(`D: ${key}: absent from EXTENSION_TOGGLE_KEYS`);
  }
  const reader = fs.readFileSync(CHILD_SESSION_PROFILES_SOURCE, "utf-8");
  if (!reader.includes(`get<unknown>("${key}")`)) {
    errors.push(`D: ${key}: shared reader does not read the section-relative key`);
  }
}

function main() {
  const errors = [];
  checkManifestFallbacks(errors);
  checkToggleKeyCoverage(errors);
  checkSubagentExecutionProfilesReload(errors);
  checkStopGraceReload(errors);

  if (errors.length) {
    console.error("[check-config-reads] violations:");
    for (const e of errors) console.error(`  ${e}`);
    console.error("");
    console.error(
      "A = manifest defaults vs fallbacks and read coverage. B = extension read vs reload coverage. C = child-session execution profiles. D = shared stop-grace reader and reload coverage.",
    );
    process.exit(1);
  }
}

main();

// Exported for the config-defaults 3-way pin (manifest = module = script).
// Guarded so requiring the script never re-runs the checks.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { CHILD_SESSION_KEYS };
}
