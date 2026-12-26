/**
 * Settings panel (`/settings` overlay) - sibling of `tools-panel.ts` and `providers-panel.ts`.
 *
 * Shows the rows of the host's row table (`settings_state`) grouped by section and sends edits as
 * `settings_write`. The WebView never writes settings.json: every edit goes to the host, which
 * writes the global file and answers with a result (`settings_write_result`) followed by the state
 * read back from the files. A row is therefore always drawn from what the files hold, also after a
 * failed write.
 *
 * - The last section, "VS Code settings", draws `snapshot.vscodeRows`: the `pi.*` settings of VS
 *   Code, grouped by the second level of the key. They are not settings.json rows: an edit is sent
 *   with the full key (`pi.subagent.enabled`) and the host saves it to the VS Code user settings.
 *   A row shows the value in effect, a workspace value that overrides it, when a change takes
 *   effect, and, when the surface cannot edit it, the reason and no control. The host decides, per
 *   surface, which rows are editable (`editable`) and which get an "Open setting" button
 *   (`openInVscode`); this file follows those two flags and re-derives neither.
 * - A value a trusted workspace's `.pi/settings.json` decides is flagged on the row. The control
 *   then shows the global value, which is the one an edit changes.
 * - The "project settings are not read" note appears once for the whole panel.
 * - `settings_state.open` gates visibility: only an explicit open request shows the panel, a
 *   refresh after a write updates a panel that is already visible.
 * - An unfinished edit in a text, number or list field survives a refresh.
 * - The per-model thinking levels live in `ModelThinkingSection`.
 * - A model pair (`snapshot.modelPairs`: the default model, the shell review model, the router model
 *   and the three subagent levels) is one row that names a provider and a model (and a thinking
 *   level for a subagent level). It has no text field: "Change" opens a searchable list under the
 *   row, drawn from `model_thinking_state`, and a pick is sent as one `model-pair` write; "Clear"
 *   sends a clear. The open list (which pair, the search text, the picked model, the chosen level)
 *   is kept here, not in the DOM, so a redraw does not close it. It closes on Cancel, when the
 *   result of the pair's write arrives, and when the panel is closed. The default pair sits first in
 *   General and the others sit in their group of the VS Code settings section, where their first
 *   key was (`beforeKey`).
 * - The "Decision models" section (`snapshot.decisionModels`) lives in `DecisionModelsSection`:
 *   the uses of a decision model, each bound to a model with the same Change and Clear, and the
 *   servers with a Check button. It sits before the VS Code settings section.
 */

import type {
  DecisionServerCheckInfo,
  HostBoundMsg,
  ModelPairViewInfo,
  ModelThinkingListInfo,
  ModelThinkingRowInfo,
  SettingsReflectInfo,
  SettingsRowInfo,
  SettingsSnapshotInfo,
  SettingsWriteOutcomeInfo,
  SettingsWriteRequestInfo,
  VscodeReflectInfo,
  VscodeRowInfo,
} from "./protocol.ts";
import {
  modelGroupList,
  modelHead,
  modelListUnavailableNote,
  modelRowKey,
  modelSearchInput,
} from "./settings-model-list.ts";
import { DecisionModelsSection } from "./settings-decision-models.ts";
import { ModelThinkingSection } from "./settings-model-thinking.ts";
import {
  describeError,
  formatValue,
  NOTE_CLASS,
  PROJECT_NOT_READ,
  PROJECT_PRECEDENCE,
  settleSelects,
  writeResultNotes,
} from "./settings-format.ts";

export interface SettingsPanelDeps {
  postMsg(msg: HostBoundMsg): void;
}

const SECTION_ORDER = [
  "General",
  "Notices",
  "Network",
  "Images",
  "Privacy",
  "Tools & Extensions",
  "Compaction",
  "Retry",
  "Thinking budgets",
  "Models",
] as const;

const REFLECT_HINT: Record<SettingsReflectInfo, string> = {
  "next-request": "Applies from the next request.",
  "session-setter": "Applied to open sessions right away.",
  rebuild:
    "Takes effect in a tab after /reload there. Other open tabs keep the old value until they reload or are reopened.",
  "next-session": "Applies to new sessions.",
  "open-session-add":
    "Added tools are activated in open sessions right away; removed ones apply to new sessions.",
};

/** `/new`, a new tab and a fork take these from their source session (`ChatCore.newSession`). */
const INHERITED_ON_NEW_SESSION_HINT =
  "Applies to a session with nothing to inherit from, such as the first one. /new, a new tab and a fork keep the model and thinking level of the session they came from.";

const VSCODE_SECTION = "VS Code settings";

/** The group of the `pi.*` keys that have no second level (`pi.shellPath`). */
const VSCODE_TOP_GROUP = "General";

const VSCODE_SECTION_NOTE =
  "These are the pi.* settings of VS Code, not of settings.json. A change is saved to your VS Code user settings, never to a workspace.";

/** When a change of a VS Code setting takes effect; not the four values of a settings.json row. */
const VSCODE_REFLECT_HINT: Record<VscodeReflectInfo, string> = {
  "workspace-override": "Not applied: the workspace setting takes precedence.",
  "services-rebuild": "Takes effect after /reload (open tabs are rebuilt too).",
  "subagent-rebuild": "Takes effect in tabs created after /reload (open tabs are not affected).",
  "ui-config": "Applies right after it is saved.",
  "session-reload":
    "Takes effect after /reload in the tab where you run it; other open tabs keep the old value until they are reloaded.",
  "reload-only": "Takes effect after /reload (open tabs are not rebuilt).",
  "next-use": "Applies from the next operation.",
};

/** Why the surface this state is sent to cannot edit a VS Code setting. */
const VSCODE_READ_ONLY_TEXT: Record<NonNullable<VscodeRowInfo["readOnlyReason"]>, string> = {
  experimental: "Experimental setting: shown here, changed only in the VS Code settings.",
  "unsupported-type":
    "A list or mixed-type value, which the panel cannot edit yet. Change it in the VS Code settings.",
  "remote-machine":
    "A machine-scoped setting in a remote window: the panel does not change it there. Change it in the VS Code settings.",
  "page-guard":
    "A guard setting: a browser page cannot change it. Change it in the VS Code settings.",
  "page-browser-access":
    "Browser Access setting: a browser page cannot change it. Change it in the VS Code settings.",
  "workspace-only":
    "Read only from the workspace's settings: change it in the workspace's .vscode/settings.json.",
};

/** Shown on a built-in toggle when a `!` entry in the global `extensions` list may decide it. */
const GLOBAL_PATTERN_NOTE =
  "A ! pattern in the global extensions setting decides, or may decide, this built-in. Switching it here adds a + or - entry for it, which takes precedence over ! patterns.";

