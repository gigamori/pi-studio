// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const posted: any[] = [];
let revision = 0;
let serial = 0;
let sessionId = "";

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const editor = () =>
  document.querySelector("message-editor") as Element & { attachments: any[]; value: string };
const modeSelect = () => document.getElementById("sdk-mode-select") as HTMLSelectElement;
const projectSelect = () => document.querySelector(".pi-project-select") as HTMLSelectElement;
const view = () => document.querySelector("agent-interface") as any;

function type(text: string): void {
  textarea().value = text;
  textarea().dispatchEvent(new Event("input", { bubbles: true }));
}
function pickMode(mode: string): void {
  modeSelect().value = mode;
  modeSelect().dispatchEvent(new Event("change"));
}
function pickProject(project: string): void {
  projectSelect().value = project;
  projectSelect().dispatchEvent(new Event("change"));
}
const config = (taskflow = true, roleMode = true) => ({
  kind: "ui_config",
  enableRoleMode: roleMode,
  enableTaskflow: taskflow,
  modes: [
    { value: "plan", label: "plan" },
    { value: "ask", label: "ask" },
  ],
  mermaid: {},
});
function projectList(id: string, project = "") {
  return {
    kind: "project_list",
    projects: ["aa", "bb"],
    sessionId: id,
    resolvedProject: project,
    stateStatus: "known",
    revision: ++revision,
  };
}
function snapshot(id: string, project = "") {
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
        project: {
          sessionId: id,
          resolvedProject: project,
          stateStatus: "known",
          revision: ++revision,
        },
      },
    },
  };
}
function open(id: string, project = "") {
  send(snapshot(id, project));
  send(projectList(id, project));
  send({
    kind: "tabs",
    tabs: [{ tabId: id, sessionId: id, sessionPath: "", name: id }],
    activeTabId: id,
  });
}
const image = {
  id: "image",
  type: "image",
  fileName: "a.png",
  mimeType: "image/png",
  size: 2,
  content: "AA==",
};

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
  (window as any).__PI_SURFACE_ID__ = "surface-1";
  (window as any).__PI_TAB_ID__ = "";
  document.body.innerHTML = '<div id="app"></div>';
  await import("./webview-entry.ts");
  await until(() => expect(textarea()).not.toBeNull());
}, 30_000);

afterAll(() => {
  delete (globalThis as any).acquireVsCodeApi;
});
beforeEach(async () => {
  sessionId = `session-${++serial}`;
  send(config());
  open(sessionId);
  await nextFrame();
  posted.length = 0;
});

describe("session-local composer choices", () => {
  it("starts a new session without the previous session's mode or project", async () => {
    pickProject("aa");
    pickMode("plan");
    type("pj:aa mode:plan role:review draft A");
    open("new-session");
    await nextFrame();
    expect(modeSelect().value).toBe("");
    expect(projectSelect().value).toBe("(none)");
    await until(() => expect(textarea().value).toBe(""));
  });

  it.each([true, false])(
    "does not reuse the draft of a tab's earlier session when the same tab id carries a new session (tab list first: %s)",
    async (tabListFirst) => {
      const tab = (id: string) => ({
        kind: "tabs",
        tabs: [{ tabId: "shared-tab", sessionId: id, sessionPath: "", name: "shared" }],
        activeTabId: "shared-tab",
      });
      send(tab(sessionId));
      pickProject("aa");
      pickMode("plan");
      type("pj:aa mode:plan draft of the first session");
      if (tabListFirst) send(tab("replacement"));
      send(snapshot("replacement"));
      send(projectList("replacement"));
      if (!tabListFirst) send(tab("replacement"));
      await nextFrame();
      expect(textarea().value).toBe("");
      expect(modeSelect().value).toBe("");
      expect(projectSelect().value).toBe("(none)");
      type("draft of the replacement");
      send(tab("replacement"));
      await nextFrame();
      expect(textarea().value).toBe("draft of the replacement");
    },
  );

  it("keeps an explicit none when the host repaints the resolved project", async () => {
    send(projectList(sessionId, "aa"));
    await until(() => expect(projectSelect().value).toBe("aa"));
    pickProject("(none)");
    send(projectList(sessionId, "aa"));
    await until(() => expect(textarea().value).toBe("pj:none "));
    expect(projectSelect().value).toBe("(none)");
    send(projectList(sessionId));
    await nextFrame();
    expect(textarea().value).toBe("pj:none ");
  });

  it("restores each session's pending selection and draft without tab-save events", async () => {
    pickProject("aa");
    pickMode("plan");
    type("pj:aa mode:plan role:review draft A");
    const a = sessionId;
    send(snapshot("pending-b"));
    send(projectList("pending-b"));
    pickProject("(none)");
    pickMode("ask");
    type("pj:none mode:ask draft B");
    send(snapshot(a, "aa"));
    await until(() => expect(textarea().value).toBe("pj:aa mode:plan role:review draft A"));
    send(snapshot("pending-b", "aa"));
    await until(() => expect(textarea().value).toBe("pj:none mode:ask draft B"));
    expect(projectSelect().value).toBe("(none)");
  });

  it("keeps a complete manually edited prefix through notifications and restoration", async () => {
    pickProject("aa");
    pickMode("plan");
    type("pj:bb mode:ask hello");
    send(projectList(sessionId, "aa"));
    const a = sessionId;
    send(snapshot("other-manual"));
    send(snapshot(a, "aa"));
    await until(() => expect(textarea().value).toBe("pj:bb mode:ask hello"));
    expect(modeSelect().value).toBe("ask");
    expect(projectSelect().value).toBe("bb");
  });

  it("ignores an old snapshot after a newer binding has been displayed", async () => {
    const old = snapshot("stale-owner", "aa");
    send(snapshot("latest-owner", "bb"));
    type("pj:bb latest");
    send(old);
    await nextFrame();
    expect(textarea().value).toBe("pj:bb latest");
  });

  it("uses the new owner's confirmed project on the first snapshot without a project-list replay", async () => {
    send(snapshot("resumed", "bb"));
    await until(() => expect(textarea().value).toBe("pj:bb "));
    expect(projectSelect().value).toBe("bb");
  });
});

