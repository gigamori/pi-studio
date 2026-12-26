import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import {
  WorktreeBindingRegistry,
  type BindingRequestOutcome,
} from "./worktree-binding-registry.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import {
  addWorktree,
  initRepo,
  makeFixture,
  removeTree,
  type Fixture,
} from "./worktree-binding-test-support.ts";

let fx: Fixture;
let ownRepo: string;
let ownWorktree: string;

beforeAll(() => {
  fx = makeFixture("worktree-binding-command-");
  ownRepo = join(fx.root, "own");
  initRepo(ownRepo);
  ownWorktree = addWorktree(ownRepo, join(ownRepo, ".worktrees", "x"), "x");
}, 60_000);

afterAll(async () => {
  await removeTree(fx.root);
});

interface Command {
  description: string;
  handler: (args: string, ctx: any) => Promise<void>;
}

interface InputEventResult {
  action: string;
  text?: string;
}

type InputHandler = (event: any, ctx: any) => Promise<InputEventResult | undefined>;

interface SendOptions {
  cwd?: string;
  confirm?: boolean;
  source?: string;
  streamingBehavior?: "steer" | "followUp";
}

interface Harness {
  run: (args: string, options?: { cwd?: string; confirm?: boolean }) => Promise<void>;
  send: (text: string, options?: SendOptions) => Promise<InputEventResult | undefined>;
  inputHandlers: InputHandler[];
  requests: { sessionId: string; data: unknown }[];
  notices: { message: string; type?: string }[];
  confirms: { title: string; message: string }[];
  sessionManager: SessionManager;
  commands: Map<string, Command>;
}

function load(options: {
  context?: "main" | "child";
  outcome?: BindingRequestOutcome;
  withRegistry?: boolean;
}): Harness {
  const commands = new Map<string, Command>();
  const requests: Harness["requests"] = [];
  const notices: Harness["notices"] = [];
  const confirms: Harness["confirms"] = [];
  const registry =
    options.withRegistry === false
      ? undefined
      : new WorktreeBindingRegistry({
          requestBinding: (sessionId, data) => {
            requests.push({ sessionId, data });
            return options.outcome ?? "written";
          },
        });
  const inputHandlers: InputHandler[] = [];
  const pi: any = {
    on: (event: string, handler: InputHandler) => {
      if (event === "input") inputHandlers.push(handler);
    },
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    registerTool: () => {},
  };
  void createWorktreeBindingExtension({ context: options.context ?? "main", registry })(pi);
  const sessionManager = SessionManager.inMemory(fx.root);
  const contextOf = (runOptions: { cwd?: string; confirm?: boolean }) => ({
    cwd: runOptions.cwd ?? fx.root,
    hasUI: true,
    sessionManager,
    ui: {
      notify: (message: string, type?: string) => notices.push({ message, type }),
      confirm: async (title: string, message: string) => {
        confirms.push({ title, message });
        return runOptions.confirm ?? true;
      },
    },
  });
  const run: Harness["run"] = async (args, runOptions = {}) => {
    const command = commands.get("worktree");
    if (!command) throw new Error("no /worktree command registered");
    await command.handler(args, contextOf(runOptions));
  };
  const send: Harness["send"] = async (inputText, sendOptions = {}) => {
    const handler = inputHandlers[0];
    if (!handler) throw new Error("no input handler registered");
    return handler(
      {
        type: "input",
        text: inputText,
        source: sendOptions.source ?? "interactive",
        streamingBehavior: sendOptions.streamingBehavior,
      },
      contextOf(sendOptions),
    );
  };
  return { run, send, inputHandlers, requests, notices, confirms, sessionManager, commands };
}

const text = (harness: Harness): string => harness.notices.map((n) => n.message).join("\n");

