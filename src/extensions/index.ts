import * as fs from "node:fs";
import * as path from "node:path";
import { platform } from "../core/platform.ts";
import { currentOrigin } from "../core/origin-context.ts";
import { MAX_EXTERNAL_URL_LENGTH, openableExternalUrl } from "../webview/external-url.ts";
import { claudeAgentSdkSource } from "../claude-agent-sdk/source.ts";
import { createTodolistExtension, type SaveFn } from "@gigamori/pi-todolist";
import { createRoleModeExtension } from "@gigamori/pi-role-mode";
import {
  type ExtensionFactory,
  type InlineExtension,
  createCodemodeExtension,
  createToolSearchExtension,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import {
  type ExecutionProfiles,
  type ExtensionCatalogEntry,
  readNearestPackageName,
} from "@gigamori/pi-child-session-core";
import { recordBundledProviders } from "./bundled-providers.ts";
import { permissionGateExtension } from "./permission-gate.ts";
import {
  buildSharedReadRoots,
  createWorkspaceSandboxExtension,
  isPathAllowed,
  sharedReadLayout,
} from "./workspace-sandbox.ts";
import {
  authorizedTaskflowPath,
  prepareSharedTaskflowView,
  sharedTaskflowReadPolicy,
} from "./shared-taskflow-view.ts";
import { createShellGuardExtension } from "./shell-guard.ts";
import { createEnvPreambleExtension } from "./env-preamble.ts";
import { createModelPromptsExtension } from "@gigamori/pi-model-prompts";
import { protectedPathsExtension } from "./protected-paths.ts";
import { createLineEndingsExtension } from "./line-endings.ts";
import { createRulesDirectoryExtension } from "./rules-directory.ts";
import { createNestedAgentsMdExtension } from "./nested-agents-md.ts";
import { type AskUserHost, createAskUserExtension } from "./ask-user.ts";
import { createXmlwfDecisionExtension } from "./xmlwf-decision.ts";
import { autoCheckpointExtension } from "./auto-checkpoint.ts";
import { stripAvailableToolsExtension } from "./strip-available-tools.ts";
import { handoffExtension } from "./handoff.ts";
import { readDecisionModelsSettings } from "./decision-models-settings.ts";
import { SHELL_REVIEW_ROLE } from "./shell-review-decider.ts";
import { createSystemPromptExtension } from "./system-prompt-editor.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import type { AccessRulesReader } from "./access-rules-service.ts";
import type { SharedHostPolicy } from "../core/shared-host-policy.ts";
import { createSkillForkExtension } from "@gigamori/pi-skill-fork";
import { createBtwExtension } from "@gigamori/pi-btw";
import { createRemoveExtension, type LeaveSession } from "@gigamori/pi-remove";
import { answerDecisionRoles, createDecisionModelsExtension } from "@gigamori/pi-decision-models";
import { createShellTimeoutExtension } from "@gigamori/pi-shell-timeout";
import { createTaskflowExtension } from "@gigamori/pi-taskflow";
import {
  createPiClaudeAgentExtension,
  type ClaudeAgentSdkSource,
} from "@gigamori/pi-claude-agent-sdk";
import { createToolsYamlDispatcherExtension } from "@gigamori/pi-tools-yaml-dispatcher";
import { createToolLoopGuardExtension } from "@gigamori/pi-tool-loop-guard";
import { kanbanEnabled, kanbanExtension } from "./kanban.ts";
import { createStudioMcpExtension, resolveDeclaredChildrenMode } from "./mcp-host.ts";
import llamaExtension from "virtual:pi-coding-agent/llama-extension";
import { wrapLlamaExtension } from "./llama-host.ts";
import {
  createUsageLimitResumeExtension,
  type StartResume,
  type UsageLimitResumeOptions,
} from "./usage-limit-resume/index.ts";
import { resolveWorkspaceCwd } from "../workspace-cwd.ts";
import { getProjectTrust } from "../project-trust.ts";
import { CHILD_SESSION_MODEL_KEYS } from "../child-session-levels.ts";
import type { StudioWebToolsHandle } from "../web-tools-host.ts";
import type { CheckpointBridge } from "../checkpoint-manager.ts";

/**
 * `pi.claudeAgentSdk.webTools`, read on every call: by the provider at each gate and Web call
 * (getProviderSettings) and by subagent / skill-fork when they decide whether a child that
 * names WebSearch / WebFetch gets the provider (D9). Machine-scoped, so a workspace cannot
 * lift a global `off` / `confirm`; the cwd and trust the callers pass do not change it.
 */
export function readClaudeAgentSdkWebToolsMode(): "auto" | "confirm" | "off" {
  const value =
    platform()
      .config.getConfiguration("pi")
      .get<"auto" | "confirm" | "off">("claudeAgentSdk.webTools") ?? "auto";
  // A hand-edited value outside the enum takes the default, so settings.json is never consulted
  // and the provider and the child declaration read the same mode.
  return value === "confirm" || value === "off" ? value : "auto";
}

/**
 * All bundled npm package ids from the registration table (main-context set,
 * propagation design decision 8). Single source with the factory registrations:
 * `local:` inline extensions are excluded unless they declare an `npmId` — their
 * implementation may live in a bundled package (@gigamori/pi-model-prompts), and a
 * copy the user loaded from settings `packages` is the same extension, not a second
 * one. Those ids feed the parent autoload dedup (dedupeAutoloadedExtensions) and,
 * through tableIds below, the child catalog's inheritance exclusion.
 */
export function getBundledPackageIds(): Set<string> {
  return new Set(
    buildExtensionRegistrations({}).registrations.flatMap((r) =>
      r.id.startsWith("local:") ? (r.npmId ? [r.npmId] : []) : r.npmId ? [r.id, r.npmId] : [r.id],
    ),
  );
}

/** Path prefix the resource loader gives an upstream built-in extension: `builtin:<name>`. */
const BUILTIN_PATH_PREFIX = "builtin:";

/** The object form of `InlineExtension`, the only form a built-in extension can take. */
type BuiltinExtensionEntry = Exclude<InlineExtension, ExtensionFactory>;

/**
 * Wrap `factory` as the code of the upstream built-in extension `name`. `name` must be the
 * upstream built-in name: `-builtin:<name>` in settings.json `extensions`, `additionalExtensionPaths`
 * and `disabledBuiltinExtensions` then mean here what they mean in the pi CLI. `replaceable` (default true) lets an
 * extension that registers the same tool, command, or flag displace it, as in the CLI; pi leaves it
 * off for `llama.cpp`, so an extension that registers `/llama` does not take the provider away.
 */
export function createBuiltinExtensionEntry(
  name: string,
  factory: ExtensionFactory,
  options: { replaceable?: boolean } = {},
): BuiltinExtensionEntry {
  return { name, factory, builtin: true, replaceable: options.replaceable ?? true };
}

/**
 * Opens an MCP OAuth authorization URL in the user's browser. The URL comes from a server's OAuth
 * metadata, so only http and https are opened; any other scheme is reported instead. The sign-in
 * can go on without the browser, because the URL is also shown to the user.
 *
 * Work a browser page started (Power access) does not open it on the PC: it returns true, and the
 * page's user opens it from the link the sign-in shows. It reads `fromBrowser`, so the URL stays the
 * page's after the page has moved to another session. Not in Restricted access (`sharedHost`). A URL
 * the page could not make a link of (`openableExternalUrl`) is not opened either, and said so.
 */
function openExternalUrl(url: string, sharedHost: boolean): boolean {
  let protocol: string | undefined;
  try {
    protocol = new URL(url).protocol;
  } catch {
    protocol = undefined;
  }
  if (protocol !== "https:" && protocol !== "http:") {
    platform().ui.notify(
      "warning",
      `MCP sign-in: not opening a URL that is not http or https (${protocol ?? "not a valid URL"}).`,
    );
    return false;
  }
  if (!sharedHost && currentOrigin()?.fromBrowser) {
    if (openableExternalUrl(url) !== undefined) return true;
    platform().ui.notify(
      "warning",
      `MCP sign-in: no link for the sign-in URL: it is longer than ${MAX_EXTERNAL_URL_LENGTH} characters or not safe to open.`,
    );
    return false;
  }
  void platform().env.openExternal(url);
  return false;
}

/**
 * The upstream built-in extensions, appended after the plain factories in the main session's
 * `resourceLoaderOptions.extensionFactories`. Static: an entry is never left out to switch its
 * extension off. Whether one loads is decided by `getBuiltinExtensionLoaderOptions` and, for
 * `tool-search`, settings.json `extensions`, so a switched-off built-in is still named
 * `builtin:<name>`. Main session only: child sessions take their extensions from the registration
 * table, which holds no built-in entry.
 *
 * `mcp` is pi's MCP extension wrapped by mcp-host.ts. `llama.cpp` is pi's llama.cpp provider and
 * `/llama` command, resolved at build time (src/build/plugins.ts `llamaExtensionPlugin`) and wrapped
 * by llama-host.ts; it is not replaceable, as in pi. `codemode` is pi's `codemode` tool and
 * `tool-search` is pi's `tool_search` tool; both are registered inactive, so they run only once
 * `defaultTools` names them or an MCP server asks for them (`codemode` exposure, `deferred`
 * exposure). `mcp` and `codemode` follow a VS Code setting; `tool-search` and `llama.cpp` have none, and
 * `-builtin:tool-search` and `-builtin:llama.cpp` remove them. `codemode` takes the package's default options, so its mode
 * and inline budget come from the `codemode.*` settings, as in the pi CLI.
 * Each call builds new entries; the upstream factories are built and run only when the resource
 * loader calls the entry's factory. `sharedHost` is set for a Restricted access host, which holds
 * `pi.codemode.enabled` off.
 */
export function getBuiltinExtensionEntries(
  options: { sharedHost?: boolean } = {},
): BuiltinExtensionEntry[] {
  return [
    createBuiltinExtensionEntry(
      "mcp",
      createStudioMcpExtension(
        // Restricted access fixes `pi.codemode.enabled` off (SHARED_HOST_CONFIG), so the wrap's
        // "turn it on" notice for demoted MCP tools has nothing a member could act on.
        { context: "main", ...(options.sharedHost ? { codemodeHeldOff: true } : {}) },
        { openUrl: (url) => openExternalUrl(url, options.sharedHost === true) },
      ),
    ),
    createBuiltinExtensionEntry("codemode", (pi) => createCodemodeExtension()(pi)),
    createBuiltinExtensionEntry("tool-search", (pi) => createToolSearchExtension()(pi)),
    // Not replaceable, as in pi's builtInExtensions (extensions/index.ts): an extension that
    // registers `/llama` must not displace the provider with it.
    createBuiltinExtensionEntry("llama.cpp", wrapLlamaExtension(llamaExtension), {
      replaceable: false,
    }),
  ];
}

/** The `resourceLoaderOptions` fields that decide which built-in extensions the main session loads. */
export interface BuiltinExtensionLoaderOptions {
  /** Built-in extensions the loader must not load, by name; it honors this over everything else. */
  disabledBuiltinExtensions: string[] | undefined;
  /** `builtin:<name>` paths the loader loads even if settings.json `extensions` excludes them. */
  additionalExtensionPaths: string[] | undefined;
}

/**
 * The main session's built-in extension loader options. Both services construction sites in
 * chat-panel-provider.ts spread the result and nothing else decides the values, so one site cannot
 * load what the other withholds. `undefined` leaves a field out (the loader reads it as empty).
 *
 * `mcp` and `codemode` follow their VS Code setting (`pi.mcp.enabled`, `pi.codemode.enabled`; off
 * when unset), and inside pi-studio that setting overrides settings.json `extensions` in both
 * directions instead of being combined with it:
 * - on: the name goes to `additionalExtensionPaths`, which the loader loads even when
 *   `-builtin:<name>` or a `!` pattern excludes the built-in, as `-e builtin:<name>` does in the pi CLI.
 * - off: the name goes to `disabledBuiltinExtensions`, which the loader honors over settings.json
 *   (`+builtin:<name>`) and over `additionalExtensionPaths`.
 * The forced paths are always passed in this order whenever the setting is on, so the load order
 * does not depend on what settings.json says. settings.json is only read, so the pi CLI, which
 * reads nothing else, behaves as before. `tool-search` has no VS Code setting and is not named
 * here: settings.json decides it. Any further reason to force or withhold a built-in extension
 * belongs in this function, not in a second gate at a call site.
 */
export function getBuiltinExtensionLoaderOptions(): BuiltinExtensionLoaderOptions {
  const config = platform().config.getConfiguration("pi");
  const decided: ReadonlyArray<readonly [name: string, enabled: boolean]> = [
    ["mcp", config.get<boolean>("mcp.enabled") ?? false],
    ["codemode", config.get<boolean>("codemode.enabled") ?? false],
  ];
  const withheld = decided.filter(([, enabled]) => !enabled).map(([name]) => name);
  const forced = decided
    .filter(([, enabled]) => enabled)
    .map(([name]) => `${BUILTIN_PATH_PREFIX}${name}`);
  return {
    disabledBuiltinExtensions: withheld.length > 0 ? withheld : undefined,
    additionalExtensionPaths: forced.length > 0 ? forced : undefined,
  };
}

/**
 * Drop auto-discovered duplicates of bundled pi-extensions packages by NAME
 * IDENTITY (propagation design decision 8): the nearest package.json `name`
 * walking up from the auto-discovered extension path is matched against the
 * registration table's npm ids. Explicit factory copies use `<inline:N>` paths
 * and are always kept. Replaces the hand-maintained BUNDLED_PI_EXTENSION_DIRS
 * path-segment match, which (a) silently missed every bundled package after the
 * 2026-06-24 @gigamori scope rename until both path shapes were hand-added, and
 * (b) wrongly dropped user extensions that merely lived in a same-named
 * directory. Pass as `resourceLoaderOptions.extensionsOverride`.
 */
export function dedupeAutoloadedExtensions<
  T extends { extensions: Array<{ path?: string; resolvedPath?: string }> },
>(base: T): T {
  const bundledIds = getBundledPackageIds();
  const isAutoloadedBundledDup = (p: string): boolean => {
    if (!p || p.startsWith("<inline:")) return false; // explicit factory copy — keep
    // A built-in extension is not a file, so there is no package.json to walk up from: the
    // lookup would start at `builtin:<name>` as a relative path and end at the process cwd.
    if (p.startsWith(BUILTIN_PATH_PREFIX)) return false;
    const name = readNearestPackageName(p);
    return name !== undefined && bundledIds.has(name);
  };
  return {
    ...base,
    extensions: base.extensions.filter(
      (e) => !isAutoloadedBundledDup(e.resolvedPath ?? e.path ?? ""),
    ),
  };
}

// ---------------------------------------------------------------------------
// C4: llm-wiki preload seam
// ---------------------------------------------------------------------------

/**
 * Module-level builder for the preloaded llm-wiki factory. null = not yet loaded
 * or load failed. Takes the per-session exec timeout (ms) so the C5/C9 gates can
 * pass the `pi.llmWiki.execTimeoutMs` config value at push time. When the loaded
 * module predates the `createLlmWiki` factory export, falls back to its zero-arg
 * default (timeout still applied by llm-wiki's own default).
 */
let llmWikiFactoryBuilder: ((execTimeoutMs: number) => ExtensionFactory) | null = null;

/**
 * The version of llm-wiki's read-only form this host loads in a shared host: the value the module
 * exports as `LLM_WIKI_READ_ONLY_FORM`. A module without it, or with another value, is not loaded
 * there: an llm-wiki that predates the read-only form ignores the `readOnly` option and registers
 * its writing tools.
 */
export const LLM_WIKI_READ_ONLY_FORM = 1;

/** The `readOnly` option of llm-wiki's `createLlmWiki`. */
export interface LlmWikiReadOnly {
  isReadableRoot: (absolutePath: string) => boolean;
  taskflowStateDir?: string;
}

export interface LlmWikiBuilders {
  full: (execTimeoutMs: number) => ExtensionFactory;
  /** Undefined when the module does not state the read-only form this host knows. */
  readOnly?: (execTimeoutMs: number, readOnly: LlmWikiReadOnly) => ExtensionFactory;
}

/** The factory builders a loaded llm-wiki module offers. */
export function llmWikiBuildersOf(
  mod: Record<string, unknown>,
  agentDir: () => string,
): LlmWikiBuilders {
  const createLlmWiki = mod.createLlmWiki as
    | ((opts?: {
        execTimeoutMs?: number;
        agentDir?: string;
        readOnly?: LlmWikiReadOnly;
      }) => ExtensionFactory)
    | undefined;
  const full = createLlmWiki
    ? (execTimeoutMs: number) => createLlmWiki({ execTimeoutMs, agentDir: agentDir() })
    : () => mod.default as ExtensionFactory;
  if (
    typeof createLlmWiki !== "function" ||
    mod.LLM_WIKI_READ_ONLY_FORM !== LLM_WIKI_READ_ONLY_FORM
  ) {
    return { full };
  }
  return {
    full,
    readOnly: (execTimeoutMs, readOnly) =>
      createLlmWiki({
        execTimeoutMs,
        agentDir: agentDir(),
        readOnly: {
          isReadableRoot: readOnly.isReadableRoot,
          ...(readOnly.taskflowStateDir === undefined
            ? {}
            : { taskflowStateDir: readOnly.taskflowStateDir }),
        },
      }),
  };
}

/** The read-only builder of the preloaded module; null when not loaded or without the form. */
let llmWikiReadOnlyBuilder: LlmWikiBuilders["readOnly"] | null = null;
let llmWikiLoaded = false;

/**
 * What a shared host can load of llm-wiki after the preload: `read-only` (the module states the
 * read-only form this host knows), `no-read-only-form` (loaded, but it does not), `not-loaded`.
 */
export function llmWikiSharedForm(): "read-only" | "no-read-only-form" | "not-loaded" {
  if (!llmWikiLoaded) return "not-loaded";
  return llmWikiReadOnlyBuilder ? "read-only" : "no-read-only-form";
}

/** Stored promise from preloadLlmWikiFactory, awaited by resolveWebviewView before subagentTool build. */
let _llmWikiPreloadPromise: Promise<void> | undefined;

async function _checkUvAvailable(): Promise<void> {
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("uv", ["--version"], { shell: false });
    proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`uv exited ${code}`))));
    proc.on("error", reject);
  });
}

