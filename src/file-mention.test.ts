import { beforeAll, describe, expect, it } from "vitest";
import {
  FILE_RESULT_LIMIT,
  FILE_SCAN_LIMIT,
  composeExcludePattern,
  rankFileMentions,
  withParentFolders,
} from "./file-mention.ts";

describe("composeExcludePattern", () => {
  it("keeps the node_modules exclusion when no setting is given", () => {
    expect(composeExcludePattern(undefined, undefined)).toBe("**/node_modules/**");
  });

  it("joins the enabled globs of files.exclude and search.exclude into one brace pattern", () => {
    const pattern = composeExcludePattern(
      { "**/.git": true, "**/.DS_Store": true },
      { "**/bower_components": true },
    );
    expect(pattern).toBe("{**/node_modules/**,**/.git,**/.DS_Store,**/bower_components}");
  });

  it("drops disabled globs and when-clause objects", () => {
    const pattern = composeExcludePattern({
      "**/.git": false,
      "**/*.js": { when: "$(basename).ts" },
      "**/dist": true,
    });
    expect(pattern).toBe("{**/node_modules/**,**/dist}");
  });

  it("collapses a glob listed in both settings", () => {
    const pattern = composeExcludePattern({ "**/node_modules": true }, { "**/node_modules": true });
    expect(pattern).toBe("{**/node_modules/**,**/node_modules}");
  });

  it("expands a brace group inside a glob so the outer brace list stays flat", () => {
    const pattern = composeExcludePattern({ "**/*.{js,map}": true });
    expect(pattern).toBe("{**/node_modules/**,**/*.js,**/*.map}");
  });

  it("skips a glob that still carries a comma or brace after expansion", () => {
    const pattern = composeExcludePattern({ "a,b": true, "{x": true, "**/ok": true });
    expect(pattern).toBe("{**/node_modules/**,**/ok}");
  });

  it("ignores a setting value that is not a plain object", () => {
    expect(composeExcludePattern("nope" as never, null)).toBe("**/node_modules/**");
  });
});

describe("rankFileMentions", () => {
  const FILES = [
    "docs/chat/panel.md",
    "src/chat-panel-provider.ts",
    "src/webview/chat.ts",
    "README.md",
    "src/a/b/c/deep-chat.ts",
  ];

  it("returns the entries nearest the top first for an empty query, whatever their input order", () => {
    expect(rankFileMentions(FILES, "", 3)).toEqual([
      "README.md",
      "src/chat-panel-provider.ts",
      "docs/chat/panel.md",
    ]);
  });

  it("ranks a file-name prefix, then a file-name substring, then a directory match", () => {
    expect(rankFileMentions(FILES, "chat")).toEqual([
      "src/webview/chat.ts",
      "src/chat-panel-provider.ts",
      "src/a/b/c/deep-chat.ts",
      "docs/chat/panel.md",
    ]);
  });

  it("matches a subsequence that is not a substring", () => {
    expect(rankFileMentions(FILES, "cpp")).toEqual(["src/chat-panel-provider.ts"]);
  });

  it("excludes a path in which the query is not a subsequence", () => {
    expect(rankFileMentions(FILES, "zzz")).toEqual([]);
  });

  it("is case-insensitive", () => {
    expect(rankFileMentions(FILES, "readme")).toEqual(["README.md"]);
  });

  it("puts the shorter path first when two paths score alike", () => {
    expect(rankFileMentions(["a/b/x.ts", "x.ts"], "x.ts")).toEqual(["x.ts", "a/b/x.ts"]);
  });

  it("keeps a contiguous path match ahead of a subsequence match", () => {
    expect(rankFileMentions(["src/c/h/a/t.ts", "docs/chat/x.md"], "chat")).toEqual([
      "docs/chat/x.md",
      "src/c/h/a/t.ts",
    ]);
  });

  it("caps the result at the given limit and defaults to the result limit", () => {
    const many = Array.from({ length: FILE_RESULT_LIMIT + 50 }, (_, i) => `f${i}.ts`);
    expect(rankFileMentions(many, "f").length).toBe(FILE_RESULT_LIMIT);
    expect(rankFileMentions(many, "f", 3).length).toBe(3);
  });

  it("exposes the scan limit that the host passes to findFiles", () => {
    expect(FILE_SCAN_LIMIT).toBe(5000);
    expect(FILE_RESULT_LIMIT).toBe(100);
  });
});

