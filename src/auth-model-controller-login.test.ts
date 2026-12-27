import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

const { FakePicker, registry } = vi.hoisted(() => {
  type Item = { label: string; id: string };
  class FakePicker {
    items: Item[] = [];
    title: string | undefined;
    placeholder: string | undefined;
    selectedItems: Item[] = [];
    activeItemsAssigned = false;
    visible = false;
    disposed = false;
    active: Item[] | undefined;
    acceptHandlers: Array<() => void> = [];
    hideHandlers: Array<() => void> = [];
    get activeItems(): Item[] {
      return this.active ?? this.items.slice(0, 1);
    }
    set activeItems(items: Item[]) {
      this.active = items.filter((item) => this.items.includes(item));
      this.activeItemsAssigned = true;
    }
    onDidAccept(handler: () => void) {
      this.acceptHandlers.push(handler);
      return { dispose() {} };
    }
    onDidHide(handler: () => void) {
      this.hideHandlers.push(handler);
      return { dispose() {} };
    }
    show() {
      this.visible = true;
      const script = registry.script;
      if (script) queueMicrotask(() => script(this));
    }
    hide() {
      this.visible = false;
      for (const handler of this.hideHandlers) handler();
    }
    dispose() {
      this.visible = false;
      this.disposed = true;
    }
    accept() {
      for (const handler of this.acceptHandlers) handler();
    }
  }
  const registry = {
    created: [] as FakePicker[],
    script: undefined as ((picker: FakePicker) => void) | undefined,
  };
  return { FakePicker, registry };
});

vi.mock("vscode", () => ({
  window: {
    createQuickPick: vi.fn(() => {
      const picker = new FakePicker();
      registry.created.push(picker);
      return picker;
    }),
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
  },
  workspace: { getConfiguration: () => ({ get: () => undefined, update: vi.fn() }) },
  env: { openExternal: vi.fn(), clipboard: { writeText: vi.fn() } },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
  CancellationTokenSource: class {
    token = { isCancellationRequested: false };
    cancel() {
      this.token.isCancellationRequested = true;
    }
    dispose() {}
  },
}));

const vscode = await import("vscode");
const { AuthModelController } = await import("./auth-model-controller.ts");
import type { AuthModelHost } from "./auth-model-controller.ts";

function makeRuntime(login: unknown, getProvider: (id: string) => unknown = () => undefined) {
  return {
    login,
    getProvider,
    logout: vi.fn().mockResolvedValue(undefined),
    getProviders: () => [],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
  };
}

function makeHost(overrides: Partial<Record<keyof AuthModelHost, unknown>> = {}) {
  const posted: any[] = [];
  const host = {
    postEvent: (_t: any, e: any) => posted.push(e),
    activeEntry: undefined,
    sessionRegistry: new Map(),
    workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
    pushState: vi.fn(),
    pushMessages: vi.fn(),
    pushTabs: vi.fn(),
    modelRuntime: undefined,
    modelRegistry: undefined,
    activeSession: undefined,
    saveSettingsToCurrentTab: vi.fn(),
    inputViaWebView: vi.fn(),
    ...overrides,
  } as unknown as AuthModelHost;
  return { host, posted };
}

const doneEvents = (posted: any[]) => posted.filter((e) => e.kind === "auth_done");

async function pickerAt(index = 0) {
  await vi.waitFor(() => expect(registry.created.length).toBeGreaterThan(index));
  return registry.created[index]!;
}

beforeEach(() => {
  vi.clearAllMocks();
  registry.created.length = 0;
  registry.script = undefined;
});

describe("handleLogin — cancellation (F1)", () => {
  it("treats a dismissed prompt as a cancellation, not an error", async () => {
    const inputViaWebView = vi.fn().mockResolvedValue(null);
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({ type: "secret", message: "API key" });
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });

    await new AuthModelController(host).handleLogin("anthropic", "api_key");

    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false }]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(posted.some((e) => e.kind === "auth_providers")).toBe(true);
  });

  it("treats a dismissed select as a cancellation", async () => {
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({
        type: "select",
        message: "Authentication method",
        options: [{ id: "api-key", label: "API key" }],
      });
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login) });

    const done = new AuthModelController(host).handleLogin("google-vertex", "api_key");
    (await pickerAt()).hide();
    await done;

    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false }]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("does not let a cancelled login wedge the next one", async () => {
    const inputViaWebView = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("sk-live");
    const answered: string[] = [];
    const login = vi.fn(async (id: string, _type: string, interaction: any) => {
      answered.push(`${id}:${await interaction.prompt({ type: "secret", message: "API key" })}`);
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });
    const controller = new AuthModelController(host);

    await controller.handleLogin("anthropic", "api_key");
    await controller.handleLogin("openai", "api_key");

    expect(answered).toEqual(["openai:sk-live"]);
    expect(doneEvents(posted)).toEqual([
      { kind: "auth_done", ok: false },
      { kind: "auth_done", ok: true },
    ]);
  });
});

