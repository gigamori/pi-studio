/**
 * How pi-studio hosts pi's built-in MCP extension (`createMcpExtension`).
 *
 * The main session loads it as the built-in entry `builtin:mcp`; child sessions load it from the
 * registration row `@gigamori/pi-mcp`. Both go through wrapMcpExtension, which adds seven things
 * around the upstream factory and leaves the factory itself untouched:
 *
 * - Start once per key. Each main session has its own services and so its own instance of this
 *   extension (main-session-services.ts): its servers belong to that tab, and closing the tab
 *   emits `session_shutdown`, which closes them. pi-studio can emit `session_start` to a session
 *   more than once (each activation of its entry binds again), and upstream reconnects every server
 *   on each `session_start`. The wrap runs the upstream `session_start` handler once per key (cwd
 *   and project trust); a new key shuts the old servers down first, and `session_shutdown` clears
 *   the key so `/reload` reconnects.
 * - Child start. A child session is never bound (no `session_start`), so in a child the wrap runs
 *   the upstream `session_start` handler at the child's first `before_agent_start`. Children of one
 *   services bundle share one extension runtime, so the servers start once per bundle.
 * - Child close. A child never receives `session_shutdown` (its owner ends it with `abort`, not
 *   `dispose`, which would make the shared runtime stale), so nothing else closes the servers a
 *   child started. The wrap counts the children of the bundle that are running (from their
 *   `before_agent_start` to their `agent_settled`, which an aborted run emits too) and, once none
 *   is running for CHILD_MCP_IDLE_CLOSE_MS, runs the upstream `session_shutdown` handler. A child
 *   that starts later starts the servers again.
 * - Output cleanup. A `tool_result` hook removes ANSI escape sequences and control characters from
 *   the text MCP tools return, as `@gigamori/pi-mcp` did, and from the strings of their structured
 *   content, which a tool calling them through `ctx.executeTool` receives instead of the text.
 * - Manager. pi-studio binds sessions as `"rpc"`, and upstream's `mcp` command shows its manager
 *   (a `ctx.ui.custom` screen) only when `ctx.mode` is `"tui"`; otherwise it posts a status text.
 *   The wrap registers the command with a handler that, for a call without arguments (white space
 *   counts as none, as upstream trims), hands the inner handler a context whose `mode` reads
 *   `"tui"`. A call with arguments (`login`, `logout`, `reconnect`) keeps the real context and the
 *   notify and input-dialog path. Source: pi coding-agent `extensions/mcp/index.ts`, the mode
 *   checks in the `mcp` command handler. Remove it when upstream shows the manager in `"rpc"` mode.
 * - Sign-in link. `StudioMcpOptions.openUrl` may leave an authorization URL to the browser page
 *   that started the work, instead of opening it on the PC. The manager already shows the URL as a
 *   link. `/mcp login` puts it only into a notification, which its input dialog covers, so for each
 *   call with arguments the wrap keeps the URL left to the page and hands the handler a context
 *   whose `ui.input` carries it as the dialog's link. Upstream calls `openUrl` before it asks for
 *   the redirect URL; mcp-host.integration.test.ts runs the real extension, so a change of that
 *   order fails there.
 * - Demotion notice. Upstream moves a `direct` tool whose parameter names providers reject to
 *   `codemode` and lists it in its "MCP servers need attention" notification, which does not say
 *   how to call it. pi-studio leaves codemode off by default, so the tool cannot be called. The
 *   wrap hands the `session_start` and `mcp_servers_change` handlers (the two that send that
 *   notification) a context whose `ui.notify` recognizes the notification (DEMOTED_TOOLS_LINE says
 *   how) unless the codemode tool is loaded. It never turns codemode on and does not change what
 *   upstream reports. In the main session the notification is followed by one that names
 *   `pi.codemode.enabled`, except where the host holds the setting off (`codemodeHeldOff`:
 *   Restricted access). A child cannot use that setting (it has no codemode), so its `ui` gets
 *   nothing added and its model is told nothing; the wrap writes DEMOTED_TOOLS_CHILD_NOTICE to
 *   `warn` instead, once per child that uses the servers. Children of one services bundle share
 *   one start of the servers, and upstream reports once per start through the context of the child
 *   that started them, so a report reaches every child running at that moment, and a child that
 *   reaches `before_agent_start` later in the same start. Closing the servers (`session_shutdown`,
 *   the idle close, a start for another key) forgets that the start had a report. A child skipped
 *   by `declaredChildren` is never told.
 *
 * In a child, `pi.childSession.mcp.declaredChildren` picks what a tool-declaring child (one whose
 * tool clamp resolved a `tools:` / `allowed-tools:` / non-empty `disallowedTools:` declaration,
 * recorded by `applyToolClamp`) gets. `exclude` starts no server for it and blocks its MCP tool
 * calls; the block also covers a tool-declaring child that joins a bundle where a child without a
 * declaration already started MCP. `include` changes nothing.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type ExtensionFactory,
  createMcpExtension,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { isToolDeclaredChild } from "@gigamori/pi-child-session-core";
import { withDialogLink } from "../extension-ui-context.ts";
import { loadMcpConfigWithDirectDefault, updateMcpConfigEntry } from "./mcp-config.ts";
import { createDefaultTransport } from "./mcp-transport.ts";

export type DeclaredChildrenMode = "exclude" | "include";

/**
 * How long the servers of a services bundle stay up after its last running child has settled.
 * A child that starts within it reuses them; one that starts later waits for them to start again.
 */
