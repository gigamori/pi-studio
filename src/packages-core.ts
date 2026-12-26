/**
 * Pure parts of the package UI (`packages-controller.ts`): which package source strings the UI
 * accepts, what to call a package in a dialog, and how a one-off `--ignore-scripts` install is
 * built. No vscode import and no SDK runtime import, so everything here is unit-testable.
 */

import { isAbsolute, resolve } from "node:path";

export type PackageSourceKind = "npm" | "git" | "https" | "local";

export type PackageSourceCheck =
  | { ok: true; source: string; kind: PackageSourceKind; name: string }
  | { ok: false; reason: string };

export const PACKAGE_SOURCE_FORMS =
  "npm:<name>[@version], git:<host>/<owner>/<repo>[@ref], https://<host>/<path>, or a local path starting with ./, /, ~/ or a drive letter (spaces are allowed in a local path; no .. segments)";

const SHELL_SIGNIFICANT = '&|<>^"%';
const NPM_NAME = /^(@[A-Za-z0-9][\w.~-]*\/)?[A-Za-z0-9][\w.~-]*$/;
const NPM_VERSION = /^[A-Za-z0-9._+~-]+$/;
const GIT_REST = /^[A-Za-z0-9._~@:/+-]+$/;
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** A path form the UI takes as a local folder: absolute, relative to the working directory, or under home. */
function hasLocalPathForm(source: string): boolean {
  const isAbsolute = source.startsWith("/") || DRIVE_PATH.test(source);
  const isRelative = source.startsWith("./") || source.startsWith(".\\");
  const isHome = source.startsWith("~/") || source.startsWith("~\\");
  return isAbsolute || isRelative || isHome;
}

function fail(reason: string): PackageSourceCheck {
  return { ok: false, reason };
}

/**
 * The first character that may not appear in a source string, or undefined. A plain space (U+0020)
 * is allowed when `allowSpace` is set; every other space and control character stays refused.
 */
function forbiddenCharacter(source: string, allowSpace: boolean): string | undefined {
  for (const ch of source) {
    if (allowSpace && ch === " ") continue;
    const code = ch.codePointAt(0) ?? 0;
    const isControl = code <= 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
    if (isControl || /\s/u.test(ch) || SHELL_SIGNIFICANT.includes(ch)) return ch;
  }
  return undefined;
}

function describeCharacter(ch: string, allowSpace: boolean): string {
  const code = ch.codePointAt(0) ?? 0;
  const isControl = code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
  if (isControl) return allowSpace ? "a control character" : "a space or control character";
  if (code === 0x20 || /\s/u.test(ch)) {
    return allowSpace ? "a space other than a plain space" : "a space or control character";
  }
  return `"${ch}"`;
}

function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]+/).includes("..");
}

function lastSegment(path: string): string {
  const segments = path.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? path;
}

function stripGitSuffix(name: string): string {
  return name.replace(/\.git$/i, "");
}

/**
 * Accept only the four forms the package UI offers. A source string is handed to npm, git or the
 * file system, and on Windows an npm `.cmd` shim runs through `cmd.exe`, so anything outside these
 * forms (a leading `-`, embedded credentials, spaces, `cmd.exe` metacharacters, a `..` segment) is
 * refused instead of passed along. This is a subset of what the SDK's own source parser takes.
 *
 * A local folder is the one form that may contain plain spaces (`C:/Program Files/pkg`): the SDK
 * installs it by checking that the folder exists and listing it in settings.json, and never passes it to
 * npm, git or a shell. Control characters, other kinds of space and the `cmd.exe` metacharacters stay
 * refused there too.
 */
