import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", async () => {
  const nodePath = await import("node:path");
  const nodeOs = await import("node:os");
  return {
    getAgentDir: () => nodePath.join(nodeOs.homedir(), ".pi", "agent"),
    CONFIG_DIR_NAME: ".pi",
  };
});

const { isProtectedPath, isProtectedSettingsFile, protectedPathsExtension } =
  await import("./protected-paths.ts");

const AGENT = path.join(os.homedir(), ".pi", "agent");
const CWD = path.join(os.tmpdir(), "protected-paths-ws");

describe("isProtectedPath (review H3 / D1 / D2)", () => {
  it("blocks protected dirs/files case-insensitively", () => {
    expect(isProtectedPath(".env")).toBe(true);
    expect(isProtectedPath(".ENV")).toBe(true);
    expect(isProtectedPath("C:\\repo\\.GIT\\hooks\\pre-commit")).toBe(true);
    expect(isProtectedPath("repo/node_modules/x")).toBe(true);
  });

  it("blocks real .env secret variants", () => {
    expect(isProtectedPath(".env.local")).toBe(true);
    expect(isProtectedPath("app/.env.production")).toBe(true);
  });

  it("allows .env templates and unrelated names (D2 segment boundary)", () => {
    expect(isProtectedPath(".env.example")).toBe(false);
    expect(isProtectedPath(".env.sample")).toBe(false);
    expect(isProtectedPath("src/config.environment.ts")).toBe(false);
    expect(isProtectedPath("docs/environment.md")).toBe(false);
  });
});

describe("isProtectedPath — win32 trailing-dot/space and ADS normalization (B5-d)", () => {
  it("blocks names that read as a protected entity once the win32 trailing dots/spaces and ADS suffix are dropped", () => {
    if (process.platform !== "win32") return;
    expect(isProtectedPath(".git.")).toBe(true);
    expect(isProtectedPath(".env ")).toBe(true);
    expect(isProtectedPath(".env::$DATA")).toBe(true);
  });

  it("does not false-block legitimate names (normalization is a no-op for them)", () => {
    expect(isProtectedPath(".env.example")).toBe(false);
    expect(isProtectedPath("src/config.environment.ts")).toBe(false);
    expect(isProtectedPath(".env.local")).toBe(true);
  });
});

describe("protectedPathsExtension — calls a tool makes through ctx.executeTool", () => {
  function toolCall() {
    let handler: any;
    protectedPathsExtension({
      on: (evt: string, h: any) => {
        if (evt === "tool_call") handler = h;
      },
    } as any);
    return handler;
  }

  it.each([
    ["the model", { toolCallId: "call-2" }],
    ["another tool", { toolCallId: "call-2/1", parentToolCallId: "call-2" }],
  ])("blocks a write or edit of a protected path that %s issues", async (_l, ids) => {
    const handler = toolCall();
    for (const toolName of ["write", "edit"]) {
      expect(
        await handler(
          { type: "tool_call", toolName, input: { path: ".env" }, ...ids },
          { cwd: CWD },
        ),
        toolName,
      ).toEqual({ block: true, reason: 'Path ".env" is protected' });
      expect(
        await handler(
          { type: "tool_call", toolName, input: { path: "notes.txt" }, ...ids },
          { cwd: CWD },
        ),
        toolName,
      ).toBeUndefined();
    }
  });
});

const NBSP = String.fromCharCode(0x00a0);

