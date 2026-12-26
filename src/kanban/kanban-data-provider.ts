// kanban-data-provider.ts — Read taskflow project/task data for kanban board
//
// Self-contained file-reading logic (does not import from pi-extensions internals).
// Reference: generate_kanban.py from ai-agent-toolkit/plugins/taskflow/scripts/

import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseProjectIndex } from "../project-index.ts";
import { firstLogBeginEnd, hasUnbalancedLogMarkers, logRegionBodies } from "./log-region.ts";

// ── types ────────────────────────────────────────────────────────────────────

export interface KanbanSessionRef {
  date: string;
  shortId: string;
  summary: string;
  fullUuid: string;
  source: "pi" | "cc" | "unknown";
}

/**
 * Every `@log` entry of ONE session, newest-first. Never empty; `[0]` is the row the card shows
 * while the group is collapsed, and the rest sit behind a nested `<details>`.
 *
 * A session that worked a task across many rounds writes many `@log` lines under one `[s:<sid>]`.
 * They are kept, not collapsed: dropping any of them would hide an authored line from the board.
 */
export type KanbanSessionGroup = KanbanSessionRef[];

export interface KanbanTask {
  status: "0_todo" | "1_in_progress" | "2_done";
  h1: string;
  priority: string;
  project: string;
  created: string;
  updated: string;
  filePath: string;
  /** One entry per DISTINCT session (see `groupSessions`), not one per `@log` line. */
  sessions: KanbanSessionGroup[];
}

export interface KanbanProject {
  name: string;
  description: string;
  tasks: KanbanTask[];
  unassignedSessions: KanbanSessionRef[];
}

/**
 * A directory-resolution miss carried out of this vscode-free layer as structured data.
 *
 * `project-dir-not-found`: an `index.md` row names a project whose directory exists under
 * no root. `projects-root-not-found`: a projects root itself is absent — one warning per
 * missing root, so a partial miss (2 of 3 `TASKFLOW_PROJECT_ROOTS` entries present) is
 * reported rather than swallowed. `env-no-valid-roots`: the env names NO root at all, which
 * the per-root kind structurally cannot report because there is no root to iterate.
 * `pi-session-list-failed`: the caller's Pi session listing failed, so no session link could be
 * checked against the Pi sessions that exist (see `PiSessionListing`).
 */
export type KanbanWarning =
  | { kind: "project-dir-not-found"; project: string }
  | { kind: "projects-root-not-found"; root: string }
  | { kind: "env-no-valid-roots"; raw: string }
  | { kind: "pi-session-list-failed"; error: string };

/**
 * The Pi sessions the chat can open, listed by the caller with the SAME cwd and settings
 * `sessionDir` the chat's `openSessionById` lists with (`listSessionsUnion`). This file does not
 * list them itself: the listing is async and lives in the runtime, which this file does not import.
 *
 * `ok: false` is a listing that failed, kept apart from an empty list. The SDK can also return an
 * empty or incomplete list when a directory or session file cannot be read.
 */
export type PiSessionListing =
  | { ok: true; sessions: readonly { id: string; path: string }[] }
  | { ok: false; error: string };

export interface KanbanData {
  projects: KanbanProject[];
  totalTasks: number;
  generatedAt: string;
  warnings: KanbanWarning[];
}

// ── constants ────────────────────────────────────────────────────────────────

const TASK_STATUSES = ["0_todo", "1_in_progress", "2_done"] as const;

// CRLF-tolerant: taskflow's Python writers emit CRLF line endings on win32 text-mode
// writes, and readText() below reads raw bytes with no newline normalization. Mirrors
// the same fix already in kanban-panel.ts's frontmatter-stripping regex.
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const H1_RE = /^# (.+)$/m;
// @log session entry: only the current form is read — the full timestamp
// (YYYY-MM-DDTHH:MM:SS) with a mandatory offset (Z / +HH:MM / -HH:MM), then a tag of exactly 12
// hex chars. LOCKSTEP: taskflow's `generate_kanban.py` LOG_ENTRY_RE. A line of any older form
// (date-only or offset-less timestamp, 8-char tag) does not match and is not shown. The offset is
// matched but not captured, so `date` stays the timestamp without it.
const LOG_ENTRY_RE =
  /-\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:Z|[+-]\d{2}:\d{2})\s+\[s:([0-9a-f]{12})\]:\s*(.+)/g;

