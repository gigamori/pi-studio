// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ProvidersPanel } from "./providers-panel.ts";
import type {
  HostBoundMsg,
  ModelsDevModelRow,
  ModelsDevModelsPlanInfo,
  ModelsDevUpstreamInfo,
  ProviderEntryInfo,
  ViewBoundMsg,
} from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new ProvidersPanel({ postMsg: (m) => posts.push(m) });
  document.body.appendChild(panel.el);
  return { panel, posts };
}

const local: ProviderEntryInfo = {
  id: "local",
  origin: "models_json",
  editable: true,
  baseUrl: "http://127.0.0.1:1/v1",
  api: "openai-completions",
  hasApiKey: true,
  apiKeyKind: "literal",
  modelIds: ["m1"],
  preservedFields: [],
};

const upstreams: ModelsDevUpstreamInfo[] = [
  {
    id: "lmstudio",
    name: "LMStudio",
    modelCount: 3,
    origins: ["http://127.0.0.1:1234"],
    imported: false,
    extensionRegistered: false,
  },
  {
    id: "openai",
    name: "OpenAI",
    modelCount: 30,
    origins: ["https://api.openai.com"],
    imported: false,
    extensionRegistered: false,
    addModelsTo: "openai-codex",
  },
];

const rows: ModelsDevModelRow[] = [
  {
    id: "zz-codex-new",
    name: "ZZ Codex New",
    contextWindow: 1050000,
    state: "new",
    checked: true,
  },
  {
    id: "gpt-6-sol",
    name: "gpt-6-sol",
    contextWindow: 1050000,
    currentContextWindow: 272000,
    state: "builtin",
    checked: true,
  },
  {
    id: "gpt-5.6-sol",
    name: "gpt-5.6-sol",
    contextWindow: 1050000,
    currentContextWindow: 500000,
    state: "existing",
    checked: false,
  },
  {
    id: "gpt-6-luna",
    name: "gpt-6-luna",
    contextWindow: 1050000,
    currentContextWindow: 1050000,
    state: "unchanged",
    checked: true,
  },
];

const modelsPlan = (over: Partial<ModelsDevModelsPlanInfo> = {}): ModelsDevModelsPlanInfo => ({
  mode: "models",
  providerId: "openai-codex",
  origins: ["https://chatgpt.com"],
  rows: [
    {
      id: "gpt-6-sol",
      name: "gpt-6-sol",
      target: "modelOverrides",
      action: "replace",
      contextBefore: 272000,
      contextAfter: 1050000,
      removesModelEntry: true,
      droppedKeys: ["models.compat", "modelOverrides.cost"],
    },
    {
      id: "zz-codex-new",
      name: "ZZ Codex New",
      target: "models",
      action: "add",
      contextAfter: 1050000,
      removesModelEntry: false,
      droppedKeys: [],
    },
  ],
  warnings: [],
  ...over,
});

type Msg<K extends ViewBoundMsg["kind"]> = Extract<ViewBoundMsg, { kind: K }>;

const btn = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;

const ADD = "Add models to openai-codex…";

function openList(panel: ProvidersPanel) {
  panel.receive([local], "~/.pi/agent/models.json", undefined, undefined, true, false, true, false);
  btn(panel.el, "Import from models.dev")!.click();
  panel.receiveModelsDevCatalog({
    kind: "models_dev_catalog",
    upstreams,
    skippedUpstreams: 0,
  } as Msg<"models_dev_catalog">);
}

function openPicker(excluded: string[] = []) {
  const ctx = setup();
  openList(ctx.panel);
  btn(ctx.panel.el, ADD)!.click();
  ctx.panel.receiveModelsDevModels({
    kind: "models_dev_models",
    upstreamId: "openai",
    providerId: "openai-codex",
    rows,
    excluded,
  });
  ctx.posts.length = 0;
  return ctx;
}

const checkbox = (panel: ProvidersPanel, id: string) =>
  panel.el.querySelector<HTMLInputElement>(`[data-model-id='${id}'] input[type=checkbox]`)!;

