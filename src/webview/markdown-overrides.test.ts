// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@gigamori/pi-web-ui";
import { setMarkdownTransformer } from "@gigamori/pi-web-ui";
import { SessionBridge } from "./agent-proxy.ts";
import {
  MARKDOWN_OVERRIDE_LIMIT,
  createMarkdownOverrideStore,
  markdownOverrides,
  withMarkdownOverrides,
} from "./markdown-overrides.ts";

const ASSISTANT = { messageType: "assistant", isStreaming: false } as const;
const STREAMING = { messageType: "assistant", isStreaming: true } as const;

afterEach(() => {
  setMarkdownTransformer(undefined);
  document.body.innerHTML = "";
});

describe("createMarkdownOverrideStore", () => {
  it("finds a part by its type and original text", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "**BAR**" }], false);
    expect(store.lookup("assistant", "FOO", false)).toBe("**BAR**");
    expect(store.lookup("assistant-thinking", "FOO", false)).toBeUndefined();
    expect(store.lookup("assistant", "FOO ", false)).toBeUndefined();
  });

  it("adds nothing for an event without a list", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "x" }], false);
    store.ingest(undefined, false);
    expect(store.lookup("assistant", "FOO", false)).toBe("x");
  });

  it("drops the oldest finished entry past the limit and keeps one that was added again", () => {
    const store = createMarkdownOverrideStore(3);
    const add = (n: number) =>
      store.ingest([{ type: "assistant", source: `s${n}`, display: `d${n}` }], false);
    add(1);
    add(2);
    add(3);
    add(1);
    add(4);
    expect(store.lookup("assistant", "s2", false)).toBeUndefined();
    expect(["s1", "s3", "s4"].map((s) => store.lookup("assistant", s, false))).toEqual([
      "d1",
      "d3",
      "d4",
    ]);
  });

  it("has a limit on finished entries", () => {
    expect(MARKDOWN_OVERRIDE_LIMIT).toBeGreaterThan(0);
  });

  it("lets a stream of partial texts replace each other instead of filling the finished entries", () => {
    const store = createMarkdownOverrideStore(2);
    store.ingest([{ type: "assistant", source: "kept", display: "K" }], false);
    for (let i = 0; i < 50; i++) {
      store.ingest([{ type: "assistant", source: `partial ${i}`, display: `P${i}` }], true);
    }
    expect(store.lookup("assistant", "kept", false)).toBe("K");
    expect(store.lookup("assistant", "partial 49", true)).toBe("P49");
    expect(store.lookup("assistant", "partial 48", true)).toBeUndefined();
  });

  it("clears the streaming entries when a streaming event brings none", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "x" }], true);
    store.ingest(undefined, true);
    expect(store.lookup("assistant", "FOO", true)).toBeUndefined();
  });

  it("prefers the entry of the same kind and falls back to the other", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "streamed" }], true);
    expect(store.lookup("assistant", "FOO", false)).toBe("streamed");
    store.ingest([{ type: "assistant", source: "FOO", display: "finished" }], false);
    expect(store.lookup("assistant", "FOO", false)).toBe("finished");
    expect(store.lookup("assistant", "FOO", true)).toBe("streamed");
  });
});

describe("withMarkdownOverrides", () => {
  it("passes the looked-up text, not the original, to the next transformer", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "**BAR**" }], false);
    const next = vi.fn((markdown: string) => `<${markdown}>`);
    const slot = withMarkdownOverrides(store, next);
    expect(slot("FOO", ASSISTANT)).toBe("<**BAR**>");
    expect(next).toHaveBeenCalledWith("**BAR**", ASSISTANT);
  });

  it("passes the original text on when the host sent nothing for it", () => {
    const store = createMarkdownOverrideStore();
    const slot = withMarkdownOverrides(store, (markdown) => `<${markdown}>`);
    expect(slot("plain", ASSISTANT)).toBe("<plain>");
  });

  it("returns the looked-up text when there is no next transformer", () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "**BAR**" }], true);
    expect(withMarkdownOverrides(store)("FOO", STREAMING)).toBe("**BAR**");
    expect(withMarkdownOverrides(store)("other", STREAMING)).toBe("other");
  });
});

