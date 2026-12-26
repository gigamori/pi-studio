import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  folders: [] as Array<{ name: string; uri: { fsPath: string } }>,
  config: {} as Record<string, unknown>,
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  showQuickPick: vi.fn(),
  showTextDocument: vi.fn(),
  executeCommand: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: vs.showInformationMessage,
    showWarningMessage: vs.showWarningMessage,
    showErrorMessage: vs.showErrorMessage,
    showQuickPick: vs.showQuickPick,
    showTextDocument: vs.showTextDocument,
  },
  commands: { executeCommand: vs.executeCommand },
  workspace: {
    get workspaceFolders() {
      return vs.folders;
    },
    getConfiguration: vi.fn(() => ({
      get: (key: string) => vs.config[key],
      inspect: () => undefined,
    })),
  },
  Uri: {
    parse: vi.fn(),
    file: (fsPath: string) => ({ scheme: "file", fsPath }),
  },
  ConfigurationTarget: { Global: 1 },
  ViewColumn: { Active: -1, Beside: 2 },
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { ACCESS_RULES_RECORD_KEY_PREFIX } = await import("./extensions/access-rules-service.ts");

class MapStore {
  readonly values = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
  }
}

interface Window {
  refreshAccessRules(): Promise<void>;
  maybeWarnAccessRulesGaps(): void;
  rebuildSessionServices(): Promise<void>;
  reviewAccessRules(): Promise<void>;
  accessRules: {
    effectiveRoots(): ReadonlyArray<{ root: string; file: unknown }>;
    state(root: string): { status: string; pendingId?: string } | undefined;
  };
  openReadonlyView: ReturnType<typeof vi.fn>;
  readonlyViewUri: ReturnType<typeof vi.fn>;
}

const SECRETS_NONE = { version: 1, rules: [{ path: "secrets", access: "none" }] };
const DOCS_NONE = { version: 1, rules: [{ path: "docs", access: "none" }] };
const NOTICE_KEY = "pi.accessRules.noticeShown";