export const CHILD_MCP_IDLE_CLOSE_MS = 60_000;

export type McpHostContext =
  | {
      context: "main";
      /**
       * The host holds `pi.codemode.enabled` off whatever the owner set (Restricted access, where
       * SHARED_HOST_CONFIG fixes it), so turning it on is not an answer the session's user can act on.
       * The wrap then adds no demotion notice. Unset: the setting follows the owner's VS Code settings.
       */
      codemodeHeldOff?: boolean;
    }
  | {
      context: "child";
      /** `pi.childSession.mcp.declaredChildren`, already resolved by resolveDeclaredChildrenMode. */
      declaredChildren: DeclaredChildrenMode;
      /**
       * Where the one-time notices for a child go: one for a skipped tool-declaring child, and one
       * (DEMOTED_TOOLS_CHILD_NOTICE) for a child using servers with a tool upstream demoted to
       * codemode. Default: console.warn.
       */
      warn?: (message: string) => void;
      /** Overrides CHILD_MCP_IDLE_CLOSE_MS (tests). */
      idleCloseMs?: number;
    };

/** Only `"include"` loosens the child boundary; anything else, including a hand-edited value, is `exclude`. */
export function resolveDeclaredChildrenMode(value: unknown): DeclaredChildrenMode {
  return value === "include" ? "include" : "exclude";
}

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts (LIST_MCP_RESOURCES_TOOL,
// LIST_MCP_RESOURCE_TEMPLATES_TOOL, READ_MCP_RESOURCE_TOOL, isMcpToolName). Not exported from the
// package root, so the values are duplicated here.
const MCP_RESOURCE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

/** Whether a tool comes from MCP: a server tool (`mcp__<server>__<tool>`) or a resource tool. */
export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp__") || MCP_RESOURCE_TOOL_NAMES.has(name);
}

// Built from escapes so this file contains no raw control bytes (same patterns as
// @gigamori/pi-mcp guard.ts).
const ESC = "\\u001b";
const BEL = "\\u0007";
/** ANSI escape sequences: CSI (ESC [ ... final), OSC (ESC ] ... BEL/ST), single ESC+char. */
const ANSI_PATTERN = new RegExp(
  `${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}[@-Z\\\\-_]`,
  "g",
);
/** C0 control characters except TAB, LF, CR; plus DEL. */
function isStrippedControl(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
}

/** Text an MCP server returned, without ANSI escape sequences and control characters. */
export function sanitizeMcpText(text: string): string {
  let out = "";
  for (const ch of text.replace(ANSI_PATTERN, "")) {
    if (!isStrippedControl(ch.charCodeAt(0))) out += ch;
  }
  return out;
}

