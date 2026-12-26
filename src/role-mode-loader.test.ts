import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const showWarningMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showWarningMessage,
  },
}));

let mockAgentDir = "";
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => mockAgentDir,
}));

let mockProjectTrusted = true;
vi.mock("./project-trust.ts", () => ({
  getProjectTrust: () => mockProjectTrusted,
}));

await import("./vscode-platform.ts");
const { loadRoleModeConfig, listAllModeEntries } = await import("./role-mode-loader.ts");

const here = path.dirname(fileURLToPath(import.meta.url));
const realDefaultModesYaml = path.resolve(
  here,
  "..",
  "node_modules",
  "@gigamori",
  "pi-role-mode",
  "dist",
  "default-modes.yaml",
);

function mkAgentDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "role-mode-test-agent-"));
}

function mkCwd(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "role-mode-test-cwd-"));
}

function mkDefaultsFile(content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "role-mode-test-defaults-"));
  const target = path.join(dir, "default-modes.yaml");
  fs.writeFileSync(target, content, "utf-8");
  return target;
}

function writeAgentModesYaml(dir: string, content: string) {
  const target = path.join(dir, "extensions", "role-mode");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "modes.yaml"), content, "utf-8");
}

function writeProjectYaml(cwd: string, content: string) {
  const target = path.join(cwd, ".pi", "extensions", "role-mode");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "modes.yaml"), content, "utf-8");
}

describe("loadRoleModeConfig — schema & lookup", () => {
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    agentDir = mkAgentDir();
    cwd = mkCwd();
    mockAgentDir = agentDir;
  });

  it("returns null when neither bundled defaults nor user YAML exist", () => {
    expect(loadRoleModeConfig(cwd)).toBeNull();
  });

  it("loads bundled defaults via opts.defaultsPath", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: |
  M
common: |
  C
modes:
  debug:
    aliases: [verify]
    body: "debug body"
  plan:
    body: "plan body"`,
    );
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config).not.toBeNull();
    expect(config!.meta.trim()).toBe("M");
    expect(Object.keys(config!.modes).sort()).toEqual(["debug", "plan"]);
    expect(config!.modes.debug!.aliases).toEqual(["verify"]);
  });

  it("returns null when meta is empty", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: ""
common: "C"
modes:
  debug:
    body: "B"`,
    );
    expect(loadRoleModeConfig(cwd, { defaultsPath })).toBeNull();
  });

  it("returns null when modes is empty", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: "M"
common: "C"
modes: {}`,
    );
    expect(loadRoleModeConfig(cwd, { defaultsPath })).toBeNull();
  });

  it("drops invalid mode entries but keeps valid ones", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: "M"
common: "C"
modes:
  good:
    body: "ok"
  bad:
    aliases: [123]
    body: "still has body"
  worse:
    body: 42`,
    );
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config).not.toBeNull();
    expect(Object.keys(config!.modes)).toEqual(["good"]);
  });
});

describe("loadRoleModeConfig — merge across tiers", () => {
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    agentDir = mkAgentDir();
    cwd = mkCwd();
    mockAgentDir = agentDir;
  });

  it("agent-level modes.yaml overrides bundled defaults at entry level", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: "default-meta"
common: "default-common"
modes:
  debug:
    aliases: [verify]
    body: "default-debug"
  plan:
    body: "default-plan"`,
    );
    writeAgentModesYaml(
      agentDir,
      `modes:
  debug:
    body: "user-debug"`,
    );
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config!.meta).toBe("default-meta");
    expect(config!.common).toBe("default-common");
    expect(config!.modes.debug!.body).toBe("user-debug");
    expect(config!.modes.debug!.aliases).toBeUndefined();
    expect(config!.modes.plan!.body).toBe("default-plan");
  });

  it("project-local modes.yaml is the final layer", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: "default-meta"
common: "default-common"
modes:
  debug:
    body: "default-debug"`,
    );
    writeProjectYaml(
      cwd,
      `meta: "project-meta"
modes:
  debug:
    body: "project-debug"
  custom:
    body: "project-custom"`,
    );
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config!.meta).toBe("project-meta");
    expect(config!.common).toBe("default-common");
    expect(config!.modes.debug!.body).toBe("project-debug");
    expect(config!.modes.custom!.body).toBe("project-custom");
  });

  it("withholds the project-local tier in an untrusted workspace (Gate B)", () => {
    const defaultsPath = mkDefaultsFile(
      `meta: "default-meta"
modes:
  debug:
    body: "default-debug"`,
    );
    writeProjectYaml(
      cwd,
      `meta: "project-meta"
modes:
  custom:
    body: "project-custom"`,
    );
    mockProjectTrusted = false;
    try {
      const config = loadRoleModeConfig(cwd, { defaultsPath });
      expect(config!.meta).toBe("default-meta");
      expect(config!.modes.debug!.body).toBe("default-debug");
      expect(config!.modes.custom).toBeUndefined();
    } finally {
      mockProjectTrusted = true;
    }
  });
});

