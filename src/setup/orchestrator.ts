import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const ORCHESTRATOR_SOURCE = {
  owner: "gigamori",
  repo: "ai-agent-toolkit",
  ref: "main",
  dir: "skills/orchestrator",
} as const;

export const RECORD_NAME = ".pi-studio-orchestrator.json";

const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const LIST_LIMIT = 15;

export interface RemoteFile {
  readonly path: string;
  readonly sha: string;
  readonly size: number;
}

export interface RemoteSnapshot {
  readonly commit: string;
  readonly files: readonly RemoteFile[];
}

export interface OrchestratorNet {
  latest(): Promise<RemoteSnapshot>;
  download(commit: string, path: string): Promise<Uint8Array>;
}

export interface OrchestratorRecord {
  readonly source: string;
  readonly commit: string;
  readonly placedAt: string;
  readonly files: Readonly<Record<string, string>>;
}

export type Placement =
  | { kind: "absent" }
  | { kind: "linked"; target?: string }
  | { kind: "file" }
  | { kind: "git-checkout" }
  | { kind: "unmanaged" }
  | { kind: "managed"; record: OrchestratorRecord };

export interface LocalScan {
  readonly files: ReadonlyMap<string, string>;
  readonly links: readonly string[];
}

export interface Differences {
  readonly added: string[];
  readonly removed: string[];
  readonly changed: string[];
  /** Files whose content differs from what this setup recorded when it placed them. */
  readonly locallyEdited: string[];
  /** Files that are neither in the record nor in the new version; replacing removes them. */
  readonly userAdded: string[];
}

export type OrchestratorPlan =
  | { action: "install"; commit: string; files: number; bytes: number }
  | { action: "update"; commit: string; from: string; diff: Differences }
  | { action: "replace"; commit: string; diff: Differences }
  | { action: "up-to-date"; commit: string };

export function isSafeRelativePath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > 240) return false;
  if (path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every(
    (segment) =>
      segment !== "" &&
      segment !== "." &&
      segment !== ".." &&
      !/[<>:"|?*]/.test(segment) &&
      !Array.from(segment).some((char) => char.charCodeAt(0) < 0x20) &&
      !/[. ]$/.test(segment),
  );
}

export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function validateSnapshot(snapshot: RemoteSnapshot): void {
  if (!/^[0-9a-f]{40}$/.test(snapshot.commit)) throw new Error("GitHub returned an invalid commit");
  if (snapshot.files.length === 0) throw new Error("the orchestrator directory is empty on GitHub");
  if (snapshot.files.length > MAX_FILES)
    throw new Error("too many files in the orchestrator directory");
  let total = 0;
  const seen = new Set<string>();
  for (const file of snapshot.files) {
    if (!isSafeRelativePath(file.path))
      throw new Error(`unsafe file path from GitHub: ${file.path}`);
    if (file.path === RECORD_NAME) throw new Error(`reserved file name from GitHub: ${file.path}`);
    if (seen.has(file.path)) throw new Error(`duplicate file path from GitHub: ${file.path}`);
    seen.add(file.path);
    if (!/^[0-9a-f]{40}$/.test(file.sha) || !Number.isInteger(file.size) || file.size < 0) {
      throw new Error(`invalid entry from GitHub: ${file.path}`);
    }
    total += file.size;
  }
  if (total > MAX_TOTAL_BYTES)
    throw new Error("the orchestrator directory is larger than expected");
}

function parseRecord(text: string): OrchestratorRecord | undefined {
  try {
    const value = JSON.parse(text) as Partial<OrchestratorRecord> | null;
    if (!value || typeof value !== "object") return undefined;
    if (typeof value.commit !== "string" || !/^[0-9a-f]{40}$/.test(value.commit)) return undefined;
    if (!value.files || typeof value.files !== "object") return undefined;
    return {
      source: typeof value.source === "string" ? value.source : "",
      commit: value.commit,
      placedAt: typeof value.placedAt === "string" ? value.placedAt : "",
      files: value.files as Record<string, string>,
    };
  } catch {
    return undefined;
  }
}

export function readPlacement(dest: string): Placement {
  let stat;
  try {
    stat = lstatSync(dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    let target: string | undefined;
    try {
      target = readlinkSync(dest);
    } catch {
      target = undefined;
    }
    return { kind: "linked", target };
  }
  if (!stat.isDirectory()) return { kind: "file" };
  try {
    lstatSync(join(dest, ".git"));
    return { kind: "git-checkout" };
  } catch {
    // no .git entry
  }
  try {
    const record = parseRecord(readFileSync(join(dest, RECORD_NAME), "utf-8"));
    if (record) return { kind: "managed", record };
  } catch {
    // no readable record
  }
  return { kind: "unmanaged" };
}

export function scanLocal(root: string): LocalScan {
  const files = new Map<string, string>();
  const links: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        links.push(rel);
      } else if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        if (prefix === "" && entry.name === RECORD_NAME) continue;
        files.set(rel, gitBlobSha(readFileSync(full)));
        if (files.size > MAX_FILES * 4) throw new Error("too many files in the existing directory");
      }
    }
  };
  walk(root, "");
  return { files, links };
}