/**
 * Whether sanitizeMcpText would change `text`. Every ANSI sequence it removes starts with ESC, a
 * stripped control character, so text without one comes out unchanged. Structured content can carry
 * megabytes of base64 that would otherwise be rebuilt character by character.
 */
function hasStrippedControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (isStrippedControl(text.charCodeAt(i))) return true;
  }
  return false;
}

/**
 * `value` with every string in it, object keys included, passed through sanitizeMcpText; the same
 * value when none changes. Two keys that become the same string once cleaned keep the later one's value.
 */
function sanitizeMcpValue<T>(value: T): T {
  if (typeof value === "string") {
    return hasStrippedControl(value) ? (sanitizeMcpText(value) as T) : value;
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => sanitizeMcpValue(item));
    return items.some((item, i) => item !== value[i]) ? (items as T) : value;
  }
  if (value !== null && typeof value === "object") {
    const original = Object.entries(value);
    const entries = original.map(([key, item]) => [sanitizeMcpValue(key), sanitizeMcpValue(item)]);
    const changed = entries.some(
      ([key, item], i) => key !== original[i]?.[0] || item !== original[i]?.[1],
    );
    return changed ? (Object.fromEntries(entries) as T) : value;
  }
  return value;
}

// PARITY SOURCE: pi coding-agent extensions/codemode/tool.ts (CODEMODE_TOOL_NAME) and
// extensions/mcp/index.ts (ensureDiscoveryActive counts a tool of that name as codemode only when it
// declares `reachesTools`). Not exported from the package root, so the value is duplicated here.
const CODEMODE_TOOL_NAME = "codemode";

// PARITY SOURCE: pi coding-agent extensions/mcp/index.ts (reportProblems). The line it adds for the
// tools isDemoted names ends with this text, in a warning that starts "MCP servers need attention".
// isDemoted and getMcpToolExposure are not exported from the package root, so the wrap recognizes
// the report instead of repeating the rule; mcp-host.integration.test.ts runs the real extension, so
// a change of the text fails there. Other lines of the same warning do not contain it.
const DEMOTED_TOOLS_LINE = "only reachable from codemode (parameter names providers reject)";

/** Events whose upstream handlers send the report (reportProblems), the only ones that get the notice. */
const DEMOTION_REPORT_EVENTS: ReadonlySet<string> = new Set([
  "session_start",
  "mcp_servers_change",
]);

/**
 * What pi-studio adds to the report: how to call the tools, which upstream's text does not say. VS Code
 * shows a toast on one line, so the setting is named first.
 */
export const DEMOTED_TOOLS_NOTICE =
  "pi.codemode.enabled is off, so the MCP tools that only codemode can reach (their parameter names are rejected by providers) cannot be called. Turn it on and run /reload to call them from codemode scripts. Child sessions have no codemode, so they cannot call these tools.";

/**
 * What pi-studio writes to `warn` for a child that uses servers with a demoted tool. Not shown to the
 * child's model or in its `ui`; the main session's DEMOTED_TOOLS_NOTICE does not apply to a child.
 */
const DEMOTED_TOOLS_CHILD_NOTICE =
  "[pi-studio] MCP tools whose parameter names providers reject are only reachable from codemode. Child sessions have no codemode, so this child cannot call them.";

const DECLARED_CHILD_REASON =
  'MCP tools are not available to this child session: it declares its tools and pi.childSession.mcp.declaredChildren is "exclude".';

type Handler = (event: any, ctx: ExtensionContext) => unknown;

type CommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];

const MCP_COMMAND = "mcp";

/**
 * The command context with `mode` read as `"tui"`. Every other property is read from the original
 * at access time, so its lazy getters (including the stale-context check, which a read of `mode`
 * also runs) keep working for as long as the handler holds the context.
 */
export function withTuiMode(ctx: ExtensionCommandContext): ExtensionCommandContext {
  return new Proxy(ctx, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      return prop === "mode" ? "tui" : value;
    },
  });
}

