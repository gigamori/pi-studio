import { readFileSync } from "node:fs";
import { detectBlocks, locateBlocks, renderBody } from "../env-facts/index.ts";
import type { EnvFacts } from "../env-facts/index.ts";
import { discoverContextFiles } from "./context-files.ts";
import type { FactsObserver, GenerateTarget } from "./generate.ts";
import { findPolicy, hasCanonicalId, policyBody } from "./policies.ts";

export type BlockStatus = "up-to-date" | "differs" | "empty" | "unclosed";

export type PolicyStatus =
  | "up-to-date"
  | "differs"
  | "empty"
  | "unclosed"
  | "unknown-id"
  | "malformed-id";

export interface BlockReport {
  file: string;
  scope: GenerateTarget;
  /** The directory the facts were observed in; set for project blocks. */
  factsCwd?: string;
  /** 1-based position among the file's blocks. */
  index: number;
  /** The opening tag has no `id` attribute; the block is still read as the environment block. */
  idless: boolean;
  status: BlockStatus;
  /** Lines the freshly generated body has and the block lacks, in generated order. */
  onlyGenerated: string[];
  /** Lines the block has and the freshly generated body lacks, in the block's order. */
  onlyUser: string[];
}

export interface PolicyReport {
  file: string;
  scope: GenerateTarget;
  /** 1-based position among the file's policy blocks. */
  index: number;
  /** The raw `id` value of the opening tag. */
  id: string;
  status: PolicyStatus;
  /** Lines the bundled template has and the block lacks, in template order. */
  onlyGenerated: string[];
  /** Lines the block has and the bundled template lacks, in the block's order. */
  onlyUser: string[];
}

export interface CheckReport {
  files: Array<{
    path: string;
    scope: GenerateTarget;
    blocks: number;
    policyBlocks: number;
    shadowed: string[];
  }>;
  blocks: BlockReport[];
  policies: PolicyReport[];
  /** Blocks with a body; each one is delivered to the model as written. */
  withBody: number;
  warnings: string[];
}

export interface CheckOptions {
  agentDir: string;
  cwd: string;
  observe: FactsObserver;
  /** Stops the ancestor walk after this directory (tests). */
  ceiling?: string;
}

function significantLines(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line !== "");
}

/**
 * The lines of an environment block that `check` compares. Older generated blocks carry a
 * `- core.autocrlf...` line that the body no longer states; it is left out on both sides, so such
 * a block is not reported as stale for it alone.
 */
function envBlockLines(text: string): string[] {
  return significantLines(text).filter((line) => !line.startsWith("- core.autocrlf"));
}

/** Multiset difference by line text: what only one side carries, each side in its own order. */
export function diffLines(
  generated: string[],
  user: string[],
): { onlyGenerated: string[]; onlyUser: string[] } {
  const remaining = new Map<string, number>();
  for (const line of generated) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  const onlyUser: string[] = [];
  for (const line of user) {
    const left = remaining.get(line) ?? 0;
    if (left > 0) remaining.set(line, left - 1);
    else onlyUser.push(line);
  }
  const unmatched = new Map(remaining);
  const onlyGenerated: string[] = [];
  for (const line of generated) {
    const left = unmatched.get(line) ?? 0;
    if (left > 0) {
      onlyGenerated.push(line);
      unmatched.set(line, left - 1);
    }
  }
  return { onlyGenerated, onlyUser };
}

function reportDuplicatePolicies(report: CheckReport): void {
  const byId = new Map<string, PolicyReport[]>();
  for (const p of report.policies) {
    if (p.status === "malformed-id") continue;
    byId.set(p.id, [...(byId.get(p.id) ?? []), p]);
  }
  for (const [id, same] of byId) {
    if (same.length < 2) continue;
    const where = same.map((p) => `${p.file} (policy block ${p.index})`).join(", ");
    const action = findPolicy(id)
      ? ` \`install --policy ${id}\` replaces only the first one in a file.`
      : "";
    report.warnings.push(`policy id "${id}" appears ${same.length} times: ${where}.${action}`);
  }
}