let base: string;
let counter = 0;
let globalState: MapStore;
let workspaceState: MapStore;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "panel-access-rules-")));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  globalState = new MapStore();
  workspaceState = new MapStore();
  vs.folders = [];
  vs.config = {};
  for (const fn of [
    vs.showInformationMessage,
    vs.showWarningMessage,
    vs.showErrorMessage,
    vs.showQuickPick,
    vs.showTextDocument,
    vs.executeCommand,
  ]) {
    fn.mockReset();
    fn.mockResolvedValue(undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function openWindow(): Window {
  const instance = Object.create(ChatPanelProvider.prototype);
  instance.extensionContext = { globalState, workspaceState };
  instance.surfaces = new Map();
  instance.openReadonlyView = vi.fn(async () => {});
  instance.readonlyViewUri = vi.fn((title: string, body: string) => ({
    scheme: "pi-studio-view",
    title,
    body,
  }));
  return instance as Window;
}

function newFolder(): string {
  counter += 1;
  const root = join(base, `folder${counter}`);
  mkdirSync(root, { recursive: true });
  vs.folders.push({ name: `folder${counter}`, uri: { fsPath: root } });
  return root;
}

function rulesFile(root: string): string {
  return join(root, ".pi", "access-rules.yaml");
}

function writeRules(root: string, content: unknown): void {
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(
    rulesFile(root),
    typeof content === "string" ? content : JSON.stringify(content, null, 2),
  );
}

function warnings(): unknown[][] {
  return vs.showWarningMessage.mock.calls;
}

function ruleFileInEffect(window: Window, root: string): unknown {
  return window.accessRules.effectiveRoots().find((r) => r.root === root)?.file;
}

async function approvedWindow(root: string, content: unknown = SECRETS_NONE): Promise<Window> {
  writeRules(root, content);
  const window = openWindow();
  await window.refreshAccessRules();
  vs.showInformationMessage.mockClear();
  return window;
}

describe("the access rules of the workspace folders in VS Code", () => {
  it("applies a rules file seen for the first time, records it in the global state and says so once", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = openWindow();

    await window.refreshAccessRules();
    await window.refreshAccessRules();

    expect(vs.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(vs.showInformationMessage.mock.calls[0]![0]).toContain(root);
    expect(vs.showInformationMessage.mock.calls[0]!.slice(1)).toEqual(["Show rules"]);
    expect(
      [...globalState.values.keys()].some((k) => k.startsWith(ACCESS_RULES_RECORD_KEY_PREFIX)),
    ).toBe(true);
    expect(workspaceState.values.has(NOTICE_KEY)).toBe(false);
    expect(ruleFileInEffect(window, root)).toEqual(SECRETS_NONE);
  });

  it("warns about a changed file with Review and Approve, once, also after the window reloads", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, DOCS_NONE);

    await window.refreshAccessRules();
    await window.refreshAccessRules();
    await openWindow().refreshAccessRules();

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]![0]).toContain("changed");
    expect(warnings()[0]!.slice(1)).toEqual(["Review", "Approve"]);
    expect(
      ruleFileInEffect(window, root),
      "the approved rules stay in effect while the change waits",
    ).toEqual(SECRETS_NONE);
  });

  it("forgets the warning once the file says what was approved, and warns when the change comes back", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, DOCS_NONE);
    await window.refreshAccessRules();
    writeRules(root, SECRETS_NONE);
    await window.refreshAccessRules();
    const afterSettle = workspaceState.get<Record<string, string>>(NOTICE_KEY);
    writeRules(root, DOCS_NONE);
    await openWindow().refreshAccessRules();

    expect(afterSettle).toEqual({});
    expect(warnings()).toHaveLength(2);
  });

  it("approves the change from the notification's Approve, and the reader returns it at the next call", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    const reader = window.accessRules.effectiveRoots;
    writeRules(root, DOCS_NONE);
    vs.showWarningMessage.mockResolvedValueOnce("Approve");

    await window.refreshAccessRules();

    await vi.waitFor(() =>
      expect(vs.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining(`Approved the access rules of ${root}`),
      ),
    );
    expect(reader().find((r) => r.root === root)?.file).toEqual(DOCS_NONE);
    const record = [...globalState.values.values()][0] as { text: string };
    expect(record.text).toBe(readFileSync(rulesFile(root), "utf8"));
    expect(window.accessRules.state(root)?.status).toBe("approved");
  });

  it("opens the diff in the active group, keeping the focus, where the chat is not an editor tab", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, DOCS_NONE);
    vs.showWarningMessage.mockResolvedValueOnce("Review").mockResolvedValueOnce(undefined);

    await window.refreshAccessRules();

    await vi.waitFor(() => expect(warnings()).toHaveLength(2));
    expect(vs.executeCommand.mock.calls[0]![4]).toEqual({ viewColumn: -1, preserveFocus: true });
  });

  it("opens the diff beside the chat, keeping the focus, where a chat editor tab is the active editor", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    (window as any).surfaces.set("editor-1", { kind: "editor", panelActive: true });
    writeRules(root, DOCS_NONE);
    vs.showWarningMessage.mockResolvedValueOnce("Review").mockResolvedValueOnce(undefined);

    await window.refreshAccessRules();

    await vi.waitFor(() => expect(warnings()).toHaveLength(2));
    expect(vs.executeCommand.mock.calls[0]![4]).toEqual({ viewColumn: 2, preserveFocus: true });
  });

  it("opens the diff of the approved content and the current file from Review, then asks before approving", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    const approvedText = readFileSync(rulesFile(root), "utf8");
    writeRules(root, DOCS_NONE);
    vs.showWarningMessage.mockResolvedValueOnce("Review").mockResolvedValueOnce(undefined);

    await window.refreshAccessRules();

    await vi.waitFor(() => expect(warnings()).toHaveLength(2));
    expect(window.readonlyViewUri).toHaveBeenCalledWith("approved access-rules.yaml", approvedText);
    expect(vs.executeCommand).toHaveBeenCalledTimes(1);
    const [command, left, right, title] = vs.executeCommand.mock.calls[0]!;
    expect(command).toBe("vscode.diff");
    expect(left).toMatchObject({ scheme: "pi-studio-view", body: approvedText });
    expect(right).toEqual({ scheme: "file", fsPath: rulesFile(root) });
    expect(title).toContain("approved");
    expect(warnings()[1]!.slice(1)).toEqual(["Approve"]);
    expect(window.accessRules.state(root)?.status, "dismissing the question approves nothing").toBe(
      "pending",
    );
  });

  it("shows a deleted file as an empty read-only document in the diff", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    rmSync(rulesFile(root));
    vs.showWarningMessage.mockResolvedValueOnce("Review");

    await window.refreshAccessRules();

    await vi.waitFor(() => expect(vs.executeCommand).toHaveBeenCalledTimes(1));
    expect(vs.executeCommand.mock.calls[0]![2]).toMatchObject({
      scheme: "pi-studio-view",
      title: "deleted access-rules.yaml",
      body: "",
    });
  });

  it("offers only Review for a broken file, and asks nothing after the diff", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, "{ broken");
    vs.showWarningMessage.mockResolvedValueOnce("Review");

    await window.refreshAccessRules();

    await vi.waitFor(() => expect(vs.executeCommand).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.slice(1)).toEqual(["Review"]);
    expect(ruleFileInEffect(window, root)).toEqual(SECRETS_NONE);
  });

  it("makes the folder no access for a broken file with nothing approved, and offers to open the file", async () => {
    const root = newFolder();
    writeRules(root, "{ broken");
    const window = openWindow();
    vs.showWarningMessage.mockResolvedValueOnce("Open rules file");

    await window.refreshAccessRules();

    await vi.waitFor(() =>
      expect(vs.showTextDocument).toHaveBeenCalledWith({ scheme: "file", fsPath: rulesFile(root) }),
    );
    expect(warnings()[0]![0]).toContain("no access");
    expect(ruleFileInEffect(window, root)).toEqual({
      version: 1,
      rules: [{ path: ".", access: "none" }],
    });
  });

  it("refuses an approval of a content that changed after it was shown, and shows the new change", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, DOCS_NONE);
    let approve!: (choice: string) => void;
    vs.showWarningMessage.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        approve = resolve;
      }),
    );
    await window.refreshAccessRules();
    writeRules(root, { version: 1, rules: [{ path: "other", access: "read" }] });

    approve("Approve");

    await vi.waitFor(() => expect(warnings()).toHaveLength(3));
    expect(warnings()[1]![0]).toContain("changed since it was shown");
    expect(warnings()[2]!.slice(1)).toEqual(["Review", "Approve"]);
    expect(ruleFileInEffect(window, root)).toEqual(SECRETS_NONE);
  });
});

