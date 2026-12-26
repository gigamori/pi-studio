// extension-changelog.ts — the changelogs of extension packages and of pi itself, for the chat.
//
// pi's interactive mode (the TUI) shows the new changelog entries of an updated extension package
// at the next fresh launch, and `/changelog` shows pi's own CHANGELOG. The SDK does neither, and
// the functions that do the work are not exported from the package, so they are copied here
// (marked PARITY SOURCE) and driven by the same inputs pi gives its TUI: the loaded extensions'
// `sourceInfo` and the settings manager's last-seen versions. The last-seen versions live in the
// global settings.json, which the pi CLI reads too: what one side has shown, the other does not
// show again.

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import type { SourceInfo } from "@earendil-works/pi-coding-agent";

export interface ChangelogEntry {
  major: number;
  minor: number;
  patch: number;
  content: string;
}

// PARITY SOURCE: pi coding-agent utils/changelog.ts parseChangelog (v1.5.2)
/**
 * Parse changelog entries from a CHANGELOG.md: each `## [x.y.z]` heading and the lines up to the
 * next `##` heading. A heading without a version drops its lines. A missing or unreadable file
 * gives no entries.
 */
export function parseChangelog(changelogPath: string): ChangelogEntry[] {
  if (!nodeFs.existsSync(changelogPath)) {
    return [];
  }

  try {
    const content = nodeFs.readFileSync(changelogPath, "utf-8");
    const lines = content.split("\n");
    const entries: ChangelogEntry[] = [];

    let currentLines: string[] = [];
    let currentVersion: { major: number; minor: number; patch: number } | null = null;

    for (const line of lines) {
      if (line.startsWith("## ")) {
        if (currentVersion && currentLines.length > 0) {
          entries.push({
            ...currentVersion,
            content: currentLines.join("\n").trim(),
          });
        }

        const versionMatch = line.match(/##\s+\[?(\d+)\.(\d+)\.(\d+)\]?/);
        if (versionMatch) {
          currentVersion = {
            major: Number.parseInt(versionMatch[1]!, 10),
            minor: Number.parseInt(versionMatch[2]!, 10),
            patch: Number.parseInt(versionMatch[3]!, 10),
          };
          currentLines = [line];
        } else {
          currentVersion = null;
          currentLines = [];
        }
      } else if (currentVersion) {
        currentLines.push(line);
      }
    }

    if (currentVersion && currentLines.length > 0) {
      entries.push({
        ...currentVersion,
        content: currentLines.join("\n").trim(),
      });
    }

    return entries;
  } catch (error) {
    console.error(`Warning: Could not parse changelog: ${error}`);
    return [];
  }
}

// PARITY SOURCE: pi coding-agent utils/changelog.ts compareVersions (v1.5.2)
/** -1 if v1 < v2, 0 if they are equal, 1 if v1 > v2. */
export function compareVersions(v1: ChangelogEntry, v2: ChangelogEntry): number {
  if (v1.major !== v2.major) return v1.major - v2.major;
  if (v1.minor !== v2.minor) return v1.minor - v2.minor;
  return v1.patch - v2.patch;
}

// PARITY SOURCE: pi coding-agent utils/changelog.ts getNewEntries (v1.5.2)
/**
 * The entries newer than `lastVersion`, or undefined when `lastVersion` has no major.minor.patch
 * to compare against. Only the leading major.minor.patch is read, so a prerelease such as
 * 0.1.5-20261020.7 counts as 0.1.5 and its notes are not shown again at every launch.
 */
export function getNewEntries(
  entries: ChangelogEntry[],
  lastVersion: string,
): ChangelogEntry[] | undefined {
  const parts = lastVersion.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!parts) return undefined;
  const last: ChangelogEntry = {
    major: Number(parts[1]),
    minor: Number(parts[2]),
    patch: Number(parts[3]),
    content: "",
  };

  return entries.filter((entry) => compareVersions(entry, last) > 0);
}

// PARITY SOURCE: pi coding-agent core/source-info.ts getSourcePackageKey (v1.5.2)
/** The key under which a package's last-seen changelog version is stored in settings.json. */
export function getSourcePackageKey(identity: { source: string; scope: string }): string {
  return JSON.stringify({
    source: identity.source,
    scope: identity.scope,
  });
}

