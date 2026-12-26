import * as fs from "node:fs";
import * as path from "node:path";
import * as YAML from "yaml";
import { platform } from "./core/platform.ts";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrust } from "./project-trust.ts";

export interface ModeEntry {
  aliases?: string[];
  body: string;
}

export interface RoleModeConfig {
  meta: string;
  common: string;
  modes: Record<string, ModeEntry>;
}

interface PartialConfig {
  meta?: unknown;
  common?: unknown;
  modes?: Record<string, unknown>;
}

function isPartialConfig(value: unknown): value is PartialConfig {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isModeEntry(value: unknown): value is ModeEntry {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { aliases?: unknown; body?: unknown };
  if (typeof v.body !== "string") return false;
  if (v.aliases !== undefined) {
    if (!Array.isArray(v.aliases)) return false;
    if (!v.aliases.every((a) => typeof a === "string")) return false;
  }
  return true;
}

function mergeM1(base: PartialConfig, overlay: PartialConfig): PartialConfig {
  return {
    meta: overlay.meta ?? base.meta,
    common: overlay.common ?? base.common,
    modes: { ...base.modes, ...overlay.modes },
  };
}

function validate(config: PartialConfig): RoleModeConfig | null {
  const meta = typeof config.meta === "string" ? config.meta.trim() : "";
  const common = typeof config.common === "string" ? config.common : "";
  const rawModes = config.modes ?? {};
  const modes: Record<string, ModeEntry> = {};
  for (const [name, entry] of Object.entries(rawModes)) {
    if (isModeEntry(entry)) modes[name] = entry;
  }
  if (meta.length === 0) return null;
  if (Object.keys(modes).length === 0) return null;
  return { meta, common, modes };
}

export interface LoadOptions {
  /**
   * Absolute path to the bundled `default-modes.yaml` (shipped inside the
   * pi-studio vsix at `dist/role-mode/default-modes.yaml`). Used as the first
   * lookup tier so the role-mode UI works without a separate
   * `~/.pi/agent/extensions/role-mode/` install.
   */
  defaultsPath?: string;
}

export function loadRoleModeConfig(cwd: string, opts?: LoadOptions): RoleModeConfig | null {
  const agentDir = getAgentDir();
  const paths: string[] = [];
  if (opts?.defaultsPath) paths.push(opts.defaultsPath);
  paths.push(path.join(agentDir, "extensions", "role-mode", "modes.yaml"));
  // Gate B (project-scope .pi/extensions): withhold project-defined modes in an
  // untrusted workspace (project-trust-gate design §3 — .pi/extensions is a
  // trust-requiring resource). Bundled defaults + user/global tiers still load.
  if (getProjectTrust(cwd)) {
    paths.push(path.join(cwd, ".pi", "extensions", "role-mode", "modes.yaml"));
  }

  let merged: PartialConfig = {};
  let foundAny = false;
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    foundAny = true;
    try {
      const parsed: unknown = YAML.parse(fs.readFileSync(p, "utf-8"));
      if (!isPartialConfig(parsed)) {
        platform().ui.notify("warning", `[role-mode] ${p} is not a YAML mapping; skipping.`);
        continue;
      }
      merged = mergeM1(merged, parsed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      platform().ui.notify("warning", `[role-mode] Failed to parse ${p}: ${msg}`);
    }
  }

  if (!foundAny) return null;
  return validate(merged);
}

export function listAllModeEntries(config: RoleModeConfig): { value: string; label: string }[] {
  const names = Object.keys(config.modes).sort();
  return names.map((n) => {
    const aliases = config.modes[n]?.aliases;
    const label = aliases?.length ? `${n} / ${aliases.join(" / ")}` : n;
    return { value: n, label };
  });
}
