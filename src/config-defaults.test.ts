import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHILD_TIMEOUT_SECONDS,
  DEFAULT_STOP_GRACE_SECONDS,
  MAX_TIMER_SECONDS,
} from "@gigamori/pi-child-session-core";
import { DEFAULT_SHELL_TIMEOUT_SECONDS } from "@gigamori/pi-shell-timeout";
import {
  DEFAULT_POWER_PORT_RANGE,
  DEFAULT_RESTRICTED_PORT_RANGE,
  DEFAULT_UNRESPONSIVE_TIMEOUT_SECONDS,
  POWER_PORT_RANGE_SETTING,
  POWER_UNRESPONSIVE_TIMEOUT_SETTING,
  RESTRICTED_PORT_RANGE_SETTING,
} from "./browser-access-config.ts";
import { DEFAULT_UNRESPONSIVE_TIMEOUT_MS } from "./browser/server.ts";
import { DEFAULT_EXCLUDE_PATTERNS } from "./models-dev-import/codex-models.ts";
import { CHILD_SESSION_MODEL_KEYS, CHILD_SESSION_MANIFEST_KEYS } from "./child-session-levels.js";
import {
  DEFAULT_DECIDER_THRESHOLD,
  DEFAULT_DECIDER_TIMEOUT_SECONDS,
} from "./extensions/shell-review-decider.ts";
import { ADOPTED_PROFILE } from "./extensions/shell-review-questions.ts";
import {
  GUARD_SETTING_KEYS,
  MACHINE_GUARD_KEYS,
  WORKSPACE_TOGGLES,
} from "./workspace-toggle-notice.ts";

const PACKAGE_JSON = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const EXTENSION_TS = join(dirname(fileURLToPath(import.meta.url)), "extension.ts");
const { CHILD_SESSION_KEYS: SCRIPT_CHILD_SESSION_KEYS } = createRequire(import.meta.url)(
  "../scripts/check-config-reads.cjs",
) as { CHILD_SESSION_KEYS: readonly string[] };

