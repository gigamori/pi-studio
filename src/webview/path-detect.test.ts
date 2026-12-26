import { describe, expect, it } from "vitest";
import { detectPaths } from "./path-detect.ts";

describe("detectPaths — positive matches", () => {
  it("slash-form relative path with extension", () => {
    const r = detectPaths("see src/webview/renderers.ts for details");
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({
      path: "src/webview/renderers.ts",
      line: undefined,
      col: undefined,
    });
  });

  it("path with line number", () => {
    const r = detectPaths("src/webview/renderers.ts:244");
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({ path: "src/webview/renderers.ts", line: 244, col: undefined });
  });

  it("path with line and column", () => {
    const r = detectPaths("src/webview/renderers.ts:244:12");
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({ path: "src/webview/renderers.ts", line: 244, col: 12 });
  });

  it("bare filename (no directory prefix)", () => {
    const r = detectPaths("edited config.ts just now");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("config.ts");
  });

  it("leading ./ relative form", () => {
    const r = detectPaths("run ./relative/path/foo.py");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("./relative/path/foo.py");
  });

  it("leading ../ relative form", () => {
    const r = detectPaths("check ../../up/dir/bar.rs please");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("../../up/dir/bar.rs");
  });

  it("sentence-final period is trimmed", () => {
    const r = detectPaths("See renderers.ts. Then continue.");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("renderers.ts");
  });

  it("parenthesized path (no path chars in the class touch the parens)", () => {
    const r = detectPaths("(see renderers.ts)");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("renderers.ts");
  });

  it("multi-dot filename, last segment is the extension", () => {
    const r = detectPaths("bundled via next.config.mjs");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("next.config.mjs");
  });

  it("uppercase extension matches case-insensitively", () => {
    const r = detectPaths("top-level README.MD file");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("README.MD");
  });

  it("trailing comma is naturally excluded (not in the token char class)", () => {
    const r = detectPaths("in renderers.ts, and also elsewhere");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("renderers.ts");
  });

  it("Windows backslash workspace-relative path (no drive letter)", () => {
    const r = detectPaths("open src\\webview\\renderers.ts to see it");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("src\\webview\\renderers.ts");
  });

  it("multiple paths in one string", () => {
    const r = detectPaths("compare a/foo.ts against b/bar.ts:10");
    expect(r).toHaveLength(2);
    expect(
      r[0]!.path,
      "the colon after the drive letter is outside the token char class, so the match starts after it; the host then fails to resolve the fragment rather than opening the wrong file",
    ).toBe("a/foo.ts");
    expect(r[1]!).toMatchObject({ path: "b/bar.ts", line: 10 });
  });
});

describe("detectPaths — false-positive guards", () => {
  it("directory with no extension is not matched", () => {
    expect(detectPaths("look under src/webview")).toHaveLength(0);
  });

  it("decimal-looking numbers are not matched (numeric final segment)", () => {
    expect(detectPaths("see version 3.10.2 release notes")).toHaveLength(0);
  });

  it("an extensionless special filename does not match (Makefile)", () => {
    expect(detectPaths("edit the Makefile directly")).toHaveLength(0);
  });

  it("a dotfile does not match (.gitignore)", () => {
    expect(detectPaths("check .gitignore")).toHaveLength(0);
  });

  it("URL path components are not matched (guarded by preceding '://')", () => {
    expect(detectPaths("fetch https://example.com/readme.md now")).toHaveLength(0);
  });

  it("compound extension with an unrecognized final segment is fully rejected", () => {
    expect(detectPaths("backup at renderers.ts.bak")).toHaveLength(0);
  });
});

describe("detectPaths — inputs the rule cannot separate", () => {
  it("proper nouns shaped like a bare filename DO match", () => {
    const r = detectPaths("built with Node.js and Next.js");
    expect(
      r.map((p) => p.path),
      "these are not files; the bare-filename form cannot exclude them without a name whitelist, so the false positive is the behaviour under test",
    ).toEqual(["Node.js", "Next.js"]);
  });

  it("Windows drive-letter absolute paths keep the drive prefix", () => {
    const r = detectPaths("see C:\\Users\\dev\\.claude\\CLAUDE.md for rules");
    expect(r).toHaveLength(1);
    expect(
      r[0]!.path,
      "dropping the drive prefix hands the host a fragment that resolves to a different file or none",
    ).toBe("C:\\Users\\dev\\.claude\\CLAUDE.md");
  });
});