/**
 * Unconditionally preload the llm-wiki ESM factory from the physical copy at
 * dist/node_modules/@gigamori/pi-llm-wiki/. Called once in activate(); the stored promise
 * is awaited in resolveWebviewView() before subagentTool construction (S1 ordering).
 * Failure is fail-visible via a platform warning; cache stays null (gate skips push).
 */
export function preloadLlmWikiFactory(extensionPath: string): void {
  _llmWikiPreloadPromise = (async () => {
    try {
      const { pathToFileURL } = await import("node:url");
      const entryFsPath = path.join(
        extensionPath,
        "dist",
        "node_modules",
        "@gigamori/pi-llm-wiki",
        "dist",
        "index.js",
      );
      const mod = await import(pathToFileURL(entryFsPath).href);
      // Prefer the createLlmWiki factory (accepts { execTimeoutMs, agentDir }); fall
      // back to the zero-arg default export for modules built before it existed.
      //
      // agentDir MUST be injected here (llm-wiki-studio-bundle-design.md §v3, S9):
      // this module is physically vendored into dist/node_modules/@gigamori/pi-llm-wiki/,
      // where @earendil-works/pi-coding-agent is not resolvable, so llm-wiki's own
      // fallback (a lazy `await import()` of that package) would throw
      // ERR_MODULE_NOT_FOUND. Resolved once here — it does not vary per session/cwd,
      // pi-studio's own bundled getAgentDir() is the same instance the rest of the
      // extension uses.
      const builders = llmWikiBuildersOf(mod as Record<string, unknown>, getAgentDir);
      llmWikiFactoryBuilder = builders.full;
      llmWikiReadOnlyBuilder = builders.readOnly ?? null;
      llmWikiLoaded = true;
    } catch (e) {
      llmWikiFactoryBuilder = null;
      llmWikiReadOnlyBuilder = null;
      llmWikiLoaded = false;
      // Also log to the Extension Host console: the warning toast alone is easy to
      // miss, and a silent preload failure leaves llm-wiki dormant with no trace
      // (2026-07-13 incident: missing vendored `typebox` went unnoticed for days).
      console.error(
        `[pi-studio] llm-wiki factory preload FAILED: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
      );
      platform().ui.notify(
        "warning",
        `@gigamori/pi-llm-wiki: failed to load extension module: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    // C8: uv preflight — warn when feature is enabled but uv is absent.
    const config = platform().config.getConfiguration("pi");
    if (config.get<boolean>("llmWiki.enabled") ?? false) {
      try {
        await _checkUvAvailable();
      } catch {
        platform().ui.notify(
          "warning",
          "@gigamori/pi-llm-wiki: `uv` not found on PATH. llm-wiki requires uv to be installed " +
            "(https://docs.astral.sh/uv/). Install uv and reload to use this extension.",
        );
      }
    }
  })();
}

/** Return the stored preload promise (resolved immediately if preload was not started). */
export function awaitLlmWikiPreload(): Promise<void> {
  return _llmWikiPreloadPromise ?? Promise.resolve();
}

// ---------------------------------------------------------------------------
// Single extension registration table (propagation design decisions 6 + 8).
// One entry per bundled/inline extension; main construction, child-variant
// construction, child policy, and the autoload-dedup identity all derive from
// this table, so the three formerly hand-synced lists cannot drift again.
// ---------------------------------------------------------------------------

export type ExtensionBuildContext = "main" | "child";

/** Child policy (design §3.2): include = parity into dou2 children; excluded-host-bound = VS Code UI/webview-bound, or supplied to every child by child-session-core itself (shell-timeout); excluded-self = recursion guard, never a child factory; excluded-config = excluded by a user setting (row computes the policy from config at table build). */
export type ChildPolicy = "include" | "excluded-host-bound" | "excluded-self" | "excluded-config";

export interface ExtensionRegistration {
  /** npm package.json name, or "local:<name>" for pi-studio inline extensions. */
  id: string;
  /**
   * The npm package id that carries this row's implementation when a `local:` row is
   * backed by a bundled package: a copy of the package loaded from outside this table
   * (settings `packages`, or an entry the main session inherited) is the same extension
   * and must never load a second time next to the built-in row. Its id joins
   * getBundledPackageIds (parent autoload dedup) and tableIds (child catalog inheritance
   * exclusion). Omitted for rows without a package twin.
   */
  npmId?: string;
  /**
   * This row's slot in the forced-prompt pipeline, when a child's `extensions:`
   * declaration selects several of these rows together (env-preamble 1 → model-prompts 2
   * → workspace-sandbox 3). Copied onto the child catalog entry; child-session-core's
   * selectExtensions collapses duplicated ids and stabilizes the rows that carry a slot
   * into ascending order — in the slots they already occupy — so a reversed or
   * duplicated declaration cannot reverse or double the prompt contributions. Omitted =
   * no constraint.
   */
  pipelineOrder?: number;
  /** Build the factory for a context; undefined = toggle off or no variant for this context. */
  buildFactory: (ctx: ExtensionBuildContext) => ExtensionFactory | undefined;
  childPolicy: ChildPolicy;
  /**
   * Host-mandated into every child regardless of the `extensions:` declaration,
   * including an explicit `extensions: []` (dou2 decision 18, propagation design
   * §3.10). Only meaningful with childPolicy "include"; only takes effect when
   * buildFactory("child") actually returns a factory (a toggled-off/tiered-off
   * row is filtered before childEntries is built, so it is never forced back in).
   */
  childMandatory?: boolean;
}

export interface ExtensionRegistrationDeps {
  confirmFn?: (message: string, buttons: string[]) => Promise<string | null>;
  inputFn?: (message: string, placeholder?: string) => Promise<string | null>;
  selectFn?: (
    pickerId: string,
    title: string,
    items: { id: string; label: string; description?: string }[],
  ) => Promise<string | null>;
  maybeCreateAutoCheckpoint?: (
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
  ) => Promise<void>;
  /**
   * The Git Checkpoint bridge shellReview reads (outlook) and calls (ensure). Supplied by the host
   * next to `maybeCreateAutoCheckpoint`; only the main session's workspace-sandbox receives it.
   */
  checkpointBridge?: CheckpointBridge;
  extensionPath?: string;
  /** Extension globalStorage root. taskflow writes its generated skills here so
   * the VSIX's own `dist/` stays read-only (taskflow design D-14). */
  globalStoragePath?: string;
  /** Sink for taskflow's per-hook trace (script, ms, exit code, stdout kind,
   * timeout / spawn failure). Omitted → the adapter falls back to console, which
   * in the extension host only reaches the dev console (taskflow design D-15). */
  taskflowLog?: (level: "info" | "warn" | "error", message: string) => void;
  getCustomSystemPrompt?: (sessionId: string) => string | null;
  setSelectedProject?: (project: string, sessionId: string) => void;
  sessionCwd?: string;
  /**
   * Pre-resolved unified trust decision (read-once invariant, design §2): the
   * services-build entry point reads getProjectTrust ONCE and threads the value
   * here so Gate B/C and Gate A (the resolveProjectTrust closure) can never see
   * different trust.json states within one build. Omitted (child/legacy paths)
   * → falls back to reading the store at table-build time.
   */
  projectTrusted?: boolean;
  /**
   * The shellPath the bash tool will ACTUALLY resolve with — pi's
   * `SettingsManager.getShellPath()`, the same value `bash.ts` receives. Fed to
   * `local:shell-guard` and `local:workspace-sandbox` so they gate/describe the
   * shell that really runs, not the VS Code setting (the two can disagree; see
   * ShellGuardOptions.getEffectiveShellPath). Omitted → those rows fall back to
   * the VS Code setting, which is the prior behaviour.
   */
  getEffectiveShellPath?: () => string | undefined;
  /**
   * Host-validated child-session execution profiles, already parsed and already
   * reported on if invalid (chat-panel-provider owns the single notification).
   * Fed to skill-fork so a SKILL.md `effort:` declaration resolves to the same
   * model the subagent tool would pick. Omitted → skill-fork treats a declared
   * effort as inert and falls back to the parent model.
   */
  executionProfiles?: ExecutionProfiles;
  /** Host-validated stop wait, shared by main and child skill-fork factories. */
  stopGraceSeconds?: number;
  /** Host-validated deadline of one delegation (`pi.childSession.timeoutSeconds`), fed to skill-fork. */
  timeoutSeconds?: number;
  /**
   * Extensions the main session loads from outside this table (settings `packages`
   * and top-level local extensions, resolved with the same trust-aware settings as
   * the main loader), appended to `childEntries` so children inherit them. An entry
   * whose id equals ANY table row's id is dropped, whatever that row's child policy:
   * that keeps `excluded-self` and `excluded-config` rows out and a user copy of a
   * bundled package from loading twice. Read each time the child set is read, so a
   * plain /reload that re-resolves them reaches the next child of an open session.
   */
  getInheritedChildEntries?: () => ExtensionCatalogEntry[];
  /**
   * Main-session Web tools wiring of the claude-agent-sdk row (web-tools-host.ts): the handle of
   * this services build, which the main factory binds its prepare receiver to, and the gate
   * looked up by SessionManager, run at each agent start after the SDK's own handlers (so a
   * turn an extension starts is gated too, also for a session of an older generation).
   * Omitted (children, tests) → the main factory gets no handle and provides no Web tool.
   */
  webTools?: {
    handle: StudioWebToolsHandle;
    gateBySessionManager: (sessionManager: object | undefined) => void;
  };
  /**
   * The host's send path for `local:usage-limit-resume`: sends the resume prompt as a counted host
   * prompt (ChatCore.startUsageLimitResume). Omitted (children, tests) → the extension never arms.
   */
  startResume?: StartResume;
  /**
   * Where `local:usage-limit-resume` tells the host whether it will resume a session by itself
   * (ChatCore's session status dot). Omitted (children, tests) → nobody is told.
   */
  onResumeScheduledChange?: UsageLimitResumeOptions["onResumeScheduledChange"];
  /**
   * The host's form for `local:ask-user` (ChatCore.askUserViaWebView). Omitted (children, tests) →
   * the row builds no factory, so there is no ask_user tool.
   */
  askUser?: AskUserHost;
  /**
   * Where `local:worktree-binding` registers each main session so the other internal extensions can
   * read the session's tool working place by session id. Omitted (tests, children for now) → the
   * extension registers nothing.
   */
  worktreeBindings?: WorktreeBindingRegistry;
  /**
   * Reads the access rules in effect for every workspace root at each call (the host's
   * `AccessRulesService.effectiveRoots`). `local:workspace-sandbox` gets it in the main session and
   * in every child, since the child tables are built from these deps too. Omitted (tests) → the
   * sandbox gets none.
   */
  accessRules?: AccessRulesReader;
  /** Set only for the separate shared web-host process. */
  sharedHost?: SharedHostPolicy;
  /**
   * How `/remove` leaves the session it runs in (ChatCore.removeLeave). Omitted
   * (the web host, tests) → the extension's default, `ctx.newSession({ withSession })`.
   */
  removeLeave?: LeaveSession;
}

export interface BuiltExtensionRegistrations {
  /** Table rows in MAIN factory order (skill-fork first to intercept /skill:). */
  registrations: ExtensionRegistration[];
  /**
   * childPolicy==="include" rows with a live child factory (toggle-evaluated), then the
   * inherited entries that match no table row — the parity default set for dou2 children.
   */
  childEntries: ExtensionCatalogEntry[];
  /** `childEntries` recomputed with the inherited entries as they are when called. */
  readChildEntries: () => ExtensionCatalogEntry[];
}

export function buildExtensionRegistrations(
  deps: ExtensionRegistrationDeps,
): BuiltExtensionRegistrations {
  const config = platform().config.getConfiguration("pi");

  // Unified project-trust decision (design §2/§3): one synchronous value shared
  // by all three gate surfaces — skill-fork (Gate C), tools.yaml (Gate B). (The
  // project mcp.json is read by pi's MCP extension through ctx.isProjectTrusted(),
  // the session's own trust value, not through this table.) Prefer the value pre-resolved by the services-build entry point
  // (deps.projectTrusted — the same value feeds Gate A's resolveProjectTrust, so
  // the three surfaces cannot disagree within one build); fall back to reading
  // the store here for child/legacy callers. Re-evaluated on every table rebuild
  // (/reload / switchPrimaryRoot), so a granted trust applies uniformly.
  const projectTrusted =
    deps.projectTrusted ?? getProjectTrust(resolveWorkspaceCwd(deps.sessionCwd));

  // Include rows and table ids: FILLED after the table is built (below), but the
  // skill-fork factories capture readChildEntries now and call it at each fork, so
  // fork children get the same parity set without infinite recursion at
  // table-build time, and inherited entries re-resolved by a plain /reload.
  const includeEntries: ExtensionCatalogEntry[] = [];
  const tableIds = new Set<string>();
  const readChildEntries = (): ExtensionCatalogEntry[] => {
    const entries = [...includeEntries];
    for (const entry of deps.getInheritedChildEntries?.() ?? []) {
      if (tableIds.has(entry.id) || entries.some((e) => e.id === entry.id)) continue;
      entries.push({ id: entry.id, ...(entry.paths ? { paths: entry.paths } : {}) });
    }
    return entries;
  };
  const skillForkOptions = () => ({
    trustProjectSkills: projectTrusted,
    ...(deps.sharedHost ? { allowShell: false } : {}),
    childExtensionsProvider: async () => ({
      entries: readChildEntries(),
      defaultAll: true,
      readWebToolsMode: readClaudeAgentSdkWebToolsMode,
    }),
    executionProfiles: deps.executionProfiles,
    stopGraceSeconds: deps.stopGraceSeconds,
    timeoutSeconds: deps.timeoutSeconds,
  });

  // taskflow 0.2.0 runs the vendored CC hooks as `uv` subprocesses, so the
  // pi-studio settings that used to be callbacks now reach them two ways: as
  // spawn env, and as a model lookup for the two router agents. There is no
  // `taskflow.routerMode` any more — the CC plugin has no equivalent knob.
  const taskflowEnv = (): Record<string, string> => {
    const c = platform().config.getConfiguration("pi");
    // Both VS Code-settable keys are always passed, `full` included, so the
    // VS Code value wins over a same-named variable in the process environment.
    return {
      TASKFLOW_SWEEP_MAX: String(c.get<number>("taskflow.sweepMax") ?? 50),
      TASKFLOW_GUIDELINES_REMINDER:
        (c.get<string>("taskflow.reminderMode") ?? "full") === "manifest" ? "manifest" : "full",
      ...(deps.sharedHost
        ? { TASKFLOW_READONLY: "1", TASKFLOW_STATE_DIR: deps.sharedHost.taskflowStateDir }
        : {}),
    };
  };

  const shared = deps.sharedHost;
  const prepareHookView =
    shared &&
    ((cwd: string, includeProjectFiles: boolean) => {
      // The session-independent read roots: the view reads only the workspace's `_projects/`.
      const allowed = buildSharedReadRoots(shared).roots;
      const policy = sharedTaskflowReadPolicy(
        shared.dataDir,
        getAgentDir(),
        deps.accessRules?.() ?? [],
        (p) => isPathAllowed(p, cwd, allowed),
        sharedReadLayout(shared),
      );
      return prepareSharedTaskflowView(cwd, includeProjectFiles, shared.dataDir, policy);
    });

  // llm-wiki's read-only form in a shared host: a wiki root is searched only when it is a directory
  // every session of the host may read (the session-independent read roots, the access rules and
  // the closed directories), checked again on its real path.
  const llmWikiReadOnly: LlmWikiReadOnly | undefined = shared && {
    isReadableRoot: (absolutePath) => {
      const root = path.resolve(absolutePath);
      const allowed = buildSharedReadRoots(shared).roots;
      const policy = sharedTaskflowReadPolicy(
        shared.dataDir,
        getAgentDir(),
        deps.accessRules?.() ?? [],
        (p) => isPathAllowed(p, root, allowed),
        sharedReadLayout(shared),
      );
      return authorizedTaskflowPath(root, "directory", policy) !== undefined;
    },
    taskflowStateDir: shared.taskflowStateDir,
  };

  const TASKFLOW_ROUTER_AGENTS = ["taskflow:project-router", "taskflow:progress-router"];

  const taskflowAgentModel = (subagentType: string) => {
    if (!TASKFLOW_ROUTER_AGENTS.includes(subagentType)) return undefined;
    const c = platform().config.getConfiguration("pi");
    const provider = c.get<string>("taskflow.routerProvider") ?? "";
    const model = c.get<string>("taskflow.routerModel") ?? "";
    // Either half empty means "unset": fall through to the agent's own `model:`
    // frontmatter rather than handing the adapter a half-resolved pair.
    return provider && model ? { provider, model } : undefined;
  };

  const roleModeDefaultsPath = deps.extensionPath
    ? path.join(deps.extensionPath, "dist", "role-mode", "default-modes.yaml")
    : undefined;

  // rolldown inlines the package into extension.cjs, so import.meta.url cannot
  // locate vendor/ at runtime — the bundled path must be handed in (D-14).
  const taskflowVendorRoot = deps.extensionPath
    ? path.join(deps.extensionPath, "dist", "taskflow", "vendor", "taskflow")
    : undefined;

  const taskflowGeneratedDir = deps.globalStoragePath
    ? path.join(deps.globalStoragePath, "taskflow", "skills")
    : undefined;

  // The pi-studio-env skill needs the bundled script and a writable place for its SKILL.md;
  // without both it is not offered.
  const envSkillPaths =
    deps.extensionPath && deps.globalStoragePath
      ? {
          scriptPath: path.join(
            deps.extensionPath,
            "dist",
            "skills",
            "pi-studio-env",
            "pi-studio-env.mjs",
          ),
          rootDir: path.join(deps.globalStoragePath, "pi-studio-env", "skills"),
        }
      : undefined;

  const registrations: ExtensionRegistration[] = [
    // Skill fork must be first to intercept /skill: before other extensions.
    {
      id: "@gigamori/pi-skill-fork",
      childPolicy: "include",
      buildFactory: () =>
        ((config.get<boolean>("skillFork.enabled") ?? false) &&
          createSkillForkExtension(skillForkOptions())) ||
        undefined,
    },
    // system-prompt-editor runs immediately after skill-fork, first among
    // systemPrompt-contributing extensions: its FULL REPLACE semantics stand for
    // "base substitution", not a mid-pipeline discard of downstream
    // contributions (project-notes/specs/systemprompt-pipeline-order.md).
    {
      id: "local:system-prompt-editor",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" &&
        (config.get<boolean>("experimental.systemPromptEditor") ?? false) &&
        deps.getCustomSystemPrompt
          ? createSystemPromptExtension(deps.getCustomSystemPrompt)
          : undefined,
    },
    // strip-available-tools runs directly after system-prompt-editor so its regex
    // operates on the base/custom prompt before append-style contributions mix in.
    {
      id: "local:strip-available-tools",
      childPolicy: "include",
      buildFactory: () =>
        (config.get<boolean>("experimental.stripAvailableTools") ?? false)
          ? stripAvailableToolsExtension
          : undefined,
    },
    // worktree-binding is the first internal extension with a `tool_call` handler, ahead of
    // shell-guard and everything after it: the later handlers see the arguments it rewrites.
    // Mandatory so a child's `extensions:` declaration cannot drop it, and a btw child (which
    // loads only the mandatory rows) gets it. A child takes its parent's binding from
    // `deps.worktreeBindings`; one built without it stops (the parent cannot be found).
    {
      id: "local:worktree-binding",
      childPolicy: "include",
      childMandatory: true,
      buildFactory: (ctx) =>
        deps.sharedHost
          ? undefined
          : createWorktreeBindingExtension({ context: ctx, registry: deps.worktreeBindings }),
    },
    // shell-guard runs BEFORE workspace-sandbox (2026-08-07_sandbox-msys-path-dialect.md
    // R-L1): when it blocks a non-MSYS bash call, shellReview's review (the LLM judge call or the
    // decider request, workspace-sandbox's own tool_call handler) never runs — no wasted
    // cost/latency on a command that is already going to be blocked. No config
    // toggle (decision 2026-08-07: always on) — buildFactory always returns the
    // factory; shellGuardExtension itself no-ops off win32 and when the resolved
    // shell is already MSYS-family.
    {
      id: "local:shell-guard",
      childPolicy: "include",
      // Mandatory (decision 18), same rationale as workspace-sandbox below: a
      // declared `extensions:` subset — or an explicit `extensions: []` — must
      // not silently drop this guard.
      childMandatory: true,
      buildFactory: () =>
        createShellGuardExtension({ getEffectiveShellPath: deps.getEffectiveShellPath }),
    },
    // nested-agents-md blocks edit / write / bash / powershell calls while an AGENTS.md below the
    // session cwd is unread. After worktree-binding, so it judges the rewritten paths and the
    // shell preamble; before workspace-sandbox, so a call it blocks never reaches the shellReview
    // engine (pi stops at the first block). Not mandatory: an off-by-default aid, not a guard, so a
    // child's `extensions:` declaration may drop it and a btw child does not get it.
    {
      id: "local:nested-agents-md",
      childPolicy: "include",
      buildFactory: () =>
        (config.get<boolean>("nestedAgentsMd.enabled") ?? false)
          ? createNestedAgentsMdExtension({ worktreeBindings: deps.worktreeBindings })
          : undefined,
    },
    // env-preamble must come after system-prompt-editor: the editor replaces the whole prompt,
    // so an earlier position would lose the default body. Always on; the user's own
    // <pi-studio-env> block decides what it contributes (see env-preamble.ts).
    {
      id: "local:env-preamble",
      childPolicy: "include",
      childMandatory: true,
      // Forced-prompt pipeline slot 1 of 3 (see ExtensionRegistration.pipelineOrder).
      pipelineOrder: 1,
      buildFactory: () =>
        createEnvPreambleExtension({
          getEffectiveShellPath: deps.getEffectiveShellPath,
          skill: envSkillPaths,
        }),
    },
    // model-prompts appends the files of <agentDir>/model-prompts/ (and, in a trusted project,
    // <cwd>/.pi/model-prompts/) whose provider/model globs match the session's model. The
    // implementation lives in the bundled @gigamori/pi-model-prompts package (npmId below keeps
    // a user-loaded copy of it from loading a second time); this row enables the package's
    // project exploration, which the package itself runs only when ctx.isProjectTrusted() is
    // true. After system-prompt-editor, so a custom prompt does not drop it, and after
    // env-preamble, so its text never reaches the <pi-studio-env> detection; before the
    // contributions that change per turn (taskflow, role-mode), since it changes only with the
    // model. Mandatory like env-preamble: a child gets the files for its own model whatever its
    // `extensions:` says (project-notes/specs/model-prompts.md).
    {
      id: "local:model-prompts",
      npmId: "@gigamori/pi-model-prompts",
      childPolicy: "include",
      childMandatory: true,
      // Forced-prompt pipeline slot 2 of 3 (see ExtensionRegistration.pipelineOrder).
      pipelineOrder: 2,
      buildFactory: () => createModelPromptsExtension({ exploreProject: true }),
    },
    {
      id: "local:workspace-sandbox",
      childPolicy: "include",
      // Mandatory (decision 18): a declared `extensions:` subset — or an
      // explicit `extensions: []` — must not silently drop this guard.
      childMandatory: true,
      // Forced-prompt pipeline slot 3 of 3 (see ExtensionRegistration.pipelineOrder).
      pipelineOrder: 3,
      buildFactory: (ctx) =>
        (config.get<boolean>("workspaceSandbox.enabled") ?? false)
          ? createWorkspaceSandboxExtension({
              getEffectiveShellPath: deps.getEffectiveShellPath,
              worktreeBindings: deps.worktreeBindings,
              // Main and child alike: the reader returns what the host holds at each call.
              accessRules: deps.accessRules,
              sharedHost: deps.sharedHost,
              // Main session only, like local:auto-checkpoint: a child has no checkpoint handler.
              // Whether Git Checkpoint is on is read live by the bridge, not decided here.
              checkpoint: ctx === "main" ? deps.checkpointBridge : undefined,
            })
          : undefined,
    },
    {
      id: "local:permission-gate",
      childPolicy: "include",
      // Subagent-safe: gates UI on ctx.hasUI and falls back to a vscode modal
      // (no injected callback), so a child's dangerous bash still gets a confirm. (B4)
      // Mandatory (decision 18), same rationale as workspace-sandbox above.
      childMandatory: true,
      // Non-LLM tier for bash danger detection. permission-gate's regex set
      // (isRecursiveRm + sudo/chmod-777) and shellReview's judgment (either engine) are two
      // implementations of the SAME concern, so exactly one runs: shellReview
      // supersedes the regex tier whenever it is actually active. Keeping both
      // on would re-raise the modal shellReview was built to stop raising (a
      // plain `rm -rf node_modules` is recoverable and must not prompt), while
      // dropping permission-gate outright would leave users who never enable
      // shellReview with no bash gate at all.
      //
      // "shellReview is active" needs the parent toggle too: shellReview is a
      // sub-feature of workspace-sandbox and never runs when the sandbox
      // itself is off. The `?? false` defaults must stay in sync
      // with workspace-sandbox.ts / shell-review.ts's own reads of the same keys.
      //
      // Written as direct config.get<boolean>("key") ?? literal calls rather
      // than via a shared variable-key helper: config-defaults.test.ts scans
      // this source for that exact shape to prove every manifest key's code-side
      // fallback matches its package.json default. Routing these through a
      // helper hides them from that scan (permissionGate.enabled then reads as
      // "never read" and the A4 coverage check fails).
      //
      // A tiered-off row returns undefined here, so it is filtered before
      // childEntries is built and childMandatory above cannot force it back
      // into a child (see the collection loop below, and the
      // registration-table test that pins this).
      buildFactory: () => {
        const shellReviewActive =
          (config.get<boolean>("workspaceSandbox.enabled") ?? false) &&
          (config.get<boolean>("workspaceSandbox.shellReview") ?? false);
        return (config.get<boolean>("permissionGate.enabled") ?? false) && !shellReviewActive
          ? permissionGateExtension
          : undefined;
      },
    },
    {
      id: "local:protected-paths",
      childPolicy: "include",
      // Mandatory (decision 18), same rationale as workspace-sandbox above.
      childMandatory: true,
      buildFactory: () =>
        (config.get<boolean>("protectedPaths.enabled") ?? false)
          ? protectedPathsExtension
          : undefined,
    },
    {
      id: "local:rules-directory",
      childPolicy: "include",
      // Children get the tool trigger too: every child runner takes its services
      // with a lease, so the captured pi it sends through is bound to that child.
      buildFactory: () =>
        (config.get<boolean>("rulesDirectory.enabled") ?? false)
          ? createRulesDirectoryExtension({
              supportClaudeRules: config.get<boolean>("rulesDirectory.supportClaudeRules") ?? false,
              toolTrigger: true,
              worktreeBindings: deps.worktreeBindings,
            })
          : undefined,
    },
    // line-endings converts the `content` of a `write` over an existing file to that file's line
    // endings and announces a CRLF or mixed file that a read, edit or write touched. Always on, no
    // setting, and built in a shared host too. After worktree-binding, so it reads the rewritten
    // `input.path`, and after the guards, so a call they block never reaches it. Mandatory like
    // env-preamble (which carried the line endings fact before): a child gets it whatever its
    // `extensions:` says. Children send through a captured pi bound to them by a lease, like
    // rules-directory.
    {
      id: "local:line-endings",
      childPolicy: "include",
      childMandatory: true,
      buildFactory: () => createLineEndingsExtension(),
    },
    {
      id: "@gigamori/pi-todolist",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) => {
        if (ctx !== "main" || !(config.get<boolean>("todolist.enabled") ?? false)) return undefined;
        // Save adapter: host save dialog + fs write (preserves prior workspace-rooted default path).
        const onSaveTodolist: SaveFn = async (sc) => {
          const workspaceRoot = platform().workspace.folders()[0]?.fsPath;
          const defaultPath = workspaceRoot
            ? path.join(workspaceRoot, sc.defaultFilename)
            : sc.defaultFilename;
          const target = await platform().ui.showSaveDialog({
            defaultPath,
            filters: { Markdown: ["md"] },
            saveLabel: "Save todolist",
          });
          if (!target) return { saved: false };
          try {
            await fs.promises.writeFile(target, sc.markdown, "utf-8");
            platform().ui.notify("info", `Todolist saved to ${target}`);
            return { saved: true, path: target };
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            platform().ui.notify("error", `Failed to save todolist: ${msg}`);
            return { saved: false };
          }
        };
        return createTodolistExtension({
          ui: { inputFn: deps.inputFn, selectFn: deps.selectFn, confirmFn: deps.confirmFn },
          onSave: onSaveTodolist,
        });
      },
    },
    {
      // Cross-cutting backstop (task 2026-07-13_llm-wiki-ingest-subagent-hang):
      // aborts a session whose agent calls the same nonexistent tool name 3
      // times in a row instead of retrying forever. Always on, no config
      // toggle. On a stop it logs (console.warn), appends a
      // "tool-loop-guard-abort" message and calls ctx.abort(). Reaches
      // children through childPolicy "include" but is not childMandatory, so a
      // child that declares `extensions:` gets it only if the list names this id.
      id: "@gigamori/pi-tool-loop-guard",
      childPolicy: "include",
      buildFactory: () => createToolLoopGuardExtension(),
    },
    {
      id: "@gigamori/pi-btw",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) => {
        if (ctx !== "main" || !(config.get<boolean>("btw.enabled") ?? false)) return undefined;
        // btw reuses role-mode's default-modes.yaml for explicit `mode:`/`role:` slugs,
        // so it needs the same bundled-asset path (import.meta.url can't locate it in
        // the rolldown bundle). Falls back to plain Q&A if the path is unavailable.
        // The side session keeps only the mandatory rows (guards) of the child set.
        return createBtwExtension({
          defaultsPath: roleModeDefaultsPath,
          childExtensions: async () => ({ entries: readChildEntries(), defaultAll: true }),
        });
      },
    },
    {
      // The command leaves the main session it ran from and deletes it, so children never get it.
      id: "@gigamori/pi-remove",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" && (config.get<boolean>("remove.enabled") ?? false)
          ? createRemoveExtension({ leaveSession: deps.removeLeave })
          : undefined,
    },
    {
      // Bounds the main session's bash and PowerShell calls while pi.shellTimeout.enabled is on.
      // Children never take this row: child-session-core adds its own shell-timeout to every child it
      // creates, whatever the setting says, so a table copy would only run the same handler twice.
      id: "@gigamori/pi-shell-timeout",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" && (config.get<boolean>("shellTimeout.enabled") ?? false)
          ? createShellTimeoutExtension({
              enabled: true,
              seconds: config.get<number>("shellTimeout.seconds") ?? 600,
              log: (message) => platform().ui.notify("warning", message),
            })
          : undefined,
    },
    {
      // Registers the decision servers of the deprecated pi.decisionModels.servers as classifier
      // providers (one models.json declares is left out: pi registers it itself) and
      // offers the decision_model codemode tool. Always on: with no server listed it registers
      // no provider, but the tool is still registered. The configuration is the VS Code
      // settings, so it reads no config.json and has no /decision-models command (the settings
      // panel binds the uses). It answers for the uses
      // pi-studio defines itself (Shell Review's decider), so the decision_model tool knows which
      // APIs each accepts. Children get it too, so a child's Shell Review finds the same
      // providers; a child registers them again at its own session_start.
      id: "@gigamori/pi-decision-models",
      childPolicy: "include",
      buildFactory: () => {
        const decisionModels = createDecisionModelsExtension({
          config: readDecisionModelsSettings,
          command: false,
        });
        return (pi) => {
          answerDecisionRoles(pi, [SHELL_REVIEW_ROLE]);
          decisionModels(pi);
        };
      },
    },
    {
      id: "@gigamori/pi-taskflow",
      childPolicy: "include",
      buildFactory: (ctx) => {
        if (!(config.get<boolean>("taskflow.enabled") ?? false)) return undefined;
        // Without the bundled vendor path the adapter cannot spawn a single hook,
        // so an unresolvable extensionPath disables the row outright.
        if (!taskflowVendorRoot) return undefined;
        if (ctx === "main") {
          // includeEntries is filled AFTER this table is built, so the parity set is
          // read when the extension is instantiated, not when the row is built —
          // the same deferral skill-fork gets from calling readChildEntries.
          // Handing it to the Agent tool makes its children load the same set the
          // subagent/skill-fork children get, taskflow's own child-ledger row
          // included (D-13); that row returns early, so there is no recursion.
          const main: ExtensionFactory = (pi) =>
            createTaskflowExtension({
              vendorRoot: taskflowVendorRoot,
              generatedDir: taskflowGeneratedDir,
              env: taskflowEnv(),
              prepareHookView,
              agentModel: taskflowAgentModel,
              onProjectResolved: deps.setSelectedProject,
              childExtensionFactories: includeEntries.flatMap((e) =>
                e.factory ? [e.factory] : [],
              ),
              log: deps.taskflowLog,
            })(pi);
          return main;
        }
        // Child variant (D-13): the ledger rows, the notes scan gate's PreToolUse row
        // (CC runs plugin PreToolUse hooks on subagent calls too), and the before_agent_start
        // child_context.py row, which injects the index and rules of a project the child's
        // prompt names with pj: (an Agent tool child gets none) — no tools, no skills, no UI
        // seams.
        return createTaskflowExtension({
          vendorRoot: taskflowVendorRoot,
          env: taskflowEnv(),
          prepareHookView,
          mode: "child-ledger",
          log: deps.taskflowLog,
        });
      },
    },
    // role-mode runs last among systemPrompt-contributing extensions (recency
    // slot, directly after taskflow): it has no deterministic backstop and its
    // "Mode > User > Role" precedence declaration depends entirely on prompt
    // position for adherence.
    {
      id: "@gigamori/pi-role-mode",
      childPolicy: "include",
      buildFactory: () =>
        (config.get<boolean>("roleMode.enabled") ?? false) && roleModeDefaultsPath
          ? createRoleModeExtension({ defaultsPath: roleModeDefaultsPath })
          : undefined,
    },
    {
      // Children get the provider too (D4: every child by default, not declaration-only as in
      // the CLI), so a child on a pi-claude-agent-sdk model gets the Web tools through
      // child-session-core's prepare on its services' event bus.
      id: "@gigamori/pi-claude-agent-sdk",
      childPolicy: "include",
      buildFactory: (ctx) => {
        if (!(config.get<boolean>("claudeAgentSdk.enabled") ?? false)) return undefined;
        // The SDK's place when this host registered one: the provider then loads the SDK from it,
        // and loads without the SDK. With none (the separate web host, the pi CLI), it imports the
        // SDK itself.
        const sdkSource = claudeAgentSdkSource();
        const common = {
          ...(sdkSource ? { claudeAgentSdk: sdkSource } : {}),
          // D6: surface provider failures (claude binary missing / auth) as a VS Code warning so
          // the user can fix them manually. The package is host-neutral and never imports vscode.
          onProviderError: ({ message }: { message: string }) => {
            platform().ui.notify("warning", `pi-claude-agent-sdk: ${message}`);
          },
          // Read on every provider call, so a change applies without /reload. The VS Code
          // settings take precedence over the matching keys in Pi's settings.json.
          getProviderSettings: () => {
            const c = platform().config.getConfiguration("pi");
            return {
              entrypoint: c.get<string>("claudeAgentSdk.entrypoint") ?? "my-ps10",
              residentSession: c.get<"on" | "off">("claudeAgentSdk.residentSession") ?? "on",
              promptCacheTtl:
                c.get<"auto" | "1h" | "5m">("claudeAgentSdk.promptCacheTtl") ?? "auto",
              settingSources:
                c.get<("user" | "project" | "local")[]>("claudeAgentSdk.settingSources") ?? [],
              strictMcpConfig: c.get<boolean>("claudeAgentSdk.strictMcpConfig") ?? true,
              webTools: readClaudeAgentSdkWebToolsMode(),
            };
          },
        };
        // A child factory takes the prepare on its services' pi.events and never gets the
        // main handle: binding it there would hand the main sessions' prepares to a child.
        if (ctx === "child")
          return createPiClaudeAgentExtension({ ...common, receivePrepareOnEvents: true });
        const webTools = deps.webTools;
        const sdk = createPiClaudeAgentExtension({
          ...common,
          ...(webTools ? { webToolsPrepareHandle: webTools.handle } : {}),
        });
        if (!webTools) return sdk;
        return (pi) => {
          sdk(pi);
          pi.on("before_agent_start", (_event, extCtx) => {
            webTools.gateBySessionManager(extCtx.sessionManager);
            return undefined;
          });
        };
      },
    },
    {
      id: "local:kanban",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" && kanbanEnabled(config) ? kanbanExtension : undefined,
    },
    {
      id: "local:handoff",
      childPolicy: "include",
      buildFactory: () =>
        (config.get<boolean>("handoff.enabled") ?? true) ? handoffExtension : undefined,
    },
    {
      id: "@gigamori/pi-tools-yaml-dispatcher",
      childPolicy: "include",
      // User-defined tools (tools.yaml). Default off (native-pi parity: the pi
      // CLI has no tools.yaml mechanism, so loading these would change the
      // tool set / system prompt relative to it). When off, no user-defined
      // tools load regardless of tools.yaml presence. Individual entries are
      // toggled via the /tools panel (writes `enabled:` into the yaml).
      //
      // h S3: resolve against the session cwd (= primary workspace root) rather
      // than the Extension Host's process.cwd(), which never points at the
      // workspace (see project-notes/investigations/exthost-cwd-baseline.md).
      // GLOBAL-scope <agentDir>/tools.yaml always loads (agentDir defaults to
      // ~/.pi/agent, follows PI_CODING_AGENT_DIR); the PROJECT-scope
      // <cwd>/.pi/tools.yaml is gated by the unified project-trust decision
      // (Gate B): untrusted → project file skipped, resolution falls through to
      // global (project-trust-gate-design.md §3).
      buildFactory: () =>
        (config.get<boolean>("userDefinedTools.enabled") ?? false)
          ? createToolsYamlDispatcherExtension({
              cwd: resolveWorkspaceCwd(deps.sessionCwd),
              trustProjectScope: projectTrusted,
            })
          : undefined,
    },
    {
      id: "local:auto-checkpoint",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" &&
        (config.get<boolean>("gitCheckpoint.enabled") ?? false) &&
        deps.maybeCreateAutoCheckpoint
          ? autoCheckpointExtension(deps.maybeCreateAutoCheckpoint)
          : undefined,
    },
    {
      // The ask_user tool (specs/ask-user-tool.md). Main session only: its form is the host's.
      // On with pi.askUser.enabled, and always with pi.taskflow.enabled, whose skills ask for
      // approval. Once registered it stays active: narrowing it to skill runs with setActiveTools
      // would change the tool set, which misses the prompt cache twice per run.
      id: "local:ask-user",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" &&
        ((config.get<boolean>("askUser.enabled") ?? false) ||
          (config.get<boolean>("taskflow.enabled") ?? false)) &&
        deps.askUser
          ? createAskUserExtension(deps.askUser)
          : undefined,
    },
    {
      id: "local:xmlwf-decision",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) => (ctx === "main" ? createXmlwfDecisionExtension() : undefined),
    },
    {
      id: "@gigamori/pi-llm-wiki",
      childPolicy: "include",
      // C5 main / C9 child gate (llmWiki.enabled, default false — no ?? true).
      // Manifest default (15000) must match llm-wiki's DEFAULT_EXEC_TIMEOUT_MS (T6 match).
      // A shared host loads only the read-only form, and nothing when the module lacks it.
      buildFactory: () => {
        if (!(config.get<boolean>("llmWiki.enabled") ?? false)) return undefined;
        const execTimeoutMs = config.get<number>("llmWiki.execTimeoutMs") ?? 15000;
        if (llmWikiReadOnly) {
          return llmWikiReadOnlyBuilder
            ? llmWikiReadOnlyBuilder(execTimeoutMs, llmWikiReadOnly)
            : undefined;
        }
        return llmWikiFactoryBuilder ? llmWikiFactoryBuilder(execTimeoutMs) : undefined;
      },
    },
    {
      // Child sessions' MCP: pi's MCP extension (mcp-host.ts), loaded into children (subagent,
      // skill-fork, taskflow) through this row. The main session loads the same extension as the
      // built-in entry `mcp` (getBuiltinExtensionEntries), so this row has no main factory. The id
      // is the old @gigamori/pi-mcp package's, kept so a user copy of that package in settings
      // `packages` is still dropped by the autoload dedup (getBundledPackageIds).
      // Default off (spawns the commands in mcp.json; the project <cwd>/.pi/mcp.json is read only
      // in a trusted workspace, through ctx.isProjectTrusted()). The child policy follows
      // pi.mcp.enableInChildSessions. pi.childSession.mcp.declaredChildren decides what a
      // tool-declaring child gets; its value is baked into the child factory here. All three keys
      // are in EXTENSION_TOGGLE_KEYS, so a change applies on /reload to children created afterwards.
      id: "@gigamori/pi-mcp",
      childPolicy:
        (config.get<boolean>("mcp.enableInChildSessions") ?? false) ? "include" : "excluded-config",
      buildFactory: (ctx) =>
        ctx === "child" && (config.get<boolean>("mcp.enabled") ?? false)
          ? createStudioMcpExtension(
              {
                context: "child",
                declaredChildren: resolveDeclaredChildrenMode(
                  config.get<string>("childSession.mcp.declaredChildren") ?? "exclude",
                ),
              },
              { openUrl: (url) => openExternalUrl(url, deps.sharedHost !== undefined) },
            )
          : undefined,
    },
    {
      // Identity-only row: the subagent tool is built separately
      // (createSubagentTool, never an extension factory here), but its npm id
      // must participate in the autoload dedup, and its child policy is the
      // decision-7 recursion guard (a fresh-loaded subagent extension would
      // reset depth to 0 and bypass depthLimit).
      id: "@gigamori/pi-subagent",
      childPolicy: "excluded-self",
      buildFactory: () => undefined,
    },
    {
      // Last row: its before_agent_start re-attaches the forced system prompt of the run that hit
      // the usage limit, so it has to run after every row that returns a system prompt. Always
      // built for main, but not in a shared host (Restricted access): a resume sends to the session
      // with no member's operation behind it. The toggles are read at each decision, and without
      // startResume (no host send path) it never arms.
      id: "local:usage-limit-resume",
      childPolicy: "excluded-host-bound",
      buildFactory: (ctx) =>
        ctx === "main" && !deps.sharedHost
          ? createUsageLimitResumeExtension({
              getToggles: () => {
                const c = platform().config.getConfiguration("pi");
                return {
                  fiveHour: c.get<boolean>("usageLimitResume.fiveHour") ?? false,
                  weeklyOrLonger: c.get<boolean>("usageLimitResume.weeklyOrLonger") ?? false,
                };
              },
              startResume: deps.startResume,
              onResumeScheduledChange: deps.onResumeScheduledChange,
            })
          : undefined,
    },
  ];

  for (const r of registrations) {
    if (r.childPolicy !== "include") continue;
    const factory = r.buildFactory("child");
    if (!factory) continue; // toggle off, or no child variant — never force a dead row back in
    includeEntries.push({
      id: r.id,
      factory: { name: r.id, factory },
      ...(r.childMandatory ? { mandatory: true } : {}),
      ...(r.pipelineOrder !== undefined ? { pipelineOrder: r.pipelineOrder } : {}),
    });
  }
  for (const r of registrations) {
    tableIds.add(r.id);
    if (r.npmId) tableIds.add(r.npmId);
  }

  return { registrations, childEntries: readChildEntries(), readChildEntries };
}