describe("package.json configuration manifest", () => {
  it("declares the thirteen Browser Access keys with their types, scopes and defaults", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{
          title?: string;
          properties?: Record<string, Record<string, unknown>>;
        }>;
      };
    };
    const section = pkg.contributes?.configuration?.find(
      (block) => block.title === "Pi Coding Agent \u2014 Browser Access",
    );
    const props = section?.properties ?? {};

    expect(Object.keys(props), "the keys are in the order the settings UI shows them").toEqual(
      [...Object.keys(props)].sort(),
    );
    expect(Object.keys(props)).toHaveLength(13);
    expect(props["pi.browserAccess.caddyDir"]).toMatchObject({
      type: "string",
      default: "",
      scope: "application",
    });
    expect(props["pi.browserAccess.power.enabled"]).toMatchObject({
      type: "boolean",
      default: false,
      scope: "machine",
    });
    expect(props["pi.browserAccess.power.origins"]).toMatchObject({
      type: "array",
      items: { type: "string" },
      default: [],
      scope: "application",
    });
    expect(props["pi.browserAccess.power.portRange"]).toMatchObject({
      type: "string",
      default: "8101-8120",
      scope: "application",
    });
    expect(props["pi.browserAccess.power.unresponsiveTimeoutSeconds"]).toMatchObject({
      type: "integer",
      default: 600,
      minimum: 0,
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.graceSeconds"]).toMatchObject({
      type: "integer",
      default: 120,
      minimum: 0,
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.origins"]).toMatchObject({
      type: "array",
      default: [],
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.portRange"]).toMatchObject({
      type: "string",
      default: "8201-8220",
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.reauthSeconds"]).toMatchObject({
      type: "integer",
      default: 900,
      minimum: 60,
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.scratchDir"]).toMatchObject({
      type: "string",
      default: "",
      scope: "application",
    });
    expect(props["pi.browserAccess.restricted.writablePaths"]).toMatchObject({
      type: "array",
      default: [],
      scope: "application",
    });
    for (const key of [
      "pi.browserAccess.restricted.auditDir",
      "pi.browserAccess.restricted.shareVsCodeHistory",
    ]) {
      expect(props[key], key).toBeDefined();
      expect(
        props[key]?.["scope"],
        `${key} has no scope, so a workspace can set it`,
      ).toBeUndefined();
      expect(String(props[key]?.["markdownDescription"]), key).toContain(
        "a value in your user settings is not used",
      );
    }
    expect(props["pi.browserAccess.restricted.auditDir"]).toMatchObject({
      type: "string",
      default: "",
    });
    expect(props["pi.browserAccess.restricted.shareVsCodeHistory"]).toMatchObject({
      type: "boolean",
      default: false,
    });
  });

  it("declares no key of the Experimental Features section for Browser Access, and only the four experimental keys there", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const keys = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.keys(block.properties ?? {}),
    );

    expect(keys.filter((key) => /^pi\.experimental\.(webHost|openInBrowser\.)/.test(key))).toEqual(
      [],
    );
    expect(keys.filter((key) => key.startsWith("pi.experimental.")).sort()).toEqual([
      "pi.experimental.modelsDevImport",
      "pi.experimental.modelsDevImportExclude",
      "pi.experimental.stripAvailableTools",
      "pi.experimental.systemPromptEditor",
    ]);
  });

  it("declares the default port range of Power access that the reader falls back on", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = Object.fromEntries(
      (pkg.contributes?.configuration ?? []).flatMap((block) =>
        Object.entries(block.properties ?? {}),
      ),
    );

    expect(props[POWER_PORT_RANGE_SETTING]?.["default"]).toBe(DEFAULT_POWER_PORT_RANGE);
    expect(props[RESTRICTED_PORT_RANGE_SETTING]?.["default"]).toBe(DEFAULT_RESTRICTED_PORT_RANGE);
    expect(props[POWER_UNRESPONSIVE_TIMEOUT_SETTING]?.["default"]).toBe(
      DEFAULT_UNRESPONSIVE_TIMEOUT_SECONDS,
    );
  });

  it("declares 9 machine-scoped subagent model configuration keys with correct defaults", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{
          properties?: Record<string, Record<string, unknown>>;
        }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );

    for (const key of CHILD_SESSION_MANIFEST_KEYS) {
      const prop = props.find(([k]) => k === key)?.[1];
      expect(prop, key).toBeDefined();
      expect(prop).toMatchObject(
        key.endsWith("Thinking")
          ? { type: "string", default: "inherit", scope: "machine" }
          : { type: "string", default: "", scope: "machine" },
      );
    }
  });

  it("matches the machine-scoped stop-grace default to the core fallback", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(([key]) => key === "pi.childSession.stopGraceSeconds")?.[1];
    expect(prop).toMatchObject({
      type: "number",
      scope: "machine",
      default: DEFAULT_STOP_GRACE_SECONDS,
    });
    expect(DEFAULT_STOP_GRACE_SECONDS).toBe(30);
  });

  it("matches the machine-scoped delegation deadline default and bound to the core fallback", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(([key]) => key === "pi.childSession.timeoutSeconds")?.[1];
    expect(prop).toMatchObject({
      type: "number",
      scope: "machine",
      default: DEFAULT_CHILD_TIMEOUT_SECONDS,
      maximum: MAX_TIMER_SECONDS,
    });
    expect(DEFAULT_CHILD_TIMEOUT_SECONDS).toBe(3300);
  });

  it("matches the shell timeout default and bound to the shell-timeout package", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    expect(props.find(([key]) => key === "pi.shellTimeout.enabled")?.[1]).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(props.find(([key]) => key === "pi.shellTimeout.seconds")?.[1]).toMatchObject({
      type: "number",
      default: DEFAULT_SHELL_TIMEOUT_SECONDS,
      maximum: 2147483,
    });
    expect(DEFAULT_SHELL_TIMEOUT_SECONDS).toBe(600);
  });

  it("declares the application-scoped silence limit of a browser page with the ten-minute default", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(
      ([key]) => key === "pi.browserAccess.power.unresponsiveTimeoutSeconds",
    )?.[1];
    expect(prop, "the key the chat server's host reads must exist in the manifest").toBeDefined();
    expect(prop).toMatchObject({
      type: "integer",
      minimum: 0,
      default: 600,
      scope: "application",
    });
    expect(
      Number(prop?.["default"]) * 1000,
      "the manifest default and the server's own default are one value",
    ).toBe(DEFAULT_UNRESPONSIVE_TIMEOUT_MS);
  });

  it("declares the application-scoped switch for images from https addresses, on by default", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(([key]) => key === "pi.browserChat.allowRemoteImages")?.[1];
    expect(
      prop,
      "the key the chat page, the VS Code views and the board read must exist",
    ).toBeDefined();
    expect(prop).toMatchObject({ type: "boolean", default: true, scope: "application" });
    expect(
      String(prop?.["description"]),
      "the description must say a workspace cannot change it",
    ).toContain("a workspace's .vscode/settings.json cannot turn it back on");
  });

  it("keeps the models.dev import off by default and machine-scoped, so a workspace cannot turn it on", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = Object.fromEntries(
      (pkg.contributes?.configuration ?? []).flatMap((block) =>
        Object.entries(block.properties ?? {}),
      ),
    );
    expect(props["pi.experimental.modelsDevImport"]).toMatchObject({
      type: "boolean",
      default: false,
      scope: "machine",
    });
  });

  it("declares the default exclusion list of the models.dev models addition that the host falls back on", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = Object.fromEntries(
      (pkg.contributes?.configuration ?? []).flatMap((block) =>
        Object.entries(block.properties ?? {}),
      ),
    );
    expect(props["pi.experimental.modelsDevImportExclude"]).toMatchObject({
      type: "array",
      items: { type: "string" },
      default: [...DEFAULT_EXCLUDE_PATTERNS],
      scope: "machine",
    });
  });

  it("offers the Power access URL command in VS Code's palette while Power access is on", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes: {
        commands: { command: string; title: string }[];
        menus: { commandPalette: { command: string; when?: string }[] };
      };
    };
    const names = ["pi-studio.copyPowerAccessUrl"];
    for (const name of names) {
      expect(pkg.contributes.commands.map((c) => c.command)).toContain(name);
      const when = pkg.contributes.menus.commandPalette.find((m) => m.command === name)?.when;
      expect(when).toContain("pi-studio.browserAccess.powerEnabled");
      expect(when).not.toContain("config.pi.experimental");
      expect(when).toContain("!remoteName");
    }
  });

  it("offers Create Caddyfile in VS Code's palette outside remote windows, with Power access on or off", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes: {
        commands: { command: string; title: string }[];
        menus: { commandPalette: { command: string; when?: string }[] };
      };
    };
    const name = "pi-studio.createCaddyfile";
    expect(pkg.contributes.commands.map((c) => c.command)).toContain(name);
    const when = pkg.contributes.menus.commandPalette.find((m) => m.command === name)?.when;
    expect(when).toContain("!remoteName");
    expect(when).not.toContain("pi-studio.browserAccess.powerEnabled");
  });

  it("offers Reveal Caddy Root Certificate in VS Code's palette outside remote windows, with Power access on or off", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes: {
        commands: { command: string; title: string }[];
        menus: { commandPalette: { command: string; when?: string }[] };
      };
    };
    const name = "pi-studio.revealCaddyRootCertificate";
    expect(pkg.contributes.commands.find((c) => c.command === name)?.title).toBe(
      "Pi: Browser Access: Reveal Caddy Root Certificate",
    );
    const when = pkg.contributes.menus.commandPalette.find((m) => m.command === name)?.when;
    expect(when).toContain("!remoteName");
    expect(when).not.toContain("pi-studio.browserAccess.powerEnabled");
  });

  it("offers Reset Power Access in VS Code's palette outside remote windows, with Power access on or off", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes: {
        commands: { command: string; title: string }[];
        menus: { commandPalette: { command: string; when?: string }[] };
      };
    };
    const name = "pi-studio.resetPowerAccess";
    expect(pkg.contributes.commands.map((c) => c.command)).toContain(name);
    const when = pkg.contributes.menus.commandPalette.find((m) => m.command === name)?.when;
    expect(when).toContain("!remoteName");
    expect(when).not.toContain("pi-studio.browserAccess.powerEnabled");
  });

  it("declares the machine-scoped MCP switch for tool-declaring children with the exclude default", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(([key]) => key === "pi.childSession.mcp.declaredChildren")?.[1];
    expect(prop, "the key the MCP child row reads must exist in the manifest").toBeDefined();
    expect(prop).toMatchObject({
      type: "string",
      scope: "machine",
      enum: ["exclude", "include"],
      default: "exclude",
    });
    expect(String(prop?.["markdownDescription"] ?? "")).toContain("/reload");
  });

  it("declares the machine-scoped subagent explicit model key with the off default", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{
          properties?: Record<string, Record<string, unknown>>;
        }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
    const prop = props.find(([k]) => k === "pi.subagent.explicitModels")?.[1];
    expect(
      prop,
      "the key the child-session reader resolves must exist in the manifest",
    ).toBeDefined();
    expect(prop).toMatchObject({ type: ["string", "array"], default: "", scope: "machine" });
  });
  it("3-way cross-pins manifest keys, CHILD_SESSION_MANIFEST_KEYS, and the check script list", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{
          properties?: Record<string, Record<string, unknown>>;
        }>;
      };
    };
    const props = (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );

    const subagentKeys = props
      .map(([k]) => k)
      .filter((k) => k.startsWith("pi.childSession.model."));
    expect(
      subagentKeys.length,
      "zero means the manifest prefix moved and this filter now matches nothing, which would let the comparison below pass on two empty sets",
    ).toBe(9);
    expect(subagentKeys.sort()).toEqual([...CHILD_SESSION_MANIFEST_KEYS].sort());

    expect(
      [...SCRIPT_CHILD_SESSION_KEYS].sort(),
      "check-config-reads.cjs keeps its own hardcoded twin of this key list; this equality pins it against the module's list so the two cannot silently drift",
    ).toEqual([...CHILD_SESSION_MODEL_KEYS].sort());
  });

  it("declares every command a setting description links to", () => {
    const raw = readFileSync(PACKAGE_JSON, "utf-8");
    const pkg = JSON.parse(raw) as {
      contributes?: {
        commands?: Array<{ command: string }>;
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const declared = new Set((pkg.contributes?.commands ?? []).map((c) => c.command));

    const linked = new Set<string>();
    for (const block of pkg.contributes?.configuration ?? []) {
      for (const prop of Object.values(block.properties ?? {})) {
        const text = `${prop["markdownDescription"] ?? ""}${prop["description"] ?? ""}`;
        for (const m of text.matchAll(/command:([A-Za-z0-9_.-]+)/g)) {
          linked.add(m[1]!);
        }
      }
    }

    expect(
      linked.size,
      "no command links found — the scan stopped seeing them, so this test proves nothing",
    ).toBeGreaterThan(0);
    expect(
      [...linked].filter((c) => !declared.has(c)),
      "a command reachable only from a settings link must be declared, or clicking it will not activate the extension and the link silently does nothing",
    ).toEqual([]);
  });

  it("registers every command declared in contributes.commands", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: { commands?: Array<{ command: string }> };
    };
    const declared = (pkg.contributes?.commands ?? []).map((c) => c.command);

    const extensionSrc = readFileSync(EXTENSION_TS, "utf-8");
    const registered = new Set(
      [...extensionSrc.matchAll(/registerCommand\(\s*"([^"]+)"/g)].map((m) => m[1]!),
    );

    expect(
      declared.filter((c) => !registered.has(c)),
      "a command declared in package.json but never registered will error when invoked from the palette",
    ).toEqual([]);
  });

  it("registers no command id outside contributes.commands, other than the internal pi-studio.openSessionById entry point", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: { commands?: Array<{ command: string }> };
    };
    const declared = new Set((pkg.contributes?.commands ?? []).map((c) => c.command));
    const knownUndeclared = new Set(["pi-studio.openSessionById"]);

    const extensionSrc = readFileSync(EXTENSION_TS, "utf-8");
    const registeredIds = [...extensionSrc.matchAll(/registerCommand\(\s*"([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    const totalRegisterCommandCalls = (extensionSrc.match(/registerCommand\(/g) ?? []).length;

    expect(
      registeredIds.length,
      "the literal-string extractor found fewer ids than there are registerCommand( calls, so a template-literal or variable id is hiding from this test and the check below would be vacuous",
    ).toBe(totalRegisterCommandCalls);

    expect(
      registeredIds.filter((c) => !declared.has(c) && !knownUndeclared.has(c)),
      "a registered command missing from contributes.commands, and not the one known internal entry point, will silently never appear in the command palette",
    ).toEqual([]);
  });
});

