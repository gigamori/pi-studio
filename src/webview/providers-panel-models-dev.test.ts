// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ProvidersPanel } from "./providers-panel.ts";
import type {
  HostBoundMsg,
  ModelsDevPlanInfo,
  ModelsDevProviderPlanInfo,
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

const CONFIG = "~/.pi/agent/models.json";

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

const managed = (over: Partial<ProviderEntryInfo> = {}): ProviderEntryInfo => ({
  id: "models.dev/lmstudio",
  displayName: "LMStudio",
  origin: "models_json",
  editable: true,
  baseUrl: "http://127.0.0.1:1234/v1",
  api: "openai-completions",
  hasApiKey: false,
  modelIds: ["a", "b"],
  preservedFields: [],
  managed: true,
  ...over,
});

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
    id: "vivgrid",
    name: "Vivgrid",
    modelCount: 2,
    origins: ["https://api.vivgrid.com"],
    imported: true,
    extensionRegistered: true,
  },
  {
    id: "google-vertex",
    name: "Vertex",
    modelCount: 0,
    origins: [],
    imported: false,
    extensionRegistered: false,
  },
];

const plan = (over: Partial<ModelsDevProviderPlanInfo> = {}): ModelsDevPlanInfo => ({
  mode: "import",
  providerId: "models.dev/lmstudio",
  name: "LMStudio",
  modelCount: 3,
  origins: ["http://127.0.0.1:1234"],
  addedOrigins: ["http://127.0.0.1:1234"],
  removedOrigins: [],
  modelsAdded: [],
  modelsRemoved: [],
  modelsChanged: [],
  fieldsChanged: [],
  droppedKeys: [],
  keepsApiKey: false,
  skipped: { unsuitable: 0, deprecated: 0, noUsableApi: 0, other: 0 },
  warnings: [],
  ...over,
});

function list(
  panel: ProvidersPanel,
  entries: ProviderEntryInfo[],
  opts: { enabled?: boolean; open?: boolean; rebuild?: boolean } = {},
) {
  panel.receive(
    entries,
    CONFIG,
    undefined,
    undefined,
    opts.open ?? false,
    false,
    opts.enabled ?? true,
    opts.rebuild ?? false,
  );
}

function open(panel: ProvidersPanel, entries: ProviderEntryInfo[] = [local], enabled = true) {
  list(panel, entries, { enabled, open: true });
}

type Msg<K extends ViewBoundMsg["kind"]> = Extract<ViewBoundMsg, { kind: K }>;

const btn = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;

const importButton = (panel: ProvidersPanel) => btn(panel.el, "Import from models.dev");

function expand(el: HTMLElement, index = 0): void {
  const chevrons = Array.from(el.querySelectorAll("button")).filter(
    (b) => b.textContent === "▸" || b.textContent === "▾",
  ) as HTMLButtonElement[];
  chevrons[index]!.click();
}

function openList(panel: ProvidersPanel) {
  importButton(panel)!.click();
  panel.receiveModelsDevCatalog({
    kind: "models_dev_catalog",
    upstreams,
    skippedUpstreams: 0,
  } as Msg<"models_dev_catalog">);
}

function editBaseUrl(panel: ProvidersPanel): void {
  expand(panel.el);
  const input = panel.el.querySelector("input[type=text]") as HTMLInputElement;
  input.value = "http://edited";
  input.dispatchEvent(new Event("input"));
}

function pendingText(panel: ProvidersPanel): string {
  return panel.el.textContent ?? "";
}

describe("the setting gate", () => {
  it("shows no import UI while the setting is off, and not even the managed badge (control: on shows it)", () => {
    const { panel } = setup();
    open(panel, [managed()], false);
    expect(importButton(panel)).toBeUndefined();
    expect(panel.el.querySelector(".pi-providers-managed-badge")).toBeNull();
    expect(btn(panel.el, "Update")).toBeUndefined();
    expect(panel.el.querySelector(".pi-providers-models-dev")).toBeNull();
    list(panel, [managed()], { enabled: true });
    expect(importButton(panel)).toBeDefined();
    expect(panel.el.querySelector(".pi-providers-managed-badge")).not.toBeNull();
    expect(btn(panel.el, "Update")).toBeDefined();
  });

  it("keeps the header to what it holds without the setting, and puts the import button in a row of its own", () => {
    const { panel } = setup();
    open(panel);
    const header = panel.el.querySelector(".pi-auth-header")!;
    expect(header.contains(importButton(panel)!)).toBe(false);
    expect(panel.el.querySelector(".pi-providers-toolbar")!.contains(importButton(panel)!)).toBe(
      true,
    );
    expect(Array.from(header.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "+ Add",
      "Refresh",
      "×",
    ]);
  });

  it("closes the import view when a later providers_list says the setting is off", () => {
    const { panel } = setup();
    open(panel);
    openList(panel);
    expect(panel.el.querySelector(".pi-providers-models-dev")).not.toBeNull();
    list(panel, [local], { enabled: false });
    expect(panel.el.querySelector(".pi-providers-models-dev")).toBeNull();
    expect(importButton(panel)).toBeUndefined();
  });
});