/**
 * MAIN session factory list: the registration table evaluated for ctx="main"
 * (toggle-off rows drop out via buildFactory returning undefined). Positional
 * signature kept for the existing call sites. Each factory records the providers it
 * registers in the bundled registration ledger (bundled-providers.ts), which the host
 * runtime's registration gate consults.
 */
export function getEnabledExtensionFactories(
  confirmFn?: ExtensionRegistrationDeps["confirmFn"],
  inputFn?: ExtensionRegistrationDeps["inputFn"],
  selectFn?: ExtensionRegistrationDeps["selectFn"],
  maybeCreateAutoCheckpoint?: ExtensionRegistrationDeps["maybeCreateAutoCheckpoint"],
  extensionPath?: string,
  globalStoragePath?: string,
  getCustomSystemPrompt?: (sessionId: string) => string | null,
  setSelectedProject?: (project: string, sessionId: string) => void,
  sessionCwd?: string,
  projectTrusted?: boolean,
  getEffectiveShellPath?: ExtensionRegistrationDeps["getEffectiveShellPath"],
  executionProfiles?: ExecutionProfiles,
  taskflowLog?: ExtensionRegistrationDeps["taskflowLog"],
  stopGraceSeconds?: number,
  getInheritedChildEntries?: () => ExtensionCatalogEntry[],
  webTools?: ExtensionRegistrationDeps["webTools"],
  startResume?: ExtensionRegistrationDeps["startResume"],
  onResumeScheduledChange?: ExtensionRegistrationDeps["onResumeScheduledChange"],
  askUser?: ExtensionRegistrationDeps["askUser"],
  worktreeBindings?: ExtensionRegistrationDeps["worktreeBindings"],
  checkpointBridge?: ExtensionRegistrationDeps["checkpointBridge"],
  removeLeave?: ExtensionRegistrationDeps["removeLeave"],
  timeoutSeconds?: number,
  accessRules?: ExtensionRegistrationDeps["accessRules"],
  sharedHost?: SharedHostPolicy,
): ExtensionFactory[] {
  const { registrations } = buildExtensionRegistrations({
    confirmFn,
    inputFn,
    selectFn,
    maybeCreateAutoCheckpoint,
    extensionPath,
    globalStoragePath,
    getCustomSystemPrompt,
    setSelectedProject,
    sessionCwd,
    projectTrusted,
    getEffectiveShellPath,
    executionProfiles,
    taskflowLog,
    stopGraceSeconds,
    getInheritedChildEntries,
    webTools,
    startResume,
    onResumeScheduledChange,
    askUser,
    worktreeBindings,
    checkpointBridge,
    removeLeave,
    timeoutSeconds,
    accessRules,
    sharedHost,
  });
  return registrations
    .map((r) => r.buildFactory("main"))
    .filter((f): f is ExtensionFactory => f !== undefined)
    .map(recordBundledProviders);
}