describe("settings that moved to the settings panel", () => {
  const REMOVED = [
    "pi.defaultProvider",
    "pi.defaultModel",
    "pi.defaultThinkingLevel",
    "pi.autoCompact",
    "pi.steeringMode",
    "pi.followUpMode",
    "pi.retryEnabled",
  ];

  function manifestProperties(): Array<[string, Record<string, unknown>]> {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    return (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
  }

  it("are gone from the manifest, and no setting has a deprecation message", () => {
    const props = manifestProperties();
    for (const key of REMOVED) {
      expect(
        props.find(([k]) => k === key),
        key,
      ).toBeUndefined();
    }
    const deprecated = props
      .filter(([, prop]) => prop.deprecationMessage !== undefined)
      .map(([key]) => key);
    expect(deprecated).toEqual([]);
  });
});

describe("scope of the guard settings a workspace must not change", () => {
  const WINDOW = [
    "pi.workspaceSandbox.enabled",
    "pi.workspaceSandbox.shellReview",
    "pi.permissionGate.enabled",
    "pi.protectedPaths.enabled",
    "pi.mcp.enabled",
    "pi.mcp.enableInChildSessions",
    "pi.codemode.enabled",
  ];

  function props(): Array<[string, Record<string, unknown>]> {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    return (pkg.contributes?.configuration ?? []).flatMap((block) =>
      Object.entries(block.properties ?? {}),
    );
  }

  it("makes the nine settings no workspace has a legitimate reason to change machine-scoped, keeping their defaults", () => {
    const all = props();
    const expected: Record<string, unknown> = {
      "pi.projectTrust.requireExplicitTrust": true,
      "pi.shellGuard.nonGitBash": "block",
      "pi.workspaceSandbox.allowedPaths": [],
      "pi.workspaceSandbox.shellReviewDeciderThreshold": ADOPTED_PROFILE.threshold,
      "pi.decisionModels.servers": [],
      "pi.decisionModels.roles": {},
      "pi.workspaceSandbox.shellReviewProvider": "",
      "pi.workspaceSandbox.shellReviewModel": "",
      "pi.oauth.callbackHost": "",
    };
    expect([...MACHINE_GUARD_KEYS]).toEqual(Object.keys(expected));
    for (const key of MACHINE_GUARD_KEYS) {
      const prop = all.find(([k]) => k === key)?.[1];
      expect(prop, key).toBeDefined();
      expect(prop?.scope, key).toBe("machine");
      expect(prop?.default, key).toEqual(expected[key]);
      expect(String(prop?.description ?? prop?.markdownDescription), key).toContain("Machine-only");
    }
  });

  it("declares each of the sixteen guard settings a page may not change under that exact key", () => {
    const declared = new Set(props().map(([key]) => key));
    expect(GUARD_SETTING_KEYS).toHaveLength(16);
    for (const key of GUARD_SETTING_KEYS) {
      expect(declared.has(key), key).toBe(true);
    }
  });

  it("keeps the window scope of the seven toggles a repository may legitimately set, so the notice covers them", () => {
    const all = props();
    expect(WORKSPACE_TOGGLES.map((t) => `pi.${t.key}`)).toEqual(WINDOW);
    for (const key of WINDOW) {
      const prop = all.find(([k]) => k === key)?.[1];
      expect(prop, key).toBeDefined();
      expect(prop?.scope, key).toBeUndefined();
      expect(prop?.type, key).toBe("boolean");
    }
  });
});

describe("the engine and decider settings of Shell Review", () => {
  function declared(key: string): Record<string, unknown> | undefined {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    return (pkg.contributes?.configuration ?? [])
      .flatMap((block) => Object.entries(block.properties ?? {}))
      .find(([k]) => k === key)?.[1];
  }

  it("declares the engine as llm or decider, llm by default, with no scope and outside the guard lists", () => {
    const key = "pi.workspaceSandbox.shellReviewEngine";
    const prop = declared(key);
    expect(prop).toMatchObject({ type: "string", enum: ["llm", "decider"], default: "llm" });
    expect(prop?.scope).toBeUndefined();
    expect(MACHINE_GUARD_KEYS).not.toContain(key);
    expect(GUARD_SETTING_KEYS).not.toContain(key);
  });

  it("declares the threshold default the adopted profile uses", () => {
    const prop = declared("pi.workspaceSandbox.shellReviewDeciderThreshold");
    expect(prop?.default).toBe(ADOPTED_PROFILE.threshold);
  });

  it("declares the two defaults its reader falls back to", () => {
    expect(declared("pi.workspaceSandbox.shellReviewDeciderThreshold")?.default).toBe(
      DEFAULT_DECIDER_THRESHOLD,
    );
    expect(declared("pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds")?.default).toBe(
      DEFAULT_DECIDER_TIMEOUT_SECONDS,
    );
  });

  it("scopes both to the machine, with the bounds its reader accepts", () => {
    for (const key of [
      "pi.workspaceSandbox.shellReviewDeciderThreshold",
      "pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds",
    ]) {
      expect(declared(key)?.scope, key).toBe("machine");
    }
    expect(declared("pi.workspaceSandbox.shellReviewDeciderThreshold")).toMatchObject({
      type: "number",
      minimum: 0,
      maximum: 1,
    });
    expect(declared("pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds")).toMatchObject({
      type: "number",
      exclusiveMinimum: 0,
    });
  });
});

describe("the decision-models settings", () => {
  function declared(key: string): Record<string, unknown> | undefined {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    return (pkg.contributes?.configuration ?? [])
      .flatMap((block) => Object.entries(block.properties ?? {}))
      .find(([k]) => k === key)?.[1];
  }

  it("declares the servers as a machine-scoped list of name, url and models, with no key", () => {
    expect(declared("pi.decisionModels.servers")).toMatchObject({
      type: "array",
      scope: "machine",
      default: [],
      items: {
        type: "object",
        required: ["name", "url", "models"],
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          url: { type: "string" },
          models: { type: "array", items: { type: "string" } },
        },
      },
    });
    const items = declared("pi.decisionModels.servers")?.items as { properties: object };
    expect(Object.keys(items.properties).sort()).toEqual(["models", "name", "url"]);
  });

  it("declares the bound models as a machine-scoped object of provider and model", () => {
    expect(declared("pi.decisionModels.roles")).toMatchObject({
      type: "object",
      scope: "machine",
      default: {},
      additionalProperties: {
        type: "object",
        required: ["provider", "model"],
        additionalProperties: false,
        properties: { provider: { type: "string" }, model: { type: "string" } },
      },
    });
  });
});

