import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const ui = vi.hoisted(() => ({
  showInputBox: vi.fn(),
  showQuickPick: vi.fn(),
  showWarningMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  withProgress: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: ui,
  ProgressLocation: { Notification: 15 },
}));

const { PackagesController } = await import("./packages-controller.ts");

const INSTALL = "Install";
const INSTALL_NO_SCRIPTS = "Install without running scripts (--ignore-scripts)";
const REMOVE = "Remove";
const UPDATE = "Update";

let root: string;
let cwd: string;
let agentDir: string;
let settingsManager: SettingsManager;
let runCommand: ReturnType<typeof vi.fn>;
let runCommandSync: ReturnType<typeof vi.fn>;
let controller: InstanceType<typeof PackagesController>;

function settingsFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
}

function spawned(): string[][] {
  return runCommand.mock.calls.map((call) => [call[0] as string, ...(call[1] as string[])]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "packages-sdk-"));
  cwd = join(root, "ws", "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });

  for (const fn of Object.values(ui)) fn.mockReset();
  ui.withProgress.mockImplementation(async (_options: unknown, task: (p: unknown) => unknown) =>
    task({ report: vi.fn() }),
  );
  ui.showInformationMessage.mockResolvedValue(undefined);
  ui.showQuickPick.mockImplementation(async (items: unknown[]) => items[0]);

  const prototype = DefaultPackageManager.prototype as any;
  runCommand = vi.spyOn(prototype, "runCommand").mockResolvedValue(undefined) as never;
  runCommandSync = vi
    .spyOn(prototype, "runCommandSync")
    .mockReturnValue(join(root, "global-root")) as never;
  vi.spyOn(prototype, "spawnCommand").mockImplementation(() => {
    throw new Error("a package operation tried to start a process");
  });

  controller = new PackagesController({
    getContext: async () => ({ cwd, agentDir, settingsManager }),
    reloadSession: () => {},
    openReadonlyView: async () => {},
    reloadBlockedBy: () => undefined,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("the package UI over the SDK's package manager, with process spawning replaced", () => {
  it("installs through npm with the arguments the pi CLI uses and lists the package in settings.json", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(spawned()).toEqual([
      [
        "npm",
        "install",
        "left-pad@1.3.0",
        "--prefix",
        join(agentDir, "npm"),
        "--legacy-peer-deps",
        "--no-audit",
        "--no-fund",
      ],
    ]);
    expect(settingsFile().packages).toEqual(["npm:left-pad@1.3.0"]);
    expect(settingsFile()).not.toHaveProperty("npmCommand");
  });

  it("puts --ignore-scripts in front of the subcommand for one install and writes nothing about it", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL_NO_SCRIPTS);

    await controller.install();

    expect(spawned()).toEqual([
      [
        "npm",
        "--ignore-scripts",
        "install",
        "left-pad@1.3.0",
        "--prefix",
        join(agentDir, "npm"),
        "--legacy-peer-deps",
        "--no-audit",
        "--no-fund",
      ],
    ]);
    expect(settingsFile().packages).toEqual(["npm:left-pad@1.3.0"]);
    expect(settingsFile()).not.toHaveProperty("npmCommand");
    expect(settingsManager.getNpmCommand()).toBeUndefined();
  });

  it("does not carry the flag over to the next install", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0").mockResolvedValueOnce("npm:is-odd");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL_NO_SCRIPTS).mockResolvedValueOnce(INSTALL);

    await controller.install();
    await controller.install();

    const [first, second] = spawned();
    expect(first).toContain("--ignore-scripts");
    expect(second).not.toContain("--ignore-scripts");
    expect(second).toContain("is-odd");
  });

  it("removes through npm and drops the package from settings.json", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);
    await controller.install();
    runCommand.mockClear();

    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    ui.showWarningMessage.mockResolvedValueOnce("Remove");
    await controller.remove();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(spawned()).toEqual([
      [
        "npm",
        "uninstall",
        "left-pad",
        "--prefix",
        join(agentDir, "npm"),
        "--legacy-peer-deps",
        "--no-audit",
        "--no-fund",
      ],
    ]);
    expect(settingsFile().packages ?? []).toEqual([]);
  });

  it("installs a local folder without starting any process and lists it", async () => {
    mkdirSync(join(cwd, "fixture-pkg"), { recursive: true });
    ui.showInputBox.mockResolvedValueOnce("./fixture-pkg");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect((settingsFile().packages as string[]).length).toBe(1);
  });

  it("starts no process when the modal is dismissed", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showWarningMessage.mockResolvedValueOnce(undefined);

    await controller.install();

    expect(runCommand).not.toHaveBeenCalled();
    expect(runCommandSync).not.toHaveBeenCalled();
    expect(() => readFileSync(join(agentDir, "settings.json"), "utf8")).toThrow();
  });
});

