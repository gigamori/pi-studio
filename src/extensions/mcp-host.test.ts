import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyToolClamp } from "@gigamori/pi-child-session-core";
import { createExtensionUIContext } from "../extension-ui-context.ts";
import {
  CHILD_MCP_IDLE_CLOSE_MS,
  createStudioMcpExtension,
  DEMOTED_TOOLS_NOTICE,
  isMcpToolName,
  resolveDeclaredChildrenMode,
  sanitizeMcpText,
  wrapMcpExtension,
  type McpHostContext,
} from "./mcp-host.ts";

const upstream = vi.hoisted(() => ({
  create: undefined as undefined | ((options: any) => (pi: any) => void),
}));
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createMcpExtension: (options: unknown) =>
      (upstream.create ?? actual.createMcpExtension)(options),
  };
});

type Handler = (event: any, ctx: any) => unknown;

type CommandOptions = {
  description?: string;
  getArgumentCompletions?: unknown;
  handler: (args: string, ctx: any) => Promise<void>;
};

function fakePi(allTools: unknown[] = []) {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, CommandOptions>();
  const pi: any = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerCommand(name: string, options: CommandOptions) {
      commands.set(name, options);
    },
    getAllTools: () => allTools,
    marker: "outer-api",
  };
  const emit = async (event: string, payload: any, ctx: any) => {
    const results: unknown[] = [];
    const delivered =
      event === "before_agent_start" ? { messageType: "user", ...payload } : payload;
    for (const h of handlers.get(event) ?? []) results.push(await h(delivered, ctx));
    return results;
  };
  const run = (name: string, args: string, ctx: unknown) => commands.get(name)!.handler(args, ctx);
  return { pi, handlers, emit, commands, run };
}

function recordingInner(log: string[]) {
  let seenMarker: unknown;
  const factory = (pi: any) => {
    seenMarker = pi.marker;
    pi.on("session_start", (_e: any, ctx: any) => {
      log.push(`start:${ctx.cwd}`);
    });
    pi.on("session_shutdown", () => {
      log.push("shutdown");
    });
    pi.on("before_agent_start", () => {
      log.push(`inner-bas:${log.filter((l) => l.startsWith("start:")).length}`);
    });
    pi.on("tool_call", () => {
      log.push("inner-tool-call");
    });
  };
  return { factory, marker: () => seenMarker };
}

function ctxFor(cwd: string, trusted = true, sessionManager: object = {}) {
  return { cwd, isProjectTrusted: () => trusted, sessionManager };
}

function declaredSessionManager(opts: { allowedTools?: string[]; disallowedTools?: string[] }) {
  const sessionManager = {};
  applyToolClamp(
    {
      getAllTools: () => [{ name: "read" }, { name: "bash" }],
      setActiveToolsByName: () => {},
      sessionManager,
    },
    { ...opts, inheritAll: true, warn: () => {} },
  );
  return sessionManager;
}

async function load(host: McpHostContext) {
  const log: string[] = [];
  const inner = recordingInner(log);
  const fake = fakePi();
  await wrapMcpExtension(inner.factory as any, host)(fake.pi);
  return { log, inner, ...fake };
}

describe("main session start", () => {
  it("runs the inner session_start once for repeated starts with the same cwd and trust, never from before_agent_start", async () => {
    const { log, emit, inner } = await load({ context: "main" });
    await emit("before_agent_start", {}, ctxFor("/w"));
    await emit("session_start", { type: "session_start", reason: "startup" }, ctxFor("/w"));
    await emit("session_start", { type: "session_start", reason: "startup" }, ctxFor("/w"));
    expect(log).toEqual(["inner-bas:0", "start:/w"]);
    expect(inner.marker()).toBe("outer-api");
  });

  it("shuts the servers down before starting again when the cwd changes", async () => {
    const { log, emit } = await load({ context: "main" });
    await emit("session_start", {}, ctxFor("/a"));
    await emit("session_start", {}, ctxFor("/b"));
    expect(log).toEqual(["start:/a", "shutdown", "start:/b"]);
  });

  it("treats a trust change as a new key", async () => {
    const { log, emit } = await load({ context: "main" });
    await emit("session_start", {}, ctxFor("/a", false));
    await emit("session_start", {}, ctxFor("/a", true));
    expect(log).toEqual(["start:/a", "shutdown", "start:/a"]);
  });

  it("starts again after a shutdown with the same key, as a reload does", async () => {
    const { log, emit } = await load({ context: "main" });
    await emit("session_start", {}, ctxFor("/w"));
    await emit("session_start", {}, ctxFor("/w"));
    await emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctxFor("/w"));
    await emit("session_start", {}, ctxFor("/w"));
    expect(log).toEqual(["start:/w", "shutdown", "start:/w"]);
  });

  it("keeps its start state per loaded instance, so one tab's session_shutdown closes only that tab's servers, once", async () => {
    const log: string[] = [];
    const inner = recordingInner(log);
    const factory = wrapMcpExtension(inner.factory as any, { context: "main" });
    const tabA = fakePi();
    const tabB = fakePi();
    await factory(tabA.pi);
    await factory(tabB.pi);

    await tabA.emit("session_start", {}, ctxFor("/w"));
    await tabB.emit("session_start", {}, ctxFor("/w"));
    await tabA.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctxFor("/w"));
    await tabB.emit("session_start", {}, ctxFor("/w"));

    expect(log).toEqual(["start:/w", "start:/w", "shutdown"]);
  });
});

describe("child session start", () => {
  const child: McpHostContext = { context: "child", declaredChildren: "exclude", warn: () => {} };

  it("starts at the first before_agent_start, before the inner before_agent_start runs", async () => {
    const { log, emit } = await load(child);
    await emit("before_agent_start", {}, ctxFor("/w"));
    expect(log).toEqual(["start:/w", "inner-bas:1"]);
  });

  it("starts once for every child of one services bundle", async () => {
    const { log, emit } = await load(child);
    await emit("before_agent_start", {}, ctxFor("/w", true, {}));
    await emit("before_agent_start", {}, ctxFor("/w", true, {}));
    await emit("session_start", {}, ctxFor("/w", true, {}));
    expect(log).toEqual(["start:/w", "inner-bas:1", "inner-bas:1"]);
  });

  it("starts for a child whose only declaration is an empty denylist", async () => {
    const { log, emit } = await load(child);
    await emit(
      "before_agent_start",
      {},
      ctxFor("/w", true, declaredSessionManager({ disallowedTools: [] })),
    );
    expect(log[0]).toBe("start:/w");
  });
});

