// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { browserRouteAllowed, viewerMessageAllowed } from "../browser/policy.ts";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const posted: any[] = [];
let revision = 0;

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const view = () => document.querySelector("agent-interface") as any;
const bar = () => document.getElementById("pi-write-lock") as HTMLElement;
const retry = () => document.getElementById("pi-write-lock-retry") as HTMLButtonElement;
const fork = () => document.getElementById("pi-write-lock-fork") as HTMLButtonElement;
const confirmShown = () =>
  (document.querySelector(".overlay-confirm")!.parentElement as HTMLElement).style.display;

function lock(fields: Record<string, unknown>) {
  return {
    kind: "write_lock",
    sessionId: "session-1",
    role: "viewer",
    canRetry: false,
    canFork: true,
    ...fields,
  };
}

function snapshot(id: string) {
  return {
    kind: "snapshot",
    data: {
      model: { provider: "fixture", id: "fixture" },
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId: id,
      messageCount: 0,
      composer: {
        bindingRevision: ++revision,
        project: { sessionId: id, resolvedProject: "", stateStatus: "known", revision: ++revision },
      },
    },
  };
}

beforeAll(async () => {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (m: any) => posted.push(m),
    getState: () => undefined,
    setState: () => {},
  });
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "session-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  (window as any).__PI_PAGE_HOST__ = "restricted";
  (window as any).__PI_START_LIST_PATH__ = "/p/8201/w/0123456789abcdefabcd/";
  (window as any).__PI_WRITE_LOCK__ = lock({ writer: "early-writer", state: "held" });
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  await until(() => expect(textarea()).not.toBeNull());
  send({
    kind: "ui_config",
    enableRoleMode: true,
    enableTaskflow: true,
    modes: [{ value: "plan", label: "plan" }],
    mermaid: {},
    browserCloseTabAvailable: false,
  });
  send(snapshot("session-1"));
  send({
    kind: "tabs",
    tabs: [{ tabId: "session-1", sessionId: "session-1", sessionPath: "", name: "Chat" }],
    activeTabId: "session-1",
  });
  await until(() => expect(bar()).not.toBeNull());
}, 30_000);

afterAll(() => {
  delete (globalThis as any).acquireVsCodeApi;
});

beforeEach(async () => {
  await nextFrame();
  posted.length = 0;
});

