import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gitTemplate } from "./git-template-test-support.ts";

vi.mock("vscode", () => ({
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
  Uri: { from: (parts: object) => parts, file: (fsPath: string) => ({ fsPath }) },
  commands: { executeCommand: vi.fn(), getCommands: vi.fn(async () => []) },
}));

const guard = vi.hoisted(() => ({
  skipped: [] as string[],
}));

vi.mock("./checkpoint-capture-guard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./checkpoint-capture-guard.ts")>();
  return {
    ...actual,
    analyzeSkippedPaths: (...args: Parameters<typeof actual.analyzeSkippedPaths>) =>
      guard.skipped.length > 0
        ? { hasValidSkip: false, skipped: [...guard.skipped] }
        : actual.analyzeSkippedPaths(...args),
  };
});

await import("./vscode-platform.ts");
const vscode = await import("vscode");
const { bindOriginUi } = await import("./vscode-platform.ts");
const { runWithOrigin } = await import("./core/origin-context.ts");
const {
  CHECKPOINT_TEXT_DIFF_LIMIT_BYTES: LIMIT,
  captureWorkdirAsEphemeralCommit,
  listCheckpointDiff,
  pathsWithFilterAttribute,
  readCheckpointTextDiff,
} = await import("./checkpoint-diff.ts");

vi.setConfig({ testTimeout: 30_000 });

const IGNORE_FLAGS = ["--ignore-cr-at-eol"];

let base: string;
let savedEnv: Record<string, string | undefined>;
let counter = 0;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function write(cwd: string, name: string, content: string | Buffer): void {
  const file = path.join(cwd, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function cp(id: string) {
  return { id, ref: `refs/pi-checkpoints/${id}`, sessionId: "s1", createdAt: 1 };
}

function buildRepo(repo: string): void {
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.autocrlf", "false");
  write(repo, "a.txt", "one\n");
  write(repo, "[a].txt", "bracket one\n");
  write(repo, "sub/c.txt", "c one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  git(repo, "update-ref", "refs/pi-checkpoints/cp1", "HEAD");
  write(repo, "a.txt", "one\ntwo\n");
  write(repo, "[a].txt", "bracket one\nbracket two\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "second");
  git(repo, "update-ref", "refs/pi-checkpoints/cp2", "HEAD");
}

const template = gitTemplate(buildRepo, { under: () => base });

function makeRepo(): string {
  return template.copyTo(path.join(base, `repo-${++counter}`));
}

function repoWithTextconv(): { repo: string; marker: string } {
  const repo = makeRepo();
  const marker = path.join(base, `textconv-ran-${counter}`).replace(/\\/g, "/");
  git(
    repo,
    "config",
    "diff.up.textconv",
    `sh -c 'echo ran >> "$1"; tr a-z A-Z < "$2"' sh "${marker}"`,
  );
  write(repo, ".gitattributes", "*.txt diff=up\n*.up diff=up\n");
  return { repo, marker };
}

function oracleBytes(repo: string, from: string): Buffer {
  const sha = captureWorkdirAsEphemeralCommit(repo);
  expect(sha, "the working tree was captured").toBeDefined();
  return execFileSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.eol=lf",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      ...IGNORE_FLAGS,
      `refs/pi-checkpoints/${from}`,
      sha!,
    ],
    { cwd: repo, maxBuffer: 64 * 1024 * 1024 },
  );
}

function repoWithNewFile(line: string): string {
  const repo = makeRepo();
  write(repo, "big.txt", `${line}\n`);
  return repo;
}

function overheadOfOneLine(): number {
  return oracleBytes(repoWithNewFile("x".repeat(100)), "cp2").length - 100;
}

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi cp text diff ")));
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = base;
  process.env.USERPROFILE = base;
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    fs.rmSync(base, { recursive: true, force: true });
  } catch {}
});

beforeEach(() => {
  vi.mocked(vscode.window.showInformationMessage).mockClear();
  guard.skipped = [];
  bindOriginUi(undefined);
});

