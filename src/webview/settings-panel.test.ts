// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsPanel } from "./settings-panel.ts";
import { SETTINGS_ROWS } from "../settings-panel/rows.ts";
import { buildVscodeRows } from "../settings-panel/vscode-rows.ts";
import type {
  HostBoundMsg,
  ModelThinkingListInfo,
  SettingsRowInfo,
  SettingsSnapshotInfo,
  SettingsWriteOutcomeInfo,
  VscodeReflectInfo,
  VscodeRowInfo,
} from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new SettingsPanel({ postMsg: (m) => posts.push(m) });
  document.body.appendChild(panel.el);
  return { panel, posts };
}

function row(
  partial: Partial<SettingsRowInfo> & Pick<SettingsRowInfo, "key" | "kind">,
): SettingsRowInfo {
  return {
    section: "General",
    label: partial.key,
    write: "setter",
    reflect: "next-request",
    value: undefined,
    globalValue: undefined,
    projectValue: undefined,
    origin: "default",
    projectOverride: false,
    ...partial,
  };
}

function snapshot(
  rows: SettingsRowInfo[],
  extra: Partial<SettingsSnapshotInfo> = {},
): SettingsSnapshotInfo {
  return { rows, vscodeRows: [], modelPairs: [], projectTrusted: true, loadErrors: [], ...extra };
}

const TRANSPORT = row({
  key: "transport",
  section: "Network",
  label: "Transport",
  kind: "enum",
  reflect: "session-setter",
  options: ["sse", "websocket", "auto"],
  value: "auto",
  globalValue: "auto",
  origin: "global",
});
const TIMEOUT = row({
  key: "httpIdleTimeoutMs",
  section: "Network",
  label: "HTTP idle timeout",
  kind: "number",
  value: 300000,
});
const BLOCK = row({
  key: "images.blockImages",
  section: "Privacy",
  label: "Block images",
  kind: "boolean",
  value: false,
  globalValue: false,
  origin: "global",
});
const PREFIX = row({
  key: "shellCommandPrefix",
  section: "General",
  label: "Shell command prefix",
  kind: "string",
  reflect: "rebuild",
});
const NPM = row({ key: "npmCommand", section: "General", label: "npm command", kind: "argv" });
const TOGGLE = row({
  key: "extensions",
  section: "Tools & Extensions",
  label: "tool_search (built-in)",
  kind: "builtin-toggle",
  reflect: "rebuild",
  builtinName: "tool-search",
  toolName: "tool_search",
  enabled: true,
});
const TOOLS = row({
  key: "defaultTools",
  section: "Tools & Extensions",
  label: "Default tools",
  kind: "tool-list",
  write: "file-write",
  reflect: "open-session-add",
  value: ["read", "bash"],
  globalValue: ["read", "bash"],
  origin: "global",
});
const ALL_ROWS = [TRANSPORT, TIMEOUT, BLOCK, PREFIX, NPM, TOGGLE, TOOLS];

function vrow(
  partial: Partial<VscodeRowInfo> & Pick<VscodeRowInfo, "key" | "kind">,
): VscodeRowInfo {
  return {
    readOnlyReason: null,
    editable: true,
    openInVscode: false,
    description: "",
    default: undefined,
    scope: undefined,
    value: undefined,
    reflect: "next-use",
    ...partial,
  };
}

const SUBAGENT_ENABLED = vrow({
  key: "pi.subagent.enabled",
  kind: "boolean",
  value: true,
  default: true,
  description: "Register the subagent tool.",
});
const SUBAGENT_CONTEXT = vrow({
  key: "pi.subagent.contextMode",
  kind: "enum",
  options: ["fresh", "fork"],
  value: "fresh",
  default: "fresh",
});
const SHELL_PATH = vrow({ key: "pi.shellPath", kind: "string", value: "", default: "" });
const TAB_NAME = vrow({
  key: "pi.tabNameMaxLength",
  kind: "number",
  integer: true,
  minimum: 1,
  value: 24,
  default: 24,
});
const DEPTH = vrow({
  key: "pi.subagent.depthLimit",
  kind: "number",
  integer: true,
  minimum: 0,
  value: 2,
  default: 2,
});
const GRACE = vrow({
  key: "pi.childSession.stopGraceSeconds",
  kind: "number",
  exclusiveMinimum: 0,
  value: 5,
  default: 5,
});
const NO_MINIMUM = vrow({ key: "pi.llmWiki.execTimeoutMs", kind: "number", value: 1000 });
const MODEL_PROVIDER = vrow({
  key: "pi.childSession.model.basicProvider",
  kind: "string",
  scope: "machine",
  value: "",
});
const EXPERIMENTAL = vrow({
  key: "pi.experimental.modelsDevImport",
  kind: "boolean",
  scope: "machine",
  editable: false,
  readOnlyReason: "experimental",
  openInVscode: true,
  value: false,
  default: false,
});
const NESTED_EXPERIMENTAL = vrow({
  key: "pi.experimental.systemPromptEditor",
  kind: "boolean",
  editable: false,
  readOnlyReason: "experimental",
  openInVscode: true,
  value: false,
});
const LIST = vrow({
  key: "pi.workspaceSandbox.allowedPaths",
  kind: "unsupported",
  editable: false,
  readOnlyReason: "unsupported-type",
  openInVscode: true,
  value: ["/a", "/b"],
});

const VSCODE_ROWS = [SUBAGENT_ENABLED, SUBAGENT_CONTEXT, SHELL_PATH, TAB_NAME, EXPERIMENTAL];

function openVscode(panel: SettingsPanel, rows: VscodeRowInfo[]) {
  panel.receiveState(snapshot(ALL_ROWS, { vscodeRows: rows }), true);
}

function groupsOf(
  panel: SettingsPanel,
): { name: string | undefined; keys: (string | undefined)[] }[] {
  return Array.from(
    panel.el.querySelectorAll<HTMLElement>('section[data-section="VS Code settings"] [data-group]'),
  ).map((group) => ({
    name: group.querySelector(".pi-settings-keygroup-title")?.textContent ?? undefined,
    keys: Array.from(group.querySelectorAll<HTMLElement>(".pi-settings-row")).map(
      (el) => el.dataset.key,
    ),
  }));
}

function rowEl(panel: SettingsPanel, key: string): HTMLElement {
  const el = panel.el.querySelector<HTMLElement>(`.pi-settings-row[data-key="${key}"]`);
  if (!el) throw new Error(`no row ${key}`);
  return el;
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text);
}

function open(panel: SettingsPanel, snap: SettingsSnapshotInfo = snapshot(ALL_ROWS)) {
  panel.receiveState(snap, true);
}

const OK: SettingsWriteOutcomeInfo = {
  ok: true,
  key: "x",
  reflect: "next-request",
  priorErrors: [],
  warnings: [],
};

function failed(
  overrides: Partial<Extract<SettingsWriteOutcomeInfo, { ok: false }>>,
): SettingsWriteOutcomeInfo {
  return {
    ok: false,
    key: "x",
    reason: "write-failed",
    message: "settings.json was not written",
    errors: [],
    ...overrides,
  };
}

describe("SettingsPanel visibility", () => {
  it("does not show itself for a refresh while hidden", () => {
    const { panel } = setup();
    panel.receiveState(snapshot(ALL_ROWS), false);
    expect(panel.el.style.display).toBe("none");
  });

  it("shows itself for an explicit open and updates in place on a refresh", () => {
    const { panel } = setup();
    open(panel);
    expect(panel.el.style.display).toBe("flex");
    panel.receiveState(snapshot([{ ...TRANSPORT, label: "Transport changed" }]), false);
    expect(panel.el.style.display).toBe("flex");
    expect(panel.el.textContent).toContain("Transport changed");
  });

  it("closes from the close button and from a click on the backdrop", () => {
    const { panel } = setup();
    open(panel);
    btn(panel.el, "×")!.click();
    expect(panel.el.style.display).toBe("none");
    open(panel);
    panel.el.click();
    expect(panel.el.style.display).toBe("none");
  });

  it("asks the host to read the files again from the Reload button", () => {
    const { panel, posts } = setup();
    open(panel);
    btn(panel.el, "Reload")!.click();
    expect(posts).toEqual([{ kind: "settings_open" }]);
  });

  it("forgets the results of earlier writes when Reload is pressed", () => {
    const { panel } = setup();
    open(panel);
    const key = panel.el.querySelector<HTMLElement>(".pi-settings-row")!.dataset.key!;
    panel.receiveWriteResult(key, { ...OK, key, warnings: ["an earlier warning"] });
    expect(panel.el.textContent).toContain("an earlier warning");
    btn(panel.el, "Reload")!.click();
    open(panel);
    expect(panel.el.textContent).not.toContain("an earlier warning");
  });
});

