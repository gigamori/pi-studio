import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  Uri: {
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
  },
}));

import { getHtml } from "./webview-html.ts";

function makeFakeWebview(): any {
  return {
    asWebviewUri: (u: unknown) => u,
    cspSource: "vscode-resource:",
  };
}

describe("getHtml bakes the surface kind it was called with", () => {
  it("bakes __PI_SURFACE_KIND__ as editor when built for the editor surface", () => {
    const html = getHtml(
      makeFakeWebview(),
      { fsPath: "/ext" } as any,
      "surface-1",
      "tab-1",
      "editor",
      true,
    );

    expect(html).toContain('window.__PI_SURFACE_KIND__ = "editor";');
  });

  it("bakes __PI_SURFACE_KIND__ as sidebar when built for the sidebar surface", () => {
    const html = getHtml(
      makeFakeWebview(),
      { fsPath: "/ext" } as any,
      "surface-1",
      "",
      "sidebar",
      true,
    );

    expect(html).toContain('window.__PI_SURFACE_KIND__ = "sidebar";');
  });
});

describe("getHtml img-src follows allowRemoteImages", () => {
  function policyOf(allowRemoteImages: boolean): string {
    const html = getHtml(
      makeFakeWebview(),
      { fsPath: "/ext" } as any,
      "surface-1",
      "tab-1",
      "editor",
      allowRemoteImages,
    );
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(csp, "the page must carry a Content-Security-Policy meta").not.toBe("");
    return csp;
  }

  function imgSrcOf(allowRemoteImages: boolean): string {
    const directive = policyOf(allowRemoteImages)
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("img-src "));
    expect(directive, "the policy must carry an img-src directive").toBeDefined();
    return directive!;
  }

  it("lists data: and https: sources when remote images are allowed", () => {
    expect(imgSrcOf(true)).toBe("img-src vscode-resource: data: https:");
  });

  it("drops https: and keeps the view's own and data: sources when they are not", () => {
    expect(imgSrcOf(false)).toBe("img-src vscode-resource: data:");
  });

  it("changes nothing else in the policy", () => {
    const strip = (policy: string) =>
      policy
        .replace(/nonce-[A-Za-z0-9]+/, "nonce-N")
        .replace(/img-src [^;]*;?/, "")
        .trim();

    expect(strip(policyOf(false))).toBe(strip(policyOf(true)));
  });
});
