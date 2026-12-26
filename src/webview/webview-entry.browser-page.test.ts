// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { browserRouteAllowed } from "../browser/policy.ts";

const posted: { kind: string }[] = [];

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let copySessionIdDisplayBeforeSnapshot: string | undefined;

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const INIT_ANSWER: unknown[] = [
  { kind: "session_up" },
  {
    kind: "snapshot",
    data: {
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId: "session-1",
      messageCount: 0,
    },
  },
  { kind: "history", data: [], entryIds: [] },
  { kind: "tool_checkpoint_map", map: {} },
  { kind: "ext_status", key: "k", text: "status" },
  { kind: "ext_widget", key: "w", lines: ["line"] },
  { kind: "system_prompt", text: "", hidden: true },
  {
    kind: "tabs",
    tabs: [{ tabId: "tab-1", sessionId: "session-1", sessionPath: "", name: "Chat" }],
    activeTabId: "tab-1",
  },
  { kind: "cmd_catalog", commands: [{ label: "/new", description: "New", category: "built-in" }] },
  {
    kind: "ui_config",
    enableRoleMode: true,
    enableTaskflow: true,
    hideThinkingBlock: false,
    mermaid: {},
    modes: [],
    browserChatAvailable: false,
  },
  { kind: "project_list", projects: ["alpha"], selected: "alpha" },
];

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (message: { kind: string }) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);

  copySessionIdDisplayBeforeSnapshot =
    document.getElementById("sdk-copy-session-id-btn")?.style.display;
  for (const answer of INIT_ANSWER) hostSays(answer);
  await settle(500);
}, 30_000);

describe("the chat page as a browser loads it", () => {
  it("posts, with no one using it, only kinds a page may send, so none of it is refused", () => {
    const kinds = [...new Set(posted.map((message) => message.kind))].sort();
    expect(kinds, "the page asks the host for its state when it loads").toContain("init");
    expect(kinds.filter((kind) => !browserRouteAllowed("extension", kind as never))).toEqual([]);
    expect(kinds.filter((kind) => !browserRouteAllowed("webHost", kind as never))).toEqual([]);
  });

  it("starts with Simple Mode off when the page does not ask for it", () => {
    expect(document.querySelector("agent-interface")!.classList.contains("simple-mode")).toBe(
      false,
    );
  });

  it("does not show the button that opens a browser when the host says it is not offered", () => {
    const button = document.getElementById("sdk-open-browser-btn");

    expect(button, "the toolbar builds the button on every face").not.toBeNull();
    expect(button!.style.display).toBe("none");
  });

  it("shows the button when the host offers it, and asks the host to open the browser when it is clicked", async () => {
    const button = document.getElementById("sdk-open-browser-btn")!;
    posted.length = 0;

    hostSays({ kind: "ui_config", enableRoleMode: false, browserChatAvailable: true });
    expect(button.style.display).toBe("inline-flex");
    button.click();

    expect(posted.map((message) => message.kind)).toEqual(["open_in_browser"]);
    hostSays({ kind: "ui_config", enableRoleMode: false, browserChatAvailable: false });
    expect(button.style.display).toBe("none");
    hostSays({ kind: "ui_config", enableRoleMode: false });
    expect(button.style.display).toBe("none");
  });

  it("does not show the button that copies the list URL when the host does not offer it", () => {
    const button = document.getElementById("sdk-copy-list-url-btn");

    expect(button, "the toolbar builds the button on every face").not.toBeNull();
    expect(button!.style.display).toBe("none");
  });

  it("shows the list URL's button when the host offers it, and asks the host to copy the URL when it is clicked", () => {
    const button = document.getElementById("sdk-copy-list-url-btn")!;
    posted.length = 0;

    hostSays({ kind: "ui_config", enableRoleMode: false, browserListUrlAvailable: true });
    expect(button.style.display).toBe("inline-flex");
    button.click();

    expect(button.title).toBe("Browser Access: copy the Power access URL");
    expect(posted.map((message) => message.kind)).toEqual(["copy_browser_list_url"]);
    hostSays({ kind: "ui_config", enableRoleMode: false, browserListUrlAvailable: false });
    expect(button.style.display).toBe("none");
    hostSays({ kind: "ui_config", enableRoleMode: false });
    expect(button.style.display).toBe("none");
  });

  it("draws no tab dot for the session statuses the host sends, and throws and posts nothing", () => {
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    window.addEventListener("error", onError);
    posted.length = 0;

    try {
      expect(() =>
        hostSays({
          kind: "session_statuses",
          statuses: { "session-1": "error", "session-2": "running" },
        }),
      ).not.toThrow();
    } finally {
      window.removeEventListener("error", onError);
    }

    expect(errors).toEqual([]);
    expect(posted).toEqual([]);
    expect(document.querySelector(".tab-status")).toBeNull();
  });

  it("draws no write lock and keeps every control when the host sends one: only a page of Restricted access does", () => {
    posted.length = 0;

    hostSays({
      kind: "write_lock",
      sessionId: "session-1",
      role: "viewer",
      writer: "alice",
      canRetry: false,
      canFork: true,
      state: "held",
    });

    expect(document.getElementById("pi-write-lock")).toBeNull();
    expect(document.querySelector("agent-interface")!.classList.contains("pi-write-viewer")).toBe(
      false,
    );
    expect(document.getElementById("sdk-tree-btn")?.style.display).not.toBe("none");
    expect(posted).toEqual([]);
  });

  it("keeps its input box when the page tells it the connection closed: only a page of Restricted access disables it", () => {
    posted.length = 0;
    (window as any).__PI_PAGE_CONNECTION__ = "stopped";

    window.dispatchEvent(new CustomEvent("pi-page-connection", { detail: { state: "stopped" } }));

    const box = document.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement;
    expect(box).not.toBeNull();
    expect(box.disabled).toBe(false);
    expect(box.placeholder).not.toMatch(/stopped/i);
    expect(document.querySelector("agent-interface")!.classList.contains("pi-page-stopped")).toBe(
      false,
    );
    expect(posted).toEqual([]);
    delete (window as any).__PI_PAGE_CONNECTION__;
  });

  it("opens the search box on Ctrl+F at its CSS position, with no tab strip to sit below", () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 30,
      left: 0,
      right: 200,
      width: 200,
      height: 30,
      x: 0,
      y: 0,
    } as DOMRect);
    try {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
      );
      const box = document.querySelector(".pi-search-box") as HTMLElement | null;
      expect(box, "the page builds the search box").not.toBeNull();
      expect(box!.style.display, "Ctrl+F opens the box").toBe("flex");
      expect(box!.style.top).toBe("");
      (box!.querySelector('button[title="Close (Esc)"]') as HTMLElement).click();
      expect(box!.style.display).toBe("none");
    } finally {
      rect.mockRestore();
    }
  });
});

