import { expect, it } from "vitest";
import { SessionBridge } from "./agent-proxy.ts";
import { isComposerAction } from "./composer-actions.ts";

it("wraps each composer channel with its captured binding", () => {
  const sent: any[] = [];
  const bridge = new SessionBridge({
    postMessage: (m) => sent.push(m),
    getState: () => undefined,
    setState: () => {},
  });
  const context = { sessionId: "session-a", bindingRevision: 3, requestId: "request-a" };
  for (const channel of ["prompt", "steer", "follow_up"] as const) {
    expect(bridge.dispatchComposer(context, "mode:plan hello", [], channel)).toBe(true);
    expect(sent.at(-1)).toMatchObject({
      kind: "composer_dispatch",
      context,
      action: { kind: channel === "prompt" ? "submit" : channel, text: "mode:plan hello" },
    });
  }
  expect(bridge.dispatchComposer(context, "/help", [], "prompt")).toBe(false);
  expect(sent.at(-1).action).toEqual({ kind: "run_cmd" });
  bridge.abort();
  expect(sent.at(-1)).toEqual({ kind: "cancel" });
});

it("rejects nested envelopes, unrelated actions and malformed payloads", () => {
  expect(isComposerAction({ kind: "submit", text: "hello" })).toBe(true);
  for (const action of [
    null,
    {},
    { kind: "composer_dispatch" },
    { kind: "tab_close", sessionId: "a" },
    { kind: "submit", text: 42 },
    { kind: "submit_rich", text: "hello" },
    { kind: "exec_command", label: 42 },
  ]) {
    expect(isComposerAction(action)).toBe(false);
  }
});

const catalog = [
  { label: "/help", description: "", category: "built-in" },
  { label: "/btw", description: "", category: "built-in", isExtension: true },
  { label: "/skill:x", description: "", category: "skill" },
  { label: "/progress", description: "", category: "skill" },
  { label: "/review", description: "", category: "prompt" },
  { label: "/planner", description: "", category: "agent" },
] as const;

function bridgeWith(commands?: typeof catalog) {
  const sent: any[] = [];
  const bridge = new SessionBridge({
    postMessage: (m) => sent.push(m),
    getState: () => undefined,
    setState: () => {},
  });
  if (commands) bridge.dispatch({ kind: "cmd_catalog", commands: [...commands] });
  return { bridge, sent };
}

it("classifies a composer body from the catalog and the routes the bridge runs", () => {
  const { bridge } = bridgeWith(catalog);
  const rows: [string, boolean, string][] = [
    ["/help", false, "local"],
    ["/help", true, "message"],
    ["/help コマンドの説明を書いてほしい", false, "message"],
    ["/help\nsecond line", false, "message"],
    ["/btw hello", false, "local"],
    ["/btw hello\nsecond line", false, "message"],
    ["/compact keep the code", false, "local"],
    ["/model", false, "local"],
    ["/model x", false, "local"],
    ["/checkpoint x", false, "local"],
    ["/bash ls", false, "local"],
    ["/quit", false, "local"],
    ["/quit please stop doing that", false, "message"],
    ["/hotkeys", false, "local"],
    ["/hotkeys はどう使うのか教えて", false, "message"],
    ["/constructor", false, "message"],
    ["/toString", false, "message"],
    ["/constructor is called twice", false, "message"],
    ["/skill:x go", false, "agent"],
    ["/skill:unlisted go", false, "agent"],
    ["/progress check", false, "agent"],
    ["/review", false, "agent"],
    ["/planner do it", false, "agent"],
    ["/usr/bin/env is missing", false, "message"],
    ["/hlep", false, "message"],
    ["! ls", false, "bang"],
    ["!! ls", false, "bang"],
    ["!\u3000ls", false, "bang"],
    ["! ls", true, "message"],
    ["! ls\nsecond line", false, "message"],
    ["! ", false, "message"],
    ["!ls", false, "message"],
    ["hello", false, "message"],
    ["", false, "message"],
  ];
  expect(
    rows.map(([body, attached]) => [body, attached, bridge.classifyComposerBody(body, attached)]),
  ).toEqual(rows);
});

