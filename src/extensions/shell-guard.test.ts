import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => {
  const state: { config: Record<string, unknown> } = { config: {} };
  return {
    workspace: {
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    window: { showWarningMessage: vi.fn() },
    __setConfig: (config: Record<string, unknown>) => {
      state.config = config;
    },
  };
});

vi.mock("@earendil-works/pi-coding-agent", () => {
  const shellState: { path: string; throws: boolean; lastArg: string | undefined } = {
    path: "C:\\Program Files\\Git\\bin\\bash.exe",
    throws: false,
    lastArg: undefined,
  };
  return {
    getShellConfig: (customShellPath?: string) => {
      shellState.lastArg = customShellPath;
      if (shellState.throws) throw new Error("No bash shell found.");
      if (customShellPath) return { shell: customShellPath, args: ["-c"] };
      return { shell: shellState.path, args: ["-c"] };
    },
    __shellState: shellState,
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const dllPaths = new Set<string>();
  return {
    ...actual,
    existsSync: (p: string) => dllPaths.has(String(p)) || actual.existsSync(p),
    __dllPaths: dllPaths,
  };
});

await import("../vscode-platform.ts");
const { isMsysRuntime, shellGuardExtension, createShellGuardExtension, evaluateShellGuard } =
  await import("./shell-guard.ts");
const vscodeMock = (await import("vscode")) as unknown as {
  __setConfig: (config: Record<string, unknown>) => void;
};
const piCodingAgentMock = (await import("@earendil-works/pi-coding-agent")) as unknown as {
  __shellState: { path: string; throws: boolean; lastArg: string | undefined };
};
const fsMock = (await import("node:fs")) as unknown as { __dllPaths: Set<string> };
const GIT_BASH_DLL = path.join(
  path.dirname(path.dirname("C:\\Program Files\\Git\\bin\\bash.exe")),
  "usr",
  "bin",
  "msys-2.0.dll",
);

describe("isMsysRuntime (R-H2 — msys-2.0.dll probe, not classifyShell)", () => {
  it("same-dir dll (usr/bin layout — MSYS2 standard, and Git for Windows' `where bash.exe` PATH-fallback result)", () => {
    const shell = "C:\\Program Files\\Git\\usr\\bin\\bash.exe";
    const dllHere = path.join(path.dirname(shell), "msys-2.0.dll");
    expect(isMsysRuntime(shell, (p) => p === dllHere)).toBe(true);
  });

  it("../usr/bin dll (bin/ shim layout — Git for Windows' preferred candidate, AND PortableGit)", () => {
    const shell = "C:\\Program Files\\Git\\bin\\bash.exe";
    const dllInParentUsrBin = path.join(
      path.dirname(path.dirname(shell)),
      "usr",
      "bin",
      "msys-2.0.dll",
    );
    expect(isMsysRuntime(shell, (p) => p === dllInParentUsrBin)).toBe(true);
  });

  it("PortableGit layout (no 'git'/'msys'/'mingw' path segment — classifyShell would call this unknown)", () => {
    const shell = "D:\\tools\\PortableGit\\bin\\bash.exe";
    const dllInParentUsrBin = path.join(
      path.dirname(path.dirname(shell)),
      "usr",
      "bin",
      "msys-2.0.dll",
    );
    expect(isMsysRuntime(shell, (p) => p === dllInParentUsrBin)).toBe(true);
  });

  it("no dll in either candidate location → false (WSL/Cygwin/unknown)", () => {
    const shell = "C:\\Windows\\System32\\bash.exe";
    expect(isMsysRuntime(shell, () => false)).toBe(false);
  });

  it("Cygwin (cygwin1.dll present, but not msys-2.0.dll) → false", () => {
    const shell = "C:\\cygwin64\\bin\\bash.exe";
    const cygwinDll = path.join(path.dirname(shell), "cygwin1.dll");
    expect(isMsysRuntime(shell, (p) => p === cygwinDll)).toBe(false);
  });

  it("default `exists` argument reads node:fs existsSync (no crash when omitted)", () => {
    fsMock.__dllPaths.clear();
    expect(isMsysRuntime("Z:\\does\\not\\exist\\bash.exe")).toBe(false);
  });
});

describe("evaluateShellGuard (the verdict the bash tool and /bash share)", () => {
  function arrange(shellPath: string, config: Record<string, unknown> = {}, withDll = false) {
    vscodeMock.__setConfig(config);
    piCodingAgentMock.__shellState.path = shellPath;
    piCodingAgentMock.__shellState.throws = false;
    fsMock.__dllPaths.clear();
    if (withDll) fsMock.__dllPaths.add(GIT_BASH_DLL);
  }

  it("passes on any platform but win32, whatever the shell", () => {
    arrange("C:\\Windows\\System32\\bash.exe");
    expect(evaluateShellGuard({}, "linux")).toEqual({ kind: "pass" });
    expect(evaluateShellGuard({}, "darwin")).toEqual({ kind: "pass" });
  });

  it("passes on win32 for an MSYS-family shell", () => {
    arrange("C:\\Program Files\\Git\\bin\\bash.exe", {}, true);
    expect(evaluateShellGuard({}, "win32")).toEqual({ kind: "pass" });
  });

  it("blocks on win32 for any other shell by default, naming the setting that allows it", () => {
    arrange("C:\\Windows\\System32\\bash.exe");
    const verdict = evaluateShellGuard({}, "win32");
    expect(verdict.kind).toBe("block");
    expect(verdict).toMatchObject({ reason: expect.stringContaining("pi.shellGuard.nonGitBash") });
  });

  it("only warns, and says so, when the policy is warn", () => {
    arrange("C:\\Windows\\System32\\bash.exe", { "shellGuard.nonGitBash": "warn" });
    const verdict = evaluateShellGuard({}, "win32");
    expect(verdict.kind).toBe("warn");
    expect(verdict).toMatchObject({ reason: expect.stringContaining('is set to "warn"') });
  });

  it("judges the shell pi will use when the caller names it, not the VS Code setting", () => {
    arrange("C:\\Program Files\\Git\\bin\\bash.exe", {}, true);
    evaluateShellGuard({ getEffectiveShellPath: () => "D:\\other\\bash.exe" }, "win32");
    expect(piCodingAgentMock.__shellState.lastArg).toBe("D:\\other\\bash.exe");
  });

  it("passes when no bash can be found at all, because the tool fails on its own then", () => {
    arrange("C:\\Windows\\System32\\bash.exe");
    piCodingAgentMock.__shellState.throws = true;
    expect(evaluateShellGuard({}, "win32")).toEqual({ kind: "pass" });
  });
});

describe("shellGuardExtension (layer 1 — always-on Windows MSYS gate)", () => {
  function makePi() {
    const handlers: Array<
      (
        event: { toolName: string },
        ctx: { hasUI: boolean; ui: { notify: ReturnType<typeof vi.fn> } },
      ) => Promise<unknown>
    > = [];
    return {
      on: (evt: string, handler: (typeof handlers)[number]) => {
        if (evt === "tool_call") handlers.push(handler);
      },
      fireToolCall: (
        toolName: string,
        ctx: { hasUI: boolean; ui: { notify: ReturnType<typeof vi.fn> } },
      ) => Promise.all(handlers.map((h) => h({ toolName }, ctx))).then((rs) => rs.find((r) => r)),
    };
  }

  async function withPlatform<T>(platform: NodeJS.Platform, fn: () => T | Promise<T>): Promise<T> {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    try {
      return await fn();
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  }

  it("non-win32 → no-op (registers no tool_call handler)", async () => {
    await withPlatform("linux", async () => {
      vscodeMock.__setConfig({});
      piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      const pi = makePi();
      shellGuardExtension(pi as never);
      const result = await pi.fireToolCall("bash", { hasUI: false, ui: { notify: vi.fn() } });
      expect(result).toBeUndefined();
    });
  });

  it("MSYS shell resolved (dll present) → bash tool_call passes through", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({ "shellGuard.nonGitBash": "block" });
      piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      fsMock.__dllPaths.add(GIT_BASH_DLL);
      const pi = makePi();
      shellGuardExtension(pi as never);
      const result = await pi.fireToolCall("bash", { hasUI: false, ui: { notify: vi.fn() } });
      expect(result).toBeUndefined();
    });
  });

  it("non-MSYS shell (WSL path, no dll) + policy=block (default) → bash tool_call is blocked", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({});
      piCodingAgentMock.__shellState.path = "C:\\Windows\\System32\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      const pi = makePi();
      shellGuardExtension(pi as never);
      const result = await pi.fireToolCall("bash", { hasUI: false, ui: { notify: vi.fn() } });
      expect(result).toEqual({
        block: true,
        reason: expect.stringContaining("pi.shellGuard.nonGitBash"),
      });
    });
  });

  it("non-MSYS shell + policy=warn → passes through, notifies once (not every call)", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({ "shellGuard.nonGitBash": "warn" });
      piCodingAgentMock.__shellState.path = "C:\\Windows\\System32\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      const pi = makePi();
      shellGuardExtension(pi as never);
      const notify = vi.fn();
      const ctx = { hasUI: true, ui: { notify } };
      const r1 = await pi.fireToolCall("bash", ctx);
      const r2 = await pi.fireToolCall("bash", ctx);
      expect(r1).toBeUndefined();
      expect(r2).toBeUndefined();
      expect(notify).toHaveBeenCalledTimes(1);
    });
  });

  it("warn-mode message does not tell a user who already set warn to set warn (2026-08-07 wording fix)", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({ "shellGuard.nonGitBash": "warn" });
      piCodingAgentMock.__shellState.path = "C:\\Windows\\System32\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      const pi = makePi();
      const notify = vi.fn();
      shellGuardExtension(pi as never);
      await pi.fireToolCall("bash", { hasUI: true, ui: { notify } });
      const message = notify.mock.calls[0]?.[0] as string;
      expect(message).not.toContain('Set "pi.shellGuard.nonGitBash" to "warn"');
      expect(message).toContain("Allowed because");
      expect(message).toContain('"pi.shellGuard.nonGitBash" is set to "warn"');
    });
  });

  it("no bash found at all (getShellConfig throws) → no-op, nothing to gate", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({});
      piCodingAgentMock.__shellState.throws = true;
      const pi = makePi();
      shellGuardExtension(pi as never);
      const result = await pi.fireToolCall("bash", { hasUI: false, ui: { notify: vi.fn() } });
      expect(result).toBeUndefined();
    });
  });

  it("passes the configured pi.shellPath through to getShellConfig (R-M4 — same resolution as the bash tool)", async () => {
    await withPlatform("win32", () => {
      vscodeMock.__setConfig({ shellPath: "~/custom-bash.exe" });
      piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      piCodingAgentMock.__shellState.lastArg = undefined;
      fsMock.__dllPaths.clear();
      const pi = makePi();
      shellGuardExtension(pi as never);
      expect(piCodingAgentMock.__shellState.lastArg).not.toContain("~");
      expect(piCodingAgentMock.__shellState.lastArg).toContain("custom-bash.exe");
    });
  });

  it("non-bash tool_call is ignored regardless of policy", async () => {
    await withPlatform("win32", async () => {
      vscodeMock.__setConfig({ "shellGuard.nonGitBash": "block" });
      piCodingAgentMock.__shellState.path = "C:\\Windows\\System32\\bash.exe";
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      const pi = makePi();
      shellGuardExtension(pi as never);
      const result = await pi.fireToolCall("read", { hasUI: false, ui: { notify: vi.fn() } });
      expect(result).toBeUndefined();
    });
  });

  describe("effective shellPath overrides the VS Code setting (B-2)", () => {
    it("VS Code setting empty but SettingsManager holds a non-MSYS shell → blocks", async () => {
      await withPlatform("win32", async () => {
        vscodeMock.__setConfig({});
        piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
        piCodingAgentMock.__shellState.throws = false;
        fsMock.__dllPaths.clear();
        fsMock.__dllPaths.add("C:\\Program Files\\Git\\usr\\bin\\msys-2.0.dll");
        const pi = makePi();
        createShellGuardExtension({
          getEffectiveShellPath: () => "C:\\Windows\\System32\\cmd.exe",
        })(pi as never);
        const result = await pi.fireToolCall("bash", { hasUI: false, ui: { notify: vi.fn() } });
        expect(result).toEqual({
          block: true,
          reason: expect.stringContaining("cmd.exe"),
        });
      });
    });

    it("the injected value is what reaches getShellConfig, not the VS Code setting", () => {
      withPlatform("win32", () => {
        vscodeMock.__setConfig({ shellPath: "C:\\from\\vscode\\bash.exe" });
        piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
        piCodingAgentMock.__shellState.throws = false;
        piCodingAgentMock.__shellState.lastArg = undefined;
        fsMock.__dllPaths.clear();
        const pi = makePi();
        createShellGuardExtension({
          getEffectiveShellPath: () => "C:\\from\\settings-manager\\bash.exe",
        })(pi as never);
        expect(piCodingAgentMock.__shellState.lastArg).toBe("C:\\from\\settings-manager\\bash.exe");
      });
    });

    it("injected undefined means 'unset' — auto-detection applies, VS Code value ignored", () => {
      withPlatform("win32", () => {
        vscodeMock.__setConfig({ shellPath: "C:\\Windows\\System32\\cmd.exe" });
        piCodingAgentMock.__shellState.path = "C:\\Program Files\\Git\\bin\\bash.exe";
        piCodingAgentMock.__shellState.throws = false;
        piCodingAgentMock.__shellState.lastArg = "sentinel";
        fsMock.__dllPaths.clear();
        fsMock.__dllPaths.add("C:\\Program Files\\Git\\usr\\bin\\msys-2.0.dll");
        const pi = makePi();
        createShellGuardExtension({ getEffectiveShellPath: () => undefined })(pi as never);
        expect(piCodingAgentMock.__shellState.lastArg).toBeUndefined();
      });
    });

    it("no injection → falls back to the VS Code setting (prior behaviour preserved)", () => {
      withPlatform("win32", () => {
        vscodeMock.__setConfig({ shellPath: "C:\\from\\vscode\\bash.exe" });
        piCodingAgentMock.__shellState.throws = false;
        piCodingAgentMock.__shellState.lastArg = undefined;
        fsMock.__dllPaths.clear();
        const pi = makePi();
        createShellGuardExtension()(pi as never);
        expect(piCodingAgentMock.__shellState.lastArg).toBe("C:\\from\\vscode\\bash.exe");
      });
    });
  });
});