describe("handleLogin — the method picker preselects the provider's default", () => {
  const METHODS = [
    { id: "first", label: "First" },
    { id: "second", label: "Second" },
    { id: "third", label: "Third" },
  ];

  function startSelectLogin(prompt: { default?: string; signal?: AbortSignal } = {}) {
    const answers: string[] = [];
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      answers.push(
        await interaction.prompt({
          type: "select",
          message: "Authentication method",
          options: METHODS,
          ...prompt,
        }),
      );
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login) });
    const controller = new AuthModelController(host);
    return { done: controller.handleLogin("provider", "api_key"), answers, posted, controller };
  }

  it("makes the default the active item and keeps the provider's order, labels and text", async () => {
    const { done } = startSelectLogin({ default: "second" });
    const picker = await pickerAt();

    expect(picker.items.map((item) => item.id)).toEqual(["first", "second", "third"]);
    expect(picker.items.map((item) => item.label)).toEqual(["First", "Second", "Third"]);
    expect(picker.activeItemsAssigned).toBe(true);
    expect(picker.activeItems).toHaveLength(1);
    expect(picker.activeItems[0]).toBe(picker.items[1]);
    expect(picker.title).toBe("Authentication method");
    expect(picker.placeholder).toBe("Authentication method");

    picker.hide();
    await done;
  });

  it("returns the default's id when it is accepted without moving", async () => {
    const { done, answers, posted } = startSelectLogin({ default: "second" });

    (await pickerAt()).accept();
    await done;

    expect(answers).toEqual(["second"]);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
  });

  it("returns the item the user selected instead of the default", async () => {
    const { done, answers } = startSelectLogin({ default: "second" });
    const picker = await pickerAt();

    picker.selectedItems = [picker.items[2]!];
    picker.accept();
    await done;

    expect(answers).toEqual(["third"]);
  });

  it.each([
    ["no default", undefined],
    ["a default that matches no option", "missing"],
  ])("leaves the active item unset with %s", async (_name, defaultId) => {
    const { done, answers } = startSelectLogin({ default: defaultId });
    const picker = await pickerAt();

    expect(picker.activeItemsAssigned).toBe(false);
    expect(picker.items.map((item) => item.id)).toEqual(["first", "second", "third"]);

    picker.accept();
    await done;
    expect(answers).toEqual(["first"]);
  });

  it("ends a dismissed picker as a cancellation with no error message, and disposes it", async () => {
    const { done, answers, posted } = startSelectLogin({ default: "second" });
    const picker = await pickerAt();

    picker.hide();
    await done;

    expect(answers).toEqual([]);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false }]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(picker.disposed).toBe(true);
  });

  it("disposes the picker after an accept, and the hide that follows does not cancel", async () => {
    const { done, answers, posted } = startSelectLogin({ default: "second" });
    const picker = await pickerAt();

    picker.accept();
    await done;

    expect(picker.disposed).toBe(true);
    expect(picker.visible).toBe(false);
    expect(answers).toEqual(["second"]);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
  });

  it("closes and disposes the picker of a login that another login displaces", async () => {
    let calls = 0;
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      if (++calls > 1) return;
      await interaction.prompt({
        type: "select",
        message: "Authentication method",
        options: METHODS,
        default: "second",
      });
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login) });
    const controller = new AuthModelController(host);

    const first = controller.handleLogin("provider", "api_key");
    const picker = await pickerAt();
    expect(picker.visible).toBe(true);
    const second = controller.handleLogin("other", "api_key");
    await Promise.all([first, second]);

    expect(picker.disposed).toBe(true);
    expect(picker.visible).toBe(false);
    expect(registry.created).toHaveLength(1);
    expect(doneEvents(posted)).toContainEqual({ kind: "auth_done", ok: false });
    expect(doneEvents(posted)).toContainEqual({ kind: "auth_done", ok: true });
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("closes and disposes the picker when the prompt's own signal aborts", async () => {
    const promptAbort = new AbortController();
    const { done, answers, posted } = startSelectLogin({
      default: "second",
      signal: promptAbort.signal,
    });
    const picker = await pickerAt();
    expect(picker.visible).toBe(true);

    promptAbort.abort();
    await done;

    expect(answers).toEqual([]);
    expect(picker.disposed).toBe(true);
    expect(picker.visible).toBe(false);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false }]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });
});

describe("handleLogin — single flight (F2)", () => {
  it("aborts the login still in flight when a new one starts", async () => {
    let firstSignal: AbortSignal | undefined;
    let releaseFirstPrompt: (value: string | null) => void = () => {};
    const inputViaWebView = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            releaseFirstPrompt = resolve;
          }),
      )
      .mockResolvedValueOnce("sk-second");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      firstSignal ??= interaction.signal;
      await interaction.prompt({ type: "secret", message: "API key" });
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });
    const controller = new AuthModelController(host);

    const first = controller.handleLogin("anthropic", "api_key");
    await Promise.resolve();
    const second = controller.handleLogin("openai", "api_key");

    expect(firstSignal?.aborted).toBe(true);

    releaseFirstPrompt(null);
    await Promise.all([first, second]);

    expect(doneEvents(posted)).toContainEqual({ kind: "auth_done", ok: false });
    expect(doneEvents(posted)).toContainEqual({ kind: "auth_done", ok: true });
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("propagates the takeover to the displaced login's open dialog", async () => {
    let releaseFirstPrompt: (value: string | null) => void = () => {};
    const inputViaWebView = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            releaseFirstPrompt = resolve;
          }),
      )
      .mockResolvedValueOnce("sk-second");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({ type: "secret", message: "API key" });
    });
    const { host } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });
    const controller = new AuthModelController(host);

    const first = controller.handleLogin("anthropic", "api_key");
    await Promise.resolve();
    const firstSignal = inputViaWebView.mock.calls[0]?.[4] as AbortSignal | undefined;
    expect(firstSignal?.aborted).toBe(false);

    const second = controller.handleLogin("openai", "api_key");
    expect(firstSignal?.aborted).toBe(true);

    releaseFirstPrompt(null);
    await Promise.all([first, second]);

    const secondSignal = inputViaWebView.mock.calls[1]?.[4] as AbortSignal | undefined;
    expect(secondSignal).toBeDefined();
    expect(login).toHaveBeenCalledTimes(2);
  });

  it("aborts an in-flight login when a credential is removed", async () => {
    let signal: AbortSignal | undefined;
    let release: (value: string | null) => void = () => {};
    const inputViaWebView = vi.fn().mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
    );
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      signal = interaction.signal;
      await interaction.prompt({ type: "secret", message: "API key" });
    });
    const runtime = makeRuntime(login);
    const { host } = makeHost({ modelRuntime: runtime, inputViaWebView });
    const controller = new AuthModelController(host);

    const pending = controller.handleLogin("anthropic", "api_key");
    await Promise.resolve();
    await controller.handleRemoveApiKey("anthropic");

    expect(signal?.aborted).toBe(true);
    expect(runtime.logout).toHaveBeenCalledWith("anthropic");
    release(null);
    await pending;
  });
});

describe("loginByReference (/login <provider>)", () => {
  const provider = (id: string, name: string, auth: Record<string, unknown>) => ({
    id,
    name,
    auth,
  });

  function setup(providers: unknown[]) {
    const login = vi.fn().mockResolvedValue(undefined);
    const modelRuntime = {
      login,
      getProviders: () => providers,
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => [],
    };
    const { host, posted } = makeHost({ modelRuntime });
    return { controller: new AuthModelController(host), login, posted };
  }

  it("logs in directly with the one method a provider named by id or by display name offers", async () => {
    const { controller, login } = setup([
      provider("openai-codex", "ChatGPT", { oauth: {} }),
      provider("openai", "OpenAI", { apiKey: {} }),
    ]);

    await controller.loginByReference("OPENAI");
    await controller.loginByReference("chatgpt");

    expect(login.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ["openai", "api_key"],
      ["openai-codex", "oauth"],
    ]);
  });

  it("opens the auth panel when the provider offers two methods, matches nothing, or is ambiguous", async () => {
    const { controller, login, posted } = setup([
      provider("anthropic", "Anthropic", { oauth: {}, apiKey: {} }),
      provider("a", "Same", { apiKey: {} }),
      provider("b", "Same", { apiKey: {} }),
    ]);

    await controller.loginByReference("anthropic");
    await controller.loginByReference("nope");
    await controller.loginByReference("same");

    expect(login).not.toHaveBeenCalled();
    const panels = posted.filter((e) => e.kind === "auth_providers");
    expect(panels).toHaveLength(3);
    for (const panel of panels) expect(panel.open).toBe(true);
  });
});

