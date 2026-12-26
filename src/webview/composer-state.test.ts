import { describe, expect, it } from "vitest";
import { ComposerState, type ComposerGates } from "./composer-state.ts";

type BodyClass = "bang" | "local" | "agent" | "message";
const LOCAL_COMMANDS = new Set(["help", "btw", "compact"]);
const NO_ARGUMENT_COMMANDS = new Set(["help"]);
const AGENT_COMMANDS = new Set(["skill:x", "progress"]);
function classify(body: string, hasAttachments: boolean): BodyClass {
  if (/\n/.test(body)) return "message";
  if (/^!!?[ \t\u3000]\s*\S/.test(body)) return hasAttachments ? "message" : "bang";
  const m = /^\/(\S+)(?:\s+(.*))?$/.exec(body);
  if (!m) return "message";
  const [, name, args] = m;
  if (AGENT_COMMANDS.has(name!)) return "agent";
  if (!LOCAL_COMMANDS.has(name!) || hasAttachments) return "message";
  return NO_ARGUMENT_COMMANDS.has(name!) && args ? "message" : "local";
}

const gates: ComposerGates = {
  taskflow: true,
  roleMode: true,
  projects: ["a", "b"],
  modes: ["plan", "ask"],
  classify,
};
const file = { id: "file" };
function bind(state: ComposerState, id: string, revision: number, project = "") {
  return state.bind(id, {
    bindingRevision: revision,
    project: { sessionId: id, resolvedProject: project, stateStatus: "known", revision },
  });
}
function text(state: ComposerState, raw: string, g: ComposerGates = gates) {
  state.capture(raw, [], true, g);
}
function confirmed(project: string, g: ComposerGates = gates) {
  const state = new ComposerState();
  bind(state, "a", 1, project);
  state.render(g);
  return state;
}
function assembled(
  raw: string,
  options: {
    channel?: "prompt" | "steer" | "follow_up";
    attachments?: unknown[];
    project?: string | null;
    status?: "known" | "missing" | "loading" | "error";
  } = {},
): string | undefined {
  const state = new ComposerState();
  state.bind("a", {
    bindingRevision: 1,
    project: {
      sessionId: "a",
      resolvedProject: options.project === undefined ? "a" : options.project,
      stateStatus: options.status ?? "known",
      revision: 1,
    },
  });
  state.capture(raw, options.attachments ?? [], true, gates);
  return state.begin(gates, options.channel ?? "prompt")?.text;
}

it("keeps none and drafts independent between sessions and between faces", () => {
  const state = new ComposerState();
  bind(state, "a", 1, "a");
  state.chooseMode("plan");
  text(state, state.render(gates) + "draft-a");
  bind(state, "b", 2);
  expect(state.render(gates)).toBe("");
  state.chooseProject("");
  text(state, state.render(gates) + "draft-b");
  bind(state, "a", 3, "a");
  expect(state.render(gates)).toBe("pj:a mode:plan draft-a");
  bind(state, "b", 4, "a");
  expect(state.render(gates)).toBe("pj:none draft-b");
  const other = new ComposerState();
  bind(other, "b", 4, "b");
  expect(other.render(gates)).toBe("pj:b ");
  expect(state.render(gates)).toBe("pj:none draft-b");
});

it("keeps an explicit clear even while a change made by another face is undelivered", () => {
  const state = new ComposerState();
  bind(state, "a", 1);
  state.chooseProject("");
  text(state, state.render(gates) + "hello");
  const sent = state.begin(gates, "prompt")!;
  expect(sent.text).toBe("pj:none hello");
  expect(state.finish(sent, true, gates)).toBe("pj:none ");
  state.resolve({ sessionId: "a", resolvedProject: "b", stateStatus: "known", revision: 2 });
  expect(state.render(gates)).toBe("pj:none ");
});

it("preserves known and unknown manual prefixes and does not parse body mentions", () => {
  const state = new ComposerState();
  bind(state, "a", 1, "a");
  state.render(gates);
  text(state, "pj:b mode:ask role:review about mode:plan");
  state.resolve({ sessionId: "a", resolvedProject: "a", stateStatus: "known", revision: 5 });
  expect(state.render(gates)).toBe("pj:b mode:ask role:review about mode:plan");
  text(state, "pj:custom mode:custom hello");
  expect(state.render(gates)).toBe("pj:custom mode:custom hello");
});

it("keeps the selection when a user deletes the prefix and clears it only through a selector", () => {
  const state = new ComposerState();
  bind(state, "a", 1, "a");
  state.chooseMode("plan");
  state.render(gates);
  text(state, "hello");
  expect(state.render(gates)).toBe("hello");
  expect(state.current.mode).toBe("plan");
  expect(state.project()).toBe("a");
  state.chooseProject("");
  expect(state.render(gates)).toBe("pj:none hello");
  state.chooseMode("");
  expect(state.current.mode).toBe("");
  expect(state.begin(gates, "prompt")!.text).toBe("pj:none hello");
});

it("keeps pending composition and incomplete tokens intact", () => {
  const state = new ComposerState();
  bind(state, "a", 1, "a");
  text(state, "mode:");
  expect(state.render(gates)).toBe("mode:");
  state.capture("編集中", [], true, gates, true);
  expect(state.render(gates)).toBe("編集中");
  expect(state.begin(gates, "prompt")).toBeUndefined();
});

describe.each(["steer", "follow_up"] as const)("attachments on %s", (channel) => {
  const image = { id: "image" };

  it("stay in the draft and out of the retry payload", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.capture("hello", [image], true, gates);
    const send = state.begin(gates, channel)!;
    expect(send.attachments).toEqual([]);
    expect(state.finish(send, true, gates)).toBe("");
    expect(state.current.attachments).toEqual([image]);
    expect(state.retry("a", send.context.requestId)?.attachments).toEqual([]);
  });

  it("do not make a prefix-only input sendable", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.capture("pj:a ", [image], true, gates);
    expect(state.begin(gates, channel)).toBeUndefined();
  });
});

it("sends and clears attachments on a prompt", () => {
  const image = { id: "image" };
  const state = new ComposerState();
  bind(state, "a", 1);
  state.capture("hello", [image], true, gates);
  const send = state.begin(gates, "prompt")!;
  expect(send.attachments).toEqual([image]);
  state.finish(send, true, gates);
  expect(state.current.attachments).toEqual([]);
});

it("synchronizes a prefix at composition end against the last stable draft", () => {
  const state = new ComposerState();
  bind(state, "a", 1);
  state.chooseMode("plan");
  state.render(gates);
  state.capture("mode:ask hello", [], true, gates, true);
  state.resolve({ sessionId: "a", resolvedProject: "", stateStatus: "known", revision: 2 });
  expect(state.render(gates)).toBe("mode:ask hello");
  state.capture("mode:ask hello", [], true, gates, false);
  expect(state.current.mode).toBe("ask");
  expect(state.render(gates)).toBe("mode:ask hello");
});

