import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../core/platform.ts";
import * as YAML from "yaml";
import {
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { expandToolPath, resolveToolPath } from "./tool-path.ts";
import { isPathWithin, isSamePath } from "./worktree-binding-core.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";

const CUSTOM_TYPE = "rules-directory";

/** A rule directory under the primary root, with the trust it needs and the `src` prefix of its rules. */
interface RuleDirectory {
  /** POSIX path from the root, with a trailing slash; the `src` of a rule is this plus its relativePath. */
  label: string;
  segments: readonly [string, string];
  /** `true`: read only while the project is trusted. `false`: read without looking at trust. */
  needsTrust: boolean;
}

const PI_RULES: RuleDirectory = {
  label: ".pi/rules/",
  segments: [".pi", "rules"],
  needsTrust: true,
};
const CLAUDE_RULES: RuleDirectory = {
  label: ".claude/rules/",
  segments: [".claude", "rules"],
  needsTrust: false,
};

interface ParsedRule {
  relativePath: string;
  globs: string[] | null;
  description: string | null;
  content: string;
}

interface RuleFile extends ParsedRule {
  /** Directory-qualified POSIX path (e.g. `.pi/rules/ts/style.md`); the key of a rule. */
  src: string;
  /** The `needsTrust` of the directory the rule came from. */
  needsTrust: boolean;
}

/**
 * Convert a glob pattern to a regex source string (no anchors).
 * Supports: `*` (any non-/ chars), `**` (any path segment), `?`, `{a,b}`, char classes `[abc]`.
 * Brace alternatives are run back through this same converter (recursive) so
 * that `*`/`?`/`[...]` inside `{...}` are still interpreted as glob syntax
 * instead of being literal-escaped.
 */
function globToRegexBody(glob: string): string {
  let re = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // ** — match any path segment(s)
        re += ".*";
        i += 2;
        if (glob[i] === "/") i++; // skip trailing slash after **
      } else {
        re += "[^/]*";
        i++;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i++;
    } else if (ch === "{") {
      const close = glob.indexOf("}", i);
      if (close !== -1) {
        const alternatives = glob
          .slice(i + 1, close)
          .split(",")
          .map((s) => globToRegexBody(s));
        re += `(?:${alternatives.join("|")})`;
        i = close + 1;
      } else {
        re += "\\{";
        i++;
      }
    } else if (ch === "[") {
      const close = glob.indexOf("]", i);
      if (close !== -1) {
        re += glob.slice(i, close + 1);
        i = close + 1;
      } else {
        re += "\\[";
        i++;
      }
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i++;
    }
  }
  return re;
}

/**
 * Convert a glob pattern to an anchored RegExp.
 */
function globToRegex(glob: string, ignoreCase: boolean): RegExp {
  return new RegExp(`^${globToRegexBody(glob)}$`, ignoreCase ? "i" : "");
}

export interface GlobMatchOptions {
  ignoreCase?: boolean;
}

/**
 * Match a file path against a glob pattern.
 * If the pattern has no `/`, it matches against the basename only (matchBase).
 * Matching is case-sensitive unless `options.ignoreCase` is true.
 */
export function globMatch(
  filePath: string,
  pattern: string,
  options: GlobMatchOptions = {},
): boolean {
  const re = globToRegex(pattern, options.ignoreCase === true);
  if (re.test(filePath)) return true;
  // matchBase: pattern without / matches against basename
  if (!pattern.includes("/")) {
    const basename = filePath.split("/").pop() ?? filePath;
    return re.test(basename);
  }
  return false;
}

/**
 * Recursively discover .md files and parse their frontmatter.
 */
