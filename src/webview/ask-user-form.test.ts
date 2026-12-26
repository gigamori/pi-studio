// @vitest-environment happy-dom
import { render } from "lit";
import { beforeEach, describe, expect, it } from "vitest";
import {
  askUserRenderer,
  dismissAskUser,
  hideAskUserOfOtherSessions,
  initAskUserForms,
  receiveAskUser,
} from "./ask-user-form.ts";

const posted: any[] = [];
let shownSession = "session-A";

const SINGLE = {
  question: "Apply the change to rules.md?",
  header: "Apply",
  options: [
    { label: "Yes, apply", description: "Write the change" },
    { label: "No, cancel", description: "Stop without changes" },
  ],
  multiSelect: false,
};
const MULTI = {
  question: "Which folders?",
  header: "Folders",
  options: [
    { label: "src", description: "Sources" },
    { label: "docs", description: "Documents" },
  ],
  multiSelect: true,
};

let container: HTMLElement;

async function draw(
  questions: unknown[],
  toolCallId = "call-1",
  result?: unknown,
): Promise<HTMLElement> {
  const { content } = askUserRenderer.render(
    "ask_user",
    { questions },
    result as any,
    result === undefined,
    toolCallId,
  );
  render(content, container);
  const element = container.querySelector("pi-ask-user") as any;
  await element.updateComplete;
  return element;
}

async function settled(element: any): Promise<void> {
  await element.updateComplete;
}

function form(
  questions: unknown[],
  dialogId = "dlg-1",
  toolCallId = "call-1",
  sessionId = "session-A",
) {
  receiveAskUser({
    kind: "ask_user",
    dialogId,
    toolCallId,
    questions: questions as any,
    sessionId,
  });
}

const options = (question = 0) => [
  ...container.querySelectorAll<HTMLInputElement>(
    `[data-ask-user-question="${question}"] [data-ask-user-option]`,
  ),
];
const other = (question = 0) =>
  container.querySelector<HTMLInputElement>(
    `[data-ask-user-question="${question}"] [data-ask-user-other]`,
  );
const otherChoice = (question = 0) =>
  container.querySelector<HTMLInputElement>(
    `[data-ask-user-question="${question}"] [data-ask-user-other-choice]`,
  );
const submit = () => container.querySelector<HTMLButtonElement>("[data-ask-user-submit]");
const close = () => container.querySelector<HTMLButtonElement>("[data-ask-user-close]");

function pick(input: HTMLInputElement): void {
  input.click();
}

function type(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  dismissAskUser();
  posted.length = 0;
  shownSession = "session-A";
  initAskUserForms({
    post: (message) => posted.push(message),
    ofAnotherSession: (sessionId) => !!sessionId && sessionId !== shownSession,
  });
  document.body.innerHTML = "<div id=c></div>";
  container = document.getElementById("c")!;
});

describe("an ask_user tool call that the host has not asked on this face", () => {
  it("shows each header, question and option with its description, and offers no controls", async () => {
    await draw([SINGLE]);

    const text = container.textContent ?? "";
    for (const part of ["Apply", SINGLE.question, "Yes, apply", "Write the change", "No, cancel"]) {
      expect(text).toContain(part);
    }
    expect(options()).toEqual([]);
    expect(submit()).toBeNull();
  });
});