describe("SettingsPanel rows", () => {
  it("groups the rows by section in a fixed order", () => {
    const { panel } = setup();
    open(panel);
    const sections = Array.from(panel.el.querySelectorAll<HTMLElement>("section")).map(
      (s) => s.dataset.section,
    );
    expect(sections).toEqual(["General", "Network", "Privacy", "Tools & Extensions", "Models"]);
  });

  it("puts the VS Code settings section after every settings.json section, Models included", () => {
    const { panel } = setup();
    openVscode(panel, VSCODE_ROWS);
    const sections = Array.from(panel.el.querySelectorAll<HTMLElement>("section")).map(
      (s) => s.dataset.section,
    );
    expect(sections).toEqual([
      "General",
      "Network",
      "Privacy",
      "Tools & Extensions",
      "Models",
      "VS Code settings",
    ]);
  });

  it("draws no VS Code settings section when the snapshot holds no VS Code row", () => {
    const { panel } = setup();
    open(panel);
    expect(panel.el.querySelector('section[data-section="VS Code settings"]')).toBeNull();
  });

  it("draws one row per snapshot row with its label", () => {
    const { panel } = setup();
    open(panel);
    for (const r of ALL_ROWS) expect(rowEl(panel, r.key).textContent).toContain(r.label);
  });

  it("sends an enum edit as a value write", () => {
    const { panel, posts } = setup();
    open(panel);
    const select = rowEl(panel, "transport").querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["sse", "websocket", "auto"]);
    select.value = "sse";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "transport", request: { kind: "value", value: "sse" } },
    ]);
  });

  it("sends a boolean edit with the checkbox state", () => {
    const { panel, posts } = setup();
    open(panel);
    const box = rowEl(panel, "images.blockImages").querySelector<HTMLInputElement>("input")!;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "images.blockImages",
        request: { kind: "value", value: true },
      },
    ]);
  });

  it("sends a number edit as a number and refuses a negative or empty one", () => {
    const { panel, posts } = setup();
    open(panel);
    const input = () => rowEl(panel, "httpIdleTimeoutMs").querySelector<HTMLInputElement>("input")!;
    input().value = "-5";
    input().dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([]);
    expect(rowEl(panel, "httpIdleTimeoutMs").textContent).toContain("0 or more");
    input().value = "";
    input().dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([]);
    input().value = "1500";
    input().dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "httpIdleTimeoutMs", request: { kind: "value", value: 1500 } },
    ]);
  });

  it("sends a string edit, and an emptied field as an empty string", () => {
    const { panel, posts } = setup();
    open(panel);
    const input = rowEl(panel, "shellCommandPrefix").querySelector<HTMLInputElement>("input")!;
    input.value = "source ~/.profile";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts.at(-1)).toEqual({
      kind: "settings_write",
      key: "shellCommandPrefix",
      request: { kind: "value", value: "source ~/.profile" },
    });
  });

  it("sends an argv edit as one entry per non-empty line", () => {
    const { panel, posts } = setup();
    open(panel);
    const area = rowEl(panel, "npmCommand").querySelector("textarea")!;
    area.value = "mise\nexec\n\n--\nnpm\n";
    area.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "npmCommand",
        request: { kind: "value", value: ["mise", "exec", "--", "npm"] },
      },
    ]);
  });

  it("sends the built-in toggle as an enabled flag", () => {
    const { panel, posts } = setup();
    open(panel);
    const box = rowEl(panel, "extensions").querySelector<HTMLInputElement>("input")!;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "extensions", request: { kind: "toggle", enabled: false } },
    ]);
  });

  it("shows how soon each kind of row takes effect", () => {
    const { panel } = setup();
    open(panel);
    expect(rowEl(panel, "shellCommandPrefix").textContent).toContain("after /reload");
    expect(rowEl(panel, "transport").textContent).toContain("open sessions");
    const tools = rowEl(panel, "defaultTools").textContent ?? "";
    expect(tools).toContain("activated in open sessions right away");
    expect(tools).not.toContain("Applies to new sessions.");
  });

  it("shows the timing the real Default tools row of the table carries", () => {
    const real = SETTINGS_ROWS.find((r) => r.key === "defaultTools")!;
    expect(real.reflect).toBe("open-session-add");
    const { panel } = setup();
    open(panel, snapshot([{ ...TOOLS, reflect: real.reflect }]));
    const text = rowEl(panel, "defaultTools").textContent ?? "";
    expect(text).toContain("Added tools are activated in open sessions right away");
    expect(text).toContain("removed ones apply to new sessions");
  });
});

describe("SettingsPanel VS Code settings: grouping", () => {
  it("groups the rows by the second level of the key, in the order each group first appears", () => {
    const { panel } = setup();
    openVscode(panel, [
      SUBAGENT_ENABLED,
      EXPERIMENTAL,
      SUBAGENT_CONTEXT,
      MODEL_PROVIDER,
      NESTED_EXPERIMENTAL,
    ]);
    expect(groupsOf(panel)).toEqual([
      { name: "subagent", keys: ["pi.subagent.enabled", "pi.subagent.contextMode"] },
      {
        name: "experimental",
        keys: ["pi.experimental.modelsDevImport", "pi.experimental.systemPromptEditor"],
      },
      { name: "childSession", keys: ["pi.childSession.model.basicProvider"] },
    ]);
  });

  it("keeps the manifest order inside a group when other groups sit between its rows", () => {
    const { panel } = setup();
    openVscode(panel, [DEPTH, SHELL_PATH, SUBAGENT_ENABLED, TAB_NAME, SUBAGENT_CONTEXT]);
    const subagent = groupsOf(panel).find((group) => group.name === "subagent");
    expect(subagent?.keys).toEqual([
      "pi.subagent.depthLimit",
      "pi.subagent.enabled",
      "pi.subagent.contextMode",
    ]);
  });

  it("puts the keys that have no second level into one General group", () => {
    const { panel } = setup();
    openVscode(panel, [SHELL_PATH, SUBAGENT_ENABLED, TAB_NAME]);
    expect(groupsOf(panel)).toEqual([
      { name: "General", keys: ["pi.shellPath", "pi.tabNameMaxLength"] },
      { name: "subagent", keys: ["pi.subagent.enabled"] },
    ]);
  });

  it("draws every pi.* row of the real manifest once, in a group named by its second level", () => {
    const manifest = JSON.parse(
      readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
        "utf-8",
      ),
    );
    const rows = buildVscodeRows(manifest).map((r) =>
      vrow({
        key: r.key,
        kind: r.kind,
        editable: r.readOnlyReason === null,
        readOnlyReason: r.readOnlyReason,
        description: r.description,
        scope: r.scope,
        ...(r.kind === "enum" ? { options: r.options } : {}),
      }),
    );
    const { panel } = setup();
    openVscode(panel, rows);
    const drawn = groupsOf(panel).flatMap((group) => group.keys);
    expect(drawn).toHaveLength(rows.length);
    expect([...drawn].sort()).toEqual(rows.map((r) => r.key).sort());
    const expected = new Set(
      rows.map((r) => (r.key.split(".").length > 2 ? r.key.split(".")[1] : "General")),
    );
    expect(groupsOf(panel).map((group) => group.name)).toEqual([...expected]);
    for (const group of groupsOf(panel)) {
      for (const key of group.keys) {
        const second = key!.split(".").length > 2 ? key!.split(".")[1] : "General";
        expect(second, key).toBe(group.name);
      }
    }
    expect(rows.length).toBeGreaterThan(50);
  });

  it("says that a change is saved to the VS Code user settings, not to settings.json", () => {
    const { panel } = setup();
    openVscode(panel, VSCODE_ROWS);
    const section = panel.el.querySelector<HTMLElement>(
      'section[data-section="VS Code settings"]',
    )!;
    const note = section.querySelector(".pi-settings-help")?.textContent ?? "";
    expect(note).toContain("not of settings.json");
    expect(note).toContain("user settings");
    expect(note).toContain("never to a workspace");
  });
});

