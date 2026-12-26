// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const FILES_PATH = "/p/8201/w/0123456789abcdefabcd/files/";
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const posted: any[] = [];
let revision = 0;

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const editor = () => document.querySelector("message-editor") as any;
const view = () => document.querySelector("agent-interface") as any;
const dispatched = () => posted.filter((m) => m.kind === "composer_dispatch").map((m) => m.action);

function snapshot(id: string) {
  return {
    kind: "snapshot",
    data: {
      model: { provider: "fixture", id: "fixture" },
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId: id,
      messageCount: 0,
      composer: {
        bindingRevision: ++revision,
        project: { sessionId: id, resolvedProject: "", stateStatus: "known", revision: ++revision },
      },
    },
  };
}

function type(text: string): void {
  textarea().value = text;
  textarea().dispatchEvent(new Event("input", { bubbles: true }));
}
async function pressEnter(): Promise<void> {
  textarea().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await nextFrame();
}

beforeAll(async () => {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (m: any) => posted.push(m),
    getState: () => undefined,
    setState: () => {},
  });
  (window as any).happyDOM.settings.navigation.disableChildPageNavigation = true;
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "session-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  (window as any).__PI_PAGE_HOST__ = "restricted";
  (window as any).__PI_FILES_PATH__ = FILES_PATH;
  (window as any).__PI_START_LIST_PATH__ = "/p/8201/w/0123456789abcdefabcd/";
  (window as any).__PI_WRITE_LOCK__ = {
    kind: "write_lock",
    sessionId: "session-1",
    role: "writer",
    writer: "me",
    canRetry: false,
    canFork: true,
    state: "held",
    token: "t".repeat(20),
  };
  (window as any).__PI_PAGE_CONNECTION__ = "open";
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  await until(() => expect(textarea()).not.toBeNull());
  send({
    kind: "ui_config",
    enableRoleMode: false,
    enableTaskflow: false,
    modes: [],
    mermaid: {},
    browserCloseTabAvailable: false,
  });
  send(snapshot("session-1"));
  send({
    kind: "tabs",
    tabs: [{ tabId: "session-1", sessionId: "session-1", sessionPath: "", name: "Chat" }],
    activeTabId: "session-1",
  });
  await nextFrame();
}, 30_000);

afterAll(() => {
  delete (globalThis as any).acquireVsCodeApi;
});

beforeEach(async () => {
  await nextFrame();
  posted.length = 0;
});

describe("a page of Restricted access, for files", () => {
  it("offers the attachment button for files of every kind, and keeps the @ file picker hidden", () => {
    expect(view().enableAttachments).toBe(true);
    expect(view().acceptUnsupportedFiles).toBe(true);
    expect(view().acceptedTypes).toBe("*/*");
    expect(document.getElementById("sdk-file-btn")?.style.display).toBe("none");
  });

  it("downloads a file link through the session the page shows, and asks the host to open nothing", () => {
    const opened: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        opened.push(`${this.getAttribute("href")} ${this.target} ${this.hasAttribute("download")}`);
      });
    const link = document.createElement("span");
    link.className = "pi-file-link";
    link.setAttribute("data-path", "出力/売上.xlsx");
    document.body.appendChild(link);

    link.click();

    expect(opened).toEqual([
      `${FILES_PATH}session-1?path=${encodeURIComponent("出力/売上.xlsx")} _blank true`,
    ]);
    expect(posted.filter((m) => m.kind === "open_file")).toEqual([]);
    link.remove();
    click.mockRestore();
  });

  it("downloads the file a Markdown link of the transcript points at, and not the link itself", async () => {
    const opened: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        opened.push(`${this.getAttribute("href")} ${this.target} ${this.hasAttribute("download")}`);
      });
    const markdown = document.createElement("markdown-block") as HTMLElement & {
      content?: string;
      updateComplete: Promise<boolean>;
    };
    markdown.content =
      "[売上](出力/%E5%A3%B2%E4%B8%8A%20%231.xlsx#L3) [web](https://example.com/a)";
    view().appendChild(markdown);
    await markdown.updateComplete;
    const [file, web] = Array.from(markdown.querySelectorAll("a"));

    const fileClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    file!.dispatchEvent(fileClick);
    const webClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    web!.dispatchEvent(webClick);

    expect(opened).toEqual([
      `${FILES_PATH}session-1?path=${encodeURIComponent("出力/売上 #1.xlsx")} _blank true`,
    ]);
    expect(fileClick.defaultPrevented).toBe(true);
    expect(webClick.defaultPrevented).toBe(false);
    expect(posted.filter((m) => m.kind === "open_file")).toEqual([]);
    markdown.remove();
    click.mockRestore();
  });

  it("sends a small attachment without the image's preview", async () => {
    type("look at this");
    editor().attachments = [
      {
        id: "i1",
        type: "image",
        fileName: "a.png",
        mimeType: "image/png",
        size: 3,
        content: "AAAA",
        preview: "AAAA",
      },
    ];
    await nextFrame();

    await pressEnter();

    expect(dispatched()).toEqual([
      {
        kind: "submit_rich",
        text: "look at this",
        attachments: [
          {
            id: "i1",
            type: "image",
            fileName: "a.png",
            mimeType: "image/png",
            size: 3,
            content: "AAAA",
          },
        ],
      },
    ]);
    send(snapshot("session-1"));
    await nextFrame();
  });

  it("sends nothing over the limits, says why, and keeps the draft and its attachments", async () => {
    const huge = {
      id: "z1",
      type: "document",
      fileName: "big.zip",
      mimeType: "application/zip",
      size: 21 * 1024 * 1024,
      content: "A".repeat(28 * 1024 * 1024 + 4),
      storeOnly: true,
    };
    type("please unpack");
    editor().attachments = [huge];
    await nextFrame();

    await pressEnter();

    expect(dispatched()).toEqual([]);
    expect(textarea().value).toBe("please unpack");
    expect(editor().attachments).toEqual([huge]);
    expect(view().session.state.isStreaming).toBe(false);
    expect(String((view().session.state.messages.at(-1) as any)?.content)).toContain("Not sent");
    editor().attachments = [];
    type("");
  });

  it("adds the card of a run's files the host sends, with its download links", async () => {
    send({
      kind: "files_card",
      item: {
        role: "custom",
        customType: "browser-access-files",
        display: true,
        content: "",
        rows: [
          {
            path: "/scratch/session-1/report.xlsx",
            name: "report.xlsx",
            place: "scratch",
            change: "created",
            size: 10,
          },
        ],
        cuts: [],
        timestamp: 1,
      },
    });

    await until(() => expect(document.querySelector("[data-files-card] a")).not.toBeNull());
    expect(document.querySelector("[data-files-card] a")!.getAttribute("href")).toBe(
      `${FILES_PATH}session-1?path=${encodeURIComponent("/scratch/session-1/report.xlsx")}`,
    );
  });
});