// ── helpers ──────────────────────────────────────────────────────────────────

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

function parseFrontmatter(content: string): Record<string, unknown> {
  const m = FRONTMATTER_RE.exec(content);
  if (!m) return {};
  try {
    // Minimal YAML key: value parser (avoids yaml dependency in pi-studio)
    const lines = m[1]!.split("\n");
    const result: Record<string, unknown> = {};
    for (const line of lines) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key) result[key] = val;
    }
    return result;
  } catch {
    return {};
  }
}

function extractH1(content: string): string | null {
  const body = content.replace(FRONTMATTER_RE, "");
  const m = H1_RE.exec(body);
  return m ? m[1]!.trim() : null;
}

function formatDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") {
    const s = value.trim();
    if (s.includes("T")) return s.split("T")[0]!;
    return s.slice(0, 10);
  }
  return "";
}

// CC upstream (commit 20f3c26) port: a hand edit that appends a log line can drop
// the `@log:end` marker (and sometimes `@notes:begin`) while rewriting the boundary.
// Tolerate this by falling back to the span from `@log:begin` to the `@notes` block
// boundary / EOF, so the task's session bindings survive the damage.
//
// The auto-comment alternative matches only the SPEC-conformant literal
// (`<!-- auto-managed by taskflow note-link; do not hand-edit -->`, which has no
// `@notes:` prefix) — see taskflow-write-lock-v2-design.md §5. That is the one
// literal every current writer emits.
//
// Deliberately NOT matched: the legacy Pi literal
// (`<!-- @notes: auto-managed by taskflow; do not hand-edit -->`). No writer has
// emitted it since 2026-08-07, and a sweep of every `_projects` root found zero
// production task files carrying it, so the alternative was dropped rather than kept
// alive on an unmeasured "old files might still have it" hedge. The omission is
// intentional, not a missing feature — do not re-add it. Legacy-generation files
// still get the right boundary as long as `@notes:begin` / `@notes:end` survive;
// only a file that lost BOTH of those *and* still carries the legacy comment would
// over-extend the log region, and note-link lines do not match `LOG_ENTRY_RE` anyway.
const NOTES_BOUNDARY_RE =
  /<!--\s*@notes:begin\s*-->|<!--\s*auto-managed by taskflow note-link[^>]*-->|<!--\s*@notes:end\s*-->/;

/**
 * The text between the `@log` markers: every begin..end pair, joined with a newline (marker lines
 * only — see `log-region.ts`). Without a complete pair, the tolerant fallback from the first begin
 * line. Null when the text has no begin line either.
 */
function extractLogRegion(content: string): string | null {
  const bodies = logRegionBodies(content);
  if (bodies.length > 0) return bodies.join("\n");
  const begin = firstLogBeginEnd(content);
  if (begin === null) return null;
  const region = content.slice(begin);
  const stop = NOTES_BOUNDARY_RE.exec(region);
  return stop ? region.slice(0, stop.index) : region;
}

export function extractSessions(content: string): Omit<KanbanSessionRef, "fullUuid" | "source">[] {
  const region = extractLogRegion(content);
  if (region === null) return [];
  const refs: Omit<KanbanSessionRef, "fullUuid" | "source">[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(LOG_ENTRY_RE.source, LOG_ENTRY_RE.flags);
  while ((m = re.exec(region)) !== null) {
    refs.push({
      date: m[1]!,
      shortId: m[2]!,
      summary: m[3]!.trim(),
    });
  }
  return refs;
}

/**
 * Group `@log` entries by session identity (`fullUuid || shortId`).
 *
 * Contract, in place of the old "keep the latest entry per session" dedup: EVERY parsed entry
 * survives. Groups keep first-occurrence order (as in the file); entries inside a group are sorted
 * newest-first, so `group[0]` is the row the collapsed card shows — the same line the old dedup
 * would have kept. Collapsing a group back down to one entry drops authored text from the board.
 *
 * The group count is also the distinct-session count the card label (`N session(s)`) needs, so no
 * separate dedup pass exists here.
 */
export function groupSessions(sessions: KanbanSessionRef[]): KanbanSessionGroup[] {
  const groups = new Map<string, KanbanSessionRef[]>();
  const order: string[] = [];
  for (const s of sessions) {
    const key = s.fullUuid || s.shortId;
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
      order.push(key);
    }
    group.push(s);
  }
  // `sort` is stable, so entries sharing a timestamp keep their file order.
  return order.map((k) =>
    [...groups.get(k)!].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
  );
}