describe("tool-declaring children under exclude", () => {
  it.each([
    ["an allowlist", { allowedTools: ["read"] }],
    ["an empty allowlist", { allowedTools: [] }],
    ["a denylist alone", { disallowedTools: ["bash"] }],
  ])("starts no server for a child with %s and warns once", async (_label, decl) => {
    const warnings: string[] = [];
    const { log, emit } = await load({
      context: "child",
      declaredChildren: "exclude",
      warn: (m) => warnings.push(m),
    });
    const ctx = ctxFor("/w", true, declaredSessionManager(decl));
    await emit("before_agent_start", {}, ctx);
    await emit("before_agent_start", {}, ctx);
    expect(log.filter((l) => l.startsWith("start:"))).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("pi.childSession.mcp.declaredChildren");
  });

  it("lets a later child without a declaration start the servers", async () => {
    const { log, emit } = await load({
      context: "child",
      declaredChildren: "exclude",
      warn: () => {},
    });
    await emit(
      "before_agent_start",
      {},
      ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] })),
    );
    await emit("before_agent_start", {}, ctxFor("/w", true, {}));
    expect(log.filter((l) => l.startsWith("start:"))).toEqual(["start:/w"]);
  });

  it("does not start servers from a session_start in a tool-declaring child", async () => {
    const { log, emit } = await load({
      context: "child",
      declaredChildren: "exclude",
      warn: () => {},
    });
    await emit(
      "session_start",
      {},
      ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] })),
    );
    expect(log).toEqual([]);
  });

  it("blocks MCP tool calls from a tool-declaring child in a handler registered before the inner one", async () => {
    const { handlers, emit } = await load({
      context: "child",
      declaredChildren: "exclude",
      warn: () => {},
    });
    expect(handlers.get("tool_call")).toHaveLength(2);
    const declared = ctxFor("/w", true, declaredSessionManager({ disallowedTools: ["bash"] }));
    for (const toolName of [
      "mcp__docs__search",
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]) {
      const results = await emit("tool_call", { type: "tool_call", toolName, input: {} }, declared);
      expect(results[0], toolName).toMatchObject({ block: true });
      expect((results[0] as any).reason).toContain("pi.childSession.mcp.declaredChildren");
    }
    const plain = ctxFor("/w", true, {});
    expect(
      (await emit("tool_call", { toolName: "mcp__docs__search", input: {} }, plain))[0],
    ).toBeUndefined();
    expect((await emit("tool_call", { toolName: "read", input: {} }, declared))[0]).toBeUndefined();
  });
});

describe("tool-declaring children under include", () => {
  it("starts the servers for a tool-declaring child and registers no block", async () => {
    const warnings: string[] = [];
    const { log, emit, handlers } = await load({
      context: "child",
      declaredChildren: "include",
      warn: (m) => warnings.push(m),
    });
    const declared = ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] }));
    await emit("before_agent_start", {}, declared);
    expect(log[0]).toBe("start:/w");
    expect(warnings).toEqual([]);
    const results = await emit("tool_call", { toolName: "mcp__docs__search", input: {} }, declared);
    expect(results.some((r) => (r as any)?.block)).toBe(false);
    expect(handlers.get("tool_call")).toHaveLength(1);
  });
});

const commandHosts: Array<[string, McpHostContext]> = [
  ["the main session", { context: "main" }],
  ["a child under exclude", { context: "child", declaredChildren: "exclude", warn: () => {} }],
  ["a child under include", { context: "child", declaredChildren: "include" }],
];

function commandCtx(mode = "rpc") {
  const state = { mode, cwd: "/w", stale: false };
  const ui = { custom: () => undefined };
  const ctx: any = Object.defineProperties(
    {},
    {
      mode: {
        enumerable: true,
        get() {
          if (state.stale) throw new Error("stale ctx");
          return state.mode;
        },
      },
      cwd: { enumerable: true, get: () => state.cwd },
      ui: { enumerable: true, get: () => ui },
    },
  );
  ctx.reload = () => "reloaded";
  return { ctx, state, ui };
}

async function loadCommands(
  host: McpHostContext,
  handler: (args: string, ctx: any) => Promise<void>,
) {
  const completions = () => null;
  const mcp: CommandOptions = {
    description: "Manage MCP servers",
    getArgumentCompletions: completions,
    handler,
  };
  const other: CommandOptions = { description: "Other", handler };
  const fake = fakePi();
  await wrapMcpExtension((pi: any) => {
    pi.registerCommand("mcp", mcp);
    pi.registerCommand("other", other);
  }, host)(fake.pi);
  return { ...fake, mcp, other, completions };
}

