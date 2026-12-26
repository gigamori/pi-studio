import { createHash } from "node:crypto";
import * as nodePath from "node:path";
import type { MementoLike } from "../core/transport.ts";
import {
  ACCESS_RULES_DIR,
  ACCESS_RULES_FILE_NAME,
  ACCESS_RULES_VERSION,
  compileAccessRoot,
  parseAccessRules,
  realAccessPath,
  validateAccessRules,
  type AccessLevel,
  type AccessRuleFile,
  type CompiledAccessRoot,
} from "./access-rules.ts";
import {
  comparablePath,
  defaultWorktreeFsIo,
  isSamePath,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";

// Leaf module: no `vscode` import and no `platform()` call. One service lives in each host (the
// extension's ChatCore, the web host) and decides which access rules are in effect for each root:
// - a valid rules file seen for the first time applies at once and is recorded;
// - a file that says the same as the record changes nothing;
// - a file that differs from the record (edited, deleted or broken) waits for a human's approval,
//   and the recorded content stays in effect meanwhile;
// - a broken file with no record makes the whole root `none`.
// Records live in an injected key-value store under the root's real path; rules files are read
// through injected file-system IO. There is no file watcher: the host calls `refresh` whenever it
// checks. The service returns notices; showing them and asking for approval are the host's job.
// Project Trust is not consulted.

/** The store key of a root's record is this prefix followed by the root's real path. */
export const ACCESS_RULES_RECORD_KEY_PREFIX = "pi.accessRules.approved.v1:";

/** The host's own places for `sharedAccessRoots`. */
export interface SharedAccessLayout {
  readonly agentDir: string;
  /** The shared host's data directory (shared sessions, taskflow state, views). */
  readonly dataDir: string;
  /** The directory every session's scratch directory lies in. Unset: `<dataDir>/scratch`. */
  readonly scratchRoot?: string;
  /** The session's own scratch directory: write. Unset: no scratch directory is writable. */
  readonly scratchDir?: string;
  /** Ancestor and descendant scratch directories: read. */
  readonly readableScratch?: readonly string[];
  /** Directories no member path may reach. */
  readonly closedDirectories?: readonly string[];
  /** Workspace folders whose `.pi/mcp.json` is closed. */
  readonly workspaceFolders?: readonly string[];
  /** Single files the session may read inside the data or closed directories (its child session files). */
  readonly readableFiles?: readonly string[];
  /** The directories of the skills loaded in the session: read inside the agent directory. */
  readonly skillDirs?: readonly string[];
  /** Places the session may write besides its scratch: write inside the agent directory. */
  readonly writablePlaces?: readonly string[];
}

const ruleRelative = (root: string, target: string): string =>
  nodePath.relative(root, target).split(nodePath.sep).join("/");

const isInside = (root: string, target: string): boolean => {
  const rel = nodePath.relative(root, target);
  return (
    rel !== "" && rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel)
  );
};

/**
 * Add host restrictions to owner rules; a shared session can never grant itself access. The
 * strictest level of the roots containing a path wins, so these only take access away: the agent
 * directory except the loaded skills' directories (read), the scratch root, the writable places
 * and the readable files that lie in it; the data directory; every scratch directory except the
 * session's own (write) and its ancestors' and descendants' (read); the closed directories; and
 * each workspace's `.pi/mcp.json`.
 */
