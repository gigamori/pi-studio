// @vitest-environment happy-dom
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ root: "" }));
vi.mock("../core/platform.ts", () => ({
  platform: () => ({
    workspace: {
      folders: () => [{ fsPath: env.root }],
      readFile: async (path: string) => readFileSync(path),
    },
    config: { getConfiguration: () => ({ get: () => true }) },
  }),
}));
const { ProjectSelector } = await import("../project-selector.ts");
import type { ProjectSelectorHost } from "../project-selector.ts";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const settle = async () => {
  await nextFrame();
  await new Promise((resolve) => setTimeout(resolve, 20));
};
const posted: any[] = [];
const outbox: any[] = [];
let bindingRevision = 0;
let serial = 0;
let selector: InstanceType<typeof ProjectSelector>;

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}
const textarea = () =>
  document.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement;
const projectSelect = () => document.querySelector(".pi-project-select") as HTMLSelectElement;
const view = () => document.querySelector("agent-interface") as any;
const dispatches = () => posted.filter((m) => m.kind === "composer_dispatch");

function type(text: string): void {
  textarea().value = text;
  textarea().dispatchEvent(new Event("input", { bubbles: true }));
}
function pickProject(project: string): void {
  projectSelect().value = project;
  projectSelect().dispatchEvent(new Event("change"));
}

const surface = { to: "surface", surfaceId: "surface-1" } as const;
const deliver = () => {
  for (const event of outbox.splice(0)) send(event);
};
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
      composer: { bindingRevision: ++bindingRevision, project: selector.resolutionFor(id) },
    },
  };
}

type State = { project: string } | "unreadable";
function writeState(id: string, state: State): void {
  const file = join(env.root, "_projects", "_state", `${id}.json`);
  if (state === "unreadable") mkdirSync(file, { recursive: true });
  else writeFileSync(file, JSON.stringify(state));
}
async function begin(state: State): Promise<string> {
  const id = `session-${++serial}`;
  writeState(id, state);
  selector.register(id);
  send({
    kind: "ui_config",
    enableRoleMode: true,
    enableTaskflow: true,
    modes: [{ value: "plan", label: "plan" }],
    mermaid: {},
  });
  send(snapshot(id));
  selector.pushProjectList(surface, id);
  deliver();
  send({
    kind: "tabs",
    tabs: [{ tabId: id, sessionId: id, sessionPath: "", name: id }],
    activeTabId: id,
  });
  await settle();
  posted.length = 0;
  outbox.length = 0;
  return id;
}
async function submitWith(body: string) {
  type(`${textarea().value}${body}`);
  await view().sendMessage(textarea().value);
  await until(() => expect(dispatches().length).toBeGreaterThan(0));
  const action = dispatches().at(-1).action;
  posted.length = 0;
  return action;
}

beforeAll(async () => {
  env.root = mkdtempSync(join(tmpdir(), "pi-composer-project-"));
  mkdirSync(join(env.root, "_projects", "_state"), { recursive: true });
  writeFileSync(
    join(env.root, "_projects", "index.md"),
    "| Project | description |\n| --- | --- |\n| aa | first |\n| bb | second |\n",
  );
  const host = {
    postEvent: (_target: unknown, event: unknown) => outbox.push(event),
    sessionRegistry: new Map<string, unknown>(),
    inputViaWebView: vi.fn(),
  } as unknown as ProjectSelectorHost;
  selector = new ProjectSelector(host);
  await selector.loadProjectIndex();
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
  rmSync(env.root, { recursive: true, force: true });
});
beforeEach(() => {
  posted.length = 0;
  outbox.length = 0;
});

const states = [
  ["a confirmed project", { project: "aa" }],
  ["a confirmed none", { project: "" }],
  ["an unconfirmed read error", "unreadable"],
] as const;

describe("the project the real selector reports and the composer's choice of none", () => {
  it("lists the projects of the workspace index in the select", async () => {
    await begin({ project: "aa" });
    expect([...projectSelect().options].map((o) => o.value)).toEqual(["(none)", "aa", "bb"]);
    expect(projectSelect().value).toBe("aa");
  });

  it.each(states)("sends pj:none for an explicit none under %s", async (_name, state) => {
    const id = await begin(state);
    pickProject("(none)");
    selector.pushProjectList(surface, id);
    deliver();
    await settle();
    expect(projectSelect().value).toBe("(none)");
    expect(textarea().value).toBe("pj:none ");
    expect(await submitWith("hello")).toEqual({ kind: "submit", text: "pj:none hello" });
  });

  it.each(states)("sends an injected pj:none the same way under %s", async (_name, state) => {
    const id = await begin(state);
    send({ kind: "inject_text", text: "pj:none hello" });
    selector.pushProjectList(surface, id);
    deliver();
    await settle();
    expect(projectSelect().value).toBe("(none)");
    expect(textarea().value).toBe("pj:none hello");
    await view().sendMessage(textarea().value);
    await until(() => expect(dispatches().length).toBeGreaterThan(0));
    expect(dispatches().at(-1).action).toEqual({ kind: "submit", text: "pj:none hello" });
  });

  it("sends pj:none while another face confirms a project and the notice to this face is withheld", async () => {
    const id = await begin({ project: "" });
    pickProject("(none)");
    selector.applyResolvedProject(id, "aa");
    const withheld = outbox.splice(0);
    expect(withheld).toHaveLength(1);
    expect(withheld[0]).toMatchObject({ kind: "project_list", resolvedProject: "aa" });
    expect(projectSelect().value).toBe("(none)");
    expect(await submitWith("hello")).toEqual({ kind: "submit", text: "pj:none hello" });
    for (const event of withheld) send(event);
    await settle();
    expect(projectSelect().value).toBe("(none)");
  });

  it("does not take another session's confirmed project when its own state cannot be read", async () => {
    selector.applyResolvedProject("another-session", "aa");
    const id = await begin("unreadable");
    expect(selector.resolutionFor(id)).toMatchObject({
      sessionId: id,
      resolvedProject: null,
      stateStatus: "error",
    });
    expect(projectSelect().value).toBe("(none)");
    expect(textarea().value).toBe("pj:none ");
    expect(await submitWith("hello")).toEqual({ kind: "submit", text: "pj:none hello" });
  });
});
