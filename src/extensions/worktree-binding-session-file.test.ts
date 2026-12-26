import { beforeEach, describe, expect, it } from "vitest";
import {
  clearSessionFileBindingCache,
  readSessionFileBinding,
  type SessionFileIo,
} from "./worktree-binding-session-file.ts";

const ENTRY = (data: unknown) =>
  JSON.stringify({ type: "custom", customType: "pi-studio-worktree", data });

function fakeIo(initial: string) {
  const state = { text: initial, mtimeMs: 1, size: initial.length, reads: 0, fail: false };
  const io: SessionFileIo = {
    stat: () => {
      if (state.fail) throw new Error("ENOENT");
      return { mtimeMs: state.mtimeMs, size: state.size };
    },
    readFile: () => {
      state.reads++;
      return state.text;
    },
  };
  return { io, state };
}

describe("the binding read from a session file", () => {
  beforeEach(() => clearSessionFileBindingCache());

  it("is the last binding entry of the file", () => {
    const text = [
      JSON.stringify({ type: "session" }),
      ENTRY({ root: "/path/to/a", commonDir: "/path/to/k" }),
      "not json pi-studio-worktree",
      ENTRY({ root: "/path/to/b", commonDir: "/path/to/k" }),
    ].join("\n");
    const { io } = fakeIo(text);
    expect(readSessionFileBinding("/path/to/s.jsonl", io)).toEqual({
      root: "/path/to/b",
      commonDir: "/path/to/k",
    });
  });

  it("is none when a later entry unbinds, and undefined for a file with no entry", () => {
    const unbound = fakeIo(
      [ENTRY({ root: "/path/to/a", commonDir: "/k" }), ENTRY({ root: null })].join("\n"),
    );
    expect(readSessionFileBinding("/path/to/u.jsonl", unbound.io)).toEqual({ root: null });
    const none = fakeIo(JSON.stringify({ type: "session" }));
    expect(readSessionFileBinding("/path/to/n.jsonl", none.io)).toBeUndefined();
  });

  it("reads a file once per version, and again when its mtime or size changes", () => {
    const { io, state } = fakeIo(ENTRY({ root: "/path/to/a", commonDir: "/k" }));
    readSessionFileBinding("/path/to/c.jsonl", io);
    readSessionFileBinding("/path/to/c.jsonl", io);
    expect(state.reads).toBe(1);
    state.text = ENTRY({ root: "/path/to/b", commonDir: "/k" });
    state.mtimeMs = 2;
    expect(readSessionFileBinding("/path/to/c.jsonl", io)).toEqual({
      root: "/path/to/b",
      commonDir: "/k",
    });
    expect(state.reads).toBe(2);
  });

  it("is undefined when the file cannot be read", () => {
    const { io, state } = fakeIo("");
    state.fail = true;
    expect(readSessionFileBinding("/path/to/gone.jsonl", io)).toBeUndefined();
  });
});
