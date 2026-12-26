import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SourceInfo } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import {
  collapsedUpdateLines,
  collectExtensionChangelogUpdates,
  compareVersions,
  extensionUpdatesMarkdown,
  getNewEntries,
  getSourcePackageKey,
  isChangelogInsidePackage,
  parseChangelog,
  piChangelogMarkdown,
} from "./extension-changelog.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "extension-changelog-")));
  roots.push(root);
  return root;
}

function write(file: string, text: string): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const CHANGELOG = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "- not released",
  "",
  "## [1.2.0] - 2026-11-01",
  "",
  "### Added",
  "",
  "- the new thing",
  "",
  "## [1.1.0] - 2026-10-01",
  "",
  "- the middle thing",
  "",
  "## [1.0.0]",
  "",
  "- the first thing",
  "",
].join("\n");

function canSymlink(): boolean {
  const root = tempRoot();
  try {
    write(join(root, "target.md"), "x");
    symlinkSync(join(root, "target.md"), join(root, "link.md"), "file");
    return true;
  } catch {
    return false;
  }
}
const SYMLINKS_WORK = canSymlink();

describe("parseChangelog", () => {
  it("splits a changelog at its version headings and drops a heading that has no version", () => {
    const file = write(join(tempRoot(), "CHANGELOG.md"), CHANGELOG);

    const entries = parseChangelog(file);

    expect(entries.map(({ major, minor, patch }) => `${major}.${minor}.${patch}`)).toEqual([
      "1.2.0",
      "1.1.0",
      "1.0.0",
    ]);
    expect(entries[0]!.content).toBe("## [1.2.0] - 2026-11-01\n\n### Added\n\n- the new thing");
    expect(entries.some((entry) => entry.content.includes("not released"))).toBe(false);
  });

  it("gives no entries for a file that is not there", () => {
    expect(parseChangelog(join(tempRoot(), "none.md"))).toEqual([]);
  });

  it("reads a heading without brackets", () => {
    const file = write(join(tempRoot(), "CHANGELOG.md"), "## 2.0.1\n\n- fix\n");

    expect(parseChangelog(file)).toEqual([
      { major: 2, minor: 0, patch: 1, content: "## 2.0.1\n\n- fix" },
    ]);
  });
});