describe("the line that names another tab waiting for an answer, on a page", () => {
  const twoTabs = (statuses: Record<string, string>) => ({
    kind: "tabs",
    tabs: [
      { tabId: "tab-1", sessionId: "session-1", sessionPath: "", name: "Chat" },
      { tabId: "tab-2", sessionId: "session-2", sessionPath: "", name: "Other" },
    ],
    activeTabId: "tab-1",
    statuses,
  });

  afterEach(() => {
    hostSays({ kind: "session_statuses", statuses: {} });
  });

  it("sits right before the chat area and names the tab whose question waits", () => {
    hostSays(twoTabs({ "session-2": "question" }));

    const holder = document.getElementById("waiting-notice");
    expect(holder, "a page builds the line").not.toBeNull();
    expect(holder!.nextElementSibling).toBe(document.querySelector("agent-interface"));
    const line = document.getElementById("waiting-notice-line")!;
    expect(line.style.display).not.toBe("none");
    expect(line.textContent).toContain('"Other" is waiting for your answer');
  });

  it("asks the host for that tab with Open, in a kind only the extension serves to a page", () => {
    hostSays(twoTabs({ "session-2": "question" }));
    posted.length = 0;

    document.getElementById("waiting-notice-open")!.click();

    expect(posted.map((message) => message.kind)).toEqual(["open_waiting_session"]);
    expect(posted[0]).toMatchObject({ sessionId: "session-2" });
    expect(browserRouteAllowed("extension", "open_waiting_session" as never)).toBe(true);
    expect(browserRouteAllowed("webHost", "open_waiting_session" as never)).toBe(false);
  });

  it("goes when the session statuses no longer carry the question", () => {
    hostSays(twoTabs({ "session-2": "question" }));

    hostSays({ kind: "session_statuses", statuses: { "session-2": "running" } });

    expect(document.getElementById("waiting-notice-line")!.style.display).toBe("none");
  });
});