describe("a page of Restricted access, as a viewer", () => {
  it("draws the lock that reached the page before its script listened", () => {
    expect(bar().hidden).toBe(false);
    expect(bar().textContent).toContain("early-writer is using this chat");
  });

  it("says who uses the chat, offers Fork, and offers Try again only when a retry can take it", () => {
    send(lock({ writer: "alice", state: "held" }));

    expect(bar().hidden).toBe(false);
    expect(bar().textContent).toContain("alice is using this chat");
    expect(bar().textContent).toContain("You can read along");
    expect(retry().hidden).toBe(false);
    expect(retry().disabled).toBe(true);
    expect(retry().title).toBe("You can try again when alice leaves this chat.");
    expect(fork().hidden).toBe(false);

    retry().click();
    expect(posted).toEqual([]);
  });

  it.each([
    ["grace", "alice lost the connection to this chat", true],
    ["running", "alice left this chat while a reply is still being written", true],
    ["free", "Nobody is using this chat now. Press Try again to write in it.", true],
    ["history", "This is a chat from VS Code, shown read only. Fork it", false],
  ])("tells a member what the state %s means", (state, text, retryShown) => {
    send(
      lock({
        ...(state === "free" || state === "history" ? {} : { writer: "alice" }),
        state,
        canRetry: state === "free",
      }),
    );

    expect(bar().textContent).toContain(text);
    expect(retry().hidden).toBe(!retryShown);
    expect(fork().hidden).toBe(false);
  });

  it("asks for the lock again with Try again, and says who took it first when the retry lost", () => {
    send(lock({ state: "free", canRetry: true }));
    expect(retry().disabled).toBe(false);

    retry().click();
    expect(posted).toEqual([{ kind: "write_retry", origin: "" }]);

    send(lock({ writer: "bob", state: "held" }));
    expect(bar().textContent).toContain("bob started using this chat first.");
  });

  it("asks for the fork list with Fork, and opens that list, which it asked for", async () => {
    send(lock({ writer: "alice", state: "held" }));

    fork().click();
    expect(posted).toEqual([{ kind: "fork", origin: "" }]);

    send({
      kind: "item_list",
      pickerId: "fork",
      title: "Fork from",
      items: [{ id: "e1", label: "first", description: "latest" }],
      sessionId: "session-1",
    });
    await nextFrame();
    expect(document.body.textContent).toContain("first");
    expect(bar().textContent).not.toContain("is asked");
  });

  it("disables the input box and sends no message of it: the box gets the refusal at once", async () => {
    send(lock({ writer: "alice", state: "held" }));
    await nextFrame();

    expect(textarea().disabled).toBe(true);
    expect(view().classList.contains("pi-write-viewer")).toBe(true);
    const rejected: any[] = [];
    const listen = (event: MessageEvent) => {
      if (event.data?.kind === "composer_rejected") rejected.push(event.data);
    };
    window.addEventListener("message", listen);
    try {
      await view().sendMessage("hello from a viewer");
    } finally {
      window.removeEventListener("message", listen);
    }

    expect(posted.filter((m) => m.kind === "composer_dispatch")).toEqual([]);
    expect(posted.filter((m) => !viewerMessageAllowed(m.kind, m))).toEqual([]);
    expect(rejected).toHaveLength(1);
    expect(bar().textContent).toContain("Read only: only alice can do that in this chat.");
  });

  it("keeps the input box disabled when a snapshot of the session draws it again", () => {
    send(lock({ writer: "alice", state: "held" }));
    send(snapshot("session-1"));

    expect(textarea().disabled).toBe(true);
  });

  it("shows a question of the session in the bar instead of a dialog, and drops it when it is withdrawn", () => {
    send(lock({ writer: "alice", state: "held" }));
    send({
      kind: "confirm",
      confirmId: "c1",
      message: "Delete the file?",
      buttons: ["Yes", "No"],
      sessionId: "session-1",
    });
    send({
      kind: "ask_user",
      dialogId: "q1",
      toolCallId: "t1",
      questions: [{ question: "Which colour?", header: "", options: [], multiSelect: false }],
      sessionId: "session-1",
    });

    expect(confirmShown()).toBe("none");
    expect(bar().textContent).toContain("alice is asked: Delete the file?");
    expect(bar().textContent).toContain("alice is asked: Which colour?");
    expect(posted.filter((m) => m.kind === "confirm_result")).toEqual([]);

    send({ kind: "dismiss_dialog", dialogId: "c1" });

    expect(bar().textContent).not.toContain("Delete the file?");
    expect(bar().textContent).toContain("Which colour?");
    expect(bar().textContent).toContain("The question was answered or withdrawn.");
    expect(posted.filter((m) => m.kind === "confirm_result")).toEqual([]);
    send({ kind: "dismiss_dialog", dialogId: "q1" });
  });

  it("says what the host refused to it, until the lock changes", () => {
    send(lock({ writer: "alice", state: "held" }));
    send({ kind: "write_refused", sessionId: "session-1", what: "cancel", writer: "alice" });

    expect(bar().textContent).toContain("Read only: only alice can do that in this chat.");

    send(lock({ writer: "alice", state: "grace" }));
    expect(bar().textContent).not.toContain("Read only");
  });
});