/** What each model pair is for, in the pair's own words (the manifest text has command links). */
const PAIR_HELP: Record<string, string> = {
  default:
    "Model a new session starts with. Provider and model are saved together to the global settings.json, and pi uses them only when both are set. Pick one of the models you can use now; Clear removes both.",
  shellReview:
    "Model that reviews shell commands (the bash and powershell tools) before they run. Provider and model are saved together to your VS Code user settings. Pick one of the models you can use now; Clear returns to the model of the session.",
  taskflowRouter:
    "Model the taskflow router agents use instead of the one their definition names. Provider and model are saved together to your VS Code user settings. Pick one of the models you can use now; Clear returns to the model of the definition.",
  "childSession.basic":
    "Model and thinking level of the basic level that subagents can use. Provider, model and level are saved together to your VS Code user settings. A level with no model is not offered to subagents.",
  "childSession.pro":
    "Model and thinking level of the pro level that subagents can use. Provider, model and level are saved together to your VS Code user settings. A level with no model is not offered to subagents.",
  "childSession.ultra":
    "Model and thinking level of the ultra level that subagents can use. Provider, model and level are saved together to your VS Code user settings. A level with no model is not offered to subagents.",
};

/** The thinking level that leaves the choice to the session; every model offers it. */
const INHERIT = "inherit";

const HELP: Record<string, string> = {
  defaultThinkingLevel:
    "Thinking level a new session starts with. While the key is unset pi uses medium. A level the model does not offer is clamped to the nearest one it does. A level saved for a model under Models wins for that model.",
  steeringMode:
    "How steering messages sent while the agent is working are delivered: one-at-a-time hands over one per turn, all hands over every queued message at once.",
  followUpMode:
    "How follow-up messages queued while the agent is working are delivered: one-at-a-time hands over one per turn, all hands over every queued message at once.",
  "compaction.enabled":
    "Compact the conversation automatically when the context is nearly full. The rows below tune when and how much.",
  "retry.enabled":
    "Retry a request automatically after a transient API error. The rows below tune the retries.",
  transport: "Preferred transport for providers that support more than one.",
  cacheWarming:
    "Keep provider prompt caches warm during runs, or between runs with idle. Global setting only.",
  httpIdleTimeoutMs: "HTTP header and body idle timeout in milliseconds. 0 disables it.",
  "images.blockImages":
    "Remove image blocks from the user messages and tool results sent as chat context to the model. Requests to an image model, such as the ones codemode makes, are not covered.",
  sessionShareDestination:
    "Where /share uploads the session. auto: a Radius artifact when you are logged in to Radius, otherwise a secret GitHub gist (needs the GitHub CLI, gh). gist and radius always use that one. Every share asks before anything is sent. Global setting only.",
  "images.autoResize":
    "Resize images to at most 2000 by 2000 pixels before sending them to a model.",
  shellCommandPrefix:
    "Prefix the bash tool puts before each command it runs. The powershell tool does not use it. Permission Gate and shell review (with the workspace sandbox's path check) judge the prefix together with the command. For the agent's bash tool they use the value the session took at start or at the last /reload; /bash uses the current value. The agent's write and edit tools can change this setting too, unless Protected Paths is on.",
  npmCommand:
    "Command and arguments used for npm package lookup and installation, one argument per line.",
  collapseChangelog:
    "When on, the notice about an updated extension package is one line (Updated <name> to v<version>.) with no Show button, instead of a notification that opens the new changelog entries. The pi CLI reads this setting too. Global setting only.",
  "markdown.showLinkUrls":
    "When on, a Markdown link in the chat shows its target in parentheses after the link text, unless the text already is the address. The target is plain text, not a link. The pi CLI reads this setting too. Saved to your global settings; a trusted project's own value wins.",
  defaultTools:
    "Tools enabled at startup. Plain names replace the defaults; +name adds a tool and -name removes one. +codemode activates the codemode tool, which is loaded only while the VS Code setting pi.codemode.enabled is on. An empty list is never written: Reset returns to the defaults.",
  "codemode.mode":
    "How the codemode tool presents tools while it is active. The tools scripts can call are listed in the codemode section of the system prompt, not in the tool's description. on keeps declared tools declared, adds a note on calling them from scripts to the description of those whose call resolves to a value, and lists only the tools that are not declared in that section; only also lists the active built-in and extension tools there with their declarations and stops declaring them to the model.",
  "codemode.inlineBudget":
    "Estimated tokens (characters / 4) the codemode section of the system prompt may spend on tool declarations. A tool that does not fit is listed by name, or only its namespace is listed, and scripts look up its API with api(). Default 0.",
  websocketConnectTimeoutMs:
    "How long to wait for a WebSocket connection to open, in milliseconds. Default 15000. 0 disables the timeout.",
  "compaction.reserveTokens":
    "Tokens kept free for the model's reply when pi decides to compact. Default 16384. A whole number.",
  "compaction.keepRecentTokens":
    "Recent conversation, in tokens, that compaction keeps as it is instead of summarizing. Default 20000. A whole number.",
  "branchSummary.reserveTokens":
    "Tokens reserved for the prompt and the reply when pi summarizes a branch you leave. Default 16384. A whole number.",
  "retry.maxRetries":
    "How many times pi retries a request that failed with a retryable error. Default 3. 0 never retries. Whether automatic retry is on at all is the Auto-retry switch above.",
  "retry.baseDelayMs":
    "Delay before the first retry, in milliseconds. It doubles on each further retry up to the maximum delay. Default 2000.",
  "retry.maxAgentDelayMs": "Longest delay between two retries, in milliseconds. Default 60000.",
  "retry.provider.timeoutMs":
    "Timeout of one provider request, in milliseconds, at least 1. Default: the HTTP idle timeout.",
  "retry.provider.maxRetries":
    "Retries the provider SDK does by itself. Default 0. Keep it 0 unless you need provider-level retries: they can delay pi from handling quota and usage-limit errors itself.",
  "retry.provider.maxRetryDelayMs":
    "Longest delay a provider may ask for before the request fails, in milliseconds. Default 60000. 0 removes the limit.",
  "thinkingBudgets.minimal":
    "Thinking tokens for the minimal level, for models that take a token budget. Default 1024.",
  "thinkingBudgets.low":
    "Thinking tokens for the low level, for models that take a token budget. Default 2048.",
  "thinkingBudgets.medium":
    "Thinking tokens for the medium level, for models that take a token budget. Default 8192.",
  "thinkingBudgets.high":
    "Thinking tokens for the high level, and for xhigh and max, for models that take a token budget. Default 16384.",
};

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The list that is open under a model pair row: at most one at a time. */
interface PairPicker {
  /** The pair's row key (`modelPair:shellReview`). */
  key: string;
  query: string;
  selected?: { provider: string; id: string };
  /** The level chosen for a pair that has one: `inherit` or a level of the picked model. */
  thinking: string;
}

