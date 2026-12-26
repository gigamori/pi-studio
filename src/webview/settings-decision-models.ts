/**
 * The "Decision models" section of the settings panel: the uses of a decision model (Shell Review's
 * decider is one), the decision servers, and a check or a move of a server.
 *
 * A use is one row that names a provider and a model. "Change" opens a searchable list of the
 * decision models the host's registry has (`DecisionModelsViewInfo.classifiers`), narrowed to the
 * APIs the use accepts, and a pick is sent as one `decision-role` write; "Clear" sends a clear. The
 * servers are shown with their origin and are not edited here: those declared in models.json are
 * edited there, and the deprecated entries of `pi.decisionModels.servers` (a list of objects) in the
 * VS Code settings. "Check" sends `decision_server_check` with the server's name (the host reads the
 * URL) and shows what the server answered. "Move to models.json", shown only for a setting entry and
 * only on a face of VS Code (`movable`), sends `decision_server_move` with the name.
 *
 * The open list and the checks are kept here, not in the DOM, so a redraw of the panel does not
 * close the list or drop an answer. What a write is doing (pending, its result) belongs to the
 * panel, which is reached through `deps`.
 */

import type {
  DecisionClassifierInfo,
  DecisionModelsViewInfo,
  DecisionRoleViewInfo,
  DecisionServerCheckInfo,
  DecisionServerInfo,
  HostBoundMsg,
  SettingsWriteRequestInfo,
} from "./protocol.ts";
import { modelSearchInput } from "./settings-model-list.ts";
import { NOTE_CLASS } from "./settings-format.ts";

export interface DecisionModelsSectionDeps {
  postMsg(msg: HostBoundMsg): void;
  /** Send a write of the row `key` through the panel, which tracks it as pending. */
  write(key: string, request: SettingsWriteRequestInfo): void;
  isPending(key: string): boolean;
  /** The notes the last write of `key` left (a local error, the result), ready to append. */
  notes(key: string): HTMLElement[];
  /** Draw the panel again. */
  rerender(): void;
}

/** The settings the section reads and writes; the panel's Open setting button is sent for them. */
const ROLES_SETTING = "pi.decisionModels.roles";
const SERVERS_SETTING = "pi.decisionModels.servers";

const READ_ONLY_TEXT = {
  experimental: "Experimental setting: changed only in the VS Code settings.",
  "unsupported-type": "Change it in the VS Code settings.",
  "remote-machine":
    "A machine-scoped setting in a remote window: the panel does not change it there. Change it in the VS Code settings.",
  "page-guard":
    "A guard setting: a browser page cannot change it. Change it in the VS Code settings.",
  "page-browser-access":
    "Browser Access setting: a browser page cannot change it. Change it in the VS Code settings.",
  "workspace-only":
    "Read only from the workspace's settings: change it in the workspace's .vscode/settings.json.",
} as const;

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

/** The list that is open under a use: at most one at a time. */
interface RolePicker {
  /** The use's row key (`decisionRole:shell-review`). */
  key: string;
  query: string;
}

type ServerCheck = "pending" | DecisionServerCheckInfo;

function classifierMatches(entry: DecisionClassifierInfo, query: string): boolean {
  const lower = query.toLowerCase();
  return lower === "" || `${entry.provider}/${entry.id} ${entry.api}`.toLowerCase().includes(lower);
}

function boundText(view: DecisionRoleViewInfo): string {
  return view.provider !== undefined && view.model !== undefined
    ? `${view.provider} / ${view.model}`
    : "(not bound)";
}

export class DecisionModelsSection {
  private picker: RolePicker | null = null;
  private readonly checks = new Map<string, ServerCheck>();

  constructor(private readonly deps: DecisionModelsSectionDeps) {}

  /** The answer to `decision_server_check`. */
  receiveCheck(name: string, result: DecisionServerCheckInfo): void {
    this.checks.set(name, result);
  }

  /** The result of the write of `key` arrived: its list is closed. */
  writeFinished(key: string): void {
    if (this.picker?.key === key) this.picker = null;
  }

  reset(): void {
    this.picker = null;
    this.checks.clear();
  }

  /** The section for `view`. A list that is open for a use that cannot be edited any more is closed. */
  render(view: DecisionModelsViewInfo): HTMLElement {
    const open = this.picker;
    if (open && !view.roles.some((role) => role.key === open.key && role.editable)) {
      this.picker = null;
    }
    const section = make("section", "pi-settings-section");
    section.dataset.section = "Decision models";
    section.appendChild(make("h3", "pi-settings-section-title", "Decision models"));
    section.appendChild(
      make(
        "p",
        "pi-settings-help",
        "A decision model answers fixed questions about something, such as whether a shell command can be undone. Each use below is bound to one model of a decision server. The changes are saved to your VS Code user settings.",
      ),
    );
    for (const problem of view.problems) {
      section.appendChild(make("p", NOTE_CLASS.warn, problem));
    }
    for (const role of view.roles) section.appendChild(this.renderRole(view, role));
    section.appendChild(this.renderServers(view));
    return section;
  }

