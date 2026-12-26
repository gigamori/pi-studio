// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { describeCheck } from "./settings-decision-models.ts";
import { SettingsPanel } from "./settings-panel.ts";
import type {
  DecisionModelsViewInfo,
  DecisionRoleViewInfo,
  HostBoundMsg,
  SettingsSnapshotInfo,
  SettingsWriteOutcomeInfo,
} from "./protocol.ts";

const ROLES = "pi.decisionModels.roles";
const SERVERS = "pi.decisionModels.servers";
const KEY = "decisionRole:shell-review";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new SettingsPanel({ postMsg: (m) => posts.push(m) });
  document.body.appendChild(panel.el);
  return { panel, posts };
}

function role(partial: Partial<DecisionRoleViewInfo> = {}): DecisionRoleViewInfo {
  return {
    id: "shell-review",
    key: KEY,
    label: "Shell review decider",
    description: "Answers the fixed questions Shell Review asks.",
    apis: ["typesafe-system-one"],
    measuredModel: "measured.gguf",
    measuredNote: "a text state",
    defined: true,
    problem: null,
    measuredMatch: null,
    editable: true,
    readOnlyReason: null,
    openInVscode: false,
    ...partial,
  };
}

const classifiers = [
  { provider: "local-decider", id: "measured.gguf", api: "typesafe-system-one" },
  { provider: "local-decider", id: "other.gguf", api: "typesafe-system-one" },
  { provider: "cloud", id: "openai-clf", api: "openai-classifier" },
];

function section(partial: Partial<DecisionModelsViewInfo> = {}): DecisionModelsViewInfo {
  return {
    roles: [role()],
    servers: [{ name: "local-decider", url: "http://127.0.0.1:8080", models: ["measured.gguf"] }],
    serversOpenInVscode: false,
    classifiers,
    problems: [],
    ...partial,
  };
}

