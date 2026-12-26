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
const snapshot = (sessionId: string) => ({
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
    },
  },
});

const MB = 1024 * 1024;
const editor = () => document.querySelector("message-editor") as any;
const frame = () => document.querySelector("message-editor .rounded-xl") as HTMLElement;
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const alertBox = () => document.querySelector<HTMLElement>("message-editor [role=alert]");
const errors = () =>
  Array.from(document.querySelectorAll("message-editor [role=alert] li"), (li) => li.textContent);
const attached = () => editor().attachments.map((a: { fileName: string }) => a.fileName);
const settled = () => until(() => expect(editor().processingFiles).toBe(false));

const textFile = (name: string) => new File([`hello ${name}`], name, { type: "text/plain" });
const bigFile = (name: string, type: string) => {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: 21 * MB });
  return file;
};
const brokenPdf = () =>
  new File([new TextEncoder().encode("%PDF-1.7\nthis is not a pdf body\n%%EOF")], "broken.pdf", {
    type: "application/pdf",
  });
const slowFailure = (name: string, ms: number) => {
  const file = new File(["x"], name, { type: "text/plain" });
  Object.defineProperty(file, "arrayBuffer", {
    value: () =>
      new Promise((_, reject) => setTimeout(() => reject(new Error("slow failure")), ms)),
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
const elevenFiles = () => Array.from({ length: 11 }, (_, i) => textFile(`f${i + 1}.txt`));

const alertSpy = vi.fn();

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
    { kind: "history", data: [], entryIds: [] },
    {
      kind: "tabs",
      tabs: [
        { tabId: "tab-A", sessionId: "session-A", sessionPath: "", name: "A" },
        { tabId: "tab-B", sessionId: "session-B", sessionPath: "", name: "B" },
      ],
      activeTabId: "tab-A",
    },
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
  alertSpy.mockClear();
  (window as any).alert = alertSpy;
  hostSays(snapshot("session-A"));
  editor().attachments = [];
  editor().attachmentErrors = [];
  await nextFrame();
});

afterEach(() => {
  delete (window as any).alert;
});

describe("an attachment the input box refuses", () => {
  it("says so inside the box and does not call window.alert, for a drop of eleven files", async () => {
    drop(elevenFiles());
    await settled();
    await nextFrame();

    expect(errors()).toEqual(["Maximum 10 files allowed"]);
    expect(alertBox()?.closest(".rounded-xl")).toBe(frame());
    expect(attached()).toEqual([]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["a drop", drop],
    ["the file picker", choose],
  ])("says which file is over the size limit, for %s", async (_name, action) => {
    action([bigFile("big.bin", "application/octet-stream")]);
    await settled();
    await nextFrame();

    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);
    expect(attached()).toEqual([]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["a drop", drop],
    ["the file picker", choose],
  ])("says why a file could not be read, for %s", async (_name, action) => {
    action([brokenPdf()]);
    await settled();
    await nextFrame();

    expect(errors()).toHaveLength(1);
    expect(errors()[0]).toMatch(/^Failed to process broken\.pdf: /);
    expect(attached()).toEqual([]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("keeps the files it can read and names the one it refused, in one drop", async () => {
    drop([textFile("ok.txt"), bigFile("big.bin", "application/octet-stream")]);
    await settled();
    await nextFrame();

    expect(attached()).toEqual(["ok.txt"]);
    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);
  });

  it("refuses eleven pasted images and an image over the size limit", async () => {
    paste(Array.from({ length: 11 }, (_, i) => bigFile(`p${i}.png`, "image/png")));
    await settled();
    await nextFrame();
    expect(errors()).toEqual(["Maximum 10 files allowed"]);

    paste([bigFile("big.png", "image/png")]);
    await settled();
    await nextFrame();
    expect(errors()).toEqual(["Image exceeds maximum size of 20MB"]);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe("when the reasons go away", () => {
  const refuse = async () => {
    drop([bigFile("big.bin", "application/octet-stream")]);
    await settled();
    await nextFrame();
    expect(errors()).toHaveLength(1);
  };

  it("replaces them at the next attachment action", async () => {
    await refuse();

    drop([textFile("ok.txt")]);
    await settled();
    await nextFrame();

    expect(errors()).toEqual([]);
    expect(alertBox()).toBeNull();
    expect(attached()).toEqual(["ok.txt"]);
  });

  it("keeps them for a paste of text and for a drop that carries no file", async () => {
    await refuse();

    paste([]);
    drop([]);
    await nextFrame();

    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);
  });

  it("drops them with the dismiss button", async () => {
    await refuse();

    alertBox()!.querySelector("button")!.click();
    await nextFrame();

    expect(errors()).toEqual([]);
    expect(alertBox()).toBeNull();
  });

  it("keeps them when a message is sent", async () => {
    await refuse();
    textarea().value = "hello";
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
    posted.length = 0;

    textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await nextFrame();
    hostSays(snapshot("session-A"));
    await nextFrame();

    expect(posted.some((m) => m.kind === "composer_dispatch")).toBe(true);
    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);
  });

  it("keeps them for another snapshot of the same session", async () => {
    await refuse();

    hostSays(snapshot("session-A"));
    await nextFrame();

    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);
  });

  it("drops them when the box shows another session, and does not bring them back", async () => {
    await refuse();

    hostSays(snapshot("session-B"));
    await nextFrame();
    expect(errors()).toEqual([]);

    hostSays(snapshot("session-A"));
    await nextFrame();
    expect(errors()).toEqual([]);
  });

  it("does not show, in another session, the reason of a file that was still being read", async () => {
    drop([slowFailure("slow.txt", 80)]);
    await nextFrame();
    expect(editor().processingFiles).toBe(true);

    hostSays(snapshot("session-B"));
    await sleep(150);
    await settled();
    await nextFrame();

    expect(errors()).toEqual([]);
  });
});

describe("two attachment actions that overlap", () => {
  it("keeps the reasons of both, whichever finishes first", async () => {
    drop([slowFailure("slow.txt", 80)]);
    drop([bigFile("big.bin", "application/octet-stream")]);
    await nextFrame();
    expect(errors()).toEqual(["big.bin exceeds maximum size of 20MB"]);

    await sleep(150);
    await settled();
    await nextFrame();

    expect(errors()).toHaveLength(2);
    expect(errors()).toContain("big.bin exceeds maximum size of 20MB");
    expect(errors().some((text) => text?.startsWith("Failed to process slow.txt: "))).toBe(true);
  });
});
