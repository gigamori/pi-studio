// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDashboardEntry, SessionDashboardViewMsg } from "../webview/protocol.ts";

function entry(id: string, over: Partial<SessionDashboardEntry> = {}): SessionDashboardEntry {
  return {
    id,
    path: `/p/${id}.jsonl`,
    name: `name ${id}`,
    cwd: "/repo",
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-02T00:00:00.000Z",
    messageCount: 1,
    checkpointCount: 0,
    firstMessage: `first ${id}`,
    ...over,
  };
}

function send(msg: SessionDashboardViewMsg): void {
  window.dispatchEvent(new MessageEvent("message", { data: msg }));
}

function sessionsData(sessions: SessionDashboardEntry[]): void {
  send({ kind: "sessions_data", sessions, scope: "workspace", currentCwd: "/repo" });
}

const rowOf = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.db-row[data-session-id="${id}"]`)!;

const dotOf = (id: string): HTMLElement | null =>
  rowOf(id).querySelector<HTMLElement>(".db-row-status");

const renameButtonOf = (id: string): HTMLElement =>
  rowOf(id).querySelector<HTMLElement>("[data-rename]")!;

const dotStatuses = (): Record<string, string | null> =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>(".db-row")].map((row) => [
      row.dataset.sessionId!,
      row.querySelector(".db-row-status")?.getAttribute("data-status") ?? null,
    ]),
  );

let postMessage = vi.fn<(msg: unknown) => void>();

const posted = (action: string) =>
  postMessage.mock.calls.map((c) => c[0] as { action: string }).filter((m) => m.action === action);

const blur = (input: HTMLElement) => input.dispatchEvent(new FocusEvent("blur"));

const key = (input: HTMLElement, k: string) =>
  input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

beforeEach(async () => {
  vi.resetModules();
  postMessage = vi.fn<(msg: unknown) => void>();
  document.body.innerHTML = `<div id="dashboard"></div>`;
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage,
    getState: () => undefined,
    setState: () => {},
  });
  await import("./session-dashboard-entry.ts");
});

afterEach(() => {
  delete (globalThis as any).acquireVsCodeApi;
  document.body.innerHTML = "";
});

describe("the dot on the rows of the session dashboard", () => {
  it.each([
    ["permission", "Waiting for your permission", "oklch(0.75 0.15 60)"],
    ["question", "Waiting for your answer", "oklch(0.75 0.15 60)"],
    ["auth", "Waiting for authentication", "oklch(0.75 0.15 60)"],
    ["running", "Running", "oklch(0.75 0.15 145)"],
    ["waiting", "Waiting to resume automatically", "oklch(0.65 0 0)"],
    ["error", "Stopped with an error", "oklch(0.65 0.2 25)"],
  ] as const)(
    "draws a %s dot at the start of the name of a row that has the status, with its color, title and aria-label",
    (status, label, color) => {
      sessionsData([entry("a", { status }), entry("b")]);

      const dot = dotOf("a")!;
      expect(dot).not.toBeNull();
      expect(dot.textContent).toBe("●");
      expect(dot.getAttribute("role")).toBe("img");
      expect(dot.getAttribute("title")).toBe(label);
      expect(dot.getAttribute("aria-label")).toBe(label);
      expect(dot.getAttribute("style")).toContain(`color:${color}`);
      expect(dot.parentElement?.className).toContain("db-row-name");
      expect(dot.parentElement?.firstElementChild).toBe(dot);
      expect(dotOf("b")).toBeNull();
    },
  );

  it("draws no dot on any row when no entry has a status", () => {
    sessionsData([entry("a"), entry("b")]);

    expect(document.querySelectorAll(".db-row")).toHaveLength(2);
    expect(document.querySelectorAll(".db-row-status")).toHaveLength(0);
  });

  it("tags each row with the id of its session", () => {
    sessionsData([entry("a"), entry("b")]);

    expect(
      [...document.querySelectorAll<HTMLElement>(".db-row")].map((r) => r.dataset.sessionId),
    ).toEqual(["a", "b"]);
  });
});

describe("a session_status message on an open dashboard", () => {
  it("adds the dot to the row of the session and leaves the other rows alone", () => {
    sessionsData([entry("a"), entry("b")]);

    send({ kind: "session_status", sessionId: "a", status: "running" });

    expect(dotStatuses()).toEqual({ a: "running", b: null });
  });

  it("replaces a dot with the dot of the new status", () => {
    sessionsData([entry("a", { status: "running" }), entry("b")]);

    send({ kind: "session_status", sessionId: "a", status: "error" });

    expect(dotStatuses()).toEqual({ a: "error", b: null });
    expect(rowOf("a").querySelectorAll(".db-row-status")).toHaveLength(1);
    expect(dotOf("a")!.getAttribute("title")).toBe("Stopped with an error");
  });

  it("takes the dot away when the message has no status", () => {
    sessionsData([entry("a", { status: "question" }), entry("b", { status: "running" })]);

    send({ kind: "session_status", sessionId: "a" });

    expect(dotStatuses()).toEqual({ a: null, b: "running" });
  });

  it("keeps the status on the entry, so a later full draw has the same dot", () => {
    sessionsData([entry("a"), entry("b")]);
    send({ kind: "session_status", sessionId: "a", status: "waiting" });

    send({ kind: "session_renamed", sessionPath: "/p/b.jsonl", newName: "renamed" });

    expect(dotStatuses()).toEqual({ a: "waiting", b: null });
  });

  it("forgets the status on the entry when it is cleared, so a later full draw has no dot", () => {
    sessionsData([entry("a", { status: "running" })]);
    send({ kind: "session_status", sessionId: "a" });

    send({ kind: "session_renamed", sessionPath: "/p/a.jsonl", newName: "renamed" });

    expect(dotStatuses()).toEqual({ a: null });
  });

  it("ignores a session that the list does not have", () => {
    sessionsData([entry("a")]);

    send({ kind: "session_status", sessionId: "gone", status: "running" });

    expect(dotStatuses()).toEqual({ a: null });
  });

  it("leaves the dot of a row that a rename input is open on", () => {
    sessionsData([entry("a")]);
    const rename = rowOf("a").querySelector<HTMLElement>("[data-rename]");
    expect(rename, "the row has a button to start a rename").not.toBeNull();
    rename!.click();
    const input = document.querySelector<HTMLInputElement>(".db-rename-input");
    expect(input).not.toBeNull();

    send({ kind: "session_status", sessionId: "a", status: "running" });

    expect(document.querySelector(".db-rename-input")).toBe(input);
    expect(dotStatuses()).toEqual({ a: "running" });
  });

  describe("the search box", () => {
    it("is the same element with what the user has typed in it, after the dot is added, replaced and taken away", () => {
      sessionsData([entry("a"), entry("b")]);
      const search = document.getElementById("db-search-input") as HTMLInputElement;
      search.value = "typed so far";

      send({ kind: "session_status", sessionId: "a", status: "running" });
      send({ kind: "session_status", sessionId: "a", status: "error" });
      send({ kind: "session_status", sessionId: "a" });

      expect(document.getElementById("db-search-input")).toBe(search);
      expect(search.isConnected).toBe(true);
      expect(search.value).toBe("typed so far");
    });

    it("is made again by a rename, which is how a redraw shows (control)", () => {
      sessionsData([entry("a"), entry("b")]);
      const search = document.getElementById("db-search-input") as HTMLInputElement;
      search.value = "typed so far";

      send({ kind: "session_renamed", sessionPath: "/p/a.jsonl", newName: "renamed" });

      expect(document.getElementById("db-search-input")).not.toBe(search);
      expect(search.isConnected).toBe(false);
    });
  });
});

describe("the search box of the session dashboard", () => {
  const type = (text: string): void => {
    const input = document.getElementById("db-search-input") as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };

  const shownIds = (): (string | undefined)[] =>
    [...document.querySelectorAll<HTMLElement>(".db-row")].map((row) => row.dataset.sessionId);

  const load = (): void =>
    sessionsData([
      entry("0190a1b2-c3d4", { name: "Alpha", firstMessage: "fix the parser" }),
      entry("ffee0011-9988", { name: undefined, firstMessage: "write the docs" }),
      entry("77aa5566-bbcc", { name: "Gamma", firstMessage: "add tests" }),
    ]);

  it("keeps only the row whose session id contains the typed text, when no name or first message does", () => {
    load();

    type("c3d4");

    expect(shownIds()).toEqual(["0190a1b2-c3d4"]);
  });

  it("matches the session id regardless of case", () => {
    load();

    type("FFEE0011");

    expect(shownIds()).toEqual(["ffee0011-9988"]);
  });

  it("shows no row for text found in no name, first message or session id", () => {
    load();

    type("zzzz");

    expect(shownIds()).toEqual([]);
  });

  it("still matches the name and the first message (control)", () => {
    load();

    type("gamma");
    expect(shownIds()).toEqual(["77aa5566-bbcc"]);

    type("the docs");
    expect(shownIds()).toEqual(["ffee0011-9988"]);
  });

  it("shows every row again when the text is cleared", () => {
    load();
    type("c3d4");

    type("");

    expect(shownIds()).toEqual(["0190a1b2-c3d4", "ffee0011-9988", "77aa5566-bbcc"]);
  });
});

describe("the rename input of a row", () => {
  const open = () => {
    sessionsData([entry("a"), entry("b")]);
    rowOf("a").querySelector<HTMLElement>("[data-rename]")!.click();
    const input = document.querySelector<HTMLInputElement>(".db-rename-input")!;
    input.value = "new name";
    postMessage.mockClear();
    return input;
  };

  it("sends one rename for Enter followed by a blur", () => {
    const input = open();
    key(input, "Enter");
    expect(input.isConnected).toBe(false);
    blur(input);
    expect(posted("rename")).toEqual([
      { action: "rename", sessionPath: "/p/a.jsonl", newName: "new name" },
    ]);
  });

  it("sends nothing for Escape followed by a blur, and closes the input", () => {
    const input = open();
    key(input, "Escape");
    blur(input);
    expect(posted("rename")).toHaveLength(0);
    expect(document.querySelector(".db-rename-input")).toBeNull();
  });

  it("sends nothing when a redraw closes the input and a blur follows", () => {
    const input = open();
    send({ kind: "session_renamed", sessionPath: "/p/b.jsonl", newName: "other" });
    expect(input.isConnected).toBe(false);
    blur(input);
    expect(posted("rename")).toHaveLength(0);
  });

  it("keeps the Rename button of another row and the search box when a blur sends the rename", () => {
    const input = open();
    const otherRename = renameButtonOf("b");
    const search = document.getElementById("db-search-input");
    blur(input);
    expect(posted("rename")).toEqual([
      { action: "rename", sessionPath: "/p/a.jsonl", newName: "new name" },
    ]);
    expect(otherRename.isConnected).toBe(true);
    expect(document.getElementById("db-search-input")).toBe(search);
  });

  it("sends no second rename for Enter, Escape or another blur on the input left after a blur when the host has not replied", () => {
    const input = open();
    blur(input);
    key(input, "Enter");
    key(input, "Escape");
    blur(input);
    expect(posted("rename")).toHaveLength(1);
  });

  it("opens the input of another row after a blur sent the rename, and the reply closes both inputs without a second rename", () => {
    const input = open();
    const otherRename = renameButtonOf("b");
    blur(input);
    otherRename.click();
    expect(rowOf("b").querySelector(".db-rename-input")).not.toBeNull();
    send({ kind: "session_renamed", sessionPath: "/p/a.jsonl", newName: "new name" });
    expect(document.querySelectorAll(".db-rename-input")).toHaveLength(0);
    expect(posted("rename")).toEqual([
      { action: "rename", sessionPath: "/p/a.jsonl", newName: "new name" },
    ]);
    expect(rowOf("a").querySelector(".db-row-name")!.textContent).toBe("new name");
  });

  it("sends nothing and closes the input for a blur with the name unchanged", () => {
    const input = open();
    input.value = "name a";
    blur(input);
    expect(posted("rename")).toHaveLength(0);
    expect(document.querySelector(".db-rename-input")).toBeNull();
  });

  it("leaves a read-only input after a blur sends the rename and the host does not reply, and a redraw for another reason removes it without sending", () => {
    const input = open();
    blur(input);
    expect(input.isConnected).toBe(true);
    expect(input.readOnly).toBe(true);
    key(input, "Enter");
    key(input, "Escape");
    blur(input);
    expect(posted("rename")).toHaveLength(1);
    sessionsData([entry("a"), entry("b")]);
    expect(input.isConnected).toBe(false);
    expect(posted("rename")).toHaveLength(1);
  });
});

describe("the label input of a tree row", () => {
  const treeMsg: SessionDashboardViewMsg = {
    kind: "session_tree",
    sessionPath: "/p/a.jsonl",
    leafId: "m1",
    nodes: [
      {
        id: "m1",
        parentId: null,
        type: "message",
        role: "user",
        text: "hello",
        isLeaf: true,
        childCount: 0,
      },
    ],
  };

  const open = () => {
    sessionsData([entry("a"), entry("b")]);
    rowOf("a").click();
    send(treeMsg);
    document.querySelector<HTMLElement>("[data-label-entry]")!.click();
    const input = document.querySelector<HTMLInputElement>(".db-rename-input")!;
    input.value = "my label";
    postMessage.mockClear();
    return input;
  };

  it("sends one label and one expand for Enter followed by a blur", () => {
    const input = open();
    key(input, "Enter");
    expect(input.isConnected).toBe(false);
    blur(input);
    expect(posted("label")).toEqual([
      { action: "label", sessionPath: "/p/a.jsonl", entryId: "m1", label: "my label" },
    ]);
    expect(posted("expand")).toHaveLength(1);
  });

  it("sends nothing for Escape followed by a blur, and closes the input", () => {
    const input = open();
    key(input, "Escape");
    blur(input);
    expect(posted("label")).toHaveLength(0);
    expect(posted("expand")).toHaveLength(0);
    expect(document.querySelector(".db-rename-input")).toBeNull();
  });

  it("sends nothing when a redraw closes the input and a blur follows", () => {
    const input = open();
    send({ kind: "session_renamed", sessionPath: "/p/b.jsonl", newName: "other" });
    expect(input.isConnected).toBe(false);
    blur(input);
    expect(posted("label")).toHaveLength(0);
    expect(posted("expand")).toHaveLength(0);
  });

  it("keeps the Rename button of another row when a blur sends the label", () => {
    const input = open();
    const otherRename = renameButtonOf("b");
    blur(input);
    expect(posted("label")).toEqual([
      { action: "label", sessionPath: "/p/a.jsonl", entryId: "m1", label: "my label" },
    ]);
    expect(posted("expand")).toHaveLength(1);
    expect(otherRename.isConnected).toBe(true);
  });

  it("opens the input of another row after a blur sent the label, and the tree reply closes both inputs without another label or rename", () => {
    const input = open();
    const otherRename = renameButtonOf("b");
    blur(input);
    otherRename.click();
    expect(rowOf("b").querySelector(".db-rename-input")).not.toBeNull();
    send(treeMsg);
    expect(document.querySelectorAll(".db-rename-input")).toHaveLength(0);
    expect(posted("label")).toHaveLength(1);
    expect(posted("expand")).toHaveLength(1);
    expect(posted("rename")).toHaveLength(0);
  });

  it("leaves a read-only input after a blur sends the label and the host does not reply, and a redraw for another reason removes it without sending", () => {
    const input = open();
    blur(input);
    expect(input.isConnected).toBe(true);
    expect(input.readOnly).toBe(true);
    key(input, "Enter");
    key(input, "Escape");
    blur(input);
    expect(posted("label")).toHaveLength(1);
    expect(posted("expand")).toHaveLength(1);
    sessionsData([entry("a"), entry("b")]);
    expect(input.isConnected).toBe(false);
    expect(posted("label")).toHaveLength(1);
    expect(posted("expand")).toHaveLength(1);
  });
});