export function checkPackageSource(input: string): PackageSourceCheck {
  const source = input.trim();
  if (source.length === 0) return fail("Enter a package source.");
  const isLocalPath = hasLocalPathForm(source);
  const bad = forbiddenCharacter(source, isLocalPath);
  if (bad !== undefined) {
    return fail(`A package source cannot contain ${describeCharacter(bad, isLocalPath)}.`);
  }

  if (source.startsWith("npm:")) {
    const spec = source.slice("npm:".length);
    if (spec.length === 0) return fail("Enter a package name after npm:.");
    const at = spec.lastIndexOf("@");
    const hasVersion = at > 0;
    const name = hasVersion ? spec.slice(0, at) : spec;
    const version = hasVersion ? spec.slice(at + 1) : undefined;
    if (!NPM_NAME.test(name)) return fail(`"${name}" is not an npm package name.`);
    if (version !== undefined && !NPM_VERSION.test(version)) {
      return fail(`"${version}" is not a version or tag. Use an exact version or a tag.`);
    }
    return { ok: true, source, kind: "npm", name };
  }

  if (source.startsWith("git:")) {
    const rest = source.slice("git:".length);
    if (!GIT_REST.test(rest) || rest.startsWith("-") || !rest.includes("/")) {
      return fail("Use git:<host>/<owner>/<repo>, optionally followed by @<ref>.");
    }
    if (hasParentSegment(rest)) return fail("A package source cannot contain a .. segment.");
    const withoutRef = rest.replace(/@[^/@]+$/, "");
    return { ok: true, source, kind: "git", name: stripGitSuffix(lastSegment(withoutRef)) };
  }

  if (source.startsWith("https://")) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return fail("That is not a valid https URL.");
    }
    if (url.protocol !== "https:" || url.hostname.length === 0) {
      return fail("That is not a valid https URL.");
    }
    if (url.username.length > 0 || url.password.length > 0) {
      return fail("A package source cannot carry credentials in the URL.");
    }
    if (hasParentSegment(source.slice("https://".length))) {
      return fail("A package source cannot contain a .. segment.");
    }
    const name = stripGitSuffix(lastSegment(url.pathname));
    if (name.length === 0) return fail("The URL does not name a repository.");
    return { ok: true, source, kind: "https", name };
  }

  if (isLocalPath) {
    if (source.startsWith("//") || source.startsWith("\\\\")) {
      return fail("A network share path is not supported. Use a drive letter or a local folder.");
    }
    if (hasParentSegment(source)) return fail("A package source cannot contain a .. segment.");
    return { ok: true, source, kind: "local", name: lastSegment(source) };
  }

  return fail(`Use ${PACKAGE_SOURCE_FORMS}.`);
}

const OTHER_SOURCE_PREFIXES = ["npm:", "git:", "http:", "https:", "ssh:"];

/**
 * Whether the SDK reads a source saved in settings.json as a folder: it does for everything that does
 * not start with the prefix of an npm, git or URL source. The saved text is not a string
 * `checkPackageSource` takes: the SDK saves a folder relative to the base directory of its settings,
 * so it can start with `..` or have no prefix at all. A saved `git:` or URL text that the SDK cannot
 * parse as a repository is a folder to the SDK and is not recognised here.
 */
export function isLocalConfiguredSource(source: string): boolean {
  const trimmed = source.trim();
  return !OTHER_SOURCE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * The source to give the SDK's `removeAndPersist` for a package that `listConfiguredPackages` returned.
 * The SDK finds the saved entry by resolving the saved text against the base directory of its settings
 * and the argument against the working directory, so a folder saved as a relative path matches itself
 * only when it is given as an absolute path. npm and git sources are given as they are saved.
 */
export function sourceForSdkMatch(
  pkg: { source: string; installedPath?: string },
  baseDir: string,
): string {
  if (!isLocalConfiguredSource(pkg.source)) return pkg.source;
  if (pkg.installedPath) return pkg.installedPath;
  const trimmed = pkg.source.trim();
  if (isAbsolute(trimmed) || trimmed.startsWith("~") || trimmed.startsWith("file:")) {
    return pkg.source;
  }
  return resolve(baseDir, trimmed);
}

/** What to call a configured package in a dialog: its package or repository name, or its folder. */
export function packageDisplayName(source: string): string {
  const checked = checkPackageSource(source);
  if (checked.ok) return checked.name;
  return source.trim().replace(/^[a-z]+:/i, "") || source;
}

function commandWord(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token;
  return base.toLowerCase().replace(/\.(cmd|exe|cjs|mjs|js)$/, "");
}

/**
 * Whether a one-off `--ignore-scripts` is offered for the configured `npmCommand`. The flag is
 * put in front of the subcommand, which is verified for npm only (`npm --ignore-scripts install`
 * skips dependency scripts). For pnpm, bun and any other launcher the placement is not verified,
 * and a flag that is silently ignored would break the promise of the choice, so it is not offered.
 */
export function supportsIgnoreScripts(npmCommand: readonly string[] | undefined): boolean {
  if (!npmCommand || npmCommand.length === 0) return true;
  const words = npmCommand.map(commandWord);
  if (words.some((word) => word === "pnpm" || word === "bun" || word === "yarn")) return false;
  return words.some((word) => word === "npm" || word === "npm-cli");
}

/** The `npmCommand` of an install that must not run package scripts: the configured one plus the flag. */
export function withIgnoreScriptsCommand(npmCommand: readonly string[] | undefined): string[] {
  return npmCommand && npmCommand.length > 0
    ? [...npmCommand, "--ignore-scripts"]
    : ["npm", "--ignore-scripts"];
}

/**
 * A view of `settingsManager` whose `getNpmCommand()` carries `--ignore-scripts`; every other member
 * is the real one. Only a package manager built over this view is affected: nothing is written to
 * settings.json and the other users of the real settings manager (the sessions, the shell tools)
 * keep the configured command.
 */
export function withIgnoreScripts<T extends { getNpmCommand(): string[] | undefined }>(
  settingsManager: T,
): T {
  return new Proxy(settingsManager, {
    get(target, property) {
      if (property === "getNpmCommand") {
        return () => withIgnoreScriptsCommand(target.getNpmCommand());
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
