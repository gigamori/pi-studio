// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { html, render } from "lit";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { getMessageRenderer, getToolRenderer, registerToolRenderer } from "@gigamori/pi-web-ui";
import {
  cacheToolPreRendered,
  clearToolCaches,
  ensurePreRenderedFallback,
  pruneToolCaches,
  registerRenderers,
  setDisplayedSession,
  consumeDisplayedSessionChanged,
  setFileLinkSettings,
} from "./renderers.ts";

const TOOL = "w3probe";
ensurePreRenderedFallback(TOOL);
const renderer = getToolRenderer(TOOL)!;

function pendingHasConsoleBlock(args: unknown): boolean {
  const out = renderer.render(TOOL, args as any, undefined, false) as any;
  const strings = (out.content?.strings as readonly string[] | undefined) ?? [];
  return strings.join("").includes("console-block");
}

function begin(callId: string, args: unknown) {
  cacheToolPreRendered({ kind: "tool_begin", callId, tool: TOOL, args, preRenderedCall: ["LINE"] });
}

beforeEach(() => {
  clearToolCaches();
  setDisplayedSession("");
});

describe("D-1 (M-5): consumeDisplayedSessionChanged single-consumer flag", () => {
  it("drains any leftover flag first, then is false when setDisplayedSession is called with the same value again (no real change)", () => {
    consumeDisplayedSessionChanged();
    setDisplayedSession("");
    expect(consumeDisplayedSessionChanged()).toBe(false);
  });

  it("drains any leftover flag first, then is true exactly once after setDisplayedSession changes the value (read-and-reset)", () => {
    consumeDisplayedSessionChanged();
    setDisplayedSession("s1");
    expect(consumeDisplayedSessionChanged()).toBe(true);
    expect(consumeDisplayedSessionChanged()).toBe(false);
  });

  it("drains the initial change, then does not flag a second setDisplayedSession call with the same session id", () => {
    consumeDisplayedSessionChanged();
    setDisplayedSession("s1");
    consumeDisplayedSessionChanged();
    setDisplayedSession("s1");
    expect(consumeDisplayedSessionChanged()).toBe(false);
  });
});

describe("W3 pruneToolCaches (owner attribution)", () => {
  it("keeps callIds whose owner session is still live and drops the rest", () => {
    setDisplayedSession("s1");
    begin("c1", { path: "one" });
    setDisplayedSession("s2");
    begin("c2", { path: "two" });

    expect(pendingHasConsoleBlock({ path: "one" })).toBe(true);
    expect(pendingHasConsoleBlock({ path: "two" })).toBe(true);

    pruneToolCaches(["sX"]);
    expect(pendingHasConsoleBlock({ path: "one" })).toBe(false);
    expect(pendingHasConsoleBlock({ path: "two" })).toBe(true);
  });

  it("never prunes the currently-displayed session (M2 defence)", () => {
    setDisplayedSession("s1");
    begin("c1", { path: "one" });
    pruneToolCaches([]);
    expect(pendingHasConsoleBlock({ path: "one" })).toBe(true);
  });

  it("never prunes an entry with an unknown owner (owner=undefined window)", () => {
    begin("c1", { path: "one" });
    pruneToolCaches(["only-this"]);
    expect(pendingHasConsoleBlock({ path: "one" })).toBe(true);
  });

  it("prunes the mapping of a pre-render-less tool_begin via its owner", () => {
    setDisplayedSession("s1");
    cacheToolPreRendered({ kind: "tool_begin", callId: "c1", tool: TOOL, args: { path: "one" } });
    setDisplayedSession("s2");
    pruneToolCaches(["sX"]);
    begin("c1", { path: "one" });
    expect(pendingHasConsoleBlock({ path: "one" })).toBe(true);
  });
});