describe("loadRoleModeConfig — error handling", () => {
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    agentDir = mkAgentDir();
    cwd = mkCwd();
    mockAgentDir = agentDir;
  });

  it("warns and continues when one YAML is malformed", () => {
    showWarningMessage.mockClear();
    const defaultsPath = mkDefaultsFile(
      `meta: "M"
common: "C"
modes:
  debug:
    body: "ok"`,
    );
    writeAgentModesYaml(agentDir, "modes:\n  debug:\n    body: [unclosed");
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config).not.toBeNull();
    expect(config!.meta).toBe("M");
    expect(showWarningMessage).toHaveBeenCalled();
  });

  it("warns when a YAML is not a mapping at the top level", () => {
    showWarningMessage.mockClear();
    const defaultsPath = mkDefaultsFile(
      `meta: "M"
modes:
  debug:
    body: "ok"`,
    );
    writeAgentModesYaml(agentDir, "[1, 2, 3]");
    const config = loadRoleModeConfig(cwd, { defaultsPath });
    expect(config).not.toBeNull();
    expect(showWarningMessage).toHaveBeenCalled();
  });
});

describe("loadRoleModeConfig — real default-modes.yaml from pi-extensions", () => {
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    agentDir = mkAgentDir();
    cwd = mkCwd();
    mockAgentDir = agentDir;
  });

  it("parses the actual built default-modes.yaml and surfaces builtin modes + aliases", () => {
    if (!fs.existsSync(realDefaultModesYaml)) {
      throw new Error(`Expected real YAML at ${realDefaultModesYaml}`);
    }
    const config = loadRoleModeConfig(cwd, { defaultsPath: realDefaultModesYaml });
    expect(config).not.toBeNull();
    const modes = Object.keys(config!.modes).sort();
    expect(modes).toEqual(
      expect.arrayContaining([
        "ask",
        "debug",
        "discuss",
        "execute",
        "organize",
        "plan",
        "review-process",
        "survey",
      ]),
    );
    expect(config!.modes.execute!.aliases).toEqual(["implement"]);
    expect(config!.modes.debug!.aliases).toEqual(["verify"]);
    expect(config!.meta).toContain("Precedence: Mode > User.");
    expect(config!.meta).not.toContain("Role");
    expect(config!.common).toContain("[Mode: current_mode]");
  });
});

describe("listAllModeEntries", () => {
  it("returns sorted mode names followed by aliases with description", () => {
    const config = {
      meta: "M",
      common: "C",
      modes: {
        debug: { aliases: ["verify"], body: "" },
        ask: { body: "" },
        plan: { body: "" },
        execute: { aliases: ["implement"], body: "" },
      },
    };
    const items = listAllModeEntries(config);
    expect(items.map((i) => i.value)).toEqual(["ask", "debug", "execute", "plan"]);
    expect(items.find((i) => i.value === "debug")?.label).toBe("debug / verify");
    expect(items.find((i) => i.value === "execute")?.label).toBe("execute / implement");
    expect(items.find((i) => i.value === "ask")?.label).toBe("ask");
  });
});
