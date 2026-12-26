// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import "@gigamori/pi-web-ui";
import { render } from "lovely-mermaid";
import { setMarkdownTransformer } from "@gigamori/pi-web-ui";
import {
  DEFAULT_MERMAID_SETTINGS,
  MERMAID_ROW_MARK,
  type MermaidSettings,
  columnsFor,
  createMermaidTransformer,
  readMermaidSettings,
} from "./mermaid-transform.ts";

const FLOW = "graph TD\n  A[Start] --> B[Done]";
const FENCE = "```mermaid\n" + FLOW + "\n```";
const ASSISTANT = { messageType: "assistant", isStreaming: false } as const;

function transformer(settings: Partial<MermaidSettings> = {}, columns = 200) {
  return createMermaidTransformer({
    getSettings: () => ({ ...DEFAULT_MERMAID_SETTINGS, ...settings }),
    getColumns: () => columns,
  });
}

// oxlint-disable-next-line no-control-regex -- the escape sequences are what is matched
const ANSI_SEQUENCE = /\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x1b\\|\x07)/g;
// oxlint-disable-next-line no-control-regex -- the escape sequences are what is matched
const OSC8_LINK = /\x1b\]8;;([^\x1b]+)\x1b\\(.*?)\x1b\]8;;\x1b\\/;