describe("the browser navigation buttons", () => {
  afterEach(() => {
    delete (window as any).__PI_START_LIST_PATH__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    hostSays({ kind: "ui_config", enableRoleMode: false });
  });

  it("shows Sessions only with a start path and navigates in the same named window", () => {
    const button = document.getElementById("sdk-browser-sessions-btn")!;
    expect(button).not.toBeNull();
    expect(button.style.display).toBe("none");
    (window as any).__PI_START_LIST_PATH__ = "/p/8101/start?k=start-1";
    hostSays({ kind: "ui_config", enableRoleMode: false });
    expect(button.style.display).toBe("inline-flex");
    expect(button.innerHTML).toBe(document.getElementById("sdk-dashboard-btn")!.innerHTML);
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.textContent).toBe("");
    expect(button.title).toBe("Back to Sessions");
    expect(button.getAttribute("aria-label")).toBe("Back to Sessions");
    window.name = "pi-8101-t-tab-1";
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    posted.length = 0;
    button.click();
    expect(assign).toHaveBeenCalledExactlyOnceWith("/p/8101/start?k=start-1");
    expect(window.name).toBe("pi-8101-t-tab-1");
    expect(posted).toEqual([]);
    (window as any).__PI_START_LIST_PATH__ = 1;
    hostSays({ kind: "ui_config", enableRoleMode: false });
    expect(button.style.display).toBe("none");
  });

  it("puts Sessions right after the dashboard button and close after the buttons that open the browser", () => {
    const dashboard = document.getElementById("sdk-dashboard-btn")!;
    const sessions = document.getElementById("sdk-browser-sessions-btn")!;

    expect(dashboard.nextElementSibling).toBe(sessions);
    const known = new Set([
      "sdk-dashboard-btn",
      "sdk-browser-sessions-btn",
      "sdk-simple-mode-btn",
      "sdk-copy-session-id-btn",
      "sdk-open-browser-btn",
      "sdk-copy-list-url-btn",
      "sdk-browser-close-tab-btn",
      "sdk-close-session-btn",
    ]);
    const order = [...dashboard.parentElement!.children]
      .map((el) => el.id)
      .filter((id) => known.has(id));
    expect(order).toEqual([
      "sdk-dashboard-btn",
      "sdk-browser-sessions-btn",
      "sdk-simple-mode-btn",
      "sdk-copy-session-id-btn",
      "sdk-open-browser-btn",
      "sdk-copy-list-url-btn",
      "sdk-browser-close-tab-btn",
      "sdk-close-session-btn",
    ]);
  });

  it("offers an editor face's close only when configured, and sends close_session without confirming in the page", () => {
    const button = document.getElementById("sdk-close-session-btn")!;
    expect(button, "the toolbar builds the button on an editor face").not.toBeNull();
    expect(button.title).toBe("Close session");
    expect(button.style.display).toBe("none");

    hostSays({ kind: "ui_config", enableRoleMode: false, closeSessionAvailable: true });
    expect(button.style.display).toBe("inline-flex");
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    posted.length = 0;
    button.click();
    expect(posted).toEqual([{ kind: "close_session", origin: "" }]);
    expect(confirm).not.toHaveBeenCalled();

    hostSays({ kind: "ui_config", enableRoleMode: false, closeSessionAvailable: false });
    expect(button.style.display).toBe("none");
    hostSays({ kind: "ui_config", enableRoleMode: false });
    expect(button.style.display).toBe("none");
  });

  it("shows only the page's close when the host configures a page", () => {
    hostSays({
      kind: "ui_config",
      enableRoleMode: false,
      browserCloseTabAvailable: true,
      closeSessionAvailable: false,
    });

    expect(document.getElementById("sdk-browser-close-tab-btn")!.style.display).toBe("inline-flex");
    expect(document.getElementById("sdk-close-session-btn")!.style.display).toBe("none");
    hostSays({ kind: "ui_config", enableRoleMode: false, browserCloseTabAvailable: false });
  });

  it("offers close only when configured and sends nothing when confirmation is cancelled", () => {
    const button = document.getElementById("sdk-browser-close-tab-btn")!;
    expect(button).not.toBeNull();
    expect(button.style.display).toBe("none");
    hostSays({ kind: "ui_config", enableRoleMode: false, browserCloseTabAvailable: true });
    expect(button.style.display).toBe("inline-flex");
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    posted.length = 0;
    button.click();
    expect(posted).toEqual([]);
    expect(confirm).toHaveBeenCalledWith(
      "Close this chat in VS Code? A running turn stops. If VS Code shows this chat now, it switches to the next tab, or opens a new chat when this is the last one.",
    );
    confirm.mockReturnValue(true);
    button.click();
    expect(posted.map((m) => m.kind)).toEqual(["browser_close_tab"]);
    expect(posted[0]).not.toHaveProperty("sessionId");
    hostSays({ kind: "ui_config", enableRoleMode: false, browserCloseTabAvailable: false });
    expect(button.style.display).toBe("none");
  });
});