describe("a line break between the prefix and the body", () => {
  it("stays in the rendered draft and in the sent text", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    text(state, "pj:a \nhello");
    expect(state.render(gates)).toBe("pj:a \nhello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:a \nhello");
  });

  it("stays when the selector changes the project", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    text(state, "pj:a\nhello");
    state.chooseProject("b");
    expect(state.render(gates)).toBe("pj:b\nhello");
  });

  it("stays when a text is injected behind it", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    text(state, "pj:a \n");
    expect(state.inject("@foo.ts ", false, gates)).toBe("pj:a \n@foo.ts ");
    text(state, "pj:a \nline1 ");
    expect(state.inject("@bar.ts ", false, gates)).toBe("pj:a \nline1 @bar.ts ");
  });

  it("comes from the injected text when it replaces the body", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    text(state, "pj:a draft");
    expect(state.inject("pj:b\nforked", true, gates)).toBe("pj:b\nforked");
  });

  it("is not made from spaces alone", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    text(state, "pj:a   hello");
    expect(state.render(gates)).toBe("pj:a hello");
  });
});

describe("prompt transactions", () => {
  it("captures a payload before clear, seeds one new draft and consumes the mode", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    state.chooseMode("plan");
    text(state, state.render(gates) + "hello");
    const send = state.begin(gates, "prompt")!;
    expect(send.text).toBe("pj:a mode:plan hello");
    expect(state.begin(gates, "prompt")).toBeUndefined();
    expect(state.finish(send, true, gates)).toBe("pj:a ");
    expect(state.current.mode).toBe("");
    expect(state.finish(send, true, gates)).toBeUndefined();
    expect(state.retry("a", send.context.requestId)).toBe(send);
    expect(state.retry("b", send.context.requestId)).toBeUndefined();
  });
});

describe.each(["steer", "follow_up"] as const)("%s transactions keep the mode", (channel) => {
  it("captures a payload before clear and seeds one new draft with the mode still selected", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    state.chooseMode("plan");
    text(state, state.render(gates) + "hello");
    const send = state.begin(gates, channel)!;
    expect(send.text).toBe("pj:a mode:plan hello");
    expect(state.begin(gates, channel)).toBeUndefined();
    expect(state.finish(send, true, gates)).toBe("pj:a mode:plan ");
    expect(state.current.mode).toBe("plan");
    expect(state.finish(send, true, gates)).toBeUndefined();
    expect(state.retry("a", send.context.requestId)).toBe(send);
    expect(state.retry("b", send.context.requestId)).toBeUndefined();
  });

  it("applies the kept mode to the next prompt", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    state.chooseMode("plan");
    text(state, state.render(gates) + "steer text");
    state.finish(state.begin(gates, channel)!, true, gates);
    text(state, state.render(gates) + "next");
    const next = state.begin(gates, "prompt")!;
    expect(next.text).toBe("pj:a mode:plan next");
    expect(state.finish(next, true, gates)).toBe("pj:a ");
    expect(state.current.mode).toBe("");
  });
});

describe.each(["prompt", "steer", "follow_up"] as const)("%s transactions", (channel) => {
  it("cancels stale work even when the user returns to the same session", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    text(state, "hello");
    const send = state.begin(gates, channel)!;
    state.transition("a", "b", 2);
    bind(state, "b", 2);
    bind(state, "a", 3);
    expect(state.valid(send)).toBe(false);
    expect(state.finish(send, true, gates)).toBeUndefined();
    expect(state.current.raw).toBe("hello");
  });

  it("does not clear a newer edit", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    text(state, "hello");
    const send = state.begin(gates, channel)!;
    text(state, "new draft");
    expect(state.finish(send, true, gates)).toBeUndefined();
    expect(state.current.raw).toBe("new draft");
  });
});

it("does not consume the mode for local commands", () => {
  const state = new ComposerState();
  bind(state, "a", 1, "a");
  state.chooseMode("plan");
  state.render(gates);
  text(state, "/help");
  const send = state.begin(gates, "prompt")!;
  expect(send.text).toBe("/help");
  expect(state.finish(send, false, gates)).toBe("pj:a mode:plan ");
});

it("chains transitions without restoring a delayed intermediate snapshot", () => {
  const state = new ComposerState();
  bind(state, "a", 1);
  text(state, "draft-a");
  expect(state.transition("a", "b", 2)).toBe(true);
  expect(state.transition("b", "c", 3)).toBe(true);
  expect(bind(state, "b", 2)).toBe(false);
  expect(bind(state, "c", 3)).toBe(true);
  expect(state.current.raw).toBe("");
  bind(state, "a", 4);
  expect(state.current.raw).toBe("draft-a");
});

it("transfers only explicitly regenerated owners and preserves newer target edits", () => {
  const state = new ComposerState();
  bind(state, "old", 1);
  state.chooseMode("plan");
  text(state, state.render(gates) + "draft");
  state.bind("regenerated", {
    bindingRevision: 2,
    transferFrom: "old",
    transferRevision: 1,
    project: { sessionId: "regenerated", resolvedProject: "", stateStatus: "missing", revision: 1 },
  });
  expect(state.render(gates)).toBe("mode:plan draft");
  text(state, "newer");
  state.bind("regenerated", {
    bindingRevision: 2,
    transferFrom: "old",
    transferRevision: 1,
    project: { sessionId: "regenerated", resolvedProject: "", stateStatus: "missing", revision: 1 },
  });
  expect(state.current.raw).toBe("newer");
  bind(state, "ordinary-new", 3);
  expect(state.render(gates)).toBe("");
});

it("migrates a background draft before a tab-list garbage collection", () => {
  const state = new ComposerState();
  bind(state, "background-old", 1);
  text(state, "background draft");
  bind(state, "active", 2);
  text(state, "active draft");
  state.transfer("background-old", "background-new", 3);
  state.prune(["active", "background-new"]);
  expect(state.current.raw).toBe("active draft");
  bind(state, "background-new", 4);
  expect(state.current.raw).toBe("background draft");
});

it("requires reinitialization for a discontinuous transition without saving into an unrelated owner", () => {
  const state = new ComposerState();
  bind(state, "a", 1);
  text(state, "draft-a");
  expect(state.transition("unknown", "c", 2)).toBe(false);
  expect(state.needsResync).toBe(true);
  expect(state.begin(gates, "prompt")).toBeUndefined();
  bind(state, "c", 3);
  expect(state.current.raw).toBe("");
  bind(state, "a", 4);
  expect(state.current.raw).toBe("draft-a");
});