describe("the /worktree command of the binding extension", () => {
  it("is registered for a main session and not for a child", () => {
    expect(load({}).commands.has("worktree")).toBe(true);
    expect(load({ context: "child" }).commands.has("worktree")).toBe(false);
  });

  it("shows the current binding and the usage when it has no argument, and changes nothing", async () => {
    const unbound = load({});
    await unbound.run("");
    expect(text(unbound)).toContain("Not bound");
    expect(text(unbound)).toContain("/worktree none");

    const bound = load({});
    bound.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
      root: fx.b,
      commonDir: fx.commonDir,
    });
    await bound.run("   ");
    expect(text(bound)).toContain(fx.b);
    expect(text(bound)).toContain("branch b");

    const stopped = load({});
    stopped.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
      root: join(fx.root, "gone"),
      commonDir: fx.commonDir,
    });
    await stopped.run("");
    expect(text(stopped)).toContain("was not found");

    for (const harness of [unbound, bound, stopped]) {
      expect(harness.requests).toEqual([]);
      expect(harness.confirms).toEqual([]);
    }
  });

  it("asks the host to bind the session to the worktree named, by the session's id", async () => {
    const harness = load({});
    await harness.run(join("wt", "b"));
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.sessionId).toBe(harness.sessionManager.getSessionId());
    expect(harness.requests[0]!.data).toMatchObject({ root: fx.b });
    expect(text(harness)).toContain("Bound to");
    expect(text(harness)).toContain(fx.b);
    expect(text(harness)).toContain("branch b");
    expect(harness.confirms).toEqual([]);
  });

  it("asks the host to unbind for none", async () => {
    const harness = load({});
    await harness.run("none");
    expect(harness.requests.map((r) => r.data)).toEqual([{ root: null }]);
    expect(text(harness)).toContain("Unbound");
  });

  it("says the binding waits for the end of the turn when the host defers it", async () => {
    const harness = load({ outcome: "deferred" });
    await harness.run(join("wt", "b"));
    expect(text(harness)).toContain("after the current turn");
    expect(text(harness)).not.toContain("Bound to");
  });

  it("says so, and asks the host nothing more, when the host cannot change the binding", async () => {
    const harness = load({ outcome: "unavailable" });
    await harness.run(join("wt", "b"));
    expect(harness.notices.at(-1)).toMatchObject({ type: "error" });
    expect(text(harness)).not.toContain("Bound to");
    const withoutRegistry = load({ withRegistry: false });
    await withoutRegistry.run(join("wt", "b"));
    expect(withoutRegistry.notices.at(-1)).toMatchObject({ type: "error" });
  });

  it("tells why a path cannot be a binding and asks the host nothing", async () => {
    const harness = load({});
    await harness.run("no-such-dir");
    await harness.run("_projects");
    await harness.run(fx.root);
    await harness.run(join(fx.root, ".."));
    await harness.run(fx.b, { cwd: fx.projects });
    expect(harness.requests).toEqual([]);
    expect(harness.notices).toHaveLength(5);
    expect(
      harness.notices.every((n) => n.type === "error" && n.message.includes("[worktree]")),
    ).toBe(true);
  });

  it("treats null as a path, not as unbinding, and refuses it when no such path exists", async () => {
    const harness = load({});
    await harness.run("null");
    expect(harness.requests).toEqual([]);
    expect(harness.notices).toHaveLength(1);
    expect(harness.notices[0]).toMatchObject({ type: "error" });
    expect(harness.notices[0]!.message).toContain("[worktree]");
    expect(harness.notices[0]!.message).toContain("null");
  });

  it("asks a human first when the worktree belongs to the repository the session runs in", async () => {
    const harness = load({});
    await harness.run(join(".worktrees", "x"), { cwd: ownRepo });
    expect(harness.confirms).toHaveLength(1);
    expect(harness.confirms[0]!.message).toContain(ownWorktree);
    expect(harness.confirms[0]!.message).toContain("untracked");
    expect(harness.confirms[0]!.message).toContain("nested inside this one are not redirected");
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.data).toMatchObject({ root: ownWorktree });
  });

  it("binds nothing when the human declines that question", async () => {
    const harness = load({});
    await harness.run(join(".worktrees", "x"), { cwd: ownRepo, confirm: false });
    expect(harness.confirms).toHaveLength(1);
    expect(harness.requests).toEqual([]);
    expect(text(harness)).toContain("Binding cancelled");
  });

  it("asks no question for a worktree of another repository, or to unbind", async () => {
    const harness = load({});
    await harness.run(join("wt", "b"));
    await harness.run("none", { cwd: ownRepo });
    expect(harness.confirms).toEqual([]);
    expect(harness.requests).toHaveLength(2);
  });
});