export function planOrchestrator(
  placement: Placement,
  snapshot: RemoteSnapshot,
  local: LocalScan | undefined,
): OrchestratorPlan {
  const bytes = snapshot.files.reduce((sum, file) => sum + file.size, 0);
  if (placement.kind === "absent") {
    return { action: "install", commit: snapshot.commit, files: snapshot.files.length, bytes };
  }
  if (placement.kind !== "managed" && placement.kind !== "unmanaged") {
    throw new Error(`cannot plan for a ${placement.kind} placement`);
  }
  const scan = local ?? { files: new Map<string, string>(), links: [] };
  const remote = new Map(snapshot.files.map((file) => [file.path, file.sha]));
  const recorded = placement.kind === "managed" ? placement.record.files : {};
  const diff: Differences = {
    added: [],
    removed: [],
    changed: [],
    locallyEdited: [],
    userAdded: [],
  };
  for (const [path, sha] of remote) {
    const have = scan.files.get(path);
    if (have === undefined) diff.added.push(path);
    else if (have !== sha) diff.changed.push(path);
  }
  for (const [path, sha] of scan.files) {
    if (remote.has(path)) {
      if (recorded[path] !== undefined && recorded[path] !== sha) diff.locallyEdited.push(path);
    } else if (recorded[path] !== undefined) {
      diff.removed.push(path);
      if (recorded[path] !== sha) diff.locallyEdited.push(path);
    } else {
      diff.userAdded.push(path);
    }
  }
  for (const list of Object.values(diff)) list.sort();
  const clean =
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.changed.length === 0 &&
    diff.userAdded.length === 0 &&
    diff.locallyEdited.length === 0;
  if (placement.kind === "managed") {
    if (placement.record.commit === snapshot.commit || clean) {
      return { action: "up-to-date", commit: snapshot.commit };
    }
    return { action: "update", commit: snapshot.commit, from: placement.record.commit, diff };
  }
  if (clean) return { action: "up-to-date", commit: snapshot.commit };
  return { action: "replace", commit: snapshot.commit, diff };
}

function listNames(label: string, names: readonly string[]): string[] {
  if (names.length === 0) return [];
  const shown = names.slice(0, LIST_LIMIT).map((name) => `  ${name}`);
  const more = names.length > LIST_LIMIT ? [`  ... and ${names.length - LIST_LIMIT} more`] : [];
  return [`${label} (${names.length}):`, ...shown, ...more];
}