describe("SettingsPanel VS Code settings: editing", () => {
  it("shows the key as the label and sends the full key, with its pi. prefix", () => {
    const { panel, posts } = setup();
    openVscode(panel, VSCODE_ROWS);
    const el = rowEl(panel, "pi.subagent.enabled");
    expect(el.querySelector(".pi-settings-label")?.textContent).toBe("pi.subagent.enabled");
    const box = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "pi.subagent.enabled",
        request: { kind: "value", value: false },
      },
    ]);
  });

  it("sends an enum edit as the chosen option", () => {
    const { panel, posts } = setup();
    openVscode(panel, VSCODE_ROWS);
    const select = rowEl(panel, "pi.subagent.contextMode").querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["fresh", "fork"]);
    expect(select.value).toBe("fresh");
    select.value = "fork";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "pi.subagent.contextMode",
        request: { kind: "value", value: "fork" },
      },
    ]);
  });

  it("sends an emptied string field as an empty string, not as a reset", () => {
    const { panel, posts } = setup();
    openVscode(panel, [{ ...SHELL_PATH, value: "/bin/zsh" }]);
    const input = rowEl(panel, "pi.shellPath").querySelector<HTMLInputElement>(
      'input[type="text"]',
    )!;
    expect(input.value).toBe("/bin/zsh");
    input.value = "";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "pi.shellPath", request: { kind: "value", value: "" } },
    ]);
  });

  it("sends a number as a number and leaves the range to the host", () => {
    const { panel, posts } = setup();
    openVscode(panel, [TAB_NAME, NO_MINIMUM]);
    const field = (key: string) => rowEl(panel, key).querySelector<HTMLInputElement>("input")!;
    expect(field("pi.tabNameMaxLength").value).toBe("24");
    field("pi.tabNameMaxLength").value = "0";
    field("pi.tabNameMaxLength").dispatchEvent(new Event("change", { bubbles: true }));
    field("pi.llmWiki.execTimeoutMs").value = "-5";
    field("pi.llmWiki.execTimeoutMs").dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "pi.tabNameMaxLength",
        request: { kind: "value", value: 0 },
      },
      {
        kind: "settings_write",
        key: "pi.llmWiki.execTimeoutMs",
        request: { kind: "value", value: -5 },
      },
    ]);
  });

  it("refuses an empty number field and points to Reset to default", () => {
    const { panel, posts } = setup();
    openVscode(panel, [TAB_NAME]);
    const input = () =>
      rowEl(panel, "pi.tabNameMaxLength").querySelector<HTMLInputElement>("input")!;
    input().value = "";
    input().dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([]);
    const error =
      rowEl(panel, "pi.tabNameMaxLength").querySelector(".pi-settings-note--error")?.textContent ??
      "";
    expect(error).toContain("Enter a number");
    expect(error).toContain("Reset to default");
  });

  it("gives a number field the step and the minimum its row declares", () => {
    const { panel } = setup();
    openVscode(panel, [TAB_NAME, GRACE, NO_MINIMUM]);
    const field = (key: string) => rowEl(panel, key).querySelector<HTMLInputElement>("input")!;
    expect(field("pi.tabNameMaxLength").step).toBe("1");
    expect(field("pi.tabNameMaxLength").min).toBe("1");
    expect(field("pi.childSession.stopGraceSeconds").step).toBe("any");
    expect(field("pi.childSession.stopGraceSeconds").min).toBe("");
    expect(field("pi.llmWiki.execTimeoutMs").step).toBe("any");
    expect(field("pi.llmWiki.execTimeoutMs").min).toBe("");
  });

  it("puts a Reset to default button on every editable row, whatever its kind, and sends a reset", () => {
    const { panel, posts } = setup();
    openVscode(panel, [SUBAGENT_ENABLED, SUBAGENT_CONTEXT, SHELL_PATH, TAB_NAME]);
    for (const key of [
      "pi.subagent.enabled",
      "pi.subagent.contextMode",
      "pi.shellPath",
      "pi.tabNameMaxLength",
    ]) {
      const reset = btn(rowEl(panel, key), "Reset to default")!;
      expect(reset.disabled, key).toBe(false);
      reset.click();
      panel.receiveWriteResult(key, { ...OK, key });
    }
    expect(posts).toEqual(
      ["pi.subagent.enabled", "pi.subagent.contextMode", "pi.shellPath", "pi.tabNameMaxLength"].map(
        (key) => ({ kind: "settings_write", key, request: { kind: "reset" } }),
      ),
    );
  });

  it("keeps Reset to default on for a row that holds no value", () => {
    const { panel, posts } = setup();
    openVscode(panel, [vrow({ key: "pi.todolist.enabled", kind: "boolean" })]);
    const reset = btn(rowEl(panel, "pi.todolist.enabled"), "Reset to default")!;
    expect(reset.disabled).toBe(false);
    reset.click();
    expect(posts).toEqual([
      { kind: "settings_write", key: "pi.todolist.enabled", request: { kind: "reset" } },
    ]);
  });

  it("disables the control and the reset while a write is in flight", () => {
    const { panel } = setup();
    openVscode(panel, VSCODE_ROWS);
    const box = () =>
      rowEl(panel, "pi.subagent.enabled").querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
    box().checked = false;
    box().dispatchEvent(new Event("change", { bubbles: true }));
    expect(box().disabled).toBe(true);
    expect(btn(rowEl(panel, "pi.subagent.enabled"), "Reset to default")!.disabled).toBe(true);
    panel.receiveWriteResult("pi.subagent.enabled", { ...OK, key: "pi.subagent.enabled" });
    expect(box().disabled).toBe(false);
  });

  it("keeps the chosen value until the state read back arrives, and shows the stored value again after a failure", () => {
    const { panel } = setup();
    openVscode(panel, VSCODE_ROWS);
    const box = () =>
      rowEl(panel, "pi.subagent.enabled").querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
    box().checked = false;
    box().dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveWriteResult("pi.subagent.enabled", { ...OK, key: "pi.subagent.enabled" });
    expect(box().checked).toBe(false);
    panel.receiveState(
      snapshot(ALL_ROWS, { vscodeRows: [{ ...SUBAGENT_ENABLED, value: false }] }),
      false,
    );
    expect(box().checked).toBe(false);
    box().checked = true;
    box().dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveWriteResult(
      "pi.subagent.enabled",
      failed({ key: "pi.subagent.enabled", message: "VS Code did not save pi.subagent.enabled" }),
    );
    expect(box().checked).toBe(false);
    expect(rowEl(panel, "pi.subagent.enabled").textContent).toContain(
      "VS Code did not save pi.subagent.enabled",
    );
  });

  it("keeps text typed into a VS Code field across a refresh", () => {
    const { panel } = setup();
    openVscode(panel, [SHELL_PATH]);
    const input = () => rowEl(panel, "pi.shellPath").querySelector<HTMLInputElement>("input")!;
    input().value = "/usr/bin/fi";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    panel.receiveState(snapshot(ALL_ROWS, { vscodeRows: [SHELL_PATH] }), false);
    expect(input().value).toBe("/usr/bin/fi");
    expect(input().dataset.fieldKey).toBe("pi.shellPath");
  });

  it("shows Saved and the host's warning under the row that was written", () => {
    const { panel } = setup();
    openVscode(panel, VSCODE_ROWS);
    panel.receiveWriteResult("pi.subagent.enabled", {
      ...OK,
      key: "pi.subagent.enabled",
      warnings: ["Saved, but the workspace setting takes precedence."],
    });
    const notes = Array.from(
      rowEl(panel, "pi.subagent.enabled").querySelectorAll(".pi-settings-note"),
    ).map((el) => el.textContent);
    expect(notes).toContain("Saved.");
    expect(notes).toContain("Saved, but the workspace setting takes precedence.");
    expect(rowEl(panel, "pi.subagent.contextMode").textContent).not.toContain("Saved.");
  });

  it("shows the host's refusal under a row", () => {
    const { panel } = setup();
    openVscode(panel, [TAB_NAME]);
    panel.receiveWriteResult(
      "pi.tabNameMaxLength",
      failed({
        key: "pi.tabNameMaxLength",
        reason: "invalid",
        message: "pi.tabNameMaxLength must be a whole number >= 1",
      }),
    );
    expect(rowEl(panel, "pi.tabNameMaxLength").textContent).toContain(
      "must be a whole number >= 1",
    );
  });
});

