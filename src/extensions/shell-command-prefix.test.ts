import { describe, expect, it, vi } from "vitest";

import { trackShellCommandPrefix, withShellCommandPrefix } from "./shell-command-prefix.ts";

describe("withShellCommandPrefix", () => {
  it("joins the prefix and the command with a newline, as the bash tool does", () => {
    expect(withShellCommandPrefix("ls", "export CI=1")).toBe("export CI=1\nls");
  });

  it("returns the command unchanged when there is no prefix", () => {
    expect(withShellCommandPrefix("ls", undefined)).toBe("ls");
    expect(withShellCommandPrefix("ls", "")).toBe("ls");
  });
});

describe("trackShellCommandPrefix", () => {
  function track(getSettings: () => unknown) {
    const handlers: Record<string, any> = {};
    const source = trackShellCommandPrefix({
      on: (evt: string, handler: any) => {
        handlers[evt] = handler;
      },
      getSettings,
    } as never);
    return { source, handlers };
  }

  const ctxOf = (id: string) => ({ sessionManager: { getSessionId: () => id } }) as never;
  const started = { type: "session_start", reason: "startup" };

  it("keeps the prefix a session had when it started, not a later value", async () => {
    let current: string | undefined = "A";
    const { source, handlers } = track(() => ({ shellCommandPrefix: current }));
    await handlers.session_start(started, ctxOf("s1"));
    current = "B";
    expect(source.prefixFor(ctxOf("s1"))).toBe("A");
  });

  it("takes the prefix again in the new instance that a reload builds", async () => {
    let current: string | undefined = "A";
    const settings = () => ({ shellCommandPrefix: current });
    const before = track(settings);
    await before.handlers.session_start(started, ctxOf("s1"));
    current = "B";
    const after = track(settings);
    await after.handlers.session_start({ type: "session_start", reason: "reload" }, ctxOf("s1"));
    current = "C";
    expect(after.source.prefixFor(ctxOf("s1"))).toBe("B");
    expect(before.source.prefixFor(ctxOf("s1"))).toBe("A");
  });

  it("keeps the prefix it took first when session_start arrives again on the same instance", async () => {
    let current: string | undefined = "A";
    const { source, handlers } = track(() => ({ shellCommandPrefix: current }));
    await handlers.session_start(started, ctxOf("s1"));
    current = "B";
    await handlers.session_start(started, ctxOf("s1"));
    expect(source.prefixFor(ctxOf("s1"))).toBe("A");
  });

  it("takes the prefix at the first call in a session that never started, and keeps it", () => {
    let current: string | undefined = "A";
    const { source } = track(() => ({ shellCommandPrefix: current }));
    expect(source.prefixFor(ctxOf("s2"))).toBe("A");
    current = "B";
    expect(source.prefixFor(ctxOf("s2"))).toBe("A");
  });

  it("keeps a separate value for each session", async () => {
    let current: string | undefined = "A";
    const { source, handlers } = track(() => ({ shellCommandPrefix: current }));
    await handlers.session_start(started, ctxOf("s1"));
    current = undefined;
    await handlers.session_start(started, ctxOf("s2"));
    expect(source.prefixFor(ctxOf("s1"))).toBe("A");
    expect(source.prefixFor(ctxOf("s2"))).toBeUndefined();
  });

  it("returns no prefix while the settings cannot be read, warns once, and reads again on the next call", () => {
    let calls = 0;
    const { source } = track(() => {
      calls += 1;
      if (calls <= 2) throw new Error("settings unavailable");
      return { shellCommandPrefix: "A" };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(source.prefixFor(ctxOf("s3"))).toBeUndefined();
      expect(source.prefixFor(ctxOf("s3"))).toBeUndefined();
      expect(source.prefixFor(ctxOf("s3"))).toBe("A");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