/**
 * The context whose `ui.notify` calls `onReport` after it forwards upstream's report of demoted tools,
 * unless `codemodeLoaded()`. `onReport` gets the `ui` the report went to and the original context.
 * Every other property is read from the original at access time, so a notification sent later from a
 * context an upstream handler kept (it reports once the servers have connected) is followed too, and
 * a stale context still throws where it did.
 */
function withDemotionReport(
  ctx: ExtensionContext,
  codemodeLoaded: () => boolean,
  onReport: (ui: ExtensionContext["ui"], ctx: ExtensionContext) => void,
): ExtensionContext {
  return new Proxy(ctx, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== "ui") return value;
      const ui: ExtensionContext["ui"] = value;
      return new Proxy(ui, {
        get(uiTarget, member) {
          if (member !== "notify") return Reflect.get(uiTarget, member, uiTarget);
          return (message: string, type?: "info" | "warning" | "error") => {
            ui.notify(message, type);
            if (type === "warning" && message.includes(DEMOTED_TOOLS_LINE) && !codemodeLoaded()) {
              onReport(ui, target);
            }
          };
        },
      });
    },
  });
}

/** One `/mcp` call with arguments: the authorization URL it left to the page, once it has. */
interface SignInCall {
  url?: string;
}

// Kept per call, so two sign-ins that overlap in one session do not take each other's URL.
const signInCalls = new AsyncLocalStorage<SignInCall>();

/**
 * The command context whose `ui.input` offers `call.url` as the dialog's link, when there is one.
 * Every other property is read from the original at access time.
 */
function withSignInLink(ctx: ExtensionCommandContext, call: SignInCall): ExtensionCommandContext {
  return new Proxy(ctx, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop !== "ui") return value;
      const ui: ExtensionCommandContext["ui"] = value;
      return new Proxy(ui, {
        get(uiTarget, member) {
          if (member !== "input") return Reflect.get(uiTarget, member, uiTarget);
          const input: ExtensionCommandContext["ui"]["input"] = (title, placeholder, opts) =>
            ui.input(
              title,
              placeholder,
              call.url === undefined ? opts : withDialogLink(opts, call.url),
            );
          return input;
        },
      });
    },
  });
}

/**
 * The `mcp` command's options, with a handler that shows the manager for a call without arguments
 * and offers a sign-in URL left to the page in the input dialog of a call with arguments.
 */
function wrapMcpCommand(options: CommandOptions): CommandOptions {
  return {
    ...options,
    handler: (args, ctx) => {
      if (args.trim() === "") return options.handler(args, withTuiMode(ctx));
      const call: SignInCall = {};
      return signInCalls.run(call, () => options.handler(args, withSignInLink(ctx, call)));
    },
  };
}

/**
 * Wrap an MCP extension factory (normally `createMcpExtension(...)`) for pi-studio. The wrap
 * registers its own handlers before the inner factory runs, so they run before the inner ones.
 */
