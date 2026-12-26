// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import "./linked-console-block.ts";
import type { LinkedConsoleBlock } from "./linked-console-block.ts";

function mount(content: string): LinkedConsoleBlock {
  const el = document.createElement("linked-console-block") as LinkedConsoleBlock;
  document.body.appendChild(el);
  el.content = content;
  return el;
}

describe("LinkedConsoleBlock", () => {
  it("renders the console header and preserves plain content with no paths", async () => {
    const el = mount("plain tool output, no paths here");
    await el.updateComplete;
    expect(el.querySelector(".pi-file-link")).toBeNull();
    expect(el.textContent).toContain("plain tool output, no paths here");
    expect(el.querySelector("span.text-xs.text-muted-foreground.font-mono")?.textContent).toBe(
      "console",
    );
    document.body.removeChild(el);
  });

  it("linkifies a detected path inside the pre content", async () => {
    const el = mount("Reading src/webview/renderers.ts:244");
    await el.updateComplete;
    const span = el.querySelector(".pi-file-link");
    expect(span).not.toBeNull();
    expect(span?.getAttribute("data-path")).toBe("src/webview/renderers.ts");
    expect(span?.getAttribute("data-line")).toBe("244");
    expect(el.querySelector("pre")?.textContent).toBe("Reading src/webview/renderers.ts:244");
    document.body.removeChild(el);
  });

  it("re-renders links when content changes (multi-line call+result join)", async () => {
    const el = mount("call: read config.ts");
    await el.updateComplete;
    expect(el.querySelector(".pi-file-link")?.getAttribute("data-path")).toBe("config.ts");

    el.content = "call: read other.py\nresult: ok";
    await el.updateComplete;
    const spans = el.querySelectorAll(".pi-file-link");
    expect(spans).toHaveLength(1);
    expect(spans[0]!.getAttribute("data-path")).toBe("other.py");
    document.body.removeChild(el);
  });

  it("copy button writes the raw (non-linkified) content to the clipboard and shows transient feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const el = mount("read config.ts");
    await el.updateComplete;
    expect(el.querySelector("button span")).toBeNull();

    const button = el.querySelector("button")!;
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(writeText).toHaveBeenCalledWith("read config.ts");
    expect(el.querySelector("button span")?.textContent).toBe("Copied!");
    document.body.removeChild(el);
  });
});

describe("LinkedConsoleBlock's detection option", () => {
  it("links what the broad option detects only when it is given", async () => {
    const broad = mount("wrote out/summary.pdf");
    broad.detect = { broad: true };
    const plain = mount("wrote out/summary.pdf");
    await broad.updateComplete;
    await plain.updateComplete;

    expect(broad.querySelector(".pi-file-link")?.getAttribute("data-path")).toBe("out/summary.pdf");
    expect(plain.querySelector(".pi-file-link")).toBeNull();
    broad.remove();
    plain.remove();
  });
});
