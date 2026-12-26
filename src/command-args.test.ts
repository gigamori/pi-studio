import { describe, expect, it } from "vitest";
import { exportTargetForPath, parsePathArgument, resolveTypedPath } from "./command-args.ts";

describe("parsePathArgument", () => {
  it("takes an unquoted path up to the first whitespace", () => {
    expect(parsePathArgument(" out/session.jsonl")).toBe("out/session.jsonl");
    expect(parsePathArgument("a.html  trailing words")).toBe("a.html");
  });

  it("takes a quoted path whole, spaces included, with either quote", () => {
    expect(parsePathArgument(' "my dir/a b.jsonl" ignored')).toBe("my dir/a b.jsonl");
    expect(parsePathArgument(" 'my dir/a b.jsonl'")).toBe("my dir/a b.jsonl");
  });

  it("returns undefined for no argument, an empty quote and an unclosed quote", () => {
    expect(parsePathArgument("")).toBeUndefined();
    expect(parsePathArgument("   ")).toBeUndefined();
    expect(parsePathArgument(' ""')).toBeUndefined();
    expect(parsePathArgument(' "unclosed path')).toBeUndefined();
  });
});

describe("exportTargetForPath", () => {
  it("exports JSONL for a .jsonl path of any case, as the pi CLI does", () => {
    expect(exportTargetForPath("/out/s.jsonl")).toEqual({ kind: "jsonl", path: "/out/s.jsonl" });
    expect(exportTargetForPath("/out/S.JSONL")).toEqual({ kind: "jsonl", path: "/out/S.JSONL" });
  });

  it("exports HTML for any other extension and leaves the path alone", () => {
    expect(exportTargetForPath("/out/s.html")).toEqual({ kind: "html", path: "/out/s.html" });
    expect(exportTargetForPath("/out/s.txt")).toEqual({ kind: "html", path: "/out/s.txt" });
  });

  it("exports HTML and adds .html to a path with no extension", () => {
    expect(exportTargetForPath("/out/session")).toEqual({
      kind: "html",
      path: "/out/session.html",
    });
    expect(exportTargetForPath("/out.d/session")).toEqual({
      kind: "html",
      path: "/out.d/session.html",
    });
  });
});

describe("resolveTypedPath", () => {
  it("resolves a relative path from the given directory, not from the process", () => {
    const resolved = resolveTypedPath("out/a.jsonl", process.cwd());
    expect(resolved.replace(/\\/g, "/")).toBe(`${process.cwd().replace(/\\/g, "/")}/out/a.jsonl`);
  });

  it("keeps an absolute path as it is", () => {
    const absolute = process.platform === "win32" ? "C:\\x\\a.jsonl" : "/x/a.jsonl";
    expect(resolveTypedPath(absolute, "/elsewhere")).toBe(absolute);
  });
});