describe("a page of Restricted access, as the writer", () => {
  it("shows no bar, gives the input box back, and sends what is typed", async () => {
    send(lock({ writer: "alice", state: "held" }));
    send(lock({ role: "writer", writer: "me", state: "held", token: "t".repeat(20) }));
    await nextFrame();

    expect(bar().hidden).toBe(true);
    expect(textarea().disabled).toBe(false);
    expect(view().classList.contains("pi-write-viewer")).toBe(false);

    await view().sendMessage("hello from the writer");
    expect(posted.find((m) => m.kind === "composer_dispatch")?.action).toEqual({
      kind: "submit",
      text: "hello from the writer",
    });
  });

  it("opens the session's question as a dialog it can answer", () => {
    send(lock({ role: "writer", writer: "me", state: "held", token: "t".repeat(20) }));
    send({
      kind: "confirm",
      confirmId: "c2",
      message: "Go on?",
      buttons: ["Yes"],
      sessionId: "session-1",
    });

    expect(confirmShown()).toBe("flex");
    send({ kind: "dismiss_dialog", dialogId: "c2" });
  });
});

describe("the input box of a viewer", () => {
  const viewerPlaceholder = "You can only read this chat. See the message above.";
  const kept = ["sdk-simple-mode-btn", "sdk-browser-sessions-btn", "sdk-copy-session-id-btn"];
  const writerLock = () =>
    lock({ role: "writer", writer: "me", state: "held", token: "t".repeat(20) });
  const viewerLock = (state = "held") =>
    lock({
      ...(state === "free" || state === "history" ? {} : { writer: "alice" }),
      state,
      canRetry: state === "free",
    });
  const settle = async () => {
    await nextFrame();
    await nextFrame();
  };
  const controls = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "message-editor .rounded-xl button, message-editor .rounded-xl select",
      ),
    ).filter((el) => !kept.includes(el.id));
  const steerControls = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("message-editor button")).filter(
      (button) => ["Send (Ctrl+Enter)", "Toggle steer / follow-up"].includes(button.title),
    );
  function type(text: string): void {
    textarea().value = text;
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  }

  beforeEach(async () => {
    send({ kind: "run_end" });
    send(writerLock());
    type("");
    await settle();
  });

  it.each(["held", "grace", "running", "free", "history"])(
    "says in its placeholder that the box is read only while the lock is %s, and gives the placeholder back to the writer",
    async (state) => {
      send(viewerLock(state));
      await settle();

      expect(textarea().disabled).toBe(true);
      expect(textarea().placeholder).toBe(viewerPlaceholder);

      send(writerLock());
      await settle();
      expect(textarea().disabled).toBe(false);
      expect(textarea().placeholder).toBe("Type a message...");
    },
  );

  it("shows no steer controls and no steer placeholder while the writer's run goes on", async () => {
    send(viewerLock());
    send({ kind: "run_start" });
    await settle();

    expect(steerControls()).toEqual([]);
    expect(textarea().placeholder).toBe(viewerPlaceholder);

    send({ kind: "run_end" });
    await settle();
    expect(steerControls()).toEqual([]);
    expect(textarea().placeholder).toBe(viewerPlaceholder);
  });

  it("loses the steer controls when the page becomes a viewer in the middle of a run", async () => {
    send({ kind: "run_start" });
    await settle();
    expect(steerControls()).toHaveLength(2);
    expect(textarea().placeholder).toBe("Steer the assistant...");

    send(viewerLock());
    await settle();

    expect(steerControls()).toEqual([]);
    expect(textarea().placeholder).toBe(viewerPlaceholder);
  });

  it("gets the steer controls when a viewer becomes the writer in the middle of a run, and loses them when the run ends", async () => {
    send(viewerLock());
    send({ kind: "run_start" });
    await settle();
    send(writerLock());
    await settle();

    expect(steerControls()).toHaveLength(2);
    expect(textarea().placeholder).toBe("Steer the assistant...");

    send({ kind: "run_end" });
    await settle();
    expect(steerControls()).toEqual([]);
    expect(textarea().placeholder).toBe("Type a message...");
  });

  it("makes the controls of the box unreachable, the send button among them, and gives them back to the writer", async () => {
    send(snapshot("session-1"));
    type("a draft left in the box");
    await settle();
    expect(controls().length).toBeGreaterThan(0);

    send(viewerLock());
    await settle();
    expect(controls().filter((el) => !el.hasAttribute("inert"))).toEqual([]);
    expect(document.getElementById("sdk-browser-sessions-btn")?.hasAttribute("inert")).toBe(false);

    send(writerLock());
    await settle();
    expect(controls().filter((el) => el.hasAttribute("inert"))).toEqual([]);
  });

  it("makes the stop button and the send button drawn while the writer's run starts and ends unreachable too", async () => {
    send(viewerLock());
    await settle();

    send({ kind: "run_start" });
    await settle();
    expect(controls().length).toBeGreaterThan(0);
    expect(controls().filter((el) => !el.hasAttribute("inert"))).toEqual([]);

    send({ kind: "run_end" });
    await settle();
    expect(controls().length).toBeGreaterThan(0);
    expect(controls().filter((el) => !el.hasAttribute("inert"))).toEqual([]);
  });

  describe("a file dropped or pasted into it", () => {
    const editor = () => document.querySelector("message-editor") as any;
    const card = () => document.querySelector("message-editor .rounded-xl") as HTMLElement;
    const file = () => new File([new Uint8Array([1, 2, 3])], "tool.bin");
    function drop(): Event {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { files: [file()], items: [] } });
      card().dispatchEvent(event);
      return event;
    }

    beforeEach(() => {
      editor().attachments = [];
    });

    it("becomes no attachment while the page is a viewer, and does while it is the writer", async () => {
      send(viewerLock());
      await settle();
      const event = drop();
      await settle();
      expect(event.defaultPrevented).toBe(true);
      expect(editor().attachments).toEqual([]);

      send(writerLock());
      await settle();
      drop();
      await until(() => expect(editor().attachments).toHaveLength(1));
      expect(editor().attachments[0].fileName).toBe("tool.bin");
    });

    it("never reaches the input box as a paste while the page is a viewer, and does for the writer", async () => {
      let reached = 0;
      const count = () => reached++;
      textarea().addEventListener("paste", count);

      send(viewerLock());
      await settle();
      textarea().dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
      expect(reached).toBe(0);

      send(writerLock());
      await settle();
      textarea().dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
      expect(reached).toBe(1);
      textarea().removeEventListener("paste", count);
    });
  });
});