  private renderRole(view: DecisionModelsViewInfo, role: DecisionRoleViewInfo): HTMLElement {
    const wrap = make("div", "pi-settings-row pi-settings-pair");
    wrap.dataset.key = role.key;
    const head = make("div", "pi-settings-row-head");
    head.appendChild(make("span", "pi-settings-label", role.label));
    wrap.appendChild(head);
    const line = make("div", "pi-settings-readonly");
    line.appendChild(make("span", "pi-settings-value", boundText(role)));
    wrap.appendChild(line);
    if (role.description !== "") wrap.appendChild(make("p", "pi-settings-help", role.description));
    if (role.apis !== undefined) {
      wrap.appendChild(
        make("p", "pi-settings-help", `Accepts only models of the ${role.apis.join(", ")} API.`),
      );
    }
    wrap.appendChild(make("p", "pi-settings-help", "Applies from the next operation."));
    for (const note of this.roleWarnings(role)) wrap.appendChild(make("p", NOTE_CLASS.warn, note));

    if (role.editable) {
      const busy = this.deps.isPending(role.key);
      const controls = make("div", "pi-settings-add");
      const change = make("button", "pi-auth-btn", "Change");
      change.type = "button";
      change.disabled = busy || !role.defined;
      change.addEventListener("click", () => {
        if (this.deps.isPending(role.key)) return;
        this.picker = { key: role.key, query: "" };
        this.deps.rerender();
      });
      const clear = make("button", "pi-auth-btn", "Clear");
      clear.type = "button";
      clear.disabled = busy || role.provider === undefined;
      clear.addEventListener("click", () => {
        if (this.deps.isPending(role.key)) return;
        this.deps.write(role.key, { kind: "decision-role", verb: "clear" });
      });
      controls.append(change, clear);
      wrap.appendChild(controls);
      if (this.picker?.key === role.key)
        wrap.appendChild(this.renderPicker(view, role, this.picker));
    } else {
      const reason = role.readOnlyReason;
      wrap.appendChild(
        make("p", "pi-settings-help", reason === null ? "Read-only." : READ_ONLY_TEXT[reason]),
      );
      if (role.openInVscode) wrap.appendChild(this.openButton(ROLES_SETTING));
    }
    for (const note of this.deps.notes(role.key)) wrap.appendChild(note);
    return wrap;
  }

  /** One line each: what is wrong with the use as it stands. */
  private roleWarnings(role: DecisionRoleViewInfo): string[] {
    const notes: string[] = [];
    if (!role.defined) {
      notes.push("No extension defines this use. Clear it, or it stays in your settings unused.");
    }
    if (role.problem === "unavailable") {
      notes.push(
        "The bound model is not one the current credentials give. Check that its server is declared in models.json (or listed under the servers below), that the model id is one of the server's, and run /reload after changing the servers.",
      );
    }
    if (role.problem === "unsupported_api") {
      notes.push(
        `The bound model uses an API this use does not accept (${role.apis?.join(", ") ?? "none"}), so the use cannot run.`,
      );
    }
    if (role.measuredMatch === false && role.measuredModel !== undefined) {
      const detail = role.measuredNote === undefined ? "" : ` (${role.measuredNote})`;
      notes.push(
        `This use was measured with ${role.measuredModel}${detail}. The model it is bound to is another one, so that measurement does not cover its answers.`,
      );
    }
    return notes;
  }

