import { posix, win32 } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkTools,
  describeChecks,
  findOnPath,
  installGuide,
  runPrereqs,
  type PrereqDeps,
  type PrereqUi,
  type ToolCheck,
} from "./prereqs.ts";

function depsOf(options: {
  platform: NodeJS.Platform;
  env?: Record<string, string>;
  runnable?: string[];
  bash?: string;
}): PrereqDeps & { resolveBash: ReturnType<typeof vi.fn> } {
  const runnable = new Set(options.runnable ?? []);
  return {
    platform: options.platform,
    env: options.env ?? {},
    isRunnable: (path) => runnable.has(path),
    resolveBash: vi.fn(() => options.bash),
  };
}

describe("findOnPath", () => {
  it("finds a Windows command through PATHEXT, with a case-insensitive variable name", () => {
    const deps = depsOf({
      platform: "win32",
      env: { Path: "C:\\bin;C:\\Tools", PATHEXT: ".EXE;.CMD" },
      runnable: [win32.join("C:\\Tools", "uv.EXE")],
    });
    expect(findOnPath("uv", deps)).toBe(win32.join("C:\\Tools", "uv.EXE"));
  });

  it("uses the default PATHEXT when the variable is not set", () => {
    const deps = depsOf({
      platform: "win32",
      env: { PATH: "C:\\bin" },
      runnable: [win32.join("C:\\bin", "node.CMD")],
    });
    expect(findOnPath("node", deps)).toBe(win32.join("C:\\bin", "node.CMD"));
  });

  it("strips quotes around a PATH entry", () => {
    const deps = depsOf({
      platform: "win32",
      env: { PATH: '"C:\\Program Files\\uv"' },
      runnable: [win32.join("C:\\Program Files\\uv", "uv.EXE")],
    });
    expect(findOnPath("uv", deps)).toBeDefined();
  });

  it("finds a posix command by its plain name", () => {
    const deps = depsOf({
      platform: "linux",
      env: { PATH: "/usr/bin:/opt/bin" },
      runnable: [posix.join("/opt/bin", "uv")],
    });
    expect(findOnPath("uv", deps)).toBe("/opt/bin/uv");
  });

  it("does not try a Windows extension on posix", () => {
    const deps = depsOf({
      platform: "linux",
      env: { PATH: "/usr/bin", PATHEXT: ".EXE" },
      runnable: ["/usr/bin/uv.EXE"],
    });
    expect(findOnPath("uv", deps)).toBeUndefined();
  });

  it("returns undefined for an empty or missing PATH and for an absent command", () => {
    expect(findOnPath("uv", depsOf({ platform: "linux" }))).toBeUndefined();
    expect(findOnPath("uv", depsOf({ platform: "linux", env: { PATH: "" } }))).toBeUndefined();
    expect(
      findOnPath("uv", depsOf({ platform: "linux", env: { PATH: "/usr/bin" } })),
    ).toBeUndefined();
  });
});

describe("checkTools", () => {
  it("checks uv, node and Git Bash on Windows", () => {
    const deps = depsOf({
      platform: "win32",
      env: { PATH: "C:\\bin" },
      runnable: [win32.join("C:\\bin", "uv.EXE")],
      bash: "C:\\Program Files\\Git\\bin\\bash.exe",
    });
    const checks = checkTools(deps);
    expect(checks.map((c) => c.id)).toEqual(["uv", "node", "git-bash"]);
    expect(checks.map((c) => c.found !== undefined)).toEqual([true, false, true]);
    expect(checks[2]?.found).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
  });

  it("does not look for Git Bash off Windows", () => {
    const deps = depsOf({ platform: "darwin", env: { PATH: "/bin" } });
    expect(checkTools(deps).map((c) => c.id)).toEqual(["uv", "node"]);
    expect(deps.resolveBash).not.toHaveBeenCalled();
  });

  it("reports a missing Git Bash", () => {
    const deps = depsOf({ platform: "win32", env: { PATH: "" } });
    expect(checkTools(deps).find((c) => c.id === "git-bash")?.found).toBeUndefined();
  });
});

describe("installGuide", () => {
  it("shows the official uv instructions for the system without running anything", () => {
    expect(installGuide("uv", "win32")).toContain(
      "https://docs.astral.sh/uv/getting-started/installation/",
    );
    expect(installGuide("uv", "win32")).toContain("install.ps1");
    expect(installGuide("uv", "linux")).toContain("install.sh");
  });

  it("points to Node.js and Git for Windows", () => {
    expect(installGuide("node", "linux")).toContain("https://nodejs.org/");
    expect(installGuide("git-bash", "win32")).toContain("https://git-scm.com/download/win");
  });
});

const FOUND: ToolCheck = { id: "node", label: "Node.js (node)", found: "/bin/node" };
const MISSING_UV: ToolCheck = { id: "uv", label: "uv", found: undefined };

describe("describeChecks", () => {
  it("lists what was found and what is missing and always says the restart", () => {
    const text = describeChecks([MISSING_UV, FOUND], "linux");
    expect(text).toContain("Missing: uv.");
    expect(text).toContain("Found: Node.js (node) (/bin/node)");
    expect(text).toContain("restart VS Code");
    expect(text).toContain("Nothing was installed or started");
  });

  it("does not mention the restart when nothing is missing", () => {
    expect(describeChecks([FOUND], "linux")).not.toContain("restart VS Code");
  });
});

function uiOf(actions: (("again" | "continue") | undefined)[]): PrereqUi & {
  pickAction: ReturnType<typeof vi.fn>;
} {
  const queue = [...actions];
  return { pickAction: vi.fn(async () => queue.shift()) };
}

describe("runPrereqs", () => {
  it("does not ask when everything is found", async () => {
    const ui = uiOf([]);
    const result = await runPrereqs(ui, () => [FOUND], "linux");
    expect(result).toEqual({ status: "done", missing: [] });
    expect(ui.pickAction).not.toHaveBeenCalled();
  });

  it("goes on without the missing tools when the user continues", async () => {
    const ui = uiOf(["continue"]);
    const result = await runPrereqs(ui, () => [MISSING_UV, FOUND], "linux");
    expect(result).toEqual({ status: "done", missing: ["uv"] });
    expect(ui.pickAction.mock.calls[0]?.[1]).toEqual([MISSING_UV]);
  });

  it("checks again and stops asking once the tool is found", async () => {
    const results: ToolCheck[][] = [[MISSING_UV], [{ ...MISSING_UV, found: "/bin/uv" }]];
    const check = vi.fn(() => results.shift() ?? []);
    const ui = uiOf(["again"]);
    expect(await runPrereqs(ui, check, "linux")).toEqual({ status: "done", missing: [] });
    expect(check).toHaveBeenCalledTimes(2);
    expect(ui.pickAction).toHaveBeenCalledTimes(1);
  });

  it("keeps asking while the tool stays missing", async () => {
    const ui = uiOf(["again", "again", "continue"]);
    const result = await runPrereqs(ui, () => [MISSING_UV], "linux");
    expect(result).toEqual({ status: "done", missing: ["uv"] });
    expect(ui.pickAction).toHaveBeenCalledTimes(3);
  });

  it("cancels when the question is dismissed", async () => {
    expect(await runPrereqs(uiOf([undefined]), () => [MISSING_UV], "linux")).toEqual({
      status: "cancelled",
    });
  });
});