describe("the mcp command", () => {
  it.each(commandHosts)(
    "in %s, a call without arguments sees mode tui and a call with arguments sees rpc",
    async (_label, host) => {
      const log: string[] = [];
      const { run } = await loadCommands(host, async (args, ctx) => {
        log.push(`[${args}]:${ctx.mode}`);
      });
      const { ctx } = commandCtx();
      for (const args of ["", "   ", "\t", "login docs", " reconnect", "bogus"]) {
        await run("mcp", args, ctx);
      }
      expect(log).toEqual([
        "[]:tui",
        "[   ]:tui",
        "[\t]:tui",
        "[login docs]:rpc",
        "[ reconnect]:rpc",
        "[bogus]:rpc",
      ]);
    },
  );

  it("leaves every other command on the original context, whatever its arguments", async () => {
    const log: string[] = [];
    const { run } = await loadCommands({ context: "main" }, async (args, ctx) => {
      log.push(`[${args}]:${ctx.mode}`);
    });
    const { ctx } = commandCtx();
    await run("mcp", "", ctx);
    await run("other", "", ctx);
    await run("other", "login", ctx);
    expect(log).toEqual(["[]:tui", "[]:rpc", "[login]:rpc"]);
  });

  it("registers the mcp command with the options the inner factory gave, and the other command untouched", async () => {
    const log: string[] = [];
    const loaded = await loadCommands({ context: "main" }, async (_args, ctx) => {
      log.push(ctx.mode);
    });
    const registered = loaded.commands.get("mcp")!;
    expect(registered.description).toBe("Manage MCP servers");
    expect(registered.getArgumentCompletions).toBe(loaded.completions);
    expect(loaded.commands.get("other")).toBe(loaded.other);
    await registered.handler("", commandCtx().ctx);
    expect(log).toEqual(["tui"]);
  });

  it("passes a call with arguments a context that forwards everything but ui.input to the original, and a call without arguments one that forwards everything but mode", async () => {
    const seen: any[] = [];
    const { run } = await loadCommands({ context: "main" }, async (_args, ctx) => {
      seen.push(ctx);
    });
    const { ctx, state, ui } = commandCtx();
    await run("mcp", "", ctx);
    await run("mcp", "login", ctx);
    expect(seen[1].mode).toBe("rpc");
    expect(seen[1].cwd).toBe("/w");
    expect(seen[1].ui.custom).toBe(ui.custom);
    expect(seen[1].reload()).toBe("reloaded");
    expect(seen[0]).not.toBe(ctx);
    expect(seen[0].mode).toBe("tui");
    expect(ctx.mode).toBe("rpc");
    expect(seen[0].ui).toBe(ui);
    expect(seen[0].cwd).toBe("/w");
    state.cwd = "/moved";
    expect(seen[0].cwd).toBe("/moved");
    expect(seen[0].reload()).toBe("reloaded");
  });

  it("keeps the original's stale-context check when mode is read from the tui context", async () => {
    const seen: any[] = [];
    const { run } = await loadCommands({ context: "main" }, async (_args, ctx) => {
      seen.push(ctx);
    });
    const { ctx, state } = commandCtx();
    await run("mcp", "", ctx);
    expect(seen[0].mode).toBe("tui");
    state.stale = true;
    expect(() => seen[0].mode).toThrow("stale ctx");
  });

  it("keeps mode tui for the whole handler, waits for it, and passes its failure on", async () => {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting = await loadCommands({ context: "main" }, async (_args, ctx) => {
      log.push(`before:${ctx.mode}`);
      await gate;
      log.push(`after:${ctx.mode}`);
    });
    const { ctx } = commandCtx();
    let done = false;
    const call = waiting.run("mcp", "", ctx).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(log).toEqual(["before:tui"]);
    expect(done).toBe(false);
    release();
    await call;
    expect(log).toEqual(["before:tui", "after:tui"]);

    const failing = await loadCommands({ context: "main" }, async (_args, ctx) => {
      log.push(`failing:${ctx.mode}`);
      throw new Error("boom");
    });
    await expect(failing.run("mcp", "", ctx)).rejects.toThrow("boom");
    expect(log.at(-1)).toBe("failing:tui");
  });
});

const DEMOTED_REPORT =
  "MCP servers need attention:\n  docs: $search only reachable from codemode (parameter names providers reject)\nRun /mcp to fix.";
const FAILED_REPORT =
  "MCP servers need attention:\n  docs: failed (connection refused)\nRun /mcp to fix.";
const CODEMODE_TOOL = { name: "codemode", reachesTools: () => "all" };
const CHILD_NOTICE =
  "[pi-studio] MCP tools whose parameter names providers reject are only reachable from codemode. Child sessions have no codemode, so this child cannot call them.";

function notifyingCtx(sessionManager: object = {}, cwd = "/w") {
  const sent: Array<[string, string | undefined]> = [];
  const ui = {
    notify: (message: string, type?: string) => {
      sent.push([message, type]);
    },
    custom: () => "custom",
  };
  const ctx: any = { cwd, isProjectTrusted: () => true, sessionManager, ui };
  return { ctx, sent, ui };
}

async function loadReporting(
  host: McpHostContext,
  event: string | string[],
  report: (ctx: any) => void | Promise<void>,
  allTools: unknown[] = [],
) {
  const fake = fakePi(allTools);
  await wrapMcpExtension((pi: any) => {
    for (const name of [event].flat()) pi.on(name, (_e: any, ctx: any) => report(ctx));
  }, host)(fake.pi);
  return fake;
}

