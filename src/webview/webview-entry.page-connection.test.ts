// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_CONNECTION_EVENT, PAGE_CONNECTION_GLOBAL } from "../browser/page.ts";
import * as view_ from "./write-lock-view.ts";
import { WriteLockView } from "./write-lock-view.ts";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const posted: any[] = [];
let revision = 0;

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
function connection(state: string): void {
  (window as any).__PI_PAGE_CONNECTION__ = state;
  window.dispatchEvent(new CustomEvent("pi-page-connection", { detail: { state } }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const editor = () => document.querySelector("message-editor") as any;
const view = () => document.querySelector("agent-interface") as any;
const restore = () => document.getElementById("sdk-restore-composer") as HTMLButtonElement | null;
const rejectionBanner = () => document.getElementById("sdk-error-banner");
const dispatched = () =>
  posted.filter((m) => m.kind === "composer_dispatch").map((m) => m.action?.text);

function lock(fields: Record<string, unknown>) {
  return {
    kind: "write_lock",
    sessionId: "session-1",
    role: "writer",
    writer: "me",
    canRetry: false,
    canFork: true,
    state: "held",
    token: "t".repeat(20),
    ...fields,
  };
}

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
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "session-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  (window as any).__PI_PAGE_HOST__ = "restricted";
  (window as any).__PI_START_LIST_PATH__ = "/p/8201/w/0123456789abcdefabcd/";
  (window as any).__PI_WRITE_LOCK__ = lock({});
  (window as any).__PI_PAGE_CONNECTION__ = "stopped";
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  await until(() => expect(textarea()).not.toBeNull());
  send({
    kind: "ui_config",
    enableRoleMode: true,
    enableTaskflow: true,
    modes: [{ value: "plan", label: "plan" }],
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

describe("a page of Restricted access whose connection is closed", () => {
  it("is drawn with its input box disabled when the page stopped before its script listened", () => {
    expect(textarea().disabled).toBe(true);
    expect(textarea().placeholder).toMatch(/stopped/i);
    expect(view().classList.contains("pi-page-stopped")).toBe(true);
  });

  it("gives the box back, and the placeholder it had, when the connection is open again", () => {
    connection("open");

    expect(textarea().disabled).toBe(false);
    expect(textarea().placeholder).toBe("Type a message...");
    expect(view().classList.contains("pi-page-stopped")).toBe(false);
  });

  it.each([
    ["stopped", /stopped/i],
    ["reconnecting", /reconnect/i],
  ])(
    "disables the input box when the page is %s, says why, and keeps what was typed",
    async (state, placeholder) => {
      send(snapshot("session-1"));
      type("a draft of the member");
      connection(state);
      await nextFrame();

      expect(textarea().disabled).toBe(true);
      expect(textarea().placeholder).toMatch(placeholder);
      expect(textarea().value).toBe("a draft of the member");
      connection("open");
      await nextFrame();
      expect(textarea().disabled).toBe(false);
      expect(textarea().value).toBe("a draft of the member");
      type("");
    },
  );

  it("keeps the input box disabled when a snapshot of the session draws it again", async () => {
    connection("stopped");
    send(snapshot("session-1"));
    send(lock({}));
    await nextFrame();

    expect(textarea().disabled).toBe(true);
    connection("open");
  });

  it("sends nothing when Enter reaches the box anyway, and leaves the box not sending with the text offered back", async () => {
    send(snapshot("session-1"));
    type("typed before the stop");
    connection("stopped");
    await nextFrame();
    posted.length = 0;

    await pressEnter();

    expect(dispatched()).toEqual([]);
    expect(posted.filter((m) => m.kind !== "surface_focus")).toEqual([]);
    expect(editor().isStreaming).toBe(false);
    expect(view().session.state.isStreaming).toBe(false);
    expect(rejectionBanner()?.textContent).toMatch(/stopped/i);
    restore()!.click();
    await until(() => expect(textarea().value).toBe("typed before the stop"));
    expect(textarea().disabled, "the box stays disabled while the page is stopped").toBe(true);
    connection("open");
    type("");
  });

  it("answers a send that reached the page by another way itself: nothing is sent and the box is not left sending", async () => {
    send(snapshot("session-1"));
    connection("stopped");
    await nextFrame();
    posted.length = 0;

    await view().sendMessage("sent by the keyboard on the send button");
    await nextFrame();

    expect(dispatched()).toEqual([]);
    expect(editor().isStreaming).toBe(false);
    expect(view().session.state.isStreaming).toBe(false);
    connection("open");
  });

  it("makes the controls of the box unreachable, the send button among them, and gives them back", async () => {
    send(snapshot("session-1"));
    type("a draft");
    await nextFrame();
    const controls = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "message-editor .rounded-xl button, message-editor .rounded-xl select",
        ),
      ).filter(
        (el) =>
          !["sdk-simple-mode-btn", "sdk-browser-sessions-btn", "sdk-copy-session-id-btn"].includes(
            el.id,
          ),
      );
    expect(controls().length).toBeGreaterThan(0);

    connection("stopped");
    await nextFrame();
    expect(controls().filter((el) => !el.hasAttribute("inert"))).toEqual([]);
    expect(document.getElementById("sdk-browser-sessions-btn")?.hasAttribute("inert")).toBe(false);

    connection("open");
    await nextFrame();
    expect(controls().filter((el) => el.hasAttribute("inert"))).toEqual([]);
    type("");
  });

  it("sends from the box again after the connection is open, as before", async () => {
    connection("stopped");
    connection("open");
    send(snapshot("session-1"));
    await nextFrame();
    posted.length = 0;

    type("after the page is back");
    await pressEnter();

    expect(dispatched()).toEqual(["after the page is back"]);
  });

  it("takes no dropped file into the box while the connection is closed, and takes it again when it is open", async () => {
    send(lock({}));
    editor().attachments = [];
    const drop = () => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: { files: [new File([new Uint8Array([1])], "tool.bin")], items: [] },
      });
      textarea().closest(".rounded-xl")!.dispatchEvent(event);
    };

    connection("stopped");
    await nextFrame();
    drop();
    await nextFrame();
    expect(editor().attachments).toEqual([]);

    connection("open");
    await nextFrame();
    drop();
    await until(() => expect(editor().attachments).toHaveLength(1));
  });

  it("keeps a viewer's box disabled when the connection comes back, until the lock says writer", async () => {
    send(lock({ role: "viewer", writer: "alice" }));
    connection("stopped");
    connection("open");
    await nextFrame();

    expect(textarea().disabled).toBe(true);
    send(lock({}));
    await nextFrame();
    expect(textarea().disabled).toBe(false);
  });

  it("shows the placeholder of the closed connection over a viewer's, then the viewer's, then the one the box had", async () => {
    send(lock({ role: "viewer", writer: "alice" }));
    connection("stopped");
    await nextFrame();
    expect(textarea().placeholder).toMatch(/stopped/i);

    connection("open");
    await nextFrame();
    expect(textarea().placeholder).toBe("You can only read this chat. See the message above.");

    send(lock({}));
    await nextFrame();
    expect(textarea().placeholder).toBe("Type a message...");
  });
});

describe("what a page whose connection is closed may still send", () => {
  it("is only the link it opens itself, which the host never sees", () => {
    const lockView = new WriteLockView({
      post: () => {},
      chat: () => undefined,
      textarea: () => null,
    });
    (lockView as any).setConnection("stopped");

    expect(lockView.mayPost({ kind: "open_external", url: "https://example.com/" })).toBe(true);
    expect(lockView.mayPost({ kind: "init" })).toBe(false);
    expect(
      lockView.mayPost({ kind: "composer_dispatch", action: { kind: "submit", text: "x" } }),
    ).toBe(false);

    (lockView as any).setConnection("open");
    expect(lockView.mayPost({ kind: "init" })).toBe(true);
  });
});

describe("the names the shim and the webview tell the connection with", () => {
  it("are the same", () => {
    expect(view_.PAGE_CONNECTION_EVENT).toBe(PAGE_CONNECTION_EVENT);
    expect(view_.PAGE_CONNECTION_GLOBAL).toBe(PAGE_CONNECTION_GLOBAL);
  });
});
