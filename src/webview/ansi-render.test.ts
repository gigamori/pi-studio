// @vitest-environment happy-dom
import { hyperlink } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { ansiColorCss, ansiNodes, isHighContrast, renderAnsi, runStyle } from "./ansi-render.ts";
import { parseAnsiRuns, type StyledRun } from "./ansi-strip.ts";

const base: StyledRun = {
  text: "x",
  reverse: false,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  strike: false,
};

describe("ansiColorCss", () => {
  it("maps the 16 ANSI colors to the VS Code terminal variables with a default behind each", () => {
    expect(ansiColorCss({ kind: "palette", index: 1 })).toBe(
      "var(--vscode-terminal-ansiRed, #cd3131)",
    );
    expect(ansiColorCss({ kind: "palette", index: 8 })).toBe(
      "var(--vscode-terminal-ansiBrightBlack, #666666)",
    );
    expect(ansiColorCss({ kind: "palette", index: 15 })).toBe(
      "var(--vscode-terminal-ansiBrightWhite, #e5e5e5)",
    );
  });

  it("maps the 6x6x6 color cube of the 256-color palette to rgb()", () => {
    expect(ansiColorCss({ kind: "palette", index: 16 })).toBe("rgb(0,0,0)");
    expect(ansiColorCss({ kind: "palette", index: 21 })).toBe("rgb(0,0,255)");
    expect(ansiColorCss({ kind: "palette", index: 196 })).toBe("rgb(255,0,0)");
    expect(ansiColorCss({ kind: "palette", index: 231 })).toBe("rgb(255,255,255)");
    expect(ansiColorCss({ kind: "palette", index: 110 })).toBe("rgb(135,175,215)");
  });

  it("maps the gray ramp of the 256-color palette to rgb()", () => {
    expect(ansiColorCss({ kind: "palette", index: 232 })).toBe("rgb(8,8,8)");
    expect(ansiColorCss({ kind: "palette", index: 255 })).toBe("rgb(238,238,238)");
  });

  it("passes a truecolor through as rgb()", () => {
    expect(ansiColorCss({ kind: "rgb", r: 1, g: 2, b: 3 })).toBe("rgb(1,2,3)");
  });
});

describe("runStyle", () => {
  it("is empty for plain text", () => {
    expect(runStyle(base)).toBe("");
  });

  it("sets the foreground and background of a colored run", () => {
    const run: StyledRun = {
      ...base,
      fg: { kind: "rgb", r: 1, g: 2, b: 3 },
      bg: { kind: "palette", index: 196 },
    };
    expect(runStyle(run)).toBe("color:rgb(1,2,3);background-color:rgb(255,0,0);");
  });

  it("sets weight, slant and the text decorations", () => {
    expect(runStyle({ ...base, bold: true, italic: true })).toBe(
      "font-weight:bold;font-style:italic;",
    );
    expect(runStyle({ ...base, underline: true, strike: true })).toBe(
      "text-decoration:underline line-through;",
    );
  });

  it("fades a dim run", () => {
    expect(runStyle({ ...base, dim: true })).toBe("opacity:0.6;");
  });

  it("swaps the text and background colors of the card for a reversed run", () => {
    expect(runStyle({ ...base, reverse: true })).toBe(
      "color:var(--card, oklch(0.15 0 0));background-color:var(--foreground, oklch(0.9 0 0));",
    );
  });

  it("swaps the colors of a reversed run that has colors", () => {
    const run: StyledRun = {
      ...base,
      reverse: true,
      fg: { kind: "rgb", r: 1, g: 2, b: 3 },
      bg: { kind: "rgb", r: 4, g: 5, b: 6 },
    };
    expect(runStyle(run)).toBe("color:rgb(4,5,6);background-color:rgb(1,2,3);");
  });

  it("draws no color and no fading with noColor, and keeps attributes and the reversed cell", () => {
    const run: StyledRun = {
      ...base,
      bold: true,
      underline: true,
      dim: true,
      fg: { kind: "rgb", r: 1, g: 2, b: 3 },
      bg: { kind: "rgb", r: 4, g: 5, b: 6 },
    };
    expect(runStyle(run, { noColor: true })).toBe("font-weight:bold;text-decoration:underline;");
    expect(runStyle({ ...run, reverse: true }, { noColor: true })).toBe(
      "color:var(--card, oklch(0.15 0 0));background-color:var(--foreground, oklch(0.9 0 0));font-weight:bold;text-decoration:underline;",
    );
  });
});

