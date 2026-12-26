import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { locateBlocks } from "../env-facts/index.ts";
import type { ClassifiedBlockSpan } from "../env-facts/index.ts";
import { winnerInDir } from "./context-files.ts";
import { generateBlock } from "./generate.ts";
import type { FactsObserver, GenerateTarget } from "./generate.ts";
import { hasCanonicalId, renderPolicyBlock } from "./policies.ts";
import type { PolicyTemplate } from "./policies.ts";

export interface InstallOptions {
  target: GenerateTarget;
  agentDir: string;
  cwd: string;
  observe: FactsObserver;
}

export interface PolicyInstallOptions {
  template: PolicyTemplate;
  target: GenerateTarget;
  agentDir: string;
  cwd: string;
}

export interface InstallPlan {
  targetPath: string;
  /** The file did not exist. */
  created: boolean;
  action: "append" | "replace" | "none" | "refused";
  warnings: string[];
  /** Why nothing can be written; set when `action` is `refused`. */
  refusal?: string;
  /** Line diff of the proposed change; empty when nothing changes. */
  diff: string;
  /** The exact bytes to write; `undefined` unless the action is `append` or `replace`. */
  next?: string;
  /** Where the write lands, when that differs from `targetPath` (a link on the way). */
  realPath?: string;
}

const CONTEXT_LINES = 3;
const MAX_LINK_HOPS = 40;

function toLines(text: string): string[] {
  return text === "" ? [] : text.replace(/\n$/, "").split("\n");
}

/** `@@ -a,b +c,d @@`; a side with no lines starts at the line before, as unified diff does. */
function hunkHeader(from: number, oldCount: number, newCount: number): string {
  const start = (count: number) => (count === 0 ? from : from + 1);
  return `@@ -${start(oldCount)},${oldCount} +${start(newCount)},${newCount} @@`;
}

/** Common-prefix / common-suffix diff; the change here is always one contiguous region. */
export function unifiedDiff(path: string, before: string, after: string): string {
  const a = toLines(before);
  const b = toLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  if (head === a.length && head === b.length) return "";
  const from = Math.max(0, head - CONTEXT_LINES);
  const afterA = a.length - tail;
  const afterB = b.length - tail;
  const trailing = Math.min(CONTEXT_LINES, tail);
  const lines = [`--- ${path}`, `+++ ${path} (proposed)`];
  lines.push(hunkHeader(from, afterA - from + trailing, afterB - from + trailing));
  for (let i = from; i < head; i++) lines.push(` ${a[i]}`);
  for (let i = head; i < afterA; i++) lines.push(`-${a[i]}`);
  for (let i = head; i < afterB; i++) lines.push(`+${b[i]}`);
  for (let i = 0; i < trailing; i++) lines.push(` ${a[afterA + i]}`);
  return lines.join("\n");
}

function refused(
  targetPath: string,
  created: boolean,
  refusal: string,
  warnings: string[],
): InstallPlan {
  return { targetPath, created, action: "refused", warnings, refusal, diff: "" };
}

function stripTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "") || path;
}

/** Whether two paths name the same place; on Windows letter case and separators do not count. */
export function samePath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const flavour = platform === "win32" ? win32 : posix;
  const norm = (p: string) => {
    const resolved = stripTrailingSeparators(flavour.resolve(p));
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
}

/**
 * Where a write to `path` lands. A file that does not exist yet gets its parent directory's real
 * path joined with its name (the nearest existing ancestor's real path when the parent is missing
 * too); a symlink whose target does not exist is followed by hand. `realpathSync.native` is not
 * used: on Windows it expands 8.3 short names, so a path spelled with one would be reported as a
 * link that is not there.
 */

export function realTargetPath(path: string, hops = 0): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    // not resolvable as it stands: the cases below
  }
  if (hops < MAX_LINK_HOPS) {
    try {
      if (lstatSync(abs).isSymbolicLink()) {
        return realTargetPath(resolve(dirname(abs), readlinkSync(abs)), hops + 1);
      }
    } catch {
      // not a symlink
    }
  }
  const parent = dirname(abs);
  return parent === abs ? abs : join(realTargetPath(parent, hops), basename(abs));
}

function linkWarning(targetPath: string, realPath: string): string {
  return `${targetPath} is reached through a link: its real path is ${realPath}. Other programs may read the same file, so what is written there reaches them too.`;
}

interface PlanSpec {
  target: GenerateTarget;
  agentDir: string;
  cwd: string;
  /** The block to write. */
  block: () => Promise<string>;
  /** The existing blocks this install may replace, in file order. */
  candidates: (spans: ClassifiedBlockSpan[], text: string) => ClassifiedBlockSpan[];
  /** How the extra candidates are named in the warning. */
  sameKind: string;
  /** The block holds facts about this machine (the environment block). */
  machineFacts: boolean;
  /** The id this install writes, as in `id="<rawId>"`. */
  rawId: string;
}

/**
 * Builds the change without writing. The file edited is the one pi reads in the target
 * directory (AGENTS.override.md, AGENTS.md, CLAUDE.md in that order of precedence); AGENTS.md is
 * created only when the directory has none, because a new AGENTS.md next to a CLAUDE.md would
 * make pi stop reading the CLAUDE.md.
 */