function vscodeGroupOf(key: string): string {
  const levels = key.split(".");
  return levels.length > 2 ? (levels[1] ?? VSCODE_TOP_GROUP) : VSCODE_TOP_GROUP;
}

function layerName(layer: "workspace" | "workspaceFolder"): string {
  return layer === "workspaceFolder" ? "workspace folder" : "workspace";
}

function pairHasThinking(view: ModelPairViewInfo): boolean {
  return view.keys.thinking !== undefined;
}

/** The level a pick starts at: the pair's own level if the picked model supports it, else inherit. */
function initialThinking(view: ModelPairViewInfo, row: ModelThinkingRowInfo): string {
  return view.thinking !== undefined && row.levels.includes(view.thinking)
    ? view.thinking
    : INHERIT;
}

interface SavedUi {
  scrollTop: number;
  fieldKey: string | undefined;
  start: number | null;
  end: number | null;
}

export class SettingsPanel {
  readonly el: HTMLDivElement;
  private readonly models: ModelThinkingSection;
  private readonly decisions: DecisionModelsSection;
  private snapshot: SettingsSnapshotInfo | null = null;
  private loaded = false;
  private error: string | undefined;
  private readonly pending = new Set<string>();
  private readonly results = new Map<string, SettingsWriteOutcomeInfo>();
  private readonly localErrors = new Map<string, string>();
  private readonly drafts = new Map<string, string>();
  /** The value just sent for a row, shown until the state read back from the files arrives. */
  private readonly optimistic = new Map<string, unknown>();
  private body: HTMLElement | undefined;
  private picker: PairPicker | null = null;
  private modelList: ModelThinkingListInfo | null = null;
  private modelsLoaded = false;
  private modelsError: string | undefined;

  constructor(private readonly deps: SettingsPanelDeps) {
    this.el = make("div", "pi-auth-overlay");
    this.el.id = "sdk-settings-overlay";
    this.el.style.display = "none";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
    this.models = new ModelThinkingSection({ postMsg: deps.postMsg, showUntrustedNote: false });
    this.decisions = new DecisionModelsSection({
      postMsg: deps.postMsg,
      write: (key, request) => this.write(key, request),
      isPending: (key) => this.pending.has(key),
      notes: (key) => this.writeNotes(key),
      rerender: () => this.render(),
    });
  }

  private get visible(): boolean {
    return this.el.style.display !== "none";
  }

  /** Handle `settings_state`. Never shows the panel unless `open` is true. */
  receiveState(snapshot: SettingsSnapshotInfo | null, open: boolean, error?: string): void {
    if (!open && !this.visible) return;
    this.loaded = true;
    this.snapshot = snapshot;
    this.error = error;
    this.optimistic.clear();
    const view = this.picker ? this.pairView(this.picker.key) : undefined;
    if (this.picker && !view?.editable) this.picker = null;
    this.render();
    if (open) this.el.style.display = "flex";
  }

  /** Handle `settings_write_result`. */
  receiveWriteResult(key: string, outcome: SettingsWriteOutcomeInfo): void {
    this.pending.delete(key);
    this.results.set(key, outcome);
    this.dropDrafts(key);
    if (this.picker?.key === key) this.picker = null;
    this.decisions.writeFinished(key);
    if (outcome.ok) {
      this.localErrors.delete(key);
    } else {
      this.optimistic.delete(key);
    }
    if (this.visible) this.render();
  }

  /** Handle `model_thinking_state`. */
  receiveModels(list: ModelThinkingListInfo | null, error?: string): void {
    this.models.receive(list, error);
    this.modelsLoaded = true;
    this.modelList = list;
    this.modelsError = error;
    this.reconcilePicker();
    if (this.picker && this.visible) this.render();
  }

  /** Handle `decision_server_check_result`. */
  receiveServerCheck(name: string, result: DecisionServerCheckInfo): void {
    this.decisions.receiveCheck(name, result);
    if (this.visible) this.render();
  }

  /** Handle `model_thinking_result`. */
  receiveModelResult(provider: string, modelId: string, outcome: SettingsWriteOutcomeInfo): void {
    this.models.receiveResult(provider, modelId, outcome);
  }

  close(): void {
    this.el.style.display = "none";
    this.pending.clear();
    this.results.clear();
    this.localErrors.clear();
    this.drafts.clear();
    this.optimistic.clear();
    this.picker = null;
    this.decisions.reset();
    this.models.reset();
  }

  /** The notes the last write of `key` left: a local error, then the result of the write. */
  private writeNotes(key: string): HTMLElement[] {
    const notes: HTMLElement[] = [];
    const local = this.localErrors.get(key);
    if (local) notes.push(make("p", NOTE_CLASS.error, local));
    const result = this.results.get(key);
    if (result) {
      for (const note of writeResultNotes(result)) {
        notes.push(make("p", NOTE_CLASS[note.tone], note.text));
      }
    }
    return notes;
  }

  private pairView(key: string): ModelPairViewInfo | undefined {
    return this.snapshot?.modelPairs.find((pair) => pair.key === key);
  }

  /**
   * After a new model list: drop the pick when the model is gone from the list (the list stays open),
   * and take the level back to its start when the new list no longer offers the chosen one.
   */
  private reconcilePicker(): void {
    const picker = this.picker;
    if (!picker?.selected) return;
    const { provider, id } = picker.selected;
    const row = this.modelList?.rows.find((r) => r.provider === provider && r.id === id);
    if (!row) {
      picker.selected = undefined;
      picker.thinking = INHERIT;
      return;
    }
    if (picker.thinking !== INHERIT && !row.levels.includes(picker.thinking)) {
      picker.thinking = INHERIT;
    }
  }

  private openPicker(view: ModelPairViewInfo): void {
    if (this.pending.has(view.key)) return;
    this.picker = { key: view.key, query: "", thinking: INHERIT };
    this.render();
  }

  /** A pair with no level is written at once; one with a level waits for the level and Save. */
  private pickModel(view: ModelPairViewInfo, row: ModelThinkingRowInfo): void {
    const picker = this.picker;
    if (!picker || picker.key !== view.key || this.pending.has(view.key)) return;
    picker.selected = { provider: row.provider, id: row.id };
    if (!pairHasThinking(view)) {
      this.write(view.key, {
        kind: "model-pair",
        verb: "set",
        provider: row.provider,
        modelId: row.id,
      });
      return;
    }
    picker.thinking = initialThinking(view, row);
    this.render();
  }

  private savePick(view: ModelPairViewInfo): void {
    const picker = this.picker;
    if (!picker?.selected || picker.key !== view.key || this.pending.has(view.key)) return;
    this.write(view.key, {
      kind: "model-pair",
      verb: "set",
      provider: picker.selected.provider,
      modelId: picker.selected.id,
      thinking: picker.thinking,
    });
  }

