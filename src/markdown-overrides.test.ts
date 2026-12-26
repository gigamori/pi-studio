import { describe, expect, it } from "vitest";
import type {
  MarkdownTransformContext,
  MarkdownTransformer,
} from "@earendil-works/pi-coding-agent";
import {
  applyMarkdownTransformers,
  collectMarkdownOverrides,
  markdownTransformersOf,
  transformMarkdownDocument,
} from "./markdown-overrides.ts";

const CONTEXT: MarkdownTransformContext = {
  messageType: "assistant",
  isStreaming: false,
  availableWidth: 80,
};

function assistant(...content: unknown[]) {
  return { role: "assistant", content };
}

const BOLD_FOO: MarkdownTransformer = (markdown) => markdown.replaceAll("FOO", "**BAR**");
const OPTIONS = { isStreaming: false, availableWidth: 80 };

describe("applyMarkdownTransformers", () => {
  it("runs the transformers in order, each on the output of the one before", () => {
    const out = applyMarkdownTransformers("x", CONTEXT, [
      (m) => `${m}1`,
      (m) => `${m}2`,
      (m) => `${m}3`,
    ]);
    expect(out).toBe("x123");
  });

  it("keeps the text so far when a transformer throws and goes on with the next", () => {
    const out = applyMarkdownTransformers("x", CONTEXT, [
      (m) => `${m}a`,
      () => {
        throw new Error("boom");
      },
      (m) => `${m}c`,
    ]);
    expect(out).toBe("xac");
  });

  it("drops a result that is not a string, a promise included", () => {
    const out = applyMarkdownTransformers("x", CONTEXT, [
      (() => 42) as unknown as MarkdownTransformer,
      (() => Promise.resolve("late")) as unknown as MarkdownTransformer,
      (() => undefined) as unknown as MarkdownTransformer,
      (m) => `${m}!`,
    ]);
    expect(out).toBe("x!");
  });

  it("passes the context to every transformer", () => {
    const seen: MarkdownTransformContext[] = [];
    applyMarkdownTransformers(
      "x",
      { ...CONTEXT, messageId: "e1", timestamp: "2026-01-01T00:00:00.000Z" },
      [
        (m, c) => {
          seen.push(c);
          return m;
        },
      ],
    );
    expect(seen).toEqual([
      {
        messageType: "assistant",
        isStreaming: false,
        availableWidth: 80,
        messageId: "e1",
        timestamp: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });
});

describe("markdownTransformersOf", () => {
  it("is empty without a session, without a runner, and for a runner with no transformer", () => {
    expect(markdownTransformersOf(undefined)).toEqual([]);
    expect(markdownTransformersOf({})).toEqual([]);
    expect(markdownTransformersOf({ extensionRunner: {} })).toEqual([]);
    expect(
      markdownTransformersOf({ extensionRunner: { getMarkdownTransformers: () => [] } }),
    ).toEqual([]);
  });

  it("returns what the runner has", () => {
    expect(
      markdownTransformersOf({ extensionRunner: { getMarkdownTransformers: () => [BOLD_FOO] } }),
    ).toEqual([BOLD_FOO]);
  });
});

describe("collectMarkdownOverrides", () => {
  it("returns nothing when no transformer is registered", () => {
    expect(
      collectMarkdownOverrides([], [assistant({ type: "text", text: "FOO" })], OPTIONS),
    ).toEqual([]);
  });

  it("returns only the parts whose text changed, with the original text as source", () => {
    const out = collectMarkdownOverrides(
      [BOLD_FOO],
      [
        assistant(
          { type: "text", text: "a FOO b" },
          { type: "text", text: "nothing to change" },
          { type: "thinking", thinking: "FOO inside" },
        ),
      ],
      OPTIONS,
    );
    expect(out).toEqual([
      { type: "assistant", source: "a FOO b", display: "a **BAR** b" },
      { type: "assistant-thinking", source: "FOO inside", display: "**BAR** inside" },
    ]);
  });

  it("leaves user messages, tool results, tool calls and whitespace-only parts alone", () => {
    const seen: string[] = [];
    const record: MarkdownTransformer = (markdown) => {
      seen.push(markdown);
      return `${markdown}!`;
    };
    const out = collectMarkdownOverrides(
      [record],
      [
        { role: "user", content: "FOO" },
        { role: "toolResult", content: [{ type: "text", text: "FOO" }] },
        assistant(
          { type: "toolCall", id: "c", name: "read", arguments: {} },
          { type: "text", text: "  \n" },
          { type: "text", text: "kept" },
        ),
        null,
        "text",
      ],
      OPTIONS,
    );
    expect(seen).toEqual(["kept"]);
    expect(out).toEqual([{ type: "assistant", source: "kept", display: "kept!" }]);
  });

  it("calls the transformer with the message type of each part, so a type filter sees thinking", () => {
    const onlyAssistant: MarkdownTransformer = (markdown, context) =>
      context.messageType === "assistant" ? markdown.toUpperCase() : markdown;
    const out = collectMarkdownOverrides(
      [onlyAssistant],
      [assistant({ type: "thinking", thinking: "hmm" }, { type: "text", text: "yes" })],
      OPTIONS,
    );
    expect(out).toEqual([{ type: "assistant", source: "yes", display: "YES" }]);
  });

  it("gives each transformer the streaming flag, the width, and the id and timestamp of the entry", () => {
    const seen: MarkdownTransformContext[] = [];
    const record: MarkdownTransformer = (markdown, context) => {
      seen.push(context);
      return markdown;
    };
    const message = { ...assistant({ type: "text", text: "hi" }), entryId: "e7" };
    collectMarkdownOverrides([record], [message], {
      isStreaming: true,
      availableWidth: 64,
      identify: (m) => ({ messageId: m.entryId as string, timestamp: "2026-11-19T00:00:00.000Z" }),
    });
    collectMarkdownOverrides([record], [assistant({ type: "text", text: "live" })], OPTIONS);
    expect(seen).toEqual([
      {
        messageType: "assistant",
        isStreaming: true,
        availableWidth: 64,
        messageId: "e7",
        timestamp: "2026-11-19T00:00:00.000Z",
      },
      {
        messageType: "assistant",
        isStreaming: false,
        availableWidth: 80,
        messageId: undefined,
        timestamp: undefined,
      },
    ]);
  });

  it("runs the transformers once per distinct part", () => {
    let calls = 0;
    const counting: MarkdownTransformer = (markdown) => {
      calls += 1;
      return `${markdown}!`;
    };
    const out = collectMarkdownOverrides(
      [counting],
      [assistant({ type: "text", text: "same" }), assistant({ type: "text", text: "same" })],
      OPTIONS,
    );
    expect(calls).toBe(1);
    expect(out).toHaveLength(1);
  });

  it("does not change the messages it reads", () => {
    const message = assistant({ type: "text", text: "FOO" });
    const before = JSON.stringify(message);
    collectMarkdownOverrides([BOLD_FOO], [message], OPTIONS);
    expect(JSON.stringify(message)).toBe(before);
  });
});

describe("transformMarkdownDocument", () => {
  it("runs the transformers in order on a document, as the changelog surface and not streaming", () => {
    const seen: MarkdownTransformContext[] = [];
    const record: MarkdownTransformer = (markdown, context) => {
      seen.push(context);
      return markdown;
    };

    const out = transformMarkdownDocument([record, BOLD_FOO, (m) => `${m}!`], "say FOO", 61);

    expect(out).toBe("say **BAR**!");
    expect(seen).toEqual([{ messageType: "changelog", isStreaming: false, availableWidth: 61 }]);
  });

  it("gives the document itself when there is no transformer", () => {
    expect(transformMarkdownDocument([], "say FOO", 80)).toBe("say FOO");
  });

  it("keeps the text so far when a transformer throws, and drops a result that is not a string", () => {
    const out = transformMarkdownDocument(
      [
        (m) => `${m}a`,
        () => {
          throw new Error("boom");
        },
        (() => 42) as unknown as MarkdownTransformer,
        (m) => `${m}c`,
      ],
      "x",
      80,
    );

    expect(out).toBe("xac");
  });
});