export function sharedAccessRoots(
  owner: readonly CompiledAccessRoot[],
  layout: SharedAccessLayout,
): readonly CompiledAccessRoot[] {
  const fixed = (root: string, rules: AccessRuleFile["rules"]): CompiledAccessRoot => {
    const compiled = compileAccessRoot(root, { version: ACCESS_RULES_VERSION, rules });
    if (!compiled.ok) throw new Error(compiled.reason);
    // Unlike owner rules, these are host-local paths, not rules for linked worktrees.
    return { ...compiled.root, tree: undefined, realCommonDir: undefined };
  };
  const { agentDir, dataDir } = layout;
  const scratchRoot = layout.scratchRoot ?? nodePath.join(dataDir, "scratch");
  const scratchRules: AccessRuleFile["rules"] = [{ path: ".", access: "none" }];
  for (const dir of layout.readableScratch ?? []) {
    if (isInside(scratchRoot, dir)) {
      scratchRules.push({ path: ruleRelative(scratchRoot, dir), access: "read" });
    }
  }
  if (layout.scratchDir && isInside(scratchRoot, layout.scratchDir)) {
    scratchRules.push({ path: ruleRelative(scratchRoot, layout.scratchDir), access: "write" });
  }
  const readable = (root: string): AccessRuleFile["rules"] =>
    (layout.readableFiles ?? [])
      .filter((file) => isInside(root, file))
      .map((file) => ({ path: ruleRelative(root, file), access: "read" as const }));
  const inside = (root: string, dirs: readonly string[] | undefined, access: AccessLevel) =>
    (dirs ?? [])
      .filter((dir) => isInside(root, dir))
      .map((dir) => ({ path: ruleRelative(root, dir), access }));
  return [
    ...owner,
    fixed(agentDir, [
      { path: ".", access: "none" },
      ...inside(agentDir, layout.skillDirs, "read"),
      // The scratch root's own rules decide inside it.
      ...inside(agentDir, [scratchRoot], "write"),
      ...inside(agentDir, layout.writablePlaces, "write"),
      ...readable(agentDir),
    ]),
    fixed(dataDir, [
      { path: ".", access: "none" },
      // The scratch root's own rules decide inside it.
      ...(isInside(dataDir, scratchRoot)
        ? [{ path: ruleRelative(dataDir, scratchRoot), access: "write" as const }]
        : []),
      ...readable(dataDir),
    ]),
    fixed(scratchRoot, scratchRules),
    ...(layout.closedDirectories ?? []).map((dir) =>
      fixed(dir, [{ path: ".", access: "none" }, ...readable(dir)]),
    ),
    ...(layout.workspaceFolders ?? []).map((folder) =>
      fixed(nodePath.join(folder, ACCESS_RULES_DIR), [{ path: "mcp.json", access: "none" }]),
    ),
  ];
}

const RECORD_VERSION = 1;
const ACCESS_ORDER: readonly AccessLevel[] = ["none", "read", "write"];
const ROOT_NONE: AccessRuleFile = {
  version: ACCESS_RULES_VERSION,
  rules: [{ path: ".", access: "none" }],
};

/** What a root's rules file holds when it is checked. */
export type AccessRulesFileContent =
  | { kind: "absent" }
  /** `file` is in the comparison form (`canonicalAccessRules`); `text` is the file as read. */
  | { kind: "valid"; file: AccessRuleFile; text: string }
  /**
   * Unreadable, not valid YAML, not in the rules format, or refused by `compileAccessRoot`.
   * `text` is the file as read, when it could be read.
   */
  | { kind: "broken"; reason: string; text: string | undefined };

/** The approved content of a root. */
export interface AccessRulesRecord {
  /** In the comparison form (`canonicalAccessRules`). */
  file: AccessRuleFile;
  /** The text of the rules file when it was recorded, for showing what was approved. */
  text: string;
}

/**
 * - `unruled`: no rules file and no record; nothing is in effect beyond the built-in read cap on
 *   the rules file.
 * - `approved`: the rules file says what the record says (also right after a first-seen file was
 *   applied and recorded).
 * - `pending`: the rules file differs from the record; the record stays in effect until approved.
 * - `broken`: the rules file is broken and there is no record, or the root's real path is
 *   unknown so its record cannot be looked up; the whole root is `none`.
 */
export type AccessRootStatus = "unruled" | "approved" | "pending" | "broken";

/** How a pending rules file differs from the record. */
export type AccessRulesChange = "changed" | "deleted" | "broken";