  private dropDrafts(key: string): void {
    for (const draft of Array.from(this.drafts.keys())) {
      if (draft === key || draft.startsWith(`${key}:`)) this.drafts.delete(draft);
    }
  }

  private write(key: string, request: SettingsWriteRequestInfo): void {
    this.pending.add(key);
    this.results.delete(key);
    this.localErrors.delete(key);
    if (request.kind === "value") this.optimistic.set(key, request.value);
    if (request.kind === "reset") this.optimistic.set(key, undefined);
    if (request.kind === "toggle") this.optimistic.set(key, request.enabled);
    this.render();
    this.deps.postMsg({ kind: "settings_write", key, request });
  }

  private render(): void {
    const saved = this.captureUi();
    this.el.textContent = "";

    const panel = make("div", "pi-auth-panel pi-settings-panel");
    const header = make("div", "pi-auth-header");
    header.appendChild(make("span", "pi-auth-title", "Settings"));
    const actions = make("div", "pi-auth-actions");
    const reload = make("button", "pi-auth-btn", "Reload");
    reload.type = "button";
    reload.title = "Read settings.json again";
    reload.addEventListener("click", () => {
      this.results.clear();
      this.models.clearResults();
      this.deps.postMsg({ kind: "settings_open" });
    });
    const close = make("button", "pi-auth-close", "×");
    close.type = "button";
    close.addEventListener("click", () => this.close());
    actions.append(reload, close);
    header.appendChild(actions);
    panel.appendChild(header);

    const body = make("div", "pi-settings-body");
    this.body = body;
    body.appendChild(
      make(
        "p",
        "pi-settings-help",
        "Changes are written to the global settings.json, the file the pi CLI reads too.",
      ),
    );
    this.renderNotices(body);
    if (this.snapshot) {
      this.renderSections(body, this.snapshot);
    } else if (this.loaded && !this.error) {
      body.appendChild(make("p", "pi-settings-note", "Settings are not loaded yet."));
    }
    panel.appendChild(body);
    this.el.appendChild(panel);
    settleSelects(this.el);
    this.restoreUi(saved);
  }

  private renderNotices(body: HTMLElement): void {
    if (this.error) {
      body.appendChild(
        make(
          "p",
          "pi-settings-note pi-settings-note--error",
          `Settings could not be read: ${this.error}`,
        ),
      );
    }
    const snapshot = this.snapshot;
    if (!snapshot) return;
    if (snapshot.loadErrors.length > 0) {
      // Same rule as the per-model section: a project-layer failure is a warning (the global file
      // the panel writes was read), any other scope is an error. The box takes the worse tone of
      // its lines; each line keeps its own.
      const onlyProject = snapshot.loadErrors.every((error) => error.scope === "project");
      const box = make("div", NOTE_CLASS[onlyProject ? "warn" : "error"]);
      box.appendChild(
        make(
          "p",
          undefined,
          "A settings file could not be read completely. The values below may not match the files.",
        ),
      );
      for (const error of snapshot.loadErrors) {
        box.appendChild(
          make(
            "p",
            `pi-settings-load-error ${NOTE_CLASS[error.scope === "project" ? "warn" : "error"]}`,
            describeError(error),
          ),
        );
      }
      body.appendChild(box);
    }
    if (!snapshot.projectTrusted) {
      body.appendChild(make("p", "pi-settings-note", PROJECT_NOT_READ));
    }
  }

  private renderSections(body: HTMLElement, snapshot: SettingsSnapshotInfo): void {
    const bySection = new Map<string, SettingsRowInfo[]>();
    for (const row of snapshot.rows) {
      const list = bySection.get(row.section) ?? [];
      list.push(row);
      bySection.set(row.section, list);
    }
    const order: string[] = [...SECTION_ORDER];
    for (const name of bySection.keys()) if (!order.includes(name)) order.push(name);
    const settingsJsonPairs = snapshot.modelPairs.filter((pair) => pair.store === "settings-json");
    for (const name of order) {
      if (name === "Models") {
        body.appendChild(this.models.el);
        continue;
      }
      const rows = bySection.get(name) ?? [];
      const pairs = name === "General" ? settingsJsonPairs : [];
      if (rows.length === 0 && pairs.length === 0) continue;
      const section = make("section", "pi-settings-section");
      section.dataset.section = name;
      section.appendChild(make("h3", "pi-settings-section-title", name));
      for (const pair of pairs) section.appendChild(this.renderPairRow(pair));
      for (const row of rows) section.appendChild(this.renderRow(row));
      body.appendChild(section);
    }
    if (snapshot.decisionModels) body.appendChild(this.decisions.render(snapshot.decisionModels));
    this.renderVscodeSection(
      body,
      snapshot.vscodeRows,
      snapshot.modelPairs.filter((pair) => pair.store === "vscode"),
    );
  }

  private renderRow(row: SettingsRowInfo): HTMLElement {
    const wrap = make("div", "pi-settings-row");
    wrap.dataset.key = row.key;
    const head = make("div", "pi-settings-row-head");
    head.appendChild(make("span", "pi-settings-label", row.label));
    if (row.kind !== "builtin-toggle") {
      head.appendChild(
        make("span", `pi-settings-origin pi-settings-origin--${row.origin}`, row.origin),
      );
    }
    wrap.appendChild(head);

    const busy = this.pending.has(row.key);
    switch (row.kind) {
      case "enum":
        wrap.appendChild(this.enumControl(row, busy));
        break;
      case "number":
        wrap.appendChild(this.numberControl(row, busy));
        break;
      case "boolean":
        wrap.appendChild(this.booleanControl(row, busy));
        break;
      case "string":
        wrap.appendChild(this.textControl(row, busy, "text"));
        break;
      case "argv":
        wrap.appendChild(this.argvControl(row, busy));
        break;
      case "builtin-toggle":
        wrap.appendChild(this.toggleControl(row, busy));
        break;
      case "tool-list":
        this.renderToolList(wrap, row, busy);
        break;
      case "model-map":
        break;
    }
    this.renderNotes(wrap, row);
    return wrap;
  }

