import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runBashPrepass } from "./bash-prepass.ts";
import type { ShellReviewResult } from "./shell-review-core.ts";
import { checkShellAccess, type MsysMountInfo } from "./shell-review.ts";
import { defaultWorktreeFsIo } from "./worktree-binding-core.ts";
import { isPathAllowed } from "./workspace-sandbox.ts";

const locate = (name: string) =>
  resolve(
    "node_modules",
    name === "tree-sitter-bash.wasm" ? "tree-sitter-bash" : "web-tree-sitter",
    name,
  );
const slash = (p: string) => p.replace(/\\/g, "/");
const msys = (p: string) => `/${p[0]!.toLowerCase()}${slash(p).slice(2)}`;
const GIT_MOUNTS: MsysMountInfo = {
  mounts: [{ win: "C:/Program Files/Git", posix: "/", fstype: "ntfs", opts: "binary" }],
  cygdrivePrefix: "/",
};

let fixture: string;
let home: string;
let otherHome: string;
let agent: string;
let webHost: string;
let ws: string;
let wsClosed: string;
let scratch: string;

beforeAll(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shell-home-")));
  home = join(fixture, "home");
  otherHome = join(fixture, "other-home");
  agent = join(home, ".pi", "agent");
  webHost = join(agent, "web-host");
  ws = join(home, "ws");
  wsClosed = join(ws, "data", "closed");
  scratch = join(fixture, "scratch", "own");
  for (const dir of [webHost, wsClosed, scratch, otherHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(agent, "settings.json"), "{}");
  writeFileSync(join(ws, "a.txt"), "x");
  writeFileSync(join(wsClosed, "x.txt"), "x");
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const EMPTY_JUDGE: ShellReviewResult = {
  paths: [],
  reads: [],
  restricted: [],
  verdict: "ok",
  reason: "",
};

interface HomeCheck {
  shared?: boolean;
  mountInfo?: MsysMountInfo;
}

async function checkHome(command: string, options: HomeCheck = {}) {
  const parsed = await runBashPrepass(command, locate);
  expect(parsed.status, command).toBe("ok");
  return checkShellAccess({
    result: EMPTY_JUDGE,
    parsed,
    workplace: ws,
    dialect: "bash",
    roots: [],
    io: defaultWorktreeFsIo,
    mountInfo: options.mountInfo,
    sharedPaths:
      options.shared === false
        ? undefined
        : {
            writePlaces: [scratch],
            canRead: (p) => isPathAllowed(p, ws, [ws, scratch]),
            readRoots: [ws, scratch],
            closedPlaces: [agent, webHost, wsClosed],
          },
  });
}

const blockReason = (check: Awaited<ReturnType<typeof checkShellAccess>>) =>
  check.kind === "block" ? check.reason : "";

describe("`~` words in a shared session that the judge does not report", () => {
  it.each([
    ["an agent directory file", "cat ~/.pi/agent/settings.json"],
    ["a closed directory", "ls ~/.pi/agent/web-host"],
    ["an agent directory file as a command name", "~/.pi/agent/bin/tool"],
  ])("blocks %s", async (_name, command) => {
    const result = await checkHome(command);
    expect(result.kind, command).toBe("block");
  });

  it("names where the word lands", async () => {
    const result = await checkHome("cat ~/.pi/agent/settings.json");
    expect(blockReason(result)).toContain(
      `read access to "${slash(join(agent, "settings.json"))}" is outside the allowed roots`,
    );
  });

  it("blocks when only HOME names the home that holds the agent directory", async () => {
    vi.stubEnv("USERPROFILE", otherHome);
    const result = await checkHome("cat ~/.pi/agent/settings.json");
    expect(result.kind).toBe("block");
  });

  it.runIf(process.platform === "win32")(
    "blocks when only the account's home directory holds the agent directory",
    async () => {
      vi.stubEnv("HOME", otherHome);
      const result = await checkHome("cat ~/.pi/agent/settings.json");
      expect(result.kind).toBe("block");
    },
  );

  it.each([
    ["a workspace file", "cat ~/ws/a.txt"],
    ["a quoted word, which bash does not expand", 'cat "~/.pi/agent/settings.json"'],
    ["another user's home", "cat ~root/.pi/agent/settings.json"],
    ["a variable", 'cat "$HOME/.pi/agent/settings.json"'],
  ])("lets through %s", async (_name, command) => {
    const result = await checkHome(command);
    expect(result.kind, `${command}: ${blockReason(result)}`).toBe("checked");
  });

  it("leaves `~` words unchecked outside a shared session", async () => {
    const result = await checkHome("cat ~/.pi/agent/settings.json", { shared: false });
    expect(result.kind).toBe("checked");
  });
});

describe("folders that hold a closed place in a shared session", () => {
  it.each([
    ["the parent of the agent directory", () => `grep -r token "${slash(join(home, ".pi"))}"`],
    ["the home through `~`", () => "grep -r token ~/.pi"],
    ["the home alone", () => "ls ~"],
    ["the workspace's parent through `..`", () => "grep -r token .."],
    ["an option value", () => `rg token --path=${slash(home)}`],
  ])("blocks %s", async (_name, command) => {
    const result = await checkHome(command());
    expect(result.kind, command()).toBe("block");
  });

  it("says the folder is outside the read roots", async () => {
    const result = await checkHome(`grep -r token "${slash(join(home, ".pi"))}"`);
    expect(blockReason(result)).toContain(
      `read access to "${slash(join(home, ".pi"))}" is outside the allowed roots`,
    );
  });

  it.runIf(process.platform === "win32")("blocks the MSYS form of such a folder", async () => {
    const command = `grep -r token ${msys(join(home, ".pi"))}`;
    const result = await checkHome(command, { mountInfo: GIT_MOUNTS });
    expect(result.kind, command).toBe("block");
  });

  it.each([
    ["the workspace, a read root", () => `grep -r token "${slash(ws)}"`],
    ["a folder in the workspace", () => `grep -r token "${slash(join(ws, "data"))}"`],
    ["a folder that holds no closed place", () => `ls "${slash(otherHome)}"`],
    ["the root `/`", () => "find / -name settings.json"],
    ["a `/` that is no path", () => "tr / _ < a.txt"],
    ["a climb after a directory change the parser cannot follow", () => "cd - && grep -r x .."],
  ])("lets through %s", async (_name, command) => {
    const result = await checkHome(command());
    expect(result.kind, `${command()}: ${blockReason(result)}`).toBe("checked");
  });

  it.runIf(process.platform === "win32")("lets through a drive root", async () => {
    for (const command of ["ls C:/", "ls C:\\\\"]) {
      const result = await checkHome(command);
      expect(result.kind, `${command}: ${blockReason(result)}`).toBe("checked");
    }
    for (const command of ["ls /c", "ls /c/", "ls /"]) {
      const result = await checkHome(command, { mountInfo: GIT_MOUNTS });
      expect(result.kind, `${command}: ${blockReason(result)}`).toBe("checked");
    }
  });

  it("leaves the same folders unchecked outside a shared session", async () => {
    for (const command of [`grep -r token "${slash(join(home, ".pi"))}"`, "grep -r token .."]) {
      const result = await checkHome(command, { shared: false });
      expect(result.kind, command).toBe("checked");
    }
  });
});