describe("the Add models button of the list", () => {
  it("is on the openai row only, and says where the models go", () => {
    const { panel } = setup();
    openList(panel);
    const lm = panel.el.querySelector<HTMLElement>("[data-upstream-id='lmstudio']")!;
    const openai = panel.el.querySelector<HTMLElement>("[data-upstream-id='openai']")!;
    expect(btn(lm, ADD)).toBeUndefined();
    expect(btn(openai, ADD)).toBeDefined();
    expect(btn(openai, "Import")).toBeDefined();
  });

  it("asks the host for the candidates with only the upstream id, and waits", () => {
    const { panel, posts } = setup();
    openList(panel);
    posts.length = 0;
    btn(panel.el, ADD)!.click();
    expect(posts).toEqual([{ kind: "models_dev_models_open", upstreamId: "openai" }]);
    expect(panel.el.querySelector(".pi-providers-models-dev")!.textContent).toContain("Working");
  });

  it("does not start while a row has unsaved edits (control: it starts once they are gone)", () => {
    const { panel, posts } = setup();
    openList(panel);
    const chevron = Array.from(panel.el.querySelectorAll("button")).find(
      (b) => b.textContent === "▸",
    ) as HTMLButtonElement;
    chevron.click();
    const input = panel.el.querySelector<HTMLInputElement>(
      "input[type=text]:not([data-field-key='models-dev:filter'])",
    )!;
    input.value = "http://edited";
    input.dispatchEvent(new Event("input"));
    posts.length = 0;
    const add = btn(panel.el, ADD)!;
    expect(add.disabled).toBe(true);
    add.click();
    expect(posts).toEqual([]);
    input.value = local.baseUrl!;
    input.dispatchEvent(new Event("input"));
    expect(btn(panel.el, ADD)!.disabled).toBe(false);
    btn(panel.el, ADD)!.click();
    expect(posts).toEqual([{ kind: "models_dev_models_open", upstreamId: "openai" }]);
  });
});

describe("the picker", () => {
  it("lists each candidate with its context window now and the one models.dev lists", () => {
    const { panel } = openPicker();
    const text = (id: string) => panel.el.querySelector(`[data-model-id='${id}']`)!.textContent!;
    expect(text("zz-codex-new")).toContain("new model");
    expect(text("zz-codex-new")).toContain("none → 1050000");
    expect(text("gpt-6-sol")).toContain("built-in");
    expect(text("gpt-6-sol")).toContain("272000 → 1050000");
    expect(text("gpt-5.6-sol")).toContain("has an entry in models.json");
  });

  it("follows the default check marks of the host, and never offers an unchanged row", () => {
    const { panel } = openPicker();
    expect(checkbox(panel, "zz-codex-new").checked).toBe(true);
    expect(checkbox(panel, "gpt-6-sol").checked).toBe(true);
    expect(checkbox(panel, "gpt-5.6-sol").checked).toBe(false);
    expect(checkbox(panel, "gpt-6-luna").checked).toBe(false);
    expect(checkbox(panel, "gpt-6-luna").disabled).toBe(true);
    expect(checkbox(panel, "gpt-6-luna").closest("label")!.textContent).toContain(
      "already up to date",
    );
  });

  it("sends only the chosen ids, in the order of the list", () => {
    const { panel, posts } = openPicker();
    checkbox(panel, "gpt-5.6-sol").checked = true;
    checkbox(panel, "gpt-5.6-sol").dispatchEvent(new Event("change"));
    checkbox(panel, "gpt-6-sol").checked = false;
    checkbox(panel, "gpt-6-sol").dispatchEvent(new Event("change"));
    btn(panel.el, "Review changes")!.click();
    expect(posts).toEqual([
      {
        kind: "models_dev_models_select",
        upstreamId: "openai",
        modelIds: ["zz-codex-new", "gpt-5.6-sol"],
      },
    ]);
  });

  it("cannot be sent with nothing chosen (control: choosing one enables it)", () => {
    const { panel, posts } = openPicker();
    for (const id of ["zz-codex-new", "gpt-6-sol"]) {
      checkbox(panel, id).checked = false;
      checkbox(panel, id).dispatchEvent(new Event("change"));
    }
    const review = btn(panel.el, "Review changes")!;
    expect(review.disabled).toBe(true);
    review.click();
    expect(posts).toEqual([]);
    checkbox(panel, "gpt-6-sol").checked = true;
    checkbox(panel, "gpt-6-sol").dispatchEvent(new Event("change"));
    expect(btn(panel.el, "Review changes")!.disabled).toBe(false);
  });

  it("says which models the exclusion setting left out", () => {
    const { panel } = openPicker(["gpt-6.2-sol-healthcare"]);
    const text = panel.el.querySelector(".pi-providers-models-dev-models")!.textContent!;
    expect(text).toContain("1 model(s) left out by pi.experimental.modelsDevImportExclude");
    expect(text).toContain("gpt-6.2-sol-healthcare");
  });

  it("goes back to the list without sending anything", () => {
    const { panel, posts } = openPicker();
    btn(panel.el, "Back")!.click();
    expect(posts).toEqual([]);
    expect(panel.el.querySelector(".pi-providers-models-dev-models")).toBeNull();
    expect(panel.el.querySelector("[data-upstream-id='openai']")).not.toBeNull();
  });

  it("shows a refusal of the host as an error and returns to the list", () => {
    const { panel } = setup();
    openList(panel);
    btn(panel.el, ADD)!.click();
    panel.receiveModelsDevModels({
      kind: "models_dev_models",
      upstreamId: "openai",
      providerId: "openai-codex",
      error: "models.json is not valid JSON",
    });
    expect(panel.el.querySelector(".pi-providers-models-dev-result")!.textContent).toContain(
      "not valid JSON",
    );
    expect(panel.el.querySelector(".pi-providers-models-dev-models")).toBeNull();
    expect(panel.el.querySelector("[data-upstream-id='openai']")).not.toBeNull();
  });

  it("ignores candidates that arrive when none were asked for", () => {
    const { panel } = setup();
    openList(panel);
    panel.receiveModelsDevModels({
      kind: "models_dev_models",
      upstreamId: "openai",
      providerId: "openai-codex",
      rows,
    });
    expect(panel.el.querySelector(".pi-providers-models-dev-models")).toBeNull();
  });
});