  private renderNotes(wrap: HTMLElement, row: SettingsRowInfo): void {
    const help = HELP[row.key];
    if (help) wrap.appendChild(make("p", "pi-settings-help", help));
    wrap.appendChild(
      make(
        "p",
        "pi-settings-help",
        row.key === "defaultThinkingLevel"
          ? INHERITED_ON_NEW_SESSION_HINT
          : REFLECT_HINT[row.reflect],
      ),
    );
    if (row.projectOverride) {
      wrap.appendChild(
        make(
          "p",
          "pi-settings-note pi-settings-note--warn",
          `${PROJECT_PRECEDENCE} (${formatValue(row.projectValue)}). The field shows the global value.`,
        ),
      );
    }
    if (row.globalPatternOverride) {
      wrap.appendChild(make("p", NOTE_CLASS.warn, GLOBAL_PATTERN_NOTE));
    }
    const local = this.localErrors.get(row.key);
    if (local) wrap.appendChild(make("p", NOTE_CLASS.error, local));
    const result = this.results.get(row.key);
    if (!result) return;
    for (const note of writeResultNotes(result)) {
      wrap.appendChild(make("p", NOTE_CLASS[note.tone], note.text));
    }
  }

  /**
   * The "VS Code settings" section: the rows grouped by the second level of the key
   * (`pi.subagent.enabled` is in `subagent`), in the order each group first appears and with the
   * rows of a group in the order they come. A key with no second level (`pi.shellPath`) goes to the
   * General group. A model pair goes to the group of its provider key, before the row its
   * `beforeKey` names (where its first key was), or after the last row when that is `null` or no row
   * of the group. The section is left out when the snapshot holds no VS Code row and no VS Code pair.
   */
  private renderVscodeSection(
    body: HTMLElement,
    rows: VscodeRowInfo[],
    pairs: ModelPairViewInfo[],
  ): void {
    if (rows.length === 0 && pairs.length === 0) return;
    const groups = new Map<string, { pairs: ModelPairViewInfo[]; rows: VscodeRowInfo[] }>();
    const groupOf = (name: string) => {
      const group = groups.get(name) ?? { pairs: [], rows: [] };
      groups.set(name, group);
      return group;
    };
    for (const row of rows) groupOf(vscodeGroupOf(row.key)).rows.push(row);
    for (const pair of pairs) groupOf(vscodeGroupOf(pair.keys.provider)).pairs.push(pair);
    const section = make("section", "pi-settings-section");
    section.dataset.section = VSCODE_SECTION;
    section.appendChild(make("h3", "pi-settings-section-title", VSCODE_SECTION));
    section.appendChild(make("p", "pi-settings-help", VSCODE_SECTION_NOTE));
    for (const [name, members] of groups) {
      const group = make("div", "pi-settings-keygroup");
      group.dataset.group = name;
      group.appendChild(make("h4", "pi-settings-keygroup-title", name));
      const placed = new Set<ModelPairViewInfo>();
      for (const row of members.rows) {
        for (const pair of members.pairs) {
          if (pair.beforeKey !== row.key) continue;
          group.appendChild(this.renderPairRow(pair));
          placed.add(pair);
        }
        group.appendChild(this.renderVscodeRow(row));
      }
      for (const pair of members.pairs) {
        if (!placed.has(pair)) group.appendChild(this.renderPairRow(pair));
      }
      section.appendChild(group);
    }
    body.appendChild(section);
  }

  private renderVscodeRow(row: VscodeRowInfo): HTMLElement {
    const wrap = make("div", "pi-settings-row");
    wrap.dataset.key = row.key;
    const head = make("div", "pi-settings-row-head");
    head.appendChild(make("span", "pi-settings-label", row.key));
    wrap.appendChild(head);

    const unread = row.readError !== undefined && row.value === undefined;
    if (row.editable && row.kind !== "unsupported") {
      wrap.appendChild(this.vscodeControl(row, unread));
    } else {
      const line = make("div", "pi-settings-readonly");
      line.appendChild(
        make("span", "pi-settings-value", unread ? "(unknown)" : formatValue(row.value)),
      );
      wrap.appendChild(line);
    }

    if (row.description !== "") wrap.appendChild(make("p", "pi-settings-help", row.description));
    if (row.default !== undefined) {
      wrap.appendChild(make("p", "pi-settings-help", `Default: ${formatValue(row.default)}`));
    }
    wrap.appendChild(make("p", "pi-settings-help", VSCODE_REFLECT_HINT[row.reflect]));
    const override = row.workspaceOverride;
    if (override) {
      const layer = override.layer === "workspaceFolder" ? "workspace folder" : "workspace";
      const edit = row.editable
        ? " The field shows the value in effect; an edit is saved to your user settings."
        : "";
      wrap.appendChild(
        make(
          "p",
          NOTE_CLASS.warn,
          `The ${layer} setting overrides this: ${formatValue(override.value)}.${edit}`,
        ),
      );
    }
    if (!row.editable) {
      const reason = row.readOnlyReason;
      wrap.appendChild(
        make(
          "p",
          "pi-settings-help",
          reason === null ? "Read-only." : VSCODE_READ_ONLY_TEXT[reason],
        ),
      );
      if (row.openInVscode) {
        const open = make("button", "pi-auth-btn", "Open setting");
        open.type = "button";
        open.addEventListener("click", () =>
          this.deps.postMsg({ kind: "settings_open_vscode", key: row.key }),
        );
        wrap.appendChild(open);
      }
    }
    if (row.readError !== undefined) {
      wrap.appendChild(
        make("p", NOTE_CLASS.error, `Could not read this setting from VS Code: ${row.readError}`),
      );
    }
    const local = this.localErrors.get(row.key);
    if (local) wrap.appendChild(make("p", NOTE_CLASS.error, local));
    const result = this.results.get(row.key);
    if (result) {
      for (const note of writeResultNotes(result)) {
        wrap.appendChild(make("p", NOTE_CLASS[note.tone], note.text));
      }
    }
    return wrap;
  }

