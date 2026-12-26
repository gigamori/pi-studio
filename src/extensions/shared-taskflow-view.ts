import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sharedAccessRoots, type SharedAccessLayout } from "./access-rules-service.ts";
import { accessAllows, resolveAccess, type CompiledAccessRoot } from "./access-rules.ts";
import { defaultWorktreeFsIo, type WorktreeFsIo } from "./worktree-binding-core.ts";

export interface SharedTaskflowReadPolicy {
  roots: readonly CompiledAccessRoot[];
  canRead(path: string): boolean;
}

/** `layout` adds the host's other places (scratch root, closed directories, workspace folders). */
export function sharedTaskflowReadPolicy(
  dataDir: string,
  agentDir: string,
  ownerRoots: readonly CompiledAccessRoot[],
  canRead: SharedTaskflowReadPolicy["canRead"],
  layout: Omit<SharedAccessLayout, "agentDir" | "dataDir"> = {},
): SharedTaskflowReadPolicy {
  return { roots: sharedAccessRoots(ownerRoots, { ...layout, agentDir, dataDir }), canRead };
}

/** Host-owned taskflow readers check both the presented path and the file system target. */
export function authorizedTaskflowPath(
  written: string,
  kind: "directory" | "file",
  { canRead, roots }: SharedTaskflowReadPolicy,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): string | undefined {
  const permitted = (p: string) =>
    canRead(p) && accessAllows(resolveAccess(p, roots, io).access, "read");
  try {
    if (!permitted(written)) return undefined;
    const real = io.realpath(written);
    if (!permitted(real)) return undefined;
    const stat = io.stat(real);
    return (kind === "directory" ? stat.isDirectory() : stat.isFile()) ? real : undefined;
  } catch {
    return undefined;
  }
}

export function readSharedTaskflowFile(
  file: string,
  policy: SharedTaskflowReadPolicy,
): string | undefined {
  const target = authorizedTaskflowPath(file, "file", policy);
  if (!target) return undefined;
  try {
    return defaultWorktreeFsIo.readFile(target);
  } catch {
    return undefined;
  }
}

/** Use taskflow's nearest state-root convention, but never walk outside the host's read roots. */
function sourceRoot(cwd: string, policy: SharedTaskflowReadPolicy): string {
  for (let dir = resolve(cwd); policy.canRead(dir); dir = dirname(dir)) {
    if (authorizedTaskflowPath(join(dir, "_projects", "_state"), "directory", policy)) return dir;
    if (dirname(dir) === dir) break;
  }
  return resolve(cwd);
}

const PROJECT_NAME = /^[\p{L}\p{N}_-]+$/u;
const NOTE_NAME =
  /^(?:specs|investigations|checks|procedures|backlog)\/[^<>:"/\\|?*\x00-\x1f]+\.md$/u;

function copyProject(source: string, destination: string, policy: SharedTaskflowReadPolicy): void {
  if (!authorizedTaskflowPath(source, "directory", policy)) return;
  mkdirSync(destination);
  for (const name of ["index.md", "rules.md", "progress.md"]) {
    const contents = readSharedTaskflowFile(join(source, name), policy);
    if (contents !== undefined) writeFileSync(join(destination, name), contents, "utf8");
  }

  // The notes hook opens paths named by its index. Only project-relative note rows with an
  // authorized, projected file may travel with it; keep the header and drop unsafe/missing rows.
  const notes = join(source, "project-notes");
  const index = readSharedTaskflowFile(join(notes, "index.md"), policy);
  if (index === undefined) return;
  const projectedNotes = join(destination, "project-notes");
  mkdirSync(projectedNotes);
  const lines = index.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) return false;
    const file = trimmed.split("|")[1]?.trim() ?? "";
    if (file.toLowerCase() === "file" || /^:?-+:?$/.test(file)) return true;
    if (!NOTE_NAME.test(file)) return false;
    const contents = readSharedTaskflowFile(join(notes, file), policy);
    if (contents === undefined) return false;
    const target = join(projectedNotes, file);
    mkdirSync(dirname(target), { recursive: true });
    // The notes hook only needs the leading 8192 characters to find anchors.
    writeFileSync(target, contents.slice(0, 8192), "utf8");
    return true;
  });
  writeFileSync(join(projectedNotes, "index.md"), lines.join("\n"), "utf8");
}

/** Give the trusted vendor hooks a temporary view, never a path back to the owner tree. */
export function prepareSharedTaskflowView(
  cwd: string,
  includeProjectFiles: boolean,
  dataDir: string,
  policy: SharedTaskflowReadPolicy,
): { cwd: string; dispose(): void } {
  const view = mkdtempSync(join(dataDir, "taskflow-view-"));
  const dispose = () => rmSync(view, { recursive: true, force: true });
  try {
    const projects = join(view, "_projects");
    // This marker stops the vendor's ancestor search in the view. Real state and ledgers
    // continue to use TASKFLOW_STATE_DIR; nothing is copied from the owner's _state.
    mkdirSync(join(projects, "_state"), { recursive: true });
    if (!includeProjectFiles) return { cwd: view, dispose };
    const source = join(sourceRoot(cwd, policy), "_projects");
    const checked = authorizedTaskflowPath(source, "directory", policy);
    if (!checked) return { cwd: view, dispose };
    for (const entry of readdirSync(checked, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== "_state" && PROJECT_NAME.test(entry.name)) {
        copyProject(join(source, entry.name), join(projects, entry.name), policy);
      }
    }
    return { cwd: view, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