// ── UUID index ───────────────────────────────────────────────────────────────

interface UuidEntry {
  uuid: string;
  source: "pi" | "cc" | "unknown";
  project: string;
}

/**
 * The tag taskflow writes: the dehyphenated LAST 12 hex of the session id.
 */
function tailTag(uuid: string): string {
  return uuid.replaceAll("-", "").slice(-12);
}

/**
 * Candidate-list index over `_state/*.json` stems, keyed by tail-12. Values are candidate
 * LISTS so that ≥2 stems sharing a key stay observable: a last-wins Map could not tell, which
 * made ambiguity handling impossible. The map carries every stem, so iteration over "all
 * state entries" must dedupe by uuid (see `iterEntries`).
 */
interface UuidIndex {
  tail: Map<string, UuidEntry[]>;
}

function pushIndexEntry(map: Map<string, UuidEntry[]>, key: string, entry: UuidEntry): void {
  const list = map.get(key);
  if (list) list.push(entry);
  else map.set(key, [entry]);
}

function readStateEntry(filePath: string): { source: "pi" | "cc" | "unknown"; project: string } {
  const content = readText(filePath);
  if (!content) return { source: "unknown", project: "" };
  try {
    const data = JSON.parse(content);
    // No origin field → legacy file, assume CC (most existing files are CC)
    const source: "pi" | "cc" | "unknown" =
      data?.origin === "pi" ? "pi" : data?.origin === "cc" ? "cc" : "cc";
    const project = typeof data?.project === "string" ? data.project : "";
    return { source, project };
  } catch {
    return { source: "unknown", project: "" };
  }
}

function scanStateDir(dir: string): UuidIndex {
  const index: UuidIndex = { tail: new Map() };
  if (!existsSync(dir)) return index;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const stem = name.slice(0, -5);
      if (stem.length >= 32) {
        const entry: UuidEntry = { uuid: stem, ...readStateEntry(join(dir, name)) };
        pushIndexEntry(index.tail, tailTag(stem), entry);
      }
    }
  } catch {
    // skip
  }
  return index;
}

/** Union of two indexes: candidate lists are extended, so a stem present in several roots
 * appears as several candidates of its key — ambiguous by the same rule as same-root collisions. */
function mergeUuidIndex(dst: UuidIndex, src: UuidIndex): void {
  for (const [k, list] of src.tail) for (const e of list) pushIndexEntry(dst.tail, k, e);
}

/**
 * Resolve a `[s:<tag>]` log tag to its state entry, refusing ambiguity.
 *
 * Only a 12-char tag is looked up, in the tail candidates. Exactly one candidate resolves;
 * zero (unknown tag) or ≥2 (ambiguous) resolve NOTHING, and the raw tag string is displayed
 * as-is. A tag of any other length resolves nothing. No substring matching.
 */
function resolveTag(tag: string, index: UuidIndex): UuidEntry | null {
  if (tag.length !== 12) return null;
  const candidates = index.tail.get(tag);
  if (candidates?.length === 1) return candidates[0]!;
  return null;
}

/**
 * Every state entry exactly once. The tail map carries every accepted stem, stems that
 * share a key included (they sit in one candidate list). The dedupe guards `mergeUuidIndex`
 * output — the same root listed twice in TASKFLOW_PROJECT_ROOTS extends every candidate list
 * with a second copy of its entries. Consumers count sessions, so a double-listed stem would
 * surface as a phantom session.
 */