describe("SettingsPanel VS Code settings: what a row says", () => {
  it("shows the manifest description as plain text, never as markup", () => {
    const { panel } = setup();
    openVscode(panel, [
      vrow({
        key: "pi.subagent.enabled",
        kind: "boolean",
        value: true,
        description: "Use <b>bold</b> and [a link](http://example.test) here.",
      }),
    ]);
    const el = rowEl(panel, "pi.subagent.enabled");
    expect(el.textContent).toContain("Use <b>bold</b> and [a link](http://example.test) here.");
    expect(el.querySelector("b, a")).toBeNull();
  });

  it("names the manifest default, and says nothing about a default the manifest lacks", () => {
    const { panel } = setup();
    openVscode(panel, [SHELL_PATH, TAB_NAME, NO_MINIMUM, { ...SUBAGENT_ENABLED, default: false }]);
    expect(rowEl(panel, "pi.tabNameMaxLength").textContent).toContain("Default: 24");
    expect(rowEl(panel, "pi.shellPath").textContent).toContain("Default: (empty)");
    expect(rowEl(panel, "pi.subagent.enabled").textContent).toContain("Default: false");
    expect(rowEl(panel, "pi.llmWiki.execTimeoutMs").textContent).not.toContain("Default");
  });

  it("flags a workspace override with its value and layer, and only on the row that has one", () => {
    const { panel } = setup();
    openVscode(panel, [
      {
        ...SUBAGENT_ENABLED,
        value: false,
        workspaceOverride: { layer: "workspace", value: false },
        reflect: "workspace-override",
      },
      {
        ...TAB_NAME,
        value: 10,
        workspaceOverride: { layer: "workspaceFolder", value: 10 },
        reflect: "workspace-override",
      },
      SUBAGENT_CONTEXT,
    ]);
    const first = rowEl(panel, "pi.subagent.enabled").textContent ?? "";
    expect(first).toContain("The workspace setting overrides this: false.");
    const second = rowEl(panel, "pi.tabNameMaxLength").textContent ?? "";
    expect(second).toContain("The workspace folder setting overrides this: 10.");
    expect(rowEl(panel, "pi.subagent.contextMode").textContent).not.toContain("overrides this");
  });

  it("shows the value in effect in the field of an overridden row and says an edit goes to the user settings", () => {
    const { panel } = setup();
    openVscode(panel, [
      {
        ...SUBAGENT_ENABLED,
        value: false,
        workspaceOverride: { layer: "workspace", value: false },
        reflect: "workspace-override",
      },
    ]);
    const el = rowEl(panel, "pi.subagent.enabled");
    expect(el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    expect(el.textContent).toContain("The field shows the value in effect");
    expect(el.textContent).toContain("saved to your user settings");
  });

  it("flags an override on a read-only row without saying an edit is saved", () => {
    const { panel } = setup();
    openVscode(panel, [
      {
        ...EXPERIMENTAL,
        workspaceOverride: { layer: "workspace", value: true },
        reflect: "workspace-override",
      },
    ]);
    const text = rowEl(panel, "pi.experimental.modelsDevImport").textContent ?? "";
    expect(text).toContain("The workspace setting overrides this: true.");
    expect(text).not.toContain("an edit is saved");
  });

  it("does not look for an override itself: a machine-scoped row with none shows none", () => {
    const { panel } = setup();
    openVscode(panel, [MODEL_PROVIDER]);
    expect(rowEl(panel, "pi.childSession.model.basicProvider").textContent).not.toContain(
      "overrides this",
    );
  });

  it("shows an override that is an empty string or zero", () => {
    const { panel } = setup();
    openVscode(panel, [
      {
        ...SHELL_PATH,
        workspaceOverride: { layer: "workspace", value: "" },
        reflect: "workspace-override",
      },
      {
        ...TAB_NAME,
        workspaceOverride: { layer: "workspace", value: 0 },
        reflect: "workspace-override",
      },
    ]);
    expect(rowEl(panel, "pi.shellPath").textContent).toContain("overrides this: (empty).");
    expect(rowEl(panel, "pi.tabNameMaxLength").textContent).toContain("overrides this: 0.");
  });

  const REFLECT_TEXT: Record<VscodeReflectInfo, string> = {
    "workspace-override": "Not applied: the workspace setting takes precedence.",
    "services-rebuild": "Takes effect after /reload (open tabs are rebuilt too).",
    "subagent-rebuild": "Takes effect in tabs created after /reload (open tabs are not affected).",
    "ui-config": "Applies right after it is saved.",
    "session-reload":
      "Takes effect after /reload in the tab where you run it; other open tabs keep the old value until they are reloaded.",
    "reload-only": "Takes effect after /reload (open tabs are not rebuilt).",
    "next-use": "Applies from the next operation.",
  };

  it.each(Object.entries(REFLECT_TEXT) as [VscodeReflectInfo, string][])(
    "says when a %s row takes effect",
    (reflect, text) => {
      const { panel } = setup();
      openVscode(panel, [{ ...SUBAGENT_ENABLED, reflect }]);
      expect(rowEl(panel, "pi.subagent.enabled").textContent).toContain(text);
    },
  );

  it("gives each reflect class its own text, and shows exactly one of them per row", () => {
    const texts = Object.values(REFLECT_TEXT);
    expect(new Set(texts).size).toBe(texts.length);
    for (const reflect of Object.keys(REFLECT_TEXT) as VscodeReflectInfo[]) {
      const { panel } = setup();
      openVscode(panel, [{ ...SUBAGENT_ENABLED, reflect }]);
      const shown = texts.filter((text) =>
        (rowEl(panel, "pi.subagent.enabled").textContent ?? "").includes(text),
      );
      expect(shown, reflect).toEqual([REFLECT_TEXT[reflect]]);
      panel.el.remove();
    }
  });

  it("says when a read-only row would take effect too", () => {
    const { panel } = setup();
    openVscode(panel, [{ ...EXPERIMENTAL, reflect: "services-rebuild" }]);
    expect(rowEl(panel, "pi.experimental.modelsDevImport").textContent).toContain(
      REFLECT_TEXT["services-rebuild"],
    );
  });

  it("shows a row that could not be read as unknown, with the reason, not as the default", () => {
    const { panel } = setup();
    openVscode(panel, [
      vrow({
        key: "pi.subagent.enabled",
        kind: "boolean",
        readError: "settings are unavailable",
      }),
      vrow({
        key: "pi.shellPath",
        kind: "string",
        readError: "settings are unavailable",
      }),
    ]);
    const box = rowEl(panel, "pi.subagent.enabled");
    expect(box.textContent).toContain(
      "Could not read this setting from VS Code: settings are unavailable",
    );
    expect(box.textContent).toContain("(unknown)");
    expect(box.textContent).not.toContain("(default)");
    expect(rowEl(panel, "pi.shellPath").querySelector<HTMLInputElement>("input")!.placeholder).toBe(
      "(unknown)",
    );
  });
});

describe("SettingsPanel VS Code settings: read-only rows", () => {
  const REASONS = [
    {
      row: EXPERIMENTAL,
      text: "Experimental setting: shown here, changed only in the VS Code settings.",
    },
    {
      row: LIST,
      text: "A list or mixed-type value, which the panel cannot edit yet. Change it in the VS Code settings.",
    },
    {
      row: vrow({
        key: "pi.shellGuard.nonGitBash",
        kind: "string",
        scope: "machine",
        editable: false,
        readOnlyReason: "remote-machine",
        openInVscode: true,
        value: "warn",
      }),
      text: "A machine-scoped setting in a remote window: the panel does not change it there. Change it in the VS Code settings.",
    },
    {
      row: vrow({
        key: "pi.permissionGate.enabled",
        kind: "boolean",
        editable: false,
        readOnlyReason: "page-guard",
        openInVscode: false,
        value: true,
      }),
      text: "A guard setting: a browser page cannot change it. Change it in the VS Code settings.",
    },
    {
      row: vrow({
        key: "pi.browserAccess.power.enabled",
        kind: "boolean",
        scope: "machine",
        editable: false,
        readOnlyReason: "page-browser-access",
        openInVscode: false,
        value: false,
      }),
      text: "Browser Access setting: a browser page cannot change it. Change it in the VS Code settings.",
    },
    {
      row: vrow({
        key: "pi.browserAccess.restricted.auditDir",
        kind: "string",
        editable: false,
        readOnlyReason: "workspace-only",
        openInVscode: true,
        value: "",
      }),
      text: "Read only from the workspace's settings: change it in the workspace's .vscode/settings.json.",
    },
  ];

  it.each(REASONS)(
    "draws $row.key with no edit control, its value and the reason $row.readOnlyReason",
    ({ row: r, text }) => {
      const { panel } = setup();
      openVscode(panel, [r]);
      const el = rowEl(panel, r.key);
      expect(el.querySelector("input, select, textarea")).toBeNull();
      expect(btn(el, "Reset to default")).toBeUndefined();
      expect(el.textContent).toContain(r.key);
      expect(el.textContent).toContain(text);
    },
  );

  it("gives each reason its own text", () => {
    const texts = REASONS.map((r) => r.text);
    expect(new Set(texts).size).toBe(texts.length);
    for (const { row: r, text } of REASONS) {
      const { panel } = setup();
      openVscode(panel, [r]);
      const shown = texts.filter((t) => (rowEl(panel, r.key).textContent ?? "").includes(t));
      expect(shown, r.key).toEqual([text]);
      panel.el.remove();
    }
  });

  it("shows the value of a read-only row, a list as its entries", () => {
    const { panel } = setup();
    openVscode(panel, [LIST, EXPERIMENTAL]);
    expect(
      rowEl(panel, "pi.workspaceSandbox.allowedPaths").querySelector(".pi-settings-value")
        ?.textContent,
    ).toBe("/a, /b");
    expect(
      rowEl(panel, "pi.experimental.modelsDevImport").querySelector(".pi-settings-value")
        ?.textContent,
    ).toBe("false");
  });

  it("shows an Open setting button on a row the host says can be opened, and sends the full key", () => {
    const { panel, posts } = setup();
    openVscode(panel, [EXPERIMENTAL, LIST, NESTED_EXPERIMENTAL]);
    for (const key of [
      "pi.experimental.modelsDevImport",
      "pi.workspaceSandbox.allowedPaths",
      "pi.experimental.systemPromptEditor",
    ]) {
      btn(rowEl(panel, key), "Open setting")!.click();
    }
    expect(posts).toEqual([
      { kind: "settings_open_vscode", key: "pi.experimental.modelsDevImport" },
      { kind: "settings_open_vscode", key: "pi.workspaceSandbox.allowedPaths" },
      { kind: "settings_open_vscode", key: "pi.experimental.systemPromptEditor" },
    ]);
  });

  it("shows the button for a remote-window machine row and not for a row the host says cannot be opened", () => {
    const { panel } = setup();
    const remote = vrow({
      key: "pi.shellGuard.nonGitBash",
      kind: "string",
      editable: false,
      readOnlyReason: "remote-machine",
      openInVscode: true,
    });
    const guard = vrow({
      key: "pi.permissionGate.enabled",
      kind: "boolean",
      editable: false,
      readOnlyReason: "page-guard",
      openInVscode: false,
    });
    const pageExperimental = { ...EXPERIMENTAL, openInVscode: false };
    openVscode(panel, [remote, guard, pageExperimental]);
    expect(btn(rowEl(panel, "pi.shellGuard.nonGitBash"), "Open setting")).toBeDefined();
    expect(btn(rowEl(panel, "pi.permissionGate.enabled"), "Open setting")).toBeUndefined();
    expect(btn(rowEl(panel, "pi.experimental.modelsDevImport"), "Open setting")).toBeUndefined();
  });

  it("draws no Open setting button on an editable row", () => {
    const { panel } = setup();
    openVscode(
      panel,
      VSCODE_ROWS.filter((r) => r.editable),
    );
    expect(Array.from(panel.el.querySelectorAll("button")).map((b) => b.textContent)).not.toContain(
      "Open setting",
    );
  });
});

describe("SettingsPanel notes under a row", () => {
  it("says a global ! pattern decides a built-in, and only for the row that has one", () => {
    const { panel } = setup();
    open(panel, snapshot([{ ...TOGGLE, enabled: false, globalPatternOverride: true }, TRANSPORT]));
    expect(rowEl(panel, "extensions").textContent).toContain(
      "A ! pattern in the global extensions setting decides, or may decide, this built-in.",
    );
    expect(rowEl(panel, "transport").textContent).not.toContain("! pattern");
    open(panel, snapshot([{ ...TOGGLE, globalPatternOverride: false }]));
    expect(rowEl(panel, "extensions").textContent).not.toContain("! pattern");
  });

  it("says a change that needs /reload takes effect in the tab that runs it, and not in the others", () => {
    const { panel } = setup();
    open(panel, snapshot([PREFIX, TOGGLE, { ...NPM, reflect: "rebuild" }]));
    for (const key of ["shellCommandPrefix", "extensions", "npmCommand"]) {
      const text = rowEl(panel, key).textContent ?? "";
      expect(text, key).toContain("Takes effect in a tab after /reload there.");
      expect(text, key).toContain("Other open tabs keep the old value until they reload");
    }
  });

  it("says the shell command prefix belongs to the bash tool, is judged with the command by the guards, and is kept from the agent only by Protected Paths", () => {
    const { panel } = setup();
    open(panel, snapshot([PREFIX]));
    const text = rowEl(panel, "shellCommandPrefix").textContent ?? "";
    expect(text).toContain("the bash tool puts before each command");
    expect(text).toContain("The powershell tool does not use it.");
    expect(text).toContain("judge the prefix together with the command");
    expect(text).toContain(
      "For the agent's bash tool they use the value the session took at start or at the last /reload; /bash uses the current value.",
    );
    expect(text).toContain(
      "write and edit tools can change this setting too, unless Protected Paths is on",
    );
    expect(text).not.toContain("without the prefix");
    expect(text).not.toContain("every shell command");
  });
});

describe("SettingsPanel project layer", () => {
  const overridden = row({
    key: "transport",
    section: "Network",
    kind: "enum",
    options: ["sse", "websocket", "auto"],
    value: "websocket",
    globalValue: "sse",
    projectValue: "websocket",
    origin: "project",
    projectOverride: true,
  });

  it("flags a row a trusted workspace decides and shows the global value in the field", () => {
    const { panel } = setup();
    open(panel, snapshot([overridden, TIMEOUT]));
    expect(rowEl(panel, "transport").textContent).toContain(
      "Trusted workspace .pi/settings.json value takes precedence (websocket)",
    );
    expect(rowEl(panel, "transport").querySelector("select")!.value).toBe("sse");
    expect(rowEl(panel, "httpIdleTimeoutMs").textContent).not.toContain("takes precedence");
  });

  it("says once that the project layer is not read in an untrusted workspace", () => {
    const { panel } = setup();
    open(panel, snapshot(ALL_ROWS, { projectTrusted: false }));
    const list: ModelThinkingListInfo = {
      rows: [],
      projectTrusted: false,
      unlistedOverrideCount: 0,
      loadErrors: [],
    };
    panel.receiveModels(list);
    const count = (panel.el.textContent ?? "").split("are not read").length - 1;
    expect(count).toBe(1);
  });

  it("does not mention it in a trusted workspace", () => {
    const { panel } = setup();
    open(panel);
    expect(rowEl(panel, "transport").textContent).toContain("Transport");
    expect(panel.el.textContent).not.toContain("are not read");
  });
});

describe("SettingsPanel results", () => {
  it("disables the control while a write is in flight and enables it on the result", () => {
    const { panel } = setup();
    open(panel);
    const select = () => rowEl(panel, "transport").querySelector("select")!;
    select().value = "sse";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    expect(select().disabled).toBe(true);
    panel.receiveWriteResult("transport", OK);
    expect(select().disabled).toBe(false);
  });

  it("keeps the chosen value on screen until the state read back arrives", () => {
    const { panel } = setup();
    open(panel);
    const select = () => rowEl(panel, "transport").querySelector("select")!;
    select().value = "sse";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveWriteResult("transport", OK);
    expect(select().value).toBe("sse");
    panel.receiveState(snapshot([{ ...TRANSPORT, value: "sse", globalValue: "sse" }]), false);
    expect(select().value).toBe("sse");
  });

  it("reverts to the stored value when the write failed", () => {
    const { panel } = setup();
    open(panel);
    const select = () => rowEl(panel, "transport").querySelector("select")!;
    select().value = "sse";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveWriteResult("transport", failed({ message: "locked by another process" }));
    panel.receiveState(snapshot(ALL_ROWS), false);
    expect(select().value).toBe("auto");
    expect(rowEl(panel, "transport").textContent).toContain("locked by another process");
  });

  it("shows Saved and the warnings of a successful write", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("defaultTools", {
      ...OK,
      warnings: ['No loaded tool is named "nope"; it is kept as written.'],
    });
    const text = rowEl(panel, "defaultTools").textContent ?? "";
    expect(text).toContain("Saved.");
    expect(text).toContain('No loaded tool is named "nope"');
  });

  it("shows the tools a write activated in open sessions right after Saved", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("defaultTools", {
      ...OK,
      key: "defaultTools",
      activated: ["find", "grep"],
      warnings: ["A warning from the host."],
    });
    const notes = Array.from(
      rowEl(panel, "defaultTools").querySelectorAll(".pi-settings-note"),
    ).map((el) => el.textContent);
    expect(notes).toEqual([
      "Saved.",
      "Activated in open sessions: find, grep.",
      "A warning from the host.",
    ]);
  });

  it("shows no activation line when nothing was activated or nothing was reported", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("defaultTools", { ...OK, key: "defaultTools", activated: [] });
    expect(rowEl(panel, "defaultTools").textContent).not.toContain("Activated in open sessions");
    panel.receiveWriteResult("defaultTools", { ...OK, key: "defaultTools" });
    expect(rowEl(panel, "defaultTools").textContent).toContain("Saved.");
    expect(rowEl(panel, "defaultTools").textContent).not.toContain("Activated in open sessions");
  });

  it("shows the warnings and the earlier failures of a successful write after Saved, in that order", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("transport", {
      ...OK,
      key: "transport",
      warnings: ["A warning from the host."],
      priorErrors: [{ scope: "global", path: "/agent/settings.json", message: "lock timeout" }],
    });
    const notes = Array.from(rowEl(panel, "transport").querySelectorAll(".pi-settings-note")).map(
      (el) => el.textContent,
    );
    expect(notes).toEqual([
      "Saved.",
      "A warning from the host.",
      "Earlier write failed: global /agent/settings.json: lock timeout",
    ]);
  });

  it("shows the project settings file read error as a warning next to Saved", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("transport", {
      ...OK,
      key: "transport",
      layerWarnings: [
        { scope: "project", path: "/work/.pi/settings.json", message: "Unexpected token" },
      ],
    });
    const row = rowEl(panel, "transport");
    const text = row.textContent ?? "";
    expect(text).toContain("Saved.");
    expect(text).toContain("The project settings file could not be read");
    expect(text).toContain("project /work/.pi/settings.json: Unexpected token");
    const warning = Array.from(row.querySelectorAll(".pi-settings-note--warn")).find((el) =>
      el.textContent?.includes("/work/.pi/settings.json"),
    );
    expect(warning).toBeDefined();
    expect(row.querySelector(".pi-settings-note--error")).toBeNull();
  });

  it("shows one warning per unreadable project file", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult("transport", {
      ...OK,
      key: "transport",
      layerWarnings: [
        { scope: "project", path: "/a/.pi/settings.json", message: "first" },
        { scope: "project", path: "/b/.pi/settings.json", message: "second" },
      ],
    });
    const warnings = Array.from(
      rowEl(panel, "transport").querySelectorAll(".pi-settings-note--warn"),
    ).filter((el) => el.textContent?.includes("could not be read"));
    expect(warnings.map((el) => el.textContent)).toEqual([
      expect.stringContaining("/a/.pi/settings.json: first"),
      expect.stringContaining("/b/.pi/settings.json: second"),
    ]);
  });

  it("shows a failure that lists only project errors with the host message and the errors", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult(
      "transport",
      failed({
        message: "settings.json was not written: Unexpected token",
        errors: [
          { scope: "project", path: "/work/.pi/settings.json", message: "Unexpected token" },
        ],
      }),
    );
    const text = rowEl(panel, "transport").textContent ?? "";
    expect(text).toContain("settings.json was not written: Unexpected token");
    expect(text).toContain("project /work/.pi/settings.json: Unexpected token");
    expect(text).not.toContain("may already hold");
  });

  it("shows a global file failure with the host message and the error", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveWriteResult(
      "transport",
      failed({
        message: "settings.json was not written: bad",
        errors: [{ scope: "global", path: "/agent/settings.json", message: "bad" }],
      }),
    );
    const text = rowEl(panel, "transport").textContent ?? "";
    expect(text).toContain("settings.json was not written: bad");
    expect(text).toContain("global /agent/settings.json: bad");
  });

  it("lists settings file read errors in a banner above the rows", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot(ALL_ROWS, {
        loadErrors: [
          { scope: "global", path: "/agent/settings.json", message: "Unexpected token" },
        ],
      }),
    );
    const banner = panel.el.querySelector(".pi-settings-load-error")!;
    expect(banner.textContent).toBe("global /agent/settings.json: Unexpected token");
    expect(panel.el.textContent).toContain("may not match the files");
  });

  it("shows the banner as a warning when only the project layer failed to load", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot(ALL_ROWS, {
        loadErrors: [{ scope: "project", path: "/ws/.pi/settings.json", message: "Bad JSON" }],
      }),
    );
    const line = panel.el.querySelector(".pi-settings-load-error")!;
    const box = line.parentElement!;
    expect(box.classList.contains("pi-settings-note--warn")).toBe(true);
    expect(box.classList.contains("pi-settings-note--error")).toBe(false);
    expect(line.classList.contains("pi-settings-note--warn")).toBe(true);
  });

  it("shows the banner as an error when the global layer failed to load", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot(ALL_ROWS, {
        loadErrors: [{ scope: "global", path: "/agent/settings.json", message: "Bad JSON" }],
      }),
    );
    const line = panel.el.querySelector(".pi-settings-load-error")!;
    const box = line.parentElement!;
    expect(box.classList.contains("pi-settings-note--error")).toBe(true);
    expect(box.classList.contains("pi-settings-note--warn")).toBe(false);
    expect(line.classList.contains("pi-settings-note--error")).toBe(true);
  });

  it("takes the worse tone for the box and keeps each line's own tone when the scopes are mixed", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot(ALL_ROWS, {
        loadErrors: [
          { scope: "project", path: "/ws/.pi/settings.json", message: "Bad JSON" },
          { scope: "global", path: "/agent/settings.json", message: "Locked" },
        ],
      }),
    );
    const lines = Array.from(panel.el.querySelectorAll(".pi-settings-load-error"));
    expect(lines).toHaveLength(2);
    const box = lines[0]!.parentElement!;
    expect(box.classList.contains("pi-settings-note--error")).toBe(true);
    expect(lines[0]!.classList.contains("pi-settings-note--warn")).toBe(true);
    expect(lines[1]!.classList.contains("pi-settings-note--error")).toBe(true);
  });

  it("says why the state could not be read", () => {
    const { panel } = setup();
    panel.receiveState(null, true, "no services");
    expect(panel.el.textContent).toContain("Settings could not be read: no services");
  });
});