describe("the confirmation of a models addition", () => {
  const toPreview = (plan: ModelsDevModelsPlanInfo = modelsPlan()) => {
    const ctx = openPicker();
    btn(ctx.panel.el, "Review changes")!.click();
    ctx.panel.receiveModelsDevPreview({ kind: "models_dev_preview", token: "tok-m", plan });
    ctx.posts.length = 0;
    return ctx;
  };

  it("shows what is written for each id and where requests go, and that no address is written", () => {
    const { panel } = toPreview();
    const text = panel.el.querySelector(".pi-providers-models-dev-preview")!.textContent!;
    expect(text).toContain("Add 2 model(s) to openai-codex");
    expect(text).toContain("No API or address is written");
    expect(text).toContain("https://chatgpt.com");
    expect(text).toContain("gpt-6-sol — modelOverrides: context window 272000 → 1050000");
    expect(text).toContain("zz-codex-new — new entry in models (context window 1050000)");
  });

  it("lists what the write removes: the models entry of a built-in id and the dropped keys", () => {
    const { panel } = toPreview();
    const row = panel.el.querySelector<HTMLElement>("[data-model-id='gpt-6-sol']")!;
    expect(row.textContent).toContain("Its entry in models is removed");
    expect(row.textContent).toContain("models.compat, modelOverrides.cost");
    const fresh = panel.el.querySelector<HTMLElement>("[data-model-id='zz-codex-new']")!;
    expect(fresh.textContent).not.toContain("Removed from the existing entries");
  });

  it("posts nothing until the user answers, then posts the token and the answer", () => {
    const { panel, posts } = toPreview();
    expect(posts).toEqual([]);
    btn(panel.el, "Write to models.json")!.click();
    expect(posts).toEqual([{ kind: "models_dev_confirm", token: "tok-m", accept: true }]);
  });

  it("Cancel declines and goes back to the list", () => {
    const { panel, posts } = toPreview();
    btn(
      panel.el.querySelector<HTMLElement>(".pi-providers-models-dev-preview")!,
      "Cancel",
    )!.click();
    expect(posts).toEqual([{ kind: "models_dev_confirm", token: "tok-m", accept: false }]);
    expect(panel.el.querySelector(".pi-providers-models-dev-preview")).toBeNull();
    expect(panel.el.querySelector("[data-upstream-id='openai']")).not.toBeNull();
  });
});