describe("a provider row", () => {
  it("lets its badges and buttons wrap under a name that cannot shrink, so the name is never drawn over them", () => {
    const { panel } = setup();
    open(panel, [local, managed()]);
    const names = Array.from(panel.el.querySelectorAll<HTMLElement>(".pi-providers-row-name"));
    expect(names.map((n) => n.textContent)).toEqual(["local", "models.dev/lmstudio (LMStudio)"]);
    for (const name of names) {
      const row = name.parentElement!;
      expect(row.style.flexWrap).toBe("wrap");
      expect(name.style.flexBasis).toBe("140px");
      expect(name.style.minWidth).toBe("0");
      expect(name.style.overflowWrap).toBe("anywhere");
    }
  });
});

describe("the import list", () => {
  it("asks the host for the catalog and lists the answer, filterable by name or id", () => {
    const { panel, posts } = setup();
    open(panel);
    importButton(panel)!.click();
    expect(posts).toEqual([{ kind: "models_dev_open" }]);
    expect(panel.el.textContent).toContain("Loading the models.dev catalog");
    panel.receiveModelsDevCatalog({ kind: "models_dev_catalog", upstreams, skippedUpstreams: 2 });
    const rows = () =>
      Array.from(panel.el.querySelectorAll<HTMLElement>(".pi-providers-models-dev-row"));
    expect(rows().map((r) => r.dataset["upstreamId"])).toEqual([
      "lmstudio",
      "vivgrid",
      "google-vertex",
    ]);
    expect(panel.el.textContent).toContain("3 of 3 upstream(s)");
    expect(panel.el.textContent).toContain("2 unreadable");

    const filter = panel.el.querySelector<HTMLInputElement>(
      "input[data-field-key='models-dev:filter']",
    )!;
    filter.value = "vivg";
    filter.dispatchEvent(new Event("input"));
    expect(rows().map((r) => r.dataset["upstreamId"])).toEqual(["vivgrid"]);
    filter.value = "zzz";
    filter.dispatchEvent(new Event("input"));
    expect(rows()).toHaveLength(0);
  });

  it("labels an imported upstream Update, disables one with no model, and warns about an extension", () => {
    const { panel } = setup();
    open(panel);
    openList(panel);
    const row = (id: string) => panel.el.querySelector<HTMLElement>(`[data-upstream-id='${id}']`)!;
    expect(btn(row("lmstudio"), "Import")!.disabled).toBe(false);
    expect(btn(row("vivgrid"), "Update")).toBeDefined();
    expect(row("vivgrid").textContent).toContain("models-dev/vivgrid");
    expect(btn(row("google-vertex"), "Import")!.disabled).toBe(true);
  });

  it("posts only the upstream id when one is chosen", () => {
    const { panel, posts } = setup();
    open(panel);
    openList(panel);
    posts.length = 0;
    btn(panel.el.querySelector<HTMLElement>("[data-upstream-id='lmstudio']")!, "Import")!.click();
    expect(posts).toEqual([{ kind: "models_dev_select", upstreamId: "lmstudio" }]);
  });

  it("shows a load error with a Retry, and renders host text as text, not markup", () => {
    const { panel, posts } = setup();
    open(panel);
    importButton(panel)!.click();
    panel.receiveModelsDevCatalog({ kind: "models_dev_catalog", error: "<b>boom</b> HTTP 503" });
    expect(panel.el.textContent).toContain("<b>boom</b> HTTP 503");
    expect(panel.el.querySelector("b")).toBeNull();
    posts.length = 0;
    btn(panel.el, "Retry")!.click();
    expect(posts).toEqual([{ kind: "models_dev_open" }]);
  });

  it("ignores a catalog answer that arrives when no list was asked for", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveModelsDevCatalog({ kind: "models_dev_catalog", upstreams });
    expect(panel.el.querySelector(".pi-providers-models-dev")).toBeNull();
  });
});