describe("compareVersions and getNewEntries", () => {
  const entries = [
    { major: 1, minor: 10, patch: 0, content: "a" },
    { major: 1, minor: 9, patch: 0, content: "b" },
    { major: 1, minor: 2, patch: 3, content: "c" },
  ];

  it("orders by major, then minor, then patch, as numbers", () => {
    expect(compareVersions(entries[0]!, entries[1]!)).toBeGreaterThan(0);
    expect(compareVersions(entries[2]!, entries[1]!)).toBeLessThan(0);
    expect(compareVersions(entries[2]!, { ...entries[2]!, content: "" })).toBe(0);
  });

  it("keeps the entries newer than the last version, comparing 1.10.0 above 1.9.0", () => {
    expect(getNewEntries(entries, "1.9.0")!.map((entry) => entry.content)).toEqual(["a"]);
    expect(getNewEntries(entries, "v1.2.2")!.map((entry) => entry.content)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(getNewEntries(entries, "1.10.0")).toEqual([]);
  });

  it("counts a prerelease as its major.minor.patch, so its notes do not repeat", () => {
    expect(getNewEntries(entries, "1.9.0-20261020.7")!.map((entry) => entry.content)).toEqual([
      "a",
    ]);
    expect(getNewEntries(entries, "1.10.0-20261020.7")).toEqual([]);
  });

  it("gives undefined when the last version has no major.minor.patch to compare", () => {
    expect(getNewEntries(entries, "latest")).toBeUndefined();
    expect(getNewEntries(entries, "")).toBeUndefined();
    expect(getNewEntries(entries, "1.2")).toBeUndefined();
  });
});

describe("getSourcePackageKey", () => {
  it("is the JSON of the source and the scope, in that order", () => {
    expect(getSourcePackageKey({ source: "npm:@scope/pkg", scope: "user" })).toBe(
      '{"source":"npm:@scope/pkg","scope":"user"}',
    );
  });

  it("ignores the other fields of a source info, as pi's key does", () => {
    const info: SourceInfo = {
      path: "/a/b.ts",
      source: "git:github.com/x/y",
      scope: "project",
      origin: "package",
      baseDir: "/a",
    };

    expect(getSourcePackageKey(info)).toBe('{"source":"git:github.com/x/y","scope":"project"}');
  });
});

describe("isChangelogInsidePackage", () => {
  it("accepts a regular file inside the package, named by an absolute or a relative path", () => {
    const root = tempRoot();
    const file = write(join(root, "pkg", "docs", "CHANGELOG.md"), "x");

    expect(isChangelogInsidePackage(join(root, "pkg"), file)).toBe(true);
    expect(isChangelogInsidePackage(join(root, "pkg"), join("docs", "CHANGELOG.md"))).toBe(true);
  });

  it("refuses a file outside the package, one that is not there, and a directory", () => {
    const root = tempRoot();
    mkdirSync(join(root, "pkg", "CHANGELOG.md"), { recursive: true });
    write(join(root, "other", "CHANGELOG.md"), "x");

    expect(isChangelogInsidePackage(join(root, "pkg"), join(root, "other", "CHANGELOG.md"))).toBe(
      false,
    );
    expect(isChangelogInsidePackage(join(root, "pkg"), "../other/CHANGELOG.md")).toBe(false);
    expect(isChangelogInsidePackage(join(root, "pkg"), "MISSING.md")).toBe(false);
    expect(isChangelogInsidePackage(join(root, "pkg"), "CHANGELOG.md")).toBe(false);
  });

  it("refuses the package directory itself", () => {
    const root = tempRoot();
    mkdirSync(join(root, "pkg"), { recursive: true });

    expect(isChangelogInsidePackage(join(root, "pkg"), join(root, "pkg"))).toBe(false);
  });

  it.skipIf(!SYMLINKS_WORK)("refuses a symlink inside the package that leads outside it", () => {
    const root = tempRoot();
    write(join(root, "secret", "notes.md"), "private");
    mkdirSync(join(root, "pkg"), { recursive: true });
    symlinkSync(join(root, "secret", "notes.md"), join(root, "pkg", "CHANGELOG.md"), "file");

    expect(isChangelogInsidePackage(join(root, "pkg"), join(root, "pkg", "CHANGELOG.md"))).toBe(
      false,
    );
  });

  it.skipIf(!SYMLINKS_WORK)("accepts a symlink that stays inside the package", () => {
    const root = tempRoot();
    write(join(root, "pkg", "real", "CHANGELOG.md"), "x");
    symlinkSync(
      join(root, "pkg", "real", "CHANGELOG.md"),
      join(root, "pkg", "CHANGELOG.md"),
      "file",
    );

    expect(isChangelogInsidePackage(join(root, "pkg"), join(root, "pkg", "CHANGELOG.md"))).toBe(
      true,
    );
  });
});

describe("collectExtensionChangelogUpdates", () => {
  class Versions {
    readonly seen = new Map<string, string>();
    readonly writes: [string, string][] = [];
    getExtensionChangelogVersion(key: string): string | undefined {
      return this.seen.get(key);
    }
    setExtensionChangelogVersion(key: string, version: string): void {
      this.writes.push([key, version]);
      this.seen.set(key, version);
    }
  }

  function installPackage(
    root: string,
    options: { name?: string; version?: string | undefined; changelog?: string } = {},
  ): { extension: { sourceInfo: SourceInfo }; key: string } {
    const baseDir = join(root, "pkg");
    write(
      join(baseDir, "package.json"),
      JSON.stringify({
        ...("name" in options ? { name: options.name } : { name: "pi-fixture" }),
        ...("version" in options ? { version: options.version } : { version: "1.2.0" }),
      }),
    );
    const changelogPath = write(join(baseDir, "CHANGELOG.md"), options.changelog ?? CHANGELOG);
    const sourceInfo: SourceInfo = {
      path: join(baseDir, "index.ts"),
      source: "npm:pi-fixture",
      scope: "user",
      origin: "package",
      baseDir,
      changelogPath,
    };
    return { extension: { sourceInfo }, key: getSourcePackageKey(sourceInfo) };
  }

  it("records the version of a package seen for the first time and shows nothing", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([[key, "1.2.0"]]);
  });

  it("shows the entries newer than the last-seen version, with the package name in each heading, and records the current version", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();
    versions.seen.set(key, "1.0.0");
    versions.writes.length = 0;

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([
      {
        name: "pi-fixture",
        version: "1.2.0",
        markdown: [
          "## pi-fixture [1.2.0] - 2026-11-01",
          "",
          "### Added",
          "",
          "- the new thing",
          "",
          "## pi-fixture [1.1.0] - 2026-10-01",
          "",
          "- the middle thing",
        ].join("\n"),
      },
    ]);
    expect(versions.writes).toEqual([[key, "1.2.0"]]);
  });

  it("names the package by its source when package.json has no name", () => {
    const { extension, key } = installPackage(tempRoot(), { name: undefined });
    const versions = new Versions();
    versions.seen.set(key, "1.1.0");

    const [update] = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(update!.name).toBe("npm:pi-fixture");
    expect(update!.markdown.startsWith("## npm:pi-fixture [1.2.0]")).toBe(true);
  });

  it("shows nothing and records nothing when the changelog has no entry newer than the last-seen version", () => {
    const { extension, key } = installPackage(tempRoot(), { version: "1.3.0" });
    const versions = new Versions();
    versions.seen.set(key, "1.2.0");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes, "the next release's entries must still show").toEqual([]);
    expect(versions.seen.get(key)).toBe("1.2.0");
  });

  it("does not show the notes of a prerelease again", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();
    versions.seen.set(key, "1.2.0-20261101.3");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([]);
  });

  it("replaces a last-seen version it cannot compare with the current one and shows nothing", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();
    versions.seen.set(key, "latest");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([[key, "1.2.0"]]);
  });

  it("looks at nothing when the session already has messages, and leaves the last-seen versions as they are", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();
    versions.seen.set(key, "1.0.0");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 1,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([]);
    expect(versions.seen.get(key)).toBe("1.0.0");
  });

  it("handles a package once however many of its extensions are loaded", () => {
    const { extension, key } = installPackage(tempRoot());
    const versions = new Versions();
    versions.seen.set(key, "1.1.0");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [
        extension,
        {
          sourceInfo: {
            ...extension.sourceInfo,
            path: join(dirname(extension.sourceInfo.path), "other.ts"),
          },
        },
      ],
      versions,
    });

    expect(updates).toHaveLength(1);
    expect(versions.writes).toEqual([[key, "1.2.0"]]);
  });

  it("keeps the same source in the user and the project scope apart", () => {
    const { extension } = installPackage(tempRoot());
    const project = { sourceInfo: { ...extension.sourceInfo, scope: "project" as const } };
    const versions = new Versions();

    collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension, project],
      versions,
    });

    expect(versions.writes.map(([key]) => key).sort()).toEqual(
      [getSourcePackageKey(extension.sourceInfo), getSourcePackageKey(project.sourceInfo)].sort(),
    );
  });

  it("skips an extension that is not from a package, has no base directory or has no changelog", () => {
    const { extension } = installPackage(tempRoot());
    const { baseDir: _baseDir, ...withoutBaseDir } = extension.sourceInfo;
    const { changelogPath: _changelogPath, ...withoutChangelog } = extension.sourceInfo;
    const versions = new Versions();

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [
        { sourceInfo: { ...extension.sourceInfo, origin: "top-level" } },
        { sourceInfo: withoutBaseDir },
        { sourceInfo: withoutChangelog },
      ],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([]);
  });

  it("skips a package whose package.json has no version", () => {
    const { extension } = installPackage(tempRoot(), { version: undefined });
    const versions = new Versions();

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([]);
  });

  it("skips a changelog path that is outside the package", () => {
    const root = tempRoot();
    const { extension, key } = installPackage(root);
    const outside = write(join(root, "elsewhere", "CHANGELOG.md"), CHANGELOG);
    const versions = new Versions();
    versions.seen.set(key, "1.0.0");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [{ sourceInfo: { ...extension.sourceInfo, changelogPath: outside } }],
      versions,
    });

    expect(updates).toEqual([]);
    expect(versions.writes).toEqual([]);
  });

  it("reads a package.json that starts with a byte order mark", () => {
    const root = tempRoot();
    const { extension, key } = installPackage(root);
    writeFileSync(
      join(root, "pkg", "package.json"),
      `\uFEFF${JSON.stringify({ name: "pi-fixture", version: "1.2.0" })}`,
    );
    const versions = new Versions();
    versions.seen.set(key, "1.1.0");

    const updates = collectExtensionChangelogUpdates({
      messageCount: 0,
      extensions: [extension],
      versions,
    });

    expect(updates.map((update) => update.version)).toEqual(["1.2.0"]);
  });
});

