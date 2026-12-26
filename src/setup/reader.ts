import type { SettingReader } from "./plan.ts";

export interface SettingInspection {
  readonly defaultValue?: unknown;
  readonly globalValue?: unknown;
  readonly workspaceValue?: unknown;
  readonly workspaceFolderValue?: unknown;
}

export interface SettingsSource {
  /** Inspection of a key relative to the "pi" section, without a resource. */
  inspect(key: string): SettingInspection | undefined;
  /** One inspection per workspace folder, each taken with that folder as the resource. */
  inspectInFolders(key: string): readonly (SettingInspection | undefined)[];
  /** True for a key whose scope makes VS Code ignore workspace values. */
  isIgnoredInWorkspace(key: string): boolean;
}

export function createSettingReader(source: SettingsSource): SettingReader {
  return (key) => {
    const base = source.inspect(key);
    const overrideValues = source.isIgnoredInWorkspace(key)
      ? []
      : [base?.workspaceValue, ...source.inspectInFolders(key).map((i) => i?.workspaceFolderValue)]
          .filter((value) => value !== undefined)
          .map((value) => value as unknown);
    return {
      userValue: base?.globalValue,
      defaultValue: base?.defaultValue,
      overrideValues,
    };
  };
}

export function scopesIgnoredInWorkspace(manifest: unknown): ReadonlySet<string> {
  const ignored = new Set<string>();
  const configuration = (manifest as { contributes?: { configuration?: unknown } } | undefined)
    ?.contributes?.configuration;
  const sections = Array.isArray(configuration) ? configuration : [configuration];
  for (const section of sections) {
    const properties = (section as { properties?: Record<string, { scope?: unknown }> } | undefined)
      ?.properties;
    if (!properties) continue;
    for (const [name, definition] of Object.entries(properties)) {
      if (definition.scope === "machine" || definition.scope === "application") {
        ignored.add(name);
      }
    }
  }
  return ignored;
}