it("blocks unresolved automatic projects but permits an explicit choice or disabled taskflow", () => {
  const state = new ComposerState();
  state.bind("a", {
    bindingRevision: 1,
    project: { sessionId: "a", resolvedProject: null, stateStatus: "loading", revision: 1 },
  });
  text(state, "hello");
  expect(state.begin(gates, "prompt")).toBeUndefined();
  const unscoped = state.begin({ ...gates, taskflow: false }, "prompt")!;
  expect(unscoped.text).toBe("hello");
  state.cancel(unscoped);
  state.chooseProject("");
  expect(state.begin(gates, "prompt")!.text).toBe("pj:none hello");
});

describe("a deleted prefix", () => {
  it("keeps the selection while the prefix is deleted one character at a time", () => {
    const state = confirmed("a");
    for (const raw of ["pj:a", "pj:", "pj", "p", ""]) {
      text(state, raw);
      expect(state.project(), `after typing "${raw}"`).toBe("a");
    }
    state.resolve({ sessionId: "a", resolvedProject: "a", stateStatus: "known", revision: 2 });
    expect(state.render(gates)).toBe("");
    expect(state.project()).toBe("a");
  });

  it("keeps the selected mode through the same deletion", () => {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    for (const raw of ["pj:a mode:plan", "pj:a mode:pla", "pj:a mode:", "pj:a mode", "pj:a ", ""]) {
      text(state, raw);
      expect(state.current.mode, `after typing "${raw}"`).toBe("plan");
    }
    expect(state.render(gates)).toBe("");
  });

  it("keeps the selection when the prefix is replaced by a slash and then by text", () => {
    const state = confirmed("a");
    text(state, "/");
    text(state, "hel");
    state.resolve({ sessionId: "a", resolvedProject: "a", stateStatus: "known", revision: 2 });
    expect(state.render(gates)).toBe("hel");
    expect(state.project()).toBe("a");
  });

  it("seeds the next draft from the selection after a command sent without its prefix", () => {
    const state = confirmed("a");
    text(state, "");
    text(state, "/help");
    const send = state.begin(gates, "prompt")!;
    expect(send.text).toBe("/help");
    expect(state.finish(send, false, gates)).toBe("pj:a ");
    expect(state.project()).toBe("a");
  });
});

describe("a half-written token", () => {
  const named: ComposerGates = { ...gates, projects: ["aaa", "aa", "bbb"] };
  function paint(state: ComposerState, g: ComposerGates = gates): string {
    const raw = state.render(g);
    state.capture(raw, [], false, g);
    return raw;
  }

  it("does not switch the project at a prefix of its name, and a selector replaces the token", () => {
    const state = confirmed("aaa", named);
    for (const raw of ["pj:aaa", "pj:aa"]) {
      text(state, raw, named);
      expect(state.project(), `after typing "${raw}"`).toBe("aaa");
    }
    state.chooseProject("bbb");
    expect(state.render(named)).toBe("pj:bbb ");
    expect(state.project()).toBe("bbb");
    text(state, "pj:aa hello", named);
    expect(state.project()).toBe("aa");
  });

  it("replaces a half-written token of one key when the selector of the other key changes", () => {
    const state = confirmed("a");
    state.chooseMode("plan");
    paint(state);
    for (const raw of ["pj:a mode:pla", "pj:a mode:pl"]) text(state, raw);
    state.chooseProject("b");
    expect(paint(state)).toBe("pj:b mode:plan ");
    expect(state.project()).toBe("b");
    expect(state.current.mode).toBe("plan");
    text(state, "pj:b mode:plan hello");
    expect(state.project()).toBe("b");
    expect(state.current.mode).toBe("plan");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:b mode:plan hello");
  });

  it("replaces a half-written project token when the mode selector changes", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:aa", named);
    state.chooseMode("ask");
    expect(paint(state, named)).toBe("pj:aaa mode:ask ");
    expect(state.project()).toBe("aaa");
    expect(state.current.mode).toBe("ask");
    text(state, "pj:aaa mode:ask hello", named);
    expect(state.project()).toBe("aaa");
    expect(state.begin(named, "prompt")!.text).toBe("pj:aaa mode:ask hello");
  });
});

describe("a send after the prefix was deleted", () => {
  function deleted() {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    return state;
  }

  it("adds the selection to an ordinary prompt", () => {
    const state = deleted();
    text(state, "hello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:a mode:plan hello");
  });

  it("adds only the key that was deleted", () => {
    const state = deleted();
    text(state, "mode:plan hello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:a mode:plan hello");
  });

  it("adds the selection to a rich prompt and keeps its attachment", () => {
    const state = deleted();
    state.capture("look", [file], true, gates);
    const send = state.begin(gates, "prompt")!;
    expect(send.text).toBe("pj:a mode:plan look");
    expect(send.attachments).toEqual([file]);
  });

  it.each(["steer", "follow_up"] as const)("does not add the selection to a %s", (channel) => {
    const state = deleted();
    text(state, "steer text");
    expect(state.begin(gates, channel)!.text).toBe("steer text");
    expect(state.project()).toBe("a");
    expect(state.current.mode).toBe("plan");
  });

  it.each(["steer", "follow_up"] as const)(
    "sends a %s with a visible token as typed, without the deleted key",
    (channel) => {
      const state = deleted();
      text(state, "pj:a steer text");
      expect(state.begin(gates, channel)!.text).toBe("pj:a steer text");
      expect(state.current.mode).toBe("plan");
    },
  );

  it("does not add a prefix to a line that starts as a command", () => {
    for (const raw of ["! ls", "!! ls", "/hlep", "/help", "/skill:x do it"]) {
      const state = deleted();
      text(state, raw);
      expect(state.begin(gates, "prompt")!.text, raw).toBe(raw);
    }
  });
});