export function describePlan(plan: OrchestratorPlan, dest: string, throughLink?: string): string {
  const source = `${ORCHESTRATOR_SOURCE.owner}/${ORCHESTRATOR_SOURCE.repo}`;
  const short = plan.commit.slice(0, 7);
  const lines: string[] = [];
  if (plan.action === "install") {
    lines.push(
      `Download ${plan.files} files (${Math.ceil(plan.bytes / 1024)} KiB) of ${ORCHESTRATOR_SOURCE.dir} from ${source} (${ORCHESTRATOR_SOURCE.ref}, commit ${short}) into ${dest}.`,
    );
  } else if (plan.action === "update" || plan.action === "replace") {
    lines.push(
      plan.action === "update"
        ? `Replace ${dest} (placed from commit ${plan.from.slice(0, 7)}) with ${source} ${ORCHESTRATOR_SOURCE.ref}, commit ${short}.`
        : `${dest} exists but was not placed by this setup. Replace it with ${source} ${ORCHESTRATOR_SOURCE.ref}, commit ${short}.`,
    );
    lines.push(
      "",
      ...listNames("New files", plan.diff.added),
      ...listNames("Changed files", plan.diff.changed),
      ...listNames("Files no longer in the repository", plan.diff.removed),
    );
    if (plan.diff.locallyEdited.length > 0) {
      lines.push(
        "",
        ...listNames("Files you changed by hand (the changes are lost)", plan.diff.locallyEdited),
      );
    }
    if (plan.diff.userAdded.length > 0) {
      lines.push("", ...listNames("Files you added (they are removed)", plan.diff.userAdded));
    }
  } else {
    lines.push(`${dest} already matches commit ${short}.`);
  }
  if (throughLink !== undefined) {
    lines.push(
      "",
      `The skills directory is a link to ${throughLink}: the files are written there and other tools that use it see them.`,
    );
  }
  return lines.join("\n");
}

export interface ApplyResult {
  /** The previous directory, when it could not be removed safely and was left in place. */
  readonly keptBackup?: string;
}

const CONCURRENCY = 6;

async function downloadAll(
  net: OrchestratorNet,
  snapshot: RemoteSnapshot,
  write: (file: RemoteFile, bytes: Uint8Array) => void,
): Promise<void> {
  const queue = [...snapshot.files];
  const worker = async (): Promise<void> => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const bytes = await net.download(snapshot.commit, file.path);
      if (bytes.length !== file.size) {
        throw new Error(`${file.path}: received ${bytes.length} bytes, expected ${file.size}`);
      }
      write(file, bytes);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
}