async function planWith(spec: PlanSpec): Promise<InstallPlan> {
  const dir = resolve(spec.target === "global" ? spec.agentDir : spec.cwd);
  const winner = winnerInDir(dir);
  const targetPath = winner?.path ?? join(dir, "AGENTS.md");
  const created = winner === null;
  const warnings: string[] = [];

  if (spec.machineFacts && spec.target === "project") {
    warnings.push(
      "Project target: the block holds facts about this machine (shell path, file name case, code page) and goes into a project file that is usually tracked, so other machines and contributors receive it.",
    );
  }
  if (!created && basename(targetPath).toLowerCase() !== "agents.md") {
    warnings.push(
      `${targetPath} is the file pi reads in ${dir}, so the block goes there; an AGENTS.md would not be read (or would hide it).`,
    );
  }
  const real = realTargetPath(targetPath);
  const linked = samePath(real, targetPath) ? {} : { realPath: real };
  if (linked.realPath !== undefined) warnings.push(linkWarning(targetPath, linked.realPath));

  const raw = created ? "" : readFileSync(targetPath, "utf-8");
  const bom = raw.charCodeAt(0) === 0xfeff ? "\ufeff" : "";
  const text = bom ? raw.slice(1) : raw;
  const crlf = /\r\n/.test(text);
  if (crlf && /(^|[^\r])\n/.test(text)) {
    return {
      ...refused(
        targetPath,
        created,
        "The file mixes CRLF and LF line endings; writing would change lines the block does not touch. Make the endings uniform first.",
        warnings,
      ),
      ...linked,
    };
  }
  const lf = text.replace(/\r\n/g, "\n");

  const block = await spec.block();
  const all = locateBlocks(lf);
  const spans = spec.candidates(all, lf);
  const lookalikes = all.filter(
    (span) => span.kind === "policy" && span.id === spec.rawId && !spans.includes(span),
  );
  if (lookalikes.length > 0) {
    warnings.push(
      `${lookalikes.length} block(s) spell the id "${spec.rawId}" differently (not id="${spec.rawId}"); they are left as they are and are not read as this block.`,
    );
  }
  const first = spans[0];
  let nextLf: string;
  let action: "append" | "replace";
  if (first) {
    if (!first.closed) {
      return {
        ...refused(
          targetPath,
          created,
          "The existing block has no closing tag, so its extent is unknown. Close or remove it by hand first.",
          warnings,
        ),
        ...linked,
      };
    }
    if (spans.length > 1) {
      warnings.push(
        `${spans.length - 1} more ${spec.sameKind} in this file are left as they are; only the first is replaced.`,
      );
    }
    nextLf = lf.slice(0, first.start) + block + lf.slice(first.end);
    action = "replace";
  } else {
    if (all.some((span) => !span.closed)) {
      return {
        ...refused(
          targetPath,
          created,
          "The file has a <pi-studio-env> block with no closing tag; a block appended after it would be read as part of it. Close or remove it by hand first.",
          warnings,
        ),
        ...linked,
      };
    }
    action = "append";
    nextLf = lf === "" ? `${block}\n` : `${lf}${lf.endsWith("\n") ? "" : "\n"}\n${block}\n`;
  }

  const next = bom + (crlf ? nextLf.replace(/\n/g, "\r\n") : nextLf);
  if (next === raw) {
    return { targetPath, created, action: "none", warnings, diff: "", ...linked };
  }
  return {
    targetPath,
    created,
    action,
    warnings,
    diff: unifiedDiff(targetPath, lf, nextLf),
    next,
    ...linked,
  };
}

export function planInstall(options: InstallOptions): Promise<InstallPlan> {
  return planWith({
    target: options.target,
    agentDir: options.agentDir,
    cwd: options.cwd,
    block: () => generateBlock(options.observe, options.target, options.cwd),
    candidates: (spans) => spans.filter((span) => span.kind === "env"),
    sameKind: "<pi-studio-env> block(s)",
    machineFacts: true,
    rawId: "env",
  });
}

/**
 * Writes one policy template: replaces the first block carrying its id, else appends. Blocks with
 * other ids and the environment block are not touched.
 */
export function planPolicyInstall(options: PolicyInstallOptions): Promise<InstallPlan> {
  const { template } = options;
  return planWith({
    target: options.target,
    agentDir: options.agentDir,
    cwd: options.cwd,
    block: () => Promise.resolve(renderPolicyBlock(template)),
    candidates: (spans, text) =>
      spans.filter(
        (span) =>
          span.kind === "policy" &&
          span.id === template.id &&
          hasCanonicalId(text.slice(span.start, span.bodyStart)),
      ),
    sameKind: `<pi-studio-env id="${template.id}"> block(s) with the same id`,
    machineFacts: false,
    rawId: template.id,
  });
}

/**
 * Identifies what a plan would write: the file and the exact bytes. `install` prints it with the
 * diff and writes only when `--yes` repeats it, so a write is tied to a plan that was shown first
 * and is refused when the file or an observed fact changed in between.
 */
export function planDigest(plan: InstallPlan): string {
  return createHash("sha256")
    .update(plan.targetPath)
    .update("\0")
    .update(plan.next ?? "")
    .digest("hex")
    .slice(0, 16);
}

/** Writes the planned content. Only a plan with `next` set can be applied. */
export function applyInstall(plan: InstallPlan): void {
  if (plan.next === undefined) throw new Error("this plan has nothing to write");
  mkdirSync(dirname(plan.targetPath), { recursive: true });
  writeFileSync(plan.targetPath, plan.next, "utf-8");
}