describe("a command after the prefix", () => {
  it("sends a one-line bang or local command without the prefix", () => {
    const raws = [
      "pj:a /help",
      "pj:a /btw hello",
      "pj:a /compact keep the code",
      "pj:a ! ls",
      "pj:a !! ls",
      "pj:b /help",
      "pj:a mode:plan /help",
    ];
    expect(raws.map((raw) => [raw, assembled(raw)])).toEqual([
      ["pj:a /help", "/help"],
      ["pj:a /btw hello", "/btw hello"],
      ["pj:a /compact keep the code", "/compact keep the code"],
      ["pj:a ! ls", "! ls"],
      ["pj:a !! ls", "!! ls"],
      ["pj:b /help", "/help"],
      ["pj:a mode:plan /help", "/help"],
    ]);
  });

  it.each(["steer", "follow_up"] as const)("applies the classification to a %s", (channel) => {
    const rows: [string, unknown[]][] = [
      ["pj:a /help", []],
      ["pj:a /help", [file]],
      ["pj:a ! ls", []],
      ["pj:a hello", []],
      ["hello", []],
      ["pj:a /skill:x go", []],
      ["pj:b /skill:x go", []],
    ];
    expect(
      rows.map(([raw, attachments]) => [raw, assembled(raw, { channel, attachments })]),
    ).toEqual([
      ["pj:a /help", "/help"],
      ["pj:a /help", "/help"],
      ["pj:a ! ls", "! ls"],
      ["pj:a hello", "pj:a hello"],
      ["hello", "hello"],
      ["pj:a /skill:x go", "/skill:x go"],
      ["pj:b /skill:x go", "pj:b /skill:x go"],
    ]);
  });

  it("passes the body without the prefix and the attachment flag of the channel to the classifier", () => {
    const prompt: [string, boolean][] = [];
    const steer: [string, boolean][] = [];
    const spy = (calls: [string, boolean][]): ComposerGates => ({
      ...gates,
      classify: (body: string, hasAttachments: boolean) => {
        calls.push([body, hasAttachments]);
        return classify(body, hasAttachments);
      },
    });
    const a = new ComposerState();
    bind(a, "a", 1, "a");
    a.capture("pj:a /help", [file], true, spy(prompt));
    a.begin(spy(prompt), "prompt");
    expect(prompt).toContainEqual(["/help", true]);
    const b = new ComposerState();
    bind(b, "a", 1, "a");
    b.capture("pj:a /help", [file], true, spy(steer));
    b.begin(spy(steer), "steer");
    expect(steer).toContainEqual(["/help", false]);
    expect(steer).not.toContainEqual(["/help", true]);
  });

  it("treats every body as a message while no classifier is set", () => {
    const state = confirmed("a");
    text(state, "pj:a /help");
    expect(state.begin(gates, "prompt")!.text).toBe("/help");
    const bare: ComposerGates = { ...gates, classify: undefined };
    const other = confirmed("a", bare);
    text(other, "pj:a /help", bare);
    expect(other.begin(bare, "prompt")!.text).toBe("pj:a /help");
  });
});

describe("a body that stays a message", () => {
  it("keeps the prefix on everything but a one-line command without attachments", () => {
    expect(assembled("pj:a /help")).toBe("/help");
    const raws = [
      "pj:a /help コマンドの説明を書いてほしい",
      "pj:a mode:plan /help の使い方\n二行目の質問",
      "pj:a /usr/bin/env is missing",
      "pj:a /hlep",
      "pj:a ! ",
      "pj:a !ls",
      "pj:a ! ls\nsecond line",
      "pj:a /btw hello\nsecond line",
      "pj:a hello",
    ];
    expect(raws.map((raw) => assembled(raw))).toEqual(raws);
    for (const raw of ["pj:a /help", "pj:a ! ls", "pj:a /btw hello"]) {
      expect(assembled(raw, { attachments: [file] }), raw).toBe(raw);
    }
  });
});

describe("a skill after the prefix", () => {
  it("drops the prefix only while the selection already carries what it says", () => {
    const rows: [string, string, Parameters<typeof assembled>[1], string][] = [
      ["confirmed project", "pj:a /skill:x go", {}, "/skill:x go"],
      ["catalog skill", "pj:a /progress check", {}, "/progress check"],
      ["confirmed none", "pj:none /skill:x go", { project: "" }, "/skill:x go"],
      ["missing state", "pj:none /skill:x go", { project: "", status: "missing" }, "/skill:x go"],
      ["listed mode", "pj:a mode:plan /skill:x go", {}, "/skill:x go"],
      ["no pj token", "mode:plan /skill:x go", {}, "/skill:x go"],
      ["unconfirmed project", "pj:b /skill:x go", {}, "pj:b /skill:x go"],
      ["unconfirmed none", "pj:none /skill:x go", {}, "pj:none /skill:x go"],
      [
        "unknown state",
        "pj:a /skill:x go",
        { project: null, status: "loading" },
        "pj:a /skill:x go",
      ],
      ["error state", "pj:a /skill:x go", { status: "error" }, "pj:a /skill:x go"],
      ["unlisted mode", "pj:a mode:custom /skill:x go", {}, "pj:a mode:custom /skill:x go"],
      ["role", "pj:a role:review /skill:x go", {}, "pj:a role:review /skill:x go"],
      [
        "role and listed mode",
        "pj:a mode:plan role:review /skill:x go",
        {},
        "pj:a mode:plan role:review /skill:x go",
      ],
    ];
    expect(rows.map(([label, raw, options]) => [label, assembled(raw, options)])).toEqual(
      rows.map(([label, , , expected]) => [label, expected]),
    );
  });
});

