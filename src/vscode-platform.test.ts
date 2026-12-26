import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { runWithOrigin, type OriginContext } from "./core/origin-context.ts";
import { platform } from "./core/platform.ts";
import {
  bindExtensionContext,
  bindOriginUi,
  vscodePlatform,
  type OriginUiSink,
} from "./vscode-platform.ts";

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    withProgress: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  workspace: {
    getConfiguration: vi.fn(),
    workspaceFolders: undefined as unknown,
    fs: { readFile: vi.fn() },
  },
  env: { clipboard: { writeText: vi.fn() }, openExternal: vi.fn() },
  commands: { executeCommand: vi.fn() },
  extensions: { getExtension: vi.fn() },
  Uri: {
    file: (fsPath: string) => ({ fsPath }),
    parse: (value: string) => ({ value }),
  },
  ProgressLocation: { Notification: 15 },
}));

const mocked = vscode as unknown as {
  window: Record<
    | "showInformationMessage"
    | "showWarningMessage"
    | "showErrorMessage"
    | "setStatusBarMessage"
    | "withProgress"
    | "showSaveDialog",
    ReturnType<typeof vi.fn>
  >;
  workspace: {
    getConfiguration: ReturnType<typeof vi.fn>;
    workspaceFolders: unknown;
    fs: { readFile: ReturnType<typeof vi.fn> };
  };
  env: {
    clipboard: { writeText: ReturnType<typeof vi.fn> };
    openExternal: ReturnType<typeof vi.fn>;
  };
  commands: { executeCommand: ReturnType<typeof vi.fn> };
  extensions: { getExtension: ReturnType<typeof vi.fn> };
};

describe("vscodePlatform", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.workspace.workspaceFolders = undefined;
  });

  it("registers itself on import", () => {
    expect(platform()).toBe(vscodePlatform);
  });

  it("reads configuration through vscode.workspace.getConfiguration at call time", () => {
    const get = vi.fn(() => true);
    mocked.workspace.getConfiguration.mockReturnValue({ get });
    const value = vscodePlatform.config
      .getConfiguration("pi")
      .get<boolean>("permissionGate.enabled");
    expect(mocked.workspace.getConfiguration).toHaveBeenCalledWith("pi");
    expect(get).toHaveBeenCalledWith("permissionGate.enabled");
    expect(value).toBe(true);
  });

  it("maps workspace folders to name and fsPath", () => {
    mocked.workspace.workspaceFolders = [{ name: "repo", uri: { fsPath: "/path/to/repo" } }];
    expect(vscodePlatform.workspace.folders()).toEqual([{ name: "repo", fsPath: "/path/to/repo" }]);
  });

  it("returns no folders when no workspace is open", () => {
    expect(vscodePlatform.workspace.folders()).toEqual([]);
  });

  it("sends notify to the message function of its level", () => {
    vscodePlatform.ui.notify("info", "a");
    vscodePlatform.ui.notify("warning", "b");
    vscodePlatform.ui.notify("error", "c");
    expect(mocked.window.showInformationMessage).toHaveBeenCalledWith("a");
    expect(mocked.window.showWarningMessage).toHaveBeenCalledWith("b");
    expect(mocked.window.showErrorMessage).toHaveBeenCalledWith("c");
  });

  it("passes modal and items to ask and resolves to the chosen item", async () => {
    mocked.window.showWarningMessage.mockResolvedValue("Allow");
    const choice = await vscodePlatform.ui.ask("warning", "Dangerous", { modal: true }, ["Allow"]);
    expect(mocked.window.showWarningMessage).toHaveBeenCalledWith(
      "Dangerous",
      { modal: true },
      "Allow",
    );
    expect(choice).toBe("Allow");
  });

  it("aborts the task signal when the progress is cancelled", async () => {
    let cancel: () => void = () => {};
    mocked.window.withProgress.mockImplementation(async (options, run) => {
      expect(options).toEqual({ location: 15, title: "$ ls", cancellable: true });
      return run({}, { onCancellationRequested: (listener: () => void) => (cancel = listener) });
    });
    let seen: AbortSignal | undefined;
    const result = await vscodePlatform.ui.withProgress("$ ls", async (signal) => {
      seen = signal;
      cancel();
      return 7;
    });
    expect(result).toBe(7);
    expect(seen?.aborted).toBe(true);
  });

  it("returns the chosen save path with the dialog options", async () => {
    mocked.window.showSaveDialog.mockResolvedValue({ fsPath: "/path/to/out.md" });
    const target = await vscodePlatform.ui.showSaveDialog({
      defaultPath: "/path/to/todo.md",
      filters: { Markdown: ["md"] },
      saveLabel: "Save todolist",
    });
    expect(mocked.window.showSaveDialog).toHaveBeenCalledWith({
      defaultUri: { fsPath: "/path/to/todo.md" },
      filters: { Markdown: ["md"] },
      saveLabel: "Save todolist",
    });
    expect(target).toBe("/path/to/out.md");
  });

  it("returns undefined when the save dialog is cancelled", async () => {
    mocked.window.showSaveDialog.mockResolvedValue(undefined);
    await expect(
      vscodePlatform.ui.showSaveDialog({ defaultPath: "/path/to/x" }),
    ).resolves.toBeUndefined();
  });

  it("opens external URLs through vscode.env.openExternal", async () => {
    await vscodePlatform.env.openExternal("https://example.com/");
    expect(mocked.env.openExternal).toHaveBeenCalledWith({ value: "https://example.com/" });
  });

  it("throws for context paths until the context is bound, then reads them from it", () => {
    expect(() => vscodePlatform.env.extensionPath).toThrow(/not bound/);
    bindExtensionContext({
      extensionUri: { fsPath: "/path/to/extension" },
      globalStorageUri: { fsPath: "/path/to/storage" },
    } as unknown as vscode.ExtensionContext);
    expect(vscodePlatform.env.extensionPath).toBe("/path/to/extension");
    expect(vscodePlatform.env.globalStoragePath).toBe("/path/to/storage");
  });

  it("takes the extension path from the extension record when there is one", () => {
    mocked.extensions.getExtension.mockReturnValue({
      extensionUri: { fsPath: "/path/to/installed" },
    });
    expect(vscodePlatform.env.extensionPath).toBe("/path/to/installed");
    expect(mocked.extensions.getExtension).toHaveBeenCalledWith("gigamori.pi-studio");
  });
});