function iterEntries(index: UuidIndex): UuidEntry[] {
  const seen = new Set<string>();
  const out: UuidEntry[] = [];
  for (const list of index.tail.values()) {
    for (const entry of list) {
      if (seen.has(entry.uuid)) continue;
      seen.add(entry.uuid);
      out.push(entry);
    }
  }
  return out;
}

/**
 * Check each state entry's `source` against the sessions that exist, in place. The recorded
 * `origin` is no evidence of Claude Code: taskflow's shared hook records `"cc"` for Pi sessions
 * too. So an id the Pi listing holds is `pi`, unless a Claude Code transcript with that id exists
 * as well (`unknown`: the board cannot tell which one the link means). A recorded `pi` with a
 * Claude Code transcript and no openable Pi session contradicts itself (`unknown`). Anything else
 * keeps its recorded origin: not finding a session is evidence of neither harness.
 *
 * Entries are mutated, not copied: one object per stem is shared by every consumer, so one pass
 * over the tail map reaches every stem of every root and fixes task rows and unassigned rows alike.
 */
function checkSourcesAgainstSessions(
  index: UuidIndex,
  piIds: ReadonlySet<string>,
  ccProjectDirs: string[],
): void {
  for (const list of index.tail.values()) {
    for (const entry of list) {
      const piFound = piIds.has(entry.uuid);
      if (!piFound && entry.source !== "pi") continue;
      const ccFound = ccProjectDirs.some((dir) => existsSync(join(dir, `${entry.uuid}.jsonl`)));
      if (piFound) entry.source = ccFound ? "unknown" : "pi";
      else if (ccFound) entry.source = "unknown";
    }
  }
}

function buildUuidIndex(projectsRoot: string): UuidIndex {
  const stDir = join(projectsRoot, "_state");
  return scanStateDir(stDir);
}

// ── session first message ───────────────────────────────────────────────────

/**
 * Dedupe config roots, preserving order (env value first, home default second).
 * Windows paths are compared case-insensitively.
 */
function dedupeRoots(roots: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const key = process.platform === "win32" ? root.toLowerCase() : root;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

/** Expand a leading `~` the way pi's normalizePath() does. */
function expandTilde(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
    return join(home, value.slice(2));
  }
  return value;
}

/**
 * Claude Code config roots, highest priority first.
 *
 * Claude Code relocates its whole config tree (projects/, plans/, auto-memory)
 * with $CLAUDE_CONFIG_DIR and does NOT expand `~` in the value — `'~/x'` is
 * created as a cwd-relative literal directory named `~`. Mirror that exactly:
 * expanding it here would read a directory Claude Code never writes to.
 */
export function resolveCcConfigRoots(home: string = homedir()): string[] {
  const env = (process.env.CLAUDE_CONFIG_DIR ?? "").trim();
  const roots = env ? [resolve(env)] : [];
  roots.push(join(home, ".claude"));
  return dedupeRoots(roots);
}

/**
 * Pi agent dirs, highest priority first.
 *
 * Mirrors getAgentDir() in @earendil-works/pi-coding-agent (src/config.ts):
 * $PI_CODING_AGENT_DIR wins over ~/.pi/agent and — unlike Claude Code — the
 * value IS tilde-expanded. Kept self-contained (this file deliberately does not
 * import runtime internals); a rebranded piConfig name/configDir build would use
 * a different env var and config dir name.
 *
 * Not covered: --session-dir, whose value is chosen per invocation (see
 * resolvePiFlatSessionDir for $PI_CODING_AGENT_SESSION_DIR, which IS covered, and
 * resolvePiSessionDirs for the settings sessionDir, which the caller passes in).
 */
export function resolvePiAgentRoots(home: string = homedir()): string[] {
  const env = (process.env.PI_CODING_AGENT_DIR ?? "").trim();
  const roots = env ? [resolve(expandTilde(env, home))] : [];
  roots.push(join(home, ".pi", "agent"));
  return dedupeRoots(roots);
}