describe("a selected project on /progress and /pj-rules", () => {
  type Row = {
    label: string;
    raw: string;
    selected: string | undefined;
    confirmed: string | null;
    expected: string | undefined;
    attachments?: unknown[];
    channel?: "prompt" | "steer" | "follow_up";
    gates?: ComposerGates;
  };
  function send(row: Row): string | undefined {
    const state = new ComposerState();
    state.bind("a", {
      bindingRevision: 1,
      project: {
        sessionId: "a",
        resolvedProject: row.confirmed,
        stateStatus: row.confirmed === null ? "loading" : "known",
        revision: 1,
      },
    });
    const g = row.gates ?? gates;
    if (row.selected !== undefined) state.chooseProject(row.selected);
    state.render(g);
    state.capture(row.raw, row.attachments ?? [], true, g);
    return state.begin(g, row.channel ?? "prompt")?.text;
  }
  it("fills in the selection for every row of the table", () => {
    const rows: Row[] = [
      {
        label: "start",
        raw: "/progress start x",
        selected: "b",
        confirmed: "a",
        expected: "pj:b /progress start x",
      },
      {
        label: "skill form, unknown",
        raw: "/skill:pj-rules show",
        selected: "b",
        confirmed: null,
        expected: "pj:b /skill:pj-rules show",
      },
      {
        label: "pj-rules",
        raw: "/pj-rules show",
        selected: "b",
        confirmed: "a",
        expected: "pj:b /pj-rules show",
      },
      {
        label: "mode stays selected",
        raw: "mode:plan /progress check",
        selected: "b",
        confirmed: "a",
        expected: "pj:b /progress check",
      },
      {
        label: "not in the catalog",
        raw: "/progress check",
        selected: "b",
        confirmed: "a",
        expected: "pj:b /progress check",
        gates: { ...gates, classify: undefined },
      },
      {
        label: "none, confirmed a",
        raw: "/progress check",
        selected: "",
        confirmed: "a",
        expected: "pj:none /progress check",
      },
      {
        label: "none, unknown",
        raw: "/progress check",
        selected: "",
        confirmed: null,
        expected: "pj:none /progress check",
      },
      {
        label: "none, none",
        raw: "/progress check",
        selected: "",
        confirmed: "",
        expected: "/progress check",
      },
      {
        label: "unselected",
        raw: "/progress check",
        selected: undefined,
        confirmed: "a",
        expected: "/progress check",
      },
      {
        label: "same as confirmed",
        raw: "/progress x",
        selected: "a",
        confirmed: "a",
        expected: "/progress x",
      },
      {
        label: "typed pj token",
        raw: "/progress check pj:a",
        selected: "b",
        confirmed: "a",
        expected: "/progress check pj:a",
      },
      {
        label: "pj in a code span",
        raw: "/progress add `use pj:a here`",
        selected: "b",
        confirmed: "a",
        expected: "/progress add `use pj:a here`",
      },
      {
        label: "attachment",
        raw: "/progress x",
        selected: "b",
        confirmed: "a",
        expected: "/progress x",
        attachments: [file],
      },
      {
        label: "two lines",
        raw: "/progress a\nmore",
        selected: "b",
        confirmed: "a",
        expected: "/progress a\nmore",
      },
      {
        label: "steer",
        raw: "/progress x",
        selected: "b",
        confirmed: "a",
        expected: "/progress x",
        channel: "steer",
      },
      {
        label: "follow-up",
        raw: "/progress x",
        selected: "b",
        confirmed: "a",
        expected: "/progress x",
        channel: "follow_up",
      },
      {
        label: "other skill",
        raw: "/skill:x go",
        selected: "b",
        confirmed: "a",
        expected: "/skill:x go",
      },
      {
        label: "taskflow off",
        raw: "/progress x",
        selected: "b",
        confirmed: "a",
        expected: "/progress x",
        gates: { ...gates, taskflow: false },
      },
      {
        label: "local command",
        raw: "/help",
        selected: "b",
        confirmed: "a",
        expected: "/help",
      },
    ];
    expect(rows.map((row) => [row.label, send(row)])).toEqual(
      rows.map((row) => [row.label, row.expected]),
    );
  });
  it("leaves a line the host takes as a local or bang command as typed", () => {
    const as = (kind: BodyClass): ComposerGates => ({ ...gates, classify: () => kind });
    const base = { selected: "b", confirmed: "a" };
    const rows: Row[] = [
      { ...base, label: "local", raw: "/progress x", expected: "/progress x", gates: as("local") },
      { ...base, label: "bang", raw: "/progress x", expected: "/progress x", gates: as("bang") },
      {
        ...base,
        label: "message",
        raw: "/progress x",
        expected: "pj:b /progress x",
        gates: as("message"),
      },
      {
        ...base,
        label: "agent",
        raw: "/progress x",
        expected: "pj:b /progress x",
        gates: as("agent"),
      },
    ];
    expect(rows.map((row) => [row.label, send(row)])).toEqual(
      rows.map((row) => [row.label, row.expected]),
    );
  });
  it("leaves a line whose prefix a skill cannot carry to the existing path", () => {
    const base = { selected: "b", confirmed: "a" };
    const rows: Row[] = [
      {
        ...base,
        label: "role",
        raw: "role:review /progress x",
        expected: "pj:b role:review /progress x",
      },
      {
        ...base,
        label: "unknown mode",
        raw: "mode:zzz /progress x",
        expected: "pj:b mode:zzz /progress x",
      },
      { ...base, label: "typed pj, carried", raw: "pj:a /progress x", expected: "/progress x" },
      {
        ...base,
        label: "typed pj, carried, not listed",
        raw: "pj:a /progress x",
        expected: "/progress x",
        gates: { ...gates, projects: ["b"] },
      },
    ];
    expect(rows.map((row) => [row.label, send(row)])).toEqual(
      rows.map((row) => [row.label, row.expected]),
    );
  });
  it("matches only the two skills as whole words", () => {
    const base = { selected: "b", confirmed: "a" };
    const rows: Row[] = [
      { ...base, label: "bare", raw: "/progress", expected: "pj:b /progress" },
      {
        ...base,
        label: "bare skill form",
        raw: "/skill:pj-rules",
        expected: "pj:b /skill:pj-rules",
      },
      { ...base, label: "longer name", raw: "/progressive x", expected: "/progressive x" },
      { ...base, label: "longer pj-rules", raw: "/pj-rules-x go", expected: "/pj-rules-x go" },
      {
        ...base,
        label: "longer skill form",
        raw: "/skill:progress-x go",
        expected: "/skill:progress-x go",
      },
      { ...base, label: "tab", raw: "/progress	x", expected: "pj:b /progress	x" },
      { ...base, label: "leading blank", raw: "  /progress x", expected: "pj:b /progress x" },
      {
        ...base,
        label: "blank in selection",
        selected: "b c",
        raw: "/progress x",
        expected: "/progress x",
      },
    ];
    expect(rows.map((row) => [row.label, send(row)])).toEqual(
      rows.map((row) => [row.label, row.expected]),
    );
  });
  it("restores the sent text after a rejection and resends it", () => {
    const rows = [
      {
        label: "selection differs",
        selected: "b",
        mode: undefined,
        resend: "pj:b /progress check",
      },
      {
        label: "mode kept by the first send",
        selected: "b",
        mode: "plan",
        resend: "pj:b mode:plan /progress check",
      },
      { label: "none", selected: "(none)", mode: undefined, resend: "pj:none /progress check" },
    ];
    const firsts = ["pj:b /progress check", "pj:b /progress check", "pj:none /progress check"];
    const round = (row: (typeof rows)[number]) => {
      const state = new ComposerState();
      bind(state, "a", 1, "a");
      state.chooseProject(row.selected);
      if (row.mode) state.chooseMode(row.mode);
      state.render(gates);
      text(state, "/progress check");
      const first = state.begin(gates, "prompt")!;
      const afterSend = state.finish(first, true, gates)!;
      state.capture(afterSend, [], true, gates);
      const sent = state.retry("a", first.context.requestId)!;
      text(state, sent.text);
      const restored = state.render(gates);
      const second = state.begin(gates, "prompt")!;
      return [row.label, first.text, restored, second.text];
    };
    expect(rows.map(round)).toEqual(
      rows.map((row, i) => [row.label, firsts[i], firsts[i], row.resend]),
    );
  });
});

describe("the mode on a send", () => {
  function selected() {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    return state;
  }

  it("is kept by a prompt whose text carries no mode token", () => {
    const cases: [string, boolean][] = [
      ["pj:a /help", false],
      ["/skill:x do it", true],
      ["pj:a mode:plan /skill:x go", true],
      ["/usr/bin/env is missing", true],
    ];
    const seen = cases.map(([raw, dispatched]) => {
      const state = selected();
      text(state, raw);
      const next = state.finish(state.begin(gates, "prompt")!, dispatched, gates);
      return [raw, state.current.mode, next];
    });
    expect(seen).toEqual(cases.map(([raw]) => [raw, "plan", "pj:a mode:plan "]));
  });

  it("is consumed by a prompt whose text carries it, including one the selection added", () => {
    const state = selected();
    text(state, "hello");
    const send = state.begin(gates, "prompt")!;
    expect(send.text).toBe("pj:a mode:plan hello");
    expect(state.finish(send, true, gates)).toBe("pj:a ");
    expect(state.current.mode).toBe("");
  });
});

