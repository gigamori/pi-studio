// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const posted: any[] = [];

const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const block = (id: string) => document.querySelector(`[data-pi-nested-for="${id}"]`);
const rows = (id: string) =>
  [...(block(id)?.querySelectorAll("[data-pi-nested-id]") ?? [])] as HTMLElement[];
const statuses = (id: string) => rows(id).map((el) => el.dataset.status);

const assistant = {
  role: "assistant",
  content: [{ type: "toolCall", id: "call-1", name: "call_tool", arguments: { script: "s" } }],
  stopReason: "toolUse",
  timestamp: 1,
};

beforeAll(async () => {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (msg: unknown) => void posted.push(msg),
    getState: () => undefined,
    setState: () => {},
  });
  (window as any).__PI_SURFACE_ID__ = "surface-1";
  (window as any).__PI_TAB_ID__ = "";
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  send({ kind: "run_start" });
  send({ kind: "chunk_start", message: assistant });
  send({ kind: "chunk_end", message: assistant });
  send({ kind: "tool_begin", callId: "call-1", tool: "call_tool", args: { script: "s" } });
  await until(() => expect(document.querySelector("tool-message")).not.toBeNull());
}, 30_000);

afterAll(() => {
  delete (globalThis as any).acquireVsCodeApi;
});

describe("the page after tool events of nested calls arrive", { timeout: 30_000 }, () => {
  it("shows a row per nested call under the card of the calling tool and keeps equal arguments apart", async () => {
    send({
      kind: "tool_begin",
      callId: "call-1/1",
      tool: "read",
      args: { path: "same.txt" },
      parentToolCallId: "call-1",
    });
    send({
      kind: "tool_begin",
      callId: "call-1/2",
      tool: "read",
      args: { path: "same.txt" },
      parentToolCallId: "call-1",
    });
    await until(() => expect(rows("call-1")).toHaveLength(2));
    expect(document.querySelector("tool-message")!.nextElementSibling).toBe(block("call-1"));
    expect(statuses("call-1")).toEqual(["running", "running"]);

    send({
      kind: "tool_done",
      callId: "call-1/2",
      tool: "read",
      result: {},
      failed: true,
      parentToolCallId: "call-1",
    });
    await until(() => expect(statuses("call-1")).toEqual(["running", "error"]));
  });

  it("offers the diff of a nested write and asks the host for the checkpoint taken before it", async () => {
    send({
      kind: "tool_begin",
      callId: "call-1/3",
      tool: "write",
      args: { path: "out/b.txt", content: "x" },
      parentToolCallId: "call-1",
    });
    await until(() => expect(rows("call-1")).toHaveLength(3));
    expect(block("call-1")!.querySelector("[data-pi-diff-for]")).toBeNull();

    send({ kind: "tool_checkpoint_map", map: { "call-1/3": "cp-3" } });
    await until(() =>
      expect(block("call-1")!.querySelector('[data-pi-diff-for="call-1/3"]')).not.toBeNull(),
    );
    (block("call-1")!.querySelector('[data-pi-diff-for="call-1/3"]') as HTMLButtonElement).click();
    expect(posted).toContainEqual(
      expect.objectContaining({ kind: "checkpoint_show_diff", id: "cp-3", path: "out/b.txt" }),
    );
  });

  it("stops showing calls as running once the calling tool has ended", async () => {
    send({ kind: "tool_done", callId: "call-1", tool: "call_tool", result: {}, failed: false });
    await until(() => expect(statuses("call-1")).toEqual(["ended", "error", "ended"]));
  });
});

describe("the diff button under the card of a model-issued write", { timeout: 30_000 }, () => {
  const write = (id: string) => ({
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id,
        name: "write",
        arguments: { path: `out/${id}.txt`, content: "x" },
      },
    ],
    stopReason: "toolUse",
    timestamp: 3,
  });
  const button = (id: string) =>
    document.querySelector<HTMLElement>(`button[data-pi-diff-for="${id}"]`);

  it("is hidden together with the tool cards in simple mode and shown outside it", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "webview.css"),
      "utf-8",
    );
    document.head.appendChild(style);
    for (const id of ["call-2", "call-3"]) {
      send({ kind: "chunk_start", message: write(id) });
      send({ kind: "chunk_end", message: write(id) });
      send({
        kind: "tool_begin",
        callId: id,
        tool: "write",
        args: { path: `out/${id}.txt`, content: "x" },
      });
    }
    send({ kind: "tool_checkpoint_map", map: { "call-2": "cp-2", "call-3": "cp-3" } });
    await until(() => {
      expect(button("call-2")).not.toBeNull();
      expect(button("call-3")).not.toBeNull();
    });

    const ui = document.querySelector("agent-interface")!;
    expect(
      getComputedStyle(button("call-2")!).display,
      "each button is read once: a computed style is not refreshed when an ancestor's class changes",
    ).not.toBe("none");
    ui.classList.add("simple-mode");
    expect(
      getComputedStyle(button("call-3")!).display,
      "the card is hidden in simple mode, so the button under it is too",
    ).toBe("none");
    ui.classList.remove("simple-mode");
    style.remove();
  });
});
