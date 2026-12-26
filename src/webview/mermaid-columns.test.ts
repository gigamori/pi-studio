// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMermaidColumnMeter } from "./mermaid-columns.ts";

let blockWidth = 0;

function layOut(): void {
  const message = document.createElement("assistant-message");
  const column = document.createElement("div");
  column.className = "px-4";
  const block = document.createElement("markdown-block");
  Object.defineProperty(block, "clientWidth", { get: () => blockWidth });
  column.appendChild(block);
  message.appendChild(column);
  document.body.appendChild(message);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const width = this.tagName === "CODE" ? 320 : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0 } as DOMRect;
    },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  blockWidth = 0;
});

describe("createMermaidColumnMeter", () => {
  it("counts the cells of one box-drawing character that fit in the body column", () => {
    layOut();
    blockWidth = 408;
    const columns = createMermaidColumnMeter(document, () => {});
    expect(columns()).toBe(51);
  });

  it("does not keep a 0: the next call measures again", () => {
    layOut();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const columns = createMermaidColumnMeter(document, () => {});
    expect(columns()).toBe(0);
    blockWidth = 408;
    expect(columns()).toBe(51);
  });

  it("after a 0, measures again on the next animation frame and re-renders once the column has a width", () => {
    layOut();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const onChange = vi.fn();
    const columns = createMermaidColumnMeter(document, onChange);
    expect(columns()).toBe(0);
    expect(columns()).toBe(0);
    expect(frames, "one frame is requested however often a 0 is returned").toHaveLength(1);
    blockWidth = 408;
    frames.shift()!(0);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(columns()).toBe(51);
  });

  it("requests no re-render when the column is still empty on the next frame", () => {
    layOut();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const onChange = vi.fn();
    const columns = createMermaidColumnMeter(document, onChange);
    expect(columns()).toBe(0);
    frames.shift()!(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});
