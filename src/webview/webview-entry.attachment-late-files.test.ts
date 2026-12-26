// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const posted: any[] = [];
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

let revision = 0;
const snapshotWith = (sessionId: string, composerExtra: Record<string, unknown> = {}) => ({
  kind: "snapshot",
  data: {
    model: { provider: "fixture", id: "fixture" },
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    sessionId,
    messageCount: 0,
    composer: {
      bindingRevision: ++revision,
      project: { sessionId, resolvedProject: "", stateStatus: "known", revision: ++revision },
      ...composerExtra,
    },
  },
});
const snapshot = (sessionId: string) => snapshotWith(sessionId);
const history = () => ({ kind: "history", data: [], entryIds: [] });
const transition = (from: string, to: string, reason = "owner-change") => ({
  kind: "composer_transition",
  fromSessionId: from,
  toSessionId: to,
  bindingRevision: ++revision,
  reason,
});
const NAMED_TABS = ["session-A", "session-B", "session-C"];
const tabsWith = (
  ids: string[],
  shownId: string,
  transfers: { fromSessionId: string; toSessionId: string }[] = [],
) => ({
  kind: "tabs",
  tabs: [...NAMED_TABS, ...ids]
    .filter((id, i, all) => all.indexOf(id) === i)
    .map((id) => ({
      tabId: `tab-${id.replace("session-", "")}`,
      sessionId: id,
      sessionPath: "",
      name: id,
    })),
  activeTabId: `tab-${shownId.replace("session-", "")}`,
  composerTransfers: transfers.map((t) => ({ ...t, revision: ++revision })),
});

const NOTICE =
  "Not attached: the chat changed sessions while a file was being attached. Attach it again.";
const view = () => document.querySelector("agent-interface") as any;
const editor = () => document.querySelector("message-editor") as any;
const frame = () => document.querySelector("message-editor .rounded-xl") as HTMLElement;
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const attached = () => editor().attachments.map((a: { fileName: string }) => a.fileName);
const tiles = () => document.querySelectorAll("message-editor attachment-tile").length;
const notices = () =>
  view().session.state.messages.filter(
    (m: { customType?: string; content?: unknown }) =>
      m.customType === "notice" && m.content === NOTICE,
  );
const settled = () => until(() => expect(editor().processingFiles).toBe(false));

const textFile = (name: string) => new File([`hello ${name}`], name, { type: "text/plain" });
const imageFile = (name: string) => new File(["png"], name, { type: "image/png" });
const slowFile = (name: string, type: string, ms: number) => {
  const file = new File(["hello"], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: () =>
      new Promise((resolve) =>
        setTimeout(() => resolve(new TextEncoder().encode("hello").buffer), ms),
      ),
  });
  return file;
};

function transfer(files: File[]): DataTransfer {
  const data = new DataTransfer();
  for (const file of files) data.items.add(file);
  return data;
}
function eventWith(type: string, key: "dataTransfer" | "clipboardData", files: File[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, key, { value: transfer(files) });
  return event;
}
function drop(files: File[]): void {
  frame().dispatchEvent(eventWith("drop", "dataTransfer", files));
}
function paste(files: File[]): void {
  textarea().dispatchEvent(eventWith("paste", "clipboardData", files));
}
function choose(files: File[]): void {
  const input = document.querySelector<HTMLInputElement>("message-editor input[type=file]")!;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

let shown = "session-A";
function switchTo(id: string, order: "tab" | "host"): void {
  const from = shown;
  shown = id;
  const steps =
    order === "tab"
      ? [transition(from, id), history(), snapshot(id)]
      : [transition(from, id), snapshot(id), history()];
  for (const step of steps) hostSays(step);
}

beforeAll(async () => {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  });
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-A";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  await until(() => expect(textarea()).not.toBeNull());
  for (const message of [
    { kind: "session_up" },
    snapshot("session-A"),
    history(),
    tabsWith([], "session-A"),
    { kind: "ui_config", enableRoleMode: false, enableTaskflow: false, mermaid: {}, modes: [] },
  ]) {
    hostSays(message);
  }
  await nextFrame();
}, 30_000);

afterAll(() => {
  delete (globalThis as any).acquireVsCodeApi;
});

