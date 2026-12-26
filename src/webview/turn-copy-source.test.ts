// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@gigamori/pi-web-ui";
import { setMarkdownTransformer } from "@gigamori/pi-web-ui";
import { makeTurnCopyBtn } from "./webview-entry.ts";

const SOURCE = "Here:\n\n```mermaid\ngraph TD\n  A --> B\n```";
const THINKING = "I will draw\n```mermaid\ngraph LR\n  X --> Y\n```";

afterEach(() => {
  setMarkdownTransformer(undefined);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function renderAssistant(content: unknown[]): Promise<HTMLElement> {
  const el = document.createElement("assistant-message") as any;
  el.message = {
    role: "assistant",
    content,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  };
  el.isStreaming = false;
  document.body.appendChild(el);
  await el.updateComplete;
  const thinkingBlock = el.querySelector("thinking-block") as any;
  if (thinkingBlock) {
    thinkingBlock.isExpanded = true;
    await thinkingBlock.updateComplete;
  }
  for (const mb of Array.from(el.querySelectorAll("markdown-block")) as any[]) {
    await mb.updateComplete;
  }
  return el;
}

function copyTurn(el: HTMLElement): string {
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const btn = makeTurnCopyBtn(el);
  el.appendChild(btn);
  btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(writeText).toHaveBeenCalledTimes(1);
  return writeText.mock.calls[0]![0] as string;
}

describe("copying a turn while a markdown transformer rewrites the rendered text", () => {
  it("copies the message text, not what the transformer rendered", async () => {
    setMarkdownTransformer((markdown) => markdown.replace(/```mermaid[\s\S]*?```/g, "`DRAWN`"));
    const el = await renderAssistant([
      { type: "text", text: SOURCE },
      { type: "text", text: "   " },
      { type: "text", text: "second part" },
    ]);
    const rendered = Array.from(el.querySelectorAll("markdown-block")).map(
      (mb) => (mb as any).content as string,
    );
    expect(rendered[0], "the transformer must have rewritten the rendered text").toContain("DRAWN");

    const copied = copyTurn(el);
    expect(copied).toContain(SOURCE);
    expect(copied).toContain("second part");
    expect(copied).not.toContain("DRAWN");
    expect(copied.indexOf(SOURCE)).toBeLessThan(copied.indexOf("second part"));
  });

  it("copies the thinking text as written while expanded thinking is rewritten", async () => {
    setMarkdownTransformer((markdown) => markdown.replace(/```mermaid[\s\S]*?```/g, "`DRAWN`"));
    const el = await renderAssistant([
      { type: "thinking", thinking: THINKING },
      { type: "text", text: "answer" },
    ]);
    const shown = el.querySelector("thinking-block markdown-block") as any;
    expect(shown?.content, "expanded thinking must be rewritten for this case").toContain("DRAWN");

    const copied = copyTurn(el);
    expect(copied).toContain(THINKING.trim());
    expect(copied).toContain("answer");
    expect(copied).not.toContain("DRAWN");
  });
});

describe("copying a turn while link targets are shown", () => {
  it("copies the Markdown as written, without the shown targets", async () => {
    const el = await renderAssistant([{ type: "text", text: "See [doc](docs/a.md)." }]);
    const anchor = el.querySelector("markdown-block a")!;
    const span = document.createElement("span");
    span.className = "pi-link-target";
    span.textContent = " (docs/a.md)";
    anchor.after(span);
    expect(el.textContent, "the shown target must be on screen for this case").toContain(
      " (docs/a.md)",
    );

    const copied = copyTurn(el);
    expect(copied).toContain("See [doc](docs/a.md).");
    expect(copied).not.toContain(" (docs/a.md)");
  });
});