describe("the notice for a tool upstream demoted to codemode", () => {
  it("follows upstream's report from session_start with a notice naming pi.codemode.enabled, after it", async () => {
    const { emit } = await loadReporting({ context: "main" }, "session_start", (ctx) => {
      ctx.ui.notify(DEMOTED_REPORT, "warning");
    });
    const { ctx, sent } = notifyingCtx();
    await emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    expect(sent).toEqual([
      [DEMOTED_REPORT, "warning"],
      [DEMOTED_TOOLS_NOTICE, "warning"],
    ]);
    expect(DEMOTED_TOOLS_NOTICE).toContain("pi.codemode.enabled");
  });

  it("follows a report an upstream handler sends later from the context it kept", async () => {
    let kept: any;
    const { emit } = await loadReporting({ context: "main" }, "session_start", (ctx) => {
      kept = ctx;
    });
    const { ctx, sent } = notifyingCtx();
    await emit("session_start", {}, ctx);
    expect(sent).toEqual([]);
    kept.ui.notify(DEMOTED_REPORT, "warning");
    expect(sent.map(([message]) => message)).toEqual([DEMOTED_REPORT, DEMOTED_TOOLS_NOTICE]);
  });

  it("follows the report of a server that connected later, sent from mcp_servers_change", async () => {
    const { emit } = await loadReporting({ context: "main" }, "mcp_servers_change", (ctx) => {
      ctx.ui.notify(DEMOTED_REPORT, "warning");
    });
    const { ctx, sent } = notifyingCtx();
    await emit("mcp_servers_change", {}, ctx);
    expect(sent.map(([message]) => message)).toEqual([DEMOTED_REPORT, DEMOTED_TOOLS_NOTICE]);
  });

  it("adds nothing to a report without a demoted tool, to another level, or to another message", async () => {
    const { emit } = await loadReporting({ context: "main" }, "session_start", (ctx) => {
      ctx.ui.notify(FAILED_REPORT, "warning");
      ctx.ui.notify(DEMOTED_REPORT, "info");
      ctx.ui.notify("MCP failed to load: boom", "error");
      ctx.ui.notify(DEMOTED_REPORT);
    });
    const { ctx, sent } = notifyingCtx();
    await emit("session_start", {}, ctx);
    expect(sent.map(([message]) => message)).toEqual([
      FAILED_REPORT,
      DEMOTED_REPORT,
      "MCP failed to load: boom",
      DEMOTED_REPORT,
    ]);
  });

  it("adds nothing while the codemode tool is loaded, and does when a tool of that name cannot reach others", async () => {
    const loaded = await loadReporting(
      { context: "main" },
      "session_start",
      (ctx) => ctx.ui.notify(DEMOTED_REPORT, "warning"),
      [CODEMODE_TOOL],
    );
    const first = notifyingCtx();
    await loaded.emit("session_start", {}, first.ctx);
    expect(first.sent).toEqual([[DEMOTED_REPORT, "warning"]]);

    const lookalike = await loadReporting(
      { context: "main" },
      "session_start",
      (ctx) => ctx.ui.notify(DEMOTED_REPORT, "warning"),
      [{ name: "codemode" }],
    );
    const second = notifyingCtx();
    await lookalike.emit("session_start", {}, second.ctx);
    expect(second.sent.map(([message]) => message)).toEqual([DEMOTED_REPORT, DEMOTED_TOOLS_NOTICE]);
  });

  it("checks for the codemode tool when the report is sent, not when the extension loads", async () => {
    const allTools: unknown[] = [];
    let kept: any;
    const { emit } = await loadReporting(
      { context: "main" },
      "session_start",
      (ctx) => {
        kept = ctx;
      },
      allTools,
    );
    const { ctx, sent } = notifyingCtx();
    await emit("session_start", {}, ctx);
    allTools.push(CODEMODE_TOOL);
    kept.ui.notify(DEMOTED_REPORT, "warning");
    expect(sent).toEqual([[DEMOTED_REPORT, "warning"]]);
  });

  it.each(["session_start", "mcp_servers_change"])(
    "in a child, %s sends the ui upstream's report alone and warn the child notice once",
    async (event) => {
      const warnings: string[] = [];
      const { emit } = await loadReporting(
        { context: "child", declaredChildren: "include", warn: (m) => warnings.push(m) },
        event,
        (ctx) => ctx.ui.notify(DEMOTED_REPORT, "warning"),
      );
      const { ctx, sent } = notifyingCtx();
      await emit(event, { type: event, reason: "startup" }, ctx);
      expect(sent).toEqual([[DEMOTED_REPORT, "warning"]]);
      expect(warnings).toEqual([CHILD_NOTICE]);
    },
  );

  it("in a child, hands a before_agent_start handler the context it received and sends no notice", async () => {
    const warnings: string[] = [];
    const seen: any[] = [];
    const { emit } = await loadReporting(
      { context: "child", declaredChildren: "include", warn: (m) => warnings.push(m) },
      "before_agent_start",
      (ctx) => {
        seen.push(ctx);
        ctx.ui.notify(DEMOTED_REPORT, "warning");
      },
    );
    const { ctx, sent } = notifyingCtx();
    await emit("before_agent_start", { type: "before_agent_start" }, ctx);
    expect(seen[0]).toBe(ctx);
    expect(sent).toEqual([[DEMOTED_REPORT, "warning"]]);
    expect(warnings).toEqual([]);
  });

  it.each(["session_start", "mcp_servers_change"])(
    "adds nothing where the host holds pi.codemode.enabled off, which the user cannot turn on: %s hands the handler the context it received",
    async (event) => {
      const seen: any[] = [];
      const { emit } = await loadReporting(
        { context: "main", codemodeHeldOff: true },
        event,
        (ctx) => {
          seen.push(ctx);
          ctx.ui.notify(DEMOTED_REPORT, "warning");
        },
      );
      const { ctx, sent } = notifyingCtx();
      await emit(event, { type: event, reason: "startup" }, ctx);
      expect(seen[0]).toBe(ctx);
      expect(sent).toEqual([[DEMOTED_REPORT, "warning"]]);
    },
  );

  it("leaves the context of every other event alone", async () => {
    const seen: any[] = [];
    const { emit } = await loadReporting({ context: "main" }, "turn_start", (ctx) => {
      seen.push(ctx);
      ctx.ui.notify(DEMOTED_REPORT, "warning");
    });
    const { ctx, sent } = notifyingCtx();
    await emit("turn_start", {}, ctx);
    expect(seen[0]).toBe(ctx);
    expect(sent).toEqual([[DEMOTED_REPORT, "warning"]]);
  });

  it("forwards every other member of the context and of its ui, and keeps a failing notify from sending the notice", async () => {
    let seen: any;
    const { emit } = await loadReporting({ context: "main" }, "session_start", (ctx) => {
      seen = ctx;
    });
    const { ctx, sent, ui } = notifyingCtx();
    await emit("session_start", {}, ctx);
    expect(seen).not.toBe(ctx);
    expect(seen.cwd).toBe("/w");
    expect(seen.sessionManager).toBe(ctx.sessionManager);
    expect(seen.ui.custom()).toBe("custom");

    ui.notify = () => {
      throw new Error("stale ctx");
    };
    expect(() => seen.ui.notify(DEMOTED_REPORT, "warning")).toThrow("stale ctx");
    expect(sent).toEqual([]);
  });

  it("keeps the order and the removal of the handlers the inner factory registered for session_start", async () => {
    const log: string[] = [];
    const fake = fakePi();
    await wrapMcpExtension(
      (pi: any) => {
        pi.on("session_start", () => {
          log.push("a");
        });
        const off = pi.on("session_start", () => {
          log.push("b");
        });
        off();
        pi.on("session_start", () => {
          log.push("c");
        });
      },
      { context: "main" },
    )(fake.pi);
    await fake.emit("session_start", {}, notifyingCtx().ctx);
    expect(log).toEqual(["a", "c"]);
  });
});