describe("SettingsPanel unfinished edits", () => {
  it("keeps text typed into a field across a refresh", () => {
    const { panel } = setup();
    open(panel);
    const input = () =>
      rowEl(panel, "shellCommandPrefix").querySelector<HTMLInputElement>("input")!;
    input().value = "half typed";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    panel.receiveState(snapshot(ALL_ROWS), false);
    expect(input().value).toBe("half typed");
  });

  it("drops the draft when the write for that row has been answered", () => {
    const { panel } = setup();
    open(panel);
    const input = () =>
      rowEl(panel, "shellCommandPrefix").querySelector<HTMLInputElement>("input")!;
    input().value = "set -e";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    input().dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveWriteResult("shellCommandPrefix", OK);
    panel.receiveState(snapshot([{ ...PREFIX, value: "set -e", globalValue: "set -e" }]), false);
    expect(input().value).toBe("set -e");
    panel.receiveState(snapshot([{ ...PREFIX, value: "other", globalValue: "other" }]), false);
    expect(input().value).toBe("other");
  });
});

describe("SettingsPanel default tools", () => {
  it("shows the global list as removable entries and sends each edit", () => {
    const { panel, posts } = setup();
    open(panel);
    const el = rowEl(panel, "defaultTools");
    expect(
      Array.from(el.querySelectorAll<HTMLElement>(".pi-settings-chip")).map((c) => c.dataset.entry),
    ).toEqual(["read", "bash"]);
    btn(el, "×")!.click();
    expect(posts.at(-1)).toEqual({
      kind: "settings_write",
      key: "defaultTools",
      request: { kind: "tool-list", edit: { op: "remove", entry: "read" } },
    });
  });

  it("adds a trimmed entry from the field and ignores an empty one", () => {
    const { panel, posts } = setup();
    open(panel);
    const input = () =>
      rowEl(panel, "defaultTools").querySelector<HTMLInputElement>('input[type="text"]')!;
    btn(rowEl(panel, "defaultTools"), "Add")!.click();
    expect(posts).toEqual([]);
    input().value = "  +tool_search ";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    btn(rowEl(panel, "defaultTools"), "Add")!.click();
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "defaultTools",
        request: { kind: "tool-list", edit: { op: "add", entry: "+tool_search" } },
      },
    ]);
  });

  it("adds on Enter", () => {
    const { panel, posts } = setup();
    open(panel);
    const input = rowEl(panel, "defaultTools").querySelector<HTMLInputElement>(
      'input[type="text"]',
    )!;
    input.value = "grep";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(posts.at(-1)).toMatchObject({ request: { edit: { op: "add", entry: "grep" } } });
  });

  it("resets to the default only when the global list is set", () => {
    const { panel, posts } = setup();
    open(panel);
    btn(rowEl(panel, "defaultTools"), "Reset to default")!.click();
    expect(posts.at(-1)).toMatchObject({ request: { kind: "tool-list", edit: { op: "reset" } } });
    panel.receiveWriteResult("defaultTools", OK);
    panel.receiveState(snapshot([{ ...TOOLS, globalValue: undefined, value: undefined }]), false);
    expect(btn(rowEl(panel, "defaultTools"), "Reset to default")!.disabled).toBe(true);
  });
});