describe("project scope over the SDK's package manager", () => {
  it("installs into the workspace's own folder and settings.json when the workspace is trusted and the project is chosen", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(spawned()).toEqual([
      [
        "npm",
        "install",
        "left-pad@1.3.0",
        "--prefix",
        join(cwd, ".pi", "npm"),
        "--legacy-peer-deps",
        "--no-audit",
        "--no-fund",
      ],
    ]);
    expect(JSON.parse(readFileSync(join(cwd, ".pi", "settings.json"), "utf8")).packages).toEqual([
      "npm:left-pad@1.3.0",
    ]);
    expect(() => readFileSync(join(agentDir, "settings.json"), "utf8")).toThrow();
  });

  it("does not offer the project in an untrusted workspace and installs for the user", async () => {
    settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
    ui.showQuickPick.mockClear();
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);

    await controller.install();

    expect(ui.showQuickPick).not.toHaveBeenCalled();
    expect(spawned()[0]).toContain(join(agentDir, "npm"));
    expect(settingsFile().packages).toEqual(["npm:left-pad@1.3.0"]);
    expect(() => readFileSync(join(cwd, ".pi", "settings.json"), "utf8")).toThrow();
  });
});

describe("a local folder over the SDK's package manager", () => {
  function makeFolder(name: string): string {
    const path = join(cwd, name);
    mkdirSync(path, { recursive: true });
    return path;
  }

  async function installFolder(name: string, scope: "user" | "project"): Promise<void> {
    makeFolder(name);
    ui.showInputBox.mockResolvedValueOnce(`./${name}`);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) =>
      scope === "project" ? items[1] : items[0],
    );
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);
    await controller.install();
    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    ui.showWarningMessage.mockClear();
    ui.showInformationMessage.mockClear();
  }

  async function removeFirst(): Promise<void> {
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    ui.showWarningMessage.mockResolvedValueOnce(REMOVE);
    await controller.remove();
  }

  function messages(): string[] {
    return ui.showWarningMessage.mock.calls.map((call) => String(call[0]));
  }

  function projectSettingsFile(): Record<string, unknown> {
    return JSON.parse(readFileSync(join(cwd, ".pi", "settings.json"), "utf8"));
  }

  it("is saved relative to the folder of the settings it is in, not to the workspace", async () => {
    await installFolder("fixture-pkg", "user");

    const saved = (settingsFile().packages as string[])[0]!;
    expect(saved).not.toBe("./fixture-pkg");
    expect(saved).toContain("..");
  });

  it("is removed from the user's settings and the folder is left", async () => {
    const folder = join(cwd, "fixture-pkg");
    await installFolder("fixture-pkg", "user");

    await removeFirst();

    expect(messages().join("\n")).not.toContain("No matching package");
    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(settingsFile().packages ?? []).toEqual([]);
    expect(existsSync(folder)).toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
    expect(ui.showInformationMessage.mock.calls[0]![0]).toContain("Removed");
  });

  it("is removed from the workspace's settings", async () => {
    await installFolder("fixture-pkg", "project");
    expect((projectSettingsFile().packages as string[]).length).toBe(1);

    await removeFirst();

    expect(messages().join("\n")).not.toContain("No matching package");
    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(projectSettingsFile().packages ?? []).toEqual([]);
  });

  it("is removed even when its folder is gone", async () => {
    const folder = join(cwd, "fixture-pkg");
    await installFolder("fixture-pkg", "user");
    rmSync(folder, { recursive: true });

    await removeFirst();

    expect(messages().join("\n")).not.toContain("No matching package");
    expect(settingsFile().packages ?? []).toEqual([]);
  });

  it("is removed from the workspace's settings even when its folder is gone", async () => {
    const folder = join(cwd, "fixture-pkg");
    await installFolder("fixture-pkg", "project");
    rmSync(folder, { recursive: true });

    await removeFirst();

    expect(messages().join("\n")).not.toContain("No matching package");
    expect(projectSettingsFile().packages ?? []).toEqual([]);
  });

  it("is installed and removed when its path has a space, without starting a process", async () => {
    const folder = join(cwd, "my pkg");
    ui.showInputBox.mockResolvedValueOnce("./my pkg");
    mkdirSync(folder, { recursive: true });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    const saved = (settingsFile().packages as string[])[0]!;
    expect(saved).toContain("my pkg");

    ui.showWarningMessage.mockClear();
    await removeFirst();

    expect(messages().join("\n")).not.toContain("No matching package");
    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(settingsFile().packages ?? []).toEqual([]);
    expect(existsSync(folder)).toBe(true);
    expect(runCommand).not.toHaveBeenCalled();
    expect(runCommandSync).not.toHaveBeenCalled();
  });

  it("is described in the confirmation as a folder that stays", async () => {
    await installFolder("fixture-pkg", "user");

    await removeFirst();

    const detail = (ui.showWarningMessage.mock.calls[0]![1] as { detail: string }).detail;
    expect(detail).toContain("The folder is left as it is");
    expect(detail).not.toContain("files pi installed for it are deleted");
  });

  it("leaves a second configured folder alone when the first is removed", async () => {
    await installFolder("first-pkg", "user");
    await installFolder("second-pkg", "user");

    await removeFirst();

    const left = settingsFile().packages as string[];
    expect(left).toHaveLength(1);
    expect(left[0]).toContain("second-pkg");
  });

  it("is still removed when the package list also holds an npm package", async () => {
    ui.showInputBox.mockResolvedValueOnce("npm:left-pad@1.3.0");
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    ui.showWarningMessage.mockResolvedValueOnce(INSTALL);
    await controller.install();
    await installFolder("fixture-pkg", "user");
    runCommand.mockClear();

    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    ui.showWarningMessage.mockResolvedValueOnce(REMOVE);
    await controller.remove();

    expect(spawned()).toEqual([]);
    expect(settingsFile().packages).toEqual(["npm:left-pad@1.3.0"]);
  });

  async function updateFirstPackage(): Promise<void> {
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    ui.showWarningMessage.mockResolvedValueOnce(UPDATE);
    await controller.update();
  }

  it("is updated from the user's settings without an error and without starting a process", async () => {
    await installFolder("fixture-pkg", "user");
    const saved = settingsFile().packages;

    await updateFirstPackage();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(ui.showInformationMessage.mock.calls[0]![0]).toMatch(
      /^".*fixture-pkg" is already up to date\.$/,
    );
    expect(settingsFile().packages).toEqual(saved);
    expect(runCommand).not.toHaveBeenCalled();
    expect(runCommandSync).not.toHaveBeenCalled();
  });

  it("is updated from the workspace's settings without an error", async () => {
    await installFolder("fixture-pkg", "project");
    const saved = projectSettingsFile().packages;

    await updateFirstPackage();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(ui.showInformationMessage.mock.calls[0]![0]).toMatch(
      /^".*fixture-pkg" is already up to date\.$/,
    );
    expect(projectSettingsFile().packages).toEqual(saved);
    expect(runCommand).not.toHaveBeenCalled();
  });
});
