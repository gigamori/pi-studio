import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_LINE_ENDINGS_BYTES,
  classifyLineEndings,
  convertLineEndings,
  createLineEndingsExtension,
} from "./line-endings.ts";
import { comparablePath } from "./worktree-binding-core.ts";

const isWin = process.platform === "win32";
const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);

describe("classifyLineEndings", () => {
  it.each([
    ["lf", "a\nb\n", { kind: "lf" }],
    ["crlf", "a\r\nb\r\n", { kind: "crlf" }],
    ["crlf without a final break", "a\r\nb", { kind: "crlf" }],
    ["mixed with two CRLF and one LF", "a\r\nb\r\nc\n", { kind: "mixed", crlf: 2, lf: 1 }],
    ["mixed with one CRLF and two LF", "a\nb\nc\r\n", { kind: "mixed", crlf: 1, lf: 2 }],
    ["none for an empty file", "", { kind: "none" }],
    ["none for text without a break", "abc", { kind: "none" }],
    ["other for a CR alone", "a\rb\n", { kind: "other" }],
    ["other for a CR before a CRLF", "a\r\r\nb", { kind: "other" }],
    ["other for a CR at the end", "a\r\nb\r", { kind: "other" }],
  ])("tells %s", (_name, content, expected) => {
    expect(classifyLineEndings(text(content))).toEqual(expected);
  });

  it("skips UTF-16 by its BOM, in both byte orders, and any file with a NUL byte", () => {
    expect(classifyLineEndings(bytes(0xff, 0xfe, 0x61, 0x00, 0x0d, 0x00, 0x0a, 0x00))).toEqual({
      kind: "skip",
    });
    expect(classifyLineEndings(bytes(0xfe, 0xff, 0x00, 0x61, 0x00, 0x0d, 0x00, 0x0a))).toEqual({
      kind: "skip",
    });
    expect(classifyLineEndings(bytes(0x61, 0x00, 0x0d, 0x0a))).toEqual({ kind: "skip" });
    expect(classifyLineEndings(bytes(0x61, 0x0d, 0x0a))).toEqual({ kind: "crlf" });
  });

  it("counts the bytes of a UTF-8 file with a BOM and of a Shift_JIS file", () => {
    expect(classifyLineEndings(bytes(0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a))).toEqual({
      kind: "crlf",
    });
    expect(classifyLineEndings(bytes(0x93, 0xfa, 0x0d, 0x0a, 0x96, 0x7b, 0x0d, 0x0a))).toEqual({
      kind: "crlf",
    });
    expect(classifyLineEndings(bytes(0x93, 0xfa, 0x0a, 0x96, 0x7b, 0x0a))).toEqual({ kind: "lf" });
  });
});

describe("convertLineEndings", () => {
  it("turns every ending of a mixed text into CRLF without making a \\r\\r\\n", () => {
    const converted = convertLineEndings("a\r\nb\nc\r\nd\n", "crlf");
    expect(converted).toBe("a\r\nb\r\nc\r\nd\r\n");
    expect(converted).not.toContain("\r\r\n");
    expect("a\r\nb".replace(/\n/g, "\r\n")).toContain("\r\r\n");
  });

  it("turns every ending into LF", () => {
    expect(convertLineEndings("a\r\nb\nc\r\n", "lf")).toBe("a\nb\nc\n");
  });

  it("leaves a CR that is not before an LF alone", () => {
    expect(convertLineEndings("a\rb\nc", "crlf")).toBe("a\rb\r\nc");
    expect(convertLineEndings("a\rb\r\nc", "lf")).toBe("a\rb\nc");
  });

  it("counts a run of CRs directly before an LF as part of that ending", () => {
    expect(convertLineEndings("a\r\r\nb", "lf")).toBe("a\nb");
    expect(convertLineEndings("a\r\r\nb", "crlf")).toBe("a\r\nb");
  });

  it.each(["lf", "crlf"] as const)("gives the same text when it is applied twice, to %s", (to) => {
    for (const sample of ["a\r\nb\nc", "a\r\r\nb\n\r\nc\r", "\n\n", "", "no break"]) {
      const once = convertLineEndings(sample, to);
      expect(convertLineEndings(once, to)).toBe(once);
    }
  });
});