const PAGE = { surfaceId: "page-1", sessionId: "session-B" };
const OTHER_PAGE = { surfaceId: "page-2", sessionId: "session-C" };
const AUTH_URL = "https://provider.test/authorize?state=1";

function rowlessRuntime(login: unknown = vi.fn().mockResolvedValue(undefined)) {
  return {
    ...makeRuntime(login),
    listCredentials: async () => [],
    refresh: vi.fn().mockResolvedValue({ aborted: false, errors: new Map() }),
  };
}

function addressedHost(overrides: Partial<Record<keyof AuthModelHost, unknown>> = {}) {
  const sent: { target: any; event: any }[] = [];
  const made = makeHost({
    modelRuntime: rowlessRuntime(),
    selectViaWebView: vi.fn(),
    ...overrides,
    postEvent: (target: any, event: any) => sent.push({ target, event }),
  });
  const toPage = (surfaceId = PAGE.surfaceId) =>
    sent
      .filter((s) => s.target.to === "surface" && s.target.surfaceId === surfaceId)
      .map((s) => s.event);
  const toActive = () => sent.filter((s) => s.target.to === "activeSurface").map((s) => s.event);
  return { host: made.host, sent, toPage, toActive };
}

const ofKind = (events: any[], kind: string) => events.filter((e) => e.kind === kind);
const noticeTexts = (events: any[]) => ofKind(events, "notice").map((e) => e.text);
const refreshes = (events: any[]) => ofKind(events, "auth_providers").filter((e) => !e.open);

function expectNoVsCodeUi() {
  expect(vscode.window.createQuickPick).not.toHaveBeenCalled();
  expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  expect(vscode.env.openExternal).not.toHaveBeenCalled();
}

describe("a browser page's login", () => {
  it("asks every text, secret and pasted code in the session the page showed", async () => {
    const inputViaWebView = vi.fn().mockResolvedValue("value");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({ type: "secret", message: "API key" });
      await interaction.prompt({ type: "text", message: "Project" });
      await interaction.prompt({ type: "manual_code", message: "Paste" });
    });
    const { host } = addressedHost({ modelRuntime: rowlessRuntime(login), inputViaWebView });

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    expect(inputViaWebView.mock.calls.map((c) => c[5])).toEqual([
      "session-B",
      "session-B",
      "session-B",
    ]);
    expectNoVsCodeUi();
  });

  const SELECT = {
    type: "select",
    message: "Authentication method",
    default: "second",
    options: [
      { id: "first", label: "First" },
      { id: "second", label: "Second" },
    ],
  };

  it("picks a select prompt in the chat view's picker, not in a QuickPick", async () => {
    const answers: string[] = [];
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      answers.push(await interaction.prompt(SELECT));
    });
    const selectViaWebView = vi.fn().mockResolvedValue("second");
    const { host } = addressedHost({ modelRuntime: rowlessRuntime(login), selectViaWebView });

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    expect(answers).toEqual(["second"]);
    expect(selectViaWebView).toHaveBeenCalledTimes(1);
    const [, title, items, signal, owner] = selectViaWebView.mock.calls[0]!;
    expect(title).toBe("Authentication method");
    expect(items).toEqual(SELECT.options);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(owner).toBe("session-B");
    expectNoVsCodeUi();
  });

  it("cancels the login when the picker is dismissed", async () => {
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt(SELECT);
    });
    const { host, toPage } = addressedHost({
      modelRuntime: rowlessRuntime(login),
      selectViaWebView: vi.fn().mockResolvedValue(null),
    });

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    expect(ofKind(toPage(), "auth_done")).toEqual([{ kind: "auth_done", ok: false }]);
    expect(noticeTexts(toPage())).toEqual([]);
  });

  function oauthLogin(events: any[]) {
    const inputViaWebView = vi.fn().mockResolvedValue("pasted");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      for (const event of events) interaction.notify(event);
      await interaction.prompt({ type: "manual_code", message: "Paste" });
    });
    const made = addressedHost({ modelRuntime: rowlessRuntime(login), inputViaWebView });
    const done = new AuthModelController(made.host).handleLogin("p", "oauth", PAGE);
    return { ...made, inputViaWebView, done };
  }

  it("gives the page the URL to open itself, and puts it on the pasted-code input", async () => {
    const { done, toPage, toActive, inputViaWebView } = oauthLogin([
      { type: "auth_url", url: "https://provider.test/first" },
      { type: "auth_url", url: AUTH_URL, instructions: "Sign in" },
    ]);
    await done;

    expect(ofKind(toPage(), "oauth_browser").at(-1)).toEqual({
      kind: "oauth_browser",
      url: AUTH_URL,
      instructions: "Sign in",
      openHere: true,
    });
    expect(ofKind(toActive(), "oauth_browser")).toEqual([]);
    expect(inputViaWebView.mock.calls[0]?.[7]).toEqual({ url: AUTH_URL });
    expectNoVsCodeUi();
  });

  it("offers no Open for a URL it refuses, and says so on the page", async () => {
    const { done, toPage, inputViaWebView } = oauthLogin([
      { type: "auth_url", url: AUTH_URL },
      { type: "auth_url", url: "file:///etc/passwd" },
    ]);
    await done;

    const last = ofKind(toPage(), "oauth_browser").at(-1);
    expect(last).toMatchObject({ notOpened: true });
    expect(last).not.toHaveProperty("openHere");
    expect(inputViaWebView.mock.calls[0]?.[7]).toBeUndefined();
    expect(noticeTexts(toPage())[0]).toContain("not opening the URL");
    expectNoVsCodeUi();
  });

  it("shows a device code in the panel, with no VS Code notification", async () => {
    const { done, toPage } = oauthLogin([
      { type: "device_code", verificationUri: AUTH_URL, userCode: "ABCD-1234" },
    ]);
    await done;

    expect(ofKind(toPage(), "oauth_browser")).toEqual([
      {
        kind: "oauth_browser",
        url: AUTH_URL,
        instructions: "Enter code: ABCD-1234",
        userCode: "ABCD-1234",
        offerOpen: true,
        offerCopy: true,
        openHere: true,
      },
    ]);
    expectNoVsCodeUi();
  });

  it("reports a refused device URL on the page", async () => {
    const { done, toPage } = oauthLogin([
      { type: "device_code", verificationUri: "javascript:alert(1)", userCode: "ABCD-1234" },
    ]);
    await done;

    expect(ofKind(toPage(), "oauth_browser")[0]).toMatchObject({ notOpened: true });
    expect(ofKind(toPage(), "oauth_browser")[0]).not.toHaveProperty("openHere");
    expect(noticeTexts(toPage())[0]).toContain("not opening the URL");
    expectNoVsCodeUi();
  });

  it("turns progress and info into page notices", async () => {
    const { done, toPage } = oauthLogin([
      { type: "progress", message: "Waiting" },
      {
        type: "info",
        message: "See",
        links: [
          { url: "https://provider.test/help", label: "Help" },
          { url: "command:evil", label: "Bad" },
        ],
      },
    ]);
    await done;

    const notices = noticeTexts(toPage());
    expect(notices.slice(0, 2)).toEqual(["Waiting", "See Help: https://provider.test/help"]);
    expect(notices[2]).toContain("not showing a link");
    expectNoVsCodeUi();
  });

  it("reports success with auth_done and a notice on the page alone", async () => {
    const { host, toPage, toActive } = addressedHost();

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    expect(ofKind(toPage(), "auth_done")).toEqual([{ kind: "auth_done", ok: true }]);
    expect(noticeTexts(toPage())).toEqual(["Login succeeded for p"]);
    expect(ofKind(toActive(), "auth_done")).toEqual([]);
  });

  it("reports a failure on the page, with no VS Code error", async () => {
    const login = vi.fn().mockRejectedValue(new Error("boom"));
    const { host, toPage, toActive } = addressedHost({ modelRuntime: rowlessRuntime(login) });

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    expect(noticeTexts(toPage())).toEqual(["Login failed for p: boom"]);
    expect(ofKind(toPage(), "auth_done")).toEqual([
      { kind: "auth_done", ok: false, error: "boom" },
    ]);
    expect(ofKind(toActive(), "auth_done")).toEqual([]);
    expectNoVsCodeUi();
  });

  it("keeps the page through /login <provider>, directly or through the panel", async () => {
    const oneMethod = {
      ...rowlessRuntime(),
      getProviders: () => [{ id: "one", name: "One", auth: { apiKey: {} } }],
    };
    const direct = addressedHost({ modelRuntime: oneMethod });
    await new AuthModelController(direct.host).loginByReference("one", PAGE);
    await vi.waitFor(() => expect(ofKind(direct.toPage(), "auth_done")).toHaveLength(1));

    const panel = addressedHost();
    await new AuthModelController(panel.host).loginByReference("nope", PAGE);
    expect(panel.toPage()).toEqual([{ kind: "auth_providers", providers: [], open: true }]);
    expect(panel.toActive()).toEqual([]);
  });
});