describe("an ask_user form the host asked on this face", () => {
  it("takes a choice for a single-select question and sends it once the user submits", async () => {
    const element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);

    expect(options().map((o) => o.type)).toEqual(["radio", "radio"]);
    expect(submit()!.disabled).toBe(true);
    pick(options()[1]!);
    await settled(element);
    expect(submit()!.disabled).toBe(false);
    submit()!.click();

    expect(posted).toEqual([
      { kind: "ask_user_result", dialogId: "dlg-1", answers: [{ selected: ["No, cancel"] }] },
    ]);
  });

  it("takes an Other text in place of a choice, and cannot be sent while the Other text is empty", async () => {
    const element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);

    pick(otherChoice()!);
    await settled(element);
    expect(submit()!.disabled).toBe(true);
    type(other()!, "After the review");
    await settled(element);
    submit()!.click();

    expect(posted.at(-1)).toEqual({
      kind: "ask_user_result",
      dialogId: "dlg-1",
      answers: [{ selected: [], other: "After the review" }],
    });
  });

  it("can be sent with no choice for a multi-select question, and sends the choices in the order offered with the Other text", async () => {
    const element = await draw([MULTI]);
    form([MULTI]);
    await settled(element);

    expect(options().map((o) => o.type)).toEqual(["checkbox", "checkbox"]);
    expect(submit()!.disabled).toBe(false);
    pick(options()[1]!);
    pick(options()[0]!);
    type(other()!, "tests");
    await settled(element);
    submit()!.click();

    expect(posted.at(-1)!.answers).toEqual([{ selected: ["src", "docs"], other: "tests" }]);
  });

  it("answers every question in one submission, one answer per question in order", async () => {
    const element = await draw([SINGLE, MULTI]);
    form([SINGLE, MULTI]);
    await settled(element);

    pick(options(0)[0]!);
    await settled(element);
    submit()!.click();

    expect(posted.at(-1)!.answers).toEqual([{ selected: ["Yes, apply"] }, { selected: [] }]);
  });

  it("sends no answer when the user closes it", async () => {
    const element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);

    close()!.click();

    expect(posted).toEqual([{ kind: "ask_user_result", dialogId: "dlg-1", answers: null }]);
  });

  it("keeps a choice when the tool call is drawn again", async () => {
    let element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);
    pick(options()[1]!);
    await settled(element);

    render(null, container);
    element = await draw([SINGLE]);

    expect(options()[1]!.checked).toBe(true);
    expect(submit()!.disabled).toBe(false);
  });

  it("is offered when the host's form arrives before the tool call is drawn", async () => {
    form([SINGLE]);

    await draw([SINGLE]);

    expect(options()).toHaveLength(2);
  });

  it("is not offered at another tool call", async () => {
    form([SINGLE], "dlg-1", "call-1");

    await draw([SINGLE], "call-2");

    expect(options()).toEqual([]);
  });

  it("marks its element as waiting while it is offered, and not once the host dismisses it", async () => {
    const element = await draw([SINGLE]);
    expect(element.hasAttribute("data-waiting")).toBe(false);
    form([SINGLE]);
    await settled(element);

    expect(element.hasAttribute("data-waiting")).toBe(true);
    dismissAskUser("dlg-1");
    await settled(element);
    expect(element.hasAttribute("data-waiting")).toBe(false);
  });

  it("does not mark its element as waiting once the tool call has its result", async () => {
    form([SINGLE]);

    const element = await draw([SINGLE], "call-1", {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "ask_user",
      isError: false,
      content: [],
      details: {
        answers: [{ header: "Apply", question: SINGLE.question, selected: ["Yes, apply"] }],
      },
    });

    expect(element.hasAttribute("data-waiting")).toBe(false);
  });

  it("is no longer offered once the host dismisses it", async () => {
    const element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);

    dismissAskUser("dlg-1");
    await settled(element);

    expect(options()).toEqual([]);
    expect(posted).toEqual([]);
  });
});

describe("an ask_user form of another session than the one this face shows", () => {
  it("is not offered", async () => {
    form([SINGLE], "dlg-1", "call-1", "session-B");

    await draw([SINGLE]);

    expect(options()).toEqual([]);
  });

  it("is withdrawn without an answer when the face comes to show another session", async () => {
    const element = await draw([SINGLE]);
    form([SINGLE]);
    await settled(element);
    expect(options()).toHaveLength(2);

    shownSession = "session-B";
    hideAskUserOfOtherSessions("session-B");
    await settled(element);

    expect(options()).toEqual([]);
    expect(posted).toEqual([]);
  });
});

describe("an ask_user tool call that has its result", () => {
  it("shows the chosen labels and the Other text", async () => {
    await draw([SINGLE, MULTI], "call-1", {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "ask_user",
      isError: false,
      content: [],
      details: {
        answers: [
          { header: "Apply", question: SINGLE.question, selected: ["Yes, apply"] },
          { header: "Folders", question: MULTI.question, selected: [], other: "tests" },
        ],
      },
    });

    const text = container.textContent ?? "";
    expect(text).toContain("Yes, apply");
    expect(text).toContain("tests");
    expect(options()).toEqual([]);
  });

  it("says that the questions were not answered when the result is an error", async () => {
    await draw([SINGLE], "call-1", {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "ask_user",
      isError: true,
      content: [{ type: "text", text: "closed" }],
      details: { answers: null },
    });

    expect(container.textContent).toContain("Not answered");
  });
});