export interface AccessRootState {
  /** The root as given, made absolute. */
  readonly root: string;
  /** `<root>/.pi/access-rules.yaml`, spelled from the root as given. */
  readonly rulesFile: string;
  /** The store key of the root's record; `undefined` when the root's real path is unknown. */
  readonly recordKey: string | undefined;
  readonly status: AccessRootStatus;
  /** Set exactly when `status` is `pending`. */
  readonly change: AccessRulesChange | undefined;
  readonly current: AccessRulesFileContent;
  /** The record; `unusable` when the store holds something under the key that is not a record. */
  readonly record: AccessRulesRecord | "unusable" | undefined;
  /** The rules in effect, ready for `resolveAccess`. */
  readonly effective: CompiledAccessRoot;
  /** Why the whole root is `none`, when it is. */
  readonly rootNoneReason: string | undefined;
  /** Names the pending content for `approve`; set exactly when `status` is `pending`. */
  readonly pendingId: string | undefined;
  /** Whether `approve` accepts the pending content (a broken file never is). */
  readonly approvable: boolean;
}

/**
 * - `applied`: a rules file seen for the first time was applied and recorded.
 * - `pending`: the rules file differs from the record and waits for approval.
 * - `broken`: the whole root is `none` with no approval to wait for (`rootNoneReason`).
 */
export type AccessRulesNoticeKind = "applied" | "pending" | "broken";

export interface AccessRulesNotice {
  readonly kind: AccessRulesNoticeKind;
  readonly state: AccessRootState;
}

export interface AccessRulesCheck {
  /** Notices the host has not been given yet for the state each root is in. */
  readonly notices: readonly AccessRulesNotice[];
  /** Store writes that failed; the rules they were for are still in effect in this service. */
  readonly errors: readonly string[];
}

export type AccessRulesRefusal =
  /** The root is not among those of the last `refresh`. */
  | "unknown-root"
  /** The root has nothing waiting for approval. */
  | "not-pending"
  /** What waits is broken, or the root's record cannot be looked up. */
  | "not-approvable"
  /** What waits is no longer what `pendingId` names (the file changed since it was shown). */
  | "stale"
  /** The store did not take the write; nothing changed. */
  | "store-failed";

export type AccessRulesApproveResult =
  | {
      ok: true;
      /** `replaced`: the record now holds the file's content. `removed`: the record is gone. */
      outcome: "replaced" | "removed";
      state: AccessRootState;
      check: AccessRulesCheck;
    }
  | {
      ok: false;
      reason: AccessRulesRefusal;
      message: string;
      state: AccessRootState | undefined;
      check: AccessRulesCheck;
    };

/** Reads the rules in effect for every root, as the service holds them at the time of the call. */
export type AccessRulesReader = () => readonly CompiledAccessRoot[];