describe("the rows after a browser page's operation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refreshes the page and the active face when its login ends", async () => {
    const { host, toPage, toActive } = addressedHost();

    await new AuthModelController(host).handleLogin("p", "api_key", PAGE);

    await vi.waitFor(() => expect(refreshes(toPage())).toHaveLength(1));
    expect(refreshes(toActive())).toHaveLength(1);
  });

  it.each(["handleRemoveApiKey", "handleOAuthLogout"] as const)(
    "refreshes the page and the active face after %s",
    async (method) => {
      const { host, toPage, toActive } = addressedHost();

      await new AuthModelController(host)[method]("p", PAGE);

      await vi.waitFor(() => expect(refreshes(toPage())).toHaveLength(1));
      expect(refreshes(toActive())).toHaveLength(1);
    },
  );

  it("refreshes both when the credential watch sees a change during a login", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "pi-auth-page-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    let finish: () => void = () => {};
    const login = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          writeFileSync(join(agentDir, "auth.json"), '{"p":{}}');
        }),
    );
    const { host, toPage, toActive } = addressedHost({ modelRuntime: rowlessRuntime(login) });
    try {
      const done = new AuthModelController(host).handleLogin("p", "api_key", PAGE);
      await vi.waitFor(() => expect(refreshes(toPage()).length).toBeGreaterThan(0), {
        timeout: 3000,
      });
      expect(refreshes(toActive()).length).toBeGreaterThan(0);
      expect(ofKind(toPage(), "auth_done")).toEqual([]);
      finish();
      await done;
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("refreshes both again once the offline refresh has settled", async () => {
    const { host, toPage, toActive } = addressedHost();

    new AuthModelController(host).handleCredentialStoreChange(PAGE);

    await vi.waitFor(() => expect(refreshes(toPage())).toHaveLength(2));
    expect(refreshes(toActive())).toHaveLength(2);
  });

  it.each([
    ["another page", OTHER_PAGE],
    ["a face of VS Code", undefined],
  ])("runs the trailing pass for the latest change, from %s", async (_label, latest) => {
    let release: (value: unknown) => void = () => {};
    const runtime = rowlessRuntime();
    runtime.refresh = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ aborted: false, errors: new Map() });
    const { host, toPage, toActive } = addressedHost({ modelRuntime: runtime });
    const controller = new AuthModelController(host);

    controller.handleCredentialStoreChange(PAGE);
    controller.handleCredentialStoreChange(PAGE);
    controller.handleCredentialStoreChange(latest);
    await vi.waitFor(() => expect(refreshes(toActive())).toHaveLength(3));
    release({ aborted: false, errors: new Map() });

    await vi.waitFor(() => expect(refreshes(toActive())).toHaveLength(5));
    expect(refreshes(toPage())).toHaveLength(2);
    if (latest) expect(refreshes(toPage(latest.surfaceId))).toHaveLength(3);
    expect(runtime.refresh).toHaveBeenCalledTimes(2);
  });
});