describe("the notice for a demoted tool in a child session", () => {
  const IDLE_MS = 1000;
  const settled = { type: "agent_settled", aborted: false };
  const both = ["session_start", "mcp_servers_change"];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function loadChild(
    options: { declaredChildren?: "exclude" | "include"; allTools?: unknown[] } = {},
  ) {
    const warnings: string[] = [];
    const kept: any[] = [];
    let shutdowns = 0;
    const fake = fakePi(options.allTools);
    await wrapMcpExtension(
      (pi: any) => {
        pi.on("session_start", (_e: any, ctx: any) => {
          kept.push(ctx);
        });
        pi.on("session_shutdown", () => {
          shutdowns++;
        });
      },
      {
        context: "child",
        declaredChildren: options.declaredChildren ?? "exclude",
        warn: (m) => warnings.push(m),
        idleCloseMs: IDLE_MS,
      },
    )(fake.pi);
    const report = () => kept.at(-1).ui.notify(DEMOTED_REPORT, "warning");
    return { ...fake, warnings, kept, report, shutdowns: () => shutdowns };
  }

  it("sends the child that started the servers one line when upstream reports after the start", async () => {
    const { emit, report, warnings } = await loadChild();
    const first = notifyingCtx();
    await emit("before_agent_start", {}, first.ctx);
    expect(warnings).toEqual([]);
    report();
    expect(first.sent).toEqual([[DEMOTED_REPORT, "warning"]]);
    expect(warnings).toEqual([CHILD_NOTICE]);
  });

  it("sends one line to each child running when the report comes, and none again for a second report", async () => {
    const { emit, report, warnings } = await loadChild();
    await emit("before_agent_start", {}, notifyingCtx().ctx);
    await emit("before_agent_start", {}, notifyingCtx().ctx);
    report();
    expect(warnings).toEqual([CHILD_NOTICE, CHILD_NOTICE]);
    report();
    expect(warnings).toHaveLength(2);
  });

  it("sends a child that settled before the report nothing then, and one line at its next before_agent_start", async () => {
    const { emit, report, warnings } = await loadChild();
    const settledChild = notifyingCtx();
    await emit("before_agent_start", {}, notifyingCtx().ctx);
    await emit("before_agent_start", {}, settledChild.ctx);
    await emit("agent_settled", settled, settledChild.ctx);
    report();
    expect(warnings).toEqual([CHILD_NOTICE]);
    await emit("before_agent_start", {}, settledChild.ctx);
    expect(warnings).toEqual([CHILD_NOTICE, CHILD_NOTICE]);
  });

  it("sends one line to a child that reaches before_agent_start later in the same launch, once", async () => {
    const { emit, report, warnings, kept } = await loadChild();
    await emit("before_agent_start", {}, notifyingCtx().ctx);
    report();
    expect(warnings).toEqual([CHILD_NOTICE]);
    const later = notifyingCtx();
    await emit("before_agent_start", {}, later.ctx);
    expect(warnings).toEqual([CHILD_NOTICE, CHILD_NOTICE]);
    await emit("before_agent_start", {}, later.ctx);
    expect(warnings).toHaveLength(2);
    expect(kept).toHaveLength(1);
    expect(later.sent).toEqual([]);
  });

  it("sends one line per child whichever event carries the report and however often it comes", async () => {
    const warnings: string[] = [];
    const { emit } = await loadReporting(
      { context: "child", declaredChildren: "include", warn: (m) => warnings.push(m) },
      both,
      (ctx) => {
        ctx.ui.notify(DEMOTED_REPORT, "warning");
        ctx.ui.notify(DEMOTED_REPORT, "warning");
      },
    );
    const { ctx } = notifyingCtx();
    await emit("session_start", {}, ctx);
    await emit("mcp_servers_change", {}, ctx);
    await emit("mcp_servers_change", {}, ctx);
    expect(warnings).toEqual([CHILD_NOTICE]);
    await emit("mcp_servers_change", {}, notifyingCtx().ctx);
    expect(warnings).toEqual([CHILD_NOTICE, CHILD_NOTICE]);
  });

  it("sends nothing for a report without a demoted tool, for another level, or for another message", async () => {
    const warnings: string[] = [];
    const { emit } = await loadReporting(
      { context: "child", declaredChildren: "include", warn: (m) => warnings.push(m) },
      both,
      (ctx) => {
        ctx.ui.notify(FAILED_REPORT, "warning");
        ctx.ui.notify(DEMOTED_REPORT, "info");
        ctx.ui.notify("MCP failed to load: boom", "error");
        ctx.ui.notify(DEMOTED_REPORT);
      },
    );
    const { ctx, sent } = notifyingCtx();
    await emit("session_start", {}, ctx);
    await emit("mcp_servers_change", {}, ctx);
    expect(sent).toHaveLength(8);
    expect(warnings).toEqual([]);
  });

  it("sends nothing while the codemode tool is loaded, and one line when a tool of that name cannot reach others", async () => {
    const loaded = await loadChild({ allTools: [CODEMODE_TOOL] });
    await loaded.emit("before_agent_start", {}, notifyingCtx().ctx);
    loaded.report();
    expect(loaded.warnings).toEqual([]);
    await loaded.emit("before_agent_start", {}, notifyingCtx().ctx);
    expect(loaded.warnings).toEqual([]);

    const lookalike = await loadChild({ allTools: [{ name: "codemode" }] });
    await lookalike.emit("before_agent_start", {}, notifyingCtx().ctx);
    lookalike.report();
    expect(lookalike.warnings).toEqual([CHILD_NOTICE]);
  });

  it.each([
    [
      "session_shutdown",
      async (h: Awaited<ReturnType<typeof loadChild>>, first: any) => {
        await h.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, first);
        return notifyingCtx().ctx;
      },
    ],
    [
      "the idle close",
      async (h: Awaited<ReturnType<typeof loadChild>>, first: any) => {
        await h.emit("agent_settled", settled, first);
        await vi.advanceTimersByTimeAsync(IDLE_MS);
        return notifyingCtx().ctx;
      },
    ],
    ["a start for another cwd", async () => notifyingCtx({}, "/other").ctx],
  ])(
    "sends nothing to a child of the next launch when the report came before %s, unless that launch reports too",
    async (_label, close) => {
      const h = await loadChild();
      const first = notifyingCtx().ctx;
      await h.emit("before_agent_start", {}, first);
      h.report();
      expect(h.warnings).toEqual([CHILD_NOTICE]);

      const next = await close(h, first);
      await h.emit("before_agent_start", {}, next);
      expect(h.kept).toHaveLength(2);
      expect(h.warnings).toEqual([CHILD_NOTICE]);

      h.report();
      expect(h.warnings).toEqual([CHILD_NOTICE, CHILD_NOTICE]);
    },
  );

  it("sends nothing to a skipped tool-declaring child, and its own warning stays the only one it gets", async () => {
    const { emit, report, warnings } = await loadChild();
    const declared = notifyingCtx(declaredSessionManager({ allowedTools: ["read"] }));
    await emit("before_agent_start", {}, declared.ctx);
    await emit("before_agent_start", {}, notifyingCtx().ctx);
    report();
    await emit("before_agent_start", {}, declared.ctx);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("pi.childSession.mcp.declaredChildren");
    expect(warnings[1]).toBe(CHILD_NOTICE);
  });

  it("sends nothing for a report sent through the context of a skipped child", async () => {
    const warnings: string[] = [];
    const { emit } = await loadReporting(
      { context: "child", declaredChildren: "exclude", warn: (m) => warnings.push(m) },
      "mcp_servers_change",
      (ctx) => ctx.ui.notify(DEMOTED_REPORT, "warning"),
    );
    const declared = notifyingCtx(declaredSessionManager({ disallowedTools: ["bash"] }));
    await emit("mcp_servers_change", {}, declared.ctx);
    expect(declared.sent).toEqual([[DEMOTED_REPORT, "warning"]]);
    expect(warnings).toEqual([]);
  });

  it("sends a tool-declaring child one line under include, where it is not skipped", async () => {
    const { emit, report, warnings } = await loadChild({ declaredChildren: "include" });
    await emit(
      "before_agent_start",
      {},
      notifyingCtx(declaredSessionManager({ allowedTools: ["read"] })).ctx,
    );
    report();
    expect(warnings).toEqual([CHILD_NOTICE]);
  });
});

