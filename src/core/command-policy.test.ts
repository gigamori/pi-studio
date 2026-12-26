import { describe, expect, it } from "vitest";
import { BUILTIN_COMMAND_LABELS, classifyCommandLabel } from "./command-policy.ts";

describe("classifyCommandLabel", () => {
  it.each([
    ["role-pick", { kind: "rolePick" }],
    ["/checkpoint", { kind: "checkpoint", arg: undefined }],
    ["/checkpoint before refactor", { kind: "checkpoint", arg: "before refactor" }],
    ["/bash", { kind: "bash", name: "bash", command: undefined }],
    ["/bash!", { kind: "bash", name: "bash!", command: undefined }],
    ["/bash ls -la", { kind: "bash", name: "bash", command: "ls -la" }],
    ["/bash! git status", { kind: "bash", name: "bash!", command: "git status" }],
    ["/bash\nls", { kind: "bash", name: "bash", command: "ls" }],
    ["/bash\tls", { kind: "bash", name: "bash", command: "ls" }],
    ["/model claude", { kind: "arg", name: "model", rest: "claude" }],
    ["/models foo", { kind: "arg", name: "models", rest: "foo" }],
    ["/login anthropic", { kind: "arg", name: "login", rest: "anthropic" }],
    ["/export  C:/x", { kind: "arg", name: "export", rest: "C:/x" }],
    [
      "/import /path/to/session.jsonl",
      { kind: "arg", name: "import", rest: "/path/to/session.jsonl" },
    ],
    ["/name", { kind: "name", arg: undefined }],
    ["/name My session", { kind: "name", arg: "My session" }],
    ["/hotkeys", { kind: "hotkeys" }],
    ["/hotkeys extra", { kind: "hotkeys" }],
    ["/thinking", { kind: "thinking", arg: undefined }],
    ["/thinking high", { kind: "thinking", arg: "high" }],
    ["/subagent", { kind: "insert", label: "/subagent" }],
    ["/@reviewer", { kind: "insert", label: "/@reviewer" }],
    ["/settings", { kind: "default", label: "/settings" }],
    ["/kanban", { kind: "default", label: "/kanban" }],
    ["/skill:wiki-query", { kind: "default", label: "/skill:wiki-query" }],
    ["/BASH ls", { kind: "default", label: "/BASH ls" }],
  ])("reads %j", (label, expected) => {
    expect(classifyCommandLabel(label)).toEqual(expected);
  });

  it("trims the label first", () => {
    expect(classifyCommandLabel("  /new  ")).toEqual({ kind: "builtin", name: "/new" });
    expect(classifyCommandLabel("\u3000/bash ls")).toEqual({
      kind: "bash",
      name: "bash",
      command: "ls",
    });
  });

  it("reads every built-in label as that built-in", () => {
    for (const name of BUILTIN_COMMAND_LABELS) {
      expect(classifyCommandLabel(name)).toEqual({ kind: "builtin", name });
    }
  });

  it("reads a built-in with an argument it does not take as a default command", () => {
    expect(classifyCommandLabel("/new now")).toEqual({ kind: "default", label: "/new now" });
  });
});