describe("composer dispatch", () => {
  it("sends the selected prefix and seeds the next draft after consuming the mode once", async () => {
    pickProject("aa");
    pickMode("plan");
    type("pj:aa mode:plan hello");
    await view().sendMessage(textarea().value);
    const sent = posted.find((m) => m.kind === "composer_dispatch");
    expect(sent.context.sessionId).toBe(sessionId);
    expect(sent.action).toEqual({ kind: "submit", text: "pj:aa mode:plan hello" });
    await until(() => expect(textarea().value).toBe("pj:aa "));
    pickMode("ask");
    send({ kind: "run_start" });
    send({ kind: "run_start" });
    expect(modeSelect().value).toBe("ask");
  });

  it("keeps the mode for a local command and includes it in the following message", async () => {
    pickProject("aa");
    pickMode("plan");
    type("/help");
    await view().sendMessage(textarea().value);
    expect(posted.find((m) => m.kind === "composer_dispatch").action).toEqual({ kind: "run_cmd" });
    await until(() => expect(textarea().value).toBe("pj:aa mode:plan "));
    type("pj:aa mode:plan next");
    await view().sendMessage(textarea().value);
    expect(posted.filter((m) => m.kind === "composer_dispatch").at(-1).action.text).toBe(
      "pj:aa mode:plan next",
    );
  });

  it("sends rich input without losing the captured attachment before clear", async () => {
    pickMode("plan");
    editor().attachments = [image];
    type("mode:plan look");
    await view().sendMessage(textarea().value, [image]);
    expect(posted.find((m) => m.kind === "composer_dispatch").action).toEqual({
      kind: "submit_rich",
      text: "mode:plan look",
      attachments: [image],
    });
    await until(() => expect(editor().attachments).toEqual([]));
    expect(modeSelect().value).toBe("");
  });
});

