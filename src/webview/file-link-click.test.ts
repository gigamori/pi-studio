// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fileLinkAction,
  markdownLinkTarget,
  openFileDownload,
  resolveFileLinkClick,
  resolveMarkdownLinkClick,
} from "./file-link-click.ts";

function span(attrs: Record<string, string>): HTMLElement {
  const el = document.createElement("span");
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

describe("resolveFileLinkClick", () => {
  it("resolves a plain data-path element", () => {
    const el = span({ "data-path": "src/webview/renderers.ts" });
    expect(resolveFileLinkClick(el)).toEqual({
      path: "src/webview/renderers.ts",
      line: undefined,
      col: undefined,
    });
  });

  it("resolves data-line and data-col alongside data-path", () => {
    const el = span({
      "data-path": "src/webview/renderers.ts",
      "data-line": "244",
      "data-col": "12",
    });
    expect(resolveFileLinkClick(el)).toEqual({
      path: "src/webview/renderers.ts",
      line: 244,
      col: 12,
    });
  });

  it("walks up via closest() when the click lands on a nested child", () => {
    const el = span({ "data-path": "config.ts" });
    const child = document.createElement("em");
    el.appendChild(child);
    expect(resolveFileLinkClick(child)).toEqual({
      path: "config.ts",
      line: undefined,
      col: undefined,
    });
  });

  it("returns null when the target has no data-path ancestor", () => {
    const el = document.createElement("span");
    expect(resolveFileLinkClick(el)).toBeNull();
  });

  it("returns null for a non-Element target (e.g. a text node or null)", () => {
    expect(resolveFileLinkClick(null)).toBeNull();
    expect(resolveFileLinkClick(document.createTextNode("hi"))).toBeNull();
  });

  it("ignores a non-numeric or non-positive data-line/data-col (malformed attribute)", () => {
    const el = span({ "data-path": "config.ts", "data-line": "abc", "data-col": "-1" });
    expect(resolveFileLinkClick(el)).toEqual({
      path: "config.ts",
      line: undefined,
      col: undefined,
    });
  });
});

describe("what a click on a file link does", () => {
  const link = { path: "出力/売上 #1.xlsx", line: 3, col: undefined };

  it("asks the host to open the file without downloads (VS Code, Power access)", () => {
    expect(fileLinkAction(link)).toEqual({
      kind: "open_file",
      path: "出力/売上 #1.xlsx",
      line: 3,
      col: undefined,
    });
  });

  it("downloads the file through the session the page shows on a Restricted access page", () => {
    expect(
      fileLinkAction(link, { filesPath: "/p/8201/w/abc/files/", sessionId: "session-1" }),
    ).toEqual({
      kind: "download",
      url: "/p/8201/w/abc/files/session-1?path=%E5%87%BA%E5%8A%9B%2F%E5%A3%B2%E4%B8%8A%20%231.xlsx",
    });
  });

  it("does nothing on a Restricted access page that does not know its session yet", () => {
    expect(fileLinkAction(link, { filesPath: "/files/", sessionId: undefined })).toBeUndefined();
  });

  it("opens a download in a tab of its own, so a refusal leaves the chat's page", () => {
    const clicked: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this);
      });

    openFileDownload(document, "/files/session-1?path=a.xlsx");

    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.getAttribute("href")).toBe("/files/session-1?path=a.xlsx");
    expect(clicked[0]!.target).toBe("_blank");
    expect(clicked[0]!.hasAttribute("download")).toBe(true);
    expect(clicked[0]!.isConnected).toBe(false);
    click.mockRestore();
  });
});

