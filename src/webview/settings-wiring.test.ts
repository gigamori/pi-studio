// @vitest-environment happy-dom
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXPECTED_HANDLED_KINDS, KIND_OWNER } from "./webview-entry.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const entrySource = fs.readFileSync(path.join(here, "webview-entry.ts"), "utf-8");

const settingsKinds = Object.entries(KIND_OWNER)
  .filter(([, owner]) => owner === "settings")
  .map(([kind]) => kind);

describe("settings panel wiring in the WebView entry", () => {
  it("owns exactly the five settings kinds the host sends", () => {
    expect(settingsKinds.sort()).toEqual([
      "decision_server_check_result",
      "model_thinking_result",
      "model_thinking_state",
      "settings_state",
      "settings_write_result",
    ]);
    for (const kind of settingsKinds) expect(EXPECTED_HANDLED_KINDS.has(kind)).toBe(true);
  });

  it("registers a bus handler for every settings kind", () => {
    expect(settingsKinds).toHaveLength(5);
    for (const kind of settingsKinds) {
      expect(entrySource, kind).toContain(`bus.register("${kind}"`);
    }
  });

  it("builds the panel and puts it in the root next to the other panels", () => {
    expect(entrySource).toContain("settingsPanel = new SettingsPanel(");
    expect(entrySource).toContain("root.appendChild(settingsPanel.el);");
  });

  it("filters the picker with the predicate the settings list uses", () => {
    expect(entrySource).toContain("matchText: modelMatchesQuery,");
  });
});