describe("input the composer has not captured yet", () => {
  const settle = async () => {
    await nextFrame();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  it("keeps an attachment added without an input event through a same-session snapshot", async () => {
    editor().attachments = [image];
    await settle();
    send(snapshot(sessionId));
    await settle();
    expect(editor().attachments).toEqual([image]);
  });

  it("keeps a completion insertion through a same-session snapshot", async () => {
    type("hello @fo");
    await settle();
    view().setInput("hello @foo.ts ", editor().attachments);
    await settle();
    send(snapshot(sessionId));
    await settle();
    expect(textarea().value).toBe("hello @foo.ts ");
  });

  it("applies a project confirmed by a same-session snapshot to the generated prefix", async () => {
    type("hello");
    send(snapshot(sessionId, "aa"));
    await until(() => expect(textarea().value).toBe("pj:aa hello"));
    expect(projectSelect().value).toBe("aa");
  });

  it("keeps IME text unchanged when a project change follows a same-session snapshot", async () => {
    textarea().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    type("日本");
    send(snapshot(sessionId));
    send(projectList(sessionId, "aa"));
    await settle();
    expect(textarea().value).toBe("日本");
    textarea().dispatchEvent(new Event("compositionend", { bubbles: true }));
    await until(() => expect(textarea().value).toBe("pj:aa 日本"));
  });

  it("keeps a line break after the prefix when an IME composition ends", async () => {
    send(snapshot(sessionId, "aa"));
    send(projectList(sessionId, "aa"));
    await until(() => expect(textarea().value).toBe("pj:aa "));
    type("pj:aa \n");
    textarea().dispatchEvent(new Event("compositionstart", { bubbles: true }));
    type("pj:aa \n入れる");
    textarea().dispatchEvent(new Event("compositionend", { bubbles: true }));
    expect(editor().value).toBe("pj:aa \n入れる");
  });

  it("keeps a line break after the prefix when a role is picked", async () => {
    send(snapshot(sessionId, "aa"));
    send(projectList(sessionId, "aa"));
    await until(() => expect(textarea().value).toBe("pj:aa "));
    type("pj:aa \nhello");
    send({ kind: "inject_text", text: "role:review" });
    expect(editor().value).toBe("pj:aa role:review \nhello");
  });

  it("keeps text a setInput inserted when a selector changes", async () => {
    view().setInput("/compact ", editor().attachments);
    await settle();
    pickMode("plan");
    await settle();
    expect(textarea().value).toBe("/compact ");
    expect(modeSelect().value).toBe("plan");
  });

  it("saves text a setInput inserted when the session changes", async () => {
    const a = sessionId;
    view().setInput("/compact ", editor().attachments);
    await settle();
    send(snapshot("inserted-other"));
    await until(() => expect(textarea().value).toBe(""));
    send(snapshot(a));
    await until(() => expect(textarea().value).toBe("/compact "));
  });

  it("keeps attachments when the slash button inserts into the input", async () => {
    editor().attachments = [image];
    await settle();
    const button = document.querySelector('button[title="Run a command"]') as HTMLButtonElement;
    button.click();
    await settle();
    expect(textarea().value).toBe("/");
    expect(editor().attachments).toEqual([image]);
    button.click();
    editor().attachments = [];
    await settle();
  });

  it("enables the steer Send button for the slash the button inserts while a run goes on", async () => {
    send({ kind: "run_start" });
    await settle();
    await settle();
    const steerSend = () =>
      document.querySelector('button[title="Send (Ctrl+Enter)"]') as HTMLButtonElement;
    expect(steerSend().disabled).toBe(true);
    const button = document.querySelector('button[title="Run a command"]') as HTMLButtonElement;
    button.click();
    await settle();
    expect(textarea().value).toBe("/");
    await until(() => expect(steerSend().disabled).toBe(false));
    button.click();
    send({ kind: "run_end" });
    send(snapshot(sessionId));
    await settle();
  });

  it("leaves attachments in the input when a steer cannot carry them", async () => {
    send({ kind: "run_start" });
    await settle();
    await settle();
    editor().attachments = [image];
    type("steer text");
    await settle();
    (document.querySelector('button[title="Send (Ctrl+Enter)"]') as HTMLButtonElement).click();
    await settle();
    const sent = posted.find((m) => m.kind === "composer_dispatch");
    expect(sent.action).toEqual({ kind: "steer", text: "steer text" });
    expect(textarea().value).toBe("");
    expect(editor().attachments).toEqual([image]);
    send({ kind: "run_end" });
    send(snapshot(sessionId));
    await settle();
    expect(editor().attachments).toEqual([image]);
    editor().attachments = [];
    await settle();
  });
});

describe("composer rejection banner", () => {
  const banner = () => document.getElementById("sdk-error-banner") as HTMLElement;
  const restore = () => document.getElementById("sdk-restore-composer") as HTMLButtonElement | null;
  const dismiss = () =>
    (banner().querySelector('button[aria-label="Dismiss error"]') as HTMLButtonElement).click();
  async function rejectedSend(text: string): Promise<string> {
    type(text);
    await view().sendMessage(textarea().value);
    const requestId = posted.filter((m) => m.kind === "composer_dispatch").at(-1).context.requestId;
    send({ kind: "composer_rejected", requestId, sessionId, reason: "rejected" });
    return requestId;
  }

  it("does not return after a newer message replaced the rejected one", async () => {
    await rejectedSend("rejected message");
    expect(banner().style.display).toBe("flex");
    type("newer message");
    await view().sendMessage(textarea().value);
    expect(banner().style.display).toBe("none");
    expect(restore()).toBeNull();
    send(snapshot(sessionId));
    await nextFrame();
    expect(banner().style.display).toBe("none");
  });

  it("does not return after being dismissed", async () => {
    await rejectedSend("rejected message");
    dismiss();
    send(snapshot(sessionId));
    const a = sessionId;
    send(snapshot("rejected-other"));
    send(snapshot(a));
    await nextFrame();
    expect(banner().style.display).toBe("none");
  });

  describe("while the input has a body", () => {
    async function rejectedWithBody(): Promise<string> {
      type("first message");
      const pending = view().sendMessage(textarea().value);
      await pending;
      const requestId = posted.filter((m) => m.kind === "composer_dispatch").at(-1)
        .context.requestId;
      type("keep this");
      send({ kind: "composer_rejected", requestId, sessionId, reason: "rejected" });
      return requestId;
    }

    it("shows the banner without the restore button", async () => {
      await rejectedWithBody();
      expect(banner().style.display).toBe("flex");
      expect(restore()).toBeNull();
      expect(textarea().value).toContain("keep this");
    });

    it("offers the button once the body is gone and takes it back with a new body", async () => {
      await rejectedWithBody();
      type("");
      expect(restore()).not.toBeNull();
      type("again");
      expect(restore()).toBeNull();
    });

    it("clears the banner on the next send", async () => {
      await rejectedWithBody();
      await view().sendMessage(textarea().value);
      expect(banner().style.display).toBe("none");
    });

    it("stays dismissed when its session returns", async () => {
      await rejectedWithBody();
      dismiss();
      const a = sessionId;
      send(snapshot("rejected-other"));
      send(snapshot(a));
      await nextFrame();
      expect(banner().style.display).toBe("none");
    });
  });

  describe("when the refusal is the host's answer to a send while a run it did not start goes on", () => {
    const activity = () => document.getElementById("sdk-activity") as HTMLElement;
    const streamingSnapshot = () => {
      const snap = snapshot(sessionId);
      snap.data.streaming = true;
      return snap;
    };

    it("keeps the banner and the restore button when the run starts, and restores the text", async () => {
      await rejectedSend("rejected message");
      expect(restore()).not.toBeNull();
      send({ kind: "run_start" });
      await nextFrame();
      expect(banner().style.display).toBe("flex");
      expect(restore()).not.toBeNull();
      restore()!.click();
      await until(() => expect(textarea().value).toBe("rejected message"));
      expect(banner().style.display).toBe("none");
    });

    const steerSend = () =>
      document.querySelector('button[title="Send (Ctrl+Enter)"]') as HTMLButtonElement | null;
    async function busyWithRejectedText(): Promise<void> {
      await rejectedSend("rejected message");
      send(streamingSnapshot());
      await nextFrame();
      await nextFrame();
      expect(steerSend()).not.toBeNull();
      expect(steerSend()!.disabled).toBe(true);
    }

    it("enables the steer Send button for the text that Restore puts back", async () => {
      await busyWithRejectedText();
      restore()!.click();
      await until(() => expect(textarea().value).toBe("rejected message"));
      await until(() => expect(steerSend()!.disabled).toBe(false));
    });

    it("puts the focus back in the input when Restore is clicked, so Ctrl+Enter reaches it", async () => {
      await busyWithRejectedText();
      restore()!.focus();
      expect(document.activeElement).toBe(restore());
      restore()!.click();
      await until(() => expect(textarea().value).toBe("rejected message"));
      await until(() => expect(document.activeElement).toBe(textarea()));
      textarea().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
      await until(() =>
        expect(posted.filter((m) => m.kind === "composer_dispatch").at(-1).action).toEqual({
          kind: "steer",
          text: "rejected message",
        }),
      );
    });

    it("enables the steer Send button for text injected into the input", async () => {
      await busyWithRejectedText();
      dismiss();
      send({ kind: "inject_text", sessionId, text: "injected while busy" });
      await until(() => expect(textarea().value).toContain("injected while busy"));
      await until(() => expect(steerSend()!.disabled).toBe(false));
    });

    it("shows Processing and the steer controls on the snapshot that follows the refusal", async () => {
      await rejectedSend("rejected message");
      send(streamingSnapshot());
      await nextFrame();
      expect(activity().textContent).toContain("Processing");
      expect(document.querySelector('button[title="Send (Ctrl+Enter)"]')).not.toBeNull();
      expect(document.querySelector('button[title="Toggle steer / follow-up"]')).not.toBeNull();
      expect(banner().style.display).toBe("flex");
      expect(restore()).not.toBeNull();
    });

    it("still replaces the banner, and takes the restore button with it, when a fault arrives", async () => {
      await rejectedSend("rejected message");
      send({ kind: "run_start" });
      send({ kind: "fault", error: "boom" });
      await nextFrame();
      expect(banner().style.display).toBe("flex");
      expect(document.getElementById("sdk-error-banner-text")!.textContent).toBe("boom");
      expect(restore()).toBeNull();
    });

    it("hides an error banner that is no refusal when the run starts", async () => {
      send({ kind: "fault", error: "boom" });
      expect(banner().style.display).toBe("flex");
      send({ kind: "run_start" });
      await nextFrame();
      expect(banner().style.display).toBe("none");
    });
  });

  it("does not repeat on a same-session snapshot but returns with its session", async () => {
    await rejectedSend("rejected message");
    const a = sessionId;
    banner().style.display = "none";
    send(snapshot(a));
    await nextFrame();
    expect(banner().style.display).toBe("none");
    send(snapshot("rejected-other"));
    await nextFrame();
    expect(restore()).toBeNull();
    send(snapshot(a));
    await nextFrame();
    expect(banner().style.display).toBe("flex");
    restore()!.click();
    await until(() => expect(textarea().value).toBe("rejected message"));
    expect(banner().style.display).toBe("none");
  });
});

describe("an input held back by an open quote", () => {
  const notices = () => view().session.state.messages.filter((m: any) => m.customType === "notice");
  const dispatches = () => posted.filter((m) => m.kind === "composer_dispatch");

  beforeEach(() => {
    send({ kind: "history", data: [] });
    posted.length = 0;
  });

  it("says why nothing was sent and keeps the input", async () => {
    type('role:"abc def');
    await view().sendMessage(textarea().value);
    expect(dispatches()).toEqual([]);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].content).toContain("not closed");
    expect(textarea().value).toBe('role:"abc def');
  });

  it("does not repeat the notice when Enter is pressed again", async () => {
    type('role:"abc');
    await view().sendMessage(textarea().value);
    await view().sendMessage(textarea().value);
    expect(notices()).toHaveLength(1);
  });

  it("says nothing for a token with no value", async () => {
    type("role:");
    await view().sendMessage(textarea().value);
    expect(dispatches()).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it("sends once the quote is closed, with no notice", async () => {
    type('role:"a b" hello');
    await view().sendMessage(textarea().value);
    expect(dispatches()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });
});

describe("prefix gates and injection", () => {
  it("does not inject hidden selections but keeps a project typed while taskflow is off", async () => {
    send(config(false));
    type("pj:mine hello");
    send(projectList(sessionId, "aa"));
    await nextFrame();
    expect(textarea().value).toBe("pj:mine hello");
    expect(textarea().value).not.toContain("pj:aa");
  });

  it("drops the generated prefix when its feature turns off", async () => {
    pickProject("aa");
    pickMode("plan");
    type("pj:aa mode:plan hello");
    send(config(false, false));
    await until(() => expect(textarea().value).toBe("hello"));
    expect(modeSelect().value).toBe("");
  });

  it("preserves a picked mode across catalogue updates", async () => {
    pickMode("plan");
    send(config());
    await nextFrame();
    expect(modeSelect().value).toBe("plan");
  });

  it("merges an injected project and keeps it through subsequent selection changes", async () => {
    pickProject("aa");
    type("pj:aa mode:ask draft");
    send({ kind: "inject_text", text: "pj:bb suffix" });
    await until(() => expect(textarea().value).toBe("pj:bb mode:ask draft suffix"));
    pickMode("plan");
    await until(() => expect(textarea().value).toBe("pj:bb mode:plan draft suffix"));
    expect(posted.some((m) => m.kind === "project_select")).toBe(false);
  });

  it("normalizes injected pj:none and retains the clear instruction after confirmation", async () => {
    send(projectList(sessionId, "aa"));
    send({ kind: "inject_text", text: "pj:none hello" });
    send(projectList(sessionId));
    await until(() => expect(textarea().value).toBe("pj:none hello"));
    expect(projectSelect().value).toBe("(none)");
  });

  it("keeps ordinary attachments and clears them on a fork replacement", async () => {
    editor().attachments = [image];
    type("draft");
    send({ kind: "inject_text", text: "extra" });
    await until(() => expect(textarea().value).toBe("draft extra"));
    expect(editor().attachments).toEqual([image]);
    send(snapshot("forked"));
    send({
      kind: "inject_text",
      text: "pj:bb mode:plan fork message",
      raw: true,
      replaceBody: true,
    });
    await until(() => expect(textarea().value).toBe("pj:bb mode:plan fork message"));
    expect(editor().attachments).toEqual([]);
  });

  it("does not let a later notification erase an incomplete prefix", async () => {
    type("pj:");
    send(projectList(sessionId, "aa"));
    await nextFrame();
    expect(textarea().value).toBe("pj:");
  });
});

describe("prefix deletion, commands after the prefix and sends with no body", () => {
  const settle = async () => {
    await nextFrame();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const projects = ["aaa", "aa", "bbb"];
  const commands = [
    { label: "/help", description: "", category: "built-in" },
    { label: "/btw", description: "", category: "built-in", isExtension: true },
    { label: "/skill:x", description: "", category: "skill" },
    { label: "/progress", description: "", category: "skill" },
  ];
  const dispatches = () => posted.filter((m) => m.kind === "composer_dispatch");
  const lastAction = () => dispatches().at(-1)?.action;
  async function confirm(project: string) {
    send(snapshot(sessionId, project));
    send({ ...projectList(sessionId, project), projects });
    send({ kind: "cmd_catalog", commands });
    await until(() => expect(textarea().value).toBe(`pj:${project} `));
    posted.length = 0;
  }
  async function submit(attachments?: any[]) {
    await view().sendMessage(textarea().value, attachments);
    await settle();
  }
  async function endRun() {
    send({ kind: "run_end" });
    await settle();
  }
  async function steer(text: string) {
    type(text);
    send({ kind: "run_start" });
    await settle();
    await settle();
    (document.querySelector('button[title="Send (Ctrl+Enter)"]') as HTMLButtonElement).click();
    await settle();
  }

  it("keeps the confirmed project through a character-by-character deletion and a notification", async () => {
    await confirm("aaa");
    for (const raw of ["pj:aaa", "pj:aa", "pj:a", "pj:", "pj", "p", ""]) {
      type(raw);
      await settle();
      expect(projectSelect().value, `after typing "${raw}"`).toBe("aaa");
    }
    send({ ...projectList(sessionId, "aaa"), projects });
    await settle();
    expect(textarea().value).toBe("");
    expect(projectSelect().value).toBe("aaa");
  });

  it("keeps the selection when a slash replaces the prefix and text follows", async () => {
    await confirm("aaa");
    type("/");
    await settle();
    type("hel");
    await settle();
    send({ ...projectList(sessionId, "aaa"), projects });
    await settle();
    expect(textarea().value).toBe("hel");
    expect(projectSelect().value).toBe("aaa");
  });

  it("does not switch the project at a prefix of its name, and the selector replaces the token", async () => {
    await confirm("aaa");
    type("pj:aaa");
    await settle();
    type("pj:aa");
    await settle();
    expect(projectSelect().value).toBe("aaa");
    pickProject("bbb");
    await settle();
    expect(textarea().value).toBe("pj:bbb ");
    expect(projectSelect().value).toBe("bbb");
  });

  it("seeds the next draft from the selection after a command sent without its prefix", async () => {
    await confirm("aaa");
    type("");
    await settle();
    type("/help");
    await submit();
    expect(lastAction()).toEqual({ kind: "run_cmd" });
    await settle();
    expect(textarea().value).toBe("pj:aaa ");
    expect(projectSelect().value).toBe("aaa");
  });

  it("adds the selection to a message sent after the prefix was deleted", async () => {
    await confirm("aaa");
    type("");
    await settle();
    type("hello");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:aaa hello" });
    await endRun();
    pickMode("plan");
    await settle();
    editor().attachments = [image];
    await settle();
    type("");
    await settle();
    type("look");
    await submit([image]);
    expect(lastAction()).toEqual({
      kind: "submit_rich",
      text: "pj:aaa mode:plan look",
      attachments: [image],
    });
    editor().attachments = [];
    await settle();
  });

  it("sends a steer without the deleted prefix and keeps the mode for the next message", async () => {
    await confirm("aaa");
    pickMode("plan");
    await settle();
    type("");
    await settle();
    await steer("steer text");
    expect(lastAction()).toEqual({ kind: "steer", text: "steer text" });
    expect(modeSelect().value).toBe("plan");
    await endRun();
    type("next");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:aaa mode:plan next" });
    expect(modeSelect().value).toBe("");
  });

  it("runs a local command and an extension command written after the prefix", async () => {
    await confirm("aaa");
    type("pj:aaa /help");
    await submit();
    expect(lastAction()).toEqual({ kind: "run_cmd" });
    await settle();
    expect(textarea().value).toBe("pj:aaa ");
    type("pj:aaa /btw hello");
    await submit();
    expect(lastAction()).toEqual({ kind: "exec_command", label: "/btw hello" });
  });

  it("sends a bang line written after the prefix or in place of it to the shell path", async () => {
    await confirm("aaa");
    type("pj:aaa ! ls");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "! ls" });
    await endRun();
    type("! echo hi");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "! echo hi" });
    expect(projectSelect().value).toBe("aaa");
  });

  it("sends a line that only starts like a command as text", async () => {
    await confirm("aaa");
    type("pj:aaa /help");
    await submit();
    expect(lastAction()).toEqual({ kind: "run_cmd" });
    const lines = [
      "pj:aaa /help コマンドの説明を書いてほしい",
      "pj:aaa /usr/bin/env is missing",
      "pj:aaa /help の使い方\n二行目の質問",
      "/hlep",
    ];
    const actions: unknown[] = [];
    for (const line of lines) {
      await settle();
      expect(textarea().value).toMatch(/^(pj:aaa )?$/);
      type(line);
      await submit();
      actions.push(lastAction());
      await endRun();
    }
    expect(actions).toEqual(lines.map((line) => ({ kind: "submit", text: line })));
  });

  it("sends a command with an attachment as a rich message with its prefix", async () => {
    await confirm("aaa");
    type("pj:aaa /help");
    await submit();
    expect(lastAction()).toEqual({ kind: "run_cmd" });
    await settle();
    expect(textarea().value).toBe("pj:aaa ");
    editor().attachments = [image];
    await settle();
    type("pj:aaa /help");
    await submit([image]);
    expect(lastAction()).toEqual({
      kind: "submit_rich",
      text: "pj:aaa /help",
      attachments: [image],
    });
    editor().attachments = [];
    await settle();
  });

  it("sends a skill without the prefix once the project is confirmed, and keeps it for another one", async () => {
    await confirm("aaa");
    type("pj:aaa /skill:x go");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "/skill:x go" });
    await endRun();
    type("pj:bbb /progress check");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:bbb /progress check" });
  });

  it("keeps the mode through a skill and a literal slash text and consumes it on a message", async () => {
    await confirm("aaa");
    pickMode("plan");
    await settle();
    type("pj:aaa mode:plan /skill:x go");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "/skill:x go" });
    expect(modeSelect().value).toBe("plan");
    await settle();
    expect(textarea().value).toBe("pj:aaa mode:plan ");
    await endRun();
    type("/usr/bin/env is missing");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "/usr/bin/env is missing" });
    expect(modeSelect().value).toBe("plan");
    await endRun();
    type("hello");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:aaa mode:plan hello" });
    expect(modeSelect().value).toBe("");
  });

  it("sends a project chosen in the selector, and nothing for the confirmed project or a selected mode", async () => {
    await confirm("aaa");
    await submit();
    expect(dispatches()).toEqual([]);
    pickMode("plan");
    await settle();
    await submit();
    expect(dispatches()).toEqual([]);
    pickMode("");
    pickProject("bbb");
    await settle();
    expect(textarea().value).toBe("pj:bbb ");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:bbb " });
  });

  it("sends a project token typed without a trailing space", async () => {
    await confirm("aaa");
    type("pj:bbb");
    await settle();
    await submit();
    expect(lastAction()?.kind).toBe("submit");
    expect(lastAction()?.text).toMatch(/^pj:bbb\s*$/);
  });

  it("replaces the project with the explore token and sends it", async () => {
    await confirm("aaa");
    (
      document.querySelector('button[title="Explore projects (pj:?)"]') as HTMLButtonElement
    ).click();
    await settle();
    expect(textarea().value).toBe("pj:? ");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:? " });
  });

  it("keeps the explicit choice after an explore send, whatever project the host confirms next", async () => {
    await confirm("aaa");
    pickProject("bbb");
    await settle();
    (
      document.querySelector('button[title="Explore projects (pj:?)"]') as HTMLButtonElement
    ).click();
    await settle();
    type("pj:? find it");
    await settle();
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:? find it" });
    await endRun();
    send({ ...projectList(sessionId, "aa"), projects });
    await settle();
    expect(textarea().value).toBe("pj:bbb ");
    expect(projectSelect().value).toBe("bbb");
  });

  it("replaces a half-written project token from the selection when a text is injected", async () => {
    await confirm("aaa");
    type("pj:aa");
    await settle();
    send({ kind: "inject_text", text: "@file.ts" });
    await settle();
    expect(textarea().value).toBe("pj:aaa @file.ts");
    expect(projectSelect().value).toBe("aaa");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:aaa @file.ts" });
  });

  it("replaces a half-written project token from the selection when a role is picked", async () => {
    await confirm("aaa");
    type("pj:aa");
    await settle();
    send({ kind: "inject_text", text: "role:review " });
    await settle();
    expect(textarea().value).toBe("pj:aaa role:review ");
    type("pj:aaa role:review hello");
    await settle();
    expect(projectSelect().value).toBe("aaa");
    await submit();
    expect(lastAction()).toEqual({ kind: "submit", text: "pj:aaa role:review hello" });
  });

  it("keeps the project select on the composer when a list for another session arrives", async () => {
    await confirm("aaa");
    send({ ...projectList("another-session", "bbb"), projects });
    await settle();
    expect(projectSelect().value).toBe("aaa");
    expect(textarea().value).toBe("pj:aaa ");
  });

  it("does not send an unfinished token", async () => {
    await confirm("aaa");
    for (const raw of ["pj:", "mode:", "pj:aaa mode:", "pj:aaa role:"]) {
      type(raw);
      await settle();
      await submit();
      expect(dispatches(), raw).toEqual([]);
      expect(textarea().value, raw).toBe(raw);
    }
  });

  it("sends an argument after a command that takes none as text", async () => {
    await confirm("aaa");
    const lines = ["pj:aaa /quit please stop doing that", "pj:aaa /hotkeys はどう使うのか教えて"];
    const actions: unknown[] = [];
    for (const line of lines) {
      type(line);
      await submit();
      actions.push(lastAction());
      await endRun();
    }
    expect(actions).toEqual(lines.map((line) => ({ kind: "submit", text: line })));
  });
});