describe("readCheckpointTextDiff", () => {
  it("gives the change from one checkpoint to the next as unified diff text", async () => {
    const repo = makeRepo();

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined);

    expect(result).toBeDefined();
    expect(result!.truncated).toBe(false);
    expect(result!.text).toContain("diff --git a/a.txt b/a.txt");
    expect(result!.text).toContain("@@ -1 +1,2 @@");
    expect(result!.text).toContain("+two\n");
    expect(result!.text).toContain("+bracket two\n");
    expect(result!.text).not.toContain("\u001b[");
  });

  it("gives the change from a checkpoint to the working tree, an untracked file included", async () => {
    const repo = makeRepo();
    write(repo, "a.txt", "one\ntwo\nthree\n");
    write(repo, "untracked.txt", "fresh\n");

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, undefined);

    expect(result).toBeDefined();
    expect(result!.text).toContain("+three\n");
    expect(result!.text).toContain("diff --git a/untracked.txt b/untracked.txt");
    expect(result!.text).toContain("new file mode");
    expect(result!.text).toContain("+fresh\n");
    expect(git(repo, "status", "--porcelain")).toContain("?? untracked.txt");
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
  });

  it("limits the text to the paths it is given, and to all of them when it is given none", async () => {
    const repo = makeRepo();

    const one = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), ["a.txt"]);
    const all = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined);

    expect(one!.text).toContain("diff --git a/a.txt b/a.txt");
    expect(one!.text).not.toContain("[a].txt");
    expect(all!.text).toContain("diff --git a/a.txt b/a.txt");
    expect(all!.text).toContain("diff --git a/[a].txt b/[a].txt");
  });

  it("reads a path as the file it names, not as a pattern", async () => {
    const repo = makeRepo();

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), ["[a].txt"]);

    expect(result!.text).toContain("diff --git a/[a].txt b/[a].txt");
    expect(result!.text).not.toContain("a/a.txt");
  });

  it("does not take a path for a pattern that matches other files", async () => {
    const repo = makeRepo();

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), ["*.txt"]);

    expect(result!.text).toBe("");
  });

  it("gives an empty text for a change that git is told to ignore", async () => {
    const repo = makeRepo();
    write(repo, "a.txt", "one\r\ntwo\r\n");

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, ["a.txt"]);

    expect(result).toEqual({ text: "", truncated: false });
  });

  it("still gives the diff when the repository's diff.external is a command that fails", async () => {
    const repo = makeRepo();
    git(repo, "config", "diff.external", "pi-test-no-such-diff-command");
    expect(() => git(repo, "diff", "refs/pi-checkpoints/cp1", "refs/pi-checkpoints/cp2")).toThrow();

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined);

    expect(result).toBeDefined();
    expect(result!.text).toContain("+two\n");
  });

  it("does not run a textconv command of the user's, and gives the file as it is", async () => {
    const { repo, marker } = repoWithTextconv();
    expect(git(repo, "diff", "refs/pi-checkpoints/cp1", "refs/pi-checkpoints/cp2")).toContain(
      "+TWO\n",
    );
    expect(fs.existsSync(marker), "the command runs when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined);

    expect(result!.text).toContain("+two\n");
    expect(result!.text).not.toContain("TWO");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });

  it("gives a file that only a textconv command makes readable as a binary file", async () => {
    const { repo, marker } = repoWithTextconv();
    write(repo, "doc.up", Buffer.from("readable\0one\n"));
    const workdir = captureWorkdirAsEphemeralCommit(repo);
    expect(git(repo, "diff", "refs/pi-checkpoints/cp2", workdir!)).toContain("+READABLE");
    expect(fs.existsSync(marker), "the command runs when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, ["doc.up"]);

    expect(result!.text).toContain("Binary files /dev/null and b/doc.up differ");
    expect(result!.text).not.toContain("READABLE");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });

  it("gives nothing for a checkpoint whose ref is not there", async () => {
    const repo = makeRepo();

    const result = await readCheckpointTextDiff(repo, cp("missing"), cp("cp2"), undefined);

    expect(result).toBeUndefined();
  });

  it("gives nothing when git does not answer in time", async () => {
    const repo = makeRepo();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined, {
        timeoutMs: 1,
      });
      vi.advanceTimersByTime(1);

      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a diff of exactly the limit whole, and says nothing was cut", async () => {
    const repo = repoWithNewFile("x".repeat(LIMIT - overheadOfOneLine()));
    expect(oracleBytes(repo, "cp2").length, "the diff is exactly the limit").toBe(LIMIT);

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, ["big.txt"]);

    expect(result!.truncated).toBe(false);
    expect(Buffer.byteLength(result!.text)).toBe(LIMIT);
  });

  it("cuts a diff one byte over the limit at the limit, and says so", async () => {
    const repo = repoWithNewFile("x".repeat(LIMIT - overheadOfOneLine() + 1));
    const oracle = oracleBytes(repo, "cp2");
    expect(oracle.length, "the diff is one byte over").toBe(LIMIT + 1);

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, ["big.txt"]);

    expect(result!.truncated).toBe(true);
    expect(Buffer.byteLength(result!.text)).toBe(LIMIT);
    expect(Buffer.from(result!.text).equals(oracle.subarray(0, LIMIT))).toBe(true);
  });

  it("does not cut inside a character", async () => {
    const beforeLine = overheadOfOneLine() - 1;
    const lead = (((LIMIT - beforeLine - 1) % 3) + 3) % 3;
    const characters = Math.ceil((LIMIT - beforeLine - lead) / 3) + 2;
    const repo = repoWithNewFile("x".repeat(lead) + "あ".repeat(characters));
    const oracle = oracleBytes(repo, "cp2");
    expect(oracle.length).toBeGreaterThan(LIMIT + 3);
    expect(oracle[LIMIT]! & 0xc0, "the limit falls inside a character").toBe(0x80);

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, ["big.txt"]);

    expect(result!.truncated).toBe(true);
    expect(result!.text).not.toContain("�");
    expect(Buffer.byteLength(result!.text)).toBe(LIMIT - 1);
    expect(Buffer.from(result!.text).equals(oracle.subarray(0, LIMIT - 1))).toBe(true);
  });

  it("stops reading a diff that is several times the limit", async () => {
    const repo = makeRepo();
    write(repo, "huge.txt", "line of the huge file\n".repeat(250_000));

    const result = await readCheckpointTextDiff(repo, cp("cp2"), undefined, undefined);

    expect(result!.truncated).toBe(true);
    expect(Buffer.byteLength(result!.text)).toBe(LIMIT);
  });

  it("takes the limit it is given", async () => {
    const repo = makeRepo();

    const result = await readCheckpointTextDiff(repo, cp("cp1"), cp("cp2"), undefined, {
      limitBytes: 64,
    });

    expect(result!.truncated).toBe(true);
    expect(Buffer.byteLength(result!.text)).toBe(64);
  });
});