describe("unsaved changes keep an import from starting (D8)", () => {
  it("disables Import and every Update while a row is edited (control: untouched is enabled)", () => {
    const { panel, posts } = setup();
    open(panel, [local, managed()]);
    expect(importButton(panel)!.disabled).toBe(false);
    expect(btn(panel.el, "Update")!.disabled).toBe(false);
    editBaseUrl(panel);
    expect(pendingText(panel)).toContain("1 change(s) pending");
    expect(importButton(panel)!.disabled).toBe(true);
    expect(btn(panel.el, "Update")!.disabled).toBe(true);
    posts.length = 0;
    btn(panel.el, "Update")!.click();
    importButton(panel)!.click();
    expect(posts).toEqual([]);
  });

  it("also counts an Add in progress and an API Key field that is wrong", () => {
    const { panel } = setup();
    open(panel);
    btn(panel.el, "+ Add")!.click();
    expect(importButton(panel)!.disabled).toBe(true);
    btn(panel.el, "Cancel")!.click();
    expect(importButton(panel)!.disabled).toBe(false);

    expand(panel.el);
    const key = panel.el.querySelector<HTMLInputElement>("input[type=password]")!;
    key.value = "•abc";
    key.dispatchEvent(new Event("input"));
    expect(importButton(panel)!.disabled).toBe(true);
  });

  it("starts again once the changes are gone", () => {
    const { panel, posts } = setup();
    open(panel);
    editBaseUrl(panel);
    expect(importButton(panel)!.disabled).toBe(true);
    btn(panel.el, "Cancel")!.click();
    open(panel);
    expect(importButton(panel)!.disabled).toBe(false);
    importButton(panel)!.click();
    expect(posts.at(-1)).toEqual({ kind: "models_dev_open" });
  });
});

describe("the confirmation", () => {
  const toPreview = (p: Partial<ModelsDevProviderPlanInfo> = {}) => {
    const ctx = setup();
    open(ctx.panel, [local, managed({ modelIds: ["a"] })]);
    openList(ctx.panel);
    btn(
      ctx.panel.el.querySelector<HTMLElement>("[data-upstream-id='lmstudio']")!,
      "Import",
    )!.click();
    ctx.panel.receiveModelsDevPreview({
      kind: "models_dev_preview",
      token: "tok-1",
      plan: plan(p),
    });
    ctx.posts.length = 0;
    return ctx;
  };

  it("lists new destinations first and says no key is written", () => {
    const { panel } = toPreview({
      origins: ["http://127.0.0.1:1234", "https://api.old.example"],
      addedOrigins: ["http://127.0.0.1:1234"],
    });
    const text = panel.el.querySelector(".pi-providers-models-dev-preview")!.textContent!;
    expect(text).toContain("NEW  http://127.0.0.1:1234");
    expect(text.indexOf("NEW  http://127.0.0.1:1234")).toBeLessThan(
      text.indexOf("https://api.old.example"),
    );
    expect(text).toContain("No API key is written");
  });

  it("shows what an update loses and keeps", () => {
    const { panel } = toPreview({
      mode: "update",
      keepsApiKey: true,
      addedOrigins: [],
      removedOrigins: ["https://old.example"],
      modelsAdded: ["n1"],
      modelsRemoved: ["my/hand-added"],
      modelsChanged: ["c1"],
      fieldsChanged: ["baseUrl"],
      droppedKeys: ["headers", "models[].compat"],
    });
    const text = panel.el.querySelector(".pi-providers-models-dev-preview")!.textContent!;
    expect(text).toContain("Your existing apiKey is kept");
    expect(text).toContain("Removed from the existing entry");
    expect(text).toContain("headers, models[].compat");
    expect(text).toContain("Models removed (including any you added by hand) (1)");
    expect(text).toContain("No longer used: https://old.example");
    expect(btn(panel.el, "Replace in models.json")).toBeDefined();
  });

  it("posts nothing until the user answers, then posts the token and the answer", () => {
    const { panel, posts } = toPreview();
    expect(posts).toEqual([]);
    btn(panel.el, "Write to models.json")!.click();
    expect(posts).toEqual([{ kind: "models_dev_confirm", token: "tok-1", accept: true }]);
  });

  it("Cancel declines and goes back to the list", () => {
    const { panel, posts } = toPreview();
    btn(
      panel.el.querySelector<HTMLElement>(".pi-providers-models-dev-preview")!,
      "Cancel",
    )!.click();
    expect(posts).toEqual([{ kind: "models_dev_confirm", token: "tok-1", accept: false }]);
    expect(panel.el.querySelector(".pi-providers-models-dev-preview")).toBeNull();
    expect(panel.el.querySelector("[data-upstream-id='lmstudio']")).not.toBeNull();
  });

  it("takes no row edit and no Apply while it is open (control: after it, Apply works)", () => {
    const { panel, posts } = toPreview();
    expect(panel.el.querySelector(".pi-providers-list")!.hasAttribute("inert")).toBe(true);
    expect(btn(panel.el, "Apply")!.disabled).toBe(true);
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);

    btn(panel.el, "Cancel")!.click();
    expect(panel.el.querySelector(".pi-providers-list")!.hasAttribute("inert")).toBe(false);
    expect(btn(panel.el, "Apply")!.disabled).toBe(false);
  });

  it("ignores a preview that arrives when none was asked for", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveModelsDevPreview({ kind: "models_dev_preview", token: "t", plan: plan() });
    expect(panel.el.querySelector(".pi-providers-models-dev-preview")).toBeNull();
  });
});

