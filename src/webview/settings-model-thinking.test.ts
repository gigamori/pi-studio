// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ModelThinkingSection } from "./settings-model-thinking.ts";
import type {
  HostBoundMsg,
  ModelThinkingListInfo,
  ModelThinkingRowInfo,
  SettingsWriteOutcomeInfo,
} from "./protocol.ts";

function setup(showUntrustedNote?: boolean) {
  const posts: HostBoundMsg[] = [];
  const section = new ModelThinkingSection({
    postMsg: (m) => posts.push(m),
    ...(showUntrustedNote === undefined ? {} : { showUntrustedNote }),
  });
  document.body.appendChild(section.el);
  return { section, posts };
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

const PLAIN = model({ provider: "local", id: "plain-model", reasoning: false, levels: ["off"] });
const THINKER = model({ id: "thinker", globalLevel: "high", effectiveLevel: "high" });
const SONNET = model({ provider: "openrouter", id: "anthropic/claude-3.5-sonnet" });

function list(
  rows: ModelThinkingRowInfo[],
  extra: Partial<ModelThinkingListInfo> = {},
): ModelThinkingListInfo {
  return { rows, projectTrusted: true, unlistedOverrideCount: 0, loadErrors: [], ...extra };
}

function rowEl(section: ModelThinkingSection, key: string): HTMLElement {
  const el = section.el.querySelector<HTMLElement>(`.pi-settings-model[data-model="${key}"]`);
  if (!el) throw new Error(`no model row ${key}`);
  return el;
}

function names(section: ModelThinkingSection): string[] {
  return Array.from(section.el.querySelectorAll<HTMLElement>(".pi-settings-model")).map(
    (e) => e.dataset.model!,
  );
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text);
}

const OK: SettingsWriteOutcomeInfo = {
  ok: true,
  key: "modelThinkingLevels",
  reflect: "session-setter",
  priorErrors: [],
  warnings: [],
};

describe("ModelThinkingSection list", () => {
  it("shows a loading note until the host answers", () => {
    const { section } = setup();
    expect(section.el.textContent).toContain("Loading models");
  });

  it("draws one row per model, grouped by provider", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN, SONNET]));
    expect(names(section)).toEqual([
      "anthropic/thinker",
      "local/plain-model",
      "openrouter/anthropic/claude-3.5-sonnet",
    ]);
    const groups = Array.from(section.el.querySelectorAll(".pi-settings-group")).map(
      (g) => g.textContent,
    );
    expect(groups).toEqual(["anthropic", "local", "openrouter"]);
  });

  it("marks the model of the current session", () => {
    const { section } = setup();
    section.receive(list([{ ...THINKER, isCurrent: true }, PLAIN]));
    expect(rowEl(section, "anthropic/thinker").textContent).toContain("● thinker");
    expect(rowEl(section, "local/plain-model").textContent).not.toContain("●");
  });

  it("says no model is available when the list is empty", () => {
    const { section } = setup();
    section.receive(list([]));
    expect(section.el.textContent).toContain("No models are available");
  });

  it("shows why the models could not be listed", () => {
    const { section } = setup();
    section.receive(null, "registry unavailable");
    expect(section.el.textContent).toContain("registry unavailable");
  });

  it("counts overrides for models that are not available", () => {
    const { section } = setup();
    section.receive(list([THINKER], { unlistedOverrideCount: 2 }));
    expect(section.el.textContent).toContain("Overrides for models that are not available now: 2");
  });

  it("tells which level a model without an entry gets", () => {
    const { section } = setup();
    section.receive(list([THINKER], { defaultLevel: "low" }));
    expect(section.el.textContent).toContain("default thinking level: low");
    section.receive(list([THINKER]));
    expect(section.el.textContent).toContain("keeps the session's current level");
  });
});

describe("ModelThinkingSection search", () => {
  it("narrows the list by a part of the id or the provider, ignoring case", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN, SONNET]));
    const search = section.el.querySelector<HTMLInputElement>("input")!;
    search.value = "PLAIN";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(names(section)).toEqual(["local/plain-model"]);
    const again = section.el.querySelector<HTMLInputElement>("input")!;
    again.value = "openrouter";
    again.dispatchEvent(new Event("input", { bubbles: true }));
    expect(names(section)).toEqual(["openrouter/anthropic/claude-3.5-sonnet"]);
  });

  it("says when nothing matches and keeps the query across a refresh", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    const search = () => section.el.querySelector<HTMLInputElement>("input")!;
    search().value = "zzz";
    search().dispatchEvent(new Event("input", { bubbles: true }));
    expect(section.el.textContent).toContain("No matches");
    section.receive(list([THINKER, PLAIN]));
    expect(search().value).toBe("zzz");
    expect(names(section)).toEqual([]);
  });
});