describe("a send with no body", () => {
  it("sends a project chosen in the selector but not a repeat of the confirmed one", () => {
    const state = confirmed("a");
    expect(state.begin(gates, "prompt")).toBeUndefined();
    state.chooseProject("b");
    state.render(gates);
    expect(state.begin(gates, "prompt")?.text).toBe("pj:b ");
  });

  it("sends a cleared project", () => {
    const state = confirmed("a");
    state.chooseProject("");
    state.render(gates);
    expect(state.begin(gates, "prompt")?.text).toBe("pj:none ");
  });

  it("treats a project as different while the confirmed one is unknown", () => {
    const state = new ComposerState();
    state.bind("a", {
      bindingRevision: 1,
      project: { sessionId: "a", resolvedProject: null, stateStatus: "loading", revision: 1 },
    });
    state.chooseProject("a");
    state.render(gates);
    expect(state.begin(gates, "prompt")?.text).toBe("pj:a ");
  });

  it("sends a typed project token written without a trailing space", () => {
    const state = confirmed("a");
    text(state, "pj:b");
    const send = state.begin(gates, "prompt");
    expect(send?.text ?? "(not sent)").toMatch(/^pj:b\s*$/);
    expect(state.project()).toBe("b");
  });

  it("sends the explore token that replaced the project", () => {
    const state = confirmed("a");
    state.inject("pj:?", false, gates);
    expect(state.begin(gates, "prompt")?.text).toBe("pj:? ");
  });

  it("sends a typed mode but not the mode the selector holds", () => {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    expect(state.begin(gates, "prompt")).toBeUndefined();
    text(state, "pj:a mode:ask ");
    expect(state.begin(gates, "prompt")?.text).toBe("pj:a mode:ask ");
  });

  it.each(["steer", "follow_up"] as const)("never sends a selector change on a %s", (channel) => {
    const state = confirmed("a");
    state.chooseProject("b");
    state.render(gates);
    const prompt = state.begin(gates, "prompt");
    expect(prompt?.text).toBe("pj:b ");
    state.cancel(prompt!);
    expect(state.begin(gates, channel)).toBeUndefined();
  });

  it("leaves the draft and its revision alone when nothing is sent", () => {
    const state = confirmed("a");
    state.capture("", [], false, gates);
    const revision = state.current.revision;
    expect(state.begin(gates, "prompt")).toBeUndefined();
    expect(state.current.raw).toBe("");
    expect(state.current.revision).toBe(revision);
  });

  it.each([
    ["pj:b", "steer"],
    ["pj:b", "follow_up"],
    ["mode:plan", "prompt"],
  ] as const)("leaves every draft field alone when %s on a %s sends nothing", (raw, channel) => {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    text(state, raw);
    const fields = () => ({ ...state.current, removed: [...state.current.removed] });
    const before = fields();
    expect(state.begin(gates, channel)).toBeUndefined();
    expect(fields()).toEqual(before);
  });
});

describe("a prefix edited on a line with a body", () => {
  const named: ComposerGates = { ...gates, projects: ["aaa", "aa", "bbb"] };
  const modal: ComposerGates = { ...gates, modes: ["plan", "plant"] };

  it("keeps the selection while the token of a line with a body is deleted", () => {
    const state = confirmed("aaa", named);
    const steps = [
      "pj:aaa hello",
      "pj:aa hello",
      "pj:a hello",
      "pj: hello",
      "pj hello",
      "p hello",
      "hello",
    ];
    for (const raw of steps) {
      text(state, raw, named);
      expect(state.project(), `after typing "${raw}"`).toBe("aaa");
    }
    expect(state.begin(named, "prompt")!.text).toBe("pj:aaa hello");
  });

  it("selects a project that shortened the token once the line is sent", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:aaa hello", named);
    text(state, "pj:aa hello", named);
    expect(state.project()).toBe("aaa");
    const send = state.begin(named, "prompt")!;
    expect(send.text).toBe("pj:aa hello");
    expect(state.project()).toBe("aa");
    expect(state.finish(send, true, named)).toBe("pj:aa ");
  });

  it("selects a mode that shortened the token once the line is sent", () => {
    const state = confirmed("a", modal);
    state.chooseMode("plant");
    state.render(modal);
    text(state, "pj:a mode:plan hello", modal);
    expect(state.current.mode).toBe("plant");
    const send = state.begin(modal, "prompt")!;
    expect(send.text).toBe("pj:a mode:plan hello");
    expect(state.current.mode).toBe("plan");
  });

  it("still follows a token that grows or changes at once", () => {
    const state = confirmed("bbb", named);
    text(state, "pj:aa hello", named);
    expect(state.project()).toBe("aa");
    text(state, "pj:aaa hello", named);
    expect(state.project()).toBe("aaa");
    text(state, "pj:bbb hello", named);
    expect(state.project()).toBe("bbb");
  });

  it("follows a typed none and a token that lost its first character at once", () => {
    const state = confirmed("a");
    text(state, "pj:none hello");
    expect(state.project()).toBe("");
    const edge: ComposerGates = { ...gates, projects: ["aab", "ab"] };
    const other = confirmed("aab", edge);
    text(other, "pj:aab hello", edge);
    text(other, "pj:ab hello", edge);
    expect(other.project()).toBe("ab");
  });
});

describe("an explore send", () => {
  const named: ComposerGates = { ...gates, projects: ["aaa", "aa", "bbb"] };
  function explored(g: ComposerGates = named) {
    const state = confirmed("aaa", g);
    state.chooseProject("bbb");
    state.render(g);
    state.inject("pj:?", false, g);
    text(state, "pj:? find it", g);
    return state;
  }

  it("keeps an explicit project choice when the host confirms another project after the send", () => {
    const state = explored();
    const send = state.begin(named, "prompt")!;
    expect(send.text).toBe("pj:? find it");
    expect(state.finish(send, true, named)).toBe("pj:bbb ");
    state.resolve({ sessionId: "a", resolvedProject: "aa", stateStatus: "known", revision: 2 });
    expect(state.render(named)).toBe("pj:bbb ");
    expect(state.project()).toBe("bbb");
  });

  it("keeps the choice when the explore token goes out on a steer", () => {
    const state = explored();
    const send = state.begin(named, "steer")!;
    expect(send.text).toBe("pj:? find it");
    expect(state.finish(send, true, named)).toBe("pj:bbb ");
    state.resolve({ sessionId: "a", resolvedProject: "aa", stateStatus: "known", revision: 2 });
    expect(state.render(named)).toBe("pj:bbb ");
    expect(state.project()).toBe("bbb");
  });
});

