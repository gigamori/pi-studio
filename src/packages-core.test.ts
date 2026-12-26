import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  checkPackageSource,
  isLocalConfiguredSource,
  packageDisplayName,
  sourceForSdkMatch,
  supportsIgnoreScripts,
  withIgnoreScripts,
  withIgnoreScriptsCommand,
} from "./packages-core.ts";

const ACCEPTED: [string, string, string][] = [
  ["npm:left-pad", "npm", "left-pad"],
  ["npm:left-pad@1.3.0", "npm", "left-pad"],
  ["npm:@scope/pkg", "npm", "@scope/pkg"],
  ["npm:@scope/pkg@latest", "npm", "@scope/pkg"],
  ["git:github.com/user/repo", "git", "repo"],
  ["git:github.com/user/repo@v1.2.0", "git", "repo"],
  ["git:github.com/user/repo.git", "git", "repo"],
  ["https://github.com/user/repo", "https", "repo"],
  ["https://github.com/user/repo.git", "https", "repo"],
  ["./fixture-pkg", "local", "fixture-pkg"],
  [".\\fixture-pkg", "local", "fixture-pkg"],
  ["/abs/path/pkg", "local", "pkg"],
  ["C:\\work\\pkg", "local", "pkg"],
  ["C:/work/pkg", "local", "pkg"],
  ["~/pkgs/mine", "local", "mine"],
  ["./my pkg", "local", "my pkg"],
  [".\\my pkg", "local", "my pkg"],
  ["/abs/with space/pkg", "local", "pkg"],
  ["C:\\Program Files\\my pkg", "local", "my pkg"],
  ["C:/Program Files/my pkg", "local", "my pkg"],
  ["~/my docs/pkg", "local", "pkg"],
  ["~\\my docs\\pkg", "local", "pkg"],
];

const REJECTED: [string, string][] = [
  ["", "empty"],
  ["   ", "blank"],
  ["npm:", "no name"],
  ["npm:foo bar", "space"],
  ["npm:foo&calc", "ampersand"],
  ["npm:foo|bar", "pipe"],
  ["npm:foo<bar", "less-than"],
  ["npm:foo>bar", "greater-than"],
  ["npm:foo@^1.0.0", "caret"],
  ['npm:"foo"', "double quote"],
  ["npm:foo%41", "percent"],
  ["npm:foo\nbar", "newline"],
  ["npm:foo\tbar", "tab"],
  ["npm:-g", "option"],
  ["npm:--registry=https-example", "option with value"],
  ["npm:foo@", "empty version"],
  ["npm:foo@1.0.0 && calc", "chained command"],
  ["git:-oops/x", "git option"],
  ["git:github.com/user/../x", "git parent segment"],
  ["git:nothing", "git without a path"],
  ["git@github.com:user/repo.git", "scp-style git"],
  ["ssh://git@github.com/user/repo", "ssh"],
  ["http://github.com/user/repo", "plain http"],
  ["https://user:secret@github.com/user/repo", "credentials in the URL"],
  ["https://", "no host"],
  ["https://github.com/user/../repo", "URL parent segment"],
  ["./a/../b", "relative with a parent segment"],
  ["../b", "leading parent segment"],
  ["/abs/../etc", "absolute with a parent segment"],
  ["C:\\work\\..\\other", "drive path with a parent segment"],
  ["foo", "bare word"],
  ["foo/bar", "bare relative path"],
  ["\\\\server\\share\\pkg", "UNC path"],
  ["//server/share/pkg", "network share"],
  ["file:///tmp/pkg", "file URL"],
  ["./my\tpkg", "tab in a local path"],
  ["./my\npkg", "newline in a local path"],
  ["./my\u0000pkg", "null in a local path"],
  ["./my\u00a0pkg", "no-break space in a local path"],
  ["./my\u3000pkg", "ideographic space in a local path"],
  ["./my pkg&calc", "ampersand in a local path with a space"],
  ["./my pkg|more", "pipe in a local path with a space"],
  ['./my "pkg"', "double quote in a local path with a space"],
  ["./my pkg%41", "percent in a local path with a space"],
  ["./my pkg/../other", "parent segment in a local path with a space"],
  ["C:\\Program Files\\..\\other", "parent segment in a drive path with a space"],
  ["\\\\server\\my share\\pkg", "UNC path with a space"],
  ["//server/my share/pkg", "network share with a space"],
  ["npm:foo bar@1.0.0", "space in an npm source"],
  ["npm:foo@1.0.0 beta", "space in an npm version"],
  ["git:github.com/user/my repo", "space in a git source"],
  ["https://github.com/user/my repo", "space in an https source"],
  ["- ./pkg", "leading option marker before a local path"],
  ["foo bar", "bare words"],
];