describe("how the updates are put in words", () => {
  const updates = [
    { name: "pi-a", version: "1.2.0", markdown: "## pi-a [1.2.0]\n\n- a" },
    { name: "pi-b", version: "0.4.1", markdown: "## pi-b [0.4.1]\n\n- b" },
  ];

  it("has one line for each package when the notice is collapsed", () => {
    expect(collapsedUpdateLines(updates)).toEqual([
      "Updated pi-a to v1.2.0.",
      "Updated pi-b to v0.4.1.",
    ]);
  });

  it("joins the entries of all packages into one document", () => {
    expect(extensionUpdatesMarkdown(updates)).toBe(
      "## pi-a [1.2.0]\n\n- a\n\n## pi-b [0.4.1]\n\n- b",
    );
  });
});

describe("piChangelogMarkdown", () => {
  it("lists every entry, in the order of the file", () => {
    const file = write(join(tempRoot(), "CHANGELOG.md"), CHANGELOG);

    const markdown = piChangelogMarkdown(file);

    expect(markdown.indexOf("## [1.2.0]")).toBeLessThan(markdown.indexOf("## [1.1.0]"));
    expect(markdown.indexOf("## [1.1.0]")).toBeLessThan(markdown.indexOf("## [1.0.0]"));
    expect(markdown).toContain("- the first thing");
    expect(markdown).not.toContain("not released");
  });

  it("says so when there is no entry, or no file", () => {
    const empty = write(join(tempRoot(), "CHANGELOG.md"), "# Changelog\n");

    expect(piChangelogMarkdown(empty)).toBe("No changelog entries found.");
    expect(piChangelogMarkdown(join(tempRoot(), "none.md"))).toBe("No changelog entries found.");
  });
});