describe("the wt: line of the input handler of the binding extension", () => {
  const rel = join("wt", "b");

  it("is registered for a main session and not for a child", () => {
    expect(load({}).inputHandlers).toHaveLength(1);
    expect(load({ context: "child" }).inputHandlers).toEqual([]);
  });

  it("binds like /worktree does and sends the message without the line", async () => {
    const viaCommand = load({});
    await viaCommand.run(rel);
    const harness = load({});
    const result = await harness.send(`wt:${rel}\nContinue the work from the handoff.`);
    expect(result).toEqual({ action: "transform", text: "Continue the work from the handoff." });
    expect(harness.requests).toEqual(
      viaCommand.requests.map((r) => ({
        ...r,
        sessionId: harness.sessionManager.getSessionId(),
      })),
    );
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.data).toMatchObject({ root: fx.b });
    expect(text(viaCommand)).toContain("Takes effect from the next prompt.");
    expect(
      harness.notices,
      "the wt: line binds before the model reads its own message, so only the timing sentence differs",
    ).toEqual(
      viaCommand.notices.map((n) => ({
        ...n,
        message: n.message.replace(
          "Takes effect from the next prompt.",
          "Takes effect from this message.",
        ),
      })),
    );
    expect(text(harness)).toContain("Bound to");
    expect(harness.confirms).toEqual([]);
  });

  it("takes the whole line after wt: as the path, trimmed, and keeps the rest as it is", async () => {
    const harness = load({});
    const result = await harness.send(`wt:  ${fx.b}  \r\nfirst\n\n  second\n`);
    expect(result).toEqual({ action: "transform", text: "first\n\n  second\n" });
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.data).toMatchObject({ root: fx.b });
    const spaced = load({});
    const spacedResult = await spaced.send("wt:some dir/with space\nbody");
    expect(spacedResult).toEqual({ action: "transform", text: "body" });
    expect(spaced.requests).toEqual([]);
    expect(text(spaced)).toContain("with space");
  });

  it("unbinds for none, as /worktree none does", async () => {
    const harness = load({});
    const result = await harness.send("wt:none\nbody");
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.requests.map((r) => r.data)).toEqual([{ root: null }]);
    expect(text(harness)).toContain("[worktree] Unbound. Takes effect from this message.");
  });

  it("treats wt: null as a path, not as unbinding, and refuses it when no such path exists", async () => {
    const harness = load({});
    const result = await harness.send("wt:null\nbody");
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.requests).toEqual([]);
    expect(harness.notices).toHaveLength(1);
    expect(harness.notices[0]).toMatchObject({ type: "error" });
    expect(harness.notices[0]!.message).toContain("[worktree]");
    expect(harness.notices[0]!.message).toContain("null");
  });

  it("strips the line while a turn runs and says the binding waits for its end", async () => {
    for (const streamingBehavior of ["steer", "followUp"] as const) {
      const harness = load({ outcome: "deferred" });
      const result = await harness.send(`wt:${rel}\nbody`, { streamingBehavior });
      expect(result).toEqual({ action: "transform", text: "body" });
      expect(harness.requests).toHaveLength(1);
      expect(text(harness)).toContain("after the current turn");
      expect(text(harness)).not.toContain("Bound to");
    }
  });

  it("does not interpret the line when nothing follows it", async () => {
    for (const input of [`wt:${rel}`, `wt:${rel}\n`, `wt:${rel}\r\n  \n\t\n`]) {
      const harness = load({});
      expect(await harness.send(input)).toBeUndefined();
      expect(harness.requests).toEqual([]);
      expect(harness.notices).toEqual([]);
      expect(harness.confirms).toEqual([]);
    }
  });

  it("does not interpret text that does not start with wt: on its first line", async () => {
    const inputs = [
      `Continue.\nwt:${rel}\nbody`,
      ` wt:${rel}\nbody`,
      `see wt:${rel}\nbody`,
      `\nwt:${rel}\nbody`,
      "wt:\nbody",
      "/worktree none",
    ];
    for (const input of inputs) {
      const harness = load({});
      expect(await harness.send(input)).toBeUndefined();
      expect(harness.requests).toEqual([]);
      expect(harness.notices).toEqual([]);
    }
  });

  it("strips the line, binds nothing and points to /worktree when the path cannot be bound", async () => {
    const harness = load({});
    const result = await harness.send("wt:no-such-dir\nbody");
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.requests).toEqual([]);
    expect(harness.confirms).toEqual([]);
    expect(harness.notices).toHaveLength(1);
    expect(harness.notices[0]).toMatchObject({ type: "error" });
    expect(harness.notices[0]!.message).toContain("[worktree]");
    expect(harness.notices[0]!.message).toContain("no-such-dir");
    expect(harness.notices[0]!.message).toContain("/worktree <path>");
  });

  it("asks a human first for the worktree of the repository the session runs in", async () => {
    const harness = load({});
    const result = await harness.send(`wt:${join(".worktrees", "x")}\nbody`, { cwd: ownRepo });
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.confirms).toHaveLength(1);
    expect(harness.confirms[0]!.message).toContain(ownWorktree);
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.data).toMatchObject({ root: ownWorktree });
  });

  it("strips the line, binds nothing and points to /worktree when that question is declined", async () => {
    const harness = load({});
    const result = await harness.send(`wt:${join(".worktrees", "x")}\nbody`, {
      cwd: ownRepo,
      confirm: false,
    });
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.confirms).toHaveLength(1);
    expect(harness.requests).toEqual([]);
    expect(text(harness)).toContain("Binding cancelled");
    expect(text(harness)).toContain("/worktree <path>");
  });

  it("strips the line and says so when the host cannot change the binding", async () => {
    const unavailable = load({ outcome: "unavailable" });
    expect(await unavailable.send(`wt:${rel}\nbody`)).toEqual({
      action: "transform",
      text: "body",
    });
    expect(unavailable.notices.at(-1)).toMatchObject({ type: "error" });
    const withoutRegistry = load({ withRegistry: false });
    expect(await withoutRegistry.send(`wt:${rel}\nbody`)).toEqual({
      action: "transform",
      text: "body",
    });
    expect(withoutRegistry.notices.at(-1)).toMatchObject({ type: "error" });
    expect(withoutRegistry.notices.at(-1)!.message).toContain("cannot change the binding");
  });

  it("leaves a message an extension sent as it is", async () => {
    const harness = load({});
    const result = await harness.send(`wt:${rel}\nbody`, { source: "extension" });
    expect(result).toBeUndefined();
    expect(harness.requests).toEqual([]);
    expect(harness.notices).toEqual([]);
    expect(harness.confirms).toEqual([]);
  });

  it("interprets a message that came over rpc as it does one typed in the composer", async () => {
    const harness = load({});
    const result = await harness.send(`wt:${rel}\nbody`, { source: "rpc" });
    expect(result).toEqual({ action: "transform", text: "body" });
    expect(harness.requests).toHaveLength(1);
  });
});
