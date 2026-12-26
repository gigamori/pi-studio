// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { PROJECT_PRECEDENCE } from "./settings-format.ts";
import { SettingsPanel } from "./settings-panel.ts";
import type {
  HostBoundMsg,
  ModelPairViewInfo,
  ModelThinkingListInfo,
  ModelThinkingRowInfo,
  SettingsRowInfo,
  SettingsSnapshotInfo,
  SettingsWriteOutcomeInfo,
  VscodeRowInfo,
} from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new SettingsPanel({ postMsg: (m) => posts.push(m) });
  document.body.appendChild(panel.el);
  return { panel, posts };
}

function pair(
  partial: Partial<ModelPairViewInfo> & Pick<ModelPairViewInfo, "id">,
): ModelPairViewInfo {
  return {
    key: `modelPair:${partial.id}`,
    label: partial.id,
    store: "vscode",
    keys: { provider: `pi.x.${partial.id}Provider`, model: `pi.x.${partial.id}Model` },
    partial: false,
    usable: true,
    editable: true,
    readOnlyReason: null,
    openInVscode: false,
    beforeKey: null,
    workspaceOverrides: [],
    projectOverrides: [],
    reflect: "next-use",
    emptyMeaning: "Nothing is used.",
    partialEffect: "Half set has an effect.",
    ...partial,
  };
}

const DEFAULT = pair({
  id: "default",
  label: "Default model",
  store: "settings-json",
  keys: { provider: "defaultProvider", model: "defaultModel" },
  provider: "anthropic",
  model: "claude-a",
  reflect: "next-session",
  emptyMeaning: "pi picks the first model that is available.",
});
const SHELL_REVIEW = pair({
  id: "shellReview",
  label: "Shell review model",
  keys: {
    provider: "pi.workspaceSandbox.shellReviewProvider",
    model: "pi.workspaceSandbox.shellReviewModel",
  },
  emptyMeaning: "Shell review uses the model of the session.",
});
const ROUTER = pair({
  id: "taskflowRouter",
  label: "Taskflow router model",
  keys: { provider: "pi.taskflow.routerProvider", model: "pi.taskflow.routerModel" },
  beforeKey: "pi.taskflow.reminderMode",
  provider: "openrouter",
  model: "router-1",
});
const CHILD_BASIC = pair({
  id: "childSession.basic",
  label: "Subagent model (basic)",
  keys: {
    provider: "pi.childSession.model.basicProvider",
    model: "pi.childSession.model.basicModel",
    thinking: "pi.childSession.model.basicThinking",
  },
  beforeKey: "pi.childSession.mcp.declaredChildren",
  provider: "anthropic",
  model: "claude-a",
  thinking: "high",
  reflect: "services-rebuild",
});
const CHILD_PRO = pair({
  id: "childSession.pro",
  label: "Subagent model (pro)",
  keys: {
    provider: "pi.childSession.model.proProvider",
    model: "pi.childSession.model.proModel",
    thinking: "pi.childSession.model.proThinking",
  },
  beforeKey: "pi.childSession.mcp.declaredChildren",
  reflect: "services-rebuild",
});

const GENERAL_ROW: SettingsRowInfo = {
  key: "steeringMode",
  section: "General",
  label: "Steering mode",
  kind: "enum",
  write: "setter",
  reflect: "next-request",
  value: "one-at-a-time",
  globalValue: undefined,
  projectValue: undefined,
  origin: "default",
  projectOverride: false,
  options: ["one-at-a-time", "all"],
};

function vrow(key: string): VscodeRowInfo {
  return {
    key,
    kind: "boolean",
    readOnlyReason: null,
    editable: true,
    openInVscode: false,
    description: "",
    default: false,
    scope: undefined,
    value: false,
    reflect: "next-use",
  };
}

function snapshot(
  modelPairs: ModelPairViewInfo[],
  extra: Partial<SettingsSnapshotInfo> = {},
): SettingsSnapshotInfo {
  return {
    rows: [GENERAL_ROW],
    vscodeRows: [
      vrow("pi.workspaceSandbox.enabled"),
      vrow("pi.taskflow.enabled"),
      vrow("pi.taskflow.reminderMode"),
      vrow("pi.childSession.stopGraceSeconds"),
      vrow("pi.childSession.mcp.declaredChildren"),
    ],
    modelPairs,
    projectTrusted: true,
    loadErrors: [],
    ...extra,
  };
}

function model(partial: Partial<ModelThinkingRowInfo> & { id: string }): ModelThinkingRowInfo {
  return {
    provider: "anthropic",
    reasoning: true,
    levels: ["off", "minimal", "low", "medium", "high"],
    isCurrent: false,
    ...partial,
  };
}