describe("numeric constraints of the number settings", () => {
  const NUMERIC_KEYWORDS = [
    "type",
    "minimum",
    "exclusiveMinimum",
    "maximum",
    "exclusiveMaximum",
    "multipleOf",
  ] as const;

  const EXPECTED = [
    {
      key: "pi.tabNameMaxLength",
      constraint: { type: "integer", minimum: 1 },
      why: "the value is the end index of a slice of the first message: 0 leaves every auto-generated name empty, a negative value cuts characters off the end instead, and a fraction is truncated",
    },
    {
      key: "pi.subagent.depthLimit",
      constraint: { type: "integer", minimum: 0 },
      why: "a nested subagent is allowed while its whole-number depth is below the limit: a negative limit acts as 0 and a fraction as the next whole number up, so only whole numbers from 0 mean what they say",
    },
    {
      key: "pi.childSession.stopGraceSeconds",
      constraint: { type: "number", exclusiveMinimum: 0 },
      why: "the reader accepts any finite number above 0, fractions included, and replaces everything else with 30: 0 is refused, so the bound is exclusive and the type is not integer",
    },
    {
      key: "pi.childSession.timeoutSeconds",
      constraint: { type: "number", exclusiveMinimum: 0, maximum: 2147483 },
      why: "the reader accepts any finite number above 0 up to 2147483 (the largest timer the host can set), fractions included, and replaces everything else with 3300: 0 is refused, so the lower bound is exclusive and the type is not integer",
    },
    {
      key: "pi.shellTimeout.seconds",
      constraint: { type: "number", exclusiveMinimum: 0, maximum: 2147483 },
      why: "the package accepts any finite number above 0 up to 2147483, the largest timeout the bash and PowerShell tools take, fractions included, and replaces everything else with the seconds of the shell-timeout config file, or 600 when that has none: 0 is refused, so the lower bound is exclusive and the type is not integer",
    },
    {
      key: "pi.taskflow.sweepMax",
      constraint: { type: "integer", minimum: 0 },
      why: "the value reaches the hook as an environment string read as a whole number: a fraction falls back to 50, and a negative number is a negative slice that removes all but the newest stale files",
    },
    {
      key: "pi.llmWiki.execTimeoutMs",
      constraint: { type: "number", exclusiveMinimum: 0 },
      why: "the reader accepts any finite number above 0, fractions included, and replaces everything else with 15000: a minimum of 1 would refuse 0.5, which the reader accepts",
    },
  ];

  function declaredConstraint(key: string): Record<string, unknown> {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      contributes?: {
        configuration?: Array<{ properties?: Record<string, Record<string, unknown>> }>;
      };
    };
    const prop = (pkg.contributes?.configuration ?? [])
      .flatMap((block) => Object.entries(block.properties ?? {}))
      .find(([k]) => k === key)?.[1];
    expect(prop, `${key} must be declared in the manifest`).toBeDefined();
    return Object.fromEntries(
      NUMERIC_KEYWORDS.filter((word) => prop?.[word] !== undefined).map((word) => [
        word,
        prop?.[word],
      ]),
    );
  }

  it.each(EXPECTED)(
    "declares $key with exactly the type and bounds its reader accepts",
    ({ key, constraint, why }) => {
      expect(declaredConstraint(key), why).toStrictEqual(constraint);
    },
  );
});

describe("the manifest's Workspace Trust declaration", () => {
  it("declares that Restricted Mode is not supported, and says why", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8")) as {
      capabilities?: { untrustedWorkspaces?: { supported?: unknown; description?: unknown } };
    };
    const declared = pkg.capabilities?.untrustedWorkspaces;
    expect(declared?.supported).toBe(false);
    expect(typeof declared?.description).toBe("string");
    expect(String(declared?.description).trim().length).toBeGreaterThan(0);
  });
});