function codeRows(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter((line) => line.startsWith("`"))
    .map((line) =>
      line
        .replace(/\s+$/, "")
        .replace(/^(`+) ?/, "")
        .replace(/ ?`+$/, "")
        .replace(MERMAID_ROW_MARK, "")
        .replace(ANSI_SEQUENCE, ""),
    );
}

afterEach(() => {
  setMarkdownTransformer(undefined);
  document.body.innerHTML = "";
});

describe("createMermaidTransformer", () => {
  it("replaces a mermaid fence with one inline code row per diagram row, spaces kept as no-break spaces", () => {
    const out = transformer()(`Before\n${FENCE}\nAfter`, ASSISTANT);
    expect(out).not.toContain("```mermaid");
    const rows = codeRows(out);
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.join("\n")).toContain("Start");
    expect(rows.join("\n")).toMatch(/[┌└│─]/);
    expect(
      rows.some((row) => row.includes(" ")),
      "a plain space collapses in HTML inline code",
    ).toBe(false);
    expect(rows.some((row) => row.includes("\u00a0"))).toBe(true);
    expect(out).toMatch(/^Before\n\n`/);
    expect(out).toMatch(/`\n\nAfter$/);
  });

  it("returns the input string itself when nothing in it names a mermaid language", () => {
    const input = "plain text\r\nwith ```ts\nconst a = 1;\n``` and CRLF\r\n";
    expect(transformer()(input, ASSISTANT)).toBe(input);
  });

  it("keeps the fence when the renderer returns null, as it does for an unsupported diagram type", () => {
    const journey = "```mermaid\njourney\n  title Day\n  section Work\n    Code: 5: Me\n```";
    expect(transformer()(journey, ASSISTANT)).toContain(journey);
  });

  it("starts every row with the row mark and links only the label text of a clickable node", () => {
    const click =
      '```mermaid\nflowchart TD\n  A[Docs] --> B\n  click A "https://example.com/docs"\n```';
    const rows = transformer()(click, ASSISTANT)
      .split("\n")
      .filter((line) => line.startsWith("`"))
      .map((line) => line.replace(/^`+ ?/, ""));
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.every((row) => row.startsWith(MERMAID_ROW_MARK))).toBe(true);
    const links = rows.map((row) => OSC8_LINK.exec(row)).filter((m) => m !== null);
    expect(links).toHaveLength(1);
    expect(links[0]![1]).toBe("https://example.com/docs");
    const linkedText = links[0]![2]!.replace(ANSI_SEQUENCE, "");
    expect(linkedText).toContain("Docs");
    expect(linkedText, "the box around the label is not part of the link").not.toMatch(/[┌┐└┘│─]/);
  });

  it("turns the text's spaces into no-break spaces but keeps a space in a link target", () => {
    const click =
      '```mermaid\nflowchart TD\n  A[Two words] --> B\n  click A "https://example.com/a b"\n```';
    const out = transformer()(click, ASSISTANT);
    const link = OSC8_LINK.exec(out);
    expect(link?.[1]).toBe("https://example.com/a b");
    expect(link?.[2]).toContain("Two\u00a0words");
  });

  it("draws a pie chart", () => {
    const pie = '```mermaid\npie title Pets\n  "Dogs": 3\n  "Cats": 1\n```';
    const rows = codeRows(transformer()(pie, ASSISTANT)).join("\n");
    expect(rows).toContain("Dogs");
    expect(rows).toContain("75%");
  });

  it("keeps a fence whose drawing throws, and still draws the next fence of the same message", () => {
    const realOut = transformer()("```mermaid\ngraph LR\n  X --> Y\n```", ASSISTANT);
    let calls = 0;
    const flaky = createMermaidTransformer({
      getSettings: () => DEFAULT_MERMAID_SETTINGS,
      getColumns: () => 200,
      render: (src) => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return render(src);
      },
    });
    const out = flaky(`${FENCE}\n\n\`\`\`mermaid\ngraph LR\n  X --> Y\n\`\`\``, ASSISTANT);
    expect(out).toContain(FENCE);
    expect(out).toContain(realOut.trim());
  });

  it("keeps the fence when the diagram is wider than the measured columns", () => {
    const narrow = transformer({}, 5)(FENCE, ASSISTANT);
    expect(narrow).toBe(FENCE);
  });

  it("keeps the fence while the width is unknown (zero or not a number)", () => {
    expect(transformer({}, 0)(FENCE, ASSISTANT)).toBe(FENCE);
    expect(transformer({}, Number.NaN)(FENCE, ASSISTANT)).toBe(FENCE);
  });

  it("keeps the fence when the source is longer than markdown-mermaid.maxTextSize", () => {
    expect(transformer({ maxTextSize: 10 })(FENCE, ASSISTANT)).toBe(FENCE);
  });

  it("follows markdown-mermaid.languages for which fence languages count as mermaid", () => {
    const custom = "```diagram\n" + FLOW + "\n```";
    expect(transformer()(custom, ASSISTANT)).toBe(custom);
    expect(transformer({ languages: ["diagram"] })(custom, ASSISTANT)).not.toContain("```diagram");
    expect(transformer({ languages: ["diagram"] })(FENCE, ASSISTANT)).toBe(FENCE);
  });

  it("matches the fence language case-insensitively on its first word, like the pi CLI", () => {
    const upper = "```Mermaid title=x\n" + FLOW + "\n```";
    expect(transformer()(upper, ASSISTANT)).not.toContain("```Mermaid");
  });

  it("leaves a fence nested in a list alone", () => {
    const nested = "- item\n\n  ```mermaid\n  graph TD\n    A --> B\n  ```\n";
    expect(transformer()(nested, ASSISTANT)).toBe(nested.replace(/\r\n/g, "\n"));
  });

  it("applies the markdown.mermaid mode: off never draws, final draws only after streaming, streaming always draws", () => {
    const streaming = { messageType: "assistant", isStreaming: true } as const;
    expect(transformer({ mode: "off" })(FENCE, ASSISTANT)).toBe(FENCE);
    expect(transformer({ mode: "off" })(FENCE, streaming)).toBe(FENCE);
    expect(transformer({ mode: "final" })(FENCE, streaming)).toBe(FENCE);
    expect(transformer({ mode: "final" })(FENCE, ASSISTANT)).not.toContain("```mermaid");
    expect(transformer({ mode: "streaming" })(FENCE, streaming)).not.toContain("```mermaid");
    expect(transformer({ mode: "streaming" })(FENCE, ASSISTANT)).not.toContain("```mermaid");
  });

  it("draws in expanded thinking too", () => {
    const out = transformer()(FENCE, { messageType: "assistant-thinking", isStreaming: false });
    expect(out).not.toContain("```mermaid");
  });

  it("keeps the fence and adds a warning row once streaming is over and the flowchart dropped a line", () => {
    const broken = "```mermaid\ngraph TD\n  A[Start --> B\n```";
    const out = transformer()(broken, ASSISTANT);
    expect(out).toContain(broken);
    expect(out).toContain("Mermaid diagram not rendered:");
  });

  it("does not throw on a half-streamed message and never touches text outside the fence", () => {
    const partials = [
      "Look:\n```mer",
      "Look:\n```mermaid",
      "Look:\n```mermaid\n",
      "Look:\n```mermaid\ngraph TD\n  A[Sta",
      "Look:\n```mermaid\nsequenceDiagram\n  Alice->>Bob: hi\n  Bob-->>Al",
      "Look:\n```mermaid\ngraph TD\n  A --> B\n``",
    ];
    const streaming = { messageType: "assistant", isStreaming: true } as const;
    for (const text of partials) {
      const out = transformer()(text, streaming);
      expect(typeof out, text).toBe("string");
      expect(out.startsWith("Look:\n"), text).toBe(true);
    }
  });

  it("uses a longer backtick fence for a row that contains a backtick", () => {
    const tick = "```mermaid\ngraph LR\n  A[plain ` tick] --> B[x]\n```";
    const rows = transformer()(tick, ASSISTANT)
      .split("\n")
      .filter((line) => line.includes("tick"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^``/);
  });
});

describe("readMermaidSettings", () => {
  it("returns the defaults for a missing or malformed value", () => {
    expect(readMermaidSettings(undefined)).toEqual(DEFAULT_MERMAID_SETTINGS);
    expect(readMermaidSettings({ mode: "always", languages: "mermaid", maxTextSize: -1 })).toEqual(
      DEFAULT_MERMAID_SETTINGS,
    );
    expect(DEFAULT_MERMAID_SETTINGS).toEqual({
      mode: "streaming",
      languages: ["mermaid"],
      maxTextSize: 50000,
    });
  });

  it("keeps valid fields and drops non-string languages", () => {
    expect(
      readMermaidSettings({ mode: "final", languages: ["Mermaid", 3, " mmd "], maxTextSize: 10 }),
    ).toEqual({ mode: "final", languages: ["mermaid", "mmd"], maxTextSize: 10 });
  });
});

describe("columnsFor", () => {
  it("counts whole cells that fit after the inline code padding, and 0 when nothing is measurable", () => {
    expect(columnsFor(408, 8, 8)).toBe(50);
    expect(columnsFor(409, 8, 8)).toBe(50);
    expect(columnsFor(0, 8, 8)).toBe(0);
    expect(columnsFor(400, 8, 0)).toBe(0);
    expect(columnsFor(Number.NaN, 8, 8)).toBe(0);
  });
});

describe("through the real <assistant-message> and <markdown-block>", () => {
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

  it("draws the diagram as inline code instead of a mermaid code block", async () => {
    setMarkdownTransformer(transformer());
    const el = await renderAssistant(FENCE);
    expect(el.querySelector('code-block[language="mermaid"]')).toBeNull();
    const codes = Array.from(el.querySelectorAll("markdown-block code")).map((c) => c.textContent);
    expect(codes.join("\n")).toContain("Start");
    expect(codes.join("\n")).toMatch(/[┌└│─]/);
  });

  it("draws the diagram in expanded thinking", async () => {
    setMarkdownTransformer(transformer());
    const el = await renderAssistant("answer", FENCE);
    const thinking = el.querySelector("thinking-block markdown-block") as HTMLElement;
    expect(thinking).not.toBeNull();
    expect(thinking.querySelector('code-block[language="mermaid"]')).toBeNull();
    expect(thinking.textContent).toContain("Start");
  });

  it("leaves the mermaid code block in place when drawing fails", async () => {
    setMarkdownTransformer(
      createMermaidTransformer({
        getSettings: () => DEFAULT_MERMAID_SETTINGS,
        getColumns: () => 200,
        render: () => {
          throw new Error("boom");
        },
      }),
    );
    const el = await renderAssistant(FENCE);
    expect(el.querySelector('code-block[language="mermaid"]')).not.toBeNull();
  });

  it("shows a label with < and a backtick as written", async () => {
    setMarkdownTransformer(transformer());
    const el = await renderAssistant("```mermaid\ngraph LR\n  A[a<b] --> B[c `d`]\n```");
    const text = Array.from(el.querySelectorAll("markdown-block code"))
      .map((c) => c.textContent)
      .join("\n")
      .replace(/\u00a0/g, " ");
    expect(text).toContain("a<b");
    expect(text).not.toContain("&lt;");
    expect(text).toContain("c `d`");
  });

  it("shows a label with $$ as written", async () => {
    setMarkdownTransformer(transformer());
    const el = await renderAssistant("```mermaid\ngraph LR\n  A[price $$ total] --> B[cost]\n```");
    const text = Array.from(el.querySelectorAll("markdown-block code"))
      .map((c) => c.textContent)
      .join("\n")
      .replace(/\u00a0/g, " ");
    expect(text).toContain("price $$ total");
    expect(text).not.toContain("price  $$");
  });

  it("draws each row as the transformer wrote it when a link label starts with [", async () => {
    const fence =
      '```mermaid\ngraph LR\n  A["[x] start"] --> B[end]\n  click A "https://example.com/docs"\n```';
    const written = transformer()(fence, ASSISTANT)
      .split("\n")
      .filter((line) => line.startsWith("`"))
      .map((line) => line.replace(/\s+$/, "").replace(/^`+/, "").replace(/`+$/, ""));
    expect(written.length).toBeGreaterThan(2);
    setMarkdownTransformer(transformer());
    const el = await renderAssistant(fence);
    const drawn = Array.from(el.querySelectorAll("markdown-block code")).map((c) => c.textContent);
    expect(drawn).toEqual(written);
  });
});

describe("webview wiring", () => {
  const entry = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview-entry.ts"),
    "utf-8",
  );

  it("sets the transformer before <agent-interface> is created, so restored messages go through it", () => {
    const set = entry.indexOf("setMarkdownTransformer(");
    const create = entry.indexOf('document.createElement("agent-interface")');
    expect(set).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(-1);
    expect(set).toBeLessThan(create);
  });

  it("the ui_config handler reads the mermaid settings and re-renders the transcript when they change", () => {
    const start = entry.indexOf('bus.register("ui_config"');
    const handler = entry.slice(start, entry.indexOf("bus.register(", start + 1));
    expect(handler).toContain("readMermaidSettings((msg as any).mermaid)");
    expect(handler).toContain("rerenderTranscript(document)");
  });
});