const THINKER = model({ id: "thinker" });
const CLAUDE_A = model({ id: "claude-a" });
const PLAIN = model({ provider: "local", id: "plain-model", reasoning: false, levels: ["off"] });
const SONNET = model({ provider: "openrouter", id: "anthropic/claude-3.5-sonnet" });

function list(rows: ModelThinkingRowInfo[]): ModelThinkingListInfo {
  return { rows, projectTrusted: true, unlistedOverrideCount: 0, loadErrors: [] };
}

const ALL_MODELS = list([CLAUDE_A, THINKER, PLAIN, SONNET]);

function open(panel: SettingsPanel, pairs: ModelPairViewInfo[], extra = {}) {
  panel.receiveState(snapshot(pairs, extra), true);
}

function rowEl(panel: SettingsPanel, key: string): HTMLElement {
  const el = panel.el.querySelector<HTMLElement>(`.pi-settings-row[data-key="${key}"]`);
  if (!el) throw new Error(`no row ${key}`);
  return el;
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text);
}

function click(el: HTMLElement, text: string): void {
  const button = btn(el, text);
  if (!button) throw new Error(`no button ${text}`);
  button.click();
}

function modelEl(panel: SettingsPanel, key: string, name: string): HTMLElement {
  const el = rowEl(panel, key).querySelector<HTMLElement>(
    `.pi-settings-model[data-model="${name}"]`,
  );
  if (!el) throw new Error(`no model ${name} in ${key}`);
  return el;
}

function modelNames(panel: SettingsPanel, key: string): string[] {
  return Array.from(rowEl(panel, key).querySelectorAll<HTMLElement>(".pi-settings-model")).map(
    (e) => e.dataset.model!,
  );
}