// PARITY SOURCE: pi coding-agent core/package-manager.ts isPathInside and the check in
// resolvePackageChangelogPath (v1.5.2)
function isPathInside(parent: string, child: string): boolean {
  const relativePath = nodePath.relative(parent, child);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${nodePath.sep}`) &&
    !nodePath.isAbsolute(relativePath)
  );
}

function canonicalize(path: string): string {
  try {
    return nodeFs.realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Whether `changelogPath` is a regular file inside `packageRoot` once symlinks are resolved. pi
 * resolves a package's changelog with this test before it records `sourceInfo.changelogPath`; it
 * is repeated here because the path is read from disk on the host's behalf, and a path that left
 * the package through a symlink must not be shown as the package's changelog.
 */
export function isChangelogInsidePackage(packageRoot: string, changelogPath: string): boolean {
  const resolvedPath = nodePath.resolve(packageRoot, changelogPath);
  if (!nodeFs.existsSync(resolvedPath)) return false;
  if (!isPathInside(canonicalize(packageRoot), canonicalize(resolvedPath))) return false;
  try {
    return nodeFs.statSync(resolvedPath).isFile();
  } catch {
    return false;
  }
}

/** The settings manager's accessors for the last-seen version of each extension package. */
export interface ChangelogVersionStore {
  getExtensionChangelogVersion(key: string): string | undefined;
  setExtensionChangelogVersion(key: string, version: string): void;
}

/** One updated extension package: its name, its current version and the new entries as markdown. */
export interface ExtensionChangelogUpdate {
  name: string;
  version: string;
  markdown: string;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// PARITY SOURCE: pi coding-agent interactive-mode.ts readPackageJson (v1.5.2)
function readPackageJson(packageRoot: string): { name?: string; version?: string } | undefined {
  try {
    const pkg = JSON.parse(
      stripBom(nodeFs.readFileSync(nodePath.join(packageRoot, "package.json"), "utf-8")),
    ) as { name?: unknown; version?: unknown };
    return {
      name: typeof pkg.name === "string" ? pkg.name : undefined,
      version: typeof pkg.version === "string" ? pkg.version : undefined,
    };
  } catch {
    return undefined;
  }
}

// PARITY SOURCE: pi coding-agent interactive-mode.ts getExtensionChangelogUpdates (v1.5.2)
/**
 * The new changelog entries of the extension packages that were updated since the version last
 * recorded for them, and the recording of the current versions. Nothing is looked at when the
 * session already has messages (a resumed session): the last-seen versions stay as they are, so
 * the next fresh session shows them.
 *
 * A package counts when an extension of it is loaded (`origin` "package", with a base directory
 * and a changelog). One seen for the first time is recorded and not shown. A last-seen version
 * that has no major.minor.patch is replaced by the current one. The current version is recorded
 * only when there is something to show.
 */
export function collectExtensionChangelogUpdates(options: {
  messageCount: number;
  extensions: readonly { sourceInfo: SourceInfo }[];
  versions: ChangelogVersionStore;
}): ExtensionChangelogUpdate[] {
  if (options.messageCount > 0) {
    return [];
  }

  const seenKeys = new Set<string>();
  const updates: ExtensionChangelogUpdate[] = [];
  for (const { sourceInfo } of options.extensions) {
    if (sourceInfo.origin !== "package" || !sourceInfo.baseDir || !sourceInfo.changelogPath) {
      continue;
    }
    if (!isChangelogInsidePackage(sourceInfo.baseDir, sourceInfo.changelogPath)) {
      continue;
    }

    const key = getSourcePackageKey(sourceInfo);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);

    const pkg = readPackageJson(sourceInfo.baseDir);
    if (!pkg?.version) {
      continue;
    }

    const lastVersion = options.versions.getExtensionChangelogVersion(key);
    if (!lastVersion) {
      options.versions.setExtensionChangelogVersion(key, pkg.version);
      continue;
    }

    const newEntries = getNewEntries(parseChangelog(sourceInfo.changelogPath), lastVersion);
    if (!newEntries) {
      options.versions.setExtensionChangelogVersion(key, pkg.version);
      continue;
    }
    if (newEntries.length > 0) {
      options.versions.setExtensionChangelogVersion(key, pkg.version);
      const name = pkg.name || sourceInfo.source;
      const markdown = newEntries
        .map((entry) => entry.content.replace(/^##\s+/, `## ${name} `))
        .join("\n\n")
        .trim();
      updates.push({ name, version: pkg.version, markdown });
    }
  }

  return updates;
}

/** The one-line form `collapseChangelog` asks for: a line for each updated package. */
export function collapsedUpdateLines(updates: readonly ExtensionChangelogUpdate[]): string[] {
  return updates.map((update) => `Updated ${update.name} to v${update.version}.`);
}

/** The new entries of every updated package, as one markdown document. */
export function extensionUpdatesMarkdown(updates: readonly ExtensionChangelogUpdate[]): string {
  return updates.map((update) => update.markdown).join("\n\n");
}

/**
 * Pi's own CHANGELOG as one markdown document, the newest version first (the order of the file),
 * or a note when it has no entries. pi's TUI lists the oldest first because the newest then ends
 * next to the prompt; a card that is read from the top lists the newest first.
 */
export function piChangelogMarkdown(changelogPath: string): string {
  const entries = parseChangelog(changelogPath);
  return entries.length > 0
    ? entries.map((entry) => entry.content).join("\n\n")
    : "No changelog entries found.";
}