describe("SettingsPanel codemode rows", () => {
  const MODE = row({
    key: "codemode.mode",
    section: "Tools & Extensions",
    label: "Codemode mode",
    kind: "enum",
    write: "file-write",
    reflect: "next-request",
    options: ["on", "only"],
    value: "on",
  });
  const BUDGET = row({
    key: "codemode.inlineBudget",
    section: "Tools & Extensions",
    label: "Codemode inline budget (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
  });
  const ENABLED_FOR_FACE = vrow({
    key: "pi.codemode.enabled",
    kind: "boolean",
    value: true,
    default: false,
    reflect: "services-rebuild",
  });
  const ENABLED_FOR_PAGE = {
    ...ENABLED_FOR_FACE,
    editable: false,
    readOnlyReason: "page-guard",
  } satisfies VscodeRowInfo;

  it("edits the mode as a select of its options and sends the chosen value", () => {
    const { panel, posts } = setup();
    open(panel, snapshot([MODE]));
    const select = rowEl(panel, "codemode.mode").querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["on", "only"]);
    expect(select.value).toBe("on");
    select.value = "only";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "codemode.mode", request: { kind: "value", value: "only" } },
    ]);
  });

  it("sends the inline budget as a number, and shows it as not set until it is", () => {
    const { panel, posts } = setup();
    open(panel, snapshot([BUDGET]));
    const input = () =>
      rowEl(panel, "codemode.inlineBudget").querySelector<HTMLInputElement>("input")!;
    expect(input().value).toBe("");
    input().value = "4500";
    input().dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "codemode.inlineBudget",
        request: { kind: "value", value: 4500 },
      },
    ]);
  });

  it("says what each row changes and when it applies", () => {
    const { panel } = setup();
    open(panel, snapshot([MODE, BUDGET]));
    const mode = rowEl(panel, "codemode.mode").textContent ?? "";
    expect(mode).toContain("codemode section of the system prompt");
    expect(mode).toContain("a note on calling them from scripts");
    expect(mode).toContain("only also lists the active built-in and extension tools");
    expect(mode).toContain("Applies from the next request.");
    const budget = rowEl(panel, "codemode.inlineBudget").textContent ?? "";
    expect(budget).toContain("characters / 4");
    expect(budget).toContain("codemode section of the system prompt");
    expect(budget).toContain("Default 0");
    expect(budget).not.toContain("Default 3000");
  });

  it("draws the on/off setting as a checkbox for a face of VS Code that edits it", () => {
    const { panel, posts } = setup();
    open(panel, snapshot([], { vscodeRows: [ENABLED_FOR_FACE] }));
    const el = rowEl(panel, "pi.codemode.enabled");
    const box = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(true);
    expect(btn(el, "Open setting")).toBeUndefined();
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "pi.codemode.enabled",
        request: { kind: "value", value: false },
      },
    ]);
  });

  it("draws the on/off setting read-only, with the guard reason and no button, for a browser page", () => {
    const { panel, posts } = setup();
    open(panel, snapshot([], { vscodeRows: [ENABLED_FOR_PAGE] }));
    const el = rowEl(panel, "pi.codemode.enabled");
    expect(el.querySelector("input, select, textarea")).toBeNull();
    expect(el.textContent).toContain("true");
    expect(el.textContent).toContain("a browser page cannot change it");
    expect(btn(el, "Open setting")).toBeUndefined();
    expect(posts).toEqual([]);
  });

  it("offers +codemode among the default tools and says it needs the VS Code setting", () => {
    const { panel } = setup();
    open(panel, snapshot([TOOLS]));
    const el = rowEl(panel, "defaultTools");
    expect(el.querySelector<HTMLInputElement>('input[type="text"]')!.placeholder).toContain(
      "+codemode",
    );
    expect(el.textContent).toContain("+codemode");
    expect(el.textContent).toContain("pi.codemode.enabled");
  });
});