function searchOf(panel: SettingsPanel, key: string): HTMLInputElement {
  const input = rowEl(panel, key).querySelector<HTMLInputElement>("input[type=text]");
  if (!input) throw new Error(`no search in ${key}`);
  return input;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function thinkingSelect(panel: SettingsPanel, key: string): HTMLSelectElement | null {
  return rowEl(panel, key).querySelector<HTMLSelectElement>("select");
}

function options(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map((o) => o.value);
}

const OK = (key: string): SettingsWriteOutcomeInfo => ({
  ok: true,
  key,
  reflect: "next-session",
  priorErrors: [],
  warnings: [],
});

describe("the model pair rows", () => {
  it("draws a pair as one row that reads provider / model, with the thinking level when it has one", () => {
    const { panel } = setup();
    open(panel, [DEFAULT, CHILD_BASIC]);
    const defaultRow = rowEl(panel, "modelPair:default");
    expect(defaultRow.textContent).toContain("Default model");
    expect(defaultRow.textContent).toContain("anthropic / claude-a");
    expect(defaultRow.textContent).not.toContain("anthropic / claude-a (");
    expect(rowEl(panel, "modelPair:childSession.basic").textContent).toContain(
      "anthropic / claude-a (high)",
    );
  });

  it("draws no text field for a pair", () => {
    const { panel } = setup();
    open(panel, [DEFAULT, SHELL_REVIEW, CHILD_BASIC]);
    for (const key of [
      "modelPair:default",
      "modelPair:shellReview",
      "modelPair:childSession.basic",
    ]) {
      expect(rowEl(panel, key).querySelector("input")).toBeNull();
    }
  });

  it("says what an empty pair means instead of showing blanks", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW]);
    const text = rowEl(panel, "modelPair:shellReview").textContent!;
    expect(text).toContain("Shell review uses the model of the session.");
    expect(text).not.toContain(" / ");
  });

  it("explains the pair in its own words and shows no command link", () => {
    const { panel } = setup();
    open(panel, [DEFAULT, SHELL_REVIEW, ROUTER, CHILD_BASIC, CHILD_PRO]);
    for (const view of [DEFAULT, SHELL_REVIEW, ROUTER, CHILD_BASIC, CHILD_PRO]) {
      const help = Array.from(rowEl(panel, view.key).querySelectorAll(".pi-settings-help"));
      expect(help.some((p) => (p.textContent ?? "").length > 30)).toBe(true);
      expect(rowEl(panel, view.key).textContent).not.toContain("command:");
    }
  });

  it("says when a change takes effect", () => {
    const { panel } = setup();
    open(panel, [DEFAULT, SHELL_REVIEW, CHILD_BASIC]);
    const defaultRow = rowEl(panel, "modelPair:default").textContent;
    expect(defaultRow).toContain("nothing to inherit from");
    expect(defaultRow).not.toContain("Applies to new sessions.");
    expect(rowEl(panel, "modelPair:shellReview").textContent).toContain(
      "Applies from the next operation.",
    );
    expect(rowEl(panel, "modelPair:childSession.basic").textContent).toContain("after /reload");
  });

  it("puts the default model pair in General, ahead of the rows left in it", () => {
    const { panel } = setup();
    open(panel, [DEFAULT, SHELL_REVIEW]);
    const keys = Array.from(
      panel.el.querySelectorAll<HTMLElement>('section[data-section="General"] .pi-settings-row'),
    ).map((e) => e.dataset.key);
    expect(keys).toEqual(["modelPair:default", "steeringMode"]);
  });

  it("puts the other pairs in the VS Code group of their keys, before the row they name", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW, ROUTER, CHILD_BASIC, CHILD_PRO]);
    const groups = Array.from(
      panel.el.querySelectorAll<HTMLElement>(
        'section[data-section="VS Code settings"] [data-group]',
      ),
    ).map((g) => ({
      name: g.dataset.group,
      keys: Array.from(g.querySelectorAll<HTMLElement>(".pi-settings-row")).map(
        (e) => e.dataset.key,
      ),
    }));
    expect(groups).toEqual([
      {
        name: "workspaceSandbox",
        keys: ["pi.workspaceSandbox.enabled", "modelPair:shellReview"],
      },
      {
        name: "taskflow",
        keys: ["pi.taskflow.enabled", "modelPair:taskflowRouter", "pi.taskflow.reminderMode"],
      },
      {
        name: "childSession",
        keys: [
          "pi.childSession.stopGraceSeconds",
          "modelPair:childSession.basic",
          "modelPair:childSession.pro",
          "pi.childSession.mcp.declaredChildren",
        ],
      },
    ]);
  });

  it("puts a pair at the end of its group when the row it names is not in the group", () => {
    const { panel } = setup();
    open(panel, [pair({ ...ROUTER, beforeKey: "pi.childSession.stopGraceSeconds" })]);
    const group = panel.el.querySelector<HTMLElement>(
      'section[data-section="VS Code settings"] [data-group="taskflow"]',
    )!;
    expect(
      Array.from(group.querySelectorAll<HTMLElement>(".pi-settings-row")).map((e) => e.dataset.key),
    ).toEqual(["pi.taskflow.enabled", "pi.taskflow.reminderMode", "modelPair:taskflowRouter"]);
  });

  it("still draws the VS Code section when every row of it is a pair", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW], { vscodeRows: [] });
    expect(
      panel.el.querySelector(
        'section[data-section="VS Code settings"] [data-key="modelPair:shellReview"]',
      ),
    ).not.toBeNull();
  });

  it("keeps the General section when the default pair is its only row", () => {
    const { panel } = setup();
    open(panel, [DEFAULT], { rows: [] });
    expect(
      panel.el.querySelector('section[data-section="General"] [data-key="modelPair:default"]'),
    ).not.toBeNull();
  });
});