describe("isProtectedPath — names the file tools rewrite before opening", () => {
  it.each(["@.env", "@.git/config", "@node_modules/x", "@.env.local"])(
    "does not block %s because the tools keep the leading @ as part of the name",
    (input) => {
      expect(isProtectedPath(input, "write", CWD), input).toBe(false);
      expect(isProtectedPath(input, "edit", CWD), input).toBe(false);
    },
  );

  it("blocks a protected name after an @-prefixed segment", () => {
    expect(isProtectedPath("@sub/.env.production", "write", CWD)).toBe(true);
    expect(isProtectedPath("@sub/.env.production", "edit", CWD)).toBe(true);
  });

  it("blocks a percent-encoded protected name in a file URL that the tool decodes", () => {
    const url = process.platform === "win32" ? "file:///C:/repo/%2eenv" : "file:///repo/%2eenv";
    expect(isProtectedPath(url), url).toBe(true);
  });

  it("blocks an edit of a protected name followed by a Unicode space on win32, because its ASCII candidate reads as the protected name (a fail-safe over-block: the real edit tool does not open the protected file for it)", () => {
    if (process.platform !== "win32") return;
    expect(isProtectedPath(`.env${NBSP}`, "edit", CWD)).toBe(true);
    expect(isProtectedPath(`.git${NBSP}/config`, "edit", CWD)).toBe(true);
    expect(isProtectedPath(`@.git${NBSP}/config`, "edit", CWD)).toBe(false);
  });

  it("does not block a write of a name that a Unicode space after it makes a different name", () => {
    if (process.platform !== "win32") return;
    expect(isProtectedPath(`.env${NBSP}`, "write", CWD)).toBe(false);
    expect(isProtectedPath(`.git${NBSP}/config`, "write", CWD)).toBe(false);
  });

  it("does not block names that no rewrite turns into a protected name", () => {
    expect(isProtectedPath("@notes.txt")).toBe(false);
    expect(isProtectedPath("@src/config.environment.ts")).toBe(false);
    expect(isProtectedPath("@.env.example")).toBe(false);
    expect(isProtectedPath(`notes${NBSP}.txt`)).toBe(false);
  });
});

describe("isProtectedPath — every input blocked before still stays blocked", () => {
  const blockedBefore = [
    ".env",
    ".ENV",
    ".Env.Local",
    "a/b/.env.production",
    ".git",
    ".git/config",
    "C:\\repo\\.GIT\\hooks\\pre-commit",
    "repo/node_modules/x",
    "node_modules",
    "src\\node_modules\\pkg\\index.js",
    "/abs/path/.git/HEAD",
    "./.env",
    "../other/.env",
    "dir//.env",
    `.env.example${NBSP}`,
    `.env.sample${NBSP}`,
  ];

  it.each(blockedBefore)("keeps blocking %j", (input) => {
    expect(isProtectedPath(input), JSON.stringify(input)).toBe(true);
  });

  it.each([".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults"])(
    "keeps allowing the template %s",
    (input) => {
      expect(isProtectedPath(input), input).toBe(false);
    },
  );

  it("keeps blocking a Unicode-space-suffixed template name because the raw form is not a template", () => {
    expect(
      isProtectedPath(`.env.example${NBSP}`),
      "the decision is a union of the raw and the converted name, so the raw form that was blocked before stays blocked",
    ).toBe(true);
  });

  it.each(["write", "edit"])(
    "the %s hook leaves an @-prefixed name alone and blocks a protected segment after it",
    async (toolName) => {
      let handler: any;
      protectedPathsExtension({
        on: (evt: string, h: any) => {
          if (evt === "tool_call") handler = h;
        },
      } as any);
      expect(
        await handler({ type: "tool_call", toolName, input: { path: "@.env" } }, { cwd: CWD }),
      ).toBeUndefined();
      expect(
        await handler({ type: "tool_call", toolName, input: { path: "@notes.txt" } }, { cwd: CWD }),
      ).toBeUndefined();
      expect(
        await handler({ type: "tool_call", toolName, input: { path: "@sub/.env" } }, { cwd: CWD }),
      ).toEqual({ block: true, reason: 'Path "@sub/.env" is protected' });
    },
  );

  it("the edit hook blocks a protected name followed by a Unicode space on win32 (its ASCII candidate reads as the protected name) and the write hook does not", async () => {
    if (process.platform !== "win32") return;
    let handler: any;
    protectedPathsExtension({
      on: (evt: string, h: any) => {
        if (evt === "tool_call") handler = h;
      },
    } as any);
    const input = { path: `.env${NBSP}` };
    expect(await handler({ type: "tool_call", toolName: "edit", input }, { cwd: CWD })).toEqual({
      block: true,
      reason: `Path ".env${NBSP}" is protected`,
    });
    expect(
      await handler({ type: "tool_call", toolName: "write", input }, { cwd: CWD }),
    ).toBeUndefined();
  });
});