describe("vscodePlatform for work that a browser page started", () => {
  const origin: OriginContext = { surfaceId: "page-1", sessionId: "session-1" };

  function sink(overrides: Partial<OriginUiSink> = {}): {
    notify: ReturnType<typeof vi.fn>;
    ask: ReturnType<typeof vi.fn>;
    copy: ReturnType<typeof vi.fn>;
  } {
    const bound = {
      notify: vi.fn(() => true),
      ask: vi.fn(() => Promise.resolve("Allow") as Promise<string | undefined>),
      copy: vi.fn(() => false),
      ...overrides,
    };
    bindOriginUi(bound as OriginUiSink);
    return bound as {
      notify: ReturnType<typeof vi.fn>;
      ask: ReturnType<typeof vi.fn>;
      copy: ReturnType<typeof vi.fn>;
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    bindOriginUi(undefined);
  });

  it("shows a notification on the page, with the origin it came from, and not in VS Code", () => {
    const bound = sink();

    runWithOrigin(origin, () => vscodePlatform.ui.notify("warning", "Reload failed"));

    expect(bound.notify).toHaveBeenCalledWith(origin, "Reload failed");
    expect(mocked.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("shows the notification in VS Code when the page can no longer be answered", () => {
    const bound = sink({ notify: vi.fn(() => false) });

    runWithOrigin(origin, () => vscodePlatform.ui.notify("error", "Reload failed"));

    expect(bound.notify).toHaveBeenCalledTimes(1);
    expect(mocked.window.showErrorMessage).toHaveBeenCalledWith("Reload failed");
  });

  it("shows a notification in VS Code when no command of a page is running", () => {
    const bound = sink();

    vscodePlatform.ui.notify("info", "Copied");

    expect(bound.notify).not.toHaveBeenCalled();
    expect(mocked.window.showInformationMessage).toHaveBeenCalledWith("Copied");
  });

  it("shows a notification in VS Code when nothing is bound", () => {
    runWithOrigin(origin, () => vscodePlatform.ui.notify("info", "Copied"));

    expect(mocked.window.showInformationMessage).toHaveBeenCalledWith("Copied");
  });

  it("shows a notification from a timer on the page too", async () => {
    const bound = sink();

    await runWithOrigin(origin, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      vscodePlatform.ui.notify("info", "later");
    });

    expect(bound.notify).toHaveBeenCalledWith(origin, "later");
    expect(mocked.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("asks a modal question on the page and returns its answer", async () => {
    const bound = sink();

    const choice = await runWithOrigin(origin, () =>
      vscodePlatform.ui.ask("warning", "Run it?", { modal: true }, ["Allow", "Deny"]),
    );

    expect(bound.ask).toHaveBeenCalledWith(origin, "Run it?", ["Allow", "Deny"]);
    expect(choice).toBe("Allow");
    expect(mocked.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("does not ask again in VS Code when the page was asked and gave no answer", async () => {
    sink({ ask: vi.fn(() => Promise.resolve(undefined)) });

    const choice = await runWithOrigin(origin, () =>
      vscodePlatform.ui.ask("warning", "Run it?", { modal: true }, ["Allow"]),
    );

    expect(choice).toBeUndefined();
    expect(mocked.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("asks in VS Code when the page cannot be answered", async () => {
    sink({ ask: vi.fn(() => undefined) });
    mocked.window.showWarningMessage.mockResolvedValue("Deny");

    const choice = await runWithOrigin(origin, () =>
      vscodePlatform.ui.ask("warning", "Run it?", { modal: true }, ["Allow", "Deny"]),
    );

    expect(mocked.window.showWarningMessage).toHaveBeenCalledWith(
      "Run it?",
      { modal: true },
      "Allow",
      "Deny",
    );
    expect(choice).toBe("Deny");
  });

  it("asks a question that is not modal in VS Code, where it can be left alone", async () => {
    const bound = sink();
    mocked.window.showInformationMessage.mockResolvedValue("Open");

    const choice = await runWithOrigin(origin, () =>
      vscodePlatform.ui.ask("info", "Open the file?", { modal: false }, ["Open"]),
    );

    expect(bound.ask).not.toHaveBeenCalled();
    expect(choice).toBe("Open");
  });

  it("asks in VS Code when no command of a page is running", async () => {
    const bound = sink();
    mocked.window.showWarningMessage.mockResolvedValue("Allow");

    const choice = await vscodePlatform.ui.ask("warning", "Run it?", { modal: true }, ["Allow"]);

    expect(bound.ask).not.toHaveBeenCalled();
    expect(choice).toBe("Allow");
  });

  it("hands a copy to the page, writes no clipboard of the PC, and says it did not write", async () => {
    const bound = sink({ copy: vi.fn(() => true) });

    const written = await runWithOrigin(origin, () =>
      vscodePlatform.env.clipboardWrite("the text"),
    );

    expect(bound.copy).toHaveBeenCalledWith(origin, "the text");
    expect(mocked.env.clipboard.writeText).not.toHaveBeenCalled();
    expect(written).toBe(false);
  });

  it("writes the clipboard of the PC for work that is not a page's, and says nothing of it", async () => {
    const bound = sink({ copy: vi.fn(() => false) });

    const written = await runWithOrigin(origin, () =>
      vscodePlatform.env.clipboardWrite("the text"),
    );

    expect(bound.copy).toHaveBeenCalledTimes(1);
    expect(mocked.env.clipboard.writeText).toHaveBeenCalledWith("the text");
    expect(written).not.toBe(false);
  });

  it("writes the clipboard of the PC when no command of a page is running", async () => {
    const bound = sink({ copy: vi.fn(() => true) });

    const written = await vscodePlatform.env.clipboardWrite("from the palette");

    expect(bound.copy).not.toHaveBeenCalled();
    expect(mocked.env.clipboard.writeText).toHaveBeenCalledWith("from the palette");
    expect(written).not.toBe(false);
  });

  it("writes the clipboard of the PC when nothing is bound", async () => {
    await runWithOrigin(origin, () => vscodePlatform.env.clipboardWrite("the text"));

    expect(mocked.env.clipboard.writeText).toHaveBeenCalledWith("the text");
  });

  it("hands a copy that comes from a timer of the page's work to the page too", async () => {
    const bound = sink({ copy: vi.fn(() => true) });

    await runWithOrigin(origin, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await vscodePlatform.env.clipboardWrite("later");
    });

    expect(bound.copy).toHaveBeenCalledWith(origin, "later");
    expect(mocked.env.clipboard.writeText).not.toHaveBeenCalled();
  });
});