beforeEach(async () => {
  hostSays(snapshot("session-A"));
  hostSays(history());
  shown = "session-A";
  editor().attachments = [];
  editor().attachmentErrors = [];
  await nextFrame();
});

afterEach(async () => {
  await sleep(350);
  await settled();
  editor().attachments = [];
  hostSays(snapshot(shown));
  await nextFrame();
});

describe("a file still being read when the chat shows another session", () => {
  it.each([
    ["a drop", drop, "slow.txt", "text/plain"],
    ["the file picker", choose, "slow.txt", "text/plain"],
    ["a paste", paste, "slow.png", "image/png"],
  ])("is attached to no session, for %s", async (_name, action, name, type) => {
    action([slowFile(name, type, 150)]);
    expect(editor().processingFiles).toBe(true);

    switchTo("session-B", "tab");
    await nextFrame();
    expect(
      editor().processingFiles,
      "the other session is not shown as busy with a read it did not start",
    ).toBe(false);

    await sleep(250);
    await nextFrame();
    expect(attached(), "the file is not in the session switched to").toEqual([]);
    expect(tiles()).toBe(0);

    switchTo("session-A", "tab");
    await nextFrame();
    expect(attached(), "the file is not in the session it was dropped on").toEqual([]);
  });

  it.each([
    ["tab order", "tab"],
    ["host order", "host"],
  ] as const)("is reported by one notice that names no file, in %s", async (_name, order) => {
    drop([slowFile("slow.txt", "text/plain", 150)]);

    switchTo("session-B", order);
    await sleep(250);
    await nextFrame();

    expect(notices()).toHaveLength(1);
    const localNotices = view().session.state.messages.filter(
      (m: { customType?: string }) => m.customType === "notice",
    );
    expect(
      localNotices.every((m: { content?: unknown }) => !String(m.content).includes("slow")),
      "no local notice names the file, whatever its text",
    ).toBe(true);
    switchTo("session-A", order);
  });

  it("is dropped and reported when the read ends between the transition and the snapshot", async () => {
    drop([slowFile("late.txt", "text/plain", 30)]);
    hostSays(transition("session-A", "session-B"));
    shown = "session-B";
    await sleep(100);
    expect(attached(), "nothing is added while the chat is between sessions").toEqual([]);

    hostSays(history());
    hostSays(snapshot("session-B"));
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    switchTo("session-A", "tab");
  });

  it("is reported once for a run of switches before the last session is shown", async () => {
    drop([slowFile("slow.txt", "text/plain", 150)]);
    hostSays(transition("session-A", "session-B"));
    hostSays(transition("session-B", "session-C"));
    shown = "session-C";
    hostSays(history());
    hostSays(snapshot("session-C"));
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    switchTo("session-A", "tab");
  });

  it("does not stop a later read that was started in the session switched to", async () => {
    drop([slowFile("one.txt", "text/plain", 100)]);
    switchTo("session-B", "tab");
    drop([slowFile("two.txt", "text/plain", 300)]);

    await sleep(150);
    expect(editor().processingFiles, "the second read is still running").toBe(true);
    expect(attached()).toEqual([]);

    await settled();
    await nextFrame();
    expect(attached()).toEqual(["two.txt"]);
    editor().attachments = [];
    switchTo("session-A", "tab");
  });
});

describe("an attachment action that starts while the chat is between sessions", () => {
  it.each([
    ["a drop", drop, textFile("late.txt"), false],
    ["the file picker", choose, textFile("late.txt"), true],
    ["a paste", paste, imageFile("late.png"), false],
  ] as const)("is refused and reported, for %s", async (_name, action, file, isPicker) => {
    hostSays(transition("session-A", "session-B"));
    shown = "session-B";

    action([file]);
    expect(editor().processingFiles, "the action never starts, so nothing waits for a read").toBe(
      false,
    );
    await sleep(50);
    expect(attached()).toEqual([]);

    hostSays(history());
    hostSays(snapshot("session-B"));
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    if (isPicker) {
      expect(
        document.querySelector<HTMLInputElement>("message-editor input[type=file]")!.value,
      ).toBe("");
    }
    switchTo("session-A", "tab");
  });
});