describe("isProtectedSettingsFile", () => {
  const blocked: Array<[string, string]> = [
    ["the global settings.json", path.join(AGENT, "settings.json")],
    [
      "the global settings.json with forward slashes",
      path.join(AGENT, "settings.json").split(path.sep).join("/"),
    ],
    ["the global settings.json under ~", "~/.pi/agent/settings.json"],
    [
      "the global settings.json behind a .. segment",
      [AGENT, "sub", "..", "settings.json"].join(path.sep),
    ],
    ["the project settings.json relative to the cwd", ".pi/settings.json"],
    ["the project settings.json with a leading ./", "./.pi/settings.json"],
    ["the project settings.json as an absolute path", path.join(CWD, ".pi", "settings.json")],
  ];

  it.each(blocked)(
    "blocks %s, a settings.json pi merges into the session's settings",
    (_label, input) => {
      expect(isProtectedSettingsFile(input, CWD, AGENT), input).toBe(true);
    },
  );

  it("blocks the forms Windows opens as the same settings.json", () => {
    if (process.platform !== "win32") return;
    const gitBashForm = `/${AGENT[0]!.toLowerCase()}${AGENT.slice(2).split(path.sep).join("/")}/settings.json`;
    for (const input of [
      path.join(AGENT, "SETTINGS.JSON"),
      path.join(CWD, ".PI", "Settings.json"),
      path.join(AGENT, "settings.json."),
      path.join(AGENT, "settings.json::$DATA"),
      gitBashForm,
    ]) {
      expect(isProtectedSettingsFile(input, CWD, AGENT), input).toBe(true);
    }
  });

  it("blocks an edit of the settings.json followed by a trailing Unicode space (its ASCII candidate reads as settings.json on win32), and not a write", () => {
    if (process.platform !== "win32") return;
    const input = path.join(AGENT, "settings.json") + NBSP;
    expect(isProtectedSettingsFile(input, CWD, AGENT, "edit")).toBe(true);
    expect(isProtectedSettingsFile(input, CWD, AGENT, "write")).toBe(false);
  });

  const allowed: Array<[string, string]> = [
    ["the global settings.json under ~ with a leading @", "@~/.pi/agent/settings.json"],
    ["the project settings.json with a leading @", "@.pi/settings.json"],
    [".vscode/settings.json", ".vscode/settings.json"],
    [".claude/settings.json", ".claude/settings.json"],
    ["settings.json in the cwd", "settings.json"],
    ["sub/.pi/settings.json", "sub/.pi/settings.json"],
    [
      "a settings.json under the agent dir's sessions",
      path.join(AGENT, "sessions", "settings.json"),
    ],
    ["a settings.json under the agent dir's agents", path.join(AGENT, "agents", "settings.json")],
    ["settings.json.bak in the agent dir", path.join(AGENT, "settings.json.bak")],
    ["models.json in the agent dir", path.join(AGENT, "models.json")],
  ];

  it.each(allowed)("allows %s, which pi does not read as its settings", (_label, input) => {
    expect(isProtectedSettingsFile(input, CWD, AGENT), input).toBe(false);
  });
});

describe("protectedPathsExtension — pi's settings.json files", () => {
  function toolCall() {
    let handler: any;
    protectedPathsExtension({
      on: (evt: string, h: any) => {
        if (evt === "tool_call") handler = h;
      },
    } as any);
    return handler;
  }

  it.each(["write", "edit"])(
    "the %s hook blocks the global and the project settings.json",
    async (toolName) => {
      const handler = toolCall();
      for (const p of [path.join(AGENT, "settings.json"), ".pi/settings.json"]) {
        expect(
          await handler({ type: "tool_call", toolName, input: { path: p } }, { cwd: CWD }),
          p,
        ).toEqual({ block: true, reason: `Path "${p}" is protected` });
      }
      expect(
        await handler(
          { type: "tool_call", toolName, input: { path: ".vscode/settings.json" } },
          { cwd: CWD },
        ),
      ).toBeUndefined();
    },
  );

  it("does not judge a read of settings.json", async () => {
    const handler = toolCall();
    expect(
      await handler(
        { type: "tool_call", toolName: "read", input: { path: path.join(AGENT, "settings.json") } },
        { cwd: CWD },
      ),
    ).toBeUndefined();
  });
});