describe("the model pair warnings", () => {
  it("says what a half set pair does, in the words the host gave", () => {
    const { panel } = setup();
    open(panel, [
      {
        ...ROUTER,
        model: undefined,
        partial: true,
        partialEffect: "The router ignores half a pair.",
      },
    ]);
    const text = rowEl(panel, "modelPair:taskflowRouter").textContent!;
    expect(text).toContain("The router ignores half a pair.");
    expect(
      rowEl(panel, "modelPair:taskflowRouter").querySelector(".pi-settings-note--warn"),
    ).not.toBeNull();
  });

  it("says nothing about a half set pair when the pair is whole", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).not.toContain(
      "Half set has an effect.",
    );
  });

  it("says the saved model is not usable with the current credentials", () => {
    const { panel } = setup();
    open(panel, [{ ...DEFAULT, usable: false }]);
    expect(rowEl(panel, "modelPair:default").textContent).toContain("current credentials");
  });

  it("says nothing about usability when the host does not know", () => {
    const { panel } = setup();
    open(panel, [
      { ...DEFAULT, usable: null },
      { ...ROUTER, usable: true },
    ]);
    expect(rowEl(panel, "modelPair:default").textContent).not.toContain("current credentials");
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).not.toContain(
      "current credentials",
    );
  });

  it("names the pair in use when only one key is overridden, and what an edit leaves alone", () => {
    const { panel } = setup();
    open(panel, [
      {
        ...ROUTER,
        provider: "ws-provider",
        model: "router-1",
        reflect: "workspace-override",
        workspaceOverrides: [
          { key: "pi.taskflow.routerProvider", layer: "workspace", value: "ws-provider" },
        ],
      },
    ]);
    const text = rowEl(panel, "modelPair:taskflowRouter").textContent!;
    expect(text).toContain("workspace provider (ws-provider)");
    expect(text).toContain("user settings model (router-1)");
    expect(text).toContain("does not change pi.taskflow.routerProvider");
  });

  it("uses the wording of a VS Code row when every key is overridden", () => {
    const { panel } = setup();
    open(panel, [
      {
        ...ROUTER,
        provider: "ws-provider",
        model: "ws-model",
        reflect: "workspace-override",
        workspaceOverrides: [
          { key: "pi.taskflow.routerProvider", layer: "workspace", value: "ws-provider" },
          { key: "pi.taskflow.routerModel", layer: "workspace", value: "ws-model" },
        ],
      },
    ]);
    const text = rowEl(panel, "modelPair:taskflowRouter").textContent!;
    expect(text).toContain("The workspace setting overrides this: ws-provider / ws-model.");
    expect(text).toContain("an edit is saved to your user settings");
    expect(text).not.toContain("user settings model");
  });

  it("says the trusted project layer decides the default pair, and that an edit goes to the global file", () => {
    const { panel } = setup();
    open(panel, [
      {
        ...DEFAULT,
        provider: "proj",
        model: "pm",
        projectOverrides: [
          { key: "defaultProvider", value: "proj" },
          { key: "defaultModel", value: "pm" },
        ],
      },
    ]);
    const text = rowEl(panel, "modelPair:default").textContent!;
    expect(text).toContain(PROJECT_PRECEDENCE);
    expect(text).toContain("defaultProvider");
    expect(text).toContain("proj");
    expect(text).toContain("defaultModel");
    expect(text).toContain("pm");
    expect(text).toContain("saved to the global settings file");
  });

  it("words the project note as a settings.json row does", () => {
    const { panel } = setup();
    open(panel, [{ ...DEFAULT, projectOverrides: [{ key: "defaultModel", value: "pm" }] }]);
    expect(rowEl(panel, "modelPair:default").textContent).toContain(
      `${PROJECT_PRECEDENCE} (defaultModel: pm). The field shows the global value. A change is saved to the global settings file.`,
    );
  });

  it("does not mark the global model as in use while the project decides the pair", () => {
    const { panel } = setup();
    const inUse = ALL_MODELS.rows[0]!;
    const pair = { ...DEFAULT, provider: inUse.provider, model: inUse.id };
    open(panel, [pair]);
    panel.receiveModels(ALL_MODELS);
    btn(rowEl(panel, "modelPair:default"), "Change")!.click();
    expect(rowEl(panel, "modelPair:default").textContent).toContain("in use");
    btn(rowEl(panel, "modelPair:default"), "Cancel")!.click();
    open(panel, [{ ...pair, projectOverrides: [{ key: "defaultModel", value: "pm" }] }]);
    btn(rowEl(panel, "modelPair:default"), "Change")!.click();
    expect(rowEl(panel, "modelPair:default").textContent).not.toContain("in use");
  });

  it("names only the project key that is set", () => {
    const { panel } = setup();
    open(panel, [
      {
        ...DEFAULT,
        model: "pm",
        projectOverrides: [{ key: "defaultModel", value: "pm" }],
      },
    ]);
    const text = rowEl(panel, "modelPair:default").textContent!;
    expect(text).toContain(PROJECT_PRECEDENCE);
    expect(text).toContain("defaultModel");
    expect(text).not.toContain("defaultProvider");
  });

  it("says nothing of the project layer when no project key is set", () => {
    const { panel } = setup();
    open(panel, [DEFAULT]);
    const text = rowEl(panel, "modelPair:default").textContent!;
    expect(text).not.toContain(PROJECT_PRECEDENCE);
    expect(text).not.toContain("global settings file");
  });

  it("says a read failure on the row", () => {
    const { panel } = setup();
    open(panel, [{ ...ROUTER, provider: undefined, model: undefined, readError: "boom" }]);
    const text = rowEl(panel, "modelPair:taskflowRouter").textContent!;
    expect(text).toContain("boom");
    expect(text).toContain("(unknown)");
  });
});