describe("withParentFolders", () => {
  it("adds each parent folder once, with a trailing slash", () => {
    const entries = withParentFolders(["src/webview/b.ts", "src/webview/c.ts", "src/a.ts", "z.ts"]);
    expect(entries.filter((e) => e.endsWith("/")).sort()).toEqual(["src/", "src/webview/"]);
    expect(entries.filter((e) => !e.endsWith("/")).sort()).toEqual([
      "src/a.ts",
      "src/webview/b.ts",
      "src/webview/c.ts",
      "z.ts",
    ]);
  });

  it("makes the folders of a POSIX absolute path, and not the root itself", () => {
    expect(withParentFolders(["/path/to/a.ts"]).filter((e) => e.endsWith("/"))).toEqual([
      "/path/",
      "/path/to/",
    ]);
  });

  it("makes no folder from a backslash path", () => {
    expect(withParentFolders(["C:\\ws\\a.ts"])).toEqual(["C:\\ws\\a.ts"]);
  });

  it("keeps a name that starts with @ or ! as it is", () => {
    const folders = withParentFolders(["@scope/pkg/a.json", "!bin/tool.sh"]).filter((e) =>
      e.endsWith("/"),
    );
    expect(folders.sort()).toEqual(["!bin/", "@scope/", "@scope/pkg/"]);
  });
});

describe("rankFileMentions with folders", () => {
  let entries: string[] = [];
  beforeAll(() => {
    entries = withParentFolders([
      "scripts/rc/x.ts",
      "src/a.ts",
      "src/webview/b.ts",
      "src/webview/deep/c.ts",
      "z.ts",
    ]);
  });

  it("lists the top level first for an empty query: depth, then length, then name", () => {
    expect(rankFileMentions(entries, "").slice(0, 6)).toEqual([
      "src/",
      "z.ts",
      "scripts/",
      "src/a.ts",
      "scripts/rc/",
      "src/webview/",
    ]);
  });

  it("offers a folder next to the files for a query without a slash", () => {
    const result = rankFileMentions(entries, "webv");
    expect(result[0]).toBe("src/webview/");
    expect(result).toContain("src/webview/b.ts");
  });

  it("searches inside the folder when the query ends in a slash, direct children first", () => {
    expect(rankFileMentions(entries, "src/")).toEqual([
      "src/a.ts",
      "src/webview/",
      "src/webview/b.ts",
      "src/webview/deep/",
      "src/webview/deep/c.ts",
    ]);
  });

  it("never offers the folder it searches in, nor anything outside it", () => {
    const result = rankFileMentions(entries, "src/");
    expect(result).not.toContain("src/");
    expect(result).not.toContain("scripts/rc/x.ts");
    expect(rankFileMentions(entries, "src/rc")).toEqual([]);
  });

  it("ranks the whole query against whole paths when the folder part names no listed folder", () => {
    expect(rankFileMentions(entries, "webview/b")).toEqual(["src/webview/b.ts"]);
    expect(rankFileMentions(entries, "./webview/b")).toEqual(["src/webview/b.ts"]);
    expect(rankFileMentions(entries, "view/")[0]).toBe("src/webview/");
    expect(rankFileMentions(entries, "nosuch/")).toEqual([]);
  });

  it("ranks the rest of the query inside the folder", () => {
    expect(rankFileMentions(entries, "src/web")).toEqual([
      "src/webview/",
      "src/webview/deep/",
      "src/webview/b.ts",
      "src/webview/deep/c.ts",
    ]);
    expect(rankFileMentions(entries, "src/webview/c")).toEqual(["src/webview/deep/c.ts"]);
  });

  it("matches the folder part without regard to case and ignores a leading ./", () => {
    expect(rankFileMentions(entries, "SRC/a")).toEqual(["src/a.ts"]);
    expect(rankFileMentions(entries, "./src/a")).toEqual(["src/a.ts"]);
  });

  it("looks inside a folder whose name starts with ./!", () => {
    const bang = withParentFolders(["!bin/tool.sh", "!bin/sub/x.sh"]);
    expect(rankFileMentions(bang, "./!bin/")).toEqual([
      "!bin/sub/",
      "!bin/tool.sh",
      "!bin/sub/x.sh",
    ]);
  });

  it("puts a folder before a file of the same score, then the shorter name", () => {
    const tie = withParentFolders(["abcd/x.ts", "a.ts"]);
    expect(rankFileMentions(tie, "a").slice(0, 2)).toEqual(["abcd/", "a.ts"]);
  });

  it("keeps the limit and counts folders in it", () => {
    const many = withParentFolders(
      Array.from({ length: FILE_RESULT_LIMIT + 20 }, (_, i) => `d${i}/f.ts`),
    );
    const result = rankFileMentions(many, "");
    expect(result).toHaveLength(FILE_RESULT_LIMIT);
    expect(result.some((e) => e.endsWith("/"))).toBe(true);
  });
});