describe("a login with no page origin", () => {
  it("keeps the QuickPick, the PC's browser and ownerless inputs", async () => {
    const inputViaWebView = vi.fn().mockResolvedValue("pasted");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({
        type: "select",
        message: "Method",
        options: [{ id: "a", label: "A" }],
      });
      interaction.notify({ type: "auth_url", url: AUTH_URL });
      await interaction.prompt({ type: "manual_code", message: "Paste" });
    });
    const selectViaWebView = vi.fn();
    const { host, sent } = addressedHost({
      modelRuntime: rowlessRuntime(login),
      inputViaWebView,
      selectViaWebView,
    });
    registry.script = (picker) => picker.accept();

    await new AuthModelController(host).handleLogin("p", "oauth");

    expect(vscode.window.createQuickPick).toHaveBeenCalledTimes(1);
    expect(selectViaWebView).not.toHaveBeenCalled();
    expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
    expect(inputViaWebView.mock.calls[0]?.[5]).toBeUndefined();
    expect(inputViaWebView.mock.calls[0]?.[7]).toBeUndefined();
    expect(sent.filter((s) => s.target.to !== "activeSurface")).toEqual([]);
    const events = sent.map((s) => s.event);
    expect(ofKind(events, "oauth_browser")[0]).not.toHaveProperty("openHere");
    expect(noticeTexts(events)).toEqual([]);
  });
});

describe("pushAuthStatus — stale snapshot (F3)", () => {
  it("renders a freshly saved key as stored even when the runtime snapshot lags", async () => {
    const modelRuntime = {
      getProviders: () => [{ id: "anthropic", auth: { apiKey: {} } }],
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => [{ providerId: "anthropic", type: "api_key" }],
    };
    const { host, posted } = makeHost({ modelRuntime });

    await new AuthModelController(host).pushAuthStatus();

    const row = posted.at(-1).providers[0];
    expect(row).toMatchObject({ provider: "anthropic", authType: "api_key", removable: true });
  });

  it("keeps the row unset when the store is unreadable", async () => {
    const modelRuntime = {
      getProviders: () => [{ id: "anthropic", auth: { apiKey: {} } }],
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => {
        throw new Error("store unreadable");
      },
    };
    const { host, posted } = makeHost({ modelRuntime });

    await new AuthModelController(host).pushAuthStatus();

    expect(posted.at(-1).providers[0]).toMatchObject({ authType: "none", removable: false });
  });
});

describe("handleLogin — prompt shaping and failures", () => {
  it("masks secret prompts and leaves other prompts visible", async () => {
    const inputViaWebView = vi.fn().mockResolvedValue("value");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({ type: "secret", message: "API key", placeholder: "sk-…" });
      await interaction.prompt({ type: "text", message: "Project ID" });
    });
    const { host } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });

    await new AuthModelController(host).handleLogin("google-vertex", "api_key");

    expect(inputViaWebView.mock.calls[0]?.slice(0, 4)).toEqual([
      "API key",
      "sk-…",
      undefined,
      true,
    ]);
    expect(inputViaWebView.mock.calls[1]?.slice(0, 4)).toEqual([
      "Project ID",
      undefined,
      undefined,
      false,
    ]);
  });

  it("dismisses the overlay when the flow aborts a prompt out of band (F5)", async () => {
    const promptAbort = new AbortController();
    let release: (value: string | null) => void = () => {};
    const inputViaWebView = vi.fn().mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
    );
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      const pending = interaction.prompt({
        type: "manual_code",
        message: "Paste the code",
        signal: promptAbort.signal,
      });
      promptAbort.abort();
      release(null);
      await pending;
    });
    const { host } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });

    await new AuthModelController(host).handleLogin("anthropic", "oauth");

    const passedSignal = inputViaWebView.mock.calls[0]?.[4] as AbortSignal | undefined;
    expect(passedSignal).toBeDefined();
    expect(passedSignal?.aborted).toBe(true);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("surfaces a genuine login failure", async () => {
    const login = vi.fn().mockRejectedValue(new Error("token exchange failed"));
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login) });

    await new AuthModelController(host).handleLogin("anthropic", "oauth");

    expect(doneEvents(posted)).toEqual([
      { kind: "auth_done", ok: false, error: "token exchange failed" },
    ]);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
  });

  it("reports success once the flow completes", async () => {
    const inputViaWebView = vi.fn().mockResolvedValue("sk-live");
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      await interaction.prompt({ type: "secret", message: "API key" });
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login), inputViaWebView });

    await new AuthModelController(host).handleLogin("anthropic", "api_key");

    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    expect(login).toHaveBeenCalledWith("anthropic", "api_key", expect.anything(), {
      agentName: "pi-studio",
      getDeviceId: expect.any(Function),
    });
  });

  it("introduces the app by name for an oauth login as well", async () => {
    const login = vi.fn().mockResolvedValue(undefined);
    const { host } = makeHost({ modelRuntime: makeRuntime(login) });

    await new AuthModelController(host).handleLogin("openai-codex", "oauth");

    expect(login).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledWith("openai-codex", "oauth", expect.anything(), {
      agentName: "pi-studio",
      getDeviceId: expect.any(Function),
    });
  });

  it("hands the flow the host's device ID, and asks the host only when the flow wants it", async () => {
    const getDeviceId = vi.fn(() => "11111111-2222-4333-8444-555555555555");
    const seen: string[] = [];
    const login = vi.fn(async (id: string, _type: string, _interaction: any, options: any) => {
      if (id === "openai") seen.push(options.getDeviceId());
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login), getDeviceId });
    const controller = new AuthModelController(host);

    await controller.handleLogin("anthropic", "oauth");
    expect(getDeviceId).not.toHaveBeenCalled();

    await controller.handleLogin("openai", "oauth");
    expect(seen).toEqual(["11111111-2222-4333-8444-555555555555"]);
    expect(getDeviceId).toHaveBeenCalledTimes(1);
    expect(doneEvents(posted)).toEqual([
      { kind: "auth_done", ok: true },
      { kind: "auth_done", ok: true },
    ]);
  });
});