describe("bash tool card duration", () => {
  const finished = (extra: Record<string, unknown> = {}) => ({
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "hi" }],
    isError: false,
    timestamp: 1,
    ...extra,
  });

  const cardText = (result: unknown, streaming = false): string => {
    const host = document.createElement("div");
    document.body.append(host);
    try {
      const card = getToolRenderer("bash")!.render(
        "bash",
        { command: "echo hi" } as never,
        result as never,
        streaming,
      );
      render(card.content, host);
      return host.textContent ?? "";
    } finally {
      render(html``, host);
      host.remove();
    }
  };

  beforeEach(() => {
    registerRenderers();
  });

  it("shows how long a finished command took", () => {
    expect(cardText(finished({ durationMs: 6142 }))).toContain("Took 6.1s");
  });

  it("keeps the stock card around the duration line", () => {
    const text = cardText(finished({ durationMs: 6142 }));

    expect(text).toContain("Running command...");
  });

  it("shows no duration while the command is still running", () => {
    expect(cardText(undefined, true)).not.toContain("Took");
  });

  it("shows no duration for a result that recorded none", () => {
    expect(cardText(finished())).not.toContain("Took");
  });

  it("shows the duration of a command that failed", () => {
    expect(cardText(finished({ isError: true, durationMs: 1200 }))).toContain("Took 1.2s");
  });

  it("shows the duration once however often the renderers are registered", () => {
    registerRenderers();
    registerRenderers();

    const text = cardText(finished({ durationMs: 6142 }));

    expect(text.split("Took").length - 1).toBe(1);
  });

  it.each([
    [0, "0.0s"],
    [6142, "6.1s"],
    [59999, "60.0s"],
    [60000, "1m 0s"],
    [61000, "1m 1s"],
    [3599000, "59m 59s"],
    [3661000, "1h 1m 1s"],
  ])("writes %i ms as %s", (ms, written) => {
    expect(cardText(finished({ durationMs: ms }))).toContain("Took " + written);
  });
});

describe("bash tool card duration against the terminal renderer", { timeout: 30_000 }, () => {
  const stubTheme = new Proxy(
    {},
    {
      get:
        () =>
        (...args: unknown[]) =>
          args[args.length - 1],
    },
  );

  const terminalLine = async (durationMs: number): Promise<string> => {
    const { createBashToolDefinition, initTheme } = await import("@earendil-works/pi-coding-agent");
    initTheme("dark");
    const definition = createBashToolDefinition(".");
    const component = (definition.renderResult as Function)(
      { content: [{ type: "text", text: "hi" }], details: undefined },
      { expanded: true, isPartial: false },
      stubTheme,
      {
        args: { command: "echo hi" },
        toolCallId: "call-1",
        invalidate: () => {},
        lastComponent: undefined,
        state: {},
        cwd: "",
        executionStarted: true,
        argsComplete: true,
        isPartial: false,
        expanded: true,
        showImages: false,
        isError: false,
        durationMs,
        outputPad: 1,
      },
    );
    const lines: string[] = component
      .render(80)
      .map((line: string) => stripTerminalSequences(line).trim());
    return lines.find((line) => line.startsWith("Took")) ?? "";
  };

  const cardLine = (durationMs: number): string => {
    registerRenderers();
    const host = document.createElement("div");
    document.body.append(host);
    try {
      const card = getToolRenderer("bash")!.render(
        "bash",
        { command: "echo hi" } as never,
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "bash",
          content: [{ type: "text", text: "hi" }],
          isError: false,
          timestamp: 1,
          durationMs,
        } as never,
        false,
      );
      render(card.content, host);
      return host.querySelector("[data-tool-duration]")?.textContent?.trim() ?? "";
    } finally {
      render(html``, host);
      host.remove();
    }
  };

  it.each([0, 999, 6142, 59999, 60000, 61000, 3599000, 3661000, 90061000])(
    "writes %i ms as the terminal renderer does",
    async (ms) => {
      const terminal = await terminalLine(ms);

      expect(terminal, "the terminal renderer wrote a duration line").toMatch(/^Took /);
      expect(cardLine(ms)).toBe(terminal);
    },
  );
});

