// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ProvidersPanel } from "./providers-panel.ts";
import type { HostBoundMsg, ProviderEntryInfo } from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new ProvidersPanel({ postMsg: (m) => posts.push(m) });
  document.body.appendChild(panel.el);
  return { panel, posts };
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;
}

function expand(el: HTMLElement, chevronIndex = 0): void {
  const chevrons = Array.from(el.querySelectorAll("button")).filter(
    (b) => b.textContent === "▸" || b.textContent === "▾",
  ) as HTMLButtonElement[];
  chevrons[chevronIndex]!.click();
}

const configurable: ProviderEntryInfo = {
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

describe("ProvidersPanel — visibility (review F1)", () => {
  it("W6: a background refresh (open:false) while hidden does not show the panel", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, false);
    expect(panel.el.style.display).toBe("none");
  });

  it("an explicit open:true shows the panel", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expect(panel.el.style.display).toBe("flex");
  });

  it("W6: once visible, a background refresh updates content without hiding", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    const second: ProviderEntryInfo = { ...configurable, id: "second" };
    panel.receive([configurable, second], "~/.pi/agent/models.json", undefined, undefined, false);
    expect(panel.el.style.display).toBe("flex");
    expect(panel.el.textContent).toContain("second");
  });

  it("a background refresh does not clobber an in-progress edit (working state kept across refresh)", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const input = panel.el.querySelector("input[type=text]") as HTMLInputElement;
    input.value = "http://edited";
    input.dispatchEvent(new Event("input"));
    panel.receive(
      [{ ...configurable, baseUrl: "http://from-server" }],
      "~/.pi/agent/models.json",
      undefined,
      undefined,
      false,
    );
    const inputAfter = panel.el.querySelector("input[type=text]") as HTMLInputElement;
    expect(inputAfter.value).toBe("http://edited");
  });
});

describe("ProvidersPanel — row editability (Q2/Q3)", () => {
  it("W1: a builtin-origin row disables its inputs", () => {
    const { panel } = setup();
    const entry: ProviderEntryInfo = {
      id: "anthropic",
      origin: "builtin",
      editable: false,
      hasApiKey: false,
      modelIds: ["claude"],
      preservedFields: [],
    };
    panel.receive([entry], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const inputs = panel.el.querySelectorAll("input");
    expect(inputs.length).toBeGreaterThan(0);
    inputs.forEach((i) => expect((i as HTMLInputElement).disabled).toBe(true));
    panel.el
      .querySelectorAll("select")
      .forEach((s) => expect((s as HTMLSelectElement).disabled).toBe(true));
  });

  it("W2: an editable:false models_json row (radius) disables inputs and sets a badge title", () => {
    const { panel } = setup();
    const entry: ProviderEntryInfo = {
      id: "gw",
      origin: "models_json",
      editable: false,
      baseUrl: "http://gw",
      hasApiKey: false,
      modelIds: [],
      preservedFields: ["oauth"],
    };
    panel.receive([entry], "~/.pi/agent/models.json", undefined, undefined, true);
    const badge = panel.el.querySelector("span[title]") as HTMLElement;
    expect(badge.title).toContain("Radius");
    expand(panel.el);
    const inputs = panel.el.querySelectorAll("input");
    inputs.forEach((i) => expect((i as HTMLInputElement).disabled).toBe(true));
    panel.el
      .querySelectorAll("select")
      .forEach((s) => expect((s as HTMLSelectElement).disabled).toBe(true));
  });
});

describe("ProvidersPanel — error banner", () => {
  it("W3: an error is rendered", () => {
    const { panel } = setup();
    panel.receive([], "~/.pi/agent/models.json", "models.json is broken", undefined, true);
    expect(panel.el.textContent).toContain("models.json is broken");
  });

  it("W12: unparsable renders the recovery banner and posts providers_open_config", () => {
    const { panel, posts } = setup();
    panel.receive(
      [],
      "~/.pi/agent/models.json",
      "Could not read or parse models.json.",
      undefined,
      true,
      true,
    );
    expect(panel.el.textContent).toContain("Open models.json");
    btn(panel.el, "Open models.json")!.click();
    expect(posts).toEqual([{ kind: "providers_open_config" }]);
  });

  it("W12: a plain error (not unparsable) does not show the recovery banner", () => {
    const { panel } = setup();
    panel.receive(
      [configurable],
      "~/.pi/agent/models.json",
      "some other error",
      undefined,
      true,
      false,
    );
    expect(btn(panel.el, "Open models.json")).toBeUndefined();
  });
});

describe("ProvidersPanel — Apply", () => {
  it("W4: Apply with no diff does not post and closes", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);
    expect(panel.el.style.display).toBe("none");
  });

  it("posts apply_provider_changes when a field changed", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const input = panel.el.querySelector("input[type=text]") as HTMLInputElement;
    input.value = "http://changed";
    input.dispatchEvent(new Event("input"));
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([
      {
        kind: "apply_provider_changes",
        changes: [
          {
            op: "upsert",
            id: "local",
            draft: {
              baseUrl: "http://changed",
              api: "openai-completions",
              apiKey: undefined,
              modelIds: ["m1"],
            },
          },
        ],
      },
    ]);
  });
});