describe("isHighContrast", () => {
  afterEach(() => {
    document.body.className = "";
    document.body.removeAttribute("data-vscode-theme-kind");
  });

  it("is false for a light or dark theme", () => {
    document.body.className = "vscode-dark";
    expect(isHighContrast()).toBe(false);
    document.body.className = "vscode-light";
    expect(isHighContrast()).toBe(false);
  });

  it("is true for either high contrast theme, by the class or by the attribute", () => {
    document.body.className = "vscode-high-contrast";
    expect(isHighContrast()).toBe(true);
    document.body.className = "vscode-high-contrast-light";
    expect(isHighContrast()).toBe(true);
    document.body.className = "";
    document.body.setAttribute("data-vscode-theme-kind", "vscode-high-contrast");
    expect(isHighContrast()).toBe(true);
    document.body.setAttribute("data-vscode-theme-kind", "vscode-high-contrast-light");
    expect(isHighContrast()).toBe(true);
  });
});

describe("ansiNodes in a high contrast theme", () => {
  afterEach(() => {
    document.body.className = "";
  });

  const text = "\x1b[38;2;1;2;3;48;5;17;1mx\x1b[0m \x1b[2my";

  it("draws no color and no dimming but keeps the attributes", () => {
    document.body.className = "vscode-high-contrast";
    const nodes = ansiNodes(text);
    const bold = nodes[0] as HTMLElement;
    expect(bold.style.color).toBe("");
    expect(bold.style.backgroundColor).toBe("");
    expect(bold.style.fontWeight).toBe("bold");
    expect(nodes.map((n) => n.nodeName)).toEqual(["SPAN", "#text", "#text"]);
  });

  it("draws the colors again when asked to, whatever the theme", () => {
    document.body.className = "vscode-high-contrast";
    const [node] = ansiNodes(text, { noColor: false });
    expect((node as HTMLElement).style.color).toBe("rgb(1, 2, 3)");
  });

  it("draws the colors in a theme that is not high contrast", () => {
    document.body.className = "vscode-dark";
    const [node] = ansiNodes(text);
    expect((node as HTMLElement).style.color).toBe("rgb(1, 2, 3)");
  });

  it("keeps the reversed cell and a link", () => {
    document.body.className = "vscode-high-contrast";
    const nodes = ansiNodes("\x1b[7mc\x1b[27m\x1b]8;;https://example.test\x07l\x1b]8;;\x07");
    expect((nodes[0] as HTMLElement).className).toBe("ansi-reverse");
    expect((nodes[1] as HTMLElement).getAttribute("data-href")).toBe("https://example.test");
  });
});