describe("MCP tool output cleanup", () => {
  const dirty = "a\u001b[31mred\u001b[0m\u0007b\u0000c\u007fd\te\nf\r\ng\u001b]0;title\u0007h";
  const clean = "aredbcd\te\nf\r\ngh";

  it.each(["main", "child"] as const)(
    "removes ANSI sequences and control characters from MCP results in the %s variant",
    async (variant) => {
      const host: McpHostContext =
        variant === "main"
          ? { context: "main" }
          : { context: "child", declaredChildren: "exclude", warn: () => {} };
      const { emit } = await load(host);
      for (const toolName of [
        "mcp__a__b",
        "list_mcp_resources",
        "read_mcp_resource",
        "list_mcp_resource_templates",
      ]) {
        const [result] = await emit(
          "tool_result",
          {
            type: "tool_result",
            toolName,
            content: [
              { type: "text", text: dirty },
              { type: "image", data: "AAAA", mimeType: "image/png" },
            ],
            isError: false,
          },
          ctxFor("/w"),
        );
        expect(result).toEqual({
          content: [
            { type: "text", text: clean },
            { type: "image", data: "AAAA", mimeType: "image/png" },
          ],
        });
      }
      expect(
        (
          await emit(
            "tool_result",
            { toolName: "bash", content: [{ type: "text", text: dirty }], isError: false },
            ctxFor("/w"),
          )
        )[0],
      ).toBeUndefined();
    },
  );

  it("keeps the structured content when it rewrites the text", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        toolName: "mcp__a__b",
        content: [{ type: "text", text: dirty }],
        structuredContent: { hits: [1] },
        isError: false,
      },
      ctxFor("/w"),
    );
    expect(result).toEqual({
      content: [{ type: "text", text: clean }],
      structuredContent: { hits: [1] },
    });
  });

  it("returns nothing for an MCP result that is already clean, and registers its hook in both variants", async () => {
    for (const host of [
      { context: "main" },
      { context: "child", declaredChildren: "include" },
    ] as McpHostContext[]) {
      const { emit, handlers } = await load(host);
      expect(handlers.get("tool_result")).toHaveLength(1);
      expect(
        (
          await emit(
            "tool_result",
            {
              toolName: "mcp__a__b",
              content: [{ type: "text", text: "ok\tline\n" }],
              isError: false,
            },
            ctxFor("/w"),
          )
        )[0],
      ).toBeUndefined();
    }
  });

  it("sanitizeMcpText keeps tab, line feed and carriage return", () => {
    expect(sanitizeMcpText(dirty)).toBe(clean);
  });
});

describe("names and values", () => {
  it("recognizes MCP server tools and the three resource tools only", () => {
    expect(isMcpToolName("mcp__docs__search")).toBe(true);
    expect(isMcpToolName("list_mcp_resources")).toBe(true);
    expect(isMcpToolName("list_mcp_resource_templates")).toBe(true);
    expect(isMcpToolName("read_mcp_resource")).toBe(true);
    expect(isMcpToolName("mcp_docs_search")).toBe(false);
    expect(isMcpToolName("read")).toBe(false);
  });

  it("reads only include as include", () => {
    expect(resolveDeclaredChildrenMode("include")).toBe("include");
    expect(resolveDeclaredChildrenMode("exclude")).toBe("exclude");
    expect(resolveDeclaredChildrenMode(undefined)).toBe("exclude");
    expect(resolveDeclaredChildrenMode("Include")).toBe("exclude");
    expect(resolveDeclaredChildrenMode(true)).toBe("exclude");
  });
});