export interface AccessRulesServiceOptions {
  /** Where records are kept (VS Code: `globalState`; the web host: memory). */
  store: MementoLike;
  /** How rules files are read and real paths are found. */
  io?: WorktreeFsIo;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The comparison form of a rules file: rules sorted by path (code-unit order), then by access
 * from the strictest; exact duplicates are kept. Rule paths are already in the canonical relative
 * form the parse gives them (`./a//b/` is `a/b`).
 */
export function canonicalAccessRules(file: AccessRuleFile): AccessRuleFile {
  const rules = file.rules
    .map((rule) => ({ path: rule.path, access: rule.access }))
    .sort(
      (a, b) =>
        compareText(a.path, b.path) ||
        ACCESS_ORDER.indexOf(a.access) - ACCESS_ORDER.indexOf(b.access),
    );
  return file.scratchDir === undefined
    ? { version: file.version, rules }
    : { version: file.version, scratchDir: file.scratchDir, rules };
}

function contentKey(file: AccessRuleFile): string {
  const canonical = canonicalAccessRules(file);
  return JSON.stringify([
    canonical.version,
    canonical.scratchDir ?? null,
    canonical.rules.map((rule) => [rule.path, rule.access]),
  ]);
}

/**
 * Whether two parsed rules files say the same: whitespace, key order and the order of `rules` do
 * not count; any other difference does, including a duplicated rule and a change of case in a
 * path.
 */
export function sameAccessRules(a: AccessRuleFile, b: AccessRuleFile): boolean {
  return contentKey(a) === contentKey(b);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? (error as { code?: string }).code
    : undefined;
}

function isAbsentError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Compile rules that name no scratch directory, which `compileAccessRoot` never refuses. */
function compileFixed(
  root: string,
  file: AccessRuleFile | undefined,
  io: WorktreeFsIo,
): CompiledAccessRoot {
  const compiled = compileAccessRoot(root, file, io);
  if (!compiled.ok)
    throw new Error(`Rules without a scratch directory were refused: ${compiled.reason}`);
  return compiled.root;
}

type ReadContent =
  | { kind: "absent" }
  | { kind: "valid"; file: AccessRuleFile; text: string; compiled: CompiledAccessRoot }
  | { kind: "broken"; reason: string; text: string | undefined };

function readRulesFile(root: string, rulesFile: string, io: WorktreeFsIo): ReadContent {
  let text: string;
  try {
    text = io.readFile(rulesFile);
  } catch (error) {
    if (isAbsentError(error)) return { kind: "absent" };
    return {
      kind: "broken",
      reason: `The rules file cannot be read: ${describeError(error)}`,
      text: undefined,
    };
  }
  const parsed = parseAccessRules(text);
  if (!parsed.ok) return { kind: "broken", reason: parsed.reason, text };
  const file = canonicalAccessRules(parsed.file);
  const compiled = compileAccessRoot(root, file, io);
  if (!compiled.ok) return { kind: "broken", reason: compiled.reason, text };
  return { kind: "valid", file, text, compiled: compiled.root };
}

function publicContent(content: ReadContent): AccessRulesFileContent {
  return content.kind === "valid"
    ? { kind: "valid", file: content.file, text: content.text }
    : content;
}

function loadRecord(store: MementoLike, key: string): AccessRulesRecord | "unusable" | undefined {
  const stored = store.get<unknown>(key);
  if (stored === undefined) return undefined;
  if (
    !isPlainObject(stored) ||
    stored.version !== RECORD_VERSION ||
    typeof stored.text !== "string"
  ) {
    return "unusable";
  }
  const parsed = validateAccessRules(stored.file);
  return parsed.ok ? { file: canonicalAccessRules(parsed.file), text: stored.text } : "unusable";
}

function storedRecord(record: AccessRulesRecord): unknown {
  return { version: RECORD_VERSION, file: canonicalAccessRules(record.file), text: record.text };
}

function contentId(content: ReadContent): string {
  if (content.kind === "valid") return `valid:${contentKey(content.file)}`;
  if (content.kind === "broken") return `broken:${content.reason}\n${content.text ?? ""}`;
  return "absent";
}

function pendingIdOf(
  change: AccessRulesChange,
  content: ReadContent,
  record: AccessRulesRecord | "unusable",
): string {
  const recorded = record === "unusable" ? "unusable" : contentKey(record.file);
  return createHash("sha256")
    .update(JSON.stringify([change, contentId(content), recorded]))
    .digest("hex")
    .slice(0, 16);
}

interface RootCheck {
  state: AccessRootState;
  applied: boolean;
}

function noticeKind(check: RootCheck): AccessRulesNoticeKind | undefined {
  if (check.applied) return "applied";
  if (check.state.status === "pending") return "pending";
  if (check.state.rootNoneReason !== undefined) return "broken";
  return undefined;
}

function noticeSignature(kind: AccessRulesNoticeKind, state: AccessRootState): string {
  const current =
    state.current.kind === "valid"
      ? contentKey(state.current.file)
      : state.current.kind === "broken"
        ? `${state.current.reason}\n${state.current.text ?? ""}`
        : "";
  return JSON.stringify([kind, state.pendingId ?? null, current, state.rootNoneReason ?? null]);
}

export class AccessRulesService {
  private readonly store: MementoLike;
  private readonly io: WorktreeFsIo;
  private roots: readonly string[] = [];
  private current: readonly AccessRootState[] = [];
  private compiled: readonly CompiledAccessRoot[] = [];
  /** Per root (`comparablePath`), the signature of the notice last returned for its state. */
  private noticed = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: AccessRulesServiceOptions) {
    this.store = options.store;
    this.io = options.io ?? defaultWorktreeFsIo;
  }