describe("the result and the key guidance", () => {
  it("shows a refusal as an error line", () => {
    const { panel } = setup();
    open(panel);
    openList(panel);
    btn(panel.el.querySelector<HTMLElement>("[data-upstream-id='lmstudio']")!, "Import")!.click();
    panel.receiveModelsDevResult({
      kind: "models_dev_result",
      ok: false,
      message: "models.json changed after the preview.",
    });
    expect(panel.el.querySelector(".pi-providers-models-dev-result")!.textContent).toContain(
      "changed after the preview",
    );
    expect(panel.el.querySelector("[data-upstream-id='lmstudio']")).not.toBeNull();
  });

  it("after a write, marks the upstream imported and explains how to give it a key", () => {
    const { panel } = setup();
    open(panel);
    openList(panel);
    panel.receiveModelsDevResult({
      kind: "models_dev_result",
      ok: true,
      providerId: "models.dev/lmstudio",
      message: "Wrote models.dev/lmstudio (3 model(s)).",
      keyHint: {
        providerId: "models.dev/lmstudio",
        envNames: ["LMSTUDIO_API_KEY"],
        loopbackOnly: true,
      },
    });
    const row = panel.el.querySelector<HTMLElement>("[data-upstream-id='lmstudio']")!;
    expect(btn(row, "Update")).toBeDefined();
    const guidance = panel.el.querySelector(".pi-providers-key-guidance")!.textContent!;
    expect(guidance).toContain("/auth");
    expect(guidance).toContain("LMSTUDIO_API_KEY");
    expect(guidance).toContain("Environment variables are not used automatically");
    expect(guidance).toContain("keyless");
    expect(guidance).toContain("kept when you update");
  });

  it("leaves out the keyless line for a remote upstream", () => {
    const { panel } = setup();
    open(panel);
    panel.receiveModelsDevResult({
      kind: "models_dev_result",
      ok: true,
      providerId: "models.dev/vivgrid",
      message: "Wrote.",
      keyHint: { providerId: "models.dev/vivgrid", envNames: [], loopbackOnly: false },
    });
    const guidance = panel.el.querySelector(".pi-providers-key-guidance")!.textContent!;
    expect(guidance).toContain("/auth");
    expect(guidance).not.toContain("keyless");
  });

  it("shows the guidance in a managed row that has no apiKey, and not in one that has one", () => {
    const { panel } = setup();
    open(panel, [
      managed(),
      managed({ id: "models.dev/vivgrid", hasApiKey: true, apiKeyKind: "env" }),
    ]);
    expand(panel.el, 0);
    expect(panel.el.querySelectorAll(".pi-providers-key-guidance")).toHaveLength(1);
    expand(panel.el, 1);
    expect(panel.el.querySelectorAll(".pi-providers-key-guidance")).toHaveLength(1);
    expect(panel.el.textContent).toContain("Managed by the models.dev import");
  });

  it("offers Use keyless only on a managed row without a key whose address is on this machine", () => {
    const { panel } = setup();
    open(panel, [
      managed(),
      managed({ id: "models.dev/vivgrid", baseUrl: "https://api.vivgrid.com/v1" }),
    ]);
    expand(panel.el, 0);
    expect(panel.el.querySelectorAll(".pi-providers-use-keyless")).toHaveLength(1);
    expand(panel.el, 1);
    expect(panel.el.querySelectorAll(".pi-providers-use-keyless")).toHaveLength(1);
    expect(panel.el.querySelectorAll(".pi-providers-key-guidance")).toHaveLength(2);
  });

  it("saves the keyless placeholder only after Use keyless (an empty untouched field saves nothing)", () => {
    const { panel, posts } = setup();
    open(panel, [managed()]);
    expand(panel.el);
    expect(pendingText(panel)).not.toContain("change(s) pending");
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);

    open(panel, [managed()]);
    expand(panel.el);
    panel.el.querySelector<HTMLButtonElement>(".pi-providers-use-keyless")!.click();
    expect(pendingText(panel)).toContain("1 change(s) pending");
    expect(pendingText(panel)).toContain("saving will write a keyless placeholder");
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([
      {
        kind: "apply_provider_changes",
        changes: [
          {
            op: "upsert",
            id: "models.dev/lmstudio",
            draft: {
              baseUrl: "http://127.0.0.1:1234/v1",
              api: "openai-completions",
              apiKey: "none",
              modelIds: ["a", "b"],
            },
          },
        ],
      },
    ]);
  });

  it("does not show the guidance for an ordinary row without a key (control)", () => {
    const { panel } = setup();
    open(panel, [{ ...local, hasApiKey: false, apiKeyKind: undefined }]);
    expand(panel.el);
    expect(panel.el.querySelector(".pi-providers-key-guidance")).toBeNull();
  });
});