describe("an owner exchange announced by the host", () => {
  const settle = async () => {
    await nextFrame();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const tab = (id: string) => ({ tabId: id, sessionId: id, sessionPath: "", name: id });
  function leave(from: string, to: string, project = "") {
    const bindingRevision = ++revision;
    send({
      kind: "composer_transition",
      fromSessionId: from,
      toSessionId: to,
      bindingRevision,
      reason: "owner-change",
    });
    const next = snapshot(to, project);
    next.data.composer.bindingRevision = bindingRevision;
    return next;
  }

  it("saves what the face holds when the transition arrives, not later", async () => {
    const a = sessionId;
    editor().attachments = [image];
    send(leave(a, "exchange-b"));
    await settle();
    send(snapshot(a));
    await settle();
    expect(editor().attachments).toEqual([image]);
    editor().attachments = [];
    await settle();
  });

  it("keeps the draft as it was at the transition while the incoming snapshot is awaited", async () => {
    const a = sessionId;
    type("draft A");
    const next = leave(a, "frozen-b");
    editor().value = "late write";
    send(next);
    send(snapshot(a));
    await settle();
    expect(textarea().value).toBe("draft A");
  });

  it("keeps the draft as it was at the first transition when a second one follows", async () => {
    const a = sessionId;
    type("draft A");
    leave(a, "hop-b");
    editor().value = "late write";
    send(leave("hop-b", "hop-c"));
    send(snapshot(a));
    await settle();
    expect(textarea().value).toBe("draft A");
  });

  it("does not write the input for a snapshot that changes nothing for the shown session", async () => {
    const setInput = vi.spyOn(view(), "setInput");
    const same = snapshot(sessionId);
    same.data.composer.project.revision = 1;
    send(same);
    await settle();
    expect(setInput).not.toHaveBeenCalled();
    setInput.mockRestore();
  });

  it("leaves the input to the composer when the tab list reports a session change", async () => {
    const setInput = vi.spyOn(view(), "setInput");
    send(snapshot("tab-change"));
    send({ kind: "tabs", tabs: [tab("tab-change")], activeTabId: "tab-change" });
    await settle();
    await settle();
    expect(setInput).toHaveBeenCalledTimes(1);
    setInput.mockRestore();
  });

  it("applies a transfer announced with the tab list before it forgets the closed session", async () => {
    const x = sessionId;
    pickMode("plan");
    type("mode:plan draft X");
    send(snapshot("keeper"));
    send({ kind: "tabs", tabs: [tab(x), tab("keeper")], activeTabId: "keeper" });
    send({
      kind: "tabs",
      tabs: [tab("keeper"), tab("regenerated-y")],
      activeTabId: "keeper",
      composerTransfers: [{ fromSessionId: x, toSessionId: "regenerated-y", revision: ++revision }],
    });
    send(snapshot("regenerated-y"));
    await until(() => expect(textarea().value).toBe("mode:plan draft X"));
    expect(modeSelect().value).toBe("plan");
  });

  it("forgets the draft of a session whose tab was closed", async () => {
    const a = sessionId;
    type("draft A");
    open("survivor");
    await settle();
    send(snapshot(a));
    await settle();
    expect(textarea().value).toBe("");
  });

  it("keeps an attachment added without an input event through an injection", async () => {
    editor().attachments = [image];
    send({ kind: "inject_text", text: "extra" });
    await until(() => expect(textarea().value).toBe("extra"));
    expect(editor().attachments).toEqual([image]);
    editor().attachments = [];
    await settle();
  });

  it("keeps a text injected while no editor is mounted when an editor from before comes back", async () => {
    const mounted = editor();
    const parent = mounted.parentElement!;
    const next = mounted.nextSibling;
    mounted.remove();
    send({ kind: "inject_text", text: "injected" });
    parent.insertBefore(mounted, next);
    send(projectList(sessionId, "aa"));
    expect(editor().value).toBe("pj:aa injected");
    await settle();
    await settle();
    expect(textarea().value).toContain("injected");
  });

  it("shows an injected project and mode in the selectors", async () => {
    send({ kind: "inject_text", text: "pj:bb mode:ask hi" });
    await until(() => expect(textarea().value).toBe("pj:bb mode:ask hi"));
    expect(projectSelect().value).toBe("bb");
    expect(modeSelect().value).toBe("ask");
  });

  it("keeps a text injected after the incoming snapshot of an owner exchange, in an input that accepts typing", async () => {
    const next = leave(sessionId, "handoff-next");
    send(next);
    send({ kind: "inject_text", text: "HANDOFF-PROMPT" });
    await settle();
    expect(textarea().value).toContain("HANDOFF-PROMPT");
    expect(textarea().disabled).toBe(false);
  });

  it("loses a text injected between the transition of an owner exchange and its incoming snapshot, so the host must send the snapshot first", async () => {
    const next = leave(sessionId, "handoff-early");
    send({ kind: "inject_text", text: "HANDOFF-PROMPT" });
    send(next);
    await settle();
    expect(textarea().value).not.toContain("HANDOFF-PROMPT");
  });
});

describe("the sender the entry installs on the agent interface", () => {
  const dispatches = () => posted.filter((m) => m.kind === "composer_dispatch");

  it("is the only path a message takes", async () => {
    const prompt = vi.spyOn(view().session, "prompt");
    type("hello");
    await view().sendMessage("hello");
    expect(dispatches()).toHaveLength(1);
    expect(prompt).not.toHaveBeenCalled();
    expect(posted.filter((m) => m.kind === "submit")).toEqual([]);
    prompt.mockRestore();
  });

  it("lets a failure of the composer's send reach the caller instead of sending again", async () => {
    const dispatch = vi.spyOn(view().session, "dispatchComposer").mockImplementation(() => {
      throw new Error("dispatch failed");
    });
    type("hello");
    await expect(view().sendMessage("hello")).rejects.toThrow("dispatch failed");
    expect(posted.filter((m) => m.kind === "submit")).toEqual([]);
    dispatch.mockRestore();
  });

  it("is used even when a before-send hook is set, and does not run the hook", async () => {
    const hook = vi.fn();
    view().onBeforeSend = hook;
    type("hello");
    await view().sendMessage("hello");
    view().onBeforeSend = undefined;
    expect(dispatches()).toHaveLength(1);
    expect(hook).not.toHaveBeenCalled();
  });
});

describe("a steer sent from the button", () => {
  it("leaves the draft the composer seeds for the next message", async () => {
    const settle = async () => {
      await nextFrame();
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    send({ kind: "run_start" });
    await settle();
    await settle();
    pickProject("aa");
    pickMode("plan");
    type("pj:aa mode:plan steer text");
    await settle();
    (document.querySelector('button[title="Send (Ctrl+Enter)"]') as HTMLButtonElement).click();
    await settle();
    expect(posted.find((m) => m.kind === "composer_dispatch").action).toEqual({
      kind: "steer",
      text: "pj:aa mode:plan steer text",
    });
    expect(textarea().value).toBe("pj:aa mode:plan ");
    expect(modeSelect().value).toBe("plan");
    send({ kind: "run_end" });
    await settle();
  });
});

describe("a line injected after the first snapshot, tab list and project list of a session", () => {
  const tabs = (id: string) => ({
    kind: "tabs",
    tabs: [{ tabId: id, sessionId: id, sessionPath: "", name: id }],
    activeTabId: id,
  });

  it("fills the input and selects the project it names", async () => {
    send(snapshot("fresh"));
    send(projectList("fresh"));
    send(tabs("fresh"));
    await nextFrame();
    send({ kind: "inject_text", text: "pj:bb /progress check" });
    await until(() => expect(textarea().value).toBe("pj:bb /progress check"));
    expect(projectSelect().value).toBe("bb");
  });

  it("leaves the project unselected when the session's project list names no projects", async () => {
    send(snapshot("fresh"));
    send({ ...projectList("fresh"), projects: [] });
    send(tabs("fresh"));
    await nextFrame();
    send({ kind: "inject_text", text: "pj:bb /progress check" });
    await until(() => expect(textarea().value).toBe("pj:bb /progress check"));
    expect(projectSelect().value).toBe("(none)");
  });
});

describe("the line that names another tab waiting for an answer, on the sidebar", () => {
  it("is not drawn: the dot on the tab strip marks the waiting tab instead", async () => {
    send({
      kind: "tabs",
      tabs: [
        { tabId: sessionId, sessionId, sessionPath: "", name: sessionId },
        { tabId: "other", sessionId: "other", sessionPath: "", name: "Other" },
      ],
      activeTabId: sessionId,
      statuses: { other: "question" },
    });
    await nextFrame();

    expect(document.querySelector('.tab-status[data-status="question"]')).not.toBeNull();
    expect(document.getElementById("waiting-notice")).toBeNull();
  });
});

describe("the toolbar on the sidebar", () => {
  it("has no button that closes the session, even when the host offers it: each tab has its own ×", async () => {
    send({ ...config(), closeSessionAvailable: true });
    await nextFrame();

    expect(
      document.getElementById("sdk-move-location-btn"),
      "the sidebar-only button shows the face is the sidebar",
    ).not.toBeNull();
    expect(document.getElementById("sdk-close-session-btn")).toBeNull();
    expect(document.querySelector(".tab-close"), "the tab strip has a × on the tab").not.toBeNull();
  });
});