describe("SettingsPanel messages", () => {
  it("never switches the model or writes anything itself", () => {
    const { panel, posts } = setup();
    openVscode(panel, VSCODE_ROWS);
    rowEl(panel, "transport").querySelector("select")!.dispatchEvent(new Event("change"));
    btn(panel.el, "Reload")!.click();
    btn(rowEl(panel, "pi.experimental.modelsDevImport"), "Open setting")!.click();
    const allowed = new Set(["settings_write", "settings_open", "settings_open_vscode"]);
    expect(posts.every((m) => allowed.has(m.kind))).toBe(true);
  });
});

describe("SettingsPanel number rows of the settings.json table", () => {
  const numberRows = SETTINGS_ROWS.filter(
    (r) => r.kind === "number" && r.write === "file-write" && r.stage === "B",
  );

  function infoOf(r: (typeof SETTINGS_ROWS)[number]): SettingsRowInfo {
    return row({
      key: r.key,
      section: r.section as SettingsRowInfo["section"],
      label: r.label,
      kind: "number",
      write: "file-write",
      reflect: r.reflect,
    });
  }

  it("lists Compaction, Retry and Thinking budgets after Tools & Extensions and before Models", () => {
    const { panel } = setup();
    open(panel, snapshot(numberRows.map(infoOf).concat(TOGGLE), { vscodeRows: VSCODE_ROWS }));
    const sections = Array.from(panel.el.querySelectorAll<HTMLElement>("section")).map(
      (s) => s.dataset.section,
    );
    expect(sections).toEqual([
      "Network",
      "Tools & Extensions",
      "Compaction",
      "Retry",
      "Thinking budgets",
      "Models",
      "VS Code settings",
    ]);
  });

  it("names the default of every number row that writes settings.json", () => {
    const { panel } = setup();
    open(panel, snapshot(numberRows.map(infoOf)));
    const missing = numberRows.filter(
      (r) =>
        !/Default\b/.test(
          rowEl(panel, r.key).querySelector(".pi-settings-help")?.textContent ?? "",
        ),
    );
    expect(missing.map((r) => r.key)).toEqual([]);
  });

  it("sends a number edit of a nested key as a number", () => {
    const { panel, posts } = setup();
    open(panel, snapshot(numberRows.map(infoOf)));
    const input = rowEl(panel, "retry.provider.timeoutMs").querySelector<HTMLInputElement>(
      "input",
    )!;
    input.value = "30000";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "retry.provider.timeoutMs",
        request: { kind: "value", value: 30000 },
      },
    ]);
  });

  it("sends a reset for a number row, and keeps it off while the global file holds no value", () => {
    const { panel, posts } = setup();
    open(
      panel,
      snapshot([
        {
          ...infoOf(numberRows.find((r) => r.key === "retry.maxRetries")!),
          globalValue: 5,
          value: 5,
        },
        infoOf(numberRows.find((r) => r.key === "compaction.reserveTokens")!),
      ]),
    );
    expect(btn(rowEl(panel, "compaction.reserveTokens"), "Reset to default")!.disabled).toBe(true);
    const reset = btn(rowEl(panel, "retry.maxRetries"), "Reset to default")!;
    expect(reset.disabled).toBe(false);
    reset.click();
    expect(posts).toEqual([
      { kind: "settings_write", key: "retry.maxRetries", request: { kind: "reset" } },
    ]);
  });

  it("shows the field empty while a reset is pending and drops a draft typed before it", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot([
        {
          ...infoOf(numberRows.find((r) => r.key === "retry.maxRetries")!),
          globalValue: 5,
          value: 5,
        },
      ]),
    );
    const input = () => rowEl(panel, "retry.maxRetries").querySelector<HTMLInputElement>("input")!;
    expect(input().value).toBe("5");
    input().value = "8";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    btn(rowEl(panel, "retry.maxRetries"), "Reset to default")!.click();
    expect(input().value).toBe("");
    expect(input().disabled).toBe(true);
  });

  it("shows the stored value again when a reset fails", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot([
        {
          ...infoOf(numberRows.find((r) => r.key === "retry.maxRetries")!),
          globalValue: 5,
          value: 5,
        },
      ]),
    );
    btn(rowEl(panel, "retry.maxRetries"), "Reset to default")!.click();
    panel.receiveWriteResult("retry.maxRetries", failed({ key: "retry.maxRetries" }));
    expect(rowEl(panel, "retry.maxRetries").querySelector<HTMLInputElement>("input")!.value).toBe(
      "5",
    );
  });

  it("puts a Reset button on a number row that has a setter too", () => {
    const { panel } = setup();
    open(panel, snapshot([{ ...TIMEOUT, globalValue: 1000, value: 1000 }]));
    expect(btn(rowEl(panel, "httpIdleTimeoutMs"), "Reset to default")!.disabled).toBe(false);
  });

  it("says the default thinking level is what a session with nothing to inherit from starts with", () => {
    const { panel } = setup();
    const row = SETTINGS_ROWS.find((r) => r.key === "defaultThinkingLevel")!;
    open(panel, snapshot([infoOf(row)]));
    const text = rowEl(panel, row.key).textContent;
    expect(text).toContain("nothing to inherit from");
    expect(text).not.toContain("Applies to new sessions.");
  });

  it("says a provider retry delay and a thinking budget apply to new sessions", () => {
    const { panel } = setup();
    open(panel, snapshot(numberRows.map(infoOf)));
    for (const key of ["retry.provider.maxRetryDelayMs", "thinkingBudgets.medium"]) {
      expect(rowEl(panel, key).textContent, key).toContain("Applies to new sessions.");
    }
    expect(rowEl(panel, "retry.maxRetries").textContent).toContain(
      "Applies from the next request.",
    );
  });
});