describe("line-endings extension handlers", () => {
  let cwd: string;
  let outside: string;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "line-endings-test-"));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "line-endings-out-"));
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const put = (name: string, content: string | Buffer, root = cwd): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };

  const start = () => {
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    const sendMessage = vi.fn();
    const pi = {
      on: (name: string, handler: (event: any, ctx: any) => any) => {
        handlers.set(name, handler);
      },
      sendMessage,
    };
    createLineEndingsExtension()(pi as never);
    const projection: { entries: unknown[] } = { entries: [] };
    const ctxFor = (sessionId: string) => ({
      cwd,
      sessionManager: {
        getSessionId: () => sessionId,
        buildSessionProjection: () => ({ entries: projection.entries }),
      },
    });
    const fire = (name: string, event: Record<string, unknown> = {}, sessionId = "session-1") =>
      handlers.get(name)!({ type: name, ...event }, ctxFor(sessionId));
    const writeCall = (input: Record<string, unknown>, toolCallId = "call-1") => {
      fire("tool_call", { toolName: "write", toolCallId, input });
      return input;
    };
    const toolResult = (
      toolName: string,
      input: Record<string, unknown>,
      extra: Record<string, unknown> = {},
      sessionId = "session-1",
    ) =>
      fire(
        "tool_result",
        { toolName, toolCallId: "call-1", input, content: [], isError: false, ...extra },
        sessionId,
      );
    return { handlers, sendMessage, projection, fire, writeCall, toolResult };
  };

  const announcedEntry = (key: string, messages: unknown[] = [{ role: "user" }]) => ({
    sourceEntry: { type: "custom_message", customType: "line-endings", details: { key } },
    messages,
  });

  it("registers the call, result, turn and run handlers", () => {
    expect([...start().handlers.keys()].sort()).toEqual([
      "agent_end",
      "tool_call",
      "tool_result",
      "turn_start",
    ]);
  });

  describe("tool_call: a write over an existing file", () => {
    it("converts LF content to CRLF over a CRLF file, and leaves LF content over an LF file", () => {
      put("crlf.txt", "one\r\ntwo\r\n");
      put("lf.txt", "one\ntwo\n");
      const h = start();

      const over = h.writeCall({ path: "crlf.txt", content: "a\nb\n" });
      expect(over.content).toBe("a\r\nb\r\n");
      const control = h.writeCall({ path: "lf.txt", content: "a\nb\n" });
      expect(control.content).toBe("a\nb\n");
    });

    it("converts CRLF content to LF over an LF file", () => {
      put("lf.txt", "one\ntwo\n");
      const h = start();

      expect(h.writeCall({ path: "lf.txt", content: "a\r\nb\r\n" }).content).toBe("a\nb\n");
      expect(h.writeCall({ path: "lf.txt", content: "a\nb\n" }).content).toBe("a\nb\n");
    });

    it("leaves the content for a new file, whatever its endings", () => {
      const h = start();

      expect(h.writeCall({ path: "new.txt", content: "a\nb\n" }).content).toBe("a\nb\n");
      expect(h.writeCall({ path: "new2.txt", content: "a\r\nb\r\n" }).content).toBe("a\r\nb\r\n");
      put("exists.txt", "x\r\n");
      expect(h.writeCall({ path: "exists.txt", content: "a\nb\n" }).content).toBe("a\r\nb\r\n");
    });

    it("follows the majority of a mixed file and changes nothing when the two are equal", () => {
      put("mostly-crlf.txt", "a\r\nb\r\nc\n");
      put("mostly-lf.txt", "a\nb\nc\r\n");
      put("even.txt", "a\r\nb\n");
      const h = start();

      expect(h.writeCall({ path: "mostly-crlf.txt", content: "x\ny\n" }).content).toBe(
        "x\r\ny\r\n",
      );
      expect(h.writeCall({ path: "mostly-lf.txt", content: "x\r\ny\r\n" }).content).toBe("x\ny\n");
      expect(h.writeCall({ path: "even.txt", content: "x\ny\r\n" }).content).toBe("x\ny\r\n");
      expect(h.writeCall({ path: "even.txt", content: "x\r\ny\n" }).content).toBe("x\r\ny\n");
    });

    it("leaves the content over a file with no break, a lone CR, UTF-16 or NUL bytes", () => {
      put("none.txt", "no break");
      put("other.txt", "a\rb\r\n");
      put("utf16.txt", Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x0d, 0x00, 0x0a, 0x00]));
      put("nul.bin", Buffer.from([0x61, 0x00, 0x0d, 0x0a]));
      put("crlf.txt", "a\r\n");
      const h = start();

      for (const name of ["none.txt", "other.txt", "utf16.txt", "nul.bin"]) {
        expect(h.writeCall({ path: name, content: "x\ny\n" }).content).toBe("x\ny\n");
      }
      expect(h.writeCall({ path: "crlf.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
    });

    it("does not read a file above the limit, and does read one below it", () => {
      const unit = Buffer.from(`${"x".repeat(78)}\r\n`);
      const count = Math.ceil(MAX_LINE_ENDINGS_BYTES / unit.length) + 1;
      put("big.txt", Buffer.concat(Array.from({ length: count }, () => unit)));
      put("small.txt", Buffer.concat(Array.from({ length: 10 }, () => unit)));
      expect(fs.statSync(path.join(cwd, "big.txt")).size).toBeGreaterThan(MAX_LINE_ENDINGS_BYTES);
      const h = start();

      expect(h.writeCall({ path: "big.txt", content: "x\ny\n" }).content).toBe("x\ny\n");
      expect(h.writeCall({ path: "small.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
    });

    it("leaves the call alone for a directory", () => {
      fs.mkdirSync(path.join(cwd, "dir"));
      put("crlf.txt", "a\r\n");
      const h = start();

      expect(h.writeCall({ path: "dir", content: "x\ny\n" }).content).toBe("x\ny\n");
      expect(h.writeCall({ path: "crlf.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("leaves a call whose path or content is not a string, and does not throw", () => {
      put("crlf.txt", "a\r\n");
      const h = start();

      expect(h.writeCall({ path: "crlf.txt", content: 5 }).content).toBe(5);
      expect(h.writeCall({ path: "crlf.txt" }).content).toBeUndefined();
      expect(h.writeCall({ path: 5, content: "x\ny\n" }).content).toBe("x\ny\n");
      expect(h.writeCall({ content: "x\ny\n" }).content).toBe("x\ny\n");
      expect(h.writeCall({ path: "crlf.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("reads the path the event holds when it runs, the one an earlier handler rewrote", () => {
      const lf = put("a/f.txt", "a\n");
      const crlf = put("b/f.txt", "a\r\n");
      const h = start();

      const input: Record<string, unknown> = { path: lf, content: "x\ny\n" };
      input.path = crlf;
      expect(h.writeCall(input).content).toBe("x\r\ny\r\n");
      const original = h.writeCall({ path: lf, content: "x\ny\n" });
      expect(original.content).toBe("x\ny\n");
    });

    it("resolves a relative path against the session's cwd and keeps a leading @ as part of the name", () => {
      put("sub/f.txt", "a\r\n");
      const h = start();

      expect(h.writeCall({ path: "sub/f.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
      expect(h.writeCall({ path: "@sub/f.txt", content: "x\ny\n" }).content).toBe("x\ny\n");
    });

    it("converts a write of an existing name that starts with @", () => {
      put("@sub/f.txt", "a\r\n");
      const h = start();

      expect(h.writeCall({ path: "@sub/f.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
    });

    it("judges a write by the name as written, not by a Unicode-space variant that exists", () => {
      put("a b.txt", "a\r\n");
      const h = start();

      expect(h.writeCall({ path: "a\u3000b.txt", content: "x\ny\n" }).content).toBe("x\ny\n");
    });

    it("converts only a write", () => {
      put("crlf.txt", "a\r\n");
      const h = start();
      const input = { path: "crlf.txt", content: "x\ny\n" };

      for (const toolName of ["read", "edit", "bash"]) {
        h.fire("tool_call", { toolName, toolCallId: "c", input });
      }
      expect(input.content).toBe("x\ny\n");
      expect(h.writeCall({ path: "crlf.txt", content: "x\ny\n" }).content).toBe("x\r\ny\r\n");
    });

    it("logs an error it cannot recover from, returns nothing and does not block the call", () => {
      put("crlf.txt", "a\r\n");
      const h = start();
      const input = { path: "bad\0name", content: "x\ny\n" };

      expect(h.fire("tool_call", { toolName: "write", toolCallId: "c", input })).toBeUndefined();
      expect(input.content).toBe("x\ny\n");
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]![0])).toContain("[line-endings] tool_call");
    });
  });

  describe("tool_result: the announcement", () => {
    const CRLF_TEXT =
      "This file uses CRLF line endings. Keep them: do not convert it to LF unless the user asks. `edit` keeps each line's ending, and a `write` over this file is converted to CRLF before it is written. A command you run (bash, powershell) writes exactly what you give it.";
    const MIXED_TEXT =
      "This file mixes CRLF and LF line endings. Keep each line's ending as it is unless the user asks. `edit` keeps each line's ending; a `write` over this file is written with the ending most of its lines use. A command you run (bash, powershell) writes exactly what you give it.";

    it("sends one invisible message for a CRLF file that a read touched, with the approved wording", () => {
      const file = put("src/a.ts", "a\r\nb\r\n");
      const h = start();

      expect(h.toolResult("read", { path: "src/a.ts" })).toBeUndefined();

      expect(h.sendMessage).toHaveBeenCalledTimes(1);
      const [message, options] = h.sendMessage.mock.calls[0]!;
      expect(options).toEqual({ triggerTurn: false });
      expect(message.customType).toBe("line-endings");
      expect(message.display).toBe(false);
      expect(message.content).toBe(
        `<line-endings trigger="read" path="src/a.ts" eol="crlf">\n${CRLF_TEXT}\n</line-endings>`,
      );
      expect(message.details).toEqual({
        key: `crlf\0${comparablePath(file)}`,
        path: "src/a.ts",
        eol: "crlf",
        toolName: "read",
        toolCallId: "call-1",
      });
    });

    it("says that a mixed file keeps each line's ending, with the approved wording", () => {
      put("b.txt", "a\r\nb\nc\r\n");
      const h = start();

      h.toolResult("edit", { path: "b.txt" });

      const [message] = h.sendMessage.mock.calls[0]!;
      expect(message.content).toBe(
        `<line-endings trigger="edit" path="b.txt" eol="mixed">\n${MIXED_TEXT}\n</line-endings>`,
      );
      expect(message.details.eol).toBe("mixed");
    });

    it("sends nothing for an LF file, an empty file, a lone CR, UTF-16 or a file that is gone", () => {
      put("crlf.txt", "a\r\n");
      put("lf.txt", "a\n");
      put("empty.txt", "");
      put("other.txt", "a\rb\n");
      put("utf16.txt", Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x0d, 0x00, 0x0a, 0x00]));
      const h = start();

      for (const name of ["lf.txt", "empty.txt", "other.txt", "utf16.txt", "gone.txt"]) {
        h.toolResult("read", { path: name });
      }
      expect(h.sendMessage).not.toHaveBeenCalled();
      h.toolResult("read", { path: "crlf.txt" });
      expect(h.sendMessage).toHaveBeenCalledTimes(1);
    });

    it("sends nothing for a result that is an error, and for a tool other than read, edit and write", () => {
      put("crlf.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "crlf.txt" }, { isError: true });
      for (const toolName of ["grep", "ls", "bash", "find"]) {
        h.toolResult(toolName, { path: "crlf.txt" });
      }
      h.toolResult("read", {});
      h.toolResult("read", { path: 5 });
      expect(h.sendMessage).not.toHaveBeenCalled();
      for (const toolName of ["read", "edit"]) {
        h.fire("agent_end");
        h.toolResult(toolName, { path: "crlf.txt" });
      }
      expect(h.sendMessage).toHaveBeenCalledTimes(2);
    });

    it("announces a write only over a file that existed before it ran", () => {
      const h = start();

      h.writeCall({ path: "new.txt", content: "a\nb\n" }, "w-new");
      put("new.txt", "a\r\nb\r\n");
      h.toolResult("write", { path: "new.txt" }, { toolCallId: "w-new" });
      expect(h.sendMessage).not.toHaveBeenCalled();

      put("old.txt", "x\r\n");
      h.writeCall({ path: "old.txt", content: "a\nb\n" }, "w-old");
      h.toolResult("write", { path: "old.txt" }, { toolCallId: "w-old" });
      expect(h.sendMessage).toHaveBeenCalledTimes(1);
      expect(h.sendMessage.mock.calls[0]![0].details.toolName).toBe("write");
    });

    it("does not announce a write whose call it did not see", () => {
      put("old.txt", "x\r\n");
      const h = start();

      h.toolResult("write", { path: "old.txt" }, { toolCallId: "unseen" });

      expect(h.sendMessage).not.toHaveBeenCalled();
    });

    it("forgets what a call found when its run ends", () => {
      put("old.txt", "x\r\n");
      const h = start();

      h.writeCall({ path: "old.txt", content: "a\n" }, "w-1");
      h.fire("agent_end");
      h.toolResult("write", { path: "old.txt" }, { toolCallId: "w-1" });

      expect(h.sendMessage).not.toHaveBeenCalled();
    });

    it("does not repeat an announcement within a turn, whichever tool touches the file", () => {
      put("a.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c1" });
      h.toolResult("edit", { path: "a.txt" }, { toolCallId: "c2" });
      h.toolResult("read", { path: "./a.txt" }, { toolCallId: "c3" });

      expect(h.sendMessage).toHaveBeenCalledTimes(1);
    });

    it("does not repeat it while the message is still in the session context", () => {
      put("a.txt", "a\r\n");
      const h = start();
      h.toolResult("read", { path: "a.txt" });
      const key = h.sendMessage.mock.calls[0]![0].details.key as string;
      h.projection.entries = [announcedEntry(key)];

      h.fire("turn_start");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" });

      expect(h.sendMessage).toHaveBeenCalledTimes(1);
    });

    it("announces again once the message left the projection or has no message in it", () => {
      put("a.txt", "a\r\n");
      const h = start();
      h.toolResult("read", { path: "a.txt" });
      const key = h.sendMessage.mock.calls[0]![0].details.key as string;

      h.projection.entries = [announcedEntry(key, [])];
      h.fire("turn_start");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" });
      expect(h.sendMessage).toHaveBeenCalledTimes(2);

      h.projection.entries = [];
      h.fire("turn_start");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c3" });
      expect(h.sendMessage).toHaveBeenCalledTimes(3);
    });

    it("ignores a projection entry of another kind or another key", () => {
      put("a.txt", "a\r\n");
      const h = start();
      h.projection.entries = [
        announcedEntry("crlf\0/elsewhere"),
        {
          sourceEntry: {
            type: "custom_message",
            customType: "rules-directory",
            details: { key: "x" },
          },
          messages: [{ role: "user" }],
        },
        { sourceEntry: { type: "message" }, messages: [{ role: "user" }] },
      ];

      h.toolResult("read", { path: "a.txt" });

      expect(h.sendMessage).toHaveBeenCalledTimes(1);
    });

    it("announces again after the run ended, since agent_end clears what was sent this turn", () => {
      put("a.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "a.txt" });
      h.fire("agent_end");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" });

      expect(h.sendMessage).toHaveBeenCalledTimes(2);
    });

    it("announces again when a CRLF file became a mixed one, and not when it stays as it was", () => {
      const file = put("a.txt", "a\r\nb\r\n");
      const h = start();

      h.toolResult("read", { path: "a.txt" });
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" });
      expect(h.sendMessage).toHaveBeenCalledTimes(1);

      fs.writeFileSync(file, "a\r\nb\n");
      h.toolResult("edit", { path: "a.txt" }, { toolCallId: "c3" });
      expect(h.sendMessage).toHaveBeenCalledTimes(2);
      expect(h.sendMessage.mock.calls[1]![0].details.eol).toBe("mixed");
    });

    it("keeps what it sent per session", () => {
      put("a.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "a.txt" }, {}, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" }, "session-2");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c3" }, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c4" }, "session-2");

      expect(h.sendMessage).toHaveBeenCalledTimes(2);
      h.fire("turn_start", {}, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c5" }, "session-2");
      expect(h.sendMessage).toHaveBeenCalledTimes(2);
    });

    it("clears only the session whose turn started", () => {
      put("a.txt", "a\r\n");
      const h = start();
      h.toolResult("read", { path: "a.txt" }, {}, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c2" }, "session-2");

      h.fire("turn_start", {}, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c3" }, "session-1");
      h.toolResult("read", { path: "a.txt" }, { toolCallId: "c4" }, "session-2");

      expect(h.sendMessage).toHaveBeenCalledTimes(3);
    });

    it("announces a file outside the cwd by its absolute path with forward slashes", () => {
      const file = put("out.txt", "a\r\n", outside);
      const h = start();

      h.toolResult("read", { path: file });

      const [message] = h.sendMessage.mock.calls[0]!;
      expect(message.details.path).toBe(file.replace(/\\/g, "/"));
      expect(message.content).toContain(`path="${file.replace(/\\/g, "/")}"`);
      put("in.txt", "a\r\n");
      h.toolResult("read", { path: path.join(cwd, "in.txt") }, { toolCallId: "c2" });
      expect(h.sendMessage.mock.calls[1]![0].details.path).toBe("in.txt");
    });

    it("keeps a leading @ as part of the name the way the tools do", () => {
      put("a.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "@a.txt" });

      expect(h.sendMessage).not.toHaveBeenCalled();
    });

    it("announces a name that starts with @ when that file exists", () => {
      put("@a.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "@a.txt" });

      expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("@a.txt");
    });

    it("announces the file a read opens through its Unicode-space variant", () => {
      put("a b.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "a\u3000b.txt" });

      expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("a b.txt");
    });

    it("escapes the path in the attribute", () => {
      put("a&b.txt", "a\r\n");
      const h = start();

      h.toolResult("read", { path: "a&b.txt" });

      expect(h.sendMessage.mock.calls[0]![0].content).toContain('path="a&amp;b.txt"');
      expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("a&b.txt");
    });

    it.runIf(isWin)(
      "treats two spellings of one path that differ in case as one file on win32",
      () => {
        const file = put("Case.txt", "a\r\n");
        const h = start();

        h.toolResult("read", { path: file });
        h.toolResult("read", { path: file.toUpperCase() }, { toolCallId: "c2" });

        expect(h.sendMessage).toHaveBeenCalledTimes(1);
      },
    );

    it.runIf(process.platform === "linux")(
      "treats two paths that differ in case as two files where the file system does",
      () => {
        put("Case.txt", "a\r\n");
        put("case.txt", "a\r\n");
        const h = start();

        h.toolResult("read", { path: "Case.txt" });
        h.toolResult("read", { path: "case.txt" }, { toolCallId: "c2" });

        expect(h.sendMessage).toHaveBeenCalledTimes(2);
      },
    );

    it("logs a failure, sends nothing and returns nothing", () => {
      const h = start();

      expect(h.toolResult("read", { path: "bad\0name" })).toBeUndefined();

      expect(h.sendMessage).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]![0])).toContain("[line-endings] tool_result");
    });
  });
});