describe("Pi: Review Access Rules", () => {
  it("shows the rules in effect as a read-only document when nothing waits", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);

    await window.reviewAccessRules();

    expect(window.openReadonlyView).toHaveBeenCalledTimes(1);
    const [title, body] = window.openReadonlyView.mock.calls[0]!;
    expect(title).toBe("Access rules");
    expect(body).toContain(root);
    expect(body).toMatch(/none +secrets/);
    expect(vs.executeCommand).not.toHaveBeenCalled();
  });

  it("checks the files first and opens the diff of the folder that waits, with no notification of its own", async () => {
    const root = newFolder();
    const window = await approvedWindow(root);
    writeRules(root, DOCS_NONE);
    vs.showWarningMessage.mockResolvedValueOnce("Approve");

    await window.reviewAccessRules();

    expect(vs.executeCommand.mock.calls[0]![0]).toBe("vscode.diff");
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.slice(1)).toEqual(["Approve"]);
    expect(window.accessRules.state(root)?.status).toBe("approved");
    expect(ruleFileInEffect(window, root)).toEqual(DOCS_NONE);
    await openWindow().refreshAccessRules();
    expect(warnings(), "the window does not warn again about a change it approved").toHaveLength(1);
  });

  it("lets the user pick the folder when several wait", async () => {
    const first = newFolder();
    const second = newFolder();
    writeRules(first, SECRETS_NONE);
    writeRules(second, SECRETS_NONE);
    const window = openWindow();
    await window.refreshAccessRules();
    writeRules(first, DOCS_NONE);
    writeRules(second, DOCS_NONE);
    vs.showQuickPick.mockImplementationOnce(async (items: Array<{ label: string }>) =>
      items.find((item) => item.label === second),
    );

    await window.reviewAccessRules();

    expect(vs.showQuickPick.mock.calls[0]![0].map((item: { label: string }) => item.label)).toEqual(
      [first, second],
    );
    expect(vs.executeCommand.mock.calls[0]![3]).toContain("folder");
    expect(vs.executeCommand.mock.calls[0]![2]).toEqual({
      scheme: "file",
      fsPath: rulesFile(second),
    });
  });
});