describe("markdownLinkTarget", () => {
  const file = (path: string, line?: number, col?: number) => ({
    kind: "file",
    path,
    line,
    col,
  });

  it.each([
    ["src/a.ts", file("src/a.ts")],
    ["./src/a.ts", file("./src/a.ts")],
    ["../guide.md", file("../guide.md")],
    ["README.md", file("README.md")],
    ["/etc/hosts", file("/etc/hosts")],
    ["~/notes/a.md", file("~/notes/a.md")],
  ])("a path that names a file: %s", (href, expected) => {
    expect(markdownLinkTarget(href)).toEqual(expected);
  });

  it.each([
    ["src/a.ts:12", file("src/a.ts", 12)],
    ["src/a.ts:12:3", file("src/a.ts", 12, 3)],
    ["src/a.ts:12-15", file("src/a.ts", 12)],
    ["src/a.ts#L12", file("src/a.ts", 12)],
    ["src/a.ts#L12C3", file("src/a.ts", 12, 3)],
    ["src/a.ts#L12-L15", file("src/a.ts", 12)],
    ["src/a.ts#L12-15", file("src/a.ts", 12)],
    ["src/a.ts#l12c3-l15c9", file("src/a.ts", 12, 3)],
    ["src/a.ts#usage", file("src/a.ts")],
    ["src/a.ts?plain=1#L7", file("src/a.ts", 7)],
    ["src/a.ts?q", file("src/a.ts")],
    ["src/a.ts#L0", file("src/a.ts")],
  ])("the line of a file link: %s", (href, expected) => {
    expect(markdownLinkTarget(href)).toEqual(expected);
  });

  it("takes the fragment's line before the path's", () => {
    expect(markdownLinkTarget("src/a.ts:3#L9")).toEqual(file("src/a.ts:3", 9));
  });

  it.each([
    ["C:/Users/me/a.ts", file("C:/Users/me/a.ts")],
    ["C:%5CUsers%5Cme%5Ca.ts", file("C:\\Users\\me\\a.ts")],
    ["c:%5cusers%5ca.ts:4", file("c:\\users\\a.ts", 4)],
    ["C:\\Users\\me\\a.ts", file("C:\\Users\\me\\a.ts")],
    ["file:///C:/Users/me/a.ts", file("C:/Users/me/a.ts")],
    ["file:///C:/Users/me/a.ts#L5", file("C:/Users/me/a.ts", 5)],
    ["file:///home/me/a.ts", file("/home/me/a.ts")],
    ["file://localhost/home/me/a.ts", file("/home/me/a.ts")],
    ["FILE:///home/me/a.ts", file("/home/me/a.ts")],
  ])("an absolute path: %s", (href, expected) => {
    expect(markdownLinkTarget(href)).toEqual(expected);
  });

  it.each([
    ["file://server/share/a.ts"],
    ["http://example.com/a.md"],
    ["HTTP://example.com/a.md"],
    ["https://example.com/a.md"],
    ["mailto:me@example.com"],
    ["vscode://file/a.ts"],
    ["//host/a.ts"],
    ["C:foo"],
    ["?q=1"],
  ])("a link that is not a file of this workspace: %s", (href) => {
    expect(markdownLinkTarget(href)).toEqual({ kind: "other" });
  });

  it.each([[""], ["#"], ["#usage"], ["#x"]])("a link inside the page: %j", (href) => {
    expect(markdownLinkTarget(href)).toEqual({ kind: "in-page" });
  });

  it("restores percent-encoding", () => {
    expect(markdownLinkTarget("docs/%E6%97%A5%E6%9C%AC%E8%AA%9E.md")).toEqual(
      file("docs/日本語.md"),
    );
    expect(markdownLinkTarget("docs/my%20file.md#L3")).toEqual(file("docs/my file.md", 3));
    expect(markdownLinkTarget("docs/a%23b.md")).toEqual(file("docs/a#b.md"));
  });

  it("keeps a path whose percent-encoding is broken as it is", () => {
    expect(markdownLinkTarget("docs/100%.md")).toEqual(file("docs/100%.md"));
  });
});

describe("resolveMarkdownLinkClick", () => {
  function transcript(html: string): { root: HTMLElement; block: HTMLElement } {
    const root = document.createElement("div");
    root.innerHTML = `<markdown-block>${html}</markdown-block>`;
    document.body.appendChild(root);
    return { root, block: root.firstElementChild as HTMLElement };
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("resolves a link of the transcript's markdown to its file", () => {
    const { root, block } = transcript('<p><a href="src/a.ts#L9" target="_blank">a</a></p>');
    expect(resolveMarkdownLinkClick(block.querySelector("a"), root)).toEqual({
      kind: "file",
      link: { path: "src/a.ts", line: 9, col: undefined },
    });
  });

  it("resolves a click on an element inside the link", () => {
    const { root, block } = transcript('<p><a href="src/a.ts"><code>a</code></a></p>');
    expect(resolveMarkdownLinkClick(block.querySelector("code"), root)).toEqual({
      kind: "file",
      link: { path: "src/a.ts", line: undefined, col: undefined },
    });
  });

  it("resolves a link inside the page as in-page", () => {
    const { root, block } = transcript('<p><a href="#usage">u</a></p>');
    expect(resolveMarkdownLinkClick(block.querySelector("a"), root)).toEqual({ kind: "in-page" });
  });

  it("leaves a link to another place alone", () => {
    const { root, block } = transcript('<p><a href="https://example.com/">e</a></p>');
    expect(resolveMarkdownLinkClick(block.querySelector("a"), root)).toBeNull();
  });

  it("leaves a block outside the transcript (an overlay) alone", () => {
    const { block } = transcript('<p><a href="src/a.ts">a</a></p>');
    const root = document.createElement("div");
    document.body.appendChild(root);
    expect(resolveMarkdownLinkClick(block.querySelector("a"), root)).toBeNull();
  });

  it("leaves the anchors that are not markdown links alone", () => {
    const { root, block } = transcript(
      '<p><a href="src/a.ts" data-href="https://x.test/">ansi</a><a href="src/a.ts" download>d</a></p>',
    );
    for (const a of Array.from(block.querySelectorAll("a"))) {
      expect(resolveMarkdownLinkClick(a, root)).toBeNull();
    }
  });

  it("leaves an anchor outside any markdown block alone", () => {
    const root = document.createElement("div");
    root.innerHTML = '<a href="src/a.ts">card</a>';
    document.body.appendChild(root);
    expect(resolveMarkdownLinkClick(root.querySelector("a"), root)).toBeNull();
  });

  it("leaves the target text after a link (.pi-link-target) alone", () => {
    const { root, block } = transcript(
      '<p><a href="src/a.ts">a</a><span class="pi-link-target"> (src/a.ts)</span></p>',
    );
    expect(resolveMarkdownLinkClick(block.querySelector(".pi-link-target"), root)).toBeNull();
  });

  it("returns null for a non-Element target and for no root", () => {
    const { block } = transcript('<p><a href="src/a.ts">a</a></p>');
    expect(resolveMarkdownLinkClick(null, block)).toBeNull();
    expect(resolveMarkdownLinkClick(block.querySelector("a"), undefined)).toBeNull();
  });
});