describe("a model pair the surface cannot edit", () => {
  const HELD = pair({
    id: "childSession.basic",
    keys: CHILD_BASIC.keys,
    editable: false,
    readOnlyReason: "remote-machine",
  });

  it("gives the row no Change or Clear, and says why", () => {
    const { panel } = setup();
    open(panel, [HELD]);
    const el = rowEl(panel, "modelPair:childSession.basic");
    expect(btn(el, "Change")).toBeUndefined();
    expect(btn(el, "Clear")).toBeUndefined();
    expect(el.textContent).toContain("remote window");
  });

  it("opens the first key in the VS Code settings when the host says so", () => {
    const { panel, posts } = setup();
    open(panel, [{ ...HELD, openInVscode: true }]);
    click(rowEl(panel, "modelPair:childSession.basic"), "Open setting");
    expect(posts).toEqual([
      { kind: "settings_open_vscode", key: "pi.childSession.model.basicProvider" },
    ]);
  });

  it("shows no Open setting button when the host gives none", () => {
    const { panel } = setup();
    open(panel, [HELD]);
    expect(btn(rowEl(panel, "modelPair:childSession.basic"), "Open setting")).toBeUndefined();
  });

  it("gives an editable row no Open setting button", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    expect(btn(rowEl(panel, "modelPair:taskflowRouter"), "Open setting")).toBeUndefined();
  });
});

describe("choosing a model for a pair without a thinking level", () => {
  it("shows no list until Change is pressed", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
  });

  it("lists the models of model_thinking_state, grouped by provider, when Change is pressed", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([
      "anthropic/claude-a",
      "anthropic/thinker",
      "local/plain-model",
      "openrouter/anthropic/claude-3.5-sonnet",
    ]);
    const groups = Array.from(
      rowEl(panel, "modelPair:taskflowRouter").querySelectorAll(".pi-settings-group"),
    ).map((g) => g.textContent);
    expect(groups).toEqual(["anthropic", "local", "openrouter"]);
    expect(posts).toEqual([]);
  });

  it("sends the pair as soon as a model is picked", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    modelEl(panel, "modelPair:taskflowRouter", "local/plain-model").click();
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "modelPair:taskflowRouter",
        request: { kind: "model-pair", verb: "set", provider: "local", modelId: "plain-model" },
      },
    ]);
  });

  it("sends the model id whole when it holds slashes", () => {
    const { panel, posts } = setup();
    open(panel, [DEFAULT]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:default"), "Change");
    modelEl(panel, "modelPair:default", "openrouter/anthropic/claude-3.5-sonnet").click();
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "modelPair:default",
        request: {
          kind: "model-pair",
          verb: "set",
          provider: "openrouter",
          modelId: "anthropic/claude-3.5-sonnet",
        },
      },
    ]);
  });

  it("cannot be picked again while the write is in flight", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    modelEl(panel, "modelPair:taskflowRouter", "anthropic/thinker").click();
    const el = rowEl(panel, "modelPair:taskflowRouter");
    expect(btn(el, "Change")!.disabled).toBe(true);
    expect(btn(el, "Clear")!.disabled).toBe(true);
    modelEl(panel, "modelPair:taskflowRouter", "anthropic/claude-a").click();
    expect(posts).toHaveLength(1);
  });

  it("closes the list when the result of the pair arrives, and shows the result", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    modelEl(panel, "modelPair:taskflowRouter", "anthropic/thinker").click();
    panel.receiveWriteResult("modelPair:taskflowRouter", OK("modelPair:taskflowRouter"));
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain("Saved.");
  });

  it("closes the list when the write failed too, and shows the failure", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    modelEl(panel, "modelPair:taskflowRouter", "anthropic/thinker").click();
    panel.receiveWriteResult("modelPair:taskflowRouter", {
      ok: false,
      key: "modelPair:taskflowRouter",
      reason: "unavailable",
      message: "That model is not available.",
      errors: [],
    });
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain(
      "That model is not available.",
    );
  });

  it("closes the list on Cancel without sending anything", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    click(rowEl(panel, "modelPair:taskflowRouter"), "Cancel");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("closes the list when the panel is closed, and opens it empty the next time", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    type(searchOf(panel, "modelPair:taskflowRouter"), "thinker");
    panel.close();
    open(panel, [ROUTER]);
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    expect(searchOf(panel, "modelPair:taskflowRouter").value).toBe("");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toHaveLength(4);
  });

  it("filters the list by what is typed", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    type(searchOf(panel, "modelPair:taskflowRouter"), "SONNET");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([
      "openrouter/anthropic/claude-3.5-sonnet",
    ]);
    type(searchOf(panel, "modelPair:taskflowRouter"), "zzz");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain("No matches");
  });

  it("opens one list at a time: Change on another pair closes the first", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW, ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:shellReview"), "Change");
    expect(modelNames(panel, "modelPair:shellReview")).toHaveLength(4);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    expect(modelNames(panel, "modelPair:shellReview")).toEqual([]);
    expect(modelNames(panel, "modelPair:taskflowRouter")).toHaveLength(4);
  });

  it("marks the model the pair holds in the list", () => {
    const { panel } = setup();
    open(panel, [DEFAULT]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:default"), "Change");
    expect(
      modelEl(panel, "modelPair:default", "anthropic/claude-a").classList.contains(
        "pi-settings-model--saved",
      ),
    ).toBe(true);
    expect(
      modelEl(panel, "modelPair:default", "anthropic/thinker").classList.contains(
        "pi-settings-model--saved",
      ),
    ).toBe(false);
  });
});