describe("shellGuardExtension — calls a tool makes through ctx.executeTool", () => {
  async function toolCallOnWin32(config: Record<string, unknown>, shellPath: string) {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      vscodeMock.__setConfig(config);
      piCodingAgentMock.__shellState.path = shellPath;
      piCodingAgentMock.__shellState.throws = false;
      fsMock.__dllPaths.clear();
      let handler: any;
      createShellGuardExtension()({
        on: (evt: string, h: any) => {
          if (evt === "tool_call") handler = h;
        },
      } as never);
      return handler;
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  }

  const ctx = { hasUI: false, ui: { notify: vi.fn() } };
  const topLevel = { toolCallId: "call-4" };
  const nested = { toolCallId: "call-4/1", parentToolCallId: "call-4" };

  it("blocks a bash call on a non-MSYS shell the same way when another tool makes it", async () => {
    const handler = await toolCallOnWin32({}, "C:\\Windows\\System32\\bash.exe");
    const top = await handler(
      { type: "tool_call", toolName: "bash", input: { command: "ls" }, ...topLevel },
      ctx,
    );
    expect(top).toEqual({
      block: true,
      reason: expect.stringContaining("pi.shellGuard.nonGitBash"),
    });
    expect(
      await handler(
        { type: "tool_call", toolName: "bash", input: { command: "ls" }, ...nested },
        ctx,
      ),
    ).toEqual(top);
    expect(
      await handler({ type: "tool_call", toolName: "read", input: { path: "a" }, ...nested }, ctx),
    ).toBeUndefined();
  });

  it("warns once and lets bash calls through under warn, whether the model or another tool makes them", async () => {
    const handler = await toolCallOnWin32(
      { "shellGuard.nonGitBash": "warn" },
      "C:\\Windows\\System32\\bash.exe",
    );
    const notify = vi.fn();
    const ui = { hasUI: true, ui: { notify } };
    expect(
      await handler(
        { type: "tool_call", toolName: "bash", input: { command: "ls" }, ...nested },
        ui,
      ),
    ).toBeUndefined();
    expect(
      await handler(
        { type: "tool_call", toolName: "bash", input: { command: "ls" }, ...topLevel },
        ui,
      ),
    ).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