describe("a send of the writer that the host refuses", () => {
  const editor = () => document.querySelector("message-editor") as any;
  const restore = () => document.getElementById("sdk-restore-composer") as HTMLButtonElement | null;
  const auditText =
    "This was not done: Restricted access cannot record it in its audit log now. Please tell the administrator.";
  const dispatched = () =>
    posted.filter((m) => m.kind === "composer_dispatch").map((m) => m.action?.text);

  function type(text: string): void {
    textarea().value = text;
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  }
  async function pressEnter(): Promise<void> {
    textarea().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await nextFrame();
  }
  async function sendRefused(text: string, answer: (requestId: string) => unknown[]) {
    send(lock({ role: "writer", writer: "me", state: "held", token: "t".repeat(20) }));
    send(snapshot("session-1"));
    await nextFrame();
    posted.length = 0;
    type(text);
    await pressEnter();
    expect(dispatched(), "the page sends the typed text").toEqual([text]);
    const requestId = posted.find((m) => m.kind === "composer_dispatch").context.requestId;
    for (const frame of answer(requestId)) {
      send(frame);
      await nextFrame();
    }
  }

  it.each([
    [
      "the audit cannot record it",
      (requestId: string) => [
        { kind: "notice", text: auditText },
        { kind: "composer_rejected", requestId, sessionId: "session-1", reason: auditText },
      ],
    ],
    [
      "the host holds the page for a viewer",
      (requestId: string) => [
        { kind: "write_refused", sessionId: "session-1", what: "submit", writer: "alice" },
        {
          kind: "composer_rejected",
          requestId,
          sessionId: "session-1",
          reason: "alice is using this chat. You can read it, but not send.",
        },
      ],
    ],
    [
      "the chat changed before it was sent",
      (requestId: string) => [
        {
          kind: "composer_rejected",
          requestId,
          sessionId: "session-1",
          reason: "The chat changed before this message could be sent. Retry in the original chat.",
        },
      ],
    ],
    [
      "Restricted access does not serve it",
      () => [{ kind: "notice", text: "Browser Access では未対応: /tree" }, snapshot("session-1")],
    ],
  ])("leaves the input box ready to send when %s", async (_why, answer) => {
    await sendRefused("refused text", answer);

    expect(editor().isStreaming, "the input box is not left sending").toBe(false);
    posted.length = 0;
    type("next text");
    await pressEnter();
    expect(dispatched()).toEqual(["next text"]);
  });

  it("leaves the input box not sending when the page refuses a viewer's send itself", async () => {
    send(snapshot("session-1"));
    send(lock({ writer: "alice", state: "held" }));
    await nextFrame();
    const rejected: any[] = [];
    const listen = (event: MessageEvent) => {
      if (event.data?.kind === "composer_rejected") rejected.push(event.data);
    };
    window.addEventListener("message", listen);
    try {
      await view().sendMessage("hello from a viewer");
    } finally {
      window.removeEventListener("message", listen);
    }
    await nextFrame();

    expect(rejected, "the page answers the send itself").toHaveLength(1);
    expect(posted.filter((m) => m.kind === "composer_dispatch")).toEqual([]);
    expect(editor().isStreaming).toBe(false);
    expect(view().session.state.isStreaming).toBe(false);
  });

  it("offers the text the audit refused back, and Enter sends it", async () => {
    await sendRefused("text the audit refused", (requestId) => [
      { kind: "notice", text: auditText },
      { kind: "composer_rejected", requestId, sessionId: "session-1", reason: auditText },
    ]);

    expect(textarea().value).toBe("");
    expect(document.getElementById("sdk-error-banner")?.textContent).toContain(auditText);
    restore()!.click();
    await until(() => expect(textarea().value).toBe("text the audit refused"));
    posted.length = 0;
    await pressEnter();
    expect(dispatched()).toEqual(["text the audit refused"]);
  });
});