describe("clearing a model pair", () => {
  it("sends a clear for a pair that holds a value", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Clear");
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "modelPair:taskflowRouter",
        request: { kind: "model-pair", verb: "clear" },
      },
    ]);
  });

  it("cannot be pressed for a pair that holds nothing", () => {
    const { panel, posts } = setup();
    open(panel, [SHELL_REVIEW]);
    const clear = btn(rowEl(panel, "modelPair:shellReview"), "Clear")!;
    expect(clear.disabled).toBe(true);
    clear.click();
    expect(posts).toEqual([]);
  });

  it("can be pressed for a half set pair", () => {
    const { panel } = setup();
    open(panel, [{ ...ROUTER, model: undefined, partial: true }]);
    expect(btn(rowEl(panel, "modelPair:taskflowRouter"), "Clear")!.disabled).toBe(false);
  });

  it("cannot be pressed while the write for the row is in flight", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Clear");
    expect(btn(rowEl(panel, "modelPair:taskflowRouter"), "Clear")!.disabled).toBe(true);
    expect(btn(rowEl(panel, "modelPair:taskflowRouter"), "Change")!.disabled).toBe(true);
  });

  it("shows the result under the row", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Clear");
    panel.receiveWriteResult("modelPair:taskflowRouter", OK("modelPair:taskflowRouter"));
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain("Saved.");
  });
});

describe("choosing a model for a pair with a thinking level", () => {
  function chosen(panel: SettingsPanel, key: string, name: string) {
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, name).click();
  }

  it("sends nothing when a model is picked, and offers the thinking level and Save", () => {
    const { panel, posts } = setup();
    open(panel, [CHILD_BASIC]);
    chosen(panel, "modelPair:childSession.basic", "anthropic/thinker");
    expect(posts).toEqual([]);
    const key = "modelPair:childSession.basic";
    expect(thinkingSelect(panel, key)).not.toBeNull();
    expect(btn(rowEl(panel, key), "Save")).toBeDefined();
    expect(btn(rowEl(panel, key), "Cancel")).toBeDefined();
  });

  it("offers inherit and the levels of the picked model, and nothing else", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "local/plain-model");
    expect(options(thinkingSelect(panel, key)!)).toEqual(["inherit", "off"]);
  });

  it("starts at the saved level when the picked model supports it", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    expect(options(thinkingSelect(panel, key)!)).toEqual([
      "inherit",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(thinkingSelect(panel, key)!.value).toBe("high");
  });

  it("starts at inherit when the picked model does not support the saved level", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "local/plain-model");
    expect(thinkingSelect(panel, key)!.value).toBe("inherit");
  });

  it("starts at inherit when the pair holds no level", () => {
    const { panel } = setup();
    open(panel, [CHILD_PRO]);
    const key = "modelPair:childSession.pro";
    chosen(panel, key, "anthropic/thinker");
    expect(thinkingSelect(panel, key)!.value).toBe("inherit");
  });

  it("sends the pair with the level that is chosen when Save is pressed", () => {
    const { panel, posts } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    const select = thinkingSelect(panel, key)!;
    select.value = "low";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([]);
    click(rowEl(panel, key), "Save");
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key,
        request: {
          kind: "model-pair",
          verb: "set",
          provider: "anthropic",
          modelId: "thinker",
          thinking: "low",
        },
      },
    ]);
  });

  it("sends inherit as the level when it is left at inherit", () => {
    const { panel, posts } = setup();
    open(panel, [CHILD_PRO]);
    const key = "modelPair:childSession.pro";
    chosen(panel, key, "local/plain-model");
    click(rowEl(panel, key), "Save");
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key,
        request: {
          kind: "model-pair",
          verb: "set",
          provider: "local",
          modelId: "plain-model",
          thinking: "inherit",
        },
      },
    ]);
  });

  it("keeps the chosen level when the panel draws again", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    const select = thinkingSelect(panel, key)!;
    select.value = "minimal";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    open(panel, [CHILD_BASIC]);
    expect(thinkingSelect(panel, key)!.value).toBe("minimal");
  });

  it("drops the pick and the level on Cancel, and sends nothing", () => {
    const { panel, posts } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    click(rowEl(panel, key), "Cancel");
    expect(thinkingSelect(panel, key)).toBeNull();
    expect(modelNames(panel, key)).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("shows which model is picked", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    expect(
      modelEl(panel, key, "anthropic/thinker").classList.contains("pi-settings-model--selected"),
    ).toBe(true);
    expect(rowEl(panel, key).textContent).toContain("anthropic/thinker");
  });

  it("picks another model without leaving the list, and offers the levels of the new one", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    modelEl(panel, key, "local/plain-model").click();
    expect(options(thinkingSelect(panel, key)!)).toEqual(["inherit", "off"]);
    expect(
      modelEl(panel, key, "anthropic/thinker").classList.contains("pi-settings-model--selected"),
    ).toBe(false);
  });

  it("closes the list and the level when the result of the pair arrives", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    click(rowEl(panel, key), "Save");
    panel.receiveWriteResult(key, OK(key));
    expect(thinkingSelect(panel, key)).toBeNull();
    expect(modelNames(panel, key)).toEqual([]);
  });

  it("cannot be saved or re-picked while the write is in flight", () => {
    const { panel, posts } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    chosen(panel, key, "anthropic/thinker");
    click(rowEl(panel, key), "Save");
    expect(btn(rowEl(panel, key), "Save")!.disabled).toBe(true);
    expect(thinkingSelect(panel, key)!.disabled).toBe(true);
    btn(rowEl(panel, key), "Save")!.click();
    modelEl(panel, key, "local/plain-model").click();
    expect(posts).toHaveLength(1);
  });
});