describe("ModelThinkingSection level select", () => {
  it("offers exactly the levels of the model", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN]));
    const options = (key: string) =>
      Array.from(rowEl(section, key).querySelectorAll("option")).map((o) => o.value);
    expect(options("anthropic/thinker")).toEqual(THINKER.levels);
    expect(options("local/plain-model")).toEqual(["off"]);
  });

  it("selects the saved level and nothing for a model without one", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN]));
    expect(rowEl(section, "anthropic/thinker").querySelector("select")!.value).toBe("high");
    expect(rowEl(section, "local/plain-model").querySelector("select")!.selectedIndex).toBe(-1);
  });

  it("sends a set message for the chosen level and never a model switch", () => {
    const { section, posts } = setup();
    section.receive(list([THINKER, PLAIN]));
    const select = rowEl(section, "anthropic/thinker").querySelector("select")!;
    select.value = "low";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(posts).toEqual([
      { kind: "model_thinking_set", provider: "anthropic", modelId: "thinker", level: "low" },
    ]);
    expect(posts.some((m) => m.kind === "apply_model")).toBe(false);
  });

  it("keeps the chosen level on screen and locks the row until the result", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    const select = () => rowEl(section, "anthropic/thinker").querySelector("select")!;
    select().value = "low";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    expect(select().value).toBe("low");
    expect(select().disabled).toBe(true);
    section.receiveResult("anthropic", "thinker", OK);
    expect(select().disabled).toBe(false);
    expect(rowEl(section, "anthropic/thinker").textContent).toContain("Saved.");
  });

  it("shows the project settings file read error as a warning next to Saved", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult("anthropic", "thinker", {
      ...OK,
      layerWarnings: [
        { scope: "project", path: "/work/.pi/settings.json", message: "Unexpected token" },
      ],
    });
    const row = rowEl(section, "anthropic/thinker");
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

  it("shows a failure that lists only project errors with the host message and the errors", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult("anthropic", "thinker", {
      ok: false,
      key: "modelThinkingLevels",
      reason: "write-failed",
      message: "settings.json was not written: Unexpected token",
      errors: [{ scope: "project", path: "/work/.pi/settings.json", message: "Unexpected token" }],
    });
    const text = rowEl(section, "anthropic/thinker").textContent ?? "";
    expect(text).toContain("settings.json was not written: Unexpected token");
    expect(text).toContain("project /work/.pi/settings.json: Unexpected token");
    expect(text).not.toContain("may already hold");
  });

  it("explains a saved level the model does not support without offering it", () => {
    const { section } = setup();
    section.receive(list([model({ id: "old", levels: ["off", "low"], globalLevel: "xhigh" })]));
    const el = rowEl(section, "anthropic/old");
    expect(el.textContent).toContain('"xhigh" is not supported');
    expect(Array.from(el.querySelectorAll("option")).map((o) => o.value)).toEqual(["off", "low"]);
    expect(el.querySelector("select")!.selectedIndex).toBe(-1);
  });
});

describe("ModelThinkingSection results", () => {
  it("forgets what earlier writes reported and keeps the list", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult(THINKER.provider, THINKER.id, {
      ...OK,
      warnings: ["an earlier warning"],
    });
    expect(section.el.textContent).toContain("an earlier warning");
    section.clearResults();
    expect(section.el.textContent).not.toContain("an earlier warning");
    expect(section.el.textContent).toContain(THINKER.id);
  });
});

describe("ModelThinkingSection clear", () => {
  it("shows the clear button only on a model with a saved global level", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN, SONNET]));
    expect(btn(rowEl(section, "anthropic/thinker"), "Clear")).toBeDefined();
    expect(btn(rowEl(section, "local/plain-model"), "Clear")).toBeUndefined();
    expect(btn(rowEl(section, "openrouter/anthropic/claude-3.5-sonnet"), "Clear")).toBeUndefined();
  });

  it("sends a clear message and never a model switch", () => {
    const { section, posts } = setup();
    section.receive(list([THINKER]));
    btn(rowEl(section, "anthropic/thinker"), "Clear")!.click();
    expect(posts).toEqual([
      { kind: "model_thinking_clear", provider: "anthropic", modelId: "thinker" },
    ]);
  });
});

