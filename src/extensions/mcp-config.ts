/**
 * MCP server configuration for pi-studio.
 *
 * The loader, the validator and the writer of the `/mcp` manager's changes are copied from pi
 * v1.5.2: pi coding-agent core/mcp-servers.ts, extensions/mcp/config.ts, extensions/mcp/index.ts
 * and utils/text.ts, which its package entry does not export. The validation of the `mcpServers`
 * fields that MCP clients share, mcpNamespace and isMcpServerOverride are imported from pi mcp's
 * package entry, which exports that validation as validateMcpServerConfig; it is imported as
 * validateMcpServerFields, as pi coding-agent imports it.
 *
 * Compared with v1.5.2 there are three behavioral differences. The first two come from the same
 * choice: a server without `exposure` is `direct` here, while pi CLI defaults to `codemode`.
 * - Reading: applyDirectExposureDefault gives a server without `exposure` the value `direct`.
 * - Writing: updateMcpServerConfig writes `exposure: "codemode"` as an explicit value instead of
 *   deleting the key, so the manager's choice of `codemode` is kept.
 * - A file that is not valid JSON: editMcpServers throws an Error that names the file and says so,
 *   with the SyntaxError as its `cause`; upstream lets the SyntaxError through. Neither writes.
 *
 * Drift check: compare each PARITY SOURCE range below with the v1.5.2 lines it names, ignoring
 * whitespace and line breaks. The ranges that differ on purpose are marked "pi-studio difference".
 * The other ranges differ from v1.5.2 only in names, comments and formatting, in what their PARITY
 * SOURCE comment says is written inline, and in isRecord, which two upstream files define and this
 * file defines once.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CONFIG_DIR_NAME,
  type LoadedMcpConfig,
  type McpExposure,
  type McpExtensionOptions,
  type McpServerConfig,
  type McpServerEntry,
} from "@earendil-works/pi-coding-agent";
import {
  isMcpServerOverride,
  mcpNamespace,
  validateMcpServerConfig as validateMcpServerFields,
} from "@earendil-works/pi-mcp";

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts MCP_EXPOSURES, MCP_EXPOSURE_ALIASES
// (v1.5.2 :63-66)
const MCP_EXPOSURES: readonly string[] = [
  "codemode",
  "deferred",
  "direct",
  "hidden",
] satisfies McpExposure[];

/** Older exposure names, accepted in configs and replaced by their current name when validated. */
const MCP_EXPOSURE_ALIASES: Readonly<Record<string, McpExposure>> = {
  "codemode-deferred": "codemode",
};

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts isClientMetadataDocumentCallback (v1.5.2
// :119-127)
/**
 * Whether pi's Client ID Metadata Documents list a redirect URI for the loopback `callbackUrl`:
 * they list `/callback` on localhost and 127.0.0.1, on any port. Without `callbackUrl`, pi uses
 * such a URI.
 */
function isClientMetadataDocumentCallback(callbackUrl: string | undefined): boolean {
  if (callbackUrl === undefined) return true;
  const url = new URL(callbackUrl);
  return url.hostname !== "[::1]" && url.pathname === "/callback";
}

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts isRecord (v1.5.2 :143-145).
// extensions/mcp/config.ts (:73-75) defines it again; this one definition serves both.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts isExposure, resolveExposureAlias,
// resolveExposureAliases (v1.5.2 :147-167)
function isExposure(value: unknown): value is McpExposure {
  return typeof value === "string" && MCP_EXPOSURES.includes(value);
}

/** The exposure an alias stands for; other values are returned unchanged. */
function resolveExposureAlias(value: unknown): unknown {
  return typeof value === "string" ? (MCP_EXPOSURE_ALIASES[value] ?? value) : value;
}

/** A copy of the server entry with exposure aliases replaced by their current names. */
function resolveExposureAliases(value: Record<string, unknown>): Record<string, unknown> {
  const { exposure, toolExposure } = value;
  const resolved: Record<string, unknown> = { ...value };
  if (exposure !== undefined) resolved.exposure = resolveExposureAlias(exposure);
  if (isRecord(toolExposure)) {
    resolved.toolExposure = Object.fromEntries(
      Object.entries(toolExposure).map(([tool, entry]) => [tool, resolveExposureAlias(entry)]),
    );
  }
  return resolved;
}

// PARITY SOURCE: pi coding-agent core/mcp-servers.ts checkExposures, LOOPBACK_HOSTS, checkAuth,
// validateMcpServerConfig (v1.5.2 :180-227)
/** Checks `exposure` and `toolExposure`, after aliases were resolved. Returns an error message. */
function checkExposures(entry: Record<string, unknown>): string | undefined {
  const { exposure, toolExposure } = entry;
  const exposures = MCP_EXPOSURES.map((value) => `"${value}"`).join(", ");
  if (exposure !== undefined && !isExposure(exposure))
    return `exposure must be one of ${exposures}`;
  if (toolExposure !== undefined) {
    if (!isRecord(toolExposure)) return "toolExposure must map tool names to exposures";
    for (const [tool, value] of Object.entries(toolExposure)) {
      if (!isExposure(value)) return `toolExposure "${tool}" must be one of ${exposures}`;
    }
  }
  return undefined;
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Checks `auth` of an HTTP server, which sends a provider's credential to `url`. Returns an error
 * message.
 */
function checkAuth(auth: unknown, url: string): string | undefined {
  if (auth === undefined) return undefined;
  if (!isRecord(auth) || typeof auth.provider !== "string" || !auth.provider) {
    return "auth.provider must be a provider name";
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && !LOOPBACK_HOSTS.includes(parsed.hostname)) {
    return "auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]";
  }
  return undefined;
}

/**
 * Validate one server entry of the `mcpServers` shape: the shared fields and pi's own. Returns a
 * copy of the config with exposure aliases resolved, or an error message.
 */
export function validateMcpServerConfig(name: string, raw: unknown): McpServerConfig | string {
  const result = validateMcpServerFields(name, isRecord(raw) ? resolveExposureAliases(raw) : raw, {
    checkMetadataDocumentCallback: (callbackUrl) =>
      isClientMetadataDocumentCallback(callbackUrl)
        ? undefined
        : 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback',
  });
  if (result.kind === "invalid") return result.error;
  const error =
    checkExposures(result.config) ??
    (result.kind === "http" ? checkAuth(result.config.auth, result.config.url) : undefined);
  if (error) return `server "${name}": ${error}`;
  // The cast holds because pi's fields were checked above, which the types cannot express.
  return result.config as McpServerConfig;
}

// PARITY SOURCE: pi coding-agent extensions/mcp/config.ts OVERRIDE_KEYS (v1.5.2 :71)
const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];

// PARITY SOURCE: pi coding-agent utils/text.ts stripBom (v1.5.2 :6-9), with splitBom (:1-4) written
// inline
/** Remove a leading UTF-8 byte order mark from decoded text. */
function stripBom(content: string): string {
  return content.startsWith("\uFEFF") ? content.slice(1) : content;
}

// PARITY SOURCE: pi coding-agent extensions/mcp/config.ts McpConfigState, readConfigFile (v1.5.2
// :77-131)
interface McpConfigState {
  servers: Map<string, McpServerEntry>;
  autoEnableCodemode?: boolean;
  errors: string[];
}

function readConfigFile(path: string, scope: "global" | "project", state: McpConfigState): void {
  const { servers, errors } = state;
  if (!existsSync(path)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(readFileSync(path, "utf8")));
  } catch (error) {
    errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    errors.push(`${path}: expected an object with an "mcpServers" object`);
    return;
  }
  if (typeof parsed.autoEnableCodemode === "boolean")
    state.autoEnableCodemode = parsed.autoEnableCodemode;
  else if (parsed.autoEnableCodemode !== undefined)
    errors.push(`${path}: autoEnableCodemode must be a boolean`);
  for (const [name, value] of Object.entries(parsed.mcpServers ?? {})) {
    if (scope === "project" && isRecord(value) && isMcpServerOverride(value)) {
      const base = servers.get(name);
      const extra = Object.keys(value).filter((key) => !OVERRIDE_KEYS.includes(key));
      if (!base) {
        errors.push(
          `${path}: server "${name}" needs "command" or "url", or a global server to override`,
        );
      } else if (extra.length > 0) {
        errors.push(
          `${path}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`,
        );
      } else {
        const config = validateMcpServerConfig(name, { ...base.config, ...value });
        if (typeof config === "string") errors.push(`${path}: ${config}`);
        else servers.set(name, { ...base, config, override: path });
      }
      continue;
    }
    const config = validateMcpServerConfig(name, value);
    if (typeof config === "string") {
      errors.push(`${path}: ${config}`);
      continue;
    }
    // Names that differ only in `-` and `_` would share a namespace.
    const clash = [...servers.keys()].find(
      (other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
    );
    if (clash) {
      errors.push(`${path}: server "${name}" conflicts with "${clash}"`);
      continue;
    }
    if (scope === "project" && "url" in config && config.auth) {
      errors.push(`${path}: server "${name}": auth is only allowed in the global mcp.json`);
      continue;
    }
    servers.set(name, { name, config, source: path, scope });
  }
}

// PARITY SOURCE: pi coding-agent extensions/mcp/config.ts loadMcpConfig (v1.5.2 :133-148)
/**
 * Load global and (when trusted) project MCP configuration. Disabled servers are included with
 * `enabled: false`, so they can be enabled again.
 */
export function loadMcpConfig(options: {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
}): LoadedMcpConfig {
  const state: McpConfigState = { servers: new Map(), errors: [] };
  readConfigFile(join(options.agentDir, "mcp.json"), "global", state);
  const projectConfig = options.projectTrusted
    ? join(options.cwd, CONFIG_DIR_NAME, "mcp.json")
    : undefined;
  if (projectConfig) readConfigFile(projectConfig, "project", state);
  return {
    servers: [...state.servers.values()],
    ...(state.autoEnableCodemode === undefined
      ? {}
      : { autoEnableCodemode: state.autoEnableCodemode }),
    errors: state.errors,
    ...(projectConfig ? { projectConfig } : {}),
  };
}

/**
 * pi-studio difference: servers whose `exposure` is missing become `direct`, so their tools are declared
 * to the model without codemode. An explicit `exposure` is kept. Applied after the global and project
 * files are merged, so loadMcpConfig above stays a verbatim copy.
 */
export function applyDirectExposureDefault(loaded: LoadedMcpConfig): LoadedMcpConfig {
  const withDefault = (entry: McpServerEntry): McpServerEntry =>
    entry.config.exposure === undefined
      ? { ...entry, config: { ...entry.config, exposure: "direct" } }
      : entry;
  return { ...loaded, servers: loaded.servers.map(withDefault) };
}

export function loadMcpConfigWithDirectDefault(
  options: Parameters<typeof loadMcpConfig>[0],
): LoadedMcpConfig {
  return applyDirectExposureDefault(loadMcpConfig(options));
}

/** What the `/mcp` manager changes in a server's entry: its `enabled` flag and its `exposure`. */
export type McpServerConfigPatch = Parameters<NonNullable<McpExtensionOptions["updateConfig"]>>[1];

// PARITY SOURCE: pi coding-agent extensions/mcp/config.ts updateMcpServerConfig (v1.5.2 :156-185)
/**
 * Change one server's settings in the `mcp.json` that defines or overrides it. With `override`, a
 * missing entry is added as an override. Overrides keep default values, since they replace the global
 * server's. Other content is kept; the file is rewritten with its indentation.
 */
export function updateMcpServerConfig(
  path: string,
  name: string,
  patch: McpServerConfigPatch,
  options: { override?: boolean } = {},
): void {
  editMcpServers(path, (servers, parsed) => {
    let server = servers?.[name];
    if (server === undefined && options.override) {
      server = {};
      parsed.mcpServers = { ...servers, [name]: server };
    }
    if (!isRecord(server)) throw new Error(`${path} does not define MCP server "${name}"`);
    const keepDefaults = isMcpServerOverride(server);
    if (patch.enabled !== undefined) {
      if (patch.enabled && !keepDefaults) delete server.enabled;
      else server.enabled = patch.enabled;
    }
    if (patch.exposure !== undefined) {
      // pi-studio difference: upstream deletes the key for `codemode` in the entry that defines the
      // server, because `codemode` is upstream's default. Here a missing key reads as `direct`
      // (applyDirectExposureDefault), so `codemode` is written like every other exposure.
      server.exposure = patch.exposure;
    }
    return true;
  });
}

// PARITY SOURCE: pi coding-agent extensions/mcp/config.ts editMcpServers (v1.5.2 :216-234)
/**
 * Read an `mcp.json` (an empty config when missing), let `edit` change its `mcpServers`, and write
 * it back with its indentation when `edit` returns true. Other content is kept.
 *
 * pi-studio difference: a file that is not valid JSON throws an Error that says so (the SyntaxError
 * is its `cause`). Upstream's editMcpServers lets the raw SyntaxError through; the loader reports
 * the same file in `errors`.
 */
function editMcpServers(
  path: string,
  edit: (servers: Record<string, unknown> | undefined, parsed: Record<string, unknown>) => boolean,
): void {
  const text = existsSync(path) ? stripBom(readFileSync(path, "utf8")) : undefined;
  let parsed: unknown;
  try {
    parsed = text === undefined ? {} : JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: mcp.json is not valid JSON; not writing over it`, { cause: error });
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    throw new Error(`${path}: expected an object with an "mcpServers" object`);
  }
  const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  if (!edit(servers, parsed)) return;
  const indent = (text && /^([ \t]+)\S/m.exec(text)?.[1]) || "  ";
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(parsed, null, indent)}\n`);
}

// PARITY SOURCE: pi coding-agent extensions/mcp/index.ts, the default of the updateConfig option
// (v1.5.2 :304-309)
/** The `updateConfig` option of createMcpExtension: saves a `/mcp` change to the server's config file. */
export function updateMcpConfigEntry(entry: McpServerEntry, patch: McpServerConfigPatch): void {
  updateMcpServerConfig(entry.override ?? entry.source, entry.name, patch, {
    override: entry.override !== undefined,
  });
}