describe("ProvidersPanel — api picker (B1)", () => {
  const apiSelect = (panel: ProvidersPanel) =>
    panel.el.querySelector("select") as HTMLSelectElement | null;

  it("offers a closed list and preselects the row's current api", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const select = apiSelect(panel)!;
    expect(select).not.toBeNull();
    expect(select.value).toBe("openai-completions");
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain("anthropic-messages");
    expect(values).toContain("google-interactions");
    expect(values).toContain("__custom__");
  });

  it("a new provider defaults to openai-completions", () => {
    const { panel } = setup();
    panel.receive([], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "llamacpp";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    expect(apiSelect(panel)!.value).toBe("openai-completions");
  });

  it("shows (not set) rather than masquerading as the first option", () => {
    const { panel } = setup();
    panel.receive(
      [
        {
          id: "broken",
          origin: "models_json",
          editable: true,
          hasApiKey: false,
          modelIds: ["m1"],
          preservedFields: [],
        },
      ],
      "~/.pi/agent/models.json",
      undefined,
      undefined,
      true,
    );
    expand(panel.el);
    const select = apiSelect(panel)!;
    expect(select.value).toBe("");
    expect(Array.from(select.options).map((o) => o.textContent)).toContain("(not set)");
  });

  it("custom… reveals a free-text box for an extension-registered api", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const select = apiSelect(panel)!;
    select.value = "__custom__";
    select.dispatchEvent(new Event("change"));
    const custom = panel.el.querySelector("input[placeholder*='extension']") as HTMLInputElement;
    expect(custom).not.toBeNull();
    custom.value = "my-ext-api";
    custom.dispatchEvent(new Event("input"));
    btn(panel.el, "Apply")!.click();
    expect((posts[0] as { changes: { draft: { api?: string } }[] }).changes[0]!.draft.api).toBe(
      "my-ext-api",
    );
  });

  it("keeps an unknown existing api in free-text mode instead of rewriting it", () => {
    const { panel } = setup();
    panel.receive(
      [{ ...configurable, api: "some-extension-api" }],
      "~/.pi/agent/models.json",
      undefined,
      undefined,
      true,
    );
    expand(panel.el);
    expect(apiSelect(panel)!.value).toBe("__custom__");
    const custom = panel.el.querySelector("input[placeholder*='extension']") as HTMLInputElement;
    expect(custom.value).toBe("some-extension-api");
  });
});

