import { describe, expect, it, vi } from "vitest";
import {
  invokeBroadcastHandler,
  MAX_RICH_MESSAGE_BYTES,
  restrictedRichSubmit,
  SessionBridge,
} from "./agent-proxy.ts";
import type { AgentBroadcast } from "./agent-proxy.ts";
import type { ViewBoundMsg } from "./protocol.ts";

const B: AgentBroadcast = { ev: "run_start" };
const flushMicrotasks = () => new Promise<void>((r) => setTimeout(r, 0));

function makeHost() {
  const sent: any[] = [];
  const host = {
    postMessage: (msg: unknown) => sent.push(msg),
    getState: () => undefined,
    setState: () => {},
  };
  return { host, sent };
}

describe("invokeBroadcastHandler", () => {
  it("routes a synchronous throw to onError without rethrowing", () => {
    const onError = vi.fn();
    const signal = new AbortController().signal;
    expect(() =>
      invokeBroadcastHandler(
        () => {
          throw new Error("sync boom");
        },
        B,
        signal,
        onError,
      ),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it("routes an async rejection to onError", async () => {
    const onError = vi.fn();
    const signal = new AbortController().signal;
    invokeBroadcastHandler(() => Promise.reject(new Error("async boom")), B, signal, onError);
    expect(onError).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it("does not call onError for a handler that succeeds", async () => {
    const onError = vi.fn();
    const signal = new AbortController().signal;
    invokeBroadcastHandler(() => {}, B, signal, onError);
    invokeBroadcastHandler(() => Promise.resolve(), B, signal, onError);
    await flushMicrotasks();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("SessionBridge.prompt", () => {
  it("routes a slash line with a leading space through exec_command, not a plain submit", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt(" /checkpoint ");

    expect(sent[0]?.kind).toBe("exec_command");
    expect(String(sent[0]?.label ?? "").startsWith("/checkpoint")).toBe(true);
  });

  it("routes a slash line with no leading space through exec_command", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/checkpoint");

    expect(sent[0]?.kind).toBe("exec_command");
  });

  it("routes a slash line with a leading ideographic space through exec_command, not a plain submit", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("\u3000/checkpoint");

    expect(sent[0]?.kind).toBe("exec_command");
  });

  it("routes /hotkeys through exec_command without starting a run", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/hotkeys");

    expect(sent).toEqual([{ kind: "exec_command", label: "/hotkeys" }]);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("routes plain text through a plain submit", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("hello");

    expect(sent[0]?.kind).toBe("submit");
  });

  it("routes an extension command through exec_command once cmd_catalog reports it", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    bridge.dispatch({
      kind: "cmd_catalog",
      commands: [
        {
          label: "/btw",
          description: "Ask an ephemeral side question",
          category: "built-in",
          isExtension: true,
        },
      ],
    } as ViewBoundMsg);

    await bridge.prompt("/btw why does X fail?");

    expect(sent[0]?.kind).toBe("exec_command");
    expect(String(sent[0]?.label ?? "")).toBe("/btw why does X fail?");
    expect(bridge.state.messages).toHaveLength(0);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("sends /mcp, with or without arguments, to the MCP extension command and never to a host panel", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/mcp");
    expect(sent.at(-1)?.kind).toBe("submit");
    expect(sent.some((m) => m.kind === "mcp_open")).toBe(false);

    bridge.dispatch({
      kind: "cmd_catalog",
      commands: [
        {
          label: "/mcp",
          description: "Manage MCP servers",
          category: "built-in",
          isExtension: true,
        },
      ],
    } as ViewBoundMsg);
    await bridge.prompt("/mcp login docs");
    expect(sent.at(-1)).toMatchObject({ kind: "exec_command", label: "/mcp login docs" });
    await bridge.prompt("/mcp");
    expect(sent.at(-1)).toMatchObject({ kind: "exec_command", label: "/mcp" });
  });

  it("opens the settings panel for /settings and never submits it", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/settings");

    expect(sent).toEqual([{ kind: "settings_open" }]);
    expect(bridge.state.messages).toHaveLength(0);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("does not open the model picker for /scoped-models; it is an ordinary submit like any other unlisted command", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/model");
    await bridge.prompt("/scoped-models");

    expect(sent).toEqual([{ kind: "choose_model" }, { kind: "submit", text: "/scoped-models" }]);
  });

  it("sends /thinking, with or without a level, to the host as exec_command with the typed line, and never submits it", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/thinking high");
    await bridge.prompt("/thinking");
    await bridge.prompt("  /thinking MEDIUM");

    expect(sent).toEqual([
      { kind: "exec_command", label: "/thinking high" },
      { kind: "exec_command", label: "/thinking" },
      { kind: "exec_command", label: "/thinking MEDIUM" },
    ]);
    expect(bridge.state.messages).toHaveLength(0);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("sends a built-in that takes arguments to the host as exec_command with the typed line, and leaves it argument-free routes alone", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/model sonnet");
    await bridge.prompt("/models sonnet");
    await bridge.prompt("/login anthropic");
    await bridge.prompt('/export "my dir/a.jsonl"');
    await bridge.prompt("/import  /tmp/a.jsonl");
    await bridge.prompt("/model");
    await bridge.prompt("/login");
    await bridge.prompt("/export");
    await bridge.prompt("/import");

    expect(sent).toEqual([
      { kind: "exec_command", label: "/model sonnet" },
      { kind: "exec_command", label: "/models sonnet" },
      { kind: "exec_command", label: "/login anthropic" },
      { kind: "exec_command", label: '/export "my dir/a.jsonl"' },
      { kind: "exec_command", label: "/import  /tmp/a.jsonl" },
      { kind: "choose_model" },
      { kind: "auth_status" },
      { kind: "export_html" },
      { kind: "import_session" },
    ]);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("does not run a command that takes no arguments when one is typed, and says so in the timeline", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/reload now");
    await bridge.prompt("/new please");
    await bridge.prompt("/settings model");

    expect(sent).toEqual([]);
    expect(bridge.state.isStreaming).toBe(false);
    const notices = bridge.state.messages.map((m: any) => m.content);
    expect(notices).toEqual([
      "/reload takes no arguments, so it was not run. Type /reload on its own.",
      "/new takes no arguments, so it was not run. Type /new on its own.",
      "/settings takes no arguments, so it was not run. Type /settings on its own.",
    ]);
  });

  it("still passes arguments to /compact and /name", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/compact keep the plan");
    await bridge.prompt("/name my session");

    expect(sent).toEqual([
      { kind: "compact", instructions: "keep the plan" },
      { kind: "exec_command", label: "/name my session" },
    ]);
  });

  it("sends /bash and /bash! with a command to the host as exec_command, and never submits them", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/bash echo hi");
    await bridge.prompt("  /bash! cat notes.txt");

    expect(sent).toEqual([
      { kind: "exec_command", label: "/bash echo hi" },
      { kind: "exec_command", label: "/bash! cat notes.txt" },
    ]);
    expect(bridge.state.isStreaming).toBe(false);
  });

  it("shows how to use /bash and /bash! when no command follows, and runs nothing", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/bash");
    await bridge.prompt("/bash!   ");

    expect(sent).toEqual([]);
    expect(bridge.state.messages.map((m: any) => m.content)).toEqual([
      "Usage: /bash <command>. The output is added to the conversation.",
      "Usage: /bash! <command>. The output is not sent to the model.",
    ]);
  });

  it("asks for one render each time it adds a local notice, and not when it routes a command to the host", async () => {
    const { host } = makeHost();
    const requestRender = vi.fn();
    const bridge = new SessionBridge(host, requestRender);

    await bridge.prompt("/bash");
    expect(requestRender).toHaveBeenCalledTimes(1);

    await bridge.prompt("/reload now");
    expect(requestRender).toHaveBeenCalledTimes(2);

    await bridge.prompt("/bash echo hi");
    await bridge.prompt("/checkpoint");
    await bridge.prompt("/reload");
    expect(requestRender).toHaveBeenCalledTimes(2);
    expect(bridge.state.messages).toHaveLength(2);
  });

  it("adds the same local notices when no render callback is given", async () => {
    const { host } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/bash");

    expect(bridge.state.messages).toHaveLength(1);
  });

  it("routes an extension command through a plain submit before any cmd_catalog arrives", async () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);

    await bridge.prompt("/btw why does X fail?");

    expect(sent[0]?.kind).toBe("submit");
    expect(sent[0]?.text).toBe("/btw why does X fail?");
    expect(bridge.state.messages).toHaveLength(0);
    expect(bridge.state.isStreaming).toBe(true);
  });
});

describe("the attachments a Restricted access page sends", () => {
  const MIB = 1024 * 1024;
  const base64Of = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);
  const IMAGE = {
    id: "i",
    type: "image",
    fileName: "a.png",
    mimeType: "image/png",
    size: 3,
    content: "AAAA",
    preview: "AAAA",
  };
  const PDF = {
    id: "p",
    type: "document",
    fileName: "a.pdf",
    mimeType: "application/pdf",
    size: 3,
    content: "AAAA",
    extractedText: "text",
    preview: "BBBB",
  };
  const context = { sessionId: "s1", bindingRevision: 1, requestId: "1:1:prompt" };

  it("sends an image without its preview, and the rest of every attachment as it was", () => {
    const prepared = restrictedRichSubmit("look", [IMAGE, PDF]);

    expect(prepared).toEqual({
      ok: true,
      message: {
        kind: "submit_rich",
        text: "look",
        attachments: [
          {
            id: "i",
            type: "image",
            fileName: "a.png",
            mimeType: "image/png",
            size: 3,
            content: "AAAA",
          },
          PDF,
        ],
      },
    });
    expect(IMAGE.preview).toBe("AAAA");
  });

  it("refuses attachments whose original bytes add up to more than 20 MiB", () => {
    const half = {
      type: "document",
      fileName: "a.zip",
      content: base64Of(10 * MIB + 3),
      storeOnly: true,
    };

    const prepared = restrictedRichSubmit("", [half, half]);

    expect(prepared).toMatchObject({ ok: false, reason: expect.stringContaining("20.0 MiB") });
    expect(restrictedRichSubmit("", [half]).ok).toBe(true);
  });

  it("refuses a message whose JSON is over 30 MiB, though its files are small", () => {
    const xlsx = {
      type: "document",
      fileName: "big.xlsx",
      content: "AAAA",
      extractedText: "x".repeat(31 * MIB),
    };

    const prepared = restrictedRichSubmit("", [xlsx]);

    expect(prepared).toMatchObject({ ok: false, reason: expect.stringContaining("30.0 MiB") });
  });

  it("counts the JSON in UTF-8 bytes, not in characters", () => {
    const text = "あ".repeat(11 * MIB);

    expect(text.length).toBeLessThan(MAX_RICH_MESSAGE_BYTES);
    expect(restrictedRichSubmit(text, [PDF]).ok).toBe(false);
  });

  it("holds a send over the limits: nothing goes, the reason shows, the page does not turn to sending", () => {
    const { host, sent } = makeHost();
    const bridge = new SessionBridge(host);
    bridge.restrictedUploads = true;
    const huge = {
      type: "document",
      fileName: "a.zip",
      content: base64Of(21 * MIB),
      storeOnly: true,
    };

    expect(bridge.dispatchComposer(context, "hello", [huge], "prompt")).toBe("held");

    expect(sent).toEqual([]);
    expect(bridge.state.isStreaming).toBe(false);
    expect((bridge.state.messages.at(-1) as any).content).toContain("Not sent");
  });

  it("sends a Restricted access page's attachments without image previews, and other pages' as they are", () => {
    const restricted = makeHost();
    const bridge = new SessionBridge(restricted.host);
    bridge.restrictedUploads = true;
    const plain = makeHost();

    expect(bridge.dispatchComposer(context, "look", [IMAGE], "prompt")).toBe(true);
    expect(new SessionBridge(plain.host).dispatchComposer(context, "look", [IMAGE], "prompt")).toBe(
      true,
    );

    expect(restricted.sent[0].action.attachments[0]).not.toHaveProperty("preview");
    expect(plain.sent[0].action.attachments[0]).toHaveProperty("preview", "AAAA");
  });
});
