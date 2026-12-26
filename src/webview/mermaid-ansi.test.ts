// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import "@gigamori/pi-web-ui";
import { setMarkdownTransformer } from "@gigamori/pi-web-ui";
import {
  installMermaidRowStyles,
  styleMermaidRow,
  type MermaidRowStyleController,
} from "./mermaid-ansi.ts";
import {
  DEFAULT_MERMAID_SETTINGS,
  MERMAID_ROW_MARK,
  createMermaidTransformer,
} from "./mermaid-transform.ts";

const STYLED =
  "```mermaid\nflowchart LR\n  A[Docs]:::hot --> B[Next]\n  classDef hot fill:#f96,stroke:#333\n" +
  '  click A "https://example.com/docs"\n```';

let controller: MermaidRowStyleController | undefined;

afterEach(() => {
  controller?.disconnect();
  controller = undefined;
  setMarkdownTransformer(undefined);
  document.body.innerHTML = "";
  document.body.className = "";
});

async function renderAssistant(text: string): Promise<HTMLElement> {
  setMarkdownTransformer(
    createMermaidTransformer({
      getSettings: () => DEFAULT_MERMAID_SETTINGS,
      getColumns: () => 200,
    }),
  );
  controller = installMermaidRowStyles(document.body);
  const el = document.createElement("assistant-message") as any;
  el.message = {
    role: "assistant",
    content: [{ type: "text", text }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  };
  el.isStreaming = false;
  document.body.appendChild(el);
  await el.updateComplete;
  for (const mb of Array.from(el.querySelectorAll("markdown-block")) as any[]) {
    await mb.updateComplete;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return el;
}

function codes(el: HTMLElement): Element[] {
  return Array.from(el.querySelectorAll("markdown-block code"));
}

describe("installMermaidRowStyles through the real <markdown-block>", () => {
  it("replaces a marked row with nodes: no mark and no escape sequence is left as text", async () => {
    const el = await renderAssistant(STYLED);
    const rows = codes(el);
    expect(rows.length).toBeGreaterThan(2);
    const text = rows.map((c) => c.textContent ?? "").join("\n");
    expect(text).toContain("Docs");
    expect(text).toMatch(/[┌└│─]/);
    expect(text).not.toContain(MERMAID_ROW_MARK);
    expect(text).not.toContain("\x1b");
    expect(text, "the columns are kept with no-break spaces").not.toContain(" ");
  });

  it("colors a classDef node and makes its label an http link the host opens", async () => {
    const el = await renderAssistant(STYLED);
    expect(el.querySelector('markdown-block code span[style*="rgb("]')).not.toBeNull();
    const link = el.querySelector("markdown-block code a.ansi-link");
    expect(link?.getAttribute("data-href")).toBe("https://example.com/docs");
    expect(link?.hasAttribute("href")).toBe(false);
    expect(link?.textContent).toContain("Docs");
    expect(link?.textContent ?? "").not.toMatch(/[┌└│─]/);
  });

  it("does not make a link of a javascript: target and keeps the label as text", async () => {
    const el = await renderAssistant(
      '```mermaid\nflowchart LR\n  A[Docs] --> B\n  click A "javascript:alert(1)"\n```',
    );
    expect(el.querySelector("markdown-block a")).toBeNull();
    expect(
      codes(el)
        .map((c) => c.textContent)
        .join("\n"),
    ).toContain("Docs");
  });

  it("leaves the colors out in a high contrast theme but keeps the link", async () => {
    document.body.classList.add("vscode-high-contrast");
    const el = await renderAssistant(STYLED);
    expect(el.querySelector('markdown-block code span[style*="rgb("]')).toBeNull();
    expect(el.querySelector("markdown-block code a.ansi-link")).not.toBeNull();
  });

  it("leaves inline code the transformer did not write alone, even with escape sequences in it", async () => {
    const el = await renderAssistant("see `\x1b[31mred\x1b[0m` here");
    expect(
      codes(el)
        .map((c) => c.textContent)
        .join(""),
    ).toBe("\x1b[31mred\x1b[0m");
  });
});

describe("styleMermaidRow", () => {
  it("restyles a marked <code> once: the restyled row no longer starts with the mark", () => {
    const code = document.createElement("code");
    code.textContent = `${MERMAID_ROW_MARK}\x1b[36m──▶\x1b[0m`;
    expect(styleMermaidRow(code)).toBe(true);
    expect(code.textContent).toBe("──▶");
    expect(styleMermaidRow(code)).toBe(false);
  });
});

describe("webview wiring", () => {
  it("installs the row styles before linkify, so linkify sees the restyled rows", () => {
    const entry = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "webview-entry.ts"),
      "utf-8",
    );
    const styles = entry.indexOf("installMermaidRowStyles(ui)");
    const linkify = entry.indexOf("installLinkify(ui");
    expect(styles).toBeGreaterThan(-1);
    expect(styles).toBeLessThan(linkify);
  });
});