describe("the dashboard button", () => {
  it("still asks the host for the session dashboard", () => {
    const button = document.getElementById("sdk-dashboard-btn")!;
    posted.length = 0;

    button.click();

    expect(posted.map((message) => message.kind)).toEqual(["session_dashboard"]);
  });
});

describe("the Copy session ID button on a page", () => {
  const button = () => document.getElementById("sdk-copy-session-id-btn")!;
  const infoCard = () => document.querySelector<HTMLElement>(".overlay-info")!;
  const infoBackdrop = () => infoCard().parentElement!;
  const cardButton = (label: string) =>
    [...infoCard().querySelectorAll("button")].find((el) => el.textContent === label)!;

  afterEach(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    vi.restoreAllMocks();
    delete (navigator as any).clipboard;
  });

  it("is hidden until a snapshot names the session, then shown, with the hash icon", () => {
    expect(copySessionIdDisplayBeforeSnapshot).toBe("none");
    expect(button().style.display).toBe("inline-flex");
    expect(button().title).toBe("Copy session ID");
    expect(button().getAttribute("aria-label")).toBe("Copy session ID");
    expect(button().querySelectorAll("line")).toHaveLength(4);
  });

  it("writes the id of the session shown to the clipboard once, and posts nothing", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    posted.length = 0;

    button().click();
    await settle(0);

    expect(writeText).toHaveBeenCalledExactlyOnceWith("session-1");
    expect(posted).toEqual([]);
    expect(button().textContent).toBe("✓");
    expect(infoBackdrop().style.display).not.toBe("flex");
  });

  it("opens a card with the id as its text and its copy target when the clipboard refuses", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    writeText.mockRejectedValueOnce(new Error("denied"));
    posted.length = 0;
    expect(infoBackdrop().style.display).not.toBe("flex");

    button().click();
    await settle(0);

    expect(infoBackdrop().style.display).toBe("flex");
    expect(infoCard().textContent).toContain("Session ID");
    expect(infoCard().textContent).toContain("session-1");
    expect(posted).toEqual([]);
    writeText.mockClear();
    writeText.mockResolvedValue(undefined);
    cardButton("Copy").click();
    expect(writeText).toHaveBeenCalledExactlyOnceWith("session-1");
  });

  it("opens the same card when the page has no clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    posted.length = 0;
    expect(infoBackdrop().style.display).not.toBe("flex");

    button().click();
    await settle(0);

    expect(infoBackdrop().style.display).toBe("flex");
    expect(infoCard().textContent).toContain("Session ID");
    expect(infoCard().textContent).toContain("session-1");
    expect(posted).toEqual([]);
    cardButton("Copy").click();
    await settle(0);
    expect(cardButton("Copy failed: copy by hand")).toBeDefined();
  });
});

describe("the chat page inside a VS Code webview frame", () => {
  it("takes the host's message from the outer frame while the page's own parent is the page itself, as VS Code sets it", () => {
    const button = document.getElementById("sdk-open-browser-btn")!;
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const outerFrame = frame.contentWindow!;
    const original = Object.getOwnPropertyDescriptor(window, "parent");
    Object.defineProperty(window, "parent", { configurable: true, get: () => window });
    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kind: "ui_config", enableRoleMode: false, browserChatAvailable: true },
          source: outerFrame,
        }),
      );

      expect(button.style.display).toBe("inline-flex");
    } finally {
      if (original) Object.defineProperty(window, "parent", original);
      else delete (window as any).parent;
      frame.remove();
      hostSays({ kind: "ui_config", enableRoleMode: false, browserChatAvailable: false });
    }
  });
});