/**
 * Gives the pi-claude-agent-sdk provider a new source for the Claude Agent SDK, so that it drops the
 * SDK it loaded and asks the source at its next request. The provider keeps a loaded SDK until
 * `createPiClaudeAgentExtension` is called with another source (its README, "Loading the SDK from a
 * host"); the call sets only that, and the factory it returns is not used.
 */
export function handOverClaudeAgentSdkSource(source: ClaudeAgentSdkSource): void {
  createPiClaudeAgentExtension({ claudeAgentSdk: source });
}

/**
 * Config keys (under "pi") that gate the MAIN extension factory list above,
 * enumerated from getEnabledExtensionFactories' `config.get(...)` calls. Used by
 * reload diff-detection to decide whether to rebuild the session's services so a changed
 * toggle (e.g. todolist.enabled) takes effect on /reload (todolist-toggle Method B).
 */
export const EXTENSION_TOGGLE_KEYS = [
  "skillFork.enabled",
  // Unified project-trust gate: a changed gate toggle must rebuild services so
  // all three gate surfaces (Gate A/B/C) re-read getProjectTrust on /reload.
  "projectTrust.requireExplicitTrust",
  "workspaceSandbox.enabled",
  // Not a boolean toggle and doesn't gate inclusion (local:shell-guard has no
  // toggle — always included, decision 2026-08-07) — but its value IS baked
  // into the factory at build time (the block/warn policy snapshot in
  // shell-guard.ts, same F4-style hoisting as workspace-sandbox's shellFacts).
  // Without diff-detection here, a value-only change would never apply on
  // /reload (same rationale as llmWiki.execTimeoutMs below).
  "shellGuard.nonGitBash",
  // Same class as shellGuard.nonGitBash and llmWiki.execTimeoutMs above: not
  // toggles, but baked into workspace-sandbox's factory snapshot, so a
  // value-only change never applied on /reload
  // (2026-08-08_extension-toggle-keys-stale-sandbox-config.md). These are the
  // complete set of `config.get` sites in workspaceSandboxBody; the review's
  // engine (shellReviewEngine) and each engine's settings (shellReviewProvider/shellReviewModel,
  // shellReviewDecider*) are read per bash command, not baked, so a change applies from the next
  // command without a reload.
  // All three fail OPEN when stale, which is why they are listed rather than
  // left to the next Host restart:
  //  - allowedPaths: REMOVING an entry to narrow the sandbox left the running
  //    session on the older, wider allowedRoots (buildAllowedRoots runs once).
  //  - shellReview: turning review ON left it off for the running session, so
  //    the protection the user just enabled did not apply.
  //  - shellPath: shellFacts AND the memoized MSYS mount probe are both keyed
  //    to the shell resolved at factory time. A changed shell would have had
  //    its paths normalized against the OLD shell's mount table while the NEW
  //    shell executed them — the checked-path/executed-path divergence the
  //    MSYS path-dialect work exists to prevent.
  "workspaceSandbox.allowedPaths",
  "workspaceSandbox.shellReview",
  "shellPath",
  "permissionGate.enabled",
  "protectedPaths.enabled",
  "rulesDirectory.enabled",
  "rulesDirectory.supportClaudeRules",
  "nestedAgentsMd.enabled",
  "todolist.enabled",
  "roleMode.enabled",
  "btw.enabled",
  "remove.enabled",
  "shellTimeout.enabled",
  // Not a boolean toggle, but baked into the shell-timeout factory at services build; without
  // diff-detection here a value-only change would never apply on /reload.
  "shellTimeout.seconds",
  // The decision servers are registered at session_start, which /reload runs again; a value-only
  // change would not be seen without diff-detection here. The array is compared by value (see the
  // snapshot). pi.decisionModels.roles is read per use and is not listed (check-config-reads).
  "decisionModels.servers",
  "askUser.enabled",
  "taskflow.enabled",
  "claudeAgentSdk.enabled",
  "taskflow.kanban.enabled",
  "handoff.enabled",
  "userDefinedTools.enabled",
  "experimental.stripAvailableTools",
  "gitCheckpoint.enabled",
  "experimental.systemPromptEditor",
  "llmWiki.enabled",
  // Not a boolean toggle, but baked into the llm-wiki factory at services build
  // (C5/C9 gates) — without diff-detection here, a value-only change would never
  // apply on /reload (E2E theme5 3-3 finding).
  "llmWiki.execTimeoutMs",
  "mcp.enabled",
  // Decides at services build whether the codemode built-in entry is forced on or withheld
  // (getBuiltinExtensionLoaderOptions); a change applies on /reload.
  "codemode.enabled",
  // Gates the mcp childPolicy at table build. /reload rebuilds the table for the
  // active tab (skill-fork childEntries); the subagent tool is also rebuilt on
  // every /reload (specs/subagent-catalog-rebuild.md S5), so new subagent
  // sessions pick this up without a Host restart (see the registration row comment).
  "mcp.enableInChildSessions",
  // Not a boolean toggle, but baked into the MCP child factory at table build
  // (exclude / include for tool-declaring children); same reload path as above.
  "childSession.mcp.declaredChildren",
  // Subagent model settings (9 relative keys, section "pi": provider/model/thinking
  // for levels basic/pro/ultra). Derived from CHILD_SESSION_LEVELS to avoid
  // duplication; MUST stay relative — absolute keys resolve to pi.pi.childSession.*
  // in real VS Code and silently break the reload diff (H1).
  ...CHILD_SESSION_MODEL_KEYS,
  // Shared host stop wait is baked into both child-session consumers.
  "childSession.stopGraceSeconds",
  // Delegation deadline is baked into subagent and skill-fork, and reported by delegation_contract.
  "childSession.timeoutSeconds",
] as const;