  /**
   * The rules in effect for every root of the last `refresh`, read from the service at each call
   * (a caller keeps the function, not its result). Empty before the first `refresh`.
   */
  readonly effectiveRoots: AccessRulesReader = () => this.compiled;

  /** The state of every root of the last `refresh`. */
  states(): readonly AccessRootState[] {
    return this.current;
  }

  /** The state of one root of the last `refresh`. */
  state(root: string): AccessRootState | undefined {
    const absolute = nodePath.resolve(root);
    return this.current.find((state) => isSamePath(state.root, absolute));
  }

  /**
   * Check the rules file of every root and settle what is in effect; roots not given are
   * dropped. A first-seen valid file is recorded here. Returns the notices the host has not had
   * for the state each root is now in: the same state is noticed once, and a root that settles
   * (unruled or approved) is noticed again when it next leaves that state.
   */
  refresh(roots: readonly string[]): Promise<AccessRulesCheck> {
    const unique: string[] = [];
    for (const root of roots) {
      const absolute = nodePath.resolve(root);
      if (!unique.some((known) => isSamePath(known, absolute))) unique.push(absolute);
    }
    return this.enqueue(() => this.check(unique));
  }

  /**
   * Approve what waits for `root`, after checking its rules file again: a changed file replaces
   * the record, a deleted file removes it. Refused when the file is broken, when nothing waits,
   * and when what waits is no longer what `pendingId` names.
   */
  approve(root: string, pendingId: string): Promise<AccessRulesApproveResult> {
    return this.enqueue(async () => {
      const absolute = nodePath.resolve(root);
      if (!this.roots.some((known) => isSamePath(known, absolute))) {
        return {
          ok: false,
          reason: "unknown-root",
          message: `${absolute} is not a root whose access rules are checked.`,
          state: undefined,
          check: { notices: [], errors: [] },
        };
      }
      const before = await this.check(this.roots);
      const state = this.state(absolute)!;
      const refuse = (reason: AccessRulesRefusal, message: string): AccessRulesApproveResult => ({
        ok: false,
        reason,
        message,
        state,
        check: before,
      });
      if (state.status !== "pending" && state.status !== "broken") {
        return refuse("not-pending", `The access rules of ${state.root} wait for no approval.`);
      }
      if (!state.approvable || state.recordKey === undefined) {
        const why =
          state.current.kind === "broken" ? state.current.reason : (state.rootNoneReason ?? "");
        return refuse(
          "not-approvable",
          `The access rules of ${state.root} cannot be approved: ${why}`,
        );
      }
      if (state.pendingId !== pendingId) {
        return refuse(
          "stale",
          `The rules file of ${state.root} changed since it was shown; review it again.`,
        );
      }
      const replacing = state.current.kind === "valid";
      try {
        await this.store.update(
          state.recordKey,
          state.current.kind === "valid"
            ? storedRecord({ file: state.current.file, text: state.current.text })
            : undefined,
        );
      } catch (error) {
        return refuse(
          "store-failed",
          `The approval of the access rules of ${state.root} could not be saved: ${describeError(error)}`,
        );
      }
      const after = await this.check(this.roots);
      return {
        ok: true,
        outcome: replacing ? "replaced" : "removed",
        state: this.state(absolute)!,
        check: {
          notices: [...before.notices, ...after.notices],
          errors: [...before.errors, ...after.errors],
        },
      };
    });
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async check(roots: readonly string[]): Promise<AccessRulesCheck> {
    const states: AccessRootState[] = [];
    const notices: AccessRulesNotice[] = [];
    const errors: string[] = [];
    const noticed = new Map<string, string>();
    for (const root of roots) {
      const checked = await this.checkRoot(root, errors);
      states.push(checked.state);
      const kind = noticeKind(checked);
      if (kind === undefined) continue;
      const id = comparablePath(root);
      const signature = noticeSignature(kind, checked.state);
      if (this.noticed.get(id) !== signature) notices.push({ kind, state: checked.state });
      noticed.set(id, signature);
    }
    this.roots = roots;
    this.current = states;
    this.compiled = states.map((state) => state.effective);
    this.noticed = noticed;
    return { notices, errors };
  }

  private async checkRoot(root: string, errors: string[]): Promise<RootCheck> {
    const io = this.io;
    const rulesFile = nodePath.join(root, ACCESS_RULES_DIR, ACCESS_RULES_FILE_NAME);
    const content = readRulesFile(root, rulesFile, io);
    const current = publicContent(content);
    const base = { root, rulesFile, current };
    const whole = (reason: string) => ({
      effective: compileFixed(root, ROOT_NONE, io),
      rootNoneReason: reason,
    });
    const settled = {
      change: undefined,
      pendingId: undefined,
      approvable: false,
    };

    const real = realAccessPath(root, io);
    if (!real.ok) {
      return {
        applied: false,
        state: {
          ...base,
          ...settled,
          ...whole(
            `The real location of the root cannot be told (${describeError(real.error)}), so its approved access rules cannot be looked up.`,
          ),
          recordKey: undefined,
          status: "broken",
          record: undefined,
        },
      };
    }
    const recordKey = ACCESS_RULES_RECORD_KEY_PREFIX + real.path;
    const record = loadRecord(this.store, recordKey);

    if (record === undefined) {
      if (content.kind === "absent") {
        return {
          applied: false,
          state: {
            ...base,
            ...settled,
            recordKey,
            status: "unruled",
            record: undefined,
            effective: compileFixed(root, undefined, io),
            rootNoneReason: undefined,
          },
        };
      }
      if (content.kind === "broken") {
        return {
          applied: false,
          state: {
            ...base,
            ...settled,
            ...whole(
              `The rules file is broken and no rules were approved before: ${content.reason}`,
            ),
            recordKey,
            status: "broken",
            record: undefined,
          },
        };
      }
      const fresh: AccessRulesRecord = { file: content.file, text: content.text };
      let recorded = true;
      try {
        await this.store.update(recordKey, storedRecord(fresh));
      } catch (error) {
        recorded = false;
        errors.push(
          `The access rules of ${root} apply but could not be recorded: ${describeError(error)}`,
        );
      }
      return {
        applied: true,
        state: {
          ...base,
          ...settled,
          recordKey,
          status: "approved",
          record: recorded ? fresh : undefined,
          effective: content.compiled,
          rootNoneReason: undefined,
        },
      };
    }

    if (
      content.kind === "valid" &&
      record !== "unusable" &&
      sameAccessRules(content.file, record.file)
    ) {
      return {
        applied: false,
        state: {
          ...base,
          ...settled,
          recordKey,
          status: "approved",
          record,
          effective: content.compiled,
          rootNoneReason: undefined,
        },
      };
    }

    let inEffect: { effective: CompiledAccessRoot; rootNoneReason: string | undefined };
    if (record === "unusable") {
      inEffect = whole("The approved access rules of this root cannot be read from the store.");
    } else {
      const compiled = compileAccessRoot(root, record.file, io);
      inEffect = compiled.ok
        ? { effective: compiled.root, rootNoneReason: undefined }
        : whole(`The approved access rules no longer apply: ${compiled.reason}`);
    }
    const change: AccessRulesChange =
      content.kind === "valid" ? "changed" : content.kind === "absent" ? "deleted" : "broken";
    return {
      applied: false,
      state: {
        ...base,
        ...inEffect,
        recordKey,
        status: "pending",
        change,
        record,
        pendingId: pendingIdOf(change, content, record),
        approvable: change !== "broken",
      },
    };
  }
}