describe("calls a tool makes through ctx.executeTool", () => {
  const dirty = "a\u001b[31mred\u001b[0m\u0007b\u0000c";
  const clean = "aredbc";
  const topLevel = { toolCallId: "call-7" };
  const nested = { toolCallId: "call-7/1", parentToolCallId: "call-7" };

  it("blocks an MCP call of a tool-declaring child the same way when another tool makes it", async () => {
    const { emit } = await load({ context: "child", declaredChildren: "exclude", warn: () => {} });
    const declared = ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] }));
    const plain = ctxFor("/w", true, {});
    for (const ids of [topLevel, nested]) {
      const event = { type: "tool_call", toolName: "mcp__docs__search", input: {}, ...ids };
      const [blocked] = await emit("tool_call", event, declared);
      expect(blocked, ids.toolCallId).toMatchObject({ block: true });
      expect((blocked as { reason: string }).reason).toContain(
        "pi.childSession.mcp.declaredChildren",
      );
      expect((await emit("tool_call", event, plain))[0], ids.toolCallId).toBeUndefined();
    }
  });

  it("cleans the text the model reads for a direct call", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "mcp__docs__search",
        content: [{ type: "text", text: dirty }],
        structuredContent: { content: [{ type: "text", text: dirty }], isError: false },
        isError: false,
        ...topLevel,
      },
      ctxFor("/w"),
    );
    expect((result as { content: unknown }).content).toEqual([{ type: "text", text: clean }]);
  });

  it("cleans the structured content a calling tool reads, which carries the server's text", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "read_mcp_resource",
        content: [{ type: "text", text: clean }],
        structuredContent: {
          server: "docs",
          uri: "file:///x",
          contents: [{ uri: "file:///x", text: dirty }],
        },
        isError: false,
        ...nested,
      },
      ctxFor("/w"),
    );
    expect(result).toEqual({
      content: [{ type: "text", text: clean }],
      structuredContent: {
        server: "docs",
        uri: "file:///x",
        contents: [{ uri: "file:///x", text: clean }],
      },
    });
  });

  it("cleans the keys of the structured content as well as its values", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "read_mcp_resource",
        content: [{ type: "text", text: clean }],
        structuredContent: { [`ke${"\u001b"}[31my`]: { [`in${"\u0007"}ner`]: "ok" }, kept: dirty },
        isError: false,
        ...nested,
      },
      ctxFor("/w"),
    );
    expect(result).toEqual({
      content: [{ type: "text", text: clean }],
      structuredContent: { key: { inner: "ok" }, kept: clean },
    });
  });

  it("keeps the later value when two keys become the same once cleaned", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "read_mcp_resource",
        content: [{ type: "text", text: clean }],
        structuredContent: { key: "first", [`ke${"\u001b"}[0my`]: "second" },
        isError: false,
        ...nested,
      },
      ctxFor("/w"),
    );
    expect((result as { structuredContent: unknown }).structuredContent).toEqual({ key: "second" });
  });

  it("returns nothing when neither the text nor the structured content needs cleaning", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "read_mcp_resource",
        content: [{ type: "text", text: clean }],
        structuredContent: { key: { inner: clean } },
        isError: false,
        ...nested,
      },
      ctxFor("/w"),
    );
    expect(result).toBeUndefined();
  });

  it("leaves the structured content of a non-MCP tool alone", async () => {
    const { emit } = await load({ context: "main" });
    const [result] = await emit(
      "tool_result",
      {
        type: "tool_result",
        toolName: "bash",
        content: [{ type: "text", text: dirty }],
        structuredContent: { output: dirty },
        isError: false,
        ...nested,
      },
      ctxFor("/w"),
    );
    expect(result).toBeUndefined();
  });
});