export async function runCheck(options: CheckOptions): Promise<CheckReport> {
  const files = discoverContextFiles({
    agentDir: options.agentDir,
    cwd: options.cwd,
    ceiling: options.ceiling,
  });
  const report: CheckReport = { files: [], blocks: [], policies: [], withBody: 0, warnings: [] };
  const bodies = new Map<string, Promise<string>>();
  const generatedBody = (target: GenerateTarget, dir: string): Promise<string> => {
    const key = target === "global" ? "global" : `project\0${dir}`;
    let hit = bodies.get(key);
    if (!hit) {
      hit = options.observe(target, dir).then((facts: EnvFacts) => renderBody(facts));
      bodies.set(key, hit);
    }
    return hit;
  };

  for (const file of files) {
    const text = file.content.replace(/\r\n/g, "\n");
    const spans = locateBlocks(text);
    const allBlocks = detectBlocks(text).map((b, i) => ({
      ...b,
      openTag: text.slice(spans[i]?.start, spans[i]?.bodyStart),
    }));
    const envBlocks = allBlocks.filter((b) => b.kind === "env");
    const policyBlocks = allBlocks.filter((b) => b.kind === "policy");
    report.files.push({
      path: file.path,
      scope: file.scope,
      blocks: envBlocks.length,
      policyBlocks: policyBlocks.length,
      shadowed: file.shadowed,
    });
    for (const other of file.shadowed) {
      report.warnings.push(
        `${other} is not read: ${file.path} wins in the same directory (pi reads one file per directory).${shadowedBlockNote(other)}`,
      );
    }

    for (const [i, block] of policyBlocks.entries()) {
      const id = block.id ?? "";
      const base = { file: file.path, scope: file.scope, index: i + 1, id };
      const none = { onlyGenerated: [], onlyUser: [] };
      if (!block.closed) {
        report.policies.push({ ...base, status: "unclosed", ...none });
        report.warnings.push(
          `${file.path}: policy block ${i + 1} (id "${id}") has no closing tag; it runs to the end of the prompt, so any block after it is read as part of it. It was not compared.`,
        );
        continue;
      }
      if (!hasCanonicalId(block.openTag)) {
        report.policies.push({ ...base, status: "malformed-id", ...none });
        continue;
      }
      const template = findPolicy(id);
      if (!template) {
        report.policies.push({ ...base, status: "unknown-id", ...none });
        continue;
      }
      if (block.empty) {
        report.policies.push({ ...base, status: "empty", ...none });
        continue;
      }
      const diff = diffLines(significantLines(policyBody(template)), significantLines(block.body));
      report.policies.push({
        ...base,
        status:
          diff.onlyGenerated.length === 0 && diff.onlyUser.length === 0 ? "up-to-date" : "differs",
        ...diff,
      });
    }

    for (const [i, block] of envBlocks.entries()) {
      const base = {
        file: file.path,
        scope: file.scope,
        ...(file.scope === "project" ? { factsCwd: file.dir } : {}),
        index: i + 1,
        idless: block.id === undefined,
      };
      if (!block.closed) {
        report.withBody++;
        report.blocks.push({ ...base, status: "unclosed", onlyGenerated: [], onlyUser: [] });
        report.warnings.push(
          `${file.path}: block ${i + 1} has no closing tag; it runs to the end of the prompt, so it counts as having a body and was not compared.`,
        );
        continue;
      }
      if (block.empty) {
        report.blocks.push({ ...base, status: "empty", onlyGenerated: [], onlyUser: [] });
        continue;
      }
      report.withBody++;
      const generated = await generatedBody(file.scope, file.dir);
      const diff = diffLines(envBlockLines(generated), envBlockLines(block.body));
      report.blocks.push({
        ...base,
        status:
          diff.onlyGenerated.length === 0 && diff.onlyUser.length === 0 ? "up-to-date" : "differs",
        ...diff,
      });
    }
  }

  reportDuplicatePolicies(report);
  if (report.withBody > 1) {
    const where = report.blocks
      .filter((b) => b.status !== "empty")
      .map((b) => `${b.file} (block ${b.index})`)
      .join(", ");
    report.warnings.push(
      `${report.withBody} blocks with a body are delivered, so their text reaches the model more than once: ${where}.`,
    );
  }
  return report;
}