describe("an open list while the panel and the model list refresh", () => {
  it("keeps the list, the search text and the pick when the panel state is sent again", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    type(searchOf(panel, key), "thinker");
    modelEl(panel, key, "anthropic/thinker").click();
    open(panel, [CHILD_BASIC]);
    expect(searchOf(panel, key).value).toBe("thinker");
    expect(modelNames(panel, key)).toEqual(["anthropic/thinker"]);
    expect(
      modelEl(panel, key, "anthropic/thinker").classList.contains("pi-settings-model--selected"),
    ).toBe(true);
  });

  it("keeps the list when another row is saved", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW, ROUTER]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:shellReview"), "Change");
    type(searchOf(panel, "modelPair:shellReview"), "local");
    click(rowEl(panel, "modelPair:taskflowRouter"), "Clear");
    panel.receiveWriteResult("modelPair:taskflowRouter", OK("modelPair:taskflowRouter"));
    open(panel, [SHELL_REVIEW, { ...ROUTER, provider: undefined, model: undefined }]);
    expect(modelNames(panel, "modelPair:shellReview")).toEqual(["local/plain-model"]);
    expect(searchOf(panel, "modelPair:shellReview").value).toBe("local");
  });

  it("keeps the list when a settings.json row is saved", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:shellReview"), "Change");
    panel.receiveWriteResult("steeringMode", OK("steeringMode"));
    expect(modelNames(panel, "modelPair:shellReview")).toHaveLength(4);
  });

  it("keeps the focus in the search field while typing", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:shellReview"), "Change");
    const search = searchOf(panel, "modelPair:shellReview");
    search.focus();
    type(search, "a");
    expect(document.activeElement).toBe(searchOf(panel, "modelPair:shellReview"));
  });

  it("drops the pick, and keeps the list open, when the model list no longer holds the picked model", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, "anthropic/thinker").click();
    panel.receiveModels(list([CLAUDE_A, PLAIN]));
    expect(modelNames(panel, key)).toEqual(["anthropic/claude-a", "local/plain-model"]);
    expect(thinkingSelect(panel, key)).toBeNull();
    expect(btn(rowEl(panel, key), "Save")).toBeUndefined();
  });

  it("does not bring the pick back when the model returns to a later list", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, "anthropic/thinker").click();
    panel.receiveModels(list([CLAUDE_A, PLAIN]));
    panel.receiveModels(ALL_MODELS);
    expect(modelNames(panel, key)).toContain("anthropic/thinker");
    expect(thinkingSelect(panel, key)).toBeNull();
    expect(
      modelEl(panel, key, "anthropic/thinker").classList.contains("pi-settings-model--selected"),
    ).toBe(false);
  });

  it("takes the level back to inherit when a new list no longer offers the chosen level", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, "anthropic/thinker").click();
    const select = thinkingSelect(panel, key)!;
    select.value = "high";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveModels(
      list([CLAUDE_A, model({ id: "thinker", levels: ["off", "minimal", "low"] }), PLAIN]),
    );
    expect(options(thinkingSelect(panel, key)!)).toEqual(["inherit", "off", "minimal", "low"]);
    expect(thinkingSelect(panel, key)!.value).toBe("inherit");
  });

  it("keeps the chosen level when a new list still offers it", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, "anthropic/thinker").click();
    const select = thinkingSelect(panel, key)!;
    select.value = "low";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    panel.receiveModels(
      list([CLAUDE_A, model({ id: "thinker", levels: ["off", "minimal", "low"] }), PLAIN]),
    );
    expect(thinkingSelect(panel, key)!.value).toBe("low");
  });

  it("keeps the pick when the model list is sent again with the picked model in it", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    const key = "modelPair:childSession.basic";
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, key), "Change");
    modelEl(panel, key, "anthropic/thinker").click();
    panel.receiveModels(ALL_MODELS);
    expect(thinkingSelect(panel, key)).not.toBeNull();
  });

  it("draws a list that arrives after Change was pressed", () => {
    const { panel } = setup();
    open(panel, [SHELL_REVIEW]);
    click(rowEl(panel, "modelPair:shellReview"), "Change");
    expect(modelNames(panel, "modelPair:shellReview")).toEqual([]);
    panel.receiveModels(ALL_MODELS);
    expect(modelNames(panel, "modelPair:shellReview")).toHaveLength(4);
  });

  it("does not show the panel when a list arrives for a hidden panel", () => {
    const { panel } = setup();
    panel.receiveModels(ALL_MODELS);
    expect(panel.el.style.display).toBe("none");
  });
});