describe("closing the servers of settled children", () => {
  const IDLE_MS = 1000;
  const child: McpHostContext = {
    context: "child",
    declaredChildren: "exclude",
    warn: () => {},
    idleCloseMs: IDLE_MS,
  };
  const settled = { type: "agent_settled", aborted: false };
  const shutdowns = (log: string[]) => log.filter((entry) => entry === "shutdown");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("closes nothing while a child is running, however long it takes", async () => {
    const { log, emit } = await load(child);
    await emit("before_agent_start", {}, ctxFor("/w"));

    await vi.advanceTimersByTimeAsync(10 * 60 * IDLE_MS);

    expect(shutdowns(log)).toEqual([]);
  });

  it("closes the servers once the grace period has passed after the last child settled", async () => {
    const { log, emit } = await load(child);
    const ctx = ctxFor("/w");
    await emit("before_agent_start", {}, ctx);
    await emit("agent_settled", settled, ctx);

    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(shutdowns(log), "the grace period has not passed").toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("closes the servers of an aborted run as well, which settles with aborted set", async () => {
    const { log, emit } = await load(child);
    const ctx = ctxFor("/w");
    await emit("before_agent_start", {}, ctx);
    await emit("agent_settled", { type: "agent_settled", aborted: true }, ctx);

    await vi.advanceTimersByTimeAsync(IDLE_MS);

    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("closes after 60 seconds when the grace period is not overridden", async () => {
    const { log, emit } = await load({
      context: "child",
      declaredChildren: "exclude",
      warn: () => {},
    });
    const ctx = ctxFor("/w");
    await emit("before_agent_start", {}, ctx);
    await emit("agent_settled", settled, ctx);

    await vi.advanceTimersByTimeAsync(CHILD_MCP_IDLE_CLOSE_MS - 1);
    expect(shutdowns(log)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect({ ms: CHILD_MCP_IDLE_CLOSE_MS, shutdowns: shutdowns(log) }).toEqual({
      ms: 60_000,
      shutdowns: ["shutdown"],
    });
  });

  it("keeps the servers when the next child starts within the grace period", async () => {
    const { log, emit } = await load(child);
    const first = ctxFor("/w");
    const second = ctxFor("/w");
    await emit("before_agent_start", {}, first);
    await emit("agent_settled", settled, first);
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);

    await emit("before_agent_start", {}, second);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);

    expect(log, "one start and no shutdown while the second child runs").toEqual([
      "start:/w",
      "inner-bas:1",
      "inner-bas:1",
    ]);

    await emit("agent_settled", settled, second);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("does not close while a second child of the bundle is still running", async () => {
    const { log, emit } = await load(child);
    const first = ctxFor("/w");
    const second = ctxFor("/w");
    await emit("before_agent_start", {}, first);
    await emit("before_agent_start", {}, second);

    await emit("agent_settled", settled, first);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);
    expect(shutdowns(log), "the second child still calls MCP tools").toEqual([]);

    await emit("agent_settled", settled, second);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("starts the servers again for a child that comes after the close", async () => {
    const { log, emit } = await load(child);
    const first = ctxFor("/w");
    await emit("before_agent_start", {}, first);
    await emit("agent_settled", settled, first);
    await vi.advanceTimersByTimeAsync(IDLE_MS);

    await emit("before_agent_start", {}, ctxFor("/w"));

    expect(log.filter((entry) => entry === "shutdown" || entry.startsWith("start:"))).toEqual([
      "start:/w",
      "shutdown",
      "start:/w",
    ]);
  });

  it("closes the servers once for several children settling one after another", async () => {
    const { log, emit } = await load(child);
    for (const ctx of [ctxFor("/w"), ctxFor("/w"), ctxFor("/w")]) {
      await emit("before_agent_start", {}, ctx);
      await emit("agent_settled", settled, ctx);
      await vi.advanceTimersByTimeAsync(IDLE_MS / 2);
    }

    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);

    expect(log.filter((entry) => entry === "shutdown" || entry.startsWith("start:"))).toEqual([
      "start:/w",
      "shutdown",
    ]);
  });

  it("ignores the settling of a session it did not count", async () => {
    const { log, emit } = await load(child);
    await emit("before_agent_start", {}, ctxFor("/w"));

    await emit("agent_settled", settled, ctxFor("/w"));
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);

    expect(shutdowns(log)).toEqual([]);
  });

  it("counts a tool-declaring child under exclude neither as running nor as settled", async () => {
    const { log, emit } = await load(child);
    const declared = ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] }));
    await emit("before_agent_start", {}, declared);
    await emit("agent_settled", settled, declared);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);

    expect(
      log.filter((entry) => entry === "shutdown" || entry.startsWith("start:")),
      "no server was started for it, so none is closed",
    ).toEqual([]);

    await emit("before_agent_start", {}, ctxFor("/w"));
    await emit("agent_settled", settled, declared);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);
    expect(shutdowns(log), "the running child is not made idle by the other one settling").toEqual(
      [],
    );
  });

  it("closes the servers of a tool-declaring child under include only after it has settled", async () => {
    const { log, emit } = await load({ ...child, declaredChildren: "include" });
    const declared = ctxFor("/w", true, declaredSessionManager({ allowedTools: ["read"] }));
    await emit("before_agent_start", {}, declared);

    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);
    expect(shutdowns(log)).toEqual([]);

    await emit("agent_settled", settled, declared);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("cancels the pending close when the runtime shuts down, so the servers close once", async () => {
    const { log, emit } = await load(child);
    const ctx = ctxFor("/w");
    await emit("before_agent_start", {}, ctx);
    await emit("agent_settled", settled, ctx);

    await emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctx);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);

    expect(shutdowns(log)).toEqual(["shutdown"]);
  });

  it("waits for a close in progress before it starts the servers for the next child", async () => {
    const order: string[] = [];
    let finishClose!: () => void;
    const slowClose = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    const fake = fakePi();
    await wrapMcpExtension((pi: any) => {
      pi.on("session_start", () => {
        order.push("start");
      });
      pi.on("session_shutdown", async () => {
        order.push("closing");
        await slowClose;
        order.push("closed");
      });
    }, child)(fake.pi);
    const first = ctxFor("/w");
    await fake.emit("before_agent_start", {}, first);
    await fake.emit("agent_settled", settled, first);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(order).toEqual(["start", "closing"]);

    const next = fake.emit("before_agent_start", {}, ctxFor("/w"));
    await vi.advanceTimersByTimeAsync(0);
    expect(order, "the old servers are still closing").toEqual(["start", "closing"]);

    finishClose();
    await next;
    expect(order).toEqual(["start", "closing", "closed", "start"]);
  });

  it("logs a failing close and starts the servers again for the next child", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const order: string[] = [];
    let failures = 1;
    const fake = fakePi();
    await wrapMcpExtension((pi: any) => {
      pi.on("session_start", () => {
        order.push("start");
      });
      pi.on("session_shutdown", async () => {
        order.push("shutdown");
        if (failures-- > 0) throw new Error("close failed");
      });
    }, child)(fake.pi);
    const first = ctxFor("/w");
    await fake.emit("before_agent_start", {}, first);
    await fake.emit("agent_settled", settled, first);

    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await fake.emit("before_agent_start", {}, ctxFor("/w"));

    expect(order).toEqual(["start", "shutdown", "start"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("did not close"), expect.any(Error));
  });

  it("registers agent_settled for children only", async () => {
    const asChild = await load(child);
    const asMain = await load({ context: "main" });
    expect({
      child: asChild.handlers.has("agent_settled"),
      main: asMain.handlers.has("agent_settled"),
    }).toEqual({ child: true, main: false });
  });
});

describe("the sign-in link of /mcp login", () => {
  afterEach(() => {
    upstream.create = undefined;
  });

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  async function signInCommand(leftToPage: boolean) {
    const gates = new Map<string, ReturnType<typeof deferred>>();
    upstream.create = (options) => (pi) => {
      pi.registerCommand("mcp", {
        handler: async (args: string, ctx: any) => {
          const name = args.split(" ")[1]!;
          if (name !== "silent") options.openUrl(`https://auth.example.com/${name}`);
          await gates.get(name)?.promise;
          await ctx.ui.input(name, "placeholder");
        },
      });
    };
    const fake = fakePi();
    await createStudioMcpExtension({ context: "main" }, { openUrl: () => leftToPage })(fake.pi);
    const links: Array<[string, unknown]> = [];
    const ui = createExtensionUIContext({
      inputViaWebView: async (title: string, ...rest: unknown[]) => {
        links.push([title, rest[5]]);
        return null;
      },
    } as never);
    const run = (name: string) => fake.run("mcp", `login ${name}`, { cwd: "/w", ui });
    return { run, links, gates };
  }

  it("puts the URL left to the page on the input dialog", async () => {
    const { run, links } = await signInCommand(true);

    await run("docs");

    expect(links).toEqual([["docs", { url: "https://auth.example.com/docs" }]]);
  });

  it("adds no link when the host opened the URL, or when no URL was handed out", async () => {
    const opened = await signInCommand(false);
    await opened.run("docs");
    const left = await signInCommand(true);
    await left.run("silent");

    expect(opened.links).toEqual([["docs", undefined]]);
    expect(left.links).toEqual([["silent", undefined]]);
  });

  it("keeps the URL of each of two calls that overlap", async () => {
    const { run, links, gates } = await signInCommand(true);
    gates.set("first", deferred());
    gates.set("second", deferred());

    const first = run("first");
    const second = run("second");
    gates.get("first")!.resolve();
    await first;
    gates.get("second")!.resolve();
    await second;

    expect(links).toEqual([
      ["first", { url: "https://auth.example.com/first" }],
      ["second", { url: "https://auth.example.com/second" }],
    ]);
  });
});