/**
 * Synthetic snapshot key for the trust.json decision itself (NOT a config key).
 * The decision can change out of band — e.g. /trust in the pi CLI writes the
 * shared ~/.pi/agent/trust.json — so /reload diff-detection must compare it
 * alongside EXTENSION_TOGGLE_KEYS or a CLI-side trust change would never rebuild
 * services (design §7: reflected on /reload).
 */
export const TRUST_DECISION_SNAPSHOT_KEY = "projectTrust.decision";

/**
 * Snapshot current values of EXTENSION_TOGGLE_KEYS plus the effective trust
 * decision for `sessionCwd` (TRUST_DECISION_SNAPSHOT_KEY) for reload diff
 * comparison.
 */
export function snapshotExtensionToggles(
  sessionCwd?: string,
): Record<string, boolean | number | string | undefined> {
  const config = platform().config.getConfiguration("pi");
  // string included for shellGuard.nonGitBash ("block" | "warn") and shellPath
  // — not boolean toggles, see their EXTENSION_TOGGLE_KEYS entry comments.
  const snap: Record<string, boolean | number | string | undefined> = {};
  for (const key of EXTENSION_TOGGLE_KEYS) {
    const value = config.get<unknown>(key);
    // Array-valued keys (workspaceSandbox.allowedPaths) must be compared BY
    // VALUE: the reload diff is `prev[k] !== current[k]`, and `config.get` is
    // not contractually reference-stable for arrays, so storing the array
    // itself would report a change on every /reload and rebuild services
    // unconditionally. Serializing keeps that comparison correct either way.
    snap[key] = Array.isArray(value)
      ? JSON.stringify(value)
      : (value as boolean | number | string | undefined);
  }
  snap[TRUST_DECISION_SNAPSHOT_KEY] = getProjectTrust(resolveWorkspaceCwd(sessionCwd));
  return snap;
}

