import { describe, it, expect } from "vitest";
import {
  extractSessionDir,
  collectNonCustomChildren,
  extractEntryText,
  formatToolCall,
} from "./session-tree-format.ts";

describe("extractSessionDir", () => {
  it("returns the directory part for posix paths", () => {
    expect(extractSessionDir("/home/user/sessions/abc.jsonl")).toBe("/home/user/sessions");
  });

  it("returns the directory part for windows paths", () => {
    expect(extractSessionDir("C:\\sessions\\abc.jsonl")).toBe("C:\\sessions");
  });

  it("returns '.' when there is no separator", () => {
    expect(extractSessionDir("abc.jsonl")).toBe(".");
  });
});

describe("collectNonCustomChildren", () => {
  it("keeps non-custom nodes as-is", () => {
    const nodes = [{ entry: { type: "message" }, children: [] }];
    expect(collectNonCustomChildren(nodes)).toEqual(nodes);
  });

  it("flattens custom nodes transparently onto their children", () => {
    const child = { entry: { type: "message" }, children: [] };
    const nodes = [{ entry: { type: "custom" }, children: [child] }];
    expect(collectNonCustomChildren(nodes)).toEqual([child]);
  });

  it("recurses through nested custom nodes", () => {
    const leaf = { entry: { type: "message" }, children: [] };
    const nodes = [
      { entry: { type: "custom" }, children: [{ entry: { type: "custom" }, children: [leaf] }] },
    ];
    expect(collectNonCustomChildren(nodes)).toEqual([leaf]);
  });
});

describe("extractEntryText", () => {
  it("returns plain string content for a message", () => {
    expect(extractEntryText({ type: "message", message: { role: "user", content: "hi" } })).toBe(
      "hi",
    );
  });

  it("formats a bash execution entry", () => {
    expect(
      extractEntryText({ type: "message", message: { role: "bashExecution", command: "ls -la" } }),
    ).toBe("[bash: ls -la]");
  });

  it("renders toolCall blocks when there is no text", () => {
    const entry = {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", name: "read", arguments: { file_path: "/a/b.ts" } }],
      },
    };
    expect(extractEntryText(entry)).toBe("[read: /a/b.ts]");
  });

  it("labels non-message entry types", () => {
    expect(extractEntryText({ type: "compaction", preservedTokens: 42 })).toBe(
      "[compaction: 42tok]",
    );
  });
});

describe("formatToolCall", () => {
  it("formats a bash tool call", () => {
    expect(formatToolCall("bash", { command: "echo hi" })).toBe("[bash: echo hi]");
  });

  it("shortens paths for write", () => {
    expect(formatToolCall("write", { file_path: "/a/b/c.ts" })).toBe("[write: c.ts]");
  });

  it("falls back to a JSON preview for unknown tools", () => {
    expect(formatToolCall("mystery", { a: 1 })).toBe(`[mystery: "a":1}]`);
  });
});