/**
 * $PI_CODING_AGENT_SESSION_DIR — the pi CLI's flat, cwd-independent session
 * store (distinct from the per-cwd `sessions/--<cwd>--/` layout under an agent
 * dir). Same trim + tilde-expand treatment as resolvePiAgentRoots, kept
 * separate since the CLI reads this as its own env var, not part of getAgentDir().
 * Returns undefined when unset — resolvePiSessionDirs then falls back to the
 * per-cwd agent-dir roots only.
 */
export function resolvePiFlatSessionDir(home: string = homedir()): string | undefined {
  const env = (process.env.PI_CODING_AGENT_SESSION_DIR ?? "").trim();
  return env ? resolve(expandTilde(env, home)) : undefined;
}

/**
 * Resolve Pi session directories for a given cwd, highest priority first.
 * Path: <agent-dir>/sessions/--<safe-cwd>--/
 * Encoding: strip leading / or \, replace [/\\:] with -, wrap with --.
 * Ref: pi-mono session-manager.ts getDefaultSessionDir()
 *
 * When $PI_CODING_AGENT_SESSION_DIR is set, its flat dir is prepended (highest
 * priority) ahead of the per-cwd agent-dir roots — it has no cwd subdirectory of
 * its own, unlike the agent-dir roots below it. `settingsDir` is the settings
 * `sessionDir` already resolved by the caller (pi's own settings lookup and trust
 * gating stay out of this file); it ranks right after the env flat dir.
 */
export function resolvePiSessionDirs(cwd: string, home?: string, settingsDir?: string): string[] {
  const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  const flatDir = resolvePiFlatSessionDir(home);
  const roots = [
    ...(flatDir ? [flatDir] : []),
    ...(settingsDir?.trim() ? [resolve(settingsDir.trim())] : []),
    ...resolvePiAgentRoots(home).map((root) => join(root, "sessions", safePath)),
  ];
  return dedupeRoots(roots);
}

/**
 * Resolve CC session project directories for a given cwd, highest priority first.
 * Path: <config-dir>/projects/<safe-cwd>/
 * Encoding: replace [/\\:] with -.
 */
export function resolveCcProjectDirs(cwd: string, home?: string): string[] {
  const safePath = cwd.replace(/[/\\:]/g, "-");
  return resolveCcConfigRoots(home).map((root) => join(root, "projects", safePath));
}

/**
 * Build a UUID→filepath Map for Pi session directories.
 * Pi filenames: <timestamp>_<uuid>.jsonl
 * Union scan, first-wins: a UUID present in several dirs resolves to the
 * highest-priority (env) one.
 */
export function buildPiSessionFileIndex(sessionDirs: string[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const sessionDir of sessionDirs) {
    if (!existsSync(sessionDir)) continue;
    try {
      for (const name of readdirSync(sessionDir)) {
        if (!name.endsWith(".jsonl")) continue;
        const uIdx = name.lastIndexOf("_");
        if (uIdx < 0) continue;
        const uuid = name.slice(uIdx + 1, -6); // strip _<uuid>.jsonl
        if (uuid.length >= 32 && !index.has(uuid)) index.set(uuid, join(sessionDir, name));
      }
    } catch {
      // skip
    }
  }
  return index;
}

/** Max bytes to read from the head of a session JSONL to find firstMessage. */
const SESSION_HEAD_BYTES = 8192;

/**
 * Extract first user message text from JSONL head content.
 * Handles both Pi format (type:"message") and CC format (type:"user").
 */