describe("ProvidersPanel — apiKey field", () => {
  const SENTINEL = "•".repeat(8);
  const keyInput = (panel: ProvidersPanel) =>
    panel.el.querySelector('input[type="password"]') as HTMLInputElement;
  const setKeyValue = (panel: ProvidersPanel, value: string) => {
    const input = keyInput(panel);
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };

  it("W5: the current key value never renders anywhere", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    expect(panel.el.textContent).not.toContain("sk-");
    expect(panel.el.innerHTML).not.toContain("sk-");
  });

  it("W7: the api-key input is type=password and pre-filled with the sentinel", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    expect(keyInput(panel)).not.toBeNull();
    expect(keyInput(panel).value).toBe(SENTINEL);
  });

  it("W9: untouched sentinel → unchanged; touched+empty on an existing key → keyless", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);

    const { panel: panel2, posts: posts2 } = setup();
    panel2.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel2.el);
    setKeyValue(panel2, "");
    btn(panel2.el, "Apply")!.click();
    expect(posts2).toEqual([
      {
        kind: "apply_provider_changes",
        changes: [
          {
            op: "upsert",
            id: "local",
            draft: {
              baseUrl: configurable.baseUrl,
              api: configurable.api,
              apiKey: "none",
              modelIds: ["m1"],
            },
          },
        ],
      },
    ]);
  });

  it('caption round-trips a keyless ("none") row as empty + keyless caption, not a set key', () => {
    const { panel } = setup();
    const keyless: ProviderEntryInfo = { ...configurable, hasApiKey: false, apiKeyKind: "keyless" };
    panel.receive([keyless], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    expect(keyInput(panel).value).toBe("");
    expect(panel.el.textContent).toContain("keyless (placeholder)");
  });

  it('W10: an absent-key row is untouched-empty by default (no injected "none")', () => {
    const { panel, posts } = setup();
    const absent: ProviderEntryInfo = { ...configurable, hasApiKey: false, apiKeyKind: undefined };
    panel.receive([absent], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    expect(keyInput(panel).value).toBe("");
    expect(panel.el.textContent).toContain("not set");
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);
  });

  it('W10: a new row is touched=keyless from creation (default provider gets "none")', () => {
    const { panel } = setup();
    panel.receive([], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "llamacpp";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    expect(panel.el.textContent).toContain("saving will write a keyless placeholder");
  });

  it("X1: sentinel restored via undo/paste (exact match, touched=true) is treated as unchanged, not an error", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    setKeyValue(panel, "something else");
    setKeyValue(panel, SENTINEL);
    expect(panel.el.textContent).not.toContain("Sentinel characters");
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);
  });

  it("W14: sentinel contamination (bullet mixed with other text) blocks Apply with an inline error", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    setKeyValue(panel, `${SENTINEL}abc`);
    expect(panel.el.textContent).toContain("Sentinel characters");
    const applyBtn = btn(panel.el, "Apply")!;
    expect(applyBtn.disabled).toBe(true);
    applyBtn.click();
    expect(posts).toEqual([]);
  });

  it("W15: undo (↺) restores an existing row to the sentinel, not empty", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    setKeyValue(panel, "sk-new-value");
    expect(btn(panel.el, "↺")).toBeDefined();
    btn(panel.el, "↺")!.click();
    expect(keyInput(panel).value).toBe(SENTINEL);
    expect(btn(panel.el, "↺")).toBeUndefined();
  });

  it('W15/X2: undo on a NEW row restores to empty+keyless, never to "unchanged"', () => {
    const { panel, posts } = setup();
    panel.receive([], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "llamacpp";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    expect(btn(panel.el, "↺")).toBeUndefined();
    setKeyValue(panel, "sk-typed");
    expect(btn(panel.el, "↺")).toBeDefined();
    btn(panel.el, "↺")!.click();
    expect(keyInput(panel).value).toBe("");
    const baseUrlInput = panel.el.querySelector("input[type=text]") as HTMLInputElement;
    baseUrlInput.value = "http://127.0.0.1:8080/v1";
    baseUrlInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Apply")!.click();
    const changes = (posts[0] as { changes: { draft: { apiKey?: string } }[] }).changes;
    expect(changes[0]!.draft.apiKey).toBe("none");
  });
});

describe("ProvidersPanel — delete confirmation", () => {
  it("requires a second click to queue a delete", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    const delBtn = btn(panel.el, "Delete")!;
    delBtn.click();
    expect(btn(panel.el, "Confirm delete?")).toBeDefined();
    btn(panel.el, "Confirm delete?")!.click();
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([
      { kind: "apply_provider_changes", changes: [{ op: "delete", id: "local" }] },
    ]);
  });
});