  /**
   * A model pair as one row: the pair in effect, Change and Clear (or the reason it cannot be
   * edited here), what it means to leave it empty, when a change takes effect, the warnings, the
   * open list and the result of the last write.
   */
  private renderPairRow(view: ModelPairViewInfo): HTMLElement {
    const wrap = make("div", "pi-settings-row pi-settings-pair");
    wrap.dataset.key = view.key;
    const head = make("div", "pi-settings-row-head");
    head.appendChild(make("span", "pi-settings-label", view.label));
    wrap.appendChild(head);

    const busy = this.pending.has(view.key);
    const empty = view.provider === undefined && view.model === undefined;
    const unread = empty && view.readError !== undefined;
    const line = make("div", "pi-settings-readonly");
    line.appendChild(make("span", "pi-settings-value", this.pairValueText(view, empty, unread)));
    wrap.appendChild(line);
    if (empty && !unread) wrap.appendChild(make("p", "pi-settings-help", view.emptyMeaning));

    if (view.editable) {
      const controls = make("div", "pi-settings-add");
      const change = make("button", "pi-auth-btn", "Change");
      change.type = "button";
      change.disabled = busy;
      change.addEventListener("click", () => this.openPicker(view));
      const clear = make("button", "pi-auth-btn", "Clear");
      clear.type = "button";
      clear.disabled = busy || empty;
      clear.addEventListener("click", () => {
        if (this.pending.has(view.key)) return;
        this.write(view.key, { kind: "model-pair", verb: "clear" });
      });
      controls.append(change, clear);
      wrap.appendChild(controls);
    }

    const help = PAIR_HELP[view.id];
    if (help) wrap.appendChild(make("p", "pi-settings-help", help));
    const reflect =
      view.reflect === "next-session"
        ? INHERITED_ON_NEW_SESSION_HINT
        : VSCODE_REFLECT_HINT[view.reflect];
    wrap.appendChild(make("p", "pi-settings-help", reflect));
    for (const note of this.pairWarnings(view)) wrap.appendChild(make("p", NOTE_CLASS.warn, note));

    if (!view.editable) {
      const reason = view.readOnlyReason;
      wrap.appendChild(
        make(
          "p",
          "pi-settings-help",
          reason === null ? "Read-only." : VSCODE_READ_ONLY_TEXT[reason],
        ),
      );
      if (view.openInVscode) {
        const open = make("button", "pi-auth-btn", "Open setting");
        open.type = "button";
        open.addEventListener("click", () =>
          this.deps.postMsg({ kind: "settings_open_vscode", key: view.keys.provider }),
        );
        wrap.appendChild(open);
      }
    } else if (this.picker?.key === view.key) {
      wrap.appendChild(this.renderPairPicker(view, this.picker));
    }

    if (view.readError !== undefined) {
      wrap.appendChild(
        make("p", NOTE_CLASS.error, `Could not read this setting from VS Code: ${view.readError}`),
      );
    }
    const local = this.localErrors.get(view.key);
    if (local) wrap.appendChild(make("p", NOTE_CLASS.error, local));
    const result = this.results.get(view.key);
    if (result) {
      for (const note of writeResultNotes(result)) {
        wrap.appendChild(make("p", NOTE_CLASS[note.tone], note.text));
      }
    }
    return wrap;
  }

  private pairValueText(view: ModelPairViewInfo, empty: boolean, unread: boolean): string {
    if (unread) return "(unknown)";
    if (empty) return "(not set)";
    const text = `${view.provider ?? "(not set)"} / ${view.model ?? "(not set)"}`;
    return view.thinking !== undefined ? `${text} (${view.thinking})` : text;
  }

  /**
   * What is wrong with the pair as it stands, one line each: half set, a model the current
   * credentials cannot use, the trusted project layer over the default pair, and a workspace value
   * over some or all of the keys of a VS Code pair. Only the host knows the first two; the others are
   * the facts a settings.json row and a VS Code row state, said for the pair.
   */
  private pairWarnings(view: ModelPairViewInfo): string[] {
    const notes: string[] = [];
    if (view.partial) {
      notes.push(`Only one of provider and model is set. ${view.partialEffect}`);
    }
    if (view.usable === false) {
      notes.push("The saved model is not one the current credentials can use.");
    }
    if (view.projectOverrides.length > 0) {
      const held = view.projectOverrides
        .map((override) => `${override.key}: ${formatValue(override.value)}`)
        .join(", ");
      notes.push(
        `${PROJECT_PRECEDENCE} (${held}). The field shows the global value. A change is saved to the global settings file.`,
      );
    }
    const overrides = new Map(view.workspaceOverrides.map((o) => [o.key, o]));
    if (overrides.size === 0) return notes;
    const parts: { role: string; key: string; value: unknown }[] = [
      { role: "provider", key: view.keys.provider, value: view.provider },
      { role: "model", key: view.keys.model, value: view.model },
    ];
    if (view.keys.thinking !== undefined) {
      parts.push({ role: "thinking level", key: view.keys.thinking, value: view.thinking });
    }
    if (parts.every((part) => overrides.has(part.key))) {
      const layers = Array.from(new Set(view.workspaceOverrides.map((o) => layerName(o.layer))));
      const shown = parts.map((part) => formatValue(overrides.get(part.key)?.value));
      const value =
        shown.length > 2 ? `${shown[0]} / ${shown[1]} (${shown[2]})` : shown.join(" / ");
      notes.push(
        `The ${layers.join(" and ")} setting overrides this: ${value}. The row shows the value in effect; an edit is saved to your user settings.`,
      );
      return notes;
    }
    const inUse = parts.map((part) => {
      const override = overrides.get(part.key);
      const source = override ? layerName(override.layer) : "user settings";
      return `the ${source} ${part.role} (${formatValue(override ? override.value : part.value)})`;
    });
    const held = parts.filter((part) => overrides.has(part.key)).map((part) => part.key);
    notes.push(
      `The pair in use is ${inUse.join(" and ")}. An edit here is saved to your user settings and does not change ${held.join(", ")}.`,
    );
    return notes;
  }