export function wrapMcpExtension(inner: ExtensionFactory, host: McpHostContext): ExtensionFactory {
  return async (pi: ExtensionAPI) => {
    const innerStart: Handler[] = [];
    const innerShutdown: Handler[] = [];
    let startedKey: string | undefined;
    // Whether upstream reported a demoted tool since the servers last started. Only the child branch
    // sets it; every place that closes or restarts the servers clears it.
    let demotionReported = false;
    const keyOf = (ctx: ExtensionContext) => `${ctx.cwd}\u0000${ctx.isProjectTrusted()}`;

    const runInner = async (handlers: Handler[], event: unknown, ctx: ExtensionContext) => {
      for (const handler of handlers.slice()) await handler(event, ctx);
    };

    const start = async (event: unknown, ctx: ExtensionContext) => {
      const key = keyOf(ctx);
      if (startedKey === key) return;
      if (startedKey !== undefined) {
        startedKey = undefined;
        await runInner(innerShutdown, { type: "session_shutdown", reason: "reload" }, ctx);
      }
      startedKey = key;
      demotionReported = false;
      await runInner(innerStart, event, ctx);
    };

    // Children of the bundle that are running (keyed by their session manager), and the timer that
    // closes the servers once none is. Only the child branch below fills them.
    const running = new Set<object>();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let closing: Promise<void> | undefined;
    const cancelIdleClose = () => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    };

    pi.on("session_shutdown", async (event, ctx) => {
      cancelIdleClose();
      running.clear();
      startedKey = undefined;
      demotionReported = false;
      await runInner(innerShutdown, event, ctx);
    });

    let onChildDemotionReport:
      | ((ui: ExtensionContext["ui"], ctx: ExtensionContext) => void)
      | undefined;

    if (host.context === "main") {
      pi.on("session_start", (event, ctx) => start(event, ctx));
    } else {
      const { declaredChildren } = host;
      const warn = host.warn ?? ((message: string) => console.warn(message));
      const warned = new WeakSet<object>();
      const skipped = (ctx: ExtensionContext): boolean => {
        if (declaredChildren !== "exclude") return false;
        const sessionManager = ctx.sessionManager as unknown;
        if (!isToolDeclaredChild(sessionManager)) return false;
        if (!warned.has(sessionManager as object)) {
          warned.add(sessionManager as object);
          warn(
            `[pi-studio] MCP servers are not started for a child session that declares its tools (pi.childSession.mcp.declaredChildren is "exclude").`,
          );
        }
        return true;
      };
      // Children (by session manager) that have had the one line for a demoted tool; apart from
      // `warned`, which is for the declaredChildren notice.
      const noticed = new WeakSet<object>();
      const noticeDemotion = (sessionManager: object) => {
        if (noticed.has(sessionManager)) return;
        noticed.add(sessionManager);
        warn(DEMOTED_TOOLS_CHILD_NOTICE);
      };
      // The report goes through the context of the child that started the servers, once per start,
      // though every child running now, and every child that starts later in this start, uses them.
      onChildDemotionReport = (_ui, ctx) => {
        demotionReported = true;
        const sessionManager = ctx.sessionManager as unknown;
        if (!(declaredChildren === "exclude" && isToolDeclaredChild(sessionManager))) {
          noticeDemotion(sessionManager as object);
        }
        for (const child of running) noticeDemotion(child);
      };
      const idleCloseMs = host.idleCloseMs ?? CHILD_MCP_IDLE_CLOSE_MS;
      const startChild = async (event: unknown, ctx: ExtensionContext) => {
        if (skipped(ctx)) return;
        await start(event, ctx);
      };
      // Runs when the timer fires, and only closes what is still idle: a child that started in
      // the meantime cancelled the timer, but the check also covers a timer already in flight.
      const closeIdle = async (ctx: ExtensionContext) => {
        if (running.size > 0 || startedKey === undefined) return;
        startedKey = undefined;
        demotionReported = false;
        closing = runInner(innerShutdown, { type: "session_shutdown", reason: "reload" }, ctx)
          .catch((error: unknown) => {
            console.warn("[pi-studio] MCP servers of settled child sessions did not close:", error);
          })
          .finally(() => {
            closing = undefined;
          });
        await closing;
      };
      pi.on("session_start", (event, ctx) => startChild(event, ctx));
      pi.on("before_agent_start", async (_event, ctx) => {
        if (skipped(ctx)) return;
        // Counted and the timer cancelled before the first await, so a timer firing while this
        // child waits for the servers to start cannot close them.
        running.add(ctx.sessionManager as object);
        cancelIdleClose();
        await closing;
        await start({ type: "session_start", reason: "startup" }, ctx);
        if (demotionReported) noticeDemotion(ctx.sessionManager as object);
      });
      pi.on("agent_settled", (_event, ctx) => {
        if (!running.delete(ctx.sessionManager as object) || running.size > 0) return;
        cancelIdleClose();
        idleTimer = setTimeout(() => {
          idleTimer = undefined;
          void closeIdle(ctx);
        }, idleCloseMs);
        idleTimer.unref?.();
      });
      if (declaredChildren === "exclude") {
        pi.on("tool_call", (event, ctx) =>
          isMcpToolName(event.toolName) && isToolDeclaredChild(ctx.sessionManager as unknown)
            ? { block: true, reason: DECLARED_CHILD_REASON }
            : undefined,
        );
      }
    }

    pi.on("tool_result", (event) => {
      if (!isMcpToolName(event.toolName)) return undefined;
      let changed = false;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const text = sanitizeMcpText(part.text);
        if (text === part.text) return part;
        changed = true;
        return { ...part, text };
      });
      // A tool calling an MCP tool through ctx.executeTool (a codemode script) receives the
      // structured content, which carries the server's text, instead of `content`, so it is
      // cleaned too. Returning content alone would drop it.
      const structuredContent = sanitizeMcpValue(event.structuredContent);
      if (!changed && structuredContent === event.structuredContent) return undefined;
      return structuredContent === undefined ? { content } : { content, structuredContent };
    });

    // The way upstream's ensureDiscoveryActive finds codemode: a tool of that name that can reach other tools.
    const codemodeLoaded = () =>
      pi.getAllTools().some((tool) => tool.name === CODEMODE_TOOL_NAME && tool.reachesTools);

    const innerApi = new Proxy(pi, {
      get(target, prop) {
        if (prop === "registerCommand") {
          return (name: string, options: CommandOptions) =>
            target.registerCommand(name, name === MCP_COMMAND ? wrapMcpCommand(options) : options);
        }
        if (prop !== "on") return Reflect.get(target, prop, target);
        return (event: string, inner: Handler) => {
          const reportsDemotion = DEMOTION_REPORT_EVENTS.has(event);
          const childReport = onChildDemotionReport;
          const handler: Handler =
            host.context === "main" && !host.codemodeHeldOff && reportsDemotion
              ? (payload, ctx) =>
                  inner(
                    payload,
                    withDemotionReport(ctx, codemodeLoaded, (ui) =>
                      ui.notify(DEMOTED_TOOLS_NOTICE, "warning"),
                    ),
                  )
              : childReport && reportsDemotion
                ? (payload, ctx) =>
                    inner(payload, withDemotionReport(ctx, codemodeLoaded, childReport))
                : inner;
          const held =
            event === "session_start"
              ? innerStart
              : event === "session_shutdown"
                ? innerShutdown
                : undefined;
          if (!held) return (target.on as (e: string, h: Handler) => () => void)(event, handler);
          held.push(handler);
          return () => {
            const index = held.indexOf(handler);
            if (index !== -1) held.splice(index, 1);
          };
        };
      },
    });
    await inner(innerApi);
  };
}

