/**
 * MCP transports for pi-studio.
 *
 * createDefaultTransport and the config value resolution are copied from pi coding-agent, which does
 * not export them. The upstream version each copied range matches:
 *   - command execution (executeWithConfiguredShell): v1.8.0 (867444aa6), which adds the env transport
 *     for a Windows bash command; v1.1.0 (abe508e1b) has only the argv and stdin transports.
 *   - template parsing, expandHome, createDefaultTransport: v1.1.0 (abe508e1b); the same text in v1.8.0.
 * The only behavioral difference is the environment of a
 * stdio server: it receives a short inherited list (getInheritedEnvironment) plus the server's own
 * `env` values, never the whole host environment. pi CLI passes the whole host environment.
 *
 * Drift check: compare each PARITY SOURCE range below with upstream, ignoring whitespace.
 */

import { execSync, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  getShellConfig,
  type McpServerEntry,
  SHELL_COMMAND_ENV_VAR,
} from "@earendil-works/pi-coding-agent";
import {
  type AuthProvider,
  type McpTransport,
  StdioTransport,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";

// PARITY SOURCE: pi coding-agent core/resolve-config-value.ts (template parsing)
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

type TemplatePart = { type: "literal"; value: string } | { type: "env"; name: string };

type ConfigValueReference =
  | { type: "command"; config: string }
  | { type: "template"; parts: TemplatePart[] };

function appendLiteral(parts: TemplatePart[], value: string): void {
  if (!value) return;
  const previousPart = parts[parts.length - 1];
  if (previousPart?.type === "literal") {
    previousPart.value += value;
    return;
  }
  parts.push({ type: "literal", value });
}

function parseConfigValueTemplate(config: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let index = 0;

  while (index < config.length) {
    const dollarIndex = config.indexOf("$", index);
    if (dollarIndex < 0) {
      appendLiteral(parts, config.slice(index));
      break;
    }

    appendLiteral(parts, config.slice(index, dollarIndex));
    const nextChar = config[dollarIndex + 1];

    if (nextChar === "$" || nextChar === "!") {
      appendLiteral(parts, nextChar);
      index = dollarIndex + 2;
      continue;
    }

    if (nextChar === "{") {
      const endIndex = config.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        appendLiteral(parts, "$");
        index = dollarIndex + 1;
        continue;
      }

      const name = config.slice(dollarIndex + 2, endIndex);
      if (ENV_VAR_NAME_RE.test(name)) {
        parts.push({ type: "env", name });
      } else {
        appendLiteral(parts, config.slice(dollarIndex, endIndex + 1));
      }
      index = endIndex + 1;
      continue;
    }

    const match = config.slice(dollarIndex + 1).match(ENV_VAR_NAME_PREFIX_RE);
    if (match) {
      parts.push({ type: "env", name: match[0] });
      index = dollarIndex + 1 + match[0].length;
      continue;
    }

    appendLiteral(parts, "$");
    index = dollarIndex + 1;
  }

  return parts;
}

function parseConfigValueReference(config: string): ConfigValueReference {
  if (config.startsWith("!")) {
    return { type: "command", config };
  }

  return { type: "template", parts: parseConfigValueTemplate(config) };
}

function resolveEnvConfigValue(name: string, env?: Record<string, string>): string | undefined {
  return env?.[name] || process.env[name] || undefined;
}

function getTemplateEnvVarNames(parts: TemplatePart[]): string[] {
  const names: string[] = [];
  for (const part of parts) {
    if (part.type !== "env" || names.includes(part.name)) continue;
    names.push(part.name);
  }
  return names;
}

function resolveTemplate(parts: TemplatePart[], env?: Record<string, string>): string | undefined {
  let resolved = "";
  for (const part of parts) {
    if (part.type === "literal") {
      resolved += part.value;
      continue;
    }
    const envValue = resolveEnvConfigValue(part.name, env);
    if (envValue === undefined) return undefined;
    resolved += envValue;
  }
  return resolved;
}

export function getConfigValueEnvVarNames(config: string): string[] {
  const reference = parseConfigValueReference(config);
  return reference.type === "template" ? getTemplateEnvVarNames(reference.parts) : [];
}

export function getMissingConfigValueEnvVarNames(
  config: string,
  env?: Record<string, string>,
): string[] {
  return getConfigValueEnvVarNames(config).filter(
    (name) => resolveEnvConfigValue(name, env) === undefined,
  );
}