describe("ModelThinkingSection project layer", () => {
  it("flags only the model a trusted workspace decides, with the level it sets", () => {
    const { section } = setup();
    section.receive(
      list([{ ...THINKER, projectLevel: "low", effectiveLevel: "low" }, model({ id: "other" })]),
    );
    expect(rowEl(section, "anthropic/thinker").textContent).toContain(
      "Trusted workspace .pi/settings.json value takes precedence (low)",
    );
    expect(rowEl(section, "anthropic/other").textContent).not.toContain("takes precedence");
  });

  it("keeps the clear button and the global level of a model the workspace decides", () => {
    const { section } = setup();
    section.receive(list([{ ...THINKER, projectLevel: "low", effectiveLevel: "low" }]));
    expect(btn(rowEl(section, "anthropic/thinker"), "Clear")).toBeDefined();
    expect(rowEl(section, "anthropic/thinker").querySelector("select")!.value).toBe("high");
  });

  it("says once that the project layer is not read when the workspace is untrusted", () => {
    const { section } = setup();
    section.receive(list([THINKER, PLAIN], { projectTrusted: false }));
    const count = (section.el.textContent ?? "").split("are not read").length - 1;
    expect(count).toBe(1);
  });

  it("stays quiet about it when the panel shows it already", () => {
    const { section } = setup(false);
    section.receive(list([THINKER], { projectTrusted: false }));
    expect(names(section)).toEqual(["anthropic/thinker"]);
    expect(section.el.textContent).not.toContain("are not read");
  });

  it("does not mention it in a trusted workspace", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    expect(names(section)).toEqual(["anthropic/thinker"]);
    expect(section.el.textContent).not.toContain("are not read");
  });
});

describe("ModelThinkingSection results", () => {
  it("shows the reason a write failed next to the model", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult("anthropic", "thinker", {
      ok: false,
      key: "modelThinkingLevels",
      reason: "unsupported-level",
      message: 'anthropic/thinker does not support thinking level "max"',
      errors: [],
    });
    expect(rowEl(section, "anthropic/thinker").textContent).toContain(
      'does not support thinking level "max"',
    );
  });

  it("lists the settings read errors the host reported, with the layer and the file", () => {
    const { section } = setup();
    section.receive(
      list([THINKER], {
        loadErrors: [
          { scope: "global", path: "/agent/settings.json", message: "Unexpected token" },
        ],
      }),
    );
    expect(section.el.textContent).toContain("global /agent/settings.json: Unexpected token");
  });

  it("shows a project layer read error as a warning and a global layer read error as an error", () => {
    const { section } = setup();
    section.receive(
      list([THINKER], {
        loadErrors: [
          { scope: "project", path: "/work/.pi/settings.json", message: "first" },
          { scope: "global", path: "/agent/settings.json", message: "second" },
        ],
      }),
    );
    const notes = (selector: string) =>
      Array.from(section.el.querySelectorAll(selector)).map((el) => el.textContent);
    expect(notes(".pi-settings-note--warn")).toEqual(["project /work/.pi/settings.json: first"]);
    expect(notes(".pi-settings-note--error")).toEqual(["global /agent/settings.json: second"]);
  });

  it("shows the warnings and the earlier failures a successful write carried", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult("anthropic", "thinker", {
      ...OK,
      warnings: ["A warning from the host."],
      priorErrors: [{ scope: "global", path: "/agent/settings.json", message: "lock timeout" }],
    });
    const row = rowEl(section, "anthropic/thinker");
    expect(row.textContent).toContain("Saved.");
    expect(row.textContent).toContain("A warning from the host.");
    expect(row.textContent).toContain(
      "Earlier write failed: global /agent/settings.json: lock timeout",
    );
    const warnings = Array.from(row.querySelectorAll(".pi-settings-note--warn")).map(
      (el) => el.textContent,
    );
    expect(warnings).toEqual([
      "A warning from the host.",
      "Earlier write failed: global /agent/settings.json: lock timeout",
    ]);
  });

  it("forgets results and the query when it is reset", () => {
    const { section } = setup();
    section.receive(list([THINKER]));
    section.receiveResult("anthropic", "thinker", OK);
    section.reset();
    section.receive(list([THINKER]));
    expect(rowEl(section, "anthropic/thinker").textContent).not.toContain("Saved.");
  });
});