describe("what leaves a file that is still being read alone", () => {
  const sameSession: [string, () => void][] = [
    ["another snapshot of the shown session", () => hostSays(snapshot("session-A"))],
    [
      "a project list of the shown session",
      () =>
        hostSays({
          kind: "project_list",
          projects: ["aa", "bb"],
          sessionId: "session-A",
          resolvedProject: "",
          stateStatus: "known",
          revision: ++revision,
        }),
    ],
    ["injected text", () => hostSays({ kind: "inject_text", text: "hello" })],
    [
      "an assignment of the attachment list",
      () => (editor().attachments = [...editor().attachments]),
    ],
  ];

  it.each(sameSession)("%s", async (_name, act) => {
    drop([slowFile("slow.txt", "text/plain", 150)]);
    act();
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual(["slow.txt"]);
    expect(notices()).toHaveLength(0);
  });

  it("a switch with nothing being read", async () => {
    drop([textFile("ok.txt")]);
    await settled();
    switchTo("session-B", "tab");
    await nextFrame();
    expect(notices()).toHaveLength(0);

    switchTo("session-A", "tab");
    await nextFrame();
    expect(notices()).toHaveLength(0);
    expect(attached(), "the file that was read in time stays in its own session").toEqual([
      "ok.txt",
    ]);
  });
});

describe("a regeneration into a new session id", () => {
  it("keeps a file still being read for the session that takes the draft over", async () => {
    drop([slowFile("slow.txt", "text/plain", 150)]);
    hostSays(transition("session-A", "session-Ra", "regenerate"));
    shown = "session-Ra";
    hostSays(history());
    hostSays(
      snapshotWith("session-Ra", { transferFrom: "session-A", transferRevision: ++revision }),
    );
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual(["slow.txt"]);
    expect(notices()).toHaveLength(0);
    switchTo("session-A", "tab");
  });

  it("drops it when an ordinary switch follows before the snapshot of the new session", async () => {
    drop([slowFile("slow.txt", "text/plain", 150)]);
    hostSays(transition("session-A", "session-Rb", "regenerate"));
    hostSays(transition("session-Rb", "session-C"));
    shown = "session-C";
    hostSays(history());
    hostSays(snapshot("session-C"));
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    switchTo("session-A", "tab");
  });

  it("drops it when the chat later switches into the new session from another one", async () => {
    hostSays(transition("session-A", "session-Rc", "regenerate"));
    shown = "session-Rc";
    hostSays(history());
    hostSays(
      snapshotWith("session-Rc", { transferFrom: "session-A", transferRevision: ++revision }),
    );
    hostSays(
      tabsWith(["session-Rc"], "session-Rc", [
        { fromSessionId: "session-A", toSessionId: "session-Rc" },
      ]),
    );
    switchTo("session-C", "tab");
    await nextFrame();

    drop([slowFile("slow.txt", "text/plain", 150)]);
    hostSays(transition("session-C", "session-Rc"));
    shown = "session-Rc";
    hostSays(history());
    hostSays(snapshotWith("session-Rc", { transferFrom: "session-A", transferRevision: revision }));
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    switchTo("session-A", "tab");
  });

  it("drops it when the new session was made while another one was shown, and keeps the draft hand-over", async () => {
    switchTo("session-B", "tab");
    textarea().value = "draft-b";
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
    await nextFrame();
    switchTo("session-A", "tab");
    hostSays(
      tabsWith(["session-Rd"], "session-A", [
        { fromSessionId: "session-B", toSessionId: "session-Rd" },
      ]),
    );

    drop([slowFile("slow.txt", "text/plain", 150)]);
    hostSays(transition("session-A", "session-Rd"));
    shown = "session-Rd";
    hostSays(history());
    hostSays(snapshotWith("session-Rd", { transferFrom: "session-B", transferRevision: revision }));
    await sleep(250);
    await nextFrame();

    expect(attached()).toEqual([]);
    expect(notices()).toHaveLength(1);
    expect(textarea().value, "the draft of the session it came from is handed over").toBe(
      "draft-b",
    );
    textarea().value = "";
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
    switchTo("session-A", "tab");
  });
});