describe("handleLogin — the URL a login flow asks to open", () => {
  const VSCODE_NOTIFICATION_LINK =
    /\[([^\]]+)\]\(((?:https?:[/][/]|command:|file:)[^)\s]+)(?: (["'])(.+?)(\3))?\)/i;
  const NOT_OPENED_WARNING =
    "Login: not opening the URL the provider gave (not an http or https URL, or not safe to open). It is shown in the chat panel.";
  const COMMAND_LINK = "[Verify](command:workbench.action.terminal.new)";

  const authUrl = (url: string) => ({ type: "auth_url", url, instructions: "Sign in" });
  const deviceCode = (url: string, userCode = "ABCD-1234") => ({
    type: "device_code",
    userCode,
    verificationUri: url,
  });

  async function loginNotifying(...events: unknown[]) {
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      for (const event of events) interaction.notify(event);
    });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(login) });
    await new AuthModelController(host).handleLogin("example-oauth", "oauth");
    return posted;
  }

  const notificationTexts = () =>
    [
      ...vi.mocked(vscode.window.showInformationMessage).mock.calls,
      ...vi.mocked(vscode.window.showWarningMessage).mock.calls,
    ].flat();
  const oauthBrowserEvents = (posted: any[]) => posted.filter((e) => e.kind === "oauth_browser");

  it("opens an authorization URL that is https in the browser", async () => {
    const url = "https://auth.example.com/authorize?client_id=pi&state=s1";

    const posted = await loginNotifying(authUrl(url));

    expect(vscode.Uri.parse).toHaveBeenCalledWith(url);
    expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(oauthBrowserEvents(posted)).toHaveLength(1);
    expect(oauthBrowserEvents(posted)[0]).toMatchObject({ url });
    expect(oauthBrowserEvents(posted)[0]).not.toHaveProperty("notOpened");
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
  });

  it("does not open a device code's verification URL, nor copy the code, until the user chooses it", async () => {
    const url = "https://auth.example.com/device";

    const posted = await loginNotifying(deviceCode(url));

    expect(vscode.env.openExternal).not.toHaveBeenCalled();
    expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(oauthBrowserEvents(posted)).toHaveLength(1);
    expect(oauthBrowserEvents(posted)[0]).toMatchObject({
      url,
      userCode: "ABCD-1234",
      offerOpen: true,
      offerCopy: true,
    });
    expect(oauthBrowserEvents(posted)[0]).not.toHaveProperty("notOpened");
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
  });

  describe("the actions of a device code", () => {
    const url = "https://auth.example.com/device";
    const deviceNotice = () => vi.mocked(vscode.window.showInformationMessage).mock.calls[0]!;

    it("puts a button for each action in the notification", async () => {
      await loginNotifying(deviceCode(url));

      const [message, ...buttons] = deviceNotice();
      expect(message).toContain("ABCD-1234");
      expect(buttons).toEqual(["Open browser", "Copy code"]);
    });

    it("opens the verification URL when Open browser is chosen, and copies nothing", async () => {
      vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce(
        "Open browser" as never,
      );

      await loginNotifying(deviceCode(url));
      await vi.waitFor(() => expect(vscode.env.openExternal).toHaveBeenCalledTimes(1));

      expect(vscode.Uri.parse).toHaveBeenCalledWith(url);
      expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    });

    it("copies the code when Copy code is chosen, and opens nothing", async () => {
      vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce("Copy code" as never);
      vi.mocked(vscode.env.clipboard.writeText).mockResolvedValueOnce(undefined);

      await loginNotifying(deviceCode(url));
      await vi.waitFor(() =>
        expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith("ABCD-1234"),
      );

      expect(vscode.env.openExternal).not.toHaveBeenCalled();
    });

    it("warns when the clipboard refuses the code", async () => {
      vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce("Copy code" as never);
      vi.mocked(vscode.env.clipboard.writeText).mockRejectedValueOnce(new Error("denied"));

      await loginNotifying(deviceCode(url));

      await vi.waitFor(() =>
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          "Login: could not copy the code to the clipboard.",
        ),
      );
    });

    it("does neither when the notification is dismissed", async () => {
      await loginNotifying(deviceCode(url));
      await Promise.resolve();

      expect(vscode.env.openExternal).not.toHaveBeenCalled();
      expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    });

    it.each([
      ["openBrowserOnConfirm", { openBrowserOnConfirm: false }, ["Copy code"], false, true],
      ["copyCodeOnConfirm", { copyCodeOnConfirm: false }, ["Open browser"], true, false],
      ["both flags", { openBrowserOnConfirm: false, copyCodeOnConfirm: false }, [], false, false],
    ])(
      "leaves out the action the provider turned off with %s",
      async (_label, flags, buttons, offerOpen, offerCopy) => {
        const posted = await loginNotifying({ ...deviceCode(url), ...flags });

        expect(deviceNotice().slice(1)).toEqual(buttons);
        expect(oauthBrowserEvents(posted)[0]).toMatchObject({ offerOpen, offerCopy });
        expect(vscode.env.openExternal).not.toHaveBeenCalled();
      },
    );

    it("keeps the actions on when a flag is true", async () => {
      const posted = await loginNotifying({
        ...deviceCode(url),
        openBrowserOnConfirm: true,
        copyCodeOnConfirm: true,
      });

      expect(deviceNotice().slice(1)).toEqual(["Open browser", "Copy code"]);
      expect(oauthBrowserEvents(posted)[0]).toMatchObject({ offerOpen: true, offerCopy: true });
    });

    it("offers no browser for a URL it refused, and still offers the copy", async () => {
      const posted = await loginNotifying(deviceCode("file:///etc/passwd"));

      expect(oauthBrowserEvents(posted)[0]).toMatchObject({
        notOpened: true,
        offerOpen: false,
        offerCopy: true,
      });
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });
  });

  it("shows the code and the URL it accepted in the device login notification", async () => {
    const url = "https://auth.example.com/device";

    await loginNotifying(deviceCode(url));

    expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
    const [message] = vi.mocked(vscode.window.showInformationMessage).mock.calls[0]!;
    expect(message).toContain("ABCD-1234");
    expect(message).toContain(url);
  });

  it.each([
    ["an authorization URL", "file:", authUrl, "file:///C:/Windows/System32/calc.exe"],
    ["an authorization URL", "a custom scheme", authUrl, "vscode://some.extension/run?arg=1"],
    ["an authorization URL", "command:", authUrl, "command:workbench.action.terminal.new"],
    [
      "an authorization URL",
      "a length over the limit",
      authUrl,
      `https://auth.example.com/authorize?state=${"s".repeat(8192)}`,
    ],
    [
      "an authorization URL",
      "a control character",
      authUrl,
      `https://auth.example.com/authorize?state=s1${String.fromCharCode(7)}`,
    ],
    ["a device code's verification URL", "file:", deviceCode, "file:///etc/passwd"],
    ["a device code's verification URL", "a custom scheme", deviceCode, "ms-settings:privacy"],
    ["a device code's verification URL", "a markdown command link", deviceCode, COMMAND_LINK],
  ])(
    "does not open %s with %s, keeps it out of every notification, marks it as not opened for the chat panel, and lets the login go on",
    async (_label, _reason, makeEvent, url) => {
      const posted = await loginNotifying(makeEvent(url));

      expect(vscode.env.openExternal).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(NOT_OPENED_WARNING);
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
      for (const text of notificationTexts()) expect(String(text)).not.toContain(url);
      expect(oauthBrowserEvents(posted)).toHaveLength(1);
      expect(oauthBrowserEvents(posted)[0]).toMatchObject({ url, notOpened: true });
      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    },
  );

  it.each([
    [
      "a user code that is a command link",
      deviceCode("https://auth.example.com/device", COMMAND_LINK),
    ],
    [
      "an https verification URL that carries a command link",
      deviceCode(`https://auth.example.com/${COMMAND_LINK}`),
    ],
    ["a progress message that is a command link", { type: "progress", message: COMMAND_LINK }],
    ["an info message that is a command link", { type: "info", message: COMMAND_LINK }],
  ])("makes no notification link of %s", async (_label, event) => {
    await loginNotifying(event);

    expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
    const [message] = vi.mocked(vscode.window.showInformationMessage).mock.calls[0]!;
    expect(message).toContain("command:workbench.action.terminal.new");
    expect(message).not.toMatch(VSCODE_NOTIFICATION_LINK);
  });

  describe("an info event with links", () => {
    const TERMS_URL = "https://policies.google.com/terms/unpaid";
    const info = (message: string, links?: { url: string; label?: string }[]) => ({
      type: "info",
      message,
      ...(links === undefined ? {} : { links }),
    });
    const shown = () => String(vi.mocked(vscode.window.showInformationMessage).mock.calls[0]![0]);

    it("shows each link after the message as <label>: <url>, or the URL alone without a label", async () => {
      const posted = await loginNotifying(
        info("Terms apply.", [
          { label: "Unpaid Services terms", url: TERMS_URL },
          { url: "https://example.com/other" },
        ]),
      );

      expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(shown()).toBe(
        `Terms apply. Unpaid Services terms: ${TERMS_URL} https://example.com/other`,
      );
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(vscode.env.openExternal).not.toHaveBeenCalled();
      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    });

    it("shows only the message for an info event without links", async () => {
      await loginNotifying(info("Plain notice."), info("Empty links.", []));

      expect(vi.mocked(vscode.window.showInformationMessage).mock.calls).toEqual([
        ["Plain notice."],
        ["Empty links."],
      ]);
    });

    it("makes no notification link of a message or a label that carries a command link", async () => {
      await loginNotifying(
        info(COMMAND_LINK, [
          { label: COMMAND_LINK, url: TERMS_URL },
          { label: "Docs", url: `https://example.com/${COMMAND_LINK}` },
        ]),
      );

      expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(shown()).toContain("command:workbench.action.terminal.new");
      expect(shown()).toContain(TERMS_URL);
      expect(shown()).not.toMatch(VSCODE_NOTIFICATION_LINK);
    });

    it.each([
      ["file:", "file:///etc/passwd"],
      ["a custom scheme", "vscode://some.extension/run?arg=1"],
      ["command:", "command:workbench.action.terminal.new"],
      ["a markdown command link", COMMAND_LINK],
      ["a length over the limit", `https://example.com/?s=${"s".repeat(8192)}`],
      ["a control character", `https://example.com/?s=${String.fromCharCode(7)}`],
    ])(
      "keeps a link URL with %s out of every notification, says a link was not shown, and lets the login go on",
      async (_reason, url) => {
        const posted = await loginNotifying(
          info("Notice.", [
            { label: "Refused label", url },
            { label: "Terms", url: TERMS_URL },
          ]),
        );

        expect(shown()).toBe(`Notice. Terms: ${TERMS_URL}`);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          "Login: not showing a link the provider gave (not an http or https URL, or not safe to open).",
        );
        for (const text of notificationTexts()) {
          expect(String(text)).not.toContain(url);
          expect(String(text)).not.toContain("Refused label");
        }
        expect(vscode.env.openExternal).not.toHaveBeenCalled();
        expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
      },
    );
  });

  it("still opens an https verification URL that carries a command link, as given, once the user chooses it", async () => {
    const url = `https://auth.example.com/${COMMAND_LINK}`;
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce("Open browser" as never);

    await loginNotifying(deviceCode(url));
    await vi.waitFor(() => expect(vscode.env.openExternal).toHaveBeenCalledTimes(1));

    expect(vscode.Uri.parse).toHaveBeenCalledWith(url);
  });
});