describe("when the access rules are checked", () => {
  it("checks them in rebuildSessionServices, after the other warnings of the build", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = openWindow() as Window & Record<string, unknown>;
    const order: string[] = [];
    window.refreshServicesConfig = vi.fn(async () => ({}));
    window.maybeWarnUntrustedProject = vi.fn(() => order.push("untrusted"));
    window.maybeWarnWeakenedToggles = vi.fn(() => order.push("weakened"));
    vs.showInformationMessage.mockImplementation(async () => {
      order.push("access rules");
      return undefined;
    });

    await window.rebuildSessionServices();

    expect(order).toEqual(["untrusted", "weakened", "access rules"]);
  });

  it("does not check them when the rebuild has no config to rebuild", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = openWindow() as Window & Record<string, unknown>;
    window.refreshServicesConfig = vi.fn(async () => undefined);

    await window.rebuildSessionServices();

    expect(window.accessRules.effectiveRoots()).toEqual([]);
  });

  it("warns about rules that cannot take effect in rebuildSessionServices, right after the check", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = openWindow() as Window & Record<string, unknown>;
    const order: string[] = [];
    window.refreshServicesConfig = vi.fn(async () => ({}));
    window.maybeWarnUntrustedProject = vi.fn(() => order.push("untrusted"));
    window.maybeWarnWeakenedToggles = vi.fn(() => order.push("weakened"));
    vs.showInformationMessage.mockImplementation(async () => {
      order.push("access rules");
      return undefined;
    });
    vs.showWarningMessage.mockImplementation(async (message: string) => {
      order.push(message.includes("pi.workspaceSandbox.enabled is off") ? "sandbox off" : message);
      return undefined;
    });

    await window.rebuildSessionServices();

    expect(order).toEqual(["untrusted", "weakened", "access rules", "sandbox off"]);
  });

  it("never throws when the global state cannot be read, and says so on the console", async () => {
    newFolder();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const window = openWindow() as Window & { extensionContext: unknown };
    window.extensionContext = { workspaceState };

    await expect(window.refreshAccessRules()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not check the access rules"));
  });
});

const GAPS_KEY = "pi.accessRules.warningsShown";
const READ_ONLY_NO_SCRATCH = { version: 1, rules: [{ path: ".", access: "read" }] };

async function checkedWindow(): Promise<Window> {
  const window = openWindow();
  await window.refreshAccessRules();
  vs.showInformationMessage.mockClear();
  vs.showWarningMessage.mockClear();
  return window;
}

