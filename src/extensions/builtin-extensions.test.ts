import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { DefaultResourceLoader, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

const toggles = new Map<string, unknown>();
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
    file: (p: string) => ({ fsPath: p }),
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => true }));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({ createPiClaudeAgentExtension: () => () => {} }));

const {
  createBuiltinExtensionEntry,
  dedupeAutoloadedExtensions,
  getBuiltinExtensionEntries,
  getChildExtensionEntries,
  getBuiltinExtensionLoaderOptions,
} = await import("./index.ts");

describe("built-in extension entries through the resource loader", () => {
  let root: string;
  let cwd: string;
  let agentDir: string;
  let ran: string[];

  beforeEach(() => {
    toggles.clear();
    ran = [];
    root = mkdtempSync(join(tmpdir(), "builtin-ext-"));
    cwd = join(root, "project");
    agentDir = join(root, "agent");
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const entry = (name: string) =>
    createBuiltinExtensionEntry(name, () => {
      ran.push(name);
    });

  const globalExtensions = (list: string[]) =>
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: list }));
  const projectExtensions = (list: string[]) =>
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ extensions: list }));

  const toolFactory =
    (toolName: string): ExtensionFactory =>
    (pi) => {
      pi.registerTool({
        name: toolName,
        label: toolName,
        description: toolName,
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [], details: undefined }),
      } as never);
    };

  async function load(options: {
    plain?: ExtensionFactory[];
    entries: ReturnType<typeof createBuiltinExtensionEntry>[];
    gate?: boolean;
    withheldOnly?: boolean;
  }) {
    const production = getBuiltinExtensionLoaderOptions();
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      extensionFactories: [...(options.plain ?? []), ...options.entries],
      extensionsOverride: dedupeAutoloadedExtensions,
      ...(options.gate === false
        ? {}
        : options.withheldOnly
          ? { disabledBuiltinExtensions: production.disabledBuiltinExtensions }
          : production),
    });
    await loader.reload({ resolveProjectTrust: async () => true });
    return loader.getExtensions();
  }

  const paths = (result: { extensions: Array<{ path: string }> }) =>
    result.extensions.map((e) => e.path);

  it("loads a built-in entry at builtin:<name> and runs its factory", async () => {
    const result = await load({ entries: [entry("probe")] });
    expect(paths(result)).toEqual(["builtin:probe"]);
    expect(ran).toEqual(["probe"]);
    expect(result.errors).toEqual([]);
    expect(result.extensions[0]).toMatchObject({ hidden: true, replaceable: true });
  });

  it("does not load a built-in entry that settings extensions exclude with -builtin:<name>", async () => {
    globalExtensions(["-builtin:probe"]);
    const result = await load({ entries: [entry("probe"), entry("other")] });
    expect(paths(result)).toEqual(["builtin:other"]);
    expect(ran).toEqual(["other"]);
    expect(result.errors).toEqual([]);
  });

  it("leaves out a built-in entry when another extension registers the same tool, and warns", async () => {
    const result = await load({
      plain: [toolFactory("shared_tool")],
      entries: [
        createBuiltinExtensionEntry("probe", (pi) => {
          ran.push("probe");
          toolFactory("shared_tool")(pi);
        }),
      ],
    });
    expect(paths(result)).toEqual(["<inline:1>"]);
    expect(ran).toEqual(["probe"]);
    expect(
      result.warnings?.some(
        (w) => w.path === "builtin:probe" && w.warning.includes("built-in extension `probe`"),
      ),
    ).toBe(true);
  });

  it("keeps a built-in entry when no other extension registers its tool", async () => {
    const result = await load({
      plain: [toolFactory("unrelated_tool")],
      entries: [
        createBuiltinExtensionEntry("probe", (pi) => {
          ran.push("probe");
          toolFactory("shared_tool")(pi);
        }),
      ],
    });
    expect(paths(result)).toEqual(["builtin:probe", "<inline:1>"]);
    expect(result.warnings ?? []).toEqual([]);
  });

  describe.each([
    ["mcp", "mcp.enabled"],
    ["codemode", "codemode.enabled"],
  ])("%s entry decided by its VS Code setting (pi.%s)", (name, key) => {
    const settingsCases: Array<[string, () => void]> = [
      ["no settings entry", () => {}],
      [`global builtin:${name}`, () => globalExtensions([`builtin:${name}`])],
      [`global +builtin:${name}`, () => globalExtensions([`+builtin:${name}`])],
      [`project +builtin:${name}`, () => projectExtensions([`+builtin:${name}`])],
      [
        `global and project +builtin:${name}`,
        () => {
          globalExtensions([`+builtin:${name}`]);
          projectExtensions([`+builtin:${name}`]);
        },
      ],
    ];
    const excludingCases: Array<[string, () => void]> = [
      [`global -builtin:${name}`, () => globalExtensions([`-builtin:${name}`])],
      ["global !builtin:*", () => globalExtensions(["!builtin:*"])],
      [`project -builtin:${name}`, () => projectExtensions([`-builtin:${name}`])],
      ["project !builtin:*", () => projectExtensions(["!builtin:*"])],
      [
        `global -builtin:${name} and project +builtin:other`,
        () => {
          globalExtensions([`-builtin:${name}`]);
          projectExtensions(["+builtin:other"]);
        },
      ],
    ];

    it.each([...settingsCases, ...excludingCases])(
      "withholds it with no loader error while the setting is off (%s)",
      async (_label, arrange) => {
        toggles.set(key, false);
        arrange();
        const result = await load({ entries: [entry(name), entry("other")] });
        expect(paths(result)).not.toContain(`builtin:${name}`);
        expect(ran).not.toContain(name);
        expect(result.errors).toEqual([]);
      },
    );

    it("withholds it while the setting is unset", async () => {
      globalExtensions([`+builtin:${name}`]);
      const result = await load({ entries: [entry(name), entry("other")] });
      expect(paths(result)).toEqual(["builtin:other"]);
      expect(result.errors).toEqual([]);
    });

    it.each(settingsCases)("loads it while the setting is on (%s)", async (_label, arrange) => {
      toggles.set(key, true);
      arrange();
      const result = await load({ entries: [entry(name), entry("other")] });
      expect(paths(result)).toEqual([`builtin:${name}`, "builtin:other"]);
      expect(ran).toContain(name);
      expect(result.errors).toEqual([]);
    });

    it.each(excludingCases)(
      "loads it while the setting is on even though settings.json excludes it (%s)",
      async (_label, arrange) => {
        toggles.set(key, true);
        arrange();
        const result = await load({ entries: [entry(name), entry("other")] });
        expect(paths(result)).toContain(`builtin:${name}`);
        expect(ran).toContain(name);
        expect(result.errors).toEqual([]);
      },
    );

    it.each(excludingCases)(
      "is excluded by the same settings.json once only the withheld names are passed, which shows the override comes from the forced path (%s)",
      async (_label, arrange) => {
        toggles.set(key, true);
        arrange();
        const result = await load({ entries: [entry(name), entry("other")], withheldOnly: true });
        expect(paths(result)).not.toContain(`builtin:${name}`);
        expect(ran).not.toContain(name);
      },
    );

    it("does not rewrite settings.json when it overrides an exclusion", async () => {
      toggles.set(key, true);
      globalExtensions([`-builtin:${name}`, "!builtin:*"]);
      projectExtensions([`-builtin:${name}`]);
      const files = [join(agentDir, "settings.json"), join(cwd, ".pi", "settings.json")];
      const before = files.map((file) => readFileSync(file, "utf8"));
      const result = await load({ entries: [entry(name), entry("other")] });
      expect(paths(result)).toContain(`builtin:${name}`);
      expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
    });

    it("loads it when the loader options are not passed even though the setting is off", async () => {
      toggles.set(key, false);
      const result = await load({ entries: [entry(name), entry("other")], gate: false });
      expect(paths(result)).toEqual([`builtin:${name}`, "builtin:other"]);
    });
  });

  describe("tool-search, which has no VS Code setting", () => {
    const entries = () => [entry("mcp"), entry("codemode"), entry("tool-search")];

    it("is removed by -builtin:tool-search while mcp and codemode are forced on", async () => {
      toggles.set("mcp.enabled", true);
      toggles.set("codemode.enabled", true);
      globalExtensions(["-builtin:tool-search"]);
      const result = await load({ entries: entries() });
      expect(paths(result)).toEqual(["builtin:mcp", "builtin:codemode"]);
      expect(result.errors).toEqual([]);
    });

    it("is removed by a ! pattern too, while mcp and codemode are forced on", async () => {
      toggles.set("mcp.enabled", true);
      toggles.set("codemode.enabled", true);
      globalExtensions(["!builtin:*"]);
      const result = await load({ entries: entries() });
      expect(paths(result)).toEqual(["builtin:mcp", "builtin:codemode"]);
    });

    it("loads when settings.json does not exclude it, whatever the other two settings say", async () => {
      for (const [mcp, codemode] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ] as const) {
        toggles.set("mcp.enabled", mcp);
        toggles.set("codemode.enabled", codemode);
        const result = await load({ entries: entries() });
        expect(paths(result)).toContain("builtin:tool-search");
      }
    });
  });

  describe("llama.cpp, which has no VS Code setting and is not replaceable", () => {
    const real = () => getBuiltinExtensionEntries();
    const registeredProviders = (result: { runtime: unknown }) =>
      (
        result.runtime as {
          pendingNativeProviderRegistrations: Array<{ provider: { id: string } }>;
        }
      ).pendingNativeProviderRegistrations.map((r) => r.provider.id);
    const commandsOf = (
      result: { extensions: Array<{ path: string; commands: Map<string, unknown> }> },
      path: string,
    ) => [...(result.extensions.find((e) => e.path === path)?.commands.keys() ?? [])];

    it("registers the llama.cpp provider and the llama command", async () => {
      const result = await load({ entries: real() });
      expect(paths(result)).toContain("builtin:llama.cpp");
      expect(result.errors).toEqual([]);
      expect(registeredProviders(result)).toEqual(["llama.cpp"]);
      expect(commandsOf(result, "builtin:llama.cpp")).toEqual(["llama"]);
    });

    it("is not replaceable, and the other three still are", async () => {
      toggles.set("mcp.enabled", true);
      toggles.set("codemode.enabled", true);
      const result = await load({ entries: real() });
      const replaceable = Object.fromEntries(
        result.extensions.map((e) => [e.path, e.replaceable === true]),
      );
      expect(replaceable).toEqual({
        "builtin:mcp": true,
        "builtin:codemode": true,
        "builtin:tool-search": true,
        "builtin:llama.cpp": false,
      });
    });

    it("is removed by -builtin:llama.cpp, which leaves the provider and the command out", async () => {
      globalExtensions(["-builtin:llama.cpp"]);
      const result = await load({ entries: real() });
      expect(paths(result)).not.toContain("builtin:llama.cpp");
      expect(registeredProviders(result)).toEqual([]);
      expect(result.extensions.flatMap((e) => [...e.commands.keys()])).not.toContain("llama");
      expect(result.errors).toEqual([]);
    });

    it("is removed by a ! pattern too", async () => {
      globalExtensions(["!builtin:*"]);
      const result = await load({ entries: real() });
      expect(paths(result)).not.toContain("builtin:llama.cpp");
      expect(registeredProviders(result)).toEqual([]);
    });

    it("stays loaded when another extension registers /llama", async () => {
      const result = await load({
        plain: [
          (pi) => {
            pi.registerCommand("llama", { description: "other", handler: async () => {} });
          },
        ],
        entries: real(),
      });
      expect(paths(result)).toContain("builtin:llama.cpp");
      expect(registeredProviders(result)).toEqual(["llama.cpp"]);
      expect(commandsOf(result, "builtin:llama.cpp")).toEqual(["llama"]);
    });

    it("is not dropped by an extension whose own entry is replaceable and registers the same command", async () => {
      const result = await load({
        entries: [
          createBuiltinExtensionEntry("probe", (pi) => {
            pi.registerCommand("llama", { description: "probe", handler: async () => {} });
          }),
          ...real().filter((e) => e.name === "llama.cpp"),
        ],
      });
      expect(paths(result)).toEqual(["builtin:llama.cpp"]);
      expect(registeredProviders(result)).toEqual(["llama.cpp"]);
    });
  });

  describe("load order", () => {
    it("is mcp, codemode, then the rest whether or not settings.json excludes them", async () => {
      toggles.set("mcp.enabled", true);
      toggles.set("codemode.enabled", true);
      const open = await load({ entries: [entry("other"), entry("codemode"), entry("mcp")] });
      globalExtensions(["-builtin:mcp", "-builtin:codemode"]);
      const excluded = await load({ entries: [entry("other"), entry("codemode"), entry("mcp")] });
      expect(paths(open)).toEqual(["builtin:mcp", "builtin:codemode", "builtin:other"]);
      expect(paths(excluded)).toEqual(paths(open));
    });
  });

  describe("getBuiltinExtensionLoaderOptions", () => {
    it.each([
      ["both unset", undefined, undefined, ["mcp", "codemode"], undefined],
      ["both off", false, false, ["mcp", "codemode"], undefined],
      ["mcp on", true, undefined, ["codemode"], ["builtin:mcp"]],
      ["codemode on", undefined, true, ["mcp"], ["builtin:codemode"]],
      ["mcp on, codemode off", true, false, ["codemode"], ["builtin:mcp"]],
      ["both on", true, true, undefined, ["builtin:mcp", "builtin:codemode"]],
    ])("%s", (_label, mcp, codemode, disabled, additional) => {
      if (mcp !== undefined) toggles.set("mcp.enabled", mcp);
      if (codemode !== undefined) toggles.set("codemode.enabled", codemode);
      expect(getBuiltinExtensionLoaderOptions()).toEqual({
        disabledBuiltinExtensions: disabled,
        additionalExtensionPaths: additional,
      });
    });

    it("never withholds and forces the same name, and never names tool-search", () => {
      for (const mcp of [undefined, false, true]) {
        for (const codemode of [undefined, false, true]) {
          if (mcp !== undefined) toggles.set("mcp.enabled", mcp);
          else toggles.delete("mcp.enabled");
          if (codemode !== undefined) toggles.set("codemode.enabled", codemode);
          else toggles.delete("codemode.enabled");
          const { disabledBuiltinExtensions = [], additionalExtensionPaths = [] } =
            getBuiltinExtensionLoaderOptions();
          const forced = additionalExtensionPaths.map((p) => p.replace(/^builtin:/, ""));
          expect(forced.filter((name) => disabledBuiltinExtensions.includes(name))).toEqual([]);
          expect([...forced, ...disabledBuiltinExtensions].sort()).toEqual(["codemode", "mcp"]);
        }
      }
    });

    it("names only built-in extensions that getBuiltinExtensionEntries supplies, so a forced path never reaches the loader without its code", async () => {
      toggles.set("mcp.enabled", true);
      toggles.set("codemode.enabled", true);
      const { disabledBuiltinExtensions = [], additionalExtensionPaths = [] } =
        getBuiltinExtensionLoaderOptions();
      const supplied = getBuiltinExtensionEntries().map((e) => e.name);
      for (const name of [
        ...disabledBuiltinExtensions,
        ...additionalExtensionPaths.map((p) => p.replace(/^builtin:/, "")),
      ]) {
        expect(supplied).toContain(name);
      }
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        extensionFactories: getBuiltinExtensionEntries(),
        extensionsOverride: dedupeAutoloadedExtensions,
        ...getBuiltinExtensionLoaderOptions(),
      });
      await loader.reload({ resolveProjectTrust: async () => true });
      const result = loader.getExtensions();
      expect(paths(result)).toEqual([
        "builtin:mcp",
        "builtin:codemode",
        "builtin:tool-search",
        "builtin:llama.cpp",
      ]);
      expect(result.errors).toEqual([]);
    });

    it("reads the settings on every call", () => {
      toggles.set("codemode.enabled", true);
      expect(getBuiltinExtensionLoaderOptions().additionalExtensionPaths).toEqual([
        "builtin:codemode",
      ]);
      toggles.set("codemode.enabled", false);
      expect(getBuiltinExtensionLoaderOptions().additionalExtensionPaths).toBeUndefined();
    });
  });

  describe("dedupeAutoloadedExtensions with a builtin: path", () => {
    let previousCwd: string;

    beforeEach(() => {
      previousCwd = process.cwd();
    });

    afterEach(() => {
      process.chdir(previousCwd);
    });

    const builtinExtension = (name: string) => ({
      path: `builtin:${name}`,
      resolvedPath: `builtin:${name}`,
    });

    it("keeps the entry", () => {
      const base = { extensions: [builtinExtension("probe")] };
      expect(dedupeAutoloadedExtensions(base).extensions).toEqual(base.extensions);
    });

    it("keeps the entry when the process cwd is itself a bundled package", () => {
      const bundledDir = join(root, "bundled-cwd");
      mkdirSync(bundledDir, { recursive: true });
      writeFileSync(
        join(bundledDir, "package.json"),
        JSON.stringify({ name: "@gigamori/pi-taskflow", version: "0.0.0" }),
      );
      process.chdir(bundledDir);
      const base = { extensions: [builtinExtension("probe")] };
      expect(dedupeAutoloadedExtensions(base).extensions).toEqual(base.extensions);
    });

    it("still drops a path inside a bundled package when the process cwd is that package", () => {
      const bundledDir = join(root, "bundled-cwd");
      mkdirSync(bundledDir, { recursive: true });
      writeFileSync(
        join(bundledDir, "package.json"),
        JSON.stringify({ name: "@gigamori/pi-taskflow", version: "0.0.0" }),
      );
      process.chdir(bundledDir);
      const copy = {
        path: join(bundledDir, "index.js"),
        resolvedPath: join(bundledDir, "index.js"),
      };
      expect(dedupeAutoloadedExtensions({ extensions: [copy] }).extensions).toEqual([]);
    });
  });

  describe("child session extension entries", () => {
    it("carry no built-in entry", () => {
      const builtinNames = new Set([
        "mcp",
        "tool-search",
        "codemode",
        ...getBuiltinExtensionEntries().map((e) => e.name),
      ]);
      const entries = getChildExtensionEntries({ sessionCwd: cwd });
      expect(entries.length).toBeGreaterThan(0);
      for (const e of entries) {
        expect(builtinNames.has(e.id)).toBe(false);
        expect(e.id.startsWith("builtin:")).toBe(false);
        const named = e.factory as { name?: string; builtin?: boolean } | undefined;
        if (named) {
          expect(named.builtin).not.toBe(true);
          expect(builtinNames.has(named.name ?? "")).toBe(false);
          expect((named.name ?? "").startsWith("builtin:")).toBe(false);
        }
      }
    });
  });
});