export function extractFirstUserMessage(
  head: string,
): { firstMessage: string; timestamp: string } | null {
  let timestamp = "";
  for (const line of head.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      // Pi header: type:"session" with timestamp
      if (entry.type === "session" && entry.timestamp) {
        timestamp = String(entry.timestamp);
      }
      // CC timestamp from queue-operation
      if (entry.type === "queue-operation" && entry.timestamp && !timestamp) {
        timestamp = String(entry.timestamp);
      }
      // Pi: type:"message", CC: type:"user"
      const isUserMsg =
        (entry.type === "message" && entry.message?.role === "user") ||
        (entry.type === "user" && entry.message?.role === "user");
      if (!isUserMsg) continue;
      // CC isMeta entries (e.g. local-command wrapper turns) are not real user input.
      if (entry.isMeta) continue;
      const msg = entry.message;
      let text = "";
      if (typeof msg.content === "string") {
        text = msg.content;
      } else if (Array.isArray(msg.content)) {
        const tb = msg.content.find((b: { type: string }) => b.type === "text");
        if (tb?.text) text = tb.text;
      }
      // CC local-command turns leak <local-command-caveat>/<command-name> noise; skip them.
      if (
        text.trimStart().startsWith("<local-command-") ||
        text.trimStart().startsWith("<command-name>")
      )
        continue;
      if (text) return { firstMessage: text.slice(0, 30), timestamp };
    } catch {
      continue;
    }
  }
  return timestamp ? { firstMessage: "", timestamp } : null;
}

/**
 * Read first user message (up to 30 chars) from a session JSONL file.
 * Only reads the first SESSION_HEAD_BYTES to avoid loading multi-MB files.
 */
function readSessionFirstMessage(
  filePath: string,
): { firstMessage: string; timestamp: string } | null {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(SESSION_HEAD_BYTES);
    const bytesRead = readSync(fd, buf, 0, SESSION_HEAD_BYTES, 0);
    const head = buf.toString("utf-8", 0, bytesRead);
    return extractFirstUserMessage(head);
  } finally {
    closeSync(fd);
  }
}

/**
 * Read a CC session's first message across the config-root union, first-wins.
 * The env root is scanned before the home default, so a UUID present in both
 * universes resolves to the env one.
 */
export function readCcSessionInfo(
  uuid: string,
  projectDirs: string[],
): { firstMessage: string; timestamp: string } | null {
  for (const dir of projectDirs) {
    const info = readSessionFirstMessage(join(dir, `${uuid}.jsonl`));
    if (info) return info;
  }
  return null;
}

// ── task loading ─────────────────────────────────────────────────────────────

function loadTasks(projectDir: string, projectName: string, uuidIndex: UuidIndex): KanbanTask[] {
  const tasks: KanbanTask[] = [];
  const tasksDir = join(projectDir, "tasks");
  if (!existsSync(tasksDir)) return tasks;

  for (const status of TASK_STATUSES) {
    const sub = join(tasksDir, status);
    if (!existsSync(sub)) continue;
    let entries: string[];
    try {
      entries = readdirSync(sub).sort();
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".md")) continue;
      const full = join(sub, name);
      try {
        if (!statSync(full).isFile()) continue;
      } catch {
        continue;
      }
      const content = readText(full);
      if (!content) continue;

      if (hasUnbalancedLogMarkers(content)) {
        console.warn(`[kanban] unbalanced @log markers (missing @log:end): ${full}`);
      }

      const fm = parseFrontmatter(content);
      const h1 = extractH1(content) || basename(name, ".md");
      const priority = String(fm.priority || "").trim();
      const created = formatDate(fm.created);
      const updated = formatDate(fm.updated);

      const rawSessions = extractSessions(content);
      const sessions: KanbanSessionRef[] = rawSessions.map((s) => {
        const entry = resolveTag(s.shortId, uuidIndex);
        return {
          ...s,
          fullUuid: entry?.uuid || "",
          source: entry?.source || "unknown",
        };
      });

      tasks.push({
        status,
        h1,
        priority,
        project: projectName,
        created,
        updated,
        filePath: full,
        sessions: groupSessions(sessions),
      });
    }
  }
  return tasks;
}

// ── project roots ────────────────────────────────────────────────────────────

/**
 * THE set of taskflow projects roots for this process — the one notion of "the projects
 * root" that both the data read and `kanban-panel.ts`'s containment boundary must use.
 * Two different notions in one process is exactly the split that made env-configured
 * roots render on the board yet fail every open with `Access denied: outside _projects/`.
 *
 * `TASKFLOW_PROJECT_ROOTS` semantics are fixed by the taskflow contract: `;`-separated,
 * cwd ignored entirely when set. The entries are the raw split strings (not normalized) —
 * `isInsideProjectRoots` canonicalizes them at comparison time instead.
 */