  private renderPicker(
    view: DecisionModelsViewInfo,
    role: DecisionRoleViewInfo,
    picker: RolePicker,
  ): HTMLElement {
    const box = make("div", "pi-settings-pair-picker");
    box.dataset.picker = role.key;
    const busy = this.deps.isPending(role.key);
    if (view.classifiers === null) {
      box.appendChild(
        make(
          "p",
          NOTE_CLASS.error,
          view.classifiersError ?? "The decision models could not be listed.",
        ),
      );
    } else {
      const candidates = view.classifiers.filter(
        (entry) => role.apis === undefined || role.apis.includes(entry.api),
      );
      if (candidates.length === 0) {
        box.appendChild(
          make(
            "p",
            "pi-settings-note",
            `No decision model is available${role.apis ? ` for the ${role.apis.join(", ")} API` : ""}. Declare a server in models.json as a classifier entry and run /reload.`,
          ),
        );
      } else {
        box.appendChild(
          modelSearchInput(picker.query, `role-search:${role.key}`, (value) => {
            picker.query = value;
            this.deps.rerender();
          }),
        );
        const list = make("div", "pi-settings-model-list");
        const shown = candidates.filter((entry) => classifierMatches(entry, picker.query));
        if (shown.length === 0) list.appendChild(make("p", "pi-settings-note", "No matches"));
        for (const entry of shown) list.appendChild(this.renderCandidate(role, entry, busy));
        box.appendChild(list);
      }
    }
    const cancel = make("button", "pi-auth-btn", "Cancel");
    cancel.type = "button";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => {
      if (this.deps.isPending(role.key)) return;
      this.picker = null;
      this.deps.rerender();
    });
    const actions = make("div", "pi-settings-add");
    actions.appendChild(cancel);
    box.appendChild(actions);
    return box;
  }

  private renderCandidate(
    role: DecisionRoleViewInfo,
    entry: DecisionClassifierInfo,
    busy: boolean,
  ): HTMLElement {
    const el = make("button", "pi-settings-model pi-settings-model--pick");
    el.type = "button";
    el.dataset.model = `${entry.provider}/${entry.id}`;
    el.disabled = busy;
    const head = make("div", "pi-settings-model-head");
    head.appendChild(make("span", "pi-settings-model-name", `${entry.provider} / ${entry.id}`));
    head.appendChild(make("span", "pi-settings-muted", entry.api));
    if (role.provider === entry.provider && role.model === entry.id) {
      el.classList.add("pi-settings-model--saved");
      head.appendChild(make("span", "pi-settings-muted", "in use"));
    }
    if (role.measuredModel === entry.id) {
      head.appendChild(make("span", "pi-settings-muted", "measured"));
    }
    el.appendChild(head);
    el.addEventListener("click", () => {
      if (this.deps.isPending(role.key)) return;
      this.deps.write(role.key, {
        kind: "decision-role",
        verb: "set",
        provider: entry.provider,
        modelId: entry.id,
      });
    });
    return el;
  }

  private renderServers(view: DecisionModelsViewInfo): HTMLElement {
    const wrap = make("div", "pi-settings-row");
    wrap.dataset.key = SERVERS_SETTING;
    const head = make("div", "pi-settings-row-head");
    head.appendChild(make("span", "pi-settings-label", "Decision servers"));
    wrap.appendChild(head);
    wrap.appendChild(
      make(
        "p",
        "pi-settings-help",
        'The decision servers declared in models.json (classifier entries, edited there) and the entries of pi.decisionModels.servers, which is deprecated: Move to models.json takes an entry over. Each shows the model ids it is registered with. Run /reload after a change. A server declared in models.json needs "apiKey": "local" when it has no key; a key stored with Set Key replaces it.',
      ),
    );
    if (view.servers.length === 0) {
      wrap.appendChild(
        make(
          "p",
          "pi-settings-note",
          "No server is declared, so no decision model is registered. Declare one in models.json as a classifier entry.",
        ),
      );
    }
    for (const server of view.servers) wrap.appendChild(this.renderServer(server));
    if (view.serversOpenInVscode) wrap.appendChild(this.openButton(SERVERS_SETTING));
    return wrap;
  }

  private renderServer(server: DecisionServerInfo): HTMLElement {
    const item = make("div", "pi-settings-server");
    item.dataset.server = server.name;
    const line = make("div", "pi-settings-readonly");
    const origin = server.origin === "models.json" ? "models.json" : "setting, deprecated";
    line.appendChild(
      make(
        "span",
        "pi-settings-value",
        `${server.name}: ${server.url} (${server.models.join(", ")}) [${origin}]`,
      ),
    );
    item.appendChild(line);
    const state = this.checks.get(server.name);
    const check = make("button", "pi-auth-btn", state === "pending" ? "Checking..." : "Check");
    check.type = "button";
    check.disabled = state === "pending";
    check.addEventListener("click", () => {
      if (this.checks.get(server.name) === "pending") return;
      this.checks.set(server.name, "pending");
      this.deps.postMsg({ kind: "decision_server_check", name: server.name });
      this.deps.rerender();
    });
    item.appendChild(check);
    if (server.movable === true) {
      const move = make("button", "pi-auth-btn", "Move to models.json");
      move.type = "button";
      move.addEventListener("click", () => {
        this.deps.postMsg({ kind: "decision_server_move", name: server.name });
      });
      item.appendChild(move);
    }
    if (state !== undefined && state !== "pending") {
      const [tone, text] = describeCheck(server, state);
      item.appendChild(make("p", NOTE_CLASS[tone], text));
    }
    return item;
  }

  private openButton(key: string): HTMLElement {
    const open = make("button", "pi-auth-btn", "Open setting");
    open.type = "button";
    open.addEventListener("click", () => this.deps.postMsg({ kind: "settings_open_vscode", key }));
    return open;
  }
}

/** What a check found, in the words the row shows, and the tone of the note. */
export function describeCheck(
  server: DecisionServerInfo,
  result: DecisionServerCheckInfo,
): ["info" | "warn" | "error", string] {
  switch (result.kind) {
    case "decision": {
      const missing = server.models.filter((id) => !result.models.includes(id));
      const served = `The server answers and lists the decision models ${result.models.join(", ")}.`;
      return missing.length === 0
        ? ["info", served]
        : [
            "warn",
            `${served} The setting also lists ${missing.join(", ")}, which the server does not serve.`,
          ];
    }
    case "no_decision_model":
      return [
        "warn",
        `The server answers but lists no decision model${result.models.length > 0 ? ` (models: ${result.models.join(", ")})` : ""}.`,
      ];
    case "unreachable":
      return ["error", `The server did not answer: ${result.detail}.`];
    case "unknown_server":
      return ["warn", "The setting no longer lists this server."];
  }
}