export interface StudioMcpOptions {
  /**
   * Opens an OAuth authorization URL (the host's browser). True: the host did not open it and leaves
   * it to the browser page that started the work, which has to show it.
   */
  openUrl?: (url: string) => boolean;
}

/**
 * The MCP extension as pi-studio loads it: upstream `createMcpExtension` with mcp.json read by
 * loadMcpConfigWithDirectDefault (servers without `exposure` are `direct`), the manager's changes
 * saved by updateMcpConfigEntry (a choice of `codemode` is written, not turned into a missing key
 * that would read as `direct`) and stdio servers started by createDefaultTransport (a short
 * inherited environment), wrapped for the main session or a child. `createMcpExtension` runs only
 * when the loader calls the factory.
 */
export function createStudioMcpExtension(
  host: McpHostContext,
  options: StudioMcpOptions = {},
): ExtensionFactory {
  const { openUrl } = options;
  const openOrKeep =
    openUrl &&
    ((url: string) => {
      if (!openUrl(url)) return;
      const call = signInCalls.getStore();
      if (call) call.url = url;
    });
  const inner: ExtensionFactory = (pi) =>
    createMcpExtension({
      loadConfig: (ctx) =>
        loadMcpConfigWithDirectDefault({
          agentDir: getAgentDir(),
          cwd: ctx.cwd,
          projectTrusted: ctx.isProjectTrusted(),
        }),
      createTransport: createDefaultTransport,
      updateConfig: updateMcpConfigEntry,
      ...(openOrKeep ? { openUrl: openOrKeep } : {}),
    })(pi);
  return wrapMcpExtension(inner, host);
}
