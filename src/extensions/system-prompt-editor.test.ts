import { describe, expect, it } from "vitest";
import { createSystemPromptExtension } from "./system-prompt-editor.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<{ systemPrompt: string } | undefined>;

function beforeAgentStart(getPrompt: (sessionId: string) => string | null): Handler {
  let handler: Handler | undefined;
  createSystemPromptExtension(getPrompt)({
    on: (evt: string, h: Handler) => {
      if (evt === "before_agent_start") handler = h;
    },
  } as any);
  if (!handler) throw new Error("setup: no before_agent_start handler was registered");
  return handler;
}

function ctxOf(sessionId: string): unknown {
  return { sessionManager: { getSessionId: () => sessionId } };
}

describe("createSystemPromptExtension", () => {
  const prompts = new Map([
    ["session-A", "prompt of A"],
    ["session-B", "prompt of B"],
  ]);

  it("replaces the system prompt with the one of the session that starts the turn", async () => {
    const handler = beforeAgentStart((id) => prompts.get(id) ?? null);

    expect(
      await handler({ messageType: "user", systemPrompt: "base" }, ctxOf("session-B")),
    ).toEqual({
      systemPrompt: "prompt of B",
    });
    expect(
      await handler({ messageType: "user", systemPrompt: "base" }, ctxOf("session-A")),
    ).toEqual({
      systemPrompt: "prompt of A",
    });
  });

  it("asks for the prompt by the id of the session that starts the turn", async () => {
    const asked: string[] = [];
    const handler = beforeAgentStart((id) => {
      asked.push(id);
      return null;
    });

    await handler({ messageType: "user", systemPrompt: "base" }, ctxOf("session-B"));

    expect(asked).toEqual(["session-B"]);
  });

  it("leaves the system prompt alone for a session with no custom prompt", async () => {
    const handler = beforeAgentStart((id) => prompts.get(id) ?? null);

    expect(
      await handler({ messageType: "user", systemPrompt: "base" }, ctxOf("session-C")),
    ).toBeUndefined();
  });

  describe("model section", () => {
    async function run(stored: string, current: string) {
      const handler = beforeAgentStart(() => stored);
      return handler({ messageType: "user", systemPrompt: current }, ctxOf("session-A"));
    }

    it("replaces the stored model section with the one of the current prompt", async () => {
      const stored = "intro\n<model>\nmodel A\n</model>\noutro";
      const current = "base\n<model>\nmodel B\n</model>\nend";
      expect(await run(stored, current)).toEqual({
        systemPrompt: "intro\n<model>\nmodel B\n</model>\noutro",
      });
    });

    it("keeps the stored prompt when it has no model section", async () => {
      const stored = "custom prompt";
      expect(await run(stored, "base\n<model>\nmodel B\n</model>")).toEqual({
        systemPrompt: stored,
      });
    });

    it("keeps the stored prompt when the current prompt has no model section", async () => {
      const stored = "<model>\nmodel A\n</model>";
      expect(await run(stored, "base")).toEqual({ systemPrompt: stored });
    });

    it("keeps the stored prompt when it has two model sections", async () => {
      const stored = "<model>\nmodel A\n</model>\nmid\n<model>\nmodel A2\n</model>";
      expect(await run(stored, "<model>\nmodel B\n</model>")).toEqual({ systemPrompt: stored });
    });

    it("keeps the stored prompt when the current prompt has two model sections", async () => {
      const stored = "<model>\nmodel A\n</model>";
      const current = "<model>\nmodel B\n</model>\nmid\n<model>\nmodel C\n</model>";
      expect(await run(stored, current)).toEqual({ systemPrompt: stored });
    });

    it("replaces the section of a stored prompt that uses CRLF", async () => {
      const stored = "intro\r\n<model>\r\nmodel A\r\n</model>\r\noutro";
      const current = "base\n<model>\nmodel B\n</model>\nend";
      expect(await run(stored, current)).toEqual({
        systemPrompt: "intro\r\n<model>\r\nmodel B\r\n</model>\r\noutro",
      });
    });

    it("does not interpret replacement patterns in the current model line", async () => {
      const stored = "<model>\nmodel A\n</model>";
      const current = "<model>\nprice $& and $1 and $$\n</model>";
      expect(await run(stored, current)).toEqual({
        systemPrompt: "<model>\nprice $& and $1 and $$\n</model>",
      });
    });
  });
});
