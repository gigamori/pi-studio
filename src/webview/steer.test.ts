// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { SteerUi } from "./steer.ts";
import type { AgentInterface } from "@gigamori/pi-web-ui";

const flushRaf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function setup() {
  const container = document.createElement("div");
  const editor = document.createElement("message-editor");
  const row = document.createElement("div");
  row.className = "px-2 pb-2";
  const left = document.createElement("div");
  left.className = "flex gap-2 items-center";
  const right = document.createElement("div");
  right.className = "flex gap-2";
  const abort = document.createElement("button");
  abort.className = "abort";
  right.appendChild(abort);
  row.append(left, right);
  editor.appendChild(row);
  const textarea = document.createElement("textarea");
  editor.appendChild(textarea);
  container.appendChild(editor);

  const steerFn = vi.fn();
  const followUpFn = vi.fn();
  const ui = {
    querySelector: (sel: string) => container.querySelector(sel),
  } as unknown as AgentInterface;
  const steer = new SteerUi({
    ui,
    bridge: { steer: steerFn, followUp: followUpFn },
    getInputTextarea: () => textarea,
  });
  return { steer, editor, textarea, right, abort, steerFn, followUpFn };
}

const sendBtn = (right: HTMLElement) =>
  Array.from(right.querySelectorAll("button")).find((b) => b.title === "Send (Ctrl+Enter)") as
    | HTMLButtonElement
    | undefined;
const toggleBtn = (right: HTMLElement) =>
  Array.from(right.querySelectorAll("button")).find(
    (b) => b.title === "Toggle steer / follow-up",
  ) as HTMLButtonElement | undefined;

describe("SteerUi.sync", () => {
  it("injects Send + toggle buttons before the abort button on activation", async () => {
    const { steer, right, abort } = setup();
    steer.sync(true);
    await flushRaf();
    const send = sendBtn(right)!;
    const toggle = toggleBtn(right)!;
    expect(send).toBeDefined();
    expect(toggle.textContent).toBe("steer▾");
    const btns = Array.from(right.querySelectorAll("button"));
    expect(btns.indexOf(send)).toBeLessThan(btns.indexOf(abort));
    expect(btns.indexOf(toggle)).toBeLessThan(btns.indexOf(abort));
  });

  it("removes the buttons and restores the placeholder on deactivation", async () => {
    const { steer, right, textarea } = setup();
    steer.sync(true);
    await flushRaf();
    expect(sendBtn(right)).toBeDefined();
    steer.sync(false);
    expect(sendBtn(right)).toBeUndefined();
    expect(toggleBtn(right)).toBeUndefined();
    expect(textarea.placeholder).toBe("Type a message...");
  });

  it("is idempotent when the active state does not change", async () => {
    const { steer, right } = setup();
    steer.sync(true);
    await flushRaf();
    steer.sync(true);
    await flushRaf();
    expect(right.querySelectorAll('button[title="Send (Ctrl+Enter)"]').length).toBe(1);
  });
});

describe("SteerUi.refreshSendDisabled", () => {
  const settled = () => new Promise<void>((r) => setTimeout(r, 0));

  it("enables the Send button for text written without an input event", async () => {
    const { steer, right, textarea } = setup();
    steer.sync(true);
    await flushRaf();
    expect(sendBtn(right)!.disabled).toBe(true);
    textarea.value = "restored text";
    expect(sendBtn(right)!.disabled).toBe(true);
    steer.refreshSendDisabled();
    await settled();
    expect(sendBtn(right)!.disabled).toBe(false);
    expect(sendBtn(right)!.style.opacity).toBe("1");
  });

  it("disables the Send button again when the text is cleared without an input event", async () => {
    const { steer, right, textarea } = setup();
    steer.sync(true);
    await flushRaf();
    textarea.value = "x";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sendBtn(right)!.disabled).toBe(false);
    textarea.value = "";
    steer.refreshSendDisabled();
    await settled();
    expect(sendBtn(right)!.disabled).toBe(true);
  });

  it("reads the textarea only after the editor has rendered", async () => {
    const { steer, editor, right, textarea } = setup();
    let render!: () => void;
    (editor as unknown as { updateComplete: Promise<void> }).updateComplete = new Promise<void>(
      (r) => (render = r),
    );
    steer.sync(true);
    await flushRaf();
    steer.refreshSendDisabled();
    await settled();
    expect(sendBtn(right)!.disabled).toBe(true);
    textarea.value = "rendered later";
    render();
    await settled();
    expect(sendBtn(right)!.disabled).toBe(false);
  });

  it("does nothing while the steer controls are not shown", async () => {
    const { steer, right, textarea } = setup();
    textarea.value = "text";
    steer.refreshSendDisabled();
    await settled();
    expect(sendBtn(right)).toBeUndefined();
  });
});

describe("SteerUi send + mode toggle", () => {
  it("sends via bridge.steer in steer mode and clears the input", async () => {
    const { steer, right, textarea, steerFn, followUpFn } = setup();
    steer.sync(true);
    await flushRaf();
    textarea.value = "go left";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    sendBtn(right)!.click();
    expect(steerFn).toHaveBeenCalledWith("go left");
    expect(followUpFn).not.toHaveBeenCalled();
    expect(textarea.value).toBe("");
  });

  it("toggles to follow-up mode and routes send via bridge.followUp", async () => {
    const { steer, right, textarea, steerFn, followUpFn } = setup();
    steer.sync(true);
    await flushRaf();
    toggleBtn(right)!.click();
    expect(toggleBtn(right)!.textContent).toBe("follow-up▾");
    textarea.value = "queue this";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    sendBtn(right)!.click();
    expect(followUpFn).toHaveBeenCalledWith("queue this");
    expect(steerFn).not.toHaveBeenCalled();
  });

  it("sends on Ctrl+Enter when the input has text", async () => {
    const { steer, textarea, steerFn } = setup();
    steer.sync(true);
    await flushRaf();
    textarea.value = "via keyboard";
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(steerFn).toHaveBeenCalledWith("via keyboard");
  });
});