describe("SettingsPanel rows that used to be copied from VS Code settings", () => {
  const MOVED = [
    "defaultProvider",
    "defaultModel",
    "defaultThinkingLevel",
    "steeringMode",
    "followUpMode",
    "compaction.enabled",
    "retry.enabled",
  ];
  const tableRows = SETTINGS_ROWS.filter((r) => MOVED.includes(r.key));

  function infoOf(r: (typeof SETTINGS_ROWS)[number]): SettingsRowInfo {
    return row({
      key: r.key,
      section: r.section as SettingsRowInfo["section"],
      label: r.label,
      kind: r.kind,
      write: r.write,
      reflect: r.reflect,
      ...(r.kind === "enum" ? { options: r.options } : {}),
    });
  }

  it("are drawn with an edit control, not an Open setting button", () => {
    const { panel } = setup();
    open(panel, snapshot(tableRows.map(infoOf)));
    expect(tableRows.map((r) => r.key)).toEqual(MOVED);
    for (const key of MOVED) {
      const el = rowEl(panel, key);
      expect(btn(el, "Open setting"), key).toBeUndefined();
      expect(el.querySelector("input, select"), key).not.toBeNull();
    }
  });

  it("each carry a line that says what the setting does, apart from the two keys of the default model pair", () => {
    const { panel } = setup();
    open(panel, snapshot(tableRows.map(infoOf)));
    const pairKeys = ["defaultProvider", "defaultModel"];
    for (const key of MOVED.filter((moved) => !pairKeys.includes(moved))) {
      const help = rowEl(panel, key).querySelector(".pi-settings-help")?.textContent ?? "";
      expect(help.length, key).toBeGreaterThan(30);
    }
    for (const key of pairKeys) {
      const help = rowEl(panel, key).querySelector(".pi-settings-help")?.textContent ?? "";
      expect(help, key).toBe("Applies to new sessions.");
    }
  });

  it("send an enum, boolean or string edit as a value write", () => {
    const { panel, posts } = setup();
    const shellPrefix = SETTINGS_ROWS.find((r) => r.key === "shellCommandPrefix")!;
    open(panel, snapshot([...tableRows, shellPrefix].map(infoOf)));
    const select = rowEl(panel, "steeringMode").querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["all", "one-at-a-time"]);
    select.value = "all";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const box = rowEl(panel, "retry.enabled").querySelector<HTMLInputElement>("input")!;
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    const prefix = rowEl(panel, "shellCommandPrefix").querySelector<HTMLInputElement>("input")!;
    prefix.value = "shopt -s expand_aliases";
    prefix.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "settings_write", key: "steeringMode", request: { kind: "value", value: "all" } },
      { kind: "settings_write", key: "retry.enabled", request: { kind: "value", value: false } },
      {
        kind: "settings_write",
        key: "shellCommandPrefix",
        request: { kind: "value", value: "shopt -s expand_aliases" },
      },
    ]);
  });

  it("put the switches in the Compaction and Retry sections, ahead of the numbers, and the rest in General", () => {
    const { panel } = setup();
    const numbers = SETTINGS_ROWS.filter(
      (r) => r.section === "Compaction" || r.section === "Retry",
    );
    open(panel, snapshot(numbers.map(infoOf)));
    const keysOf = (section: string) =>
      Array.from(
        panel.el.querySelectorAll<HTMLElement>(
          `section[data-section="${section}"] .pi-settings-row`,
        ),
      ).map((el) => el.dataset.key);
    expect(keysOf("Compaction")[0]).toBe("compaction.enabled");
    expect(keysOf("Retry")[0]).toBe("retry.enabled");
    expect(tableRows.filter((r) => r.section === "General").map((r) => r.key)).toEqual([
      "defaultProvider",
      "defaultModel",
      "defaultThinkingLevel",
      "steeringMode",
      "followUpMode",
    ]);
  });

  it("no longer points the retry rows at a VS Code setting", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot([
        row({ key: "retry.maxRetries", section: "Retry", kind: "number", write: "file-write" }),
      ]),
    );
    expect(rowEl(panel, "retry.maxRetries").textContent).not.toContain("VS Code");
  });
});

describe("the stylesheet for a long setting name", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview.css"),
    "utf-8",
  );
  const style = document.createElement("style");
  style.textContent = source;

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
    document.body.innerHTML = "";
  });

  it("lets a long VS Code setting key wrap instead of widening the panel", () => {
    const { panel } = setup();
    openVscode(panel, [NESTED_EXPERIMENTAL]);
    const label = rowEl(panel, NESTED_EXPERIMENTAL.key).querySelector<HTMLElement>(
      ".pi-settings-label",
    )!;
    expect(label.textContent).toBe(NESTED_EXPERIMENTAL.key);
    const css = getComputedStyle(label);
    expect(css.overflowWrap).toBe("anywhere");
    expect(css.minWidth).toMatch(/^0(px)?$/);
  });
});

describe("the stylesheet for a disabled auth-style button", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview.css"),
    "utf-8",
  );
  const style = document.createElement("style");
  style.textContent = source;

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
    document.body.innerHTML = "";
  });

  it("makes a disabled Reset button look unlike an enabled one", () => {
    const { panel } = setup();
    open(
      panel,
      snapshot([
        { ...TIMEOUT, globalValue: 1000, value: 1000 },
        row({ key: "retry.maxRetries", section: "Retry", kind: "number", write: "file-write" }),
      ]),
    );
    const enabled = btn(rowEl(panel, "httpIdleTimeoutMs"), "Reset to default")!;
    const disabled = btn(rowEl(panel, "retry.maxRetries"), "Reset to default")!;
    expect(enabled.disabled).toBe(false);
    expect(disabled.disabled).toBe(true);
    const look = (el: HTMLElement) => {
      const css = getComputedStyle(el);
      return { opacity: css.opacity, cursor: css.cursor };
    };
    expect(look(disabled), "a disabled button must not use the enabled look").not.toEqual(
      look(enabled),
    );
    expect(look(disabled).cursor).toBe("not-allowed");
  });

  it("keeps every hover rule of the button away from a disabled one", () => {
    const hoverSelectors = Array.from(
      source.matchAll(/(\.pi-auth-btn[^{},]*:hover[^{},]*)\{/g),
    ).map((m) => m[1]!.trim());
    expect(hoverSelectors.length).toBeGreaterThanOrEqual(3);
    for (const selector of hoverSelectors) {
      expect(selector, "a hover rule must not change a disabled button").toContain(
        ":not(:disabled)",
      );
    }
  });
});
