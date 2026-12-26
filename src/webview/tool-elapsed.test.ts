// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./tool-elapsed.ts";
import { formatDuration, type ToolElapsed } from "./tool-elapsed.ts";

describe("formatDuration", () => {
  it.each([
    [0, "0.0s"],
    [6142, "6.1s"],
    [59999, "60.0s"],
    [60000, "1m 0s"],
    [61000, "1m 1s"],
    [3599000, "59m 59s"],
    [3661000, "1h 1m 1s"],
  ])("writes %i ms as %s", (ms, written) => {
    expect(formatDuration(ms)).toBe(written);
  });
});

describe("<tool-elapsed>", () => {
  const mount = (startedAt: number): ToolElapsed => {
    const el = document.createElement("tool-elapsed") as ToolElapsed;
    el.startedAt = startedAt;
    document.body.append(el);
    return el;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("writes the time since the start as soon as it is attached", () => {
    const el = mount(97_000);

    expect(el.textContent).toBe("Elapsed 3.0s");
  });

  it("redraws every second", () => {
    const el = mount(100_000);

    vi.advanceTimersByTime(1000);
    expect(el.textContent).toBe("Elapsed 1.0s");
    vi.advanceTimersByTime(64_000);
    expect(el.textContent).toBe("Elapsed 1m 5s");
  });

  it("redraws at once when the start changes", () => {
    const el = mount(100_000);

    el.startedAt = 90_000;

    expect(el.textContent).toBe("Elapsed 10.0s");
  });

  it("never writes a negative time", () => {
    const el = mount(105_000);

    expect(el.textContent).toBe("Elapsed 0.0s");
  });

  it("stops its timer when it is detached", () => {
    const el = mount(100_000);
    expect(vi.getTimerCount()).toBe(1);

    el.remove();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs one timer after it is attached again", () => {
    const el = mount(100_000);
    el.remove();

    document.body.append(el);
    document.body.append(el);

    expect(vi.getTimerCount()).toBe(1);
  });

  it("marks itself as a timer for assistive technology", () => {
    expect(mount(100_000).getAttribute("role")).toBe("timer");
  });
});