it("classifies without a catalog: built-ins and the skill form are known, other commands are not", () => {
  const { bridge } = bridgeWith();
  const rows: [string, string][] = [
    ["/help", "local"],
    ["/skill:x go", "agent"],
    ["/btw hello", "message"],
    ["/progress check", "message"],
    ["! ls", "bang"],
  ];
  expect(rows.map(([body]) => [body, bridge.classifyComposerBody(body, false)])).toEqual(rows);
});

it("forgets a command the next catalog no longer lists", () => {
  const { bridge } = bridgeWith(catalog);
  expect(bridge.classifyComposerBody("/btw hello", false)).toBe("local");
  bridge.dispatch({ kind: "cmd_catalog", commands: [catalog[0]] });
  expect(bridge.classifyComposerBody("/btw hello", false)).toBe("message");
  expect(bridge.classifyComposerBody("/progress check", false)).toBe("message");
});

it("sends a local body to the host as a command and every other body as a submit", () => {
  const { bridge, sent } = bridgeWith(catalog);
  const context = { sessionId: "session-a", bindingRevision: 3, requestId: "request-a" };
  const rows: [string, string][] = [
    ["/help", "local"],
    ["/btw hello", "local"],
    ["/compact keep the code", "local"],
    ["/skill:x go", "agent"],
    ["/progress check", "agent"],
    ["/usr/bin/env is missing", "message"],
    ["! ls", "bang"],
  ];
  const routed = rows.map(([body]) => {
    const klass = bridge.classifyComposerBody(body, false);
    const consumed = bridge.dispatchComposer(context, body, [], "prompt");
    return [body, klass, consumed, sent.at(-1).action.kind === "submit"];
  });
  expect(routed).toEqual(
    rows.map(([body, klass]) => [body, klass, klass !== "local", klass !== "local"]),
  );
});

it("sends a line that only inherits its name from the route table as a message", () => {
  const { bridge, sent } = bridgeWith(catalog);
  const context = { sessionId: "session-a", bindingRevision: 3, requestId: "request-a" };
  const rows = ["/constructor", "/toString", "/constructor is called twice"];
  const actions = rows.map((body) => {
    expect(bridge.dispatchComposer(context, body, [], "prompt"), body).toBe(true);
    return sent.at(-1).action;
  });
  expect(actions).toEqual(rows.map((text) => ({ kind: "submit", text })));
});

const completionPaths = [
  "src/a.ts",
  '"docs/my notes.md"',
  "src/",
  '"my dir/"',
  "@scope/x.json",
  "./!date",
  '"./! notes.md"',
  '"/export"',
  '"会議、メモ.md"',
  "/ws/a.ts",
  "/tmp/",
  "C:\\ws\\a.ts",
];

it("classifies each path the @ completion writes as a message, with and without a command catalog", () => {
  for (const { bridge } of [bridgeWith(catalog), bridgeWith()]) {
    expect(completionPaths.map((body) => [body, bridge.classifyComposerBody(body, false)])).toEqual(
      completionPaths.map((body) => [body, "message"]),
    );
  }
});

it("sends each path the @ completion writes to the host as a submit and does not run it as a command", () => {
  const { bridge, sent } = bridgeWith(catalog);
  const context = { sessionId: "session-a", bindingRevision: 3, requestId: "request-a" };
  for (const channel of ["prompt", "steer", "follow_up"] as const) {
    const actions = completionPaths.map((body) => {
      expect(bridge.dispatchComposer(context, body, [], channel), body).toBe(true);
      return sent.at(-1).action;
    });
    const kind = channel === "prompt" ? "submit" : channel;
    expect(actions).toEqual(completionPaths.map((text) => ({ kind, text })));
  }
});

it("still reads the forms the rewrite replaces as commands (the control for the two tests above)", () => {
  const { bridge } = bridgeWith(catalog);
  expect(bridge.classifyComposerBody("! notes.md", false)).toBe("bang");
  expect(bridge.classifyComposerBody("/export", false)).toBe("local");
  expect(bridge.classifyComposerBody("/help", false)).toBe("local");
});