function shadowedBlockNote(path: string): string {
  try {
    const found = detectBlocks(readFileSync(path, "utf-8").replace(/\r\n/g, "\n")).length;
    return found > 0
      ? ` It holds ${found} <pi-studio-env> block(s) that never reach the model.`
      : "";
  } catch {
    return "";
  }
}

function quoted(lines: string[], mark: string, indent = "    "): string[] {
  return lines.map((line) => `${indent}${mark} ${line}`);
}

function idlessNote(status: BlockStatus): string {
  switch (status) {
    case "empty":
      return '  note: no id attribute; read as the environment block, and it stops the harness as it is. To change only the form, write `<pi-studio-env id="env"></pi-studio-env>` by hand (`install` would replace it with the generated body)';
    case "unclosed":
      return "  note: no id attribute; read as the environment block. Close it first: `install` refuses a block with no closing tag";
    default:
      return '  note: no id attribute; read as the environment block, and `install` can rewrite it to the `id="env"` form';
  }
}

function formatPolicies(policies: PolicyReport[]): string[] {
  const out = ["Policy blocks:"];
  for (const p of policies) {
    const where = `${p.file} (policy block ${p.index}, id "${p.id}", ${p.scope})`;
    switch (p.status) {
      case "up-to-date":
        out.push(`  ${where}: up to date`);
        break;
      case "empty":
        out.push(`  ${where}: empty block`);
        break;
      case "unclosed":
        out.push(`  ${where}: no closing tag, not compared`);
        break;
      case "unknown-id":
        out.push(`  ${where}: unknown id (no bundled template), not compared`);
        break;
      case "malformed-id":
        out.push(
          p.id === "env"
            ? `  ${where}: id is not spelled id="env", so this is not read as the environment block (an empty one does not stop the default body); write the tag as <pi-studio-env id="env">`
            : `  ${where}: id is not spelled id="<value>" with lowercase letters, digits and hyphens, not compared`,
        );
        break;
      case "differs":
        out.push(`  ${where}: differs from the bundled template`);
        if (p.onlyGenerated.length > 0) {
          out.push("    only in the template:", ...quoted(p.onlyGenerated, "-", "      "));
        }
        if (p.onlyUser.length > 0) {
          out.push("    only in the block:", ...quoted(p.onlyUser, "+", "      "));
        }
        break;
    }
  }
  return out;
}

export function formatCheck(report: CheckReport): string {
  const out: string[] = [];
  out.push("Context files read (pi's order):");
  if (report.files.length === 0) out.push("  (none)");
  for (const f of report.files) {
    const policies = f.policyBlocks > 0 ? `, policy blocks: ${f.policyBlocks}` : "";
    out.push(`  - ${f.path} [${f.scope}] environment blocks: ${f.blocks}${policies}`);
  }
  out.push("");
  if (report.blocks.length === 0) {
    out.push(
      'No environment block (`<pi-studio-env id="env">`, or one without an id) in the context files: the harness injects its default body for this machine.',
    );
  }
  for (const b of report.blocks) {
    const where = `${b.file} (block ${b.index}, ${b.scope}${b.factsCwd ? `, facts from ${b.factsCwd}` : ""})`;
    switch (b.status) {
      case "up-to-date":
        out.push(`${where}: up to date`);
        break;
      case "empty":
        out.push(`${where}: empty block, the harness injects nothing (stop marker)`);
        break;
      case "unclosed":
        out.push(`${where}: no closing tag, not compared`);
        break;
      case "differs":
        out.push(`${where}: differs from the freshly generated text`);
        if (b.onlyGenerated.length > 0) {
          out.push("  only in the generated text:", ...quoted(b.onlyGenerated, "-"));
        }
        if (b.onlyUser.length > 0) {
          out.push("  only in the block:", ...quoted(b.onlyUser, "+"));
        }
        break;
    }
    if (b.idless) {
      out.push(idlessNote(b.status));
    }
  }
  if (report.policies.length > 0) {
    out.push("", ...formatPolicies(report.policies));
  }
  if (report.warnings.length > 0) {
    out.push("", "Warnings:", ...report.warnings.map((w) => `  - ${w}`));
  }
  out.push(
    "",
    "Not scanned: SYSTEM.md and APPEND_SYSTEM.md. A line only in the block can be an intended edit or a",
    "stale line; the comparison cannot tell which.",
  );
  return out.join("\n");
}