/**
 * Environment default extension set for dou2 children (subagent / skill-fork
 * forks): the registration table's `childPolicy: "include"` rows, evaluated
 * for ctx="child" against the CURRENT toggles (parity, propagation decisions
 * 6/14), followed by the third-party extensions the main session loads
 * (`getInheritedChildEntries`, decision 22; an entry whose id matches any table row is
 * dropped). Replaces getSubagentSafeExtensionFactories — the old hand-maintained
 * twin of the main list, whose drift caused the 2026-06-24 silent double-load.
 * vs the old list, the include set additionally carries tools-yaml-dispatcher
 * (host-callback-free per design §3.2). Reflected whenever the subagent tool is
 * rebuilt — rebuildSessionServices (trust/cwd changes) and plain /reload
 * (specs/subagent-catalog-rebuild.md S3/S5), not just at initial ensureSession —
 * new subagent sessions pick up the current toggles; the active session's
 * already-running tool instance keeps the toggles it was built with (no live
 * customTools swap). (B4) The inherited entries are the exception: the tool reads
 * them through getChildExtensionEntriesReader at each call, so a plain /reload
 * reaches the next child of an open session.
 */
export function getChildExtensionEntries(
  deps: Pick<
    ExtensionRegistrationDeps,
    | "extensionPath"
    | "sessionCwd"
    | "stopGraceSeconds"
    | "timeoutSeconds"
    | "getInheritedChildEntries"
    | "worktreeBindings"
    | "accessRules"
    | "sharedHost"
  >,
): ExtensionCatalogEntry[] {
  return buildExtensionRegistrations(deps).childEntries;
}

/** getChildExtensionEntries as a reader that re-reads the inherited entries each call. */
export function getChildExtensionEntriesReader(
  deps: Pick<
    ExtensionRegistrationDeps,
    | "extensionPath"
    | "sessionCwd"
    | "stopGraceSeconds"
    | "timeoutSeconds"
    | "getInheritedChildEntries"
    | "worktreeBindings"
    | "accessRules"
    | "sharedHost"
  >,
): () => ExtensionCatalogEntry[] {
  return buildExtensionRegistrations(deps).readChildEntries;
}
