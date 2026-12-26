import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  showInputBox: vi.fn(),
  showQuickPick: vi.fn(),
  showWarningMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  withProgress: vi.fn(),
  progressReport: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: ui,
  ProgressLocation: { Notification: 15 },
}));

const { PackagesController, installModal, removeModal, updateModal, updateNotice } =
  await import("./packages-controller.ts");

type ProgressEventLike = { type: string; action: string; source: string; message?: string };
type Pkg = { source: string; scope: "user" | "project"; filtered: boolean; installedPath?: string };

const NPM = "npm:left-pad@1.3.0";
const INSTALL = "Install";
const INSTALL_NO_SCRIPTS = "Install without running scripts (--ignore-scripts)";
const UPDATE = "Update";
const UPDATE_NO_SCRIPTS = "Update without running scripts (--ignore-scripts)";

function setup(
  options: {
    packages?: Pkg[];
    npmCommand?: string[];
    drained?: { scope: string; error: Error }[][];
    context?: boolean;
    trusted?: boolean;
    updateEvents?: ProgressEventLike[];
  } = {},
) {
  const drained = [...(options.drained ?? [])];
  const settings = {
    reload: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    drainErrors: vi.fn(() => drained.shift() ?? []),
    getNpmCommand: vi.fn(() => options.npmCommand),
    isProjectTrusted: vi.fn(() => options.trusted ?? false),
  };
  let onProgress: ((event: ProgressEventLike) => void) | undefined;
  const manager = {
    listConfiguredPackages: vi.fn(() => options.packages ?? []),
    installAndPersist: vi.fn(async () => {}),
    removeAndPersist: vi.fn(async () => true),
    update: vi.fn(async () => {
      for (const event of options.updateEvents ?? []) onProgress?.(event);
    }),
    setProgressCallback: vi.fn((callback?: (event: ProgressEventLike) => void) => {
      onProgress = callback;
    }),
  };
  const created: { cwd: string; agentDir: string; settingsManager: any }[] = [];
  const reloadSession = vi.fn();
  const openReadonlyView = vi.fn(async (_title: string, _body: string) => {});
  const reloadBlockedBy = vi.fn((): "response" | "compaction" | undefined => undefined);
  const controller = new PackagesController({
    getContext: async () =>
      options.context === false
        ? undefined
        : { cwd: "/work", agentDir: "/agent", settingsManager: settings as never },
    reloadSession,
    openReadonlyView,
    reloadBlockedBy,
    createPackageManager: (opts) => {
      created.push(opts as never);
      return manager as never;
    },
  });
  return {
    controller,
    settings,
    manager,
    created,
    reloadSession,
    openReadonlyView,
    reloadBlockedBy,
  };
}

function answer(...choices: (string | undefined)[]) {
  for (const choice of choices) ui.showWarningMessage.mockResolvedValueOnce(choice);
}

function modalCall() {
  const call = ui.showWarningMessage.mock.calls[0]!;
  return {
    message: call[0] as string,
    options: call[1] as { modal: boolean; detail: string },
    buttons: call.slice(2) as string[],
  };
}

beforeEach(() => {
  for (const fn of Object.values(ui)) fn.mockReset();
  ui.withProgress.mockImplementation(async (_options: unknown, task: (p: unknown) => unknown) =>
    task({ report: ui.progressReport }),
  );
  ui.showInformationMessage.mockResolvedValue(undefined);
  ui.showWarningMessage.mockResolvedValue(undefined);
});