// PARITY SOURCE: pi coding-agent core/resolve-config-value.ts (command execution and uncached resolution), v1.8.0 (867444aa6).
// The cached executeCommand and its result map are not copied: MCP never caches command results.
function executeWithConfiguredShell(command: string): {
  executed: boolean;
  value: string | undefined;
} {
  try {
    const { shell, args, commandTransport } = getShellConfig();
    const transport = commandTransport ?? "argv";
    const commandFromStdin = transport === "stdin";
    const result = spawnSync(shell, transport === "argv" ? [...args, command] : args, {
      encoding: "utf-8",
      env: transport === "env" ? { ...process.env, [SHELL_COMMAND_ENV_VAR]: command } : undefined,
      input: commandFromStdin ? command : undefined,
      timeout: 10000,
      stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "ignore"],
      shell: false,
      windowsHide: true,
    });

    if (result.error) {
      const error = result.error as NodeJS.ErrnoException;
      if (error.code === "ENOENT") {
        return { executed: false, value: undefined };
      }
      return { executed: true, value: undefined };
    }

    if (result.status !== 0) {
      return { executed: true, value: undefined };
    }

    const value = (result.stdout ?? "").trim();
    return { executed: true, value: value || undefined };
  } catch {
    return { executed: false, value: undefined };
  }
}

function executeWithDefaultShell(command: string): string | undefined {
  try {
    const output = execSync(command, {
      encoding: "utf-8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output.trim() || undefined;
  } catch {
    return undefined;
  }
}

function executeCommandUncached(commandConfig: string): string | undefined {
  const command = commandConfig.slice(1);
  return process.platform === "win32"
    ? (() => {
        const configuredResult = executeWithConfiguredShell(command);
        return configuredResult.executed
          ? configuredResult.value
          : executeWithDefaultShell(command);
      })()
    : executeWithDefaultShell(command);
}

/**
 * Resolve all header values using the same resolution logic as API keys.
 */
export function resolveConfigValueUncached(
  config: string,
  env?: Record<string, string>,
): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    return executeCommandUncached(reference.config);
  }
  return resolveTemplate(reference.parts, env);
}

export function resolveConfigValueOrThrow(
  config: string,
  description: string,
  env?: Record<string, string>,
): string {
  const resolvedValue = resolveConfigValueUncached(config, env);
  if (resolvedValue !== undefined) {
    return resolvedValue;
  }

  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    throw new Error(
      `Failed to resolve ${description} from shell command: ${reference.config.slice(1)}`,
    );
  }

  if (reference.type === "template") {
    const missingEnvVars = getMissingConfigValueEnvVarNames(config, env);
    if (missingEnvVars.length === 1) {
      throw new Error(
        `Failed to resolve ${description} from environment variable: ${missingEnvVars[0]}`,
      );
    }
    if (missingEnvVars.length > 1) {
      throw new Error(
        `Failed to resolve ${description} from environment variables: ${missingEnvVars.join(", ")}`,
      );
    }
  }

  throw new Error(`Failed to resolve ${description}`);
}

export function resolveHeadersOrThrow(
  headers: Record<string, string> | undefined,
  description: string,
  env?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = resolveConfigValueOrThrow(value, `${description} header "${key}"`, env);
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

// PARITY SOURCE: pi coding-agent extensions/mcp/runtime.ts (expandHome)
/** `~` and `~/…` (also `~\…` on Windows) name the home directory, like in a shell. */
function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
    return join(homedir(), value.slice(2));
  }
  return value;
}

/**
 * pi-studio difference: environment variables a stdio server inherits from the host. Copied from
 * @modelcontextprotocol/sdk dist/esm/client/stdio.js (DEFAULT_INHERITED_ENV_VARS and
 * getDefaultEnvironment), which pi-mcp used before. They are copied as values, not imported, so this
 * module does not depend on the SDK.
 */
export const INHERITED_ENV_VARS_WIN32: readonly string[] = [
  "APPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "PATH",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERNAME",
  "USERPROFILE",
  "PROGRAMFILES",
];

export const INHERITED_ENV_VARS_POSIX: readonly string[] = [
  "HOME",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "USER",
];

export function getInheritedEnvironment(
  platform: NodeJS.Platform,
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of platform === "win32" ? INHERITED_ENV_VARS_WIN32 : INHERITED_ENV_VARS_POSIX) {
    const value = source[key];
    if (value === undefined) continue;
    if (value.startsWith("()")) continue;
    env[key] = value;
  }
  return env;
}

// PARITY SOURCE: pi coding-agent extensions/mcp/runtime.ts createDefaultTransport.
// Difference: the stdio branch passes inheritEnv: false and a whitelisted env (see getInheritedEnvironment).
export function createDefaultTransport(
  entry: McpServerEntry,
  cwd: string,
  authProvider: AuthProvider | undefined,
): McpTransport {
  const { config, name } = entry;
  if ("url" in config) {
    return new StreamableHttpTransport({
      url: config.url,
      headers: resolveHeadersOrThrow(config.headers, `MCP server "${name}"`),
      authProvider,
    });
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(config.env ?? {})) {
    env[key] = resolveConfigValueOrThrow(value, `MCP server "${name}" env "${key}"`);
  }
  return new StdioTransport({
    command: expandHome(config.command),
    args: config.args?.map(expandHome),
    cwd: resolve(cwd, expandHome(config.cwd ?? ".")),
    env: { ...getInheritedEnvironment(process.platform, process.env), ...env },
    inheritEnv: false,
    stderr: "pipe",
  });
}
