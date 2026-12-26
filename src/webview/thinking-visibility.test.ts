// @vitest-environment happy-dom
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@gigamori/pi-web-ui";
import {
  HIDE_THINKING_CLASS,
  applyThinkingVisibility,
  isThinkingHidden,
  readHideThinking,
} from "./thinking-visibility.ts";
import { makeTurnCopyBtn } from "./webview-entry.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const entrySource = fs.readFileSync(path.join(here, "webview-entry.ts"), "utf-8");
const cssSource = fs.readFileSync(path.join(here, "webview.css"), "utf-8");

afterEach(() => {
  document.body.classList.remove(HIDE_THINKING_CLASS);
  document.body.innerHTML = "";
});

describe("readHideThinking", () => {
  it("hides for an explicit true only: false, a missing field and non-boolean values show thinking", () => {
    expect(readHideThinking({ hideThinkingBlock: true })).toBe(true);
    expect(readHideThinking({ hideThinkingBlock: false })).toBe(false);
    expect(readHideThinking({})).toBe(false);
    expect(readHideThinking({ hideThinkingBlock: "true" })).toBe(false);
    expect(readHideThinking({ hideThinkingBlock: 1 })).toBe(false);
    expect(readHideThinking({ hideThinkingBlock: null })).toBe(false);
  });
});

describe("applyThinkingVisibility", () => {
  it("puts the class on the element for true, takes it off for false, and treats a missing element as not hidden", () => {
    applyThinkingVisibility(document.body, true);
    expect(document.body.classList.contains(HIDE_THINKING_CLASS)).toBe(true);
    expect(isThinkingHidden(document.body)).toBe(true);
    applyThinkingVisibility(document.body, true);
    expect(
      document.body.className.split(/\s+/).filter((c) => c === HIDE_THINKING_CLASS),
    ).toHaveLength(1);
    applyThinkingVisibility(document.body, false);
    expect(isThinkingHidden(document.body)).toBe(false);
    expect(isThinkingHidden(null)).toBe(false);
    expect(isThinkingHidden(undefined)).toBe(false);
  });
});

describe("what hides a <thinking-block>", () => {
  it("the component sets an inline display: block when it connects, so the stylesheet rule on the class the code sets needs !important", () => {
    const block = document.createElement("thinking-block");
    document.body.appendChild(block);
    expect(block.style.display).toBe("block");
    const rule = new RegExp(
      `\\.${HIDE_THINKING_CLASS}\\s+thinking-block\\s*\\{[^}]*display:\\s*none\\s*!important`,
    );
    expect(cssSource).toMatch(rule);
  });

  it("the ui_config handler applies the flag it reads from the message to <body>", () => {
    const start = entrySource.indexOf('bus.register("ui_config"');
    expect(start, "the handler must exist").toBeGreaterThan(-1);
    const end = entrySource.indexOf("bus.register(", start + 1);
    const handler = entrySource.slice(start, end);
    expect(handler).toContain("applyThinkingVisibility(document.body, readHideThinking(msg");
  });
});

describe("copying a turn keeps hidden thinking", () => {
  function makeAssistantMsg(thinking: string, answer: string): HTMLElement {
    const el = document.createElement("assistant-message");
    (el as any).message = { role: "assistant", content: [] };
    const container = document.createElement("div");
    container.className = "flex flex-col gap-3";
    const block = document.createElement("thinking-block") as any;
    block.content = thinking;
    const mb = document.createElement("markdown-block") as any;
    mb.content = answer;
    container.append(block, mb);
    el.appendChild(container);
    return el;
  }

  it("copies the thinking text while the body class hides thinking", () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    applyThinkingVisibility(document.body, true);
    expect(isThinkingHidden(document.body), "thinking must be hidden for this case").toBe(true);
    const msg = makeAssistantMsg("private reasoning", "the answer");
    document.body.appendChild(msg);
    const btn = makeTurnCopyBtn(msg);
    msg.appendChild(btn);
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]![0] as string;
    expect(copied).toContain("private reasoning");
    expect(copied).toContain("the answer");
    writeText.mockRestore();
  });
});