describe("Pi: Install Package", () => {
  it("asks for a source and refuses the ones the UI does not take while typing", async () => {
    const { controller } = setup();
    ui.showInputBox.mockResolvedValueOnce(undefined);

    await controller.install();

    const options = ui.showInputBox.mock.calls[0]![0] as { validateInput(v: string): unknown };
    expect(options.validateInput(NPM)).toBeUndefined();
    expect(options.validateInput("./fixture-pkg")).toBeUndefined();
    expect(options.validateInput("./my pkg")).toBeUndefined();
    expect(options.validateInput("C:\\Program Files\\pkg")).toBeUndefined();
    expect(typeof options.validateInput("npm:foo bar")).toBe("string");
    expect(typeof options.validateInput("./my pkg&calc")).toBe("string");
    for (const bad of ["", "npm:foo&calc", "npm:foo|bar", 'npm:"x"', "npm:foo%41", "../x", "foo"]) {
      expect(typeof options.validateInput(bad), JSON.stringify(bad)).toBe("string");
    }
  });

  it("does nothing when the source box is dismissed", async () => {
    const { controller, created } = setup();
    ui.showInputBox.mockResolvedValueOnce(undefined);

    await controller.install();

    expect(ui.showWarningMessage).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it("does not hand a source the UI refuses to the package manager, even when the box let it through", async () => {
    const { controller, manager, created } = setup();
    ui.showInputBox.mockResolvedValueOnce("npm:foo&calc");

    await controller.install();

    expect(ui.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(ui.showWarningMessage).not.toHaveBeenCalled();
    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it("asks in a modal that names the package and its source, and offers installing without scripts", async () => {
    const { controller } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(undefined);

    await controller.install();

    const { message, options, buttons } = modalCall();
    expect(message).toBe('Install "left-pad"?');
    expect(options.modal).toBe(true);
    expect(options.detail).toContain("Package: left-pad");
    expect(options.detail).toContain(`Source: ${NPM}`);
    expect(options.detail).toContain("Scope: user (all projects)");
    expect(options.detail).toContain("install scripts");
    expect(buttons).toEqual([INSTALL, INSTALL_NO_SCRIPTS]);
  });

  it("installs nothing, and builds no package manager, when the modal is dismissed", async () => {
    const { controller, manager, created, settings } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(undefined);

    await controller.install();

    expect(manager.installAndPersist).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    expect(settings.flush).not.toHaveBeenCalled();
  });

  it("installs with the configured npm command when the plain button is pressed", async () => {
    const { controller, manager, created, settings } = setup({ npmCommand: ["npm"] });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);

    await controller.install();

    expect(manager.installAndPersist).toHaveBeenCalledWith(NPM, { local: false });
    expect(created).toHaveLength(1);
    expect(created[0]!.settingsManager.getNpmCommand()).toEqual(["npm"]);
    expect(created[0]!.cwd).toBe("/work");
    expect(created[0]!.agentDir).toBe("/agent");
    expect(settings.flush).toHaveBeenCalledTimes(1);
  });

  it("installs with --ignore-scripts for this install only when that button is pressed", async () => {
    const { controller, manager, created, settings } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL_NO_SCRIPTS);

    await controller.install();

    expect(manager.installAndPersist).toHaveBeenCalledWith(NPM, { local: false });
    expect(created[0]!.settingsManager.getNpmCommand()).toEqual(["npm", "--ignore-scripts"]);
    expect(settings.getNpmCommand()).toBeUndefined();
    expect(ui.showInformationMessage.mock.calls[0]![0]).toContain(
      "without running its install scripts",
    );
  });

  it("does not leak the flag into the next install", async () => {
    const { controller, created } = setup();
    ui.showInputBox.mockResolvedValue(NPM);
    answer(INSTALL_NO_SCRIPTS, INSTALL);

    await controller.install();
    await controller.install();

    expect(created[0]!.settingsManager.getNpmCommand()).toEqual(["npm", "--ignore-scripts"]);
    expect(created[1]!.settingsManager.getNpmCommand()).toBeUndefined();
  });

  it("adds the flag after a custom npm command", async () => {
    const { controller, created } = setup({ npmCommand: ["node", "npm-cli.js"] });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL_NO_SCRIPTS);

    await controller.install();

    expect(created[0]!.settingsManager.getNpmCommand()).toEqual([
      "node",
      "npm-cli.js",
      "--ignore-scripts",
    ]);
  });

  it("offers only the plain button for a package manager whose flag placement is not verified", async () => {
    const { controller, manager } = setup({ npmCommand: ["pnpm"] });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(undefined);

    await controller.install();

    const { buttons, options } = modalCall();
    expect(buttons).toEqual([INSTALL]);
    expect(options.detail).toContain("not plain npm");
    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("offers a local folder only the plain button and says nothing is downloaded", async () => {
    const { controller } = setup();
    ui.showInputBox.mockResolvedValueOnce("./fixture-pkg");
    answer(undefined);

    await controller.install();

    const { message, buttons, options } = modalCall();
    expect(message).toBe('Install "fixture-pkg"?');
    expect(buttons).toEqual([INSTALL]);
    expect(options.detail).toContain("Nothing is downloaded or built");
  });

  it("installs a local folder whose path has spaces and names it by its folder", async () => {
    const { controller, manager } = setup();
    ui.showInputBox.mockResolvedValueOnce("C:/Program Files/my pkg");
    answer(INSTALL);

    await controller.install();

    const { message, options } = modalCall();
    expect(message).toBe('Install "my pkg"?');
    expect(options.detail).toContain("Source: C:/Program Files/my pkg");
    expect(manager.installAndPersist).toHaveBeenCalledWith("C:/Program Files/my pkg", {
      local: false,
    });
  });

  it("does not hand a source with a space to the package manager when it is not a local path", async () => {
    const { controller, manager } = setup();
    ui.showInputBox.mockResolvedValueOnce("npm:foo bar");

    await controller.install();

    expect(ui.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("asks in a modal whether to reload after an install and reloads only when asked to", async () => {
    const first = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    ui.showInformationMessage.mockResolvedValueOnce("Reload");
    await first.controller.install();
    expect(first.reloadSession).toHaveBeenCalledTimes(1);
    expect(ui.showInformationMessage.mock.calls[0]).toStrictEqual([
      'Installed "left-pad". Reload extensions and settings to apply it.',
      { modal: true },
      "Reload",
    ]);

    const second = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    ui.showInformationMessage.mockResolvedValueOnce(undefined);
    await second.controller.install();
    expect(second.reloadSession).not.toHaveBeenCalled();
  });

  it("shows the package manager's progress messages and stops listening afterwards", async () => {
    const { controller, manager } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    manager.installAndPersist.mockImplementationOnce(async () => {
      const callback = manager.setProgressCallback.mock.calls[0]![0] as (e: unknown) => void;
      callback({
        type: "start",
        action: "install",
        source: NPM,
        message: "Installing left-pad...",
      });
      callback({ type: "progress", action: "install", source: NPM });
    });

    await controller.install();

    expect(ui.progressReport).toHaveBeenCalledTimes(1);
    expect(ui.progressReport).toHaveBeenCalledWith({ message: "Installing left-pad..." });
    expect(manager.setProgressCallback.mock.calls.at(-1)![0]).toBeUndefined();
  });

  it("reports a failed install and does not offer a reload", async () => {
    const { controller, manager } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    manager.installAndPersist.mockRejectedValueOnce(new Error("npm exited with code 1"));

    await controller.install();

    expect(ui.showErrorMessage).toHaveBeenCalledWith("Pi packages: npm exited with code 1");
    expect(ui.showInformationMessage).not.toHaveBeenCalled();
    expect(manager.setProgressCallback.mock.calls.at(-1)![0]).toBeUndefined();
  });

  it("reports a settings.json that could not be written", async () => {
    const { controller } = setup({
      drained: [[], [{ scope: "global", error: new Error("EACCES: permission denied") }]],
    });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("settings.json was not written");
    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("EACCES");
    expect(ui.showInformationMessage).not.toHaveBeenCalled();
  });

  it("stops before asking anything when settings.json cannot be read", async () => {
    const { controller, manager } = setup({
      drained: [[{ scope: "global", error: new Error("Unexpected token") }]],
    });

    await controller.install();

    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("settings.json could not be read");
    expect(ui.showInputBox).not.toHaveBeenCalled();
    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("says so when there is no session to take settings from", async () => {
    const { controller } = setup({ context: false });

    await controller.install();

    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("no Pi session");
    expect(ui.showInputBox).not.toHaveBeenCalled();
  });

  it("refuses a second operation while one is waiting for an answer", async () => {
    const { controller } = setup();
    let release!: (value: string | undefined) => void;
    ui.showInputBox.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

    const first = controller.install();
    await Promise.resolve();
    await Promise.resolve();
    await controller.install();
    expect(ui.showWarningMessage).toHaveBeenCalledWith(
      "Another Pi package operation is still running.",
    );
    expect(ui.showInputBox).toHaveBeenCalledTimes(1);
    release(undefined);
    await first;

    ui.showInputBox.mockResolvedValueOnce(undefined);
    await controller.install();
    expect(ui.showInputBox).toHaveBeenCalledTimes(2);
  });
});

describe("Pi: Remove Package", () => {
  const packages: Pkg[] = [
    {
      source: NPM,
      scope: "user",
      filtered: false,
      installedPath: "/agent/npm/node_modules/left-pad",
    },
    { source: "git:github.com/user/repo", scope: "user", filtered: true },
    { source: "./project-pkg", scope: "project", filtered: false },
  ];

  it("says so when nothing is configured", async () => {
    const { controller } = setup();

    await controller.remove();

    expect(ui.showInformationMessage).toHaveBeenCalledWith("No Pi packages are configured.");
    expect(ui.showQuickPick).not.toHaveBeenCalled();
  });

  it("lists the user's packages to choose from", async () => {
    const { controller } = setup({ packages });
    ui.showQuickPick.mockResolvedValueOnce(undefined);

    await controller.remove();

    const items = ui.showQuickPick.mock.calls[0]![0] as { label: string; description: string }[];
    expect(items.map((item) => item.label)).toEqual([NPM, "git:github.com/user/repo"]);
    expect(items.every((item) => item.description === "user")).toBe(true);
  });

  it("asks in a modal that names the package and its source before removing", async () => {
    const { controller, manager } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(undefined);

    await controller.remove();

    const { message, options, buttons } = modalCall();
    expect(message).toBe('Remove "left-pad"?');
    expect(options.modal).toBe(true);
    expect(options.detail).toContain("Package: left-pad");
    expect(options.detail).toContain(`Source: ${NPM}`);
    expect(options.detail).toContain("files pi installed for it are deleted");
    expect(buttons).toEqual(["Remove"]);
    expect(manager.removeAndPersist).not.toHaveBeenCalled();
  });

  it("tells the user a local folder stays", () => {
    const modal = removeModal({ name: "project-pkg", source: "./project-pkg", local: false });
    expect(modal.detail).toContain("The folder is left as it is");
  });

  it.each(["../ws/pkg", "..\\..\\ws\\pkg", "pkgs/mine", "/abs/pkg", "C:\\work\\pkg", "~/pkg"])(
    "tells the user the folder saved as %s stays",
    (source) => {
      const modal = removeModal({ name: "pkg", source, local: false });
      expect(modal.detail).toContain("The folder is left as it is");
      expect(modal.detail).not.toContain("deleted");
    },
  );

  it.each([NPM, "git:github.com/user/repo", "https://github.com/user/repo"])(
    "tells the user the files pi installed for %s are deleted",
    (source) => {
      const modal = removeModal({ name: "pkg", source, local: false });
      expect(modal.detail).toContain("files pi installed for it are deleted");
    },
  );

  it("hands the folder a local package was found in to the package manager", async () => {
    const { controller, manager } = setup({
      packages: [{ source: "../ws/pkg", scope: "user", filtered: false, installedPath: "/ws/pkg" }],
    });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");

    await controller.remove();

    expect(manager.removeAndPersist).toHaveBeenCalledWith("/ws/pkg", { local: false });
    expect(ui.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(ui.showInformationMessage.mock.calls[0]![0]).toContain("Removed");
  });

  it("resolves a saved relative folder against the agent directory when the folder is gone", async () => {
    const { controller, manager } = setup({
      packages: [{ source: "../ws/pkg", scope: "user", filtered: false }],
    });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");

    await controller.remove();

    expect(manager.removeAndPersist).toHaveBeenCalledWith(resolve("/agent", "../ws/pkg"), {
      local: false,
    });
  });

  it("hands an absolute saved folder over as it is saved", async () => {
    const { controller, manager } = setup({
      packages: [{ source: resolve("/ws/pkg"), scope: "user", filtered: false }],
    });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");

    await controller.remove();

    expect(manager.removeAndPersist).toHaveBeenCalledWith(resolve("/ws/pkg"), { local: false });
  });

  it("hands a git package over as it is saved even when it has an installed path", async () => {
    const source = "git:github.com/user/repo";
    const { controller, manager } = setup({
      packages: [{ source, scope: "user", filtered: false, installedPath: "/agent/git/repo" }],
    });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");

    await controller.remove();

    expect(manager.removeAndPersist).toHaveBeenCalledWith(source, { local: false });
  });

  it("removes the chosen package after the user confirms and asks in a modal whether to reload", async () => {
    const { controller, manager, created, settings } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");

    await controller.remove();

    expect(manager.removeAndPersist).toHaveBeenCalledWith(NPM, { local: false });
    expect(created[0]!.settingsManager.getNpmCommand()).toBeUndefined();
    expect(settings.flush).toHaveBeenCalledTimes(1);
    expect(ui.showInformationMessage.mock.calls[0]).toStrictEqual([
      'Removed "left-pad". Reload extensions and settings to apply it.',
      { modal: true },
      "Reload",
    ]);
  });

  it("warns when the manager finds no matching package", async () => {
    const { controller, manager } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer("Remove");
    manager.removeAndPersist.mockResolvedValueOnce(false);

    await controller.remove();

    expect(ui.showWarningMessage).toHaveBeenLastCalledWith(
      `No matching package was found for ${NPM}.`,
    );
    expect(ui.showInformationMessage).not.toHaveBeenCalled();
  });

  it("removes nothing when the pick or the modal is dismissed", async () => {
    const first = setup({ packages });
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await first.controller.remove();
    expect(first.manager.removeAndPersist).not.toHaveBeenCalled();
    expect(ui.showWarningMessage).not.toHaveBeenCalled();

    const second = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(undefined);
    await second.controller.remove();
    expect(second.manager.removeAndPersist).not.toHaveBeenCalled();
  });
});

describe("Pi: Update Packages", () => {
  const packages: Pkg[] = [
    { source: NPM, scope: "user", filtered: false },
    { source: "git:github.com/user/repo", scope: "user", filtered: false },
  ];

  it("offers all packages first, then each of the user's packages", async () => {
    const { controller } = setup({ packages });
    ui.showQuickPick.mockResolvedValueOnce(undefined);

    await controller.update();

    const items = ui.showQuickPick.mock.calls[0]![0] as { label: string }[];
    expect(items.map((item) => item.label)).toEqual([
      "All configured packages",
      NPM,
      "git:github.com/user/repo",
    ]);
  });

  it("asks before updating everything and updates nothing when the modal is dismissed", async () => {
    const { controller, manager, created } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(undefined);

    await controller.update();

    const { message, options, buttons } = modalCall();
    expect(message).toBe("Update all packages?");
    expect(options.modal).toBe(true);
    expect(options.detail).toContain("All configured packages will be updated.");
    expect(buttons).toEqual([UPDATE, UPDATE_NO_SCRIPTS]);
    expect(manager.update).not.toHaveBeenCalled();
    expect(created, "only the manager that lists the packages was built").toHaveLength(1);
  });

  it("updates every package with the configured npm command", async () => {
    const { controller, manager, created } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(UPDATE);

    await controller.update();

    expect(manager.update).toHaveBeenCalledWith(undefined);
    expect(created.at(-1)!.settingsManager.getNpmCommand()).toBeUndefined();
  });

  it("updates one package, without install scripts when that button is pressed", async () => {
    const { controller, manager, created } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(UPDATE_NO_SCRIPTS);

    await controller.update();

    const { message, options } = (() => {
      const call = ui.showWarningMessage.mock.calls[0]!;
      return { message: call[0] as string, options: call[1] as { detail: string } };
    })();
    expect(message).toBe('Update "left-pad"?');
    expect(options.detail).toContain(`Source: ${NPM}`);
    expect(manager.update).toHaveBeenCalledWith(NPM);
    expect(created.at(-1)!.settingsManager.getNpmCommand()).toEqual(["npm", "--ignore-scripts"]);
    expect(
      created[0]!.settingsManager.getNpmCommand(),
      "listing keeps the configured command",
    ).toBeUndefined();
  });
});

describe("Pi: Update Packages — what the update reports", () => {
  const packages: Pkg[] = [
    { source: NPM, scope: "user", filtered: false },
    { source: "git:github.com/user/repo", scope: "user", filtered: false },
  ];
  const changeMessage = `${NPM} 1.3.0 -> 1.3.1`;
  const changed = (source: string, message: string): ProgressEventLike => ({
    type: "result",
    action: "update",
    source,
    message,
  });
  const warned = (message: string): ProgressEventLike => ({
    type: "progress",
    action: "update",
    source: NPM,
    message,
  });
  const started: ProgressEventLike = {
    type: "start",
    action: "update",
    source: NPM,
    message: "Updating left-pad",
  };

  async function updateAll(events: ProgressEventLike[], afterNotice?: string) {
    const made = setup({ packages, updateEvents: events });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(UPDATE);
    if (afterNotice !== undefined) ui.showInformationMessage.mockResolvedValueOnce(afterNotice);
    await made.controller.update();
    return made;
  }

  function notice() {
    const call = ui.showInformationMessage.mock.calls[0]!;
    const rest = call.slice(1);
    return {
      message: call[0] as string,
      options: rest.find((arg) => typeof arg === "object") as
        | { modal?: boolean; detail?: string }
        | undefined,
      buttons: rest.filter((arg) => typeof arg === "string") as string[],
    };
  }

  it("counts the changed packages and asks in a modal whether to reload, with the changes as the detail", async () => {
    await updateAll([
      started,
      changed(NPM, changeMessage),
      changed("git:github.com/user/repo", "git:github.com/user/repo abc1234 -> def5678"),
    ]);

    expect(notice().message).toBe(
      "Updated 2 packages. Reload extensions and settings to apply it.",
    );
    expect(notice().options).toStrictEqual({
      modal: true,
      detail: [
        "Updated 2 packages:",
        `  ${changeMessage}`,
        "  git:github.com/user/repo abc1234 -> def5678",
      ].join("\n"),
    });
    expect(notice().buttons).toEqual(["Reload"]);
  });

  it("puts the warnings of an update that changed something into the detail of the modal", async () => {
    await updateAll([changed(NPM, changeMessage), warned("registry metadata is stale")]);

    expect(notice().options?.detail).toBe(
      [
        "Updated 1 package:",
        `  ${changeMessage}`,
        "",
        "Warnings:",
        "  registry metadata is stale",
      ].join("\n"),
    );
    expect(notice().buttons).toEqual(["Reload"]);
  });

  it("says one package in the singular", async () => {
    await updateAll([changed(NPM, changeMessage)]);

    expect(notice().message).toContain("Updated 1 package.");
  });

  it("reloads when Reload is chosen", async () => {
    const { reloadSession } = await updateAll([changed(NPM, changeMessage)], "Reload");

    expect(reloadSession).toHaveBeenCalledTimes(1);
  });

  it("does nothing more when the modal is cancelled", async () => {
    const { reloadSession, reloadBlockedBy, openReadonlyView } = await updateAll([
      changed(NPM, changeMessage),
    ]);

    expect(ui.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(reloadSession).not.toHaveBeenCalled();
    expect(reloadBlockedBy).not.toHaveBeenCalled();
    expect(openReadonlyView).not.toHaveBeenCalled();
  });

  it("does not offer a reload when nothing changed, and says the packages are up to date", async () => {
    const { reloadSession, openReadonlyView } = await updateAll([started]);

    expect(notice()).toEqual({
      message: "Packages are already up to date.",
      options: undefined,
      buttons: [],
    });
    expect(reloadSession).not.toHaveBeenCalled();
    expect(openReadonlyView).not.toHaveBeenCalled();
  });

  it("points at the warnings, with Details and no reload, in a notification that is not a modal, when nothing changed and something warned", async () => {
    await updateAll([warned("registry metadata is stale")]);

    expect(notice()).toEqual({
      message: "No packages were updated, see the warnings.",
      options: undefined,
      buttons: ["Details"],
    });
  });

  it("opens the warnings in a read-only view with Details, and does not ask to reload again", async () => {
    const { reloadSession, openReadonlyView } = await updateAll(
      [warned("registry metadata is stale")],
      "Details",
    );

    expect(openReadonlyView).toHaveBeenCalledTimes(1);
    expect(openReadonlyView).toHaveBeenCalledWith(
      "Package update details",
      ["Warnings:", "  registry metadata is stale"].join("\n"),
    );
    expect(ui.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(reloadSession).not.toHaveBeenCalled();
  });

  it("reports a failure to open the details", async () => {
    const made = setup({ packages, updateEvents: [warned("registry metadata is stale")] });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(UPDATE);
    ui.showInformationMessage.mockResolvedValueOnce("Details");
    made.openReadonlyView.mockRejectedValueOnce(new Error("no editor"));

    await made.controller.update();

    expect(ui.showErrorMessage).toHaveBeenCalledWith("Pi packages: no editor");
  });

  it("names the package when one package was updated", async () => {
    const { controller } = setup({ packages });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(UPDATE);

    await controller.update();

    expect(notice().message).toBe('"left-pad" is already up to date.');
  });

  it("ignores a result event of another action and an event without a message", async () => {
    await updateAll([
      { type: "result", action: "install", source: NPM, message: "installed" },
      { type: "result", action: "update", source: NPM },
      { type: "progress", action: "update", source: NPM },
    ]);

    expect(notice().message).toBe("Packages are already up to date.");
  });

  it("keeps saying that install scripts did not run", () => {
    expect(
      updateNotice({
        outcome: { updated: [changeMessage], warnings: [] },
        ignoreScripts: true,
      }).message,
    ).toBe("Updated 1 package without running install scripts.");
  });

  it("still shows the progress message in the progress notification", async () => {
    await updateAll([started]);

    expect(ui.progressReport).toHaveBeenCalledWith({ message: "Updating left-pad" });
  });
});

describe("Pi: List Packages", () => {
  it("shows every configured package with its scope and where it is installed", async () => {
    const { controller } = setup({
      packages: [
        {
          source: NPM,
          scope: "user",
          filtered: false,
          installedPath: "/agent/npm/node_modules/left-pad",
        },
        { source: "./project-pkg", scope: "project", filtered: true },
      ],
    });
    ui.showQuickPick.mockResolvedValueOnce(undefined);

    await controller.list();

    const items = ui.showQuickPick.mock.calls[0]![0] as {
      label: string;
      description: string;
      detail: string;
    }[];
    expect(items).toEqual([
      {
        label: NPM,
        description: "user",
        detail: "/agent/npm/node_modules/left-pad",
      },
      { label: "./project-pkg", description: "project, filtered", detail: "Not installed" },
    ]);
  });

  it("says so when nothing is configured", async () => {
    const { controller } = setup();

    await controller.list();

    expect(ui.showInformationMessage).toHaveBeenCalledWith("No Pi packages are configured.");
  });
});

describe("the notice after a package command", () => {
  const BUSY = "Another Pi package operation is still running.";
  const NOTIFIED = [
    {
      command: "install",
      run: (controller: InstanceType<typeof PackagesController>) => controller.install(),
      prepare: () => {
        ui.showInputBox.mockResolvedValueOnce(NPM);
        answer(INSTALL);
      },
      options: {},
    },
    {
      command: "remove",
      run: (controller: InstanceType<typeof PackagesController>) => controller.remove(),
      prepare: () => {
        ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
        answer("Remove");
      },
      options: { packages: [{ source: NPM, scope: "user", filtered: false }] as Pkg[] },
    },
    {
      command: "update",
      run: (controller: InstanceType<typeof PackagesController>) => controller.update(),
      prepare: () => {
        ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
        answer(UPDATE);
      },
      options: {
        packages: [{ source: NPM, scope: "user", filtered: false }] as Pkg[],
        updateEvents: [
          { type: "result", action: "update", source: NPM, message: `${NPM} 1.3.0 -> 1.3.1` },
        ],
      },
    },
  ];

  it("lets the next command start while the notice of an update that only warned waits for an answer", async () => {
    const { controller } = setup({
      packages: [{ source: NPM, scope: "user", filtered: false }],
      updateEvents: [
        { type: "progress", action: "update", source: NPM, message: "registry metadata is stale" },
      ],
    });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(UPDATE);
    let answerNotice!: (value: string | undefined) => void;
    ui.showInformationMessage.mockReturnValueOnce(
      new Promise((resolve) => (answerNotice = resolve)),
    );

    const first = controller.update();
    await vi.waitFor(() => expect(ui.showInformationMessage).toHaveBeenCalledTimes(1));
    ui.showInputBox.mockResolvedValueOnce(undefined);
    await controller.install();

    expect(ui.showWarningMessage).not.toHaveBeenCalledWith(BUSY);
    expect(ui.showInputBox, "the next command asked for its source").toHaveBeenCalled();
    answerNotice(undefined);
    await first;
  });

  it("still refuses a second command while the first one is working", async () => {
    const { controller, manager } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    let finish!: () => void;
    manager.installAndPersist.mockReturnValueOnce(
      new Promise<void>((resolve) => (finish = resolve)),
    );

    const first = controller.install();
    await vi.waitFor(() => expect(manager.installAndPersist).toHaveBeenCalledTimes(1));
    await controller.install();

    expect(ui.showWarningMessage).toHaveBeenCalledWith(BUSY);
    finish();
    await first;
  });

  it("reports a reload that fails", async () => {
    const { controller, reloadSession } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    ui.showInformationMessage.mockResolvedValueOnce("Reload");
    reloadSession.mockRejectedValueOnce(new Error("session is gone"));

    await controller.install();

    expect(ui.showErrorMessage).toHaveBeenCalledWith("Pi packages: session is gone");
  });

  const NOT_APPLIED = (what: string) =>
    `The package change is not applied yet. When the ${what} finishes, run /reload or "Pi: Reload Extensions & Settings".`;

  it.each(NOTIFIED)(
    "does not reload after $command when Reload is pressed while a response is running, and says how to apply the change",
    async ({ run, prepare, options }) => {
      const { controller, reloadSession, reloadBlockedBy } = setup(options);
      prepare();
      reloadBlockedBy.mockReturnValue("response");
      ui.showInformationMessage.mockResolvedValueOnce("Reload");

      await run(controller);

      expect(reloadSession).not.toHaveBeenCalled();
      expect(ui.showWarningMessage).toHaveBeenLastCalledWith(NOT_APPLIED("response"));
      expect(ui.showInformationMessage).toHaveBeenCalledTimes(1);
    },
  );

  it("says compaction, not response, when Reload is pressed while the session compacts", async () => {
    const { controller, reloadSession, reloadBlockedBy } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    reloadBlockedBy.mockReturnValue("compaction");
    ui.showInformationMessage.mockResolvedValueOnce("Reload");

    await controller.install();

    expect(reloadSession).not.toHaveBeenCalled();
    expect(ui.showWarningMessage).toHaveBeenLastCalledWith(NOT_APPLIED("compaction"));
  });

  it("asks whether the session is busy when Reload is pressed and not when the modal opens", async () => {
    const { controller, reloadSession, reloadBlockedBy } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    let answerModal!: (value: string | undefined) => void;
    ui.showInformationMessage.mockReturnValueOnce(
      new Promise((resolve) => (answerModal = resolve)),
    );

    const running = controller.install();
    await vi.waitFor(() => expect(ui.showInformationMessage).toHaveBeenCalledTimes(1));
    expect(reloadBlockedBy).not.toHaveBeenCalled();
    reloadBlockedBy.mockReturnValue("response");
    answerModal("Reload");
    await running;

    expect(reloadBlockedBy).toHaveBeenCalledTimes(1);
    expect(reloadSession).not.toHaveBeenCalled();
    expect(ui.showWarningMessage).toHaveBeenLastCalledWith(NOT_APPLIED("response"));
  });

  it("reloads once when Reload is pressed and nothing blocks it", async () => {
    const { controller, reloadSession, reloadBlockedBy } = setup();
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);
    ui.showInformationMessage.mockResolvedValueOnce("Reload");

    await controller.install();

    expect(reloadBlockedBy).toHaveBeenCalledTimes(1);
    expect(reloadSession).toHaveBeenCalledTimes(1);
    expect(ui.showWarningMessage.mock.calls.map((call) => call[0])).toEqual([
      'Install "left-pad"?',
    ]);
  });
});

describe("modal texts", () => {
  it("name the package, the source and the risk in every modal", () => {
    const install = installModal({
      name: "left-pad",
      source: NPM,
      kind: "npm",
      local: false,
      canSkipScripts: true,
    });
    const remove = removeModal({ name: "left-pad", source: NPM, local: false });
    const update = updateModal({ target: '"left-pad"', source: NPM, canSkipScripts: true });
    for (const modal of [install, remove, update]) {
      expect(modal.detail, modal.message).toContain(NPM);
    }
    expect(install.detail).toContain("full access to your machine");
    expect(update.detail).toContain("full access to your machine");
  });
});

describe("project scope", () => {
  const withProject: Pkg[] = [
    { source: NPM, scope: "user", filtered: false },
    { source: "./project-pkg", scope: "project", filtered: false },
  ];

  const labels = () =>
    (ui.showQuickPick.mock.calls[0]![0] as { label: string }[]).map((i) => i.label);

  it("asks where to install when the workspace is trusted, and stops if that is dismissed", async () => {
    const { controller, manager } = setup({ trusted: true });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockResolvedValueOnce(undefined);

    await controller.install();

    expect(labels()).toEqual(["User", "Project"]);
    expect(ui.showWarningMessage).not.toHaveBeenCalled();
    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("does not offer the project when the workspace is not trusted and installs for the user", async () => {
    const { controller, manager } = setup({ trusted: false });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);

    await controller.install();

    expect(ui.showQuickPick).not.toHaveBeenCalled();
    expect(modalCall().options.detail).toContain("Scope: user (all projects)");
    expect(manager.installAndPersist).toHaveBeenCalledWith(NPM, { local: false });
  });

  it("installs for the user when that is chosen", async () => {
    const { controller, manager } = setup({ trusted: true });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[0]);
    answer(INSTALL);

    await controller.install();

    expect(modalCall().options.detail).toContain("Scope: user (all projects)");
    expect(manager.installAndPersist).toHaveBeenCalledWith(NPM, { local: false });
  });

  it("installs for the project when that is chosen, and the modal says who gets it", async () => {
    const { controller, manager } = setup({ trusted: true });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(INSTALL);

    await controller.install();

    const { options } = modalCall();
    expect(options.detail).toContain("Scope: project (this workspace)");
    expect(options.detail).toContain("Anyone who trusts this workspace");
    expect(manager.installAndPersist).toHaveBeenCalledWith(NPM, { local: true });
  });

  it("installs nothing for the project when the modal is dismissed", async () => {
    const { controller, manager } = setup({ trusted: true });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(undefined);

    await controller.install();

    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("refuses the project when trust is gone by the time the install starts", async () => {
    const { controller, manager, settings } = setup({ trusted: true });
    settings.isProjectTrusted.mockReturnValueOnce(true).mockReturnValue(false);
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("not trusted");
    expect(manager.installAndPersist).not.toHaveBeenCalled();
  });

  it("reports a project settings file that could not be written", async () => {
    const { controller } = setup({
      trusted: true,
      drained: [[], [{ scope: "project", error: new Error("EACCES: .pi/settings.json") }]],
    });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage.mock.calls[0]![0]).toContain("settings.json was not written");
    expect(ui.showInformationMessage).not.toHaveBeenCalled();
  });

  it("ignores a project settings error when only the user's settings were written", async () => {
    const { controller } = setup({
      trusted: false,
      drained: [[], [{ scope: "project", error: new Error("unreadable .pi/settings.json") }]],
    });
    ui.showInputBox.mockResolvedValueOnce(NPM);
    answer(INSTALL);

    await controller.install();

    expect(ui.showErrorMessage).not.toHaveBeenCalled();
    expect(ui.showInformationMessage).toHaveBeenCalledTimes(1);
  });

  it("offers a project package for removal only in a trusted workspace", async () => {
    const trusted = setup({ packages: withProject, trusted: true });
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await trusted.controller.remove();
    expect(labels()).toEqual([NPM, "./project-pkg"]);

    ui.showQuickPick.mockClear();
    const untrusted = setup({ packages: withProject, trusted: false });
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await untrusted.controller.remove();
    expect(labels()).toEqual([NPM]);
  });

  it("removes a project package from the project's settings after confirming", async () => {
    const { controller, manager } = setup({ packages: withProject, trusted: true });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[1]);
    answer("Remove");

    await controller.remove();

    const { options } = modalCall();
    expect(options.detail).toContain("Package: project-pkg");
    expect(options.detail).toContain("Source: ./project-pkg");
    expect(options.detail).toContain("Scope: project (this workspace)");
    expect(manager.removeAndPersist).toHaveBeenCalledWith(resolve("/work", ".pi", "project-pkg"), {
      local: true,
    });
  });

  it("offers project packages for update only in a trusted workspace", async () => {
    const trusted = setup({ packages: withProject, trusted: true });
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await trusted.controller.update();
    expect(labels()).toEqual(["All configured packages", NPM, "./project-pkg"]);

    ui.showQuickPick.mockClear();
    const untrusted = setup({ packages: withProject, trusted: false });
    ui.showQuickPick.mockResolvedValueOnce(undefined);
    await untrusted.controller.update();
    expect(labels()).toEqual(["All configured packages", NPM]);
  });

  it("names the scope when one package is updated", async () => {
    const { controller, manager } = setup({ packages: withProject, trusted: true });
    ui.showQuickPick.mockImplementationOnce(async (items: unknown[]) => items[2]);
    answer(UPDATE);

    await controller.update();

    expect(modalCall().options.detail).toContain("Scope: project (this workspace)");
    expect(manager.update).toHaveBeenCalledWith(resolve("/work", ".pi", "project-pkg"));
  });

  it("lists packages of both scopes", async () => {
    const { controller } = setup({ packages: withProject, trusted: true });
    ui.showQuickPick.mockResolvedValueOnce(undefined);

    await controller.list();

    const items = ui.showQuickPick.mock.calls[0]![0] as { label: string; description: string }[];
    expect(items.map((item) => [item.label, item.description])).toEqual([
      [NPM, "user"],
      ["./project-pkg", "project"],
    ]);
  });
});
