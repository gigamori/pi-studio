// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isAskUserOffered } from "./ask-user-form.ts";

const posted: { kind: string; [key: string]: unknown }[] = [];

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const snapshot = (sessionId: string) => ({
  kind: "snapshot",
  data: {
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    sessionId,
    messageCount: 0,
  },
});

const confirmFor = (sessionId: string) => ({
  kind: "confirm",
  confirmId: "c1",
  message: "Run it?",
  buttons: ["Yes", "No"],
  sessionId,
});
const inputFor = (sessionId: string) => ({
  kind: "input",
  inputId: "i1",
  message: "Name?",
  sessionId,
});
const listFor = (sessionId: string) => ({
  kind: "item_list",
  pickerId: "pick-1",
  title: "Which?",
  items: [{ id: "a", label: "a" }],
  sessionId,
});

const formFor = (sessionId: string) => ({
  kind: "ask_user",
  dialogId: "ask-1",
  toolCallId: "call-1",
  questions: [
    {
      question: "Go?",
      header: "Go",
      options: [{ label: "Yes", description: "Go on" }],
      multiSelect: false,
    },
  ],
  sessionId,
});

const confirmShown = () =>
  document.querySelector<HTMLElement>(".overlay-confirm")!.parentElement!.style.display === "flex";
const inputShown = () =>
  document.querySelector<HTMLElement>(".overlay-input")!.parentElement!.style.display === "flex";
const listShown = () => document.getElementById("sdk-item-picker")!.style.display !== "none";

const DIALOGS = [
  { name: "a confirmation", open: confirmFor, shown: confirmShown },
  { name: "a text input", open: inputFor, shown: inputShown },
  { name: "a list", open: listFor, shown: listShown },
  { name: "an ask_user form", open: formFor, shown: () => isAskUserOffered("call-1") },
];

const ANSWER_KINDS = ["confirm_result", "input_result", "pick_item", "ask_user_result"];
const answersPosted = () => posted.filter((message) => ANSWER_KINDS.includes(message.kind));

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (message: { kind: string }) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
  for (const answer of [
    { kind: "session_up" },
    snapshot("session-A"),
    { kind: "history", data: [], entryIds: [] },
    {
      kind: "tabs",
      tabs: [
        { tabId: "tab-A", sessionId: "session-A", sessionPath: "", name: "A" },
        { tabId: "tab-B", sessionId: "session-B", sessionPath: "", name: "B" },
      ],
      activeTabId: "tab-A",
    },
    { kind: "ui_config", enableRoleMode: false, enableTaskflow: false, mermaid: {}, modes: [] },
  ]) {
    hostSays(answer);
  }
  await settle(300);
});

beforeEach(() => {
  hostSays({ kind: "dismiss_dialog" });
  hostSays(snapshot("session-A"));
  posted.length = 0;
});

afterEach(() => {
  hostSays({ kind: "dismiss_dialog" });
});

describe("a dialog that names another session than the one shown", () => {
  it.each(DIALOGS)("does not show $name, and answers nothing", ({ open, shown }) => {
    hostSays(open("session-B"));

    expect(shown()).toBe(false);
    expect(answersPosted()).toEqual([]);
  });
});

describe("a dialog that names the session shown", () => {
  it.each(DIALOGS)("shows $name", ({ open, shown }) => {
    hostSays(open("session-A"));

    expect(shown()).toBe(true);
  });

  it.each(DIALOGS)(
    "keeps $name open when a snapshot of the same session arrives",
    ({ open, shown }) => {
      hostSays(open("session-A"));

      hostSays(snapshot("session-A"));

      expect(shown()).toBe(true);
      expect(answersPosted()).toEqual([]);
    },
  );
});

describe("a dialog that names no session", () => {
  it.each(DIALOGS)("shows $name whatever session is shown", ({ open, shown }) => {
    hostSays(open(""));

    expect(shown()).toBe(true);
  });
});

describe("a dialog that is open when a snapshot shows another session", () => {
  it.each(DIALOGS)("hides $name and sends no answer for it", ({ open, shown }) => {
    hostSays(open("session-A"));
    expect(shown()).toBe(true);

    hostSays(snapshot("session-B"));

    expect(shown()).toBe(false);
    expect(answersPosted()).toEqual([]);
  });
});