export function resolveProjectRoots(cwd: string): string[] {
  const env = process.env.TASKFLOW_PROJECT_ROOTS;
  if (env) {
    return env.split(";").filter(Boolean);
  }
  return [join(cwd, "_projects")];
}

/**
 * Canonical form for boundary comparison: absolute, forward slashes, no trailing separator.
 *
 * The ORDER is load-bearing and pinned by docs/dev/architecture.md: `resolve()` -> backslash
 * replace -> compare. Dropping the replace makes every `resolve()` return value fail the
 * `startsWith(root + "/")` test on win32, denying in-bounds paths too. The trailing-separator
 * strip is what lets a raw env root written as `C:/ws/state/` compare equal to `C:/ws/state`.
 */
function canonicalizePath(p: string): string {
  return resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * The root of `roots` that contains `candidate`, in canonical form, or null.
 *
 * `path === root || path.startsWith(root + "/")` is the repo-wide containment form: a bare
 * `startsWith(root)` lets `_projects-evil/` escape.
 */
export function findContainingProjectRoot(candidate: string, roots: string[]): string | null {
  const c = canonicalizePath(candidate);
  for (const root of roots) {
    const r = canonicalizePath(root);
    if (c === r || c.startsWith(r + "/")) return r;
  }
  return null;
}

/**
 * The single containment predicate behind every `Access denied: outside _projects/` check.
 *
 * `roots` must come from `resolveProjectRoots` so that what the board reads and what the
 * board lets you open are the same set. It is not a widen: `TASKFLOW_PROJECT_ROOTS` lives in
 * the extension host's process env, which the workspace content and the webview cannot set —
 * trusting it is the same trust already placed in the workspace folder that supplies `cwd`.
 */
export function isInsideProjectRoots(candidate: string, roots: string[]): boolean {
  return findContainingProjectRoot(candidate, roots) !== null;
}

function findProjectDir(name: string, roots: string[]): string | null {
  for (const root of roots) {
    const p = join(root, name);
    if (existsSync(p)) return p;
  }
  return null;
}

// ── main entry ───────────────────────────────────────────────────────────────

/**
 * `piSessions` is the caller's listing of the Pi sessions the chat can open. With it, each
 * session's `source` is checked against the sessions that exist (`checkSourcesAgainstSessions`)
 * and a failed listing becomes a `pi-session-list-failed` warning; without it, the recorded
 * `origin` is used as is.
 */
export function loadKanbanData(
  cwd: string,
  settingsSessionDir?: string,
  piSessions?: PiSessionListing,
): KanbanData {
  const roots = resolveProjectRoots(cwd);

  // A projects root that does not exist is diagnosed, not rendered as an empty board.
  // Per ROOT, not "all roots missing": with TASKFLOW_PROJECT_ROOTS naming three roots, a
  // single missing one would otherwise vanish silently. With the env unset there is exactly
  // one root, so this is the same condition as "the board has no root at all".
  const warnings: KanbanWarning[] = [];

  // Zero roots has exactly one cause: `TASKFLOW_PROJECT_ROOTS` was set to a value that splits
  // into no entries (";", ";;"). The env-unset branch of `resolveProjectRoots` always yields one
  // root, so `roots.length === 0` is equivalent to that misconfiguration and needs no second
  // parse of the env to detect. The per-root loop below cannot diagnose it — with no root it
  // never runs — which is why the board used to render empty with nothing said while every open
  // was denied. The raw value is carried so the banner can show what was actually set.
  if (roots.length === 0) {
    warnings.push({ kind: "env-no-valid-roots", raw: process.env.TASKFLOW_PROJECT_ROOTS ?? "" });
  }

  const existingRoots: string[] = [];
  for (const root of roots) {
    if (existsSync(root)) existingRoots.push(root);
    else warnings.push({ kind: "projects-root-not-found", root });
  }

  // Build UUID index from all roots
  const uuidIndex: UuidIndex = { tail: new Map() };
  for (const root of existingRoots) {
    mergeUuidIndex(uuidIndex, buildUuidIndex(root));
  }

  // Before the tasks read the index, so task rows and unassigned rows get the same source.
  const ccProjectDirs = resolveCcProjectDirs(cwd);
  const listedPiPaths = new Map<string, string>();
  if (piSessions) {
    if (piSessions.ok) {
      for (const s of piSessions.sessions) listedPiPaths.set(s.id, s.path);
    } else {
      warnings.push({ kind: "pi-session-list-failed", error: piSessions.error });
    }
    checkSourcesAgainstSessions(uuidIndex, new Set(listedPiPaths.keys()), ccProjectDirs);
  }

  // Collect project definitions from all index.md files
  const seen = new Set<string>();
  const projectDefs: { name: string; description: string }[] = [];
  for (const root of existingRoots) {
    for (const def of parseProjectIndex(readText(join(root, "index.md")) ?? "")) {
      if (!seen.has(def.name)) {
        seen.add(def.name);
        projectDefs.push(def);
      }
    }
  }

  // Load tasks for each project
  const projects: KanbanProject[] = [];
  for (const def of projectDefs) {
    const dir = findProjectDir(def.name, existingRoots);
    if (!dir) {
      // The index row names a project whose directory exists under no root.
      // Canonical generate_kanban.py warns on stderr here; this layer owns no UI
      // and no wording, so the miss is handed up as structured data instead.
      warnings.push({ kind: "project-dir-not-found", project: def.name });
      continue;
    }
    const tasks = loadTasks(dir, def.name, uuidIndex);
    projects.push({ name: def.name, description: def.description, tasks, unassignedSessions: [] });
  }

  // Collect all session UUIDs referenced by tasks
  const referencedUuids = new Set<string>();
  for (const proj of projects) {
    for (const task of proj.tasks) {
      for (const group of task.sessions) {
        for (const s of group) {
          if (s.fullUuid) referencedUuids.add(s.fullUuid);
        }
      }
    }
  }

  // Find sessions belonging to a project but not referenced by any task
  const projectMap = new Map(projects.map((p) => [p.name, p]));
  const piFileIndex = buildPiSessionFileIndex(
    resolvePiSessionDirs(cwd, undefined, settingsSessionDir),
  );
  for (const entry of iterEntries(uuidIndex)) {
    if (!entry.project || referencedUuids.has(entry.uuid)) continue;
    const proj = projectMap.get(entry.project);
    if (!proj) continue;

    let date = "";
    let summary = "";
    if (entry.source === "pi") {
      // The file index keys by file name, the listing by header id: a listed session whose file
      // name does not end in its id is reached only through its listed path.
      const filePath = piFileIndex.get(entry.uuid) ?? listedPiPaths.get(entry.uuid);
      if (filePath) {
        const info = readSessionFirstMessage(filePath);
        if (info) {
          date = formatDate(info.timestamp);
          summary = info.firstMessage;
        }
      }
    } else if (entry.source === "cc") {
      const info = readCcSessionInfo(entry.uuid, ccProjectDirs);
      if (info) {
        date = formatDate(info.timestamp);
        summary = info.firstMessage;
      }
    }
    if (!date) {
      // Fallback: state file mtime
      for (const root of existingRoots) {
        const stateFile = join(root, "_state", `${entry.uuid}.json`);
        try {
          date = formatDate(statSync(stateFile).mtime);
          break;
        } catch {
          // continue
        }
      }
    }

    proj.unassignedSessions.push({
      date,
      shortId: tailTag(entry.uuid),
      summary,
      fullUuid: entry.uuid,
      source: entry.source,
    });
  }

  // Sort unassigned sessions by date descending
  for (const proj of projects) {
    proj.unassignedSessions.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
  }

  const totalTasks = projects.reduce((sum, p) => sum + p.tasks.length, 0);
  const now = new Date();
  const generatedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  return { projects, totalTasks, generatedAt, warnings };
}