describe("checkPackageSource", () => {
  it.each(ACCEPTED)("accepts %s as %s named %s", (source, kind, name) => {
    expect(checkPackageSource(source)).toEqual({ ok: true, source, kind, name });
  });

  it.each(REJECTED)("rejects %j (%s)", (source) => {
    const checked = checkPackageSource(source);
    expect(checked.ok, JSON.stringify(source)).toBe(false);
    if (!checked.ok) expect(checked.reason.length).toBeGreaterThan(0);
  });

  it("trims the text around a source before judging it", () => {
    expect(checkPackageSource("  npm:left-pad@1.3.0  ")).toEqual({
      ok: true,
      source: "npm:left-pad@1.3.0",
      kind: "npm",
      name: "left-pad",
    });
  });

  it("names the character that is refused", () => {
    const checked = checkPackageSource("npm:foo&calc");
    expect(!checked.ok && checked.reason).toContain('"&"');
  });

  it("refuses a space outside a local path as a space", () => {
    const checked = checkPackageSource("npm:foo bar");
    expect(!checked.ok && checked.reason).toContain("space");
  });

  it("refuses a control character in a local path as a control character, not as a space", () => {
    const checked = checkPackageSource("./my\tpkg");
    expect(!checked.ok && checked.reason).toContain("control character");
    expect(!checked.ok && checked.reason).not.toContain("a space");
  });

  it("refuses a space other than a plain one in a local path and says so", () => {
    const checked = checkPackageSource("./my\u00a0pkg");
    expect(!checked.ok && checked.reason).toContain("other than a plain space");
  });

  it("keeps the spaces inside a local path and trims the ones around it", () => {
    expect(checkPackageSource("  C:/Program Files/my pkg  ")).toEqual({
      ok: true,
      source: "C:/Program Files/my pkg",
      kind: "local",
      name: "my pkg",
    });
  });
});

describe("what the package UI accepts is a subset of what the SDK parses", () => {
  const manager = new DefaultPackageManager({
    cwd: process.cwd(),
    agentDir: process.cwd(),
    settingsManager: SettingsManager.inMemory(),
  }) as unknown as {
    parseSource(source: string): { type: string; name?: string; path?: string };
  };

  it.each(ACCEPTED)("reads %s as the kind the UI says", (source, kind, name) => {
    const parsed = manager.parseSource(source);
    const expected = kind === "npm" ? "npm" : kind === "local" ? "local" : "git";
    expect(parsed.type, source).toBe(expected);
    if (kind === "npm") expect(parsed.name).toBe(name);
  });
});

const CONFIGURED: [string, boolean][] = [
  ["npm:left-pad@1.3.0", false],
  ["npm:@scope/pkg", false],
  ["git:github.com/user/repo@v1", false],
  ["https://github.com/user/repo", false],
  ["http://github.com/user/repo", false],
  ["ssh://git@github.com/user/repo.git", false],
  ["github:user/repo", true],
  ["builtin:fixture", true],
  ["git@github.com:user/repo.git", true],
  ["./fixture-pkg", true],
  ["../ws/pkg", true],
  ["..\\..\\ws\\pkg", true],
  ["fixture-pkg", true],
  ["pkgs/mine", true],
  ["/abs/pkg", true],
  ["C:\\work\\pkg", true],
  ["~/pkgs/mine", true],
  ["file:///tmp/pkg", true],
];

describe("isLocalConfiguredSource", () => {
  const manager = new DefaultPackageManager({
    cwd: process.cwd(),
    agentDir: process.cwd(),
    settingsManager: SettingsManager.inMemory(),
  }) as unknown as { parseSource(source: string): { type: string } };

  it.each(CONFIGURED)("reads %s as a folder: %s", (source, isFolder) => {
    expect(isLocalConfiguredSource(source)).toBe(isFolder);
  });

  it.each(CONFIGURED)("agrees with the SDK about %s", (source) => {
    expect(isLocalConfiguredSource(source), source).toBe(
      manager.parseSource(source).type === "local",
    );
  });
});

describe("a saved text the SDK cannot parse as a repository", () => {
  const manager = new DefaultPackageManager({
    cwd: process.cwd(),
    agentDir: process.cwd(),
    settingsManager: SettingsManager.inMemory(),
  }) as unknown as { parseSource(source: string): { type: string } };

  it.each(["git:nothing", "https://example.com/foo"])(
    "is a folder to the SDK and not to isLocalConfiguredSource: %s",
    (source) => {
      expect(manager.parseSource(source).type).toBe("local");
      expect(isLocalConfiguredSource(source)).toBe(false);
    },
  );
});