function discoverRuleFiles(
  dir: string,
  label: string,
  needsTrust: boolean,
  basePath: string = "",
): RuleFile[] {
  const results: RuleFile[] = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = basePath ? `${basePath}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(
        ...discoverRuleFiles(path.join(dir, entry.name), label, needsTrust, relativePath),
      );
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const raw = fs.readFileSync(path.join(dir, entry.name), "utf-8");
      results.push({
        ...parseRuleFile(relativePath, raw),
        src: `${label}${relativePath}`,
        needsTrust,
      });
    }
  }
  return results;
}

/**
 * Parse YAML frontmatter (--- delimited) from a rule file.
 * Extracts `globs` (string | string[]) and `description` (string).
 */
export function parseRuleFile(relativePath: string, raw: string): ParsedRule {
  let globs: string[] | null = null;
  let description: string | null = null;
  let content = raw;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1]!;
    content = fmMatch[2]!;

    // Parse frontmatter with a real YAML parser so the block-list form
    //   globs:
    //     - "*.ts"
    // is read correctly. The old per-line regex only caught the inline form and
    // mis-parsed block lists, so conditional (globs) rules never fired. (B4)
    let fm: Record<string, unknown> = {};
    try {
      const parsed = YAML.parse(fmBlock);
      if (parsed && typeof parsed === "object") fm = parsed as Record<string, unknown>;
    } catch {
      fm = {};
    }

    // globs/paths — both act as glob patterns for conditional rules
    for (const key of ["globs", "paths"]) {
      const v = fm[key];
      if (v == null) continue;
      const parsed = Array.isArray(v) ? v.map((x) => String(x)) : [String(v)];
      globs = globs ? [...globs, ...parsed] : parsed;
    }
    if (fm.description != null) {
      description = String(fm.description).trim();
    }
  }

  return { relativePath, globs, description, content: content.trim() };
}

/**
 * Extract file paths mentioned in the prompt text.
 * Matches @path, @path:L1-L2, and bare path-like references.
 */
export function extractMentionedPaths(prompt: string): string[] {
  const paths: string[] = [];
  // @path or @path:L1-L2
  for (const m of prompt.matchAll(/@([\w./_\\-][\w./_\\-]*(?::[\d]+-[\d]+)?)/g)) {
    paths.push(m[1]!.replace(/:[\d]+-[\d]+$/, ""));
  }
  // Bare path-like strings (e.g. src/foo/bar.ts)
  for (const m of prompt.matchAll(/(?:^|\s)((?:[\w.\\-]+\/)+[\w.\\-]+\.\w+)/gm)) {
    paths.push(m[1]!);
  }
  return paths;
}

/**
 * Escape a string for safe embedding as an XML attribute value.
 * Order matters: `&` must be escaped first, otherwise the entities produced
 * by the later replacements would themselves be re-escaped.
 */
export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Normalize a path (the one a read / edit / write call opened, see `resolveToolPath`) to a
 * POSIX path relative to `cwd`, expanding `~` / `file://` as the file tools do. Returns
 * undefined when the path is `cwd` itself, outside `cwd`, or on another drive.
 */
export function normalizeToolPathForRules(raw: string, cwd: string): string | undefined {
  const absolute = path.resolve(cwd, expandToolPath(raw));
  const rel = path.relative(cwd, absolute);
  if (rel === "" || path.isAbsolute(rel)) return undefined;
  const posix = rel.replace(/\\/g, "/");
  if (posix === ".." || posix.startsWith("../")) return undefined;
  return posix;
}

/**
 * Match a normalized tool path against rule globs. Case-insensitive on win32,
 * where the file system does not distinguish case.
 */
export function matchToolPathGlobs(relativePath: string, globs: readonly string[]): boolean {
  const ignoreCase = process.platform === "win32";
  return globs.some((g) => globMatch(relativePath, g, { ignoreCase }));
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Rule keys whose injected body is currently visible to the model: custom
 * messages of this extension that survive context edits in the session projection.
 */
function collectVisibleRuleKeys(sessionManager: ExtensionContext["sessionManager"]): Set<string> {
  const visible = new Set<string>();
  for (const projected of sessionManager.buildSessionProjection().entries) {
    const entry = projected.sourceEntry;
    if (entry.type !== "custom_message" || entry.customType !== CUSTOM_TYPE) continue;
    if (projected.messages.length === 0) continue;
    const keys = (entry.details as { rules?: unknown } | null | undefined)?.rules;
    if (!Array.isArray(keys)) continue;
    for (const key of keys) {
      if (typeof key === "string") visible.add(key);
    }
  }
  return visible;
}

function buildToolInjection(toolName: string, relativePath: string, fresh: RuleFile[]): string {
  let block = `<rules-directory trigger="${escapeXmlAttr(toolName)}" path="${escapeXmlAttr(relativePath)}">`;
  for (const r of fresh) {
    block += `\n<rules src="${escapeXmlAttr(r.src)}">\n${r.content}\n</rules>`;
  }
  block += "\n</rules-directory>";
  return block;
}

/**
 * For a session bound to a worktree B, the path in the main checkout that sits at the same place
 * as `absolute` does in B. The rules are written with the main checkout's paths, and B is a
 * different directory. Returns `absolute` unchanged when the session is not bound, B is the main
 * checkout, the main checkout cannot be found (the common dir is not a `.git` of one: a bare
 * repository), or `absolute` is outside B.
 */
export function mapToMainCheckout(
  absolute: string,
  binding: { root: string; commonDir: string } | undefined,
): string {
  if (!binding) return absolute;
  const commonDirName = path.basename(binding.commonDir);
  if (commonDirName.toLowerCase() !== ".git") return absolute;
  const mainRoot = path.dirname(binding.commonDir);
  if (isSamePath(mainRoot, binding.root)) return absolute;
  if (!isPathWithin(absolute, binding.root)) return absolute;
  return path.join(mainRoot, path.relative(binding.root, absolute));
}

export interface RulesDirectoryOptions {
  /**
   * Inject conditional rules when a read / edit / write call touches a matching
   * path. The handler sends through the captured `pi`, so a host that shares one
   * services bundle between sessions running at the same time must not enable
   * it; child sessions are safe because each child takes its bundle with a
   * lease (`getChildServices(…, { lease: true })`).
   */
  toolTrigger: boolean;
  /**
   * Also read `<cwd>/.claude/rules/`, whatever the project's trust (like `CLAUDE.md`). Without it
   * only `<cwd>/.pi/rules/` is read, and only while the project is trusted.
   */
  supportClaudeRules: boolean;
  /**
   * Where sessions bound to a worktree are registered. A bound session's tool paths are mapped to
   * the main checkout before they are matched against the rule globs. Omitted → no mapping.
   */
  worktreeBindings?: Pick<WorktreeBindingRegistry, "lookup">;
}

export function createRulesDirectoryExtension(options: RulesDirectoryOptions): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    let rules: RuleFile[] = [];
    // What the current `rules` were scanned for: the cwd and the trust value at that time.
    let scanned: { cwd: string; trusted: boolean } | undefined;
    let scanFailedInRun = false;
    const pending = new Map<string, Set<string>>();
    const systemPromptRules = new Map<string, Set<string>>();
    const directories = options.supportClaudeRules ? [PI_RULES, CLAUDE_RULES] : [PI_RULES];

    // Scan rules once per cwd and trust value (session_start may not fire without
    // bindExtensions). A directory that needs trust is skipped while untrusted. On failure of
    // either directory keep the previous rules and do NOT update `scanned`, so a transient
    // error (unreadable file / bad frontmatter) is retried next turn. (B4) The kept rules are
    // limited to what the current trust value allows: while untrusted, a rule from a directory
    // that needs trust is dropped.
    const scan = (
      cwd: string,
      trusted: boolean,
      onFailure: (directory: string, e: unknown) => void,
    ): void => {
      const next: RuleFile[] = [];
      for (const dir of directories) {
        if (dir.needsTrust && !trusted) continue;
        try {
          next.push(
            ...discoverRuleFiles(path.join(cwd, ...dir.segments), dir.label, dir.needsTrust),
          );
        } catch (e) {
          scanFailedInRun = true;
          rules = rules.filter((r) => trusted || !r.needsTrust);
          onFailure(dir.label.slice(0, -1), e);
          return;
        }
      }
      rules = next;
      scanned = { cwd, trusted };
    };

    pi.on("before_agent_start", async (event, ctx) => {
      if (options.toolTrigger) systemPromptRules.delete(ctx.sessionManager.getSessionId());
      const trusted = ctx.isProjectTrusted();
      if (scanned?.cwd !== ctx.cwd || scanned.trusted !== trusted) {
        scan(ctx.cwd, trusted, (directory, e) => {
          platform().ui.notify(
            "warning",
            `rules-directory: scan failed for ${directory} — ${errorMessage(e)}`,
          );
        });
      }
      if (rules.length === 0) return;

      // A run started by an idle `pi.sendMessage(..., { triggerTurn: true })` (fired since pi 1.2)
      // has no user prompt: it mentions no paths, so only conditional rules are left out.
      const mentionedPaths = extractMentionedPaths(
        event.messageType === "custom" ? "" : event.prompt,
      );

      // Always-on: no globs, no description — inject content directly
      const alwaysOn = rules.filter((r) => !r.globs && !r.description);
      // On-demand: description only (no globs) — list path + description, agent decides to read
      const onDemand = rules.filter((r) => !r.globs && r.description);
      // Conditional: globs match mentioned paths — inject content directly
      let conditional = rules.filter((r) => {
        if (!r.globs) return false;
        try {
          return mentionedPaths.some((p) => r.globs!.some((g) => globMatch(p, g)));
        } catch {
          // A malformed glob (invalid RegExp) in one rule must not break the turn. (B4)
          return false;
        }
      });

      // A rule body already visible in the session context is not injected again.
      if (conditional.length > 0) {
        let visible = new Set<string>();
        try {
          visible = collectVisibleRuleKeys(ctx.sessionManager);
        } catch (e) {
          console.error("[rules-directory] session projection failed:", e);
        }
        conditional = conditional.filter((r) => !visible.has(r.src));
      }
      if (options.toolTrigger) {
        systemPromptRules.set(
          ctx.sessionManager.getSessionId(),
          new Set(conditional.map((r) => r.src)),
        );
      }

      const injected = [...alwaysOn, ...conditional];
      if (injected.length === 0 && onDemand.length === 0) return;

      let block = "\n<rules-directory>";
      for (const r of injected) {
        block += `\n<rules>\n${r.content}\n</rules>`;
      }
      if (onDemand.length > 0) {
        for (const r of onDemand) {
          block += `\n<rules when="${escapeXmlAttr(r.description!)}" src="${escapeXmlAttr(r.src)}" />`;
        }
      }
      block += "\n</rules-directory>";

      return {
        systemPrompt: event.systemPrompt + block,
      };
    });

    if (!options.toolTrigger) return;

    pi.on("turn_start", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
    });

    pi.on("agent_end", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
    });

    pi.on("agent_settled", (_event, ctx) => {
      systemPromptRules.delete(ctx.sessionManager.getSessionId());
      scanFailedInRun = false;
    });

    // Everything from the dedup checks to the pending update is synchronous:
    // parallel tool calls run their handlers interleaved only at await points, so
    // a sibling call cannot slip between the visibility check and the pending add.
    pi.on("tool_result", (event, ctx) => {
      try {
        if (event.toolName !== "read" && event.toolName !== "edit" && event.toolName !== "write") {
          return undefined;
        }
        const rawPath = event.input.path;
        if (typeof rawPath !== "string") return undefined;

        const trusted = ctx.isProjectTrusted();
        if (scanned !== undefined && scanned.cwd !== ctx.cwd) return undefined;
        if (scanned === undefined || scanned.trusted !== trusted) {
          if (scanFailedInRun) return undefined;
          scan(ctx.cwd, trusted, (directory, e) => {
            console.error(`[rules-directory] scan failed for ${directory}:`, e);
          });
        }
        const conditional = rules.filter((r) => r.globs);
        if (conditional.length === 0) return undefined;

        const state = options.worktreeBindings?.lookup(ctx.sessionManager.getSessionId());
        const openedPath = resolveToolPath(event.toolName, rawPath, ctx.cwd);
        const mappedPath =
          state?.kind === "bound" ? mapToMainCheckout(openedPath, state) : openedPath;
        const relativePath = normalizeToolPathForRules(mappedPath, ctx.cwd);
        if (relativePath === undefined) return undefined;
        const matched = conditional.filter((r) => {
          try {
            return matchToolPathGlobs(relativePath, r.globs!);
          } catch {
            return false;
          }
        });
        if (matched.length === 0) return undefined;

        const sessionId = ctx.sessionManager.getSessionId();
        const sentKeys = pending.get(sessionId);
        const promptKeys = systemPromptRules.get(sessionId);
        const candidates = matched.filter((r) => !sentKeys?.has(r.src) && !promptKeys?.has(r.src));
        if (candidates.length === 0) return undefined;

        const visible = collectVisibleRuleKeys(ctx.sessionManager);
        const fresh = candidates.filter((r) => !visible.has(r.src));
        if (fresh.length === 0) return undefined;

        pi.sendMessage(
          {
            customType: CUSTOM_TYPE,
            content: buildToolInjection(event.toolName, relativePath, fresh),
            display: false,
            details: {
              rules: fresh.map((r) => r.src),
              toolName: event.toolName,
              path: relativePath,
              toolCallId: event.toolCallId,
            },
          },
          { triggerTurn: false },
        );
        const sent = sentKeys ?? new Set<string>();
        for (const r of fresh) sent.add(r.src);
        pending.set(sessionId, sent);
      } catch (e) {
        console.error("[rules-directory] tool_result handler failed:", e);
      }
      return undefined;
    });
  };
}