describe("the warnings about access rules that cannot take effect, in VS Code", () => {
  it("warns once that the rules are not enforced while the Sandbox is off, also after the window reloads", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = await checkedWindow();

    window.maybeWarnAccessRulesGaps();
    window.maybeWarnAccessRulesGaps();
    const reloaded = openWindow();
    await reloaded.refreshAccessRules();
    reloaded.maybeWarnAccessRulesGaps();

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]![0]).toContain("pi.workspaceSandbox.enabled is off");
    expect(warnings()[0]![0]).toContain(root);
    expect(warnings()[0]!.slice(1)).toEqual([]);
    expect(workspaceState.get(GAPS_KEY)).toEqual(["sandbox-off"]);
  });

  it("warns once that the shell is not checked while Shell Review is off, and says nothing with both on", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    vs.config = { "workspaceSandbox.enabled": true };
    const window = await checkedWindow();

    window.maybeWarnAccessRulesGaps();
    window.maybeWarnAccessRulesGaps();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]![0]).toContain("pi.workspaceSandbox.shellReview is off");

    vs.config = { "workspaceSandbox.enabled": true, "workspaceSandbox.shellReview": true };
    window.maybeWarnAccessRulesGaps();
    expect(warnings()).toHaveLength(1);
    expect(workspaceState.get(GAPS_KEY)).toEqual([]);
  });

  it("warns once about a read-only folder with no scratch directory, and not once it names one", async () => {
    const root = newFolder();
    writeRules(root, READ_ONLY_NO_SCRATCH);
    vs.config = { "workspaceSandbox.enabled": true, "workspaceSandbox.shellReview": true };
    const window = await checkedWindow();

    window.maybeWarnAccessRulesGaps();
    window.maybeWarnAccessRulesGaps();

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]![0]).toContain(`make ${root} read-only and name no scratch directory`);
    expect(warnings()[0]![0]).toContain(rulesFile(root));

    const withScratch = newFolder();
    writeRules(withScratch, { ...READ_ONLY_NO_SCRATCH, scratchDir: "tmp" });
    vs.folders = vs.folders.filter((folder) => folder.uri.fsPath !== root);
    const other = await checkedWindow();
    other.maybeWarnAccessRulesGaps();
    expect(warnings()).toHaveLength(0);
  });

  it("says nothing when no folder has rules, whatever the settings", async () => {
    newFolder();
    const window = await checkedWindow();

    window.maybeWarnAccessRulesGaps();
    vs.config = { "workspaceSandbox.enabled": true };
    window.maybeWarnAccessRulesGaps();

    expect(warnings()).toHaveLength(0);
    expect(workspaceState.values.has(GAPS_KEY)).toBe(false);
  });

  it("forgets a warning that no longer holds, and warns again when it comes back", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const window = await checkedWindow();

    window.maybeWarnAccessRulesGaps();
    vs.config = { "workspaceSandbox.enabled": true, "workspaceSandbox.shellReview": true };
    window.maybeWarnAccessRulesGaps();
    vs.config = {};
    window.maybeWarnAccessRulesGaps();

    expect(warnings()).toHaveLength(2);
    expect(warnings()[1]![0]).toContain("pi.workspaceSandbox.enabled is off");
  });

  it("never throws when the workspace state cannot be used, and says so on the console", async () => {
    const root = newFolder();
    writeRules(root, SECRETS_NONE);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const window = (await checkedWindow()) as Window & { extensionContext: unknown };
    window.extensionContext = { globalState };

    expect(() => window.maybeWarnAccessRulesGaps()).not.toThrow();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("could not show the access rules warnings"),
    );
  });
});

describe("the access query Git Checkpoint gets from the window", () => {
  interface PlaceAccessHost {
    placeAccess?(dir: string): { access: string; source: string; scratches: readonly string[] };
  }
  const slash = (p: string) => p.replace(/\\/g, "/");

  it("gives the level the rules in effect give a place, read at each call", async () => {
    const root = newFolder();
    writeRules(root, { version: 1, scratchDir: "tmp", rules: [{ path: ".", access: "read" }] });
    const window = openWindow();
    const host = (
      window as unknown as { createCheckpointHost(): PlaceAccessHost }
    ).createCheckpointHost();

    expect(host.placeAccess?.(root)?.access, "before the rules are checked").toBe("write");
    await window.refreshAccessRules();

    expect(host.placeAccess?.(root)).toEqual({
      access: "read",
      source: `the rule ".": "read" in ${slash(root)}/.pi/access-rules.yaml`,
      scratches: [`${slash(root)}/tmp`],
    });
    expect(host.placeAccess?.(join(root, "tmp", "wt"))?.access).toBe("write");
  });

  it("gives write to a folder with no rules file", async () => {
    const root = newFolder();
    const window = openWindow();
    await window.refreshAccessRules();
    const host = (
      window as unknown as { createCheckpointHost(): PlaceAccessHost }
    ).createCheckpointHost();

    expect(host.placeAccess?.(root)?.access).toBe("write");
  });
});