describe("ansiNodes", () => {
  it("returns a text node for plain text and a span for a styled run", () => {
    const nodes = ansiNodes("a\x1b[38;2;1;2;3mb\x1b[0mc");
    expect(nodes.map((n) => n.nodeName)).toEqual(["#text", "SPAN", "#text"]);
    expect(nodes.map((n) => n.textContent)).toEqual(["a", "b", "c"]);
  });

  it("gives a reversed run the ansi-reverse class", () => {
    const [node] = ansiNodes("\x1b[7mx");
    expect((node as HTMLElement).className).toBe("ansi-reverse");
  });

  it("keeps the colors of a run on the span", () => {
    const [node] = ansiNodes("\x1b[38;2;1;2;3;1mx");
    const span = node as HTMLElement;
    expect(span.style.color).toBe("rgb(1, 2, 3)");
    expect(span.style.fontWeight).toBe("bold");
  });

  it("leaves reverse video out when asked, and keeps the colors", () => {
    const nodes = ansiNodes("a\x1b[7mb\x1b[27m\x1b[38;2;1;2;3mc", { reverse: false });
    expect(nodes.map((n) => n.nodeName)).toEqual(["#text", "#text", "SPAN"]);
    expect((nodes[2] as HTMLElement).style.color).toBe("rgb(1, 2, 3)");
    expect(nodes.map((n) => n.textContent).join("")).toBe("abc");
  });

  it("makes an anchor of an http link, carrying the target in data-href and title and no href", () => {
    const nodes = ansiNodes(
      "see \x1b]8;;https://example.test/login\x1b\\the page\x1b]8;;\x1b\\ now",
    );
    expect(nodes.map((n) => n.nodeName)).toEqual(["#text", "A", "#text"]);
    const a = nodes[1] as HTMLElement;
    expect(a.textContent).toBe("the page");
    expect(a.getAttribute("data-href")).toBe("https://example.test/login");
    expect(a.getAttribute("title")).toBe("https://example.test/login");
    expect(a.hasAttribute("href")).toBe(false);
    expect(a.className).toBe("ansi-link");
    expect(a.style.textDecoration).toContain("underline");
    expect(a.style.cursor).toBe("pointer");
  });

  it("reads the hyperlink pi-tui writes", () => {
    const host = document.createElement("div");
    renderAnsi(host, `open ${hyperlink("here", "https://example.test/x")}`);
    expect(host.querySelector("a")?.getAttribute("data-href")).toBe("https://example.test/x");
    expect(host.textContent).toBe("open here");
  });

  it("makes one anchor per wrapped line of one URL, each with the whole URL as its target", () => {
    const url = "https://example.test/oauth?state=abcdef";
    const lines = [
      `\x1b]8;;${url}\x1b\\https://example.test/oau\x1b]8;;\x1b\\`,
      `\x1b]8;;${url}\x1b\\th?state=abcdef\x1b]8;;\x1b\\`,
    ];
    const host = document.createElement("div");
    renderAnsi(host, lines.join("\n"));
    const anchors = Array.from(host.querySelectorAll("a"));
    expect(anchors.map((a) => a.getAttribute("data-href"))).toEqual([url, url]);
    expect(host.textContent).toBe("https://example.test/oau\nth?state=abcdef");
  });

  it("shows a link to anything but http or https as its plain text", () => {
    for (const target of ["javascript:alert(1)", "file:///etc/passwd", "command:x", "not a url"]) {
      const host = document.createElement("div");
      renderAnsi(host, `\x1b]8;;${target}\x07text\x1b]8;;\x07`);
      expect(host.querySelector("a")).toBeNull();
      expect(host.innerHTML).not.toContain("data-href");
      expect(host.textContent).toBe("text");
    }
  });

  it("gives a linked reversed run both of its classes", () => {
    const [node] = ansiNodes("\x1b]8;;https://example.test\x07\x1b[38;2;1;2;3;7mx\x1b]8;;\x07");
    const a = node as HTMLElement;
    expect(a.nodeName).toBe("A");
    expect(a.className).toBe("ansi-reverse ansi-link");
  });

  it("builds a line from text nodes, never from markup in the line", () => {
    const host = document.createElement("div");
    renderAnsi(host, "\x1b[31m<img src=x onerror=alert(1)>\x1b[0m<b>x</b>");
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("b")).toBeNull();
    expect(host.textContent).toBe("<img src=x onerror=alert(1)><b>x</b>");
  });

  it("shows the same text as the runs hold", () => {
    const text = "\x1b[1mbold\x1b[22m plain \x1b[4munder\x1b[0m\nnext";
    const host = document.createElement("div");
    renderAnsi(host, text);
    expect(host.textContent).toBe(
      parseAnsiRuns(text)
        .map((r) => r.text)
        .join(""),
    );
  });
});