describe("a half-written token and an injected text", () => {
  const named: ComposerGates = { ...gates, projects: ["aaa", "aa", "bbb"] };

  it("replaces a half-written project token from the selection before the merge", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:aa", named);
    expect(state.inject("@file.ts", false, named)).toBe("pj:aaa @file.ts");
    expect(state.begin(named, "prompt")!.text).toBe("pj:aaa @file.ts");
  });

  it("replaces a half-written mode token from the selection before the merge", () => {
    const state = confirmed("aaa", named);
    state.chooseMode("plan");
    state.render(named);
    text(state, "pj:aaa mode:pl", named);
    expect(state.inject("@file.ts", false, named)).toBe("pj:aaa mode:plan @file.ts");
  });

  it("keeps a complete typed token and a role while the text is merged", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:bbb role:x", named);
    expect(state.inject("@file.ts", false, named)).toBe("pj:bbb role:x @file.ts");
  });

  it("follows a complete token that stands before a half-written role", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:bbb role:x", named);
    expect(state.inject("@file.ts", false, named)).toBe("pj:bbb role:x @file.ts");
    expect(state.project()).toBe("bbb");
    expect(state.render(named)).toBe("pj:bbb role:x @file.ts");
  });

  it("replaces an unlisted project typed earlier once its body is gone", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:zzz hello", named);
    text(state, "pj:zzz", named);
    expect(state.inject("@file.ts", false, named)).toBe("pj:aaa @file.ts");
  });

  it("moves the revision only when a half-written token was replaced", () => {
    const state = confirmed("aaa", named);
    text(state, "pj:aa", named);
    const before = state.current.revision;
    state.replaceHalfWritten(named);
    expect(state.current.raw).toBe("pj:aaa ");
    expect(state.current.revision).toBe(before + 1);
    state.replaceHalfWritten(named);
    expect(state.current.revision).toBe(before + 1);
  });

  it("leaves a draft that is being composed alone", () => {
    const state = confirmed("aaa", named);
    state.capture("pj:aa", [], true, named, true);
    state.replaceHalfWritten(named);
    expect(state.current.raw).toBe("pj:aa");
  });
});

describe("an unfinished token on a send", () => {
  it.each(["pj:", "mode:", "role:", "pj:a mode:", "pj:a role:", 'role:"abc', 'pj:a role:"abc'])(
    "does not send %s on any channel and leaves the draft alone",
    (raw) => {
      for (const channel of ["prompt", "steer", "follow_up"] as const) {
        const state = confirmed("a");
        text(state, raw);
        const revision = state.current.revision;
        expect(state.begin(gates, channel), `${channel} ${raw}`).toBeUndefined();
        expect(state.current.raw).toBe(raw);
        expect(state.current.revision).toBe(revision);
      }
    },
  );

  it.each(['role:"abc', 'pj:b role:"abc', 'pj:b role:"abc def', 'mode:"pl'])(
    "does not send %s when the selected project differs from the confirmed one",
    (raw) => {
      const state = confirmed("a");
      state.chooseProject("b");
      text(state, raw);
      expect(state.begin(gates, "prompt")).toBeUndefined();
      expect(state.current.raw).toBe(raw);
    },
  );

  it("sends a role whose quote is closed", () => {
    const state = confirmed("a");
    text(state, 'role:"a b" hello');
    expect(state.begin(gates, "prompt")!.text).toBe('pj:a role:"a b" hello');
  });

  it.each([
    'role:"abc',
    'role:"abc def',
    'pj:a role:"abc\nmore',
    'mode:"pl /help',
    ' pj:"x is text',
  ])("says that %j is held back by its open quote", (raw) => {
    const state = confirmed("a");
    text(state, raw);
    expect(state.heldByOpenQuote).toBe(true);
  });

  it.each(["pj:", "role:", "pj:a mode:", 'role:"a b" hello', 'hello role:"abc', "pj:aa", ""])(
    "does not say that %j is held back by an open quote",
    (raw) => {
      const state = confirmed("a");
      text(state, raw);
      expect(state.heldByOpenQuote).toBe(false);
    },
  );

  it("does not report an open quote while the input is being composed", () => {
    const state = confirmed("a");
    state.capture('role:"abc', [], true, gates, true);
    expect(state.heldByOpenQuote).toBe(false);
  });

  it("sends the line once the token is finished", () => {
    const state = confirmed("a");
    text(state, "mode:");
    expect(state.begin(gates, "prompt")).toBeUndefined();
    text(state, "mode:plan hello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:a mode:plan hello");
  });
});

describe("what the state keeps of a deleted key", () => {
  it("keeps a deleted key deleted when the draft moves to another session", () => {
    const state = confirmed("a");
    text(state, "hello");
    state.bind("b", {
      bindingRevision: 2,
      transferFrom: "a",
      transferRevision: 5,
      project: { sessionId: "b", resolvedProject: "a", stateStatus: "known", revision: 2 },
    });
    expect(state.render(gates)).toBe("hello");
  });

  it("writes a deleted mode token again when the mode selector is used", () => {
    const state = confirmed("a");
    state.chooseMode("plan");
    state.render(gates);
    text(state, "pj:a hello");
    state.chooseMode("ask");
    expect(state.render(gates)).toBe("pj:a mode:ask hello");
  });

  it("neither shows nor sends an unlisted project that was typed and then deleted", () => {
    const state = confirmed("a");
    text(state, "pj:zzz hello");
    text(state, "hello");
    expect(state.render(gates)).toBe("hello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:a hello");
  });

  it("does not send pj:none typed over a confirmed none", () => {
    const state = confirmed("");
    text(state, "pj:none ");
    expect(state.begin(gates, "prompt")).toBeUndefined();
  });

  it("clears a deleted key when a fork replaces the body", () => {
    const state = confirmed("a");
    text(state, "hello");
    state.inject("forked", true, gates);
    expect(state.render(gates)).toBe("pj:a forked");
  });
});

describe("a line led by whitespace before a command", () => {
  it("sends a newline before a slash as typed, without the prefix", () => {
    const state = confirmed("a");
    text(state, "\n/help");
    expect(state.begin(gates, "prompt")!.text).toBe("\n/help");
  });

  it("sends a leading space before a command as typed, without the prefix", () => {
    const state = confirmed("a");
    text(state, " /hlep");
    expect(state.begin(gates, "prompt")!.text).toBe(" /hlep");
  });
});

describe("a project that could not be read", () => {
  it("is written as pj:none, in the draft and on a send after the prefix was deleted", () => {
    const state = new ComposerState();
    state.bind("a", {
      bindingRevision: 1,
      project: { sessionId: "a", resolvedProject: null, stateStatus: "error", revision: 1 },
    });
    expect(state.render(gates)).toBe("pj:none ");
    text(state, "hello");
    expect(state.begin(gates, "prompt")!.text).toBe("pj:none hello");
  });
});

