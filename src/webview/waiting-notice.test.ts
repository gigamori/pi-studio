// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WaitingNotice } from "./waiting-notice.ts";
import type { TabInfo } from "./protocol.ts";

const TABS: TabInfo[] = [
  { tabId: "tab-a", sessionId: "session-a", sessionPath: "", name: "Alpha" },
  { tabId: "tab-b", sessionId: "session-b", sessionPath: "", name: "Beta" },
  { tabId: "tab-c", sessionId: "session-c", sessionPath: "", name: "Gamma" },
];

let shown: string | undefined;
let opened: string[];

function make(): WaitingNotice {
  const notice = new WaitingNotice({
    displayedSession: () => shown,
    open: (sessionId) => opened.push(sessionId),
  });
  document.body.innerHTML = "";
  document.body.append(notice.el);
  return notice;
}

const line = () => document.getElementById("waiting-notice-line") as HTMLElement;
const isShown = () => line().style.display !== "none";

beforeEach(() => {
  shown = "session-a";
  opened = [];
});

describe("the line that names a session waiting for an answer", () => {
  it("shows the name of another tab whose session waits for an answer", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-b": "question" });

    expect(isShown()).toBe(true);
    expect(line().textContent).toContain('"Beta" is waiting for your answer');
    expect(line().getAttribute("role")).toBe("status");
  });

  it.each([
    ["permission", '"Beta" is waiting for your permission'],
    ["question", '"Beta" is waiting for your answer'],
    ["auth", '"Beta" is waiting for authentication'],
  ] as const)("words the line for a tab that waits in %s", (kind, text) => {
    const notice = make();

    notice.handleTabs(TABS, { "session-b": kind });

    expect(isShown()).toBe(true);
    expect(line().textContent).toContain(text);
  });

  it("counts the waiting tabs of all three kinds, and names the first by the kind it waits in", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-b": "auth", "session-c": "permission" });

    expect(line().textContent).toContain('"Beta" is waiting for authentication');
    expect(line().textContent).toContain("(+1)");
  });

  it("is not shown for a question of the session the face shows", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-a": "question" });

    expect(isShown()).toBe(false);
  });

  it("is not shown before the face shows a session", () => {
    shown = undefined;
    const notice = make();

    notice.handleTabs(TABS, { "session-b": "question" });

    expect(isShown()).toBe(false);
  });

  it("is not shown for a session that has no tab", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-x": "question" });

    expect(isShown()).toBe(false);
  });

  it("is not shown for the other states of a session", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-b": "running", "session-c": "error" });

    expect(isShown()).toBe(false);
  });

  it("names the first waiting tab in the order of the tabs and counts the others", () => {
    const notice = make();

    notice.handleTabs(TABS, { "session-c": "question", "session-b": "question" });

    expect(line().textContent).toContain('"Beta" is waiting for your answer');
    expect(line().textContent).toContain("(+1)");
  });

  it("goes when the statuses no longer carry the question", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });

    notice.handleStatuses({ "session-b": "running" });

    expect(isShown()).toBe(false);
  });

  it("goes when a tabs message carries no statuses, which means no session has one", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });

    notice.handleTabs(TABS, undefined);

    expect(isShown()).toBe(false);
  });

  it("goes when the face comes to show the waiting session", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });

    shown = "session-b";
    notice.refresh();

    expect(isShown()).toBe(false);
  });

  it("shows on a face just built from the tabs message it is first sent, as after a reload", () => {
    const notice = make();
    expect(isShown()).toBe(false);

    notice.handleTabs(TABS, { "session-b": "question" });

    expect(isShown()).toBe(true);
  });

  it("asks to go to the first waiting session when Open is pressed", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-c": "question", "session-b": "question" });

    (document.getElementById("waiting-notice-open") as HTMLButtonElement).click();

    expect(opened).toEqual(["session-b"]);
  });

  it("stays hidden after its close button until another session starts waiting", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });

    (document.getElementById("waiting-notice-dismiss") as HTMLButtonElement).click();
    expect(isShown()).toBe(false);
    notice.handleStatuses({ "session-b": "question" });
    expect(isShown(), "the same session still waiting does not bring it back").toBe(false);
    notice.handleStatuses({ "session-b": "question", "session-c": "question" });

    expect(isShown()).toBe(true);
  });

  it("comes back after its close button when a session that stopped waiting waits again", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });
    (document.getElementById("waiting-notice-dismiss") as HTMLButtonElement).click();

    notice.handleStatuses({});
    notice.handleStatuses({ "session-b": "question" });

    expect(isShown()).toBe(true);
  });
});

describe("where the line sits", () => {
  it("is inside a holder of no height, placed over what follows it rather than in the flow", () => {
    make();

    const holder = document.getElementById("waiting-notice") as HTMLElement;
    expect(holder.style.height).toBe("0px");
    expect(holder.style.position).toBe("relative");
    expect(holder.style.flexShrink).toBe("0");
    expect(line().parentElement).toBe(holder);
    expect(line().style.position).toBe("absolute");
    expect(line().style.top).toBe("0px");
    expect(line().style.right).toBe("0px");
    expect(line().style.whiteSpace).toBe("nowrap");
  });

  it("is shown and hidden in place: the same element, no element added, the focus left where it was", () => {
    const notice = make();
    const input = document.createElement("textarea");
    document.body.append(input);
    input.focus();
    const holder = document.getElementById("waiting-notice") as HTMLElement;
    const before = line();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    notice.handleTabs(TABS, { "session-b": "question" });
    notice.handleStatuses({});
    notice.handleStatuses({ "session-b": "question" });

    expect(line()).toBe(before);
    expect(holder.children).toHaveLength(1);
    expect(document.body.children).toHaveLength(2);
    expect(document.activeElement).toBe(input);
    expect(focus).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it("keeps the focus in the input when its buttons are pressed with a pointer", () => {
    const notice = make();
    notice.handleTabs(TABS, { "session-b": "question" });

    for (const id of ["waiting-notice-open", "waiting-notice-dismiss"]) {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      document.getElementById(id)!.dispatchEvent(down);
      expect(down.defaultPrevented, id).toBe(true);
    }
  });
});