function open(panel: SettingsPanel, decisionModels: DecisionModelsViewInfo | undefined) {
  const snapshot: SettingsSnapshotInfo = {
    rows: [],
    vscodeRows: [],
    modelPairs: [],
    ...(decisionModels ? { decisionModels } : {}),
    projectTrusted: true,
    loadErrors: [],
  };
  panel.receiveState(snapshot, true);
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

function modelNames(el: HTMLElement): string[] {
  return Array.from(el.querySelectorAll<HTMLElement>(".pi-settings-model")).map(
    (e) => e.dataset.model!,
  );
}

const OK: SettingsWriteOutcomeInfo = {
  ok: true,
  key: KEY,
  priorErrors: [],
  warnings: [],
};

describe("the Decision models section", () => {
  it("is drawn from the snapshot, before the VS Code settings section, and left out when the snapshot has none", () => {
    const { panel } = setup();
    open(panel, section());
    const titles = Array.from(panel.el.querySelectorAll("h3")).map((h) => h.textContent);
    expect(titles).toContain("Decision models");
    expect(panel.el.textContent).toContain("Shell review decider");
    open(panel, undefined);
    expect(Array.from(panel.el.querySelectorAll("h3")).map((h) => h.textContent)).not.toContain(
      "Decision models",
    );
  });

  it("shows a use that is not bound as (not bound), what it accepts, and when a change applies", () => {
    const { panel } = setup();
    open(panel, section());
    const text = rowEl(panel, KEY).textContent!;
    expect(text).toContain("(not bound)");
    expect(text).toContain("Accepts only models of the typesafe-system-one API.");
    expect(text).toContain("Applies from the next operation.");
    expect(btn(rowEl(panel, KEY), "Clear")?.disabled).toBe(true);
  });

  it("shows the bound model as provider / model and enables Clear", () => {
    const { panel } = setup();
    open(
      panel,
      section({
        roles: [role({ provider: "local-decider", model: "measured.gguf", measuredMatch: true })],
      }),
    );
    const row = rowEl(panel, KEY);
    expect(row.textContent).toContain("local-decider / measured.gguf");
    expect(btn(row, "Clear")?.disabled).toBe(false);
    expect(row.textContent).not.toContain("was measured with");
  });

  it("warns when the bound model is not the one the use was measured with", () => {
    const { panel } = setup();
    open(
      panel,
      section({
        roles: [role({ provider: "local-decider", model: "other.gguf", measuredMatch: false })],
      }),
    );
    const note = rowEl(panel, KEY).querySelector(".pi-settings-note--warn");
    expect(note?.textContent).toContain("measured with measured.gguf (a text state)");
    expect(note?.textContent).toContain("does not cover its answers");
  });

  it("warns about a bound model the registry does not give and one of an API the use does not accept", () => {
    const { panel } = setup();
    open(
      panel,
      section({
        roles: [role({ provider: "local-decider", model: "gone", problem: "unavailable" })],
      }),
    );
    expect(rowEl(panel, KEY).textContent).toContain("not one the current credentials give");
    open(
      panel,
      section({
        roles: [role({ provider: "cloud", model: "openai-clf", problem: "unsupported_api" })],
      }),
    );
    expect(rowEl(panel, KEY).textContent).toContain("does not accept (typesafe-system-one)");
  });

  it("says that no extension defines a stale use and cannot be changed to another model", () => {
    const { panel } = setup();
    open(
      panel,
      section({
        roles: [
          role({
            id: "stale",
            key: "decisionRole:stale",
            label: "stale",
            description: "",
            defined: false,
            provider: "p",
            model: "m",
          }),
        ],
      }),
    );
    const row = rowEl(panel, "decisionRole:stale");
    expect(row.textContent).toContain("No extension defines this use");
    expect(btn(row, "Change")?.disabled).toBe(true);
    expect(btn(row, "Clear")?.disabled).toBe(false);
  });
});

describe("Change and Clear of a use", () => {
  it("opens a list of the decision models of the APIs the use accepts, and nothing else", () => {
    const { panel } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    expect(modelNames(rowEl(panel, KEY))).toEqual([
      "local-decider/measured.gguf",
      "local-decider/other.gguf",
    ]);
  });

  it("lists every API for a use that accepts any", () => {
    const { panel } = setup();
    open(panel, section({ roles: [role({ apis: undefined })] }));
    click(rowEl(panel, KEY), "Change");
    expect(modelNames(rowEl(panel, KEY))).toHaveLength(3);
  });

  it("marks the model in use and the measured one", () => {
    const { panel } = setup();
    open(panel, section({ roles: [role({ provider: "local-decider", model: "other.gguf" })] }));
    click(rowEl(panel, KEY), "Change");
    const texts = Array.from(
      rowEl(panel, KEY).querySelectorAll<HTMLElement>(".pi-settings-model"),
    ).map((el) => el.textContent);
    expect(texts[0]).toContain("measured");
    expect(texts[1]).toContain("in use");
  });

  it("filters the list by what is typed", () => {
    const { panel } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    const input = rowEl(panel, KEY).querySelector<HTMLInputElement>("input[type=text]")!;
    input.value = "other";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(modelNames(rowEl(panel, KEY))).toEqual(["local-decider/other.gguf"]);
    const again = rowEl(panel, KEY).querySelector<HTMLInputElement>("input[type=text]")!;
    again.value = "zzz";
    again.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rowEl(panel, KEY).textContent).toContain("No matches");
  });

  it("sends one decision-role write for a pick, and closes the list when its result arrives", () => {
    const { panel, posts } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    rowEl(panel, KEY)
      .querySelector<HTMLElement>('.pi-settings-model[data-model="local-decider/other.gguf"]')!
      .click();
    expect(posts).toEqual([
      {
        kind: "settings_write",
        key: KEY,
        request: {
          kind: "decision-role",
          verb: "set",
          provider: "local-decider",
          modelId: "other.gguf",
        },
      },
    ]);
    panel.receiveWriteResult(KEY, OK);
    expect(rowEl(panel, KEY).querySelector(".pi-settings-pair-picker")).toBeNull();
    expect(rowEl(panel, KEY).textContent).toContain("Saved");
  });

  it("ignores a second pick while the first write is pending", () => {
    const { panel, posts } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    const pick = (name: string) =>
      rowEl(panel, KEY)
        .querySelector<HTMLElement>(`.pi-settings-model[data-model="${name}"]`)
        ?.click();
    pick("local-decider/other.gguf");
    pick("local-decider/measured.gguf");
    expect(posts).toHaveLength(1);
  });

  it("sends a clear for Clear", () => {
    const { panel, posts } = setup();
    open(panel, section({ roles: [role({ provider: "local-decider", model: "measured.gguf" })] }));
    click(rowEl(panel, KEY), "Clear");
    expect(posts).toEqual([
      { kind: "settings_write", key: KEY, request: { kind: "decision-role", verb: "clear" } },
    ]);
  });

  it("closes the list on Cancel without sending anything", () => {
    const { panel, posts } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    click(rowEl(panel, KEY), "Cancel");
    expect(rowEl(panel, KEY).querySelector(".pi-settings-pair-picker")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("keeps the list open across a refresh of the state, and closes it when the use is held back", () => {
    const { panel } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    open(panel, section());
    expect(rowEl(panel, KEY).querySelector(".pi-settings-pair-picker")).not.toBeNull();
    open(
      panel,
      section({
        roles: [role({ editable: false, readOnlyReason: "page-guard", openInVscode: false })],
      }),
    );
    expect(rowEl(panel, KEY).querySelector(".pi-settings-pair-picker")).toBeNull();
  });

  it("says when the models could not be listed, and when none is available", () => {
    const { panel } = setup();
    open(panel, section({ classifiers: null, classifiersError: "registry is down" }));
    click(rowEl(panel, KEY), "Change");
    expect(rowEl(panel, KEY).textContent).toContain("registry is down");
    open(panel, section({ classifiers: [] }));
    expect(rowEl(panel, KEY).textContent).toContain("No decision model is available");
    expect(rowEl(panel, KEY).textContent).toContain("typesafe-system-one API");
  });

  it("shows the failure of a write under the row", () => {
    const { panel } = setup();
    open(panel, section());
    click(rowEl(panel, KEY), "Change");
    panel.receiveWriteResult(KEY, {
      ok: false,
      key: KEY,
      reason: "unavailable",
      message: "local-decider/gone is not a decision model the current credentials give.",
      errors: [],
    });
    expect(rowEl(panel, KEY).querySelector(".pi-settings-note--error")?.textContent).toContain(
      "local-decider/gone",
    );
  });

  it("has no Change or Clear for a use the surface cannot edit, and says why", () => {
    const { panel } = setup();
    open(
      panel,
      section({
        roles: [role({ editable: false, readOnlyReason: "page-guard", openInVscode: false })],
      }),
    );
    const row = rowEl(panel, KEY);
    expect(btn(row, "Change")).toBeUndefined();
    expect(btn(row, "Clear")).toBeUndefined();
    expect(btn(row, "Open setting")).toBeUndefined();
    expect(row.textContent).toContain("a browser page cannot change it");
  });

  it("gives a face of VS Code an Open setting button for the roles setting when it cannot edit them", () => {
    const { panel, posts } = setup();
    open(
      panel,
      section({
        roles: [role({ editable: false, readOnlyReason: "remote-machine", openInVscode: true })],
      }),
    );
    click(rowEl(panel, KEY), "Open setting");
    expect(posts).toEqual([{ kind: "settings_open_vscode", key: ROLES }]);
  });
});

describe("the servers of the Decision models section", () => {
  it("lists each server with its URL and model ids, and no field to edit", () => {
    const { panel } = setup();
    open(panel, section());
    const row = rowEl(panel, SERVERS);
    expect(row.textContent).toContain("local-decider: http://127.0.0.1:8080 (measured.gguf)");
    expect(row.querySelector("input, select, textarea")).toBeNull();
  });

  it("says that no server is listed", () => {
    const { panel } = setup();
    open(panel, section({ servers: [] }));
    expect(rowEl(panel, SERVERS).textContent).toContain("No server is declared");
  });

  it("shows what the dropped entries of the settings were", () => {
    const { panel } = setup();
    open(panel, section({ problems: ['server "no-url" needs an http or https "url"; ignored.'] }));
    expect(panel.el.textContent).toContain('server "no-url" needs');
  });

  it("sends the name of the server for Check, and shows the answer", () => {
    const { panel, posts } = setup();
    open(panel, section());
    click(rowEl(panel, SERVERS), "Check");
    expect(posts).toEqual([{ kind: "decision_server_check", name: "local-decider" }]);
    expect(btn(rowEl(panel, SERVERS), "Checking...")?.disabled).toBe(true);
    panel.receiveServerCheck("local-decider", { kind: "decision", models: ["measured.gguf"] });
    expect(rowEl(panel, SERVERS).textContent).toContain(
      "The server answers and lists the decision models measured.gguf.",
    );
    expect(btn(rowEl(panel, SERVERS), "Check")?.disabled).toBe(false);
  });

  it("labels the origin of a server and offers Move to models.json only for a movable setting entry", () => {
    const { panel, posts } = setup();
    open(
      panel,
      section({
        servers: [
          {
            name: "file-decider",
            url: "http://127.0.0.1:9090",
            models: ["f"],
            origin: "models.json",
            movable: false,
          },
          {
            name: "local-decider",
            url: "http://127.0.0.1:8080",
            models: ["m"],
            origin: "setting",
            movable: true,
          },
        ],
      }),
    );
    const row = rowEl(panel, SERVERS);
    expect(row.textContent).toContain("file-decider: http://127.0.0.1:9090 (f) [models.json]");
    expect(row.textContent).toContain(
      "local-decider: http://127.0.0.1:8080 (m) [setting, deprecated]",
    );
    expect(row.querySelectorAll("button")).toHaveLength(2 + 1);
    click(row, "Move to models.json");
    expect(posts).toEqual([{ kind: "decision_server_move", name: "local-decider" }]);
  });

  it("does not send a second check while one is running", () => {
    const { panel, posts } = setup();
    open(panel, section());
    click(rowEl(panel, SERVERS), "Check");
    btn(rowEl(panel, SERVERS), "Checking...")?.click();
    expect(posts).toHaveLength(1);
  });

  it("gives a face of VS Code an Open setting button for the servers, and a page none", () => {
    const { panel, posts } = setup();
    open(panel, section({ serversOpenInVscode: true }));
    click(rowEl(panel, SERVERS), "Open setting");
    expect(posts).toEqual([{ kind: "settings_open_vscode", key: SERVERS }]);
    open(panel, section({ serversOpenInVscode: false }));
    expect(btn(rowEl(panel, SERVERS), "Open setting")).toBeUndefined();
  });

  it("forgets the answers when the panel is closed", () => {
    const { panel } = setup();
    open(panel, section());
    panel.receiveServerCheck("local-decider", { kind: "unreachable", detail: "x" });
    panel.close();
    open(panel, section());
    expect(rowEl(panel, SERVERS).textContent).not.toContain("did not answer");
  });
});

describe("describeCheck", () => {
  const server = { name: "s", url: "http://x", models: ["a", "b"] };

  it("is quiet when the server serves every model the setting lists", () => {
    expect(describeCheck(server, { kind: "decision", models: ["a", "b", "c"] })).toEqual([
      "info",
      "The server answers and lists the decision models a, b, c.",
    ]);
  });

  it("warns about a model of the setting the server does not serve", () => {
    const [tone, text] = describeCheck(server, { kind: "decision", models: ["a"] });
    expect(tone).toBe("warn");
    expect(text).toContain("The setting also lists b, which the server does not serve.");
  });

  it("describes a server with no decision model, an unreachable one and a name that is gone", () => {
    expect(describeCheck(server, { kind: "no_decision_model", models: ["chat"] })).toEqual([
      "warn",
      "The server answers but lists no decision model (models: chat).",
    ]);
    expect(describeCheck(server, { kind: "no_decision_model", models: [] })[1]).toBe(
      "The server answers but lists no decision model.",
    );
    expect(describeCheck(server, { kind: "unreachable", detail: "could not connect (x)" })).toEqual(
      ["error", "The server did not answer: could not connect (x)."],
    );
    expect(describeCheck(server, { kind: "unknown_server" })[0]).toBe("warn");
  });
});