describe("ProvidersPanel — delete then re-add the same id (review I1)", () => {
  function deleteThenReAdd(panel: ProvidersPanel): void {
    btn(panel.el, "Delete")!.click();
    btn(panel.el, "Confirm delete?")!.click();
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "local";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
  }

  it("shows the re-added row instead of dropping it silently", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    deleteThenReAdd(panel);
    expect(panel.el.textContent).toContain("local");
    const inputs = Array.from(panel.el.querySelectorAll("input[type=text]")) as HTMLInputElement[];
    expect(inputs.some((i) => i.value === configurable.baseUrl)).toBe(false);
  });

  it("emits delete then upsert so the entry is recreated from scratch", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    deleteThenReAdd(panel);
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([
      {
        kind: "apply_provider_changes",
        changes: [
          { op: "delete", id: "local" },
          {
            op: "upsert",
            id: "local",
            draft: { baseUrl: undefined, api: "openai-completions", apiKey: "none", modelIds: [] },
          },
        ],
      },
    ]);
  });

  it("keeps the re-add across a background refresh", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    deleteThenReAdd(panel);
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, false);
    btn(panel.el, "Apply")!.click();
    const changes = (posts[0] as { changes: unknown[] }).changes;
    expect(changes).toHaveLength(2);
  });
});

describe("ProvidersPanel — scroll/focus preservation", () => {
  it("W13: confirming + Add focuses the new row's Base URL field", () => {
    const { panel } = setup();
    panel.receive([], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "llamacpp";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    const active = panel.el.ownerDocument.activeElement as HTMLElement;
    expect(active.dataset.fieldKey).toBe("llamacpp:baseUrl");
  });

  it("W11: focus on a text field survives an unrelated structural render (chevron toggle elsewhere)", () => {
    const { panel } = setup();
    const second: ProviderEntryInfo = { ...configurable, id: "second" };
    panel.receive([configurable, second], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el, 0);
    const baseUrlInput = panel.el.querySelector(
      `[data-field-key="local:baseUrl"]`,
    ) as HTMLInputElement;
    baseUrlInput.focus();
    baseUrlInput.setSelectionRange(2, 4);
    expand(panel.el, 1);
    const active = panel.el.ownerDocument.activeElement as HTMLInputElement;
    expect(active.dataset.fieldKey).toBe("local:baseUrl");
    expect(active.selectionStart).toBe(2);
    expect(active.selectionEnd).toBe(4);
  });

  it("W11/V3: focus on a model-id input survives editing that same id (uid-based key, not value-based)", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    expand(panel.el);
    const modelInput = panel.el.querySelector(
      'input[data-field-key^="local:model:"]',
    ) as HTMLInputElement;
    const key = modelInput.dataset.fieldKey!;
    modelInput.focus();
    modelInput.value = "renamed-model";
    modelInput.dispatchEvent(new Event("input"));
    (panel as unknown as { render(): void }).render();
    const active = panel.el.ownerDocument.activeElement as HTMLInputElement;
    expect(active.dataset.fieldKey).toBe(key);
    expect(active.value).toBe("renamed-model");
  });

  it("scrollTop of the provider list is preserved across a render", () => {
    const { panel } = setup();
    const many = Array.from({ length: 20 }, (_, i) => ({ ...configurable, id: `p${i}` }));
    panel.receive(many, "~/.pi/agent/models.json", undefined, undefined, true);
    const list = panel.el.querySelector(".pi-providers-list") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { value: 2000, configurable: true });
    list.scrollTop = 500;
    expand(panel.el, 3);
    const listAfter = panel.el.querySelector(".pi-providers-list") as HTMLElement;
    expect(listAfter.scrollTop).toBe(500);
  });
});

describe("ProvidersPanel — add form validation (review I3)", () => {
  it("explains a duplicate id instead of doing nothing", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "local";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    expect(panel.el.textContent).toContain("already exists");
    expect(panel.el.querySelector("input[placeholder='provider id']")).not.toBeNull();
  });

  it("explains an empty id", () => {
    const { panel } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    btn(panel.el, "Add")!.click();
    expect(panel.el.textContent).toContain("Enter a provider id");
  });

  it("accepts a genuinely new id and expands it", () => {
    const { panel, posts } = setup();
    panel.receive([configurable], "~/.pi/agent/models.json", undefined, undefined, true);
    btn(panel.el, "+ Add")!.click();
    const idInput = panel.el.querySelector("input[placeholder='provider id']") as HTMLInputElement;
    idInput.value = "brand-new";
    idInput.dispatchEvent(new Event("input"));
    btn(panel.el, "Add")!.click();
    expect(panel.el.textContent).toContain("brand-new");
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([
      {
        kind: "apply_provider_changes",
        changes: [
          {
            op: "upsert",
            id: "brand-new",
            draft: { baseUrl: undefined, api: "openai-completions", apiKey: "none", modelIds: [] },
          },
        ],
      },
    ]);
  });
});