describe("sourceForSdkMatch", () => {
  const agentDir = resolve("/agent");

  it("prefers the folder the package manager found", () => {
    expect(
      sourceForSdkMatch({ source: "../ws/pkg", installedPath: resolve("/ws/pkg") }, agentDir),
    ).toBe(resolve("/ws/pkg"));
  });

  it("resolves a relative folder against the base directory when it was not found", () => {
    expect(sourceForSdkMatch({ source: "../ws/pkg" }, agentDir)).toBe(resolve("/ws/pkg"));
    expect(sourceForSdkMatch({ source: "pkgs/mine" }, agentDir)).toBe(resolve("/agent/pkgs/mine"));
    expect(sourceForSdkMatch({ source: "  ./pkg  " }, agentDir)).toBe(resolve("/agent/pkg"));
  });

  it("leaves absolute, home and file forms as they are saved", () => {
    for (const source of [resolve("/ws/pkg"), "~/pkgs/mine", "file:///tmp/pkg"]) {
      expect(sourceForSdkMatch({ source }, agentDir), source).toBe(source);
    }
  });

  it("leaves npm, git and https sources as they are saved, with or without an installed path", () => {
    for (const source of [
      "npm:left-pad@1.3.0",
      "git:github.com/user/repo",
      "https://github.com/u/r",
    ]) {
      expect(sourceForSdkMatch({ source }, agentDir), source).toBe(source);
      expect(sourceForSdkMatch({ source, installedPath: resolve("/x") }, agentDir), source).toBe(
        source,
      );
    }
  });
});

describe("packageDisplayName", () => {
  it("names a configured package by its package, repository or folder", () => {
    expect(packageDisplayName("npm:@scope/pkg@1.0.0")).toBe("@scope/pkg");
    expect(packageDisplayName("git:github.com/user/repo@v1")).toBe("repo");
    expect(packageDisplayName("./fixture-pkg")).toBe("fixture-pkg");
  });

  it("falls back to the source text for a source the UI would not accept", () => {
    expect(packageDisplayName("git@github.com:user/repo.git")).toBe("git@github.com:user/repo.git");
  });
});

describe("supportsIgnoreScripts", () => {
  it.each([
    [undefined, true],
    [[], true],
    [["npm"], true],
    [["npm.cmd"], true],
    [["C:\\Program Files\\nodejs\\npm.cmd"], true],
    [["node", "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"], true],
    [["mise", "exec", "--", "npm"], true],
    [["pnpm"], false],
    [["pnpm.cmd"], false],
    [["bun"], false],
    [["yarn"], false],
    [["mise", "exec", "--", "pnpm"], false],
    [["my-wrapper"], false],
    [["node", "wrapper.js"], false],
  ])("for %j the answer is %s", (npmCommand, expected) => {
    expect(supportsIgnoreScripts(npmCommand as string[] | undefined)).toBe(expected);
  });
});

describe("withIgnoreScripts", () => {
  it("puts the flag after the configured command and leaves the configured one alone", () => {
    expect(withIgnoreScriptsCommand(undefined)).toEqual(["npm", "--ignore-scripts"]);
    expect(withIgnoreScriptsCommand([])).toEqual(["npm", "--ignore-scripts"]);
    const configured = ["node", "npm-cli.js"];
    expect(withIgnoreScriptsCommand(configured)).toEqual([
      "node",
      "npm-cli.js",
      "--ignore-scripts",
    ]);
    expect(configured).toEqual(["node", "npm-cli.js"]);
  });

  it("changes only getNpmCommand of the view and calls the real manager for everything else", () => {
    let current: string[] | undefined = ["npm"];
    const real = {
      value: 7,
      getNpmCommand: () => current,
      readValue(this: { value: number }) {
        return this.value;
      },
    };
    const view = withIgnoreScripts(real);
    expect(view.getNpmCommand()).toEqual(["npm", "--ignore-scripts"]);
    expect(real.getNpmCommand()).toEqual(["npm"]);
    expect(view.readValue()).toBe(7);
    current = undefined;
    expect(view.getNpmCommand()).toEqual(["npm", "--ignore-scripts"]);
    expect(real.getNpmCommand()).toBeUndefined();
  });

  it("is what the SDK package manager reads for its command", () => {
    const settings = SettingsManager.inMemory({ npmCommand: ["npm"] });
    const manager = new DefaultPackageManager({
      cwd: process.cwd(),
      agentDir: process.cwd(),
      settingsManager: withIgnoreScripts(settings),
    }) as unknown as { getNpmCommand(): { command: string; args: string[] } };
    expect(manager.getNpmCommand()).toEqual({ command: "npm", args: ["--ignore-scripts"] });
    expect(settings.getNpmCommand()).toEqual(["npm"]);
  });
});