describe("tool card time line", () => {
  const CALL_ID = "cm-1";
  const script = { script: "return 1" };
  let host: HTMLElement;

  const finished = (tool: string, extra: Record<string, unknown> = {}) => ({
    role: "toolResult",
    toolCallId: CALL_ID,
    toolName: tool,
    content: [{ type: "text", text: "out" }],
    isError: false,
    timestamp: 1,
    ...extra,
  });

  const draw = (
    tool: string,
    result: unknown,
    streaming: boolean,
    callId: string | null = CALL_ID,
  ): HTMLElement => {
    const params = tool === "bash" ? { command: "sleep 5" } : script;
    const card = getToolRenderer(tool)!.render(
      tool,
      params as never,
      result as never,
      streaming,
      callId ?? undefined,
    );
    render(card.content, host);
    return host;
  };

  const begin = (tool: string, extra: Record<string, unknown> = {}) => {
    cacheToolPreRendered({ kind: "tool_begin", callId: CALL_ID, tool, args: script, ...extra });
  };

  const done = (tool: string, extra: Record<string, unknown> = {}) => {
    cacheToolPreRendered({ kind: "tool_done", callId: CALL_ID, tool, ...extra });
  };

  const consoleContent = (): string | undefined =>
    (host.querySelector("linked-console-block") as { content?: string } | null)?.content;

  beforeEach(() => {
    vi.useFakeTimers();
    registerRenderers();
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    render(html``, host);
    host.remove();
    vi.useRealTimers();
  });

  it("shows how long a finished codemode call took when the webview has no pre-render of it", () => {
    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 6.1s");
  });

  it("shows how long a finished codemode call took under its pre-rendered card", () => {
    done("codemode", { preRenderedCall: ["CALL"], preRenderedResult: ["OUT"] });

    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(consoleContent()).toBe("CALL\n\nOUT");
    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 6.1s");
  });

  it("adds no second Took when the pre-render already ends with one", () => {
    done("codemode", { preRenderedResult: ["OUT", "", "Took 6.1s   ", ""] });

    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(consoleContent()).toContain("Took 6.1s");
    expect(host.querySelector("[data-tool-duration]")).toBeNull();
  });

  it("adds Took when the last pre-rendered line only reads like one", () => {
    done("codemode", { preRenderedResult: ["Took the long way"] });

    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 6.1s");
  });

  it("shows no Took for a codemode result that recorded no duration", () => {
    draw("codemode", finished("codemode"), false);

    expect(host.querySelector("[data-tool-duration]")).toBeNull();
  });

  it("shows the duration of a codemode call that failed", () => {
    draw("codemode", finished("codemode", { isError: true, durationMs: 1200 }), false);

    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 1.2s");
  });

  it("counts up on a running codemode card from the tool_begin the webview saw", () => {
    begin("codemode");

    draw("codemode", undefined, true);
    const elapsed = host.querySelector("tool-elapsed");

    expect(elapsed?.textContent).toBe("Elapsed 0.0s");
    vi.advanceTimersByTime(3000);
    expect(elapsed?.textContent).toBe("Elapsed 3.0s");
    expect(host.querySelector("[data-tool-duration]")).toBeNull();
  });

  it("keeps the pre-rendered call on the running codemode card", () => {
    begin("codemode", { preRenderedCall: ["CALL"] });

    draw("codemode", undefined, true);

    expect(consoleContent()).toBe("CALL");
    expect(host.querySelector("tool-elapsed")).not.toBeNull();
  });

  it("counts up on a running bash card", () => {
    begin("bash");

    draw("bash", undefined, true);
    vi.advanceTimersByTime(2000);

    expect(host.querySelector("[data-tool-elapsed] tool-elapsed")?.textContent).toBe(
      "Elapsed 2.0s",
    );
  });

  it("stops the clock when the card shows the result", () => {
    begin("codemode");
    draw("codemode", undefined, true);
    expect(vi.getTimerCount()).toBe(1);

    done("codemode");
    draw("codemode", finished("codemode", { durationMs: 1200 }), false);

    expect(host.querySelector("tool-elapsed")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 1.2s");
  });

  it("stops the clock when the card is removed", () => {
    begin("bash");
    draw("bash", undefined, true);
    expect(vi.getTimerCount()).toBe(1);

    render(html``, host);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows no Elapsed when the webview did not see the tool begin", () => {
    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("shows no Elapsed once the tool is done and only its result message is missing", () => {
    begin("codemode");
    done("codemode");

    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("shows no Elapsed for a card that is not running", () => {
    begin("codemode");

    draw("codemode", undefined, false);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("shows no Elapsed on a card rendered without a call id", () => {
    begin("codemode");

    draw("codemode", undefined, true, null);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("does not restart the clock when the same tool_begin arrives again", () => {
    begin("codemode");
    vi.advanceTimersByTime(4000);
    begin("codemode");

    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")?.textContent).toBe("Elapsed 4.0s");
  });

  it("keeps no start for a call that another tool made", () => {
    begin("codemode", { parentToolCallId: "parent-1" });

    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("drops the start of a session that is no longer open", () => {
    setDisplayedSession("s1");
    begin("codemode");
    setDisplayedSession("s2");

    pruneToolCaches(["s2"]);
    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")).toBeNull();
  });

  it("keeps the start of a session that is still open", () => {
    setDisplayedSession("s1");
    begin("codemode");

    pruneToolCaches(["s1"]);
    draw("codemode", undefined, true);

    expect(host.querySelector("tool-elapsed")).not.toBeNull();
  });

  it("installs the codemode card once however often the renderers are registered", () => {
    const first = getToolRenderer("codemode");

    registerRenderers();
    registerRenderers();
    done("codemode", { preRenderedResult: ["OUT"] });
    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(getToolRenderer("codemode")).toBe(first);
    expect(host.querySelectorAll("[data-tool-duration]").length).toBe(1);
  });

  it("replaces a codemode renderer that was registered before it", () => {
    const first = getToolRenderer("codemode");
    registerToolRenderer("codemode", { render: () => ({ content: html``, isCustom: false }) });

    registerRenderers();
    done("codemode", { preRenderedResult: ["OUT"] });
    draw("codemode", finished("codemode", { durationMs: 6142 }), false);

    expect(getToolRenderer("codemode")).toBe(first);
    expect(consoleContent()).toBe("OUT");
    expect(host.querySelector("[data-tool-duration]")?.textContent?.trim()).toBe("Took 6.1s");
  });
});

describe("bashExecution renderer", () => {
  function draw(message: Record<string, unknown>): HTMLElement {
    registerRenderers();
    const host = document.createElement("div");
    document.body.append(host);
    render(
      getMessageRenderer("bashExecution" as any)!.render({
        role: "bashExecution",
        command: "ls -la",
        output: "total 0\n",
        exitCode: 0,
        cancelled: false,
        truncated: false,
        timestamp: 1,
        ...message,
      } as any),
      host,
    );
    return host;
  }

  it("shows the command, its output and a successful exit", () => {
    const host = draw({});

    expect(host.textContent).toContain("$ ls -la");
    expect(host.querySelector("pre")!.textContent).toBe("total 0\n");
    expect(host.textContent).toContain("exit 0");
    expect(host.textContent).not.toContain("not sent to the model");
  });

  it("marks a command whose output is kept out of the model's context", () => {
    const host = draw({ excludeFromContext: true });

    expect(host.textContent).toContain("not sent to the model");
  });

  it("reports a failing exit, a cancellation and a truncated output with the file holding all of it", () => {
    const failed = draw({ exitCode: 2 });
    const cancelled = draw({ exitCode: undefined, cancelled: true });
    const truncated = draw({ truncated: true, fullOutputPath: "/tmp/full.txt" });

    expect(failed.textContent).toContain("exit 2");
    expect(cancelled.textContent).toContain("cancelled");
    expect(truncated.textContent).toContain("truncated");
    expect(truncated.textContent).toContain("/tmp/full.txt");
  });

  it("says why the full output could not be saved when a truncated output has no file", () => {
    const host = draw({ truncated: true, fullOutputError: "ENOSPC: no space left on device" });

    expect(host.textContent).toContain(
      "truncated (could not save the full output: ENOSPC: no space left on device)",
    );
    expect(host.textContent).not.toContain("(full output:");
  });

  it("names the file and not the error when a truncated output has both", () => {
    const host = draw({
      truncated: true,
      fullOutputPath: "/tmp/full.txt",
      fullOutputError: "ENOSPC",
    });

    expect(host.textContent).toContain("truncated (full output: /tmp/full.txt)");
    expect(host.textContent).not.toContain("could not save");
    expect(host.textContent).not.toContain("ENOSPC");
  });

  it("says only truncated when a truncated output has neither a file nor an error", () => {
    const host = draw({ truncated: true, exitCode: 3 });

    expect(host.textContent).toContain("exit 3 · truncated");
    expect(host.textContent).not.toContain("full output");
    expect(host.textContent).not.toContain("could not save");
  });

  it("draws the error text as text, not as markup", () => {
    const host = draw({ truncated: true, fullOutputError: "<b>boom</b>" });

    expect(host.textContent).toContain("could not save the full output: <b>boom</b>");
    expect(host.querySelector("b")).toBeNull();
  });

  it("drops terminal control sequences and draws markup as text", () => {
    const host = draw({ output: "\u001b[31mred\u001b[0m <b>x</b>" });

    expect(host.querySelector("pre")!.textContent).toBe("red <b>x</b>");
    expect(host.querySelector("pre b")).toBeNull();
  });

  it("draws nothing for a message with no command", () => {
    const host = draw({ command: "" });

    expect(host.querySelector("pre")).toBeNull();
  });
});

describe("compaction renderer targeting", () => {
  it("scrolls and expands only the summary with the marker compaction entry ID", () => {
    registerRenderers();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    const host = document.createElement("div");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      document.body.append(host);
      const summaryRenderer = getMessageRenderer("compactionSummary" as any)!;
      const markerRenderer = getMessageRenderer("custom" as any)!;
      render(
        html`${summaryRenderer.render({
          role: "compactionSummary",
          summary: "other",
          tokensBefore: 100,
          timestamp: 1,
          compactionEntryId: "other-compaction",
        } as any)}${summaryRenderer.render({
          role: "compactionSummary",
          summary: "target",
          tokensBefore: 200,
          timestamp: 2,
          compactionEntryId: "target-compaction",
        } as any)}${markerRenderer.render({
          role: "custom",
          customType: "compactionMarker",
          content: "",
          display: true,
          tokensBefore: 200,
          timestamp: 2,
          compactionEntryId: "target-compaction",
        } as any)}`,
        host,
      );

      const marker = [...host.querySelectorAll<HTMLDivElement>("div")].find((element) =>
        element.textContent?.includes("Compaction occurred"),
      )!;
      const other = host.querySelector<HTMLElement>(
        '[data-compaction-summary-id="other-compaction"]',
      )!;
      const target = host.querySelector<HTMLElement>(
        '[data-compaction-summary-id="target-compaction"]',
      )!;
      marker.click();

      expect(other.hasAttribute("open")).toBe(false);
      expect(target.hasAttribute("open")).toBe(true);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(scrollIntoView.mock.contexts).toEqual([target]);
    } finally {
      render(html``, host);
      host.remove();
      if (original) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  it("leaves a marker without a compaction entry ID inert", () => {
    registerRenderers();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    const host = document.createElement("div");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      document.body.append(host);
      const summaryRenderer = getMessageRenderer("compactionSummary" as any)!;
      const markerRenderer = getMessageRenderer("custom" as any)!;
      render(
        html`${summaryRenderer.render({
          role: "compactionSummary",
          summary: "target",
          tokensBefore: 200,
          timestamp: 2,
          compactionEntryId: "target-compaction",
        } as any)}${markerRenderer.render({
          role: "custom",
          customType: "compactionMarker",
          content: "",
          display: true,
          tokensBefore: 200,
          timestamp: 2,
        } as any)}`,
        host,
      );

      const marker = [...host.querySelectorAll<HTMLDivElement>("div")].find((element) =>
        element.textContent?.includes("Compaction occurred"),
      )!;
      const target = host.querySelector<HTMLElement>(
        '[data-compaction-summary-id="target-compaction"]',
      )!;
      marker.click();

      expect(target.hasAttribute("open")).toBe(false);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      render(html``, host);
      host.remove();
      if (original) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });
});

describe("pre-rendered fallback header for a tool named like an Object.prototype key", () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    render(html``, host);
    host.remove();
  });

  const header = (name: string): HTMLElement => {
    ensurePreRenderedFallback(name);
    const card = getToolRenderer(name)!.render(name, {} as never, undefined, false);
    render(card.content, host);
    return host;
  };

  it.each(["toString", "constructor", "hasOwnProperty", "__proto__"])(
    "gives %s the default icon and the name as its label, not a member of Object.prototype",
    (name) => {
      const out = header(name);
      expect(out.textContent).toContain(`${name}...`);
      expect(out.querySelector("svg")?.childElementCount).toBeGreaterThan(0);
    },
  );

  it("still gives a known tool its own label", () => {
    expect(header("read").textContent).toContain("Reading file...");
  });
});

describe("transcript notice line", () => {
  beforeEach(() => {
    registerRenderers();
  });

  const draw = (message: Record<string, unknown>): HTMLElement => {
    const host = document.createElement("div");
    document.body.append(host);
    render(
      getMessageRenderer("custom" as any)!.render({
        role: "custom",
        customType: "transcriptNotice",
        display: true,
        timestamp: 1,
        ...message,
      } as any),
      host,
    );
    return host;
  };

  it("draws a warning notice as one line with the orange rule", () => {
    const host = draw({
      content: "Cache miss: 45k tokens re-billed",
      tone: "warning",
      noticeKind: "cacheMiss",
    });
    try {
      const line = host.querySelector<HTMLElement>("[data-transcript-notice]")!;
      expect(line.textContent).toBe("Cache miss: 45k tokens re-billed");
      expect(line.dataset.transcriptNotice).toBe("cacheMiss");
      expect(line.getAttribute("style")).toContain("border-left:3px solid");
    } finally {
      render(html``, host);
      host.remove();
    }
  });

  it("draws a dim notice as plain muted text without the rule", () => {
    const host = draw({
      content: "Cache warmed: $0.0012",
      tone: "dim",
      noticeKind: "cacheWarming",
    });
    try {
      const line = host.querySelector<HTMLElement>("[data-transcript-notice]")!;
      expect(line.textContent).toBe("Cache warmed: $0.0012");
      expect(line.getAttribute("style")).not.toContain("border-left");
      expect(line.getAttribute("style")).toContain("opacity:0.6");
    } finally {
      render(html``, host);
      host.remove();
    }
  });
});

describe("the card of the files a run made", () => {
  const CARD = {
    role: "custom",
    customType: "browser-access-files",
    display: true,
    content: "",
    rows: [
      {
        path: "/s/a/out/report.xlsx",
        name: "out/report.xlsx",
        place: "scratch",
        change: "created",
        size: 2048,
      },
      {
        path: "/s/a/uploads/in.csv",
        name: "uploads/in.csv",
        place: "scratch",
        change: "uploaded",
        size: 12,
      },
      {
        path: "/tmp/runs/x/plot.png",
        name: "x/plot.png",
        place: "writable",
        placeName: "runs",
        change: "written",
        size: 3 * 1024 * 1024,
      },
      {
        path: "/ws/proj/result.csv",
        name: "result.csv",
        place: "workspace",
        placeName: "proj",
        change: "written",
        size: 5,
      },
    ],
    cuts: [
      { place: "workspace", omittedRows: 7 },
      { place: "writable", omittedRows: 0, stopped: "time" },
    ],
    timestamp: 1,
  };

  function draw(): HTMLElement {
    registerRenderers();
    const host = document.createElement("div");
    document.body.append(host);
    render(getMessageRenderer("custom" as any)!.render(CARD as any), host);
    return host;
  }

  afterEach(() => {
    setFileLinkSettings({});
  });

  it("links each file to its download through the session the page shows, in a tab of its own", () => {
    setFileLinkSettings({ downloadPath: "/p/8201/w/abc/files/" });
    setDisplayedSession("session-1");

    const links = [...draw().querySelectorAll("a")];

    expect(links.map((a) => a.textContent)).toEqual([
      "out/report.xlsx",
      "uploads/in.csv",
      "x/plot.png",
      "result.csv",
    ]);
    expect(links[0]!.getAttribute("href")).toBe(
      "/p/8201/w/abc/files/session-1?path=%2Fs%2Fa%2Fout%2Freport.xlsx",
    );
    expect(links.every((a) => a.target === "_blank" && a.hasAttribute("download"))).toBe(true);
  });

  it("shows how each file changed, its place and its size, and warns of shared places", () => {
    const card = draw();
    const text = card.textContent!.replace(/\s+/g, " ");

    expect(text).toContain("New out/report.xlsx 2.0 KB");
    expect(text).toContain("Uploaded uploads/in.csv 12 B");
    expect(text).toContain("Shared write location (runs)");
    expect(text).toContain("Written x/plot.png 3.0 MB");
    expect(text).toContain("Workspace (proj)");
    const notes = [...card.querySelectorAll("[data-files-note]")].map((n) => n.textContent);
    expect(notes).toEqual([
      "Shared write location. May include changes made by other sessions.",
      "Outside the allowed write locations. May include changes made by the administrator or other sessions.",
    ]);
  });

  it("says how many files it left out and which places it did not check to the end", () => {
    const cuts = [...draw().querySelectorAll("[data-files-cut]")].map((n) => n.textContent);

    expect(cuts).toEqual([
      "7 more in Workspace",
      "Shared write location: not checked to the end (ran out of time)",
    ]);
  });

  it("makes file links the host opens on a page without downloads", () => {
    setDisplayedSession("session-1");

    const card = draw();

    expect(card.querySelector("a")).toBeNull();
    expect(
      [...card.querySelectorAll(".pi-file-link")].map((s) => s.getAttribute("data-path")),
    ).toEqual([
      "/s/a/out/report.xlsx",
      "/s/a/uploads/in.csv",
      "/tmp/runs/x/plot.png",
      "/ws/proj/result.csv",
    ]);
  });
});