describe("detectPaths — anchor and leading-dot prefix", () => {
  const rows: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    [
      "home-relative dotted directory",
      "see ~/.pi/agent/settings.json",
      ["~/.pi/agent/settings.json"],
    ],
    [
      "drive-letter backslash path with a dotted segment",
      "see C:\\Users\\dev\\.claude\\CLAUDE.md",
      ["C:\\Users\\dev\\.claude\\CLAUDE.md"],
    ],
    ["drive-letter forward-slash path inside backticks", "`C:/x/.y/a.md`", ["C:/x/.y/a.md"]],
    ["MSYS-style drive path", "at /c/Users/dev/x.md", ["/c/Users/dev/x.md"]],
    ["absolute path with a dotted first segment", "at /.claude/x.md", ["/.claude/x.md"]],
    [
      "relative path with a dotted first segment",
      "edit .claude/rules/x.md",
      [".claude/rules/x.md"],
    ],
    ["dot-initial segment after ./", "edit ./.claude/x.md", ["./.claude/x.md"]],
    ["dot-initial segment after ../", "edit ../.claude/x.md", ["../.claude/x.md"]],
    ["brace expansion keeps only the tail", "docs/manual/{en,ja}/chat.md", ["chat.md"]],
    ["angle-bracket placeholder keeps only the tail", "<run dir>/01-survey.md", ["01-survey.md"]],
    ["URL path is not a file", "https://example.com/readme.md", []],
    ["dotted bare name is unchanged", "CLAUDE.local.md", ["CLAUDE.local.md"]],
    ["drive letter glued to a word gets no drive prefix", "abC:\\a.md", ["a.md"]],
    ["full-width bracket is a valid left boundary", "（/c/x.md）", ["/c/x.md"]],
    ["full-width corner bracket before ~/", "「~/a.md」", ["~/a.md"]],
    ["unlisted left boundary leaves the prefix off", "x=/etc/y.conf", ["etc/y.conf"]],
  ];

  it.each(rows)("%s", (_label, input, expected) => {
    expect(detectPaths(input).map((p) => p.path)).toEqual(expected);
  });

  it("the span covers the prefix and the line suffix", () => {
    const text = "open ~/.pi/a.json:12:3 now";
    const r = detectPaths(text);
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({ path: "~/.pi/a.json", line: 12, col: 3 });
    expect(text.slice(r[0]!.start, r[0]!.end)).toBe("~/.pi/a.json:12:3");
  });
});

describe("detectPaths — the broad option of a Restricted access page", () => {
  const BROAD = { broad: true } as const;
  const paths = (text: string, options = {}) => detectPaths(text, options).map((p) => p.path);

  it.each([
    "xlsx",
    "xls",
    "xlsm",
    "docx",
    "doc",
    "pptx",
    "ppt",
    "pdf",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "zip",
    "gz",
    "tgz",
    "7z",
    "parquet",
    "jsonl",
    "ipynb",
  ])("links a .%s file, which the default does not", (ext) => {
    const text = `saved out/result.${ext} for you`;
    expect(paths(text, BROAD)).toEqual([`out/result.${ext}`]);
    expect(paths(text)).toEqual([]);
  });

  it.each([
    ["at the ends of the text", "売上.xlsx", ["売上.xlsx"]],
    ["between spaces", "saved 売上.xlsx here", ["売上.xlsx"]],
    ["in inline code (the code element's text)", "`出力/売上_2024.xlsx`", ["出力/売上_2024.xlsx"]],
    ["in Japanese brackets", "「売上.xlsx」を作りました", ["売上.xlsx"]],
    ["in double brackets", "『報告書.docx』", ["報告書.docx"]],
    ["in full-width parentheses", "（図1.png）", ["図1.png"]],
    [
      "in parentheses and quotes",
      "(売上.xlsx) \"報告.pdf\" '図.png' [表.csv]",
      ["売上.xlsx", "報告.pdf", "図.png", "表.csv"],
    ],
    ["with a relative prefix", "見て ./出力/売上.xlsx", ["./出力/売上.xlsx"]],
    ["with a line number", "結果.py:12 を見て", ["結果.py"]],
  ])("links a word with Japanese in it that stands alone %s", (_name, text, expected) => {
    expect(paths(text, BROAD)).toEqual(expected);
  });

  it.each([
    ["that takes in the word before it", "ファイル売上.xlsxに保存"],
    ["followed by Japanese", "売上.xlsxに保存しました"],
    ["followed by a full stop", "保存先は 売上.xlsx。"],
    ["followed by a sentence's period", "saved 売上.xlsx."],
    ["after a Japanese comma", "保存しました、売上.xlsx"],
  ])("does not link a word with Japanese in it %s", (_name, text) => {
    expect(paths(text, BROAD).filter((p) => /[^\x20-\x7e]/u.test(p))).toEqual([]);
  });

  it("keeps the ASCII words' rules: an ASCII word next to Japanese is linked as before", () => {
    expect(paths("ファイルreport.pyを保存", BROAD)).toEqual(paths("ファイルreport.pyを保存"));
    expect(paths("see src/a.ts and b.md.", BROAD)).toEqual(["src/a.ts", "b.md"]);
  });

  it("links the whole word, not the ASCII part inside it", () => {
    expect(paths("saved 売上report.xlsx now", BROAD)).toEqual(["売上report.xlsx"]);
  });

  it("detects no word with Japanese in it without the option", () => {
    expect(paths("「売上.csv」 saved 結果.py and `出力/表.md`")).toEqual([]);
  });
});
