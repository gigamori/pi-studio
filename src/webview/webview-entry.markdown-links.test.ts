// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const posted: any[] = [];
let revision = 0;

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const view = () => document.querySelector("agent-interface") as HTMLElement;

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

async function block(parent: HTMLElement, markdown: string): Promise<HTMLElement> {
  const el = document.createElement("markdown-block") as HTMLElement & {
    content?: string;
    updateComplete: Promise<boolean>;
  };
  el.content = markdown;
  parent.appendChild(el);
  await el.updateComplete;
  return el;
}

function click(el: Element, type = "click", button = 0): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
  el.dispatchEvent(event);
  return event;
}

const opened = () => posted.filter((m) => m.kind === "open_file");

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
  (window as any).happyDOM.settings.navigation.disableChildPageNavigation = true;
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

afterEach(() => {
  document.querySelectorAll("[data-test-block]").forEach((el) => el.remove());
});

async function inTranscript(markdown: string): Promise<HTMLElement> {
  const el = await block(view(), markdown);
  el.setAttribute("data-test-block", "");
  return el;
}

describe("a click on a Markdown link of the transcript", () => {
  it("asks the host to open the file, at its line, and keeps the browser from following the link", async () => {
    const el = await inTranscript("[a](src/%E6%97%A5.ts#L12C3)");

    const event = click(el.querySelector("a")!);

    expect(opened()).toEqual([
      expect.objectContaining({ kind: "open_file", path: "src/日.ts", line: 12, col: 3 }),
    ]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("keeps the click from reaching the webview's own link handler (a listener on window)", async () => {
    const el = await inTranscript("[a](src/a.ts)");
    const reached = vi.fn();
    window.addEventListener("click", reached);

    click(el.querySelector("a")!);

    window.removeEventListener("click", reached);
    expect(reached).not.toHaveBeenCalled();
  });

  it("opens the file for a click on the code inside the link", async () => {
    const el = await inTranscript("[`a`](./src/a.ts:7)");

    click(el.querySelector("code")!);

    expect(opened()).toEqual([
      expect.objectContaining({ kind: "open_file", path: "./src/a.ts", line: 7 }),
    ]);
  });

  it("leaves a link to another place to the host", async () => {
    const el = await inTranscript("[web](https://example.com/a)");

    const event = click(el.querySelector("a")!);

    expect(opened()).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("does nothing for a link inside the page, and keeps the browser from following it", async () => {
    const el = await inTranscript("[top](#usage)");

    const event = click(el.querySelector("a")!);

    expect(opened()).toEqual([]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not touch the link of a block outside the transcript (an overlay)", async () => {
    const el = await block(document.body, "[a](src/a.ts)");
    el.setAttribute("data-test-block", "");

    const event = click(el.querySelector("a")!);

    expect(opened()).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("keeps a middle click from opening a file link's tab, and leaves other links alone", async () => {
    const el = await inTranscript("[a](src/a.ts) [web](https://example.com/a) [top](#x)");
    const [file, web, top] = Array.from(el.querySelectorAll("a"));

    expect(click(file!, "auxclick", 1).defaultPrevented).toBe(true);
    expect(click(top!, "auxclick", 1).defaultPrevented).toBe(true);
    expect(click(web!, "auxclick", 1).defaultPrevented).toBe(false);
    expect(opened()).toEqual([]);
  });
});