describe("an info card shown over the session tree", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const backdrops = () => [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")];
  const treeBackdrop = () =>
    backdrops().find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    )!;
  const infoBackdrop = () => document.querySelector<HTMLElement>(".overlay-info")!.parentElement!;
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const showInfoOverTree = () => {
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });
    hostSays({ kind: "info", title: "Session tree", body: "text of the detail" });
  };

  it("takes Escape before the tree: the card closes and the tree stays open", () => {
    showInfoOverTree();
    expect(treeBackdrop().style.display).toBe("flex");
    expect(infoBackdrop().style.display).toBe("flex");

    press("Escape");

    expect(infoBackdrop().style.display).toBe("none");
    expect(treeBackdrop().style.display).toBe("flex");

    press("Escape");

    expect(treeBackdrop().style.display).toBe("none");
  });

  it("leaves a confirmation ahead of the card: Escape answers the confirmation and the card stays open", () => {
    posted.length = 0;
    hostSays({ kind: "confirm", confirmId: "c1", message: "Run it?", buttons: ["Yes", "No"] });
    hostSays({ kind: "info", title: "Session tree", body: "text of the detail" });

    press("Escape");

    const answers = posted.filter((message) => message.kind === "confirm_result");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ confirmId: "c1", choice: null });
    expect(infoBackdrop().style.display).toBe("flex");

    press("Escape");

    expect(infoBackdrop().style.display).toBe("none");
  });

  it("takes Enter before the tree: the card closes and the tree does not act on the row", () => {
    showInfoOverTree();

    press("Enter");

    expect(infoBackdrop().style.display).toBe("none");
    expect(treeBackdrop().style.display).toBe("flex");

    press("Escape");

    expect(treeBackdrop().style.display).toBe("none");
  });
});

describe("a file preview shown over the page", () => {
  const card = () => document.querySelector<HTMLElement>(".overlay-file-preview")!;
  const backdrop = () => card().parentElement!;
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const show = (extra: Record<string, unknown> = {}) =>
    hostSays({
      kind: "file_preview",
      path: "src/a.txt",
      text: "alpha\nbeta\ngamma\n",
      line: 2,
      truncated: false,
      ...extra,
    });

  it("opens with the path, the numbered text and the marked line, and Escape closes it", () => {
    show();

    expect(backdrop().style.display).toBe("flex");
    expect(card().textContent).toContain("src/a.txt");
    expect(card().querySelector(".file-preview-gutter")!.textContent).toBe("1\n2\n3");
    expect(card().querySelector(".file-preview-code")!.textContent).toBe("alpha\nbeta\ngamma");
    expect(card().querySelector(".file-preview-mark")!.getAttribute("data-line")).toBe("2");

    press("Escape");

    expect(backdrop().style.display).toBe("none");
  });

  it("shows markup in a file as text", () => {
    show({ text: '<img src="x" onerror="window.__pageRan = 1">', line: undefined });

    expect(card().querySelector("img")).toBeNull();
    expect(card().querySelector(".file-preview-code")!.textContent).toBe(
      '<img src="x" onerror="window.__pageRan = 1">',
    );
    expect((window as any).__pageRan).toBeUndefined();

    press("Escape");
  });

  it("asks the host to open a file when a link to a file is clicked, and a page may send that", () => {
    posted.length = 0;
    const link = document.createElement("span");
    link.setAttribute("data-path", "src/a.txt");
    link.setAttribute("data-line", "12");
    document.body.appendChild(link);

    link.click();
    link.remove();

    expect(posted.filter((m) => m.kind === "open_file")).toEqual([
      expect.objectContaining({ kind: "open_file", path: "src/a.txt", line: 12 }),
    ]);
    expect(browserRouteAllowed("extension", "open_file")).toBe(true);
    expect(browserRouteAllowed("webHost", "open_file")).toBe(false);
  });
});

describe("a checkpoint diff shown over the page", () => {
  const card = () => document.querySelector<HTMLElement>(".overlay-diff-view")!;
  const backdrop = () => card().parentElement!;
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const show = (extra: Record<string, unknown> = {}) =>
    hostSays({
      kind: "diff_view",
      title: "Checkpoint diff → working tree — src/a.txt",
      text: "diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-alpha\n+beta\n",
      truncated: false,
      ...extra,
    });

  it("opens with the title and the diff told apart by line, and Escape closes it", () => {
    show();

    expect(backdrop().style.display).toBe("flex");
    expect(card().querySelector(".diff-view-title")!.textContent).toBe(
      "Checkpoint diff → working tree — src/a.txt",
    );
    expect(card().querySelector(".diff-view-hunk")!.textContent).toContain("@@ -1 +1 @@");
    expect(card().querySelector(".diff-view-del")!.textContent).toContain("-alpha");
    expect(card().querySelector(".diff-view-add")!.textContent).toContain("+beta");

    press("Escape");

    expect(backdrop().style.display).toBe("none");
  });

  it("shows markup in a diff as text", () => {
    show({ text: '@@ -1 +1 @@\n+<img src="x" onerror="window.__pageRan = 1">\n' });

    expect(card().querySelector("img")).toBeNull();
    expect(card().querySelector(".diff-view-add")!.textContent).toContain(
      '<img src="x" onerror="window.__pageRan = 1">',
    );
    expect((window as any).__pageRan).toBeUndefined();

    press("Escape");
  });

  it("leaves the checkpoint menu to the faces of VS Code, and a page may ask for a diff in the extension only", () => {
    expect(browserRouteAllowed("extension", "checkpoint_show_diff")).toBe(true);
    expect(browserRouteAllowed("webHost", "checkpoint_show_diff")).toBe(false);
    expect(browserRouteAllowed("extension", "checkpoint_open_menu")).toBe(false);
    expect(browserRouteAllowed("webHost", "checkpoint_open_menu")).toBe(false);
  });
});

