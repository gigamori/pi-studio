import { describe, expect, it } from "vitest";
import {
  createSettingReader,
  scopesIgnoredInWorkspace,
  type SettingInspection,
  type SettingsSource,
} from "./reader.ts";

function sourceOf(
  base: Record<string, SettingInspection>,
  folders: Record<string, SettingInspection>[] = [],
  ignored: string[] = [],
): SettingsSource {
  return {
    inspect: (key) => base[key],
    inspectInFolders: (key) => folders.map((folder) => folder[key]),
    isIgnoredInWorkspace: (key) => ignored.includes(key),
  };
}

describe("createSettingReader", () => {
  it("maps the global value to the user value and keeps the default", () => {
    const read = createSettingReader(
      sourceOf({ "btw.enabled": { defaultValue: false, globalValue: true } }),
    );
    expect(read("btw.enabled")).toEqual({
      userValue: true,
      defaultValue: false,
      overrideValues: [],
    });
  });

  it("collects the workspace value and every folder value that is set", () => {
    const read = createSettingReader(
      sourceOf({ "btw.enabled": { defaultValue: false, workspaceValue: true } }, [
        { "btw.enabled": { workspaceFolderValue: false } },
        { "btw.enabled": {} },
        { "btw.enabled": { workspaceFolderValue: true } },
      ]),
    );
    expect(read("btw.enabled").overrideValues).toEqual([true, false, true]);
  });

  it("ignores workspace values of a key whose scope VS Code ignores in a workspace", () => {
    const read = createSettingReader(
      sourceOf(
        { "subagent.explicitModels": { defaultValue: "", workspaceValue: "registry" } },
        [{ "subagent.explicitModels": { workspaceFolderValue: "registry" } }],
        ["subagent.explicitModels"],
      ),
    );
    expect(read("subagent.explicitModels").overrideValues).toEqual([]);
  });

  it("keeps an override that is false", () => {
    const read = createSettingReader(
      sourceOf({ "btw.enabled": { defaultValue: false, workspaceValue: false } }),
    );
    expect(read("btw.enabled").overrideValues).toEqual([false]);
  });

  it("treats an unknown key as unset", () => {
    const read = createSettingReader(sourceOf({}));
    expect(read("nope")).toEqual({
      userValue: undefined,
      defaultValue: undefined,
      overrideValues: [],
    });
  });
});

describe("scopesIgnoredInWorkspace", () => {
  it("lists machine and application scoped keys from one configuration object", () => {
    const ignored = scopesIgnoredInWorkspace({
      contributes: {
        configuration: {
          properties: {
            "pi.a": { scope: "machine" },
            "pi.b": { scope: "application" },
            "pi.c": { scope: "machine-overridable" },
            "pi.d": {},
          },
        },
      },
    });
    expect([...ignored].sort()).toEqual(["pi.a", "pi.b"]);
  });

  it("reads a configuration given as an array of sections", () => {
    const ignored = scopesIgnoredInWorkspace({
      contributes: {
        configuration: [
          { properties: { "pi.a": { scope: "machine" } } },
          { properties: { "pi.b": { scope: "machine" } } },
        ],
      },
    });
    expect([...ignored].sort()).toEqual(["pi.a", "pi.b"]);
  });

  it("returns nothing for a manifest without configuration", () => {
    expect(scopesIgnoredInWorkspace({}).size).toBe(0);
    expect(scopesIgnoredInWorkspace(undefined).size).toBe(0);
  });
});