describe("binding revisions and pending transitions", () => {
  it("rejects a transition that is not newer than the binding or the pending one", () => {
    const state = new ComposerState();
    bind(state, "a", 5);
    expect(state.transition("a", "b", 5)).toBe(false);
    expect(state.transition("a", "b", 6)).toBe(true);
    expect(state.transition("a", "b", 6)).toBe(false);
    expect(state.transition("a", "c", 4)).toBe(false);
  });

  it("accepts a snapshot that is not older than the binding and belongs to the pending target", () => {
    const state = new ComposerState();
    bind(state, "a", 5);
    const snapshot = (id: string, revision: number) => ({
      bindingRevision: revision,
      project: { sessionId: id, resolvedProject: "", stateStatus: "known" as const, revision },
    });
    expect(state.acceptsSnapshot("a", snapshot("a", 4))).toBe(false);
    expect(state.acceptsSnapshot("a", snapshot("a", 5))).toBe(true);
    expect(state.acceptsSnapshot("a")).toBe(true);
    state.transition("a", "b", 6);
    expect(state.acceptsSnapshot("b", snapshot("b", 5))).toBe(false);
    expect(state.acceptsSnapshot("c", snapshot("c", 6))).toBe(false);
    expect(state.acceptsSnapshot("b", snapshot("b", 6))).toBe(true);
  });

  it("does not bind an older revision, nor an owner other than the pending one", () => {
    const state = new ComposerState();
    bind(state, "a", 5);
    expect(bind(state, "b", 3)).toBe(false);
    expect(state.sessionId).toBe("a");
    state.transition("a", "b", 6);
    expect(bind(state, "c", 7)).toBe(false);
    expect(state.sessionId).toBe("a");
    expect(bind(state, "b", 6)).toBe(true);
  });
});

describe("a prefix typed while composing or left unfinished", () => {
  it("does not move the selection", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.capture("mode:ask hello", [], true, gates, true);
    expect(state.current.mode).toBe("");
    text(state, "pj:b");
    expect(state.project()).toBe("");
    text(state, "pj:b mode:");
    expect(state.project()).toBe("");
  });
});

describe("pruning drafts", () => {
  it("keeps the displayed session's draft when the live list does not name it", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    text(state, "draft-a");
    state.prune([]);
    expect(state.current.raw).toBe("draft-a");
  });

  it("keeps the draft of the session a pending transition leads to", () => {
    const state = new ComposerState();
    bind(state, "b", 1);
    text(state, "draft-b");
    bind(state, "a", 2);
    state.transition("a", "b", 3);
    state.prune([]);
    bind(state, "b", 3);
    expect(state.current.raw).toBe("draft-b");
  });

  it("drops the draft and the retry record of a session that is no longer live", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    text(state, "hello");
    const send = state.begin(gates, "prompt")!;
    state.finish(send, true, gates);
    text(state, "later");
    bind(state, "b", 2);
    state.prune(["b"]);
    expect(state.retry("a", send.context.requestId)).toBeUndefined();
    bind(state, "a", 3);
    expect(state.current.raw).toBe("");
  });
});

describe("a transfer between sessions", () => {
  it("does not overwrite a target that was edited before the transfer arrived", () => {
    const state = new ComposerState();
    bind(state, "old", 1);
    text(state, "draft-old");
    bind(state, "new", 2);
    text(state, "newer");
    state.transfer("old", "new", 5);
    expect(state.current.raw).toBe("newer");
  });

  it("is applied once even when the source changes afterwards", () => {
    const state = new ComposerState();
    bind(state, "old", 1);
    state.transfer("old", "new", 5);
    text(state, "later");
    state.transfer("old", "new", 5);
    bind(state, "new", 2);
    expect(state.current.raw).toBe("");
  });

  it("does not share the record of deleted keys with its source", () => {
    const state = new ComposerState();
    bind(state, "old", 1, "a");
    state.render(gates);
    text(state, "hello");
    state.transfer("old", "new", 5);
    bind(state, "new", 2, "a");
    state.chooseProject("b");
    bind(state, "old", 3, "a");
    expect(state.current.removed.has("pj")).toBe(true);
  });
});

describe("what a prompt that was not dispatched keeps", () => {
  it("keeps the mode of a prompt whose text carries it", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    state.chooseMode("plan");
    text(state, state.render(gates) + "hello");
    const send = state.begin(gates, "prompt")!;
    expect(send.text).toBe("pj:a mode:plan hello");
    state.finish(send, false, gates);
    expect(state.current.mode).toBe("plan");
  });
});

describe("an injected text and the gates", () => {
  it("selects a listed project and mode", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.inject("pj:b mode:ask hi", false, gates);
    expect(state.project()).toBe("b");
    expect(state.current.mode).toBe("ask");
  });

  it("does not select a project while taskflow is off, nor a mode while role mode is off", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.inject("pj:b mode:ask hi", false, { ...gates, taskflow: false, roleMode: false });
    expect(state.project()).toBe("");
    expect(state.current.mode).toBe("");
  });

  it("does not write the selected mode into the draft while role mode is off", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.chooseMode("plan");
    expect(state.render({ ...gates, roleMode: false })).toBe("");
    expect(state.render(gates)).toBe("mode:plan ");
  });

  it("drops the attachments only when a fork replaces the body", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.capture("x", [file], true, gates);
    state.inject("pj:a more", false, gates);
    expect(state.current.attachments).toEqual([file]);
    state.inject("pj:a fork", true, gates);
    expect(state.current.attachments).toEqual([]);
  });

  it("builds a fork's prefix from the selection, not from the typed text", () => {
    const state = new ComposerState();
    bind(state, "a", 1, "a");
    state.chooseMode("plan");
    text(state, "pj:zzz old");
    expect(state.inject("fork body", true, gates)).toBe("pj:a mode:plan fork body");
  });
});

describe("a draft that a project notice created before its session was shown", () => {
  it("takes neither the project nor the mode of the session that was shown", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    state.chooseProject("a");
    state.chooseMode("plan");
    state.resolve({ sessionId: "b", resolvedProject: "", stateStatus: "known", revision: 1 });
    bind(state, "b", 2);
    expect(state.project()).toBe("");
    expect(state.current.mode).toBe("");
  });
});

describe("a send that a switch dropped", () => {
  it("does not keep the next send from beginning", () => {
    const state = new ComposerState();
    bind(state, "a", 1);
    text(state, "hello");
    const dropped = state.begin(gates, "prompt")!;
    bind(state, "b", 2);
    expect(state.valid(dropped)).toBe(false);
    text(state, "again");
    expect(state.begin(gates, "prompt")).toBeDefined();
  });
});

describe("ComposerState before the first session is bound", () => {
  it("keeps what was typed for the first session bound", () => {
    const state = new ComposerState();
    text(state, "/settings");
    bind(state, "a", 1);
    expect(state.current.raw).toBe("/settings");
    expect(state.render(gates)).toContain("/settings");
  });

  it("gives what was typed to the first session only", () => {
    const state = new ComposerState();
    text(state, "/settings");
    bind(state, "a", 1);
    bind(state, "b", 2);
    expect(state.current.raw).toBe("");
    bind(state, "a", 3);
    expect(state.current.raw).toBe("/settings");
  });
});