describe("handleLogin — pi.oauth.callbackHost", () => {
  const savedHost = process.env.PI_OAUTH_CALLBACK_HOST;

  function configure(value: { current: string }) {
    vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
      get: (key: string) => (key === "oauth.callbackHost" ? value.current : undefined),
    } as never);
  }

  beforeEach(() => {
    delete process.env.PI_OAUTH_CALLBACK_HOST;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (savedHost === undefined) delete process.env.PI_OAUTH_CALLBACK_HOST;
    else process.env.PI_OAUTH_CALLBACK_HOST = savedHost;
  });

  it("exports the setting to the login as it stands at that login, and withdraws it once emptied", async () => {
    const setting = { current: "::" };
    configure(setting);
    const hostAtLogin: (string | undefined)[] = [];
    const login = vi.fn(async () => {
      hostAtLogin.push(process.env.PI_OAUTH_CALLBACK_HOST);
    });
    const { host } = makeHost({ modelRuntime: makeRuntime(login) });
    const controller = new AuthModelController(host);

    await controller.handleLogin("anthropic", "oauth");
    setting.current = "";
    await controller.handleLogin("anthropic", "oauth");
    setting.current = "0.0.0.0";
    await controller.handleLogin("anthropic", "oauth");

    expect(hostAtLogin).toEqual(["::", undefined, "0.0.0.0"]);
  });

  it("leaves a host the user exported outside the editor alone", async () => {
    configure({ current: "" });
    process.env.PI_OAUTH_CALLBACK_HOST = "192.0.2.1";
    const hostAtLogin: (string | undefined)[] = [];
    const login = vi.fn(async () => {
      hostAtLogin.push(process.env.PI_OAUTH_CALLBACK_HOST);
    });
    const { host } = makeHost({ modelRuntime: makeRuntime(login) });

    await new AuthModelController(host).handleLogin("anthropic", "oauth");

    expect(hostAtLogin).toEqual(["192.0.2.1"]);
  });
});