describe("the state of the model list inside a pair", () => {
  it("says the models are loading until the list arrives, and still lets the pair be cleared", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain("Loading models...");
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Clear");
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: "modelPair:taskflowRouter",
        request: { kind: "model-pair", verb: "clear" },
      },
    ]);
  });

  it("shows the error that came when the list could not be read, and still lets the pair be cleared", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(null, "The model registry could not be read.");
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    const el = rowEl(panel, "modelPair:taskflowRouter");
    expect(el.textContent).toContain("The model registry could not be read.");
    expect(el.querySelector(".pi-settings-note--error")).not.toBeNull();
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    click(el, "Clear");
    expect(posts).toHaveLength(1);
  });

  it("says the list could not be read when no error text came", () => {
    const { panel } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(null);
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    expect(rowEl(panel, "modelPair:taskflowRouter").textContent).toContain(
      "Models could not be listed.",
    );
  });

  it("says no model is available when the list is empty, and still lets the pair be cleared", () => {
    const { panel, posts } = setup();
    open(panel, [ROUTER]);
    panel.receiveModels(list([]));
    click(rowEl(panel, "modelPair:taskflowRouter"), "Change");
    const el = rowEl(panel, "modelPair:taskflowRouter");
    expect(el.textContent).toContain(
      "No models are available. Log in to a provider first (/auth).",
    );
    expect(modelNames(panel, "modelPair:taskflowRouter")).toEqual([]);
    click(el, "Clear");
    expect(posts).toHaveLength(1);
  });

  it("does not offer Save for a thinking pair before a model is picked", () => {
    const { panel } = setup();
    open(panel, [CHILD_BASIC]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:childSession.basic"), "Change");
    expect(btn(rowEl(panel, "modelPair:childSession.basic"), "Save")).toBeUndefined();
  });
});

describe("the messages the pair rows may send", () => {
  it("never sends apply_model or a per-model thinking message", () => {
    const { panel, posts } = setup();
    open(panel, [DEFAULT, CHILD_BASIC]);
    panel.receiveModels(ALL_MODELS);
    click(rowEl(panel, "modelPair:default"), "Change");
    modelEl(panel, "modelPair:default", "anthropic/thinker").click();
    click(rowEl(panel, "modelPair:childSession.basic"), "Change");
    modelEl(panel, "modelPair:childSession.basic", "anthropic/thinker").click();
    click(rowEl(panel, "modelPair:childSession.basic"), "Save");
    expect(posts.map((m) => m.kind)).toEqual(["settings_write", "settings_write"]);
  });
});