describe("SessionBridge feeds the store", () => {
  function makeBridge() {
    return new SessionBridge({
      postMessage: () => {},
      getState: () => undefined,
      setState: () => {},
    });
  }
  const message = { role: "assistant", content: [{ type: "text", text: "bridge FOO" }] };
  const override = { type: "assistant", source: "bridge FOO", display: "bridge **BAR**" } as const;

  it("takes the overrides of chunk_delta and chunk_end, and leaves the message as it came", () => {
    const bridge = makeBridge();
    bridge.dispatch({
      kind: "chunk_delta",
      message,
      delta: {},
      markdownOverrides: [override],
    });
    expect(markdownOverrides.lookup("assistant", "bridge FOO", true)).toBe("bridge **BAR**");
    bridge.dispatch({ kind: "chunk_end", message, markdownOverrides: [override] });
    expect(markdownOverrides.lookup("assistant", "bridge FOO", false)).toBe("bridge **BAR**");
    expect(JSON.stringify(message)).toBe(
      JSON.stringify({ role: "assistant", content: [{ type: "text", text: "bridge FOO" }] }),
    );
  });

  it("takes the overrides of history before it replaces the messages", () => {
    const bridge = makeBridge();
    const source = "history FOO";
    bridge.dispatch({
      kind: "history",
      data: [{ role: "assistant", content: [{ type: "text", text: source }] }],
      markdownOverrides: [{ type: "assistant", source, display: "history **BAR**" }],
    });
    expect(markdownOverrides.lookup("assistant", source, false)).toBe("history **BAR**");
    expect(bridge.state.messages).toHaveLength(1);
  });
});

describe("a transformer's output through the real <assistant-message>", () => {
  const PAYLOAD = '<script>window.__xss = 1</script><img src="x" onerror="window.__xss = 2"> after';

  async function renderAssistant(text: string, thinking?: string): Promise<HTMLElement> {
    const el = document.createElement("assistant-message") as any;
    el.message = {
      role: "assistant",
      content: [...(thinking ? [{ type: "thinking", thinking }] : []), { type: "text", text }],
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

  function expectLiteral(block: Element): void {
    expect(block.querySelector("script")).toBeNull();
    expect(block.querySelector("img")).toBeNull();
    expect(block.textContent).toContain("<script>window.__xss = 1</script>");
    expect(block.textContent).toContain('<img src="x" onerror="window.__xss = 2">');
    expect((window as any).__xss).toBeUndefined();
  }

  it("shows <script> and <img onerror> from the text of a message as characters", async () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "XSS", display: PAYLOAD }], false);
    setMarkdownTransformer(withMarkdownOverrides(store));
    const el = await renderAssistant("XSS");
    const block = el.querySelector("markdown-block") as HTMLElement;
    expect(block).not.toBeNull();
    expectLiteral(block);
    expect(block.textContent).toContain("after");
  });

  it("finds an <img> when the markdown really is an image, so the check above can fail", async () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "IMG", display: "![alt](x.png)" }], false);
    setMarkdownTransformer(withMarkdownOverrides(store));
    const el = await renderAssistant("IMG");
    expect(el.querySelector("markdown-block img")).not.toBeNull();
  });

  it("shows them as characters in expanded thinking too", async () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant-thinking", source: "XSS", display: PAYLOAD }], false);
    setMarkdownTransformer(withMarkdownOverrides(store));
    const el = await renderAssistant("answer", "XSS");
    const block = el.querySelector("thinking-block markdown-block") as HTMLElement;
    expect(block).not.toBeNull();
    expectLiteral(block);
  });

  it("draws a replaced text as the host sent it and the original when it sent nothing", async () => {
    const store = createMarkdownOverrideStore();
    store.ingest([{ type: "assistant", source: "FOO", display: "**BAR**" }], false);
    setMarkdownTransformer(withMarkdownOverrides(store));
    const replaced = await renderAssistant("FOO");
    expect(replaced.querySelector("markdown-block strong")?.textContent).toBe("BAR");
    document.body.innerHTML = "";
    const untouched = await renderAssistant("FOO again");
    expect(untouched.querySelector("markdown-block")?.textContent).toContain("FOO again");
    expect(untouched.querySelector("markdown-block strong")).toBeNull();
  });
});

describe("webview wiring", () => {
  const entry = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview-entry.ts"),
    "utf-8",
  );

  it("sets the slot to the lookup in front of mermaid before <agent-interface> is created", () => {
    const set = entry.indexOf("setMarkdownTransformer(");
    const create = entry.indexOf('document.createElement("agent-interface")');
    const slot = entry.slice(set, entry.indexOf("createMermaidTransformer(", set));
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(create);
    expect(slot).toMatch(/withMarkdownOverrides\(\s*markdownOverrides,\s*$/);
  });

  it("reports the column count of the mermaid meter to the host as markdown_columns", () => {
    expect(entry).toContain('host.postMessage({ kind: "markdown_columns", columns })');
    expect(entry).toContain("getColumns: markdownColumns");
    const report = entry.slice(entry.indexOf("function reportViewportWidth()"));
    expect(report.slice(0, 120)).toContain("reportMarkdownColumns()");
  });
});