describe("the controls a page of Restricted access offers", () => {
  const unserved = [
    "sdk-tree-btn",
    "sdk-dashboard-btn",
    "sdk-file-btn",
    "sdk-role-btn",
    "sdk-checkpoint-bar",
  ];

  it("hides what Restricted access does not serve, and shows the way back to the list", () => {
    send(snapshot("session-1"));
    for (const id of unserved) {
      expect(document.getElementById(id)?.style.display, id).toBe("none");
    }
    const create = Array.from(document.querySelectorAll<HTMLElement>(".pi-project-btn")).find(
      (button) => button.title === "Create new project",
    );
    expect(create?.style.display).toBe("none");
    expect(document.getElementById("sdk-browser-sessions-btn")?.style.display).toBe("inline-flex");
  });

  it("sends, from each control of the toolbar it shows, only what Restricted access serves", () => {
    send(lock({ role: "writer", writer: "me", state: "held", token: "t".repeat(20) }));
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const shown = Array.from(
      document.querySelectorAll<HTMLButtonElement>("message-editor .px-2.pb-2 button"),
    ).filter(
      (button) =>
        button.style.display !== "none" && button.closest("[style*='display: none']") === null,
    );
    try {
      for (const button of shown) button.click();
    } finally {
      assign.mockRestore();
    }

    expect(shown.length).toBeGreaterThan(0);
    const refused = posted.filter((m) => !browserRouteAllowed("restricted", m.kind));
    expect(refused).toEqual([]);
  });
});