describe("the working state after a write (rebuild)", () => {
  it("a providers_list marked rebuild leaves no unsaved change (control: an unmarked one keeps it)", () => {
    const { panel } = setup();
    open(panel, [local, managed()]);
    editBaseUrl(panel);
    expect(pendingText(panel)).toContain("1 change(s) pending");

    list(panel, [local, managed()]);
    expect(pendingText(panel)).toContain("1 change(s) pending");

    list(panel, [local, managed()], { rebuild: true });
    expect(pendingText(panel)).not.toContain("change(s) pending");
    expect(importButton(panel)!.disabled).toBe(false);
    const input = panel.el.querySelector("input[type=text]") as HTMLInputElement;
    expect(input.value).toBe("http://127.0.0.1:1/v1");
  });

  it("drops a pending delete and an Add in progress too", () => {
    const { panel } = setup();
    open(panel, [local, managed()]);
    btn(panel.el, "Delete")!.click();
    btn(panel.el, "Confirm delete?")!.click();
    expect(pendingText(panel)).toContain("1 change(s) pending");
    list(panel, [local, managed()], { rebuild: true });
    expect(pendingText(panel)).not.toContain("change(s) pending");
    expect(panel.el.textContent).toContain("local");
  });
});

describe("releasing what the host holds", () => {
  it("posts models_dev_release on close only when the import was used", () => {
    const { panel, posts } = setup();
    open(panel);
    btn(panel.el, "Cancel")!.click();
    expect(posts).toEqual([]);

    open(panel);
    importButton(panel)!.click();
    posts.length = 0;
    btn(panel.el, "Cancel")!.click();
    expect(posts).toEqual([{ kind: "models_dev_release" }]);
  });

  it("posts it when the import view is closed with ×, and then not again on Cancel", () => {
    const { panel, posts } = setup();
    open(panel);
    openList(panel);
    posts.length = 0;
    panel.el.querySelector<HTMLButtonElement>(".pi-providers-models-dev-close")!.click();
    expect(posts).toEqual([{ kind: "models_dev_release" }]);
    expect(panel.el.querySelector(".pi-providers-models-dev")).toBeNull();
    posts.length = 0;
    btn(panel.el, "Cancel")!.click();
    expect(posts).toEqual([]);
  });
});