describe("handleLogin — a provider that asks several prompts, on a real ModelRuntime", () => {
  const ANSWERS: Record<string, string> = {
    "Enter Cloudflare API key": "KEY-CF",
    "Enter Cloudflare account ID": "ACCT-CF",
    "Enter Cloudflare AI Gateway ID": "GW-CF",
    "Enter Google Cloud project ID": "PROJ-GCP",
    "Enter Google Cloud location": "LOC-GCP",
    "Enter service account credentials file path": "PATH-GCP.json",
  };

  let agentDir: string;
  let savedAgentDir: string | undefined;
  let fetched: string[];

  beforeEach(() => {
    agentDir = mkdtempSync(join(tmpdir(), "auth-multi-prompt-"));
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    fetched = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      fetched.push(String(input));
      throw new Error("no network in this test");
    });
    registry.script = (picker) => {
      picker.selectedItems = picker.items.filter((item) => item.id === "service-account");
      picker.accept();
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    rmSync(agentDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function loginAs(providerId: string) {
    const store = new InMemoryCredentialStore();
    const runtime = await ModelRuntime.create({
      credentials: store,
      modelsPath: null,
      refreshOnCreate: false,
    });
    const asked: Array<{ message: string; secret: boolean }> = [];
    const inputViaWebView = vi.fn(
      async (message: string, _placeholder?: string, _password?: boolean, secret?: boolean) => {
        asked.push({ message, secret: secret === true });
        return ANSWERS[message] ?? `unexpected prompt: ${message}`;
      },
    );
    const { host, posted } = makeHost({ modelRuntime: runtime, inputViaWebView });

    await new AuthModelController(host).handleLogin(providerId, "api_key");

    return { stored: await store.read(providerId), asked, posted };
  }

  it("stores each answer of cloudflare-ai-gateway in the field its own prompt asked for", async () => {
    const { stored, asked, posted } = await loginAs("cloudflare-ai-gateway");

    expect(
      stored,
      "the API key must not land in an env value, nor an env value in the key",
    ).toEqual({
      type: "api_key",
      key: "KEY-CF",
      env: { CLOUDFLARE_ACCOUNT_ID: "ACCT-CF", CLOUDFLARE_GATEWAY_ID: "GW-CF" },
    });
    expect(asked).toEqual([
      { message: "Enter Cloudflare API key", secret: true },
      { message: "Enter Cloudflare account ID", secret: false },
      { message: "Enter Cloudflare AI Gateway ID", secret: false },
    ]);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    expect(fetched).toEqual([]);
  });

  it("stores each answer of cloudflare-workers-ai in the field its own prompt asked for", async () => {
    const { stored } = await loginAs("cloudflare-workers-ai");

    expect(stored).toEqual({
      type: "api_key",
      key: "KEY-CF",
      env: { CLOUDFLARE_ACCOUNT_ID: "ACCT-CF" },
    });
    expect(fetched).toEqual([]);
  });

  it("stores google-vertex's service-account answers as env values and no key", async () => {
    const { stored, asked, posted } = await loginAs("google-vertex");

    expect(stored).toEqual({
      type: "api_key",
      env: {
        GOOGLE_CLOUD_PROJECT: "PROJ-GCP",
        GOOGLE_CLOUD_LOCATION: "LOC-GCP",
        GOOGLE_APPLICATION_CREDENTIALS: "PATH-GCP.json",
      },
    });
    expect(stored).not.toHaveProperty("key");
    expect(asked.map((prompt) => prompt.message)).toEqual([
      "Enter Google Cloud project ID",
      "Enter Google Cloud location",
      "Enter service account credentials file path",
    ]);
    expect(vscode.window.createQuickPick).toHaveBeenCalledTimes(1);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    expect(fetched).toEqual([]);
  });
});

describe("handleLogin — which text and secret prompts may be submitted empty", () => {
  const DECISION_SERVER = Symbol.for("@gigamori/pi-decision-models/provider");

  function askAllThree(provider: unknown, answer: string | null) {
    const answers: string[] = [];
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      answers.push(
        await interaction.prompt({ type: "text", message: "Server URL", placeholder: "http://x" }),
      );
      answers.push(await interaction.prompt({ type: "secret", message: "API key" }));
      answers.push(
        await interaction.prompt({ type: "manual_code", message: "Code", placeholder: "c" }),
      );
    });
    const inputViaWebView = vi.fn().mockResolvedValue(answer);
    const { host, posted } = makeHost({
      modelRuntime: makeRuntime(login, () => provider),
      inputViaWebView,
    });
    return { host, posted, inputViaWebView, answers };
  }

  const flags = (inputViaWebView: ReturnType<typeof vi.fn>) =>
    inputViaWebView.mock.calls.map((call) => ({ allowEmpty: call[2], secret: call[3] }));

  it.each([
    ["llama.cpp, by its id", "llama.cpp", undefined],
    [
      "a decision server, which the provider itself identifies",
      "my-server",
      { [DECISION_SERVER]: true, id: "my-server" },
    ],
  ])(
    "lets %s submit an empty text and an empty secret, and hands the empty value to its login",
    async (_label, providerId, provider) => {
      const { host, posted, inputViaWebView, answers } = askAllThree(provider, "");

      await new AuthModelController(host).handleLogin(providerId, "api_key");

      expect(flags(inputViaWebView)).toEqual([
        { allowEmpty: true, secret: false },
        { allowEmpty: true, secret: true },
        { allowEmpty: false, secret: false },
      ]);
      expect(answers).toEqual(["", "", ""]);
      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
    },
  );

  it.each([
    ["a provider that is not a decision server", "groq", { id: "groq" }],
    ["a provider that is not registered", "unknown-provider", undefined],
    ["a provider whose id only begins with llama.cpp", "llama.cpp-copy", { id: "llama.cpp-copy" }],
    ["a provider whose id differs from llama.cpp in case", "Llama.cpp", { id: "Llama.cpp" }],
  ])("keeps %s at non-empty prompts, exactly as before", async (_label, providerId, provider) => {
    const { host, inputViaWebView } = askAllThree(provider, "x");

    await new AuthModelController(host).handleLogin(providerId, "api_key");

    expect(flags(inputViaWebView)).toEqual([
      { allowEmpty: undefined, secret: false },
      { allowEmpty: undefined, secret: true },
      { allowEmpty: false, secret: false },
    ]);
  });

  it("still cancels the login when a dialog of a provider that accepts empty values is dismissed", async () => {
    const { host, posted, answers } = askAllThree(undefined, null);

    await new AuthModelController(host).handleLogin("llama.cpp", "api_key");

    expect(answers).toEqual([]);
    expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false }]);
  });
});