describe("the overlays of the page stacked on one another", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const backdropOf = (selector: string) =>
    document.querySelector<HTMLElement>(selector)!.parentElement!;
  const parts = {
    tree: () =>
      [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
        [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
      )!,
    custom: () => document.querySelector<HTMLElement>(".ext-custom-overlay")!,
    preview: () => backdropOf(".overlay-file-preview"),
    diff: () => backdropOf(".overlay-diff-view"),
    info: () => backdropOf(".overlay-info"),
    input: () => backdropOf(".overlay-input"),
    confirm: () => backdropOf(".overlay-confirm"),
  };
  type Part = keyof typeof parts;
  const fromBottom: Part[] = ["tree", "custom", "preview", "diff", "info", "input", "confirm"];
  const laterInDocument = (a: Part, b: Part): Part =>
    parts[a]().compareDocumentPosition(parts[b]()) & Node.DOCUMENT_POSITION_FOLLOWING ? b : a;
  const shown = () => fromBottom.filter((name) => parts[name]().style.display === "flex");
  const level = (name: Part) => Number(parts[name]().style.zIndex);

  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event;
  };
  const paste = (text = "pasted") => {
    const event = new Event("paste", { cancelable: true, bubbles: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (type: string) => (type === "text/plain" ? text : "") },
    });
    document.dispatchEvent(event);
    return event;
  };
  const postsOf = (kind: string) => posted.filter((message) => message.kind === kind);

  const openConfirm = () =>
    hostSays({ kind: "confirm", confirmId: "c1", message: "Run it?", buttons: ["Yes", "No"] });
  const openInput = () => hostSays({ kind: "input", inputId: "i1", message: "Name?" });
  const openInfo = () => hostSays({ kind: "info", title: "Copy", body: "text" });
  const openPreview = () =>
    hostSays({ kind: "file_preview", path: "src/a.txt", text: "alpha\nbeta\n", truncated: false });
  const openDiff = () =>
    hostSays({
      kind: "diff_view",
      title: "Checkpoint diff — src/a.txt",
      text: "@@ -1 +1 @@\n-alpha\n+beta\n",
      truncated: false,
    });
  const openCustom = () =>
    hostSays({ kind: "ext_custom_open", overlayId: "o1", lines: ["extension overlay"] });
  const openTree = () => hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });

  beforeEach(() => {
    posted.length = 0;
    expect(shown(), "an earlier test left an overlay open").toEqual([]);
  });

  afterEach(() => {
    hostSays({ kind: "ext_custom_close", overlayId: "o1" });
    hostSays({ kind: "dismiss_dialog" });
    for (let i = 0; i < 8 && shown().length > 0; i++) press("Escape");
  });

  it("draws the overlays on levels that rise from the tree to the confirmation, each on a level of its own but the preview and the diff, which share one", () => {
    const levels = fromBottom.map(level);

    expect(levels.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
    expect(level("preview")).toBe(level("diff"));
    expect(new Set(levels).size).toBe(fromBottom.length - 1);
  });

  it("puts the diff after the preview in the document, where they share a level and the later one is drawn on top", () => {
    expect(laterInDocument("preview", "diff")).toBe("diff");
  });

  it("hands Escape down from the confirmation to the tree one overlay at a time, in whatever order they were opened", () => {
    openConfirm();
    openCustom();
    openDiff();
    openInput();
    openPreview();
    openInfo();
    openTree();
    expect(shown()).toEqual(fromBottom);

    press("Escape");

    expect(postsOf("confirm_result")).toMatchObject([{ confirmId: "c1", choice: null }]);
    expect(shown()).toEqual(["tree", "custom", "preview", "diff", "info", "input"]);

    press("Escape");

    expect(postsOf("input_result")).toMatchObject([{ inputId: "i1", value: null }]);
    expect(shown()).toEqual(["tree", "custom", "preview", "diff", "info"]);

    press("Escape");

    expect(shown()).toEqual(["tree", "custom", "preview", "diff"]);

    press("Escape");

    expect(shown()).toEqual(["tree", "custom", "preview"]);

    press("Escape");

    expect(shown()).toEqual(["tree", "custom"]);
    expect(postsOf("ext_overlay_key")).toEqual([]);

    press("Escape");

    expect(postsOf("ext_overlay_key")).toMatchObject([{ overlayId: "o1", key: "Escape" }]);
    expect(shown()).toEqual(["tree", "custom"]);

    hostSays({ kind: "ext_custom_close", overlayId: "o1" });
    press("Escape");

    expect(shown()).toEqual([]);
  });

  const SHARED_LEVEL = [
    ["preview", "preview", openPreview],
    ["diff", "diff", openDiff],
  ] as const;

  it.each(SHARED_LEVEL)(
    "draws a confirmation that arrives while the %s is open above the %s, and gives it the keys",
    (_name, part, open) => {
      open();
      openConfirm();

      expect(shown()).toEqual([part, "confirm"]);
      expect(level("confirm")).toBeGreaterThan(level(part));
      expect(press("Tab").defaultPrevented).toBe(true);

      press("Escape");

      expect(postsOf("confirm_result")).toMatchObject([{ confirmId: "c1", choice: null }]);
      expect(shown()).toEqual([part]);

      press("Escape");

      expect(shown()).toEqual([]);
    },
  );

  it.each(SHARED_LEVEL)(
    "draws an input that arrives while the %s is open above the %s, and gives it the keys",
    (_name, part, open) => {
      open();
      openInput();

      expect(shown()).toEqual([part, "input"]);
      expect(level("input")).toBeGreaterThan(level(part));

      press("Escape");

      expect(postsOf("input_result")).toMatchObject([{ inputId: "i1", value: null }]);
      expect(shown()).toEqual([part]);

      press("Escape");

      expect(shown()).toEqual([]);
    },
  );

  it.each(SHARED_LEVEL)(
    "draws an info card that arrives while the %s is open above the %s, and gives it the keys",
    (_name, part, open) => {
      open();
      openInfo();

      expect(shown()).toEqual([part, "info"]);
      expect(level("info")).toBeGreaterThan(level(part));

      press("Escape");

      expect(shown()).toEqual([part]);

      openInfo();
      press("Enter");

      expect(shown()).toEqual([part]);

      press("Escape");

      expect(shown()).toEqual([]);
    },
  );

  it.each([
    ["the preview first", [openPreview, openDiff]],
    ["the diff first", [openDiff, openPreview]],
  ] as const)(
    "gives the keys to the one of the preview and the diff that is later in the document when they are open together, %s",
    (_name, opens) => {
      for (const open of opens) open();
      const top = laterInDocument("preview", "diff");
      const below = top === "diff" ? "preview" : "diff";

      expect(shown()).toEqual(["preview", "diff"]);
      expect(level("preview")).toBe(level("diff"));

      press("Escape");

      expect(shown()).toEqual([below]);

      press("Escape");

      expect(shown()).toEqual([]);
    },
  );

  it("draws the diff above the extension overlay and the tree, and gives it the keys", () => {
    openTree();
    openCustom();
    openDiff();

    expect(shown()).toEqual(["tree", "custom", "diff"]);

    press("Escape");

    expect(shown()).toEqual(["tree", "custom"]);
    expect(postsOf("ext_overlay_key")).toEqual([]);
  });

  it("relays a paste into the extension overlay when nothing is drawn above it", () => {
    openCustom();

    const event = paste();

    expect(postsOf("ext_overlay_paste")).toMatchObject([{ overlayId: "o1", text: "pasted" }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("relays a paste into the extension overlay that is drawn above the tree", () => {
    openTree();
    openCustom();

    const event = paste();

    expect(shown()).toEqual(["tree", "custom"]);
    expect(postsOf("ext_overlay_paste")).toMatchObject([{ overlayId: "o1", text: "pasted" }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ["a confirmation", "confirm", openConfirm],
    ["an input", "input", openInput],
    ["an info card", "info", openInfo],
    ["the preview", "preview", openPreview],
    ["the diff", "diff", openDiff],
  ] as const)(
    "leaves a paste to %s, which is drawn above the extension overlay",
    (_name, part, open) => {
      openCustom();
      open();

      const event = paste();

      expect(shown()).toEqual(["custom", part]);
      expect(postsOf("ext_overlay_paste")).toEqual([]);
      expect(event.defaultPrevented).toBe(false);
    },
  );
});

describe("the session tree while a summary runs", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const treeBackdrop = () =>
    [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    )!;
  const statusLine = () => treeBackdrop().firstElementChild!.lastElementChild as HTMLElement;
  const summarizeButtons = () => [
    ...treeBackdrop().querySelectorAll<HTMLButtonElement>('button[title="Summarize this branch"]'),
  ];
  const summarizeLabels = () => summarizeButtons().map((button) => button.textContent);
  const press = (key: string, init: KeyboardEventInit = {}) =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  const postsOf = (kind: string) => posted.filter((message) => message.kind === kind);

  const summarizeFromButton = () => {
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });
    summarizeButtons()[0]!.click();
    hostSays({ kind: "tree_summary_progress", text: "" });
  };
  const moveWithSummary = () => {
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });
    press("Enter", { shiftKey: true });
  };

  beforeEach(() => {
    posted.length = 0;
    expect(treeBackdrop().style.display, "an earlier test left the tree open").not.toBe("flex");
  });

  afterEach(() => {
    for (let i = 0; i < 8 && treeBackdrop().style.display === "flex"; i++) press("Escape");
  });

  it("ends the status line, gives the S buttons back and sends no abort on close, when the host says the summary failed", () => {
    summarizeFromButton();
    expect(statusLine().textContent).toContain("Generating summary...");
    expect(summarizeLabels()).toContain("...");

    hostSays({ kind: "tree_summary_failed" });

    expect(statusLine().textContent).toBe("Summary failed.");
    expect(summarizeLabels()).toEqual(["S", "S"]);
    press("Escape");
    expect(postsOf("tree_abort_summary")).toEqual([]);
  });

  it("shows the failure on the status line when the host fails the summary before any progress", () => {
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });
    summarizeButtons()[0]!.click();
    expect(summarizeLabels()).toContain("...");
    expect(statusLine().style.display).toBe("none");

    hostSays({ kind: "tree_summary_failed" });

    expect(statusLine().textContent).toBe("Summary failed.");
    expect(statusLine().style.display).toBe("block");
    expect(summarizeLabels()).toEqual(["S", "S"]);
  });

  it("gives the S buttons back when the host says the summary was cancelled", () => {
    summarizeFromButton();
    expect(summarizeLabels()).toContain("...");

    hostSays({ kind: "tree_summary_cancelled" });

    expect(statusLine().textContent).toBe("Summary cancelled.");
    expect(summarizeLabels()).toEqual(["S", "S"]);
  });

  it("ends the status line with a failure when moving with a summary fails", () => {
    moveWithSummary();
    expect(postsOf("tree_navigate_with_summary")).toHaveLength(1);
    expect(statusLine().textContent).toBe("Generating summary...");

    hostSays({ kind: "tree_navigate_result", success: false, error: "model unreachable" });

    expect(statusLine().textContent).toBe("Summary failed.");
  });

  it("ends the status line with a cancellation, not a failure, when moving with a summary is cancelled", () => {
    moveWithSummary();
    expect(statusLine().textContent).toBe("Generating summary...");

    hostSays({ kind: "tree_navigate_result", success: false, error: "cancelled" });

    expect(statusLine().textContent).toBe("Summary cancelled.");
  });

  it("closes the tree without an abort and ends the status line when moving with a summary succeeds", () => {
    moveWithSummary();
    expect(statusLine().textContent).toBe("Generating summary...");

    hostSays({ kind: "tree_navigate_result", success: true, scrollToId: "a1" });

    expect(treeBackdrop().style.display).not.toBe("flex");
    expect(statusLine().style.display).toBe("none");
    expect(postsOf("tree_abort_summary")).toEqual([]);
  });

  it("leaves the status line alone and shows the banner when a move with no summary fails", () => {
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1" });
    const before = statusLine().textContent;

    hostSays({ kind: "tree_navigate_result", success: false, error: "cannot move there" });

    expect(statusLine().textContent).toBe(before);
    expect(statusLine().style.display).toBe("none");
    expect(document.getElementById("sdk-error-banner-text")!.textContent).toContain(
      "cannot move there",
    );
  });
});