describe("captureWorkdirAsEphemeralCommit", () => {
  it("tells the page that asked about the paths git cannot store, and not the VS Code window", async () => {
    const repo = makeRepo();
    guard.skipped = ["nul"];
    const told: string[] = [];
    bindOriginUi({
      notify: (_origin, text) => {
        told.push(text);
        return true;
      },
      ask: () => undefined,
      copy: () => false,
    });

    const sha = await runWithOrigin(
      { surfaceId: "page-1", sessionId: "s1", fromBrowser: true },
      async () => captureWorkdirAsEphemeralCommit(repo),
    );

    expect(sha).toBeDefined();
    expect(told).toEqual(["Diff: 1 path(s) git cannot store were omitted (nul)."]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("tells the VS Code window when no page asked", () => {
    const repo = makeRepo();
    guard.skipped = ["nul2"];

    captureWorkdirAsEphemeralCommit(repo);

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      "Diff: 1 path(s) git cannot store were omitted (nul2).",
    );
  });
});

function repoWithCleanFilter(driver = "up"): { repo: string; marker: string } {
  const repo = makeRepo();
  const marker = path.join(base, `clean-ran-${counter}`).replace(/\\/g, "/");
  git(
    repo,
    "config",
    `filter.${driver}.clean`,
    `sh -c 'echo ran >> "$1"; tr a-z A-Z' sh "${marker}"`,
  );
  write(repo, ".gitattributes", `*.dat filter=${driver}\n`);
  return { repo, marker };
}

describe("captureWorkdirAsEphemeralCommit without the git filters", () => {
  it("stages the working tree as it is, and runs no clean command of the user's", () => {
    const { repo, marker } = repoWithCleanFilter();
    write(repo, "f.dat", "one\n");
    const plain = captureWorkdirAsEphemeralCommit(repo);
    expect(git(repo, "show", `${plain}:f.dat`)).toBe("ONE\n");
    expect(fs.existsSync(marker), "the command runs when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const sha = captureWorkdirAsEphemeralCommit(repo, { withoutFilters: true });

    expect(git(repo, "show", `${sha}:f.dat`)).toBe("one\n");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });

  it("stages the working tree when the filter is required and its clean command fails", () => {
    const { repo, marker } = repoWithCleanFilter();
    git(repo, "config", "filter.up.clean", `sh -c 'echo ran >> "$1"; exit 1' sh "${marker}"`);
    git(repo, "config", "filter.up.required", "true");
    write(repo, "f.dat", "one\n");
    expect(captureWorkdirAsEphemeralCommit(repo), "git fails on a required filter").toBeUndefined();
    fs.rmSync(marker, { force: true });

    const sha = captureWorkdirAsEphemeralCommit(repo, { withoutFilters: true });

    expect(sha).toBeDefined();
    expect(git(repo, "show", `${sha}:f.dat`)).toBe("one\n");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });

  it("runs no process of a filter that has one", () => {
    const { repo, marker } = repoWithCleanFilter();
    git(repo, "config", "--unset", "filter.up.clean");
    git(repo, "config", "filter.up.process", `sh -c 'echo ran >> "$1"; exit 1' sh "${marker}"`);
    write(repo, "f.dat", "one\n");
    captureWorkdirAsEphemeralCommit(repo);
    expect(fs.existsSync(marker), "the process starts when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const sha = captureWorkdirAsEphemeralCommit(repo, { withoutFilters: true });

    expect(git(repo, "show", `${sha}:f.dat`)).toBe("one\n");
    expect(fs.existsSync(marker), "the process did not start").toBe(false);
  });

  it("empties a filter whose name has a dot in it", () => {
    const { repo, marker } = repoWithCleanFilter("my.driver");
    write(repo, "f.dat", "one\n");
    captureWorkdirAsEphemeralCommit(repo);
    expect(fs.existsSync(marker), "the command runs when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const sha = captureWorkdirAsEphemeralCommit(repo, { withoutFilters: true });

    expect(git(repo, "show", `${sha}:f.dat`)).toBe("one\n");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });

  it("runs no clean command when it reads the status of a file that is in the index", () => {
    const { repo, marker } = repoWithCleanFilter();
    write(repo, "f.dat", "one\n");
    git(repo, "add", "f.dat");
    git(repo, "commit", "-qm", "dat");
    let age = 60;
    const change = (): void => {
      write(repo, "f.dat", "two\n");
      const when = new Date(Date.now() - age++ * 1000);
      fs.utimesSync(path.join(repo, "f.dat"), when, when);
    };
    fs.rmSync(marker, { force: true });
    change();
    git(repo, "status", "--porcelain");
    expect(
      fs.existsSync(marker),
      "git status runs the command when git is not told otherwise",
    ).toBe(true);
    fs.rmSync(marker);
    change();

    captureWorkdirAsEphemeralCommit(repo, { withoutFilters: true });

    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });
});

describe("listCheckpointDiff without the git filters", () => {
  it("lists the changed files, and runs no clean command of the user's", () => {
    const { repo, marker } = repoWithCleanFilter();
    write(repo, "f.dat", "one\n");
    listCheckpointDiff(repo, cp("cp2"), undefined);
    expect(fs.existsSync(marker), "the command runs when git is not told otherwise").toBe(true);
    fs.rmSync(marker);

    const entries = listCheckpointDiff(repo, cp("cp2"), undefined, { withoutFilters: true });

    expect(entries.map((entry) => entry.path)).toContain("f.dat");
    expect(fs.existsSync(marker), "the command did not run").toBe(false);
  });
});

describe("pathsWithFilterAttribute", () => {
  it("names the paths that have a filter attribute, whatever the filter, and no other", () => {
    const repo = makeRepo();
    write(repo, ".gitattributes", "*.up filter=up\n*.set filter\n*.off -filter\n*.reset !filter\n");

    const filtered = pathsWithFilterAttribute(repo, [
      "a.txt",
      "x.up",
      "y.set",
      "z.off",
      "w.reset",
      "[a].up",
      "日本 語.up",
      "sub/deep.up",
    ]);

    expect(filtered).toEqual(["x.up", "y.set", "[a].up", "日本 語.up", "sub/deep.up"]);
  });

  it("names none for no paths, and none for paths with no attribute", () => {
    const repo = makeRepo();

    expect(pathsWithFilterAttribute(repo, [])).toEqual([]);
    expect(pathsWithFilterAttribute(repo, ["a.txt", "sub/c.txt"])).toEqual([]);
  });

  it("does not ask about a path outside the directory, which git cannot answer for, and names none", () => {
    const repo = makeRepo();
    write(repo, ".gitattributes", "*.up filter=up\n");

    expect(
      pathsWithFilterAttribute(repo, ["../outside.up", path.join(base, "abs.up"), "in.up"]),
    ).toEqual(["in.up"]);
    expect(pathsWithFilterAttribute(repo, ["../outside.up", path.join(base, "abs.up")])).toEqual(
      [],
    );
  });

  it("gives nothing when git cannot tell", () => {
    expect(pathsWithFilterAttribute(base, ["a.txt"])).toBeUndefined();
  });
});