  /**
   * The list under a pair row. Before the list arrives, when it could not be read and when it is
   * empty it says so in the words of the per-model section; Clear stays on the row either way.
   */
  private renderPairPicker(view: ModelPairViewInfo, picker: PairPicker): HTMLElement {
    const box = make("div", "pi-settings-pair-picker");
    box.dataset.picker = view.key;
    const busy = this.pending.has(view.key);
    const list = this.modelList;
    const unavailable = modelListUnavailableNote(this.modelsLoaded, list, this.modelsError);
    if (unavailable || !list) {
      if (unavailable) box.appendChild(unavailable);
    } else {
      box.appendChild(
        modelSearchInput(picker.query, `pair-search:${view.key}`, (value) => {
          picker.query = value;
          this.render();
        }),
      );
      box.appendChild(
        modelGroupList(list, picker.query, (row) => this.renderPairModel(view, picker, row, busy)),
      );
    }

    const picked = picker.selected;
    const row =
      picked && list
        ? list.rows.find((r) => r.provider === picked.provider && r.id === picked.id)
        : undefined;
    const withLevel = pairHasThinking(view) && row !== undefined;
    if (withLevel && row) {
      box.appendChild(
        make("p", "pi-settings-help", `Selected: ${modelRowKey(row.provider, row.id)}`),
      );
      box.appendChild(this.renderPairLevel(view, picker, row, busy));
    }
    const actions = make("div", "pi-settings-add");
    if (withLevel) {
      const save = make("button", "pi-auth-btn pi-auth-btn--primary", "Save");
      save.type = "button";
      save.disabled = busy;
      save.addEventListener("click", () => this.savePick(view));
      actions.appendChild(save);
    }
    const cancel = make("button", "pi-auth-btn", "Cancel");
    cancel.type = "button";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => {
      if (this.pending.has(view.key)) return;
      this.picker = null;
      this.render();
    });
    actions.appendChild(cancel);
    box.appendChild(actions);
    return box;
  }

  private renderPairModel(
    view: ModelPairViewInfo,
    picker: PairPicker,
    row: ModelThinkingRowInfo,
    busy: boolean,
  ): HTMLElement {
    const el = make("button", "pi-settings-model pi-settings-model--pick");
    el.type = "button";
    el.dataset.model = modelRowKey(row.provider, row.id);
    el.disabled = busy;
    const selected = picker.selected;
    if (selected && selected.provider === row.provider && selected.id === row.id) {
      el.classList.add("pi-settings-model--selected");
    }
    const head = modelHead(row);
    if (view.provider === row.provider && view.model === row.id) {
      el.classList.add("pi-settings-model--saved");
      if (view.projectOverrides.length === 0) {
        head.appendChild(make("span", "pi-settings-muted", "in use"));
      }
    }
    el.appendChild(head);
    el.addEventListener("click", () => this.pickModel(view, row));
    return el;
  }

  private renderPairLevel(
    view: ModelPairViewInfo,
    picker: PairPicker,
    row: ModelThinkingRowInfo,
    busy: boolean,
  ): HTMLElement {
    const controls = make("div", "pi-settings-model-controls");
    controls.appendChild(make("span", "pi-settings-muted", "Thinking level"));
    const select = make("select", "pi-auth-input pi-settings-select");
    select.dataset.fieldKey = `pair-thinking:${view.key}`;
    const levels = [INHERIT, ...row.levels.filter((level) => level !== INHERIT)];
    for (const level of levels) {
      const option = make("option", undefined, level);
      option.value = level;
      select.appendChild(option);
    }
    const index = levels.indexOf(picker.thinking);
    select.selectedIndex = index;
    select.dataset.selectedIndex = String(index);
    select.disabled = busy;
    select.addEventListener("change", () => {
      picker.thinking = select.value;
    });
    controls.appendChild(select);
    return controls;
  }

  /**
   * The edit control of an editable VS Code row and a Reset to default button. The field shows the
   * value in effect, which a workspace value may have set; the host cannot tell this file whether
   * the user settings hold a value, so Reset is always on (it removes that value, if any).
   */
  private vscodeControl(row: VscodeRowInfo, unread: boolean): HTMLElement {
    const busy = this.pending.has(row.key);
    const current = this.optimistic.has(row.key) ? this.optimistic.get(row.key) : row.value;
    const placeholder = unread ? "(unknown)" : "(not set)";
    let control: HTMLElement;
    switch (row.kind) {
      case "boolean": {
        const label = make("label", "pi-settings-check");
        const box = make("input");
        box.type = "checkbox";
        box.dataset.fieldKey = row.key;
        box.checked = current === true;
        box.indeterminate = current === undefined;
        box.disabled = busy;
        box.addEventListener("change", () =>
          this.write(row.key, { kind: "value", value: box.checked }),
        );
        const unset = unread ? "(unknown)" : "(default)";
        label.append(box, make("span", undefined, current === undefined ? unset : ""));
        control = label;
        break;
      }
      case "enum": {
        const select = make("select", "pi-auth-input pi-settings-select");
        select.dataset.fieldKey = row.key;
        const options = row.options ?? [];
        for (const value of options) {
          const option = make("option", undefined, value);
          option.value = value;
          select.appendChild(option);
        }
        const index = typeof current === "string" ? options.indexOf(current) : -1;
        select.selectedIndex = index;
        select.dataset.selectedIndex = String(index);
        select.disabled = busy;
        select.addEventListener("change", () =>
          this.write(row.key, { kind: "value", value: select.value }),
        );
        control = select;
        break;
      }
      case "number": {
        const input = make("input", "pi-auth-input pi-settings-input");
        input.type = "number";
        input.step = row.integer ? "1" : "any";
        if (row.minimum !== undefined) input.min = String(row.minimum);
        input.dataset.fieldKey = row.key;
        input.value =
          this.drafts.get(row.key) ??
          (current === undefined || current === null ? "" : String(current));
        input.placeholder = placeholder;
        input.disabled = busy;
        input.addEventListener("input", () => this.drafts.set(row.key, input.value));
        input.addEventListener("change", () => {
          const parsed = input.value.trim() === "" ? Number.NaN : Number(input.value);
          if (!Number.isFinite(parsed)) {
            this.localErrors.set(
              row.key,
              "Enter a number. To remove the value, use Reset to default.",
            );
            this.render();
            return;
          }
          this.write(row.key, { kind: "value", value: parsed });
        });
        control = input;
        break;
      }
      case "string": {
        const input = make("input", "pi-auth-input pi-settings-input");
        input.type = "text";
        input.dataset.fieldKey = row.key;
        input.value =
          this.drafts.get(row.key) ??
          (current === undefined || current === null ? "" : String(current));
        input.placeholder = placeholder;
        input.disabled = busy;
        input.addEventListener("input", () => this.drafts.set(row.key, input.value));
        input.addEventListener("change", () =>
          this.write(row.key, { kind: "value", value: input.value }),
        );
        control = input;
        break;
      }
      case "unsupported":
        return make("span", "pi-settings-value", formatValue(row.value));
    }
    const form = make("div", "pi-settings-add");
    form.appendChild(control);
    const reset = make("button", "pi-auth-btn", "Reset to default");
    reset.type = "button";
    reset.dataset.resetFor = row.key;
    reset.disabled = busy;
    reset.addEventListener("click", () => {
      this.drafts.delete(row.key);
      this.write(row.key, { kind: "reset" });
    });
    form.appendChild(reset);
    return form;
  }

  /** The value an edit changes: the global one when the workspace overrides the row. */
  private editValue(row: SettingsRowInfo): unknown {
    if (this.optimistic.has(row.key)) return this.optimistic.get(row.key);
    return row.projectOverride ? row.globalValue : row.value;
  }

  private enumControl(row: SettingsRowInfo, busy: boolean): HTMLElement {
    const select = make("select", "pi-auth-input pi-settings-select");
    select.dataset.fieldKey = row.key;
    const options = row.options ?? [];
    for (const value of options) {
      const option = make("option", undefined, value);
      option.value = value;
      select.appendChild(option);
    }
    const current = this.editValue(row);
    const currentIndex = typeof current === "string" ? options.indexOf(current) : -1;
    select.selectedIndex = currentIndex;
    select.dataset.selectedIndex = String(currentIndex);
    select.disabled = busy;
    select.addEventListener("change", () =>
      this.write(row.key, { kind: "value", value: select.value }),
    );
    return select;
  }

  private booleanControl(row: SettingsRowInfo, busy: boolean): HTMLElement {
    const label = make("label", "pi-settings-check");
    const box = make("input");
    box.type = "checkbox";
    box.dataset.fieldKey = row.key;
    const current = this.editValue(row);
    box.checked = current === true;
    box.indeterminate = current === undefined;
    box.disabled = busy;
    box.addEventListener("change", () =>
      this.write(row.key, { kind: "value", value: box.checked }),
    );
    label.append(box, make("span", undefined, current === undefined ? "(default)" : ""));
    return label;
  }

  private toggleControl(row: SettingsRowInfo, busy: boolean): HTMLElement {
    const label = make("label", "pi-settings-check");
    const box = make("input");
    box.type = "checkbox";
    box.dataset.fieldKey = row.key;
    const enabled = this.optimistic.has(row.key) ? this.optimistic.get(row.key) : row.enabled;
    box.checked = enabled === true;
    box.disabled = busy;
    box.addEventListener("change", () =>
      this.write(row.key, { kind: "toggle", enabled: box.checked }),
    );
    label.append(
      box,
      make("span", undefined, `Enabled (${row.toolName ?? row.builtinName ?? row.key})`),
    );
    return label;
  }

  /**
   * A number field and a Reset button. The panel refuses an empty field, so Reset is the way back
   * to pi's default: it removes the key from the global settings.json. It is off while that file
   * holds no value for the key.
   */
  private numberControl(row: SettingsRowInfo, busy: boolean): HTMLElement {
    const form = make("div", "pi-settings-add");
    form.appendChild(this.textControl(row, busy, "number"));
    const reset = make("button", "pi-auth-btn", "Reset to default");
    reset.type = "button";
    reset.dataset.resetFor = row.key;
    reset.disabled = busy || row.globalValue === undefined;
    reset.addEventListener("click", () => {
      this.drafts.delete(row.key);
      this.write(row.key, { kind: "reset" });
    });
    form.appendChild(reset);
    return form;
  }

  private textControl(row: SettingsRowInfo, busy: boolean, type: "text" | "number"): HTMLElement {
    const input = make("input", "pi-auth-input pi-settings-input");
    input.type = type;
    if (type === "number") {
      input.min = "0";
      input.step = "1";
    }
    input.dataset.fieldKey = row.key;
    const current = this.editValue(row);
    input.value =
      this.drafts.get(row.key) ??
      (current === undefined || current === null ? "" : String(current));
    input.placeholder = "(not set)";
    input.disabled = busy;
    input.addEventListener("input", () => this.drafts.set(row.key, input.value));
    input.addEventListener("change", () => {
      if (type === "number") {
        const parsed = input.value.trim() === "" ? Number.NaN : Number(input.value);
        if (!Number.isFinite(parsed) || parsed < 0) {
          this.localErrors.set(row.key, "Enter a number that is 0 or more.");
          this.render();
          return;
        }
        this.write(row.key, { kind: "value", value: parsed });
        return;
      }
      this.write(row.key, { kind: "value", value: input.value });
    });
    return input;
  }

  private argvControl(row: SettingsRowInfo, busy: boolean): HTMLElement {
    const area = make("textarea", "pi-auth-input pi-settings-input");
    area.rows = 2;
    area.dataset.fieldKey = row.key;
    const current = this.editValue(row);
    area.value =
      this.drafts.get(row.key) ?? (Array.isArray(current) ? current.map(String).join("\n") : "");
    area.placeholder = "(not set)";
    area.disabled = busy;
    area.addEventListener("input", () => this.drafts.set(row.key, area.value));
    area.addEventListener("change", () => {
      const parts = area.value.split(/\r?\n/).filter((line) => line.trim() !== "");
      this.write(row.key, { kind: "value", value: parts });
    });
    return area;
  }

  private renderToolList(wrap: HTMLElement, row: SettingsRowInfo, busy: boolean): void {
    wrap.appendChild(make("p", "pi-settings-value", `In effect: ${formatValue(row.value)}`));
    const entries = Array.isArray(row.globalValue)
      ? (row.globalValue as unknown[]).map(String)
      : [];
    const chips = make("div", "pi-settings-chips");
    chips.dataset.listFor = row.key;
    if (entries.length === 0) {
      chips.appendChild(make("span", "pi-settings-muted", "Global list: (not set)"));
    }
    for (const entry of entries) {
      const chip = make("span", "pi-settings-chip");
      chip.dataset.entry = entry;
      chip.appendChild(make("span", undefined, entry));
      const remove = make("button", "pi-auth-close", "×");
      remove.type = "button";
      remove.title = `Remove ${entry}`;
      remove.disabled = busy;
      remove.addEventListener("click", () =>
        this.write(row.key, { kind: "tool-list", edit: { op: "remove", entry } }),
      );
      chip.appendChild(remove);
      chips.appendChild(chip);
    }
    wrap.appendChild(chips);

    const addKey = `${row.key}:add`;
    const form = make("div", "pi-settings-add");
    const input = make("input", "pi-auth-input pi-settings-input");
    input.type = "text";
    input.placeholder = "+tool_search, +codemode, -bash, read ...";
    input.dataset.fieldKey = addKey;
    input.value = this.drafts.get(addKey) ?? "";
    input.disabled = busy;
    input.addEventListener("input", () => this.drafts.set(addKey, input.value));
    const add = make("button", "pi-auth-btn pi-auth-btn--primary", "Add");
    add.type = "button";
    add.disabled = busy;
    const submit = (): void => {
      const entry = input.value.trim();
      if (entry === "") return;
      this.drafts.delete(addKey);
      this.write(row.key, { kind: "tool-list", edit: { op: "add", entry } });
    };
    add.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    const reset = make("button", "pi-auth-btn", "Reset to default");
    reset.type = "button";
    reset.disabled = busy || row.globalValue === undefined;
    reset.addEventListener("click", () =>
      this.write(row.key, { kind: "tool-list", edit: { op: "reset" } }),
    );
    form.append(input, add, reset);
    wrap.appendChild(form);
  }

  private captureUi(): SavedUi | undefined {
    const body = this.body;
    if (!body) return undefined;
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && this.el.contains(active);
    const input =
      active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
        ? active
        : undefined;
    return {
      scrollTop: body.scrollTop,
      fieldKey: inside ? (active as HTMLElement).dataset.fieldKey : undefined,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
    };
  }

  private restoreUi(saved: SavedUi | undefined): void {
    if (!saved || !this.body) return;
    this.body.scrollTop = saved.scrollTop;
    if (!saved.fieldKey) return;
    const target = Array.from(this.el.querySelectorAll<HTMLElement>("[data-field-key]")).find(
      (node) => node.dataset.fieldKey === saved.fieldKey,
    );
    if (!target || (target as HTMLInputElement).disabled) return;
    target.focus();
    if (
      (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
      saved.start !== null &&
      saved.end !== null &&
      target.type !== "number" &&
      target.type !== "checkbox"
    ) {
      target.setSelectionRange(saved.start, saved.end);
    }
  }
}