function recordText(snapshot: RemoteSnapshot, now: Date): string {
  const record: OrchestratorRecord = {
    source: `${ORCHESTRATOR_SOURCE.owner}/${ORCHESTRATOR_SOURCE.repo}`,
    commit: snapshot.commit,
    placedAt: now.toISOString(),
    files: Object.fromEntries(snapshot.files.map((file) => [file.path, file.sha])),
  };
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * Writes the new version into a directory beside the target, then swaps it in. The old directory
 * is removed only when it holds no link; a link inside could point outside it.
 */
export async function applyOrchestrator(options: {
  dest: string;
  snapshot: RemoteSnapshot;
  net: OrchestratorNet;
  now: Date;
}): Promise<ApplyResult> {
  const { dest, snapshot, net, now } = options;
  validateSnapshot(snapshot);
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, ".orchestrator-new-"));
  let swapped = false;
  try {
    await downloadAll(net, snapshot, (file, bytes) => {
      const target = join(staging, ...file.path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    });
    writeFileSync(join(staging, RECORD_NAME), recordText(snapshot, now), "utf-8");

    let existing = true;
    try {
      lstatSync(dest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      existing = false;
    }
    if (!existing) {
      renameSync(staging, dest);
      swapped = true;
      return {};
    }
    const backup = `${dest}.replaced-${now.getTime()}`;
    renameSync(dest, backup);
    try {
      renameSync(staging, dest);
      swapped = true;
    } catch (error) {
      renameSync(backup, dest);
      throw error;
    }
    if (scanLocal(backup).links.length > 0) return { keptBackup: backup };
    rmSync(backup, { recursive: true, force: true });
    return {};
  } finally {
    if (!swapped) rmSync(staging, { recursive: true, force: true });
  }
}

export function refreshRecord(dest: string, snapshot: RemoteSnapshot, now: Date): void {
  writeFileSync(join(dest, RECORD_NAME), recordText(snapshot, now), "utf-8");
}

export interface OrchestratorUi {
  /** True to go on and contact GitHub. */
  askToCheck(state: string): Promise<boolean>;
  confirm(title: string, detail: string): Promise<boolean>;
  withProgress<T>(title: string, task: () => Promise<T>): Promise<T>;
}

export type OrchestratorStatus =
  | "linked"
  | "refused"
  | "declined"
  | "up-to-date"
  | "placed"
  | "failed";

export interface OrchestratorResult {
  readonly status: OrchestratorStatus;
  readonly message: string;
  readonly commit?: string;
}

export interface OrchestratorDeps {
  readonly dest: string;
  readonly net: OrchestratorNet;
  readonly now: () => Date;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stateText(placement: Placement): string {
  if (placement.kind === "absent") return "The orchestrator skill is not installed.";
  if (placement.kind === "managed") {
    return `The orchestrator skill was placed by this setup from commit ${placement.record.commit.slice(0, 7)}.`;
  }
  return "A directory without a record from this setup is in the way of the orchestrator skill.";
}

function throughLinkOf(dest: string): string | undefined {
  try {
    const parent = dirname(dest);
    const real = realpathSync(parent);
    return real === parent ? undefined : real;
  } catch {
    return undefined;
  }
}

export async function runOrchestrator(
  ui: OrchestratorUi,
  deps: OrchestratorDeps,
): Promise<OrchestratorResult> {
  const { dest, net } = deps;
  let placement: Placement;
  try {
    placement = readPlacement(dest);
  } catch (error) {
    return { status: "failed", message: `Could not inspect ${dest}: ${describeError(error)}` };
  }
  if (placement.kind === "linked") {
    return {
      status: "linked",
      message: `${dest} is a link${placement.target ? ` to ${placement.target}` : ""}; the orchestrator skill was left as it is.`,
    };
  }
  if (placement.kind === "file" || placement.kind === "git-checkout") {
    return {
      status: "refused",
      message:
        placement.kind === "file"
          ? `${dest} is a file, not a directory; the orchestrator skill was not placed.`
          : `${dest} is a git checkout; the orchestrator skill was left as it is. Link or update it yourself.`,
    };
  }

  if (
    !(await ui.askToCheck(
      `${stateText(placement)} Check GitHub (${ORCHESTRATOR_SOURCE.owner}/${ORCHESTRATOR_SOURCE.repo}, ${ORCHESTRATOR_SOURCE.ref}) for the latest version?`,
    ))
  ) {
    return { status: "declined", message: "The orchestrator skill was not checked." };
  }

  let snapshot: RemoteSnapshot;
  try {
    snapshot = await ui.withProgress("Checking GitHub for the orchestrator skill", () =>
      net.latest(),
    );
    validateSnapshot(snapshot);
  } catch (error) {
    return {
      status: "failed",
      message: `Could not get the orchestrator skill from GitHub: ${describeError(error)}`,
    };
  }

  let plan: OrchestratorPlan;
  try {
    const local = placement.kind === "absent" ? undefined : scanLocal(dest);
    plan = planOrchestrator(placement, snapshot, local);
  } catch (error) {
    return { status: "failed", message: `Could not compare ${dest}: ${describeError(error)}` };
  }

  if (plan.action === "up-to-date") {
    if (placement.kind === "managed" && placement.record.commit !== snapshot.commit) {
      try {
        refreshRecord(dest, snapshot, deps.now());
      } catch {
        // the files are current; a record that stays behind only repeats this check
      }
    }
    return {
      status: "up-to-date",
      message: `The orchestrator skill already matches commit ${plan.commit.slice(0, 7)}.`,
      commit: plan.commit,
    };
  }

  const title =
    plan.action === "install"
      ? "Install the orchestrator skill?"
      : plan.action === "update"
        ? "Update the orchestrator skill?"
        : "Replace the existing orchestrator directory?";
  if (!(await ui.confirm(title, describePlan(plan, dest, throughLinkOf(dest))))) {
    return { status: "declined", message: "The orchestrator skill was left as it is." };
  }

  try {
    const result = await ui.withProgress("Downloading the orchestrator skill", () =>
      applyOrchestrator({ dest, snapshot, net, now: deps.now() }),
    );
    return {
      status: "placed",
      commit: plan.commit,
      message: `Placed the orchestrator skill from commit ${plan.commit.slice(0, 7)} in ${dest}.${
        result.keptBackup
          ? ` The previous directory holds a link and was kept at ${result.keptBackup}.`
          : ""
      }`,
    };
  } catch (error) {
    return {
      status: "failed",
      message: `Could not place the orchestrator skill: ${describeError(error)}. ${dest} was not changed.`,
    };
  }
}
