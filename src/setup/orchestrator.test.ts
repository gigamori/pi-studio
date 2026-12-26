import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RECORD_NAME,
  applyOrchestrator,
  gitBlobSha,
  isSafeRelativePath,
  planOrchestrator,
  readPlacement,
  runOrchestrator,
  scanLocal,
  validateSnapshot,
  type OrchestratorNet,
  type OrchestratorUi,
  type RemoteSnapshot,
} from "./orchestrator.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const NOW = new Date("2026-12-10T10:00:00.000Z");

function snapshotOf(commit: string, files: Record<string, string>): RemoteSnapshot {
  return {
    commit,
    files: Object.entries(files).map(([path, text]) => {
      const bytes = Buffer.from(text);
      return { path, sha: gitBlobSha(bytes), size: bytes.length };
    }),
  };
}

function netOf(
  snapshot: RemoteSnapshot,
  contents: Record<string, string>,
  options: { failOn?: string } = {},
): OrchestratorNet & { downloads: string[] } {
  const downloads: string[] = [];
  return {
    downloads,
    latest: async () => snapshot,
    download: async (_commit, path) => {
      downloads.push(path);
      if (path === options.failOn) throw new Error("connection reset");
      return new Uint8Array(Buffer.from(contents[path] ?? ""));
    },
  };
}

let root: string;
let dest: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orchestrator-test-"));
  dest = join(root, "skills", "orchestrator");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function place(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    const target = join(dest, ...path.split("/"));
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, text);
  }
}

describe("isSafeRelativePath", () => {
  it("accepts plain relative paths", () => {
    for (const path of ["SKILL.md", "modes/execute.md", "scripts/fixtures/a.jsonl"]) {
      expect(isSafeRelativePath(path)).toBe(true);
    }
  });

  it("rejects anything that could leave the directory or is not portable", () => {
    for (const path of [
      "",
      "../x",
      "a/../x",
      "/x",
      "a//b",
      "a\\b",
      "C:x",
      "a/.",
      "a:b",
      "a/b.",
      "a/b ",
      "a/\u0001",
    ]) {
      expect(isSafeRelativePath(path)).toBe(false);
    }
  });
});

describe("gitBlobSha", () => {
  it("matches git hash-object", () => {
    expect(gitBlobSha(Buffer.from("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(gitBlobSha(Buffer.from(""))).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });
});

describe("validateSnapshot", () => {
  it("accepts a well-formed snapshot", () => {
    expect(() => validateSnapshot(snapshotOf(COMMIT_A, { "SKILL.md": "x" }))).not.toThrow();
  });

  it("rejects a bad commit, an empty list, a duplicate, the record name and an unsafe path", () => {
    const good = snapshotOf(COMMIT_A, { "SKILL.md": "x" });
    expect(() => validateSnapshot({ ...good, commit: "main" })).toThrow("invalid commit");
    expect(() => validateSnapshot({ commit: COMMIT_A, files: [] })).toThrow("empty");
    expect(() =>
      validateSnapshot({ commit: COMMIT_A, files: [...good.files, ...good.files] }),
    ).toThrow("duplicate");
    expect(() => validateSnapshot(snapshotOf(COMMIT_A, { [RECORD_NAME]: "x" }))).toThrow(
      "reserved",
    );
    expect(() => validateSnapshot(snapshotOf(COMMIT_A, { "../x": "x" }))).toThrow("unsafe");
  });

  it("rejects a total size above the limit", () => {
    const big = { path: "big.bin", sha: "c".repeat(40), size: 21 * 1024 * 1024 };
    expect(() => validateSnapshot({ commit: COMMIT_A, files: [big] })).toThrow(
      "larger than expected",
    );
  });
});

describe("readPlacement", () => {
  it("tells absent, file, git checkout, unmanaged and managed apart", async () => {
    expect(readPlacement(dest)).toEqual({ kind: "absent" });

    mkdirSync(join(root, "skills"), { recursive: true });
    writeFileSync(dest, "x");
    expect(readPlacement(dest).kind).toBe("file");
    rmSync(dest);

    place({ ".git/HEAD": "ref" });
    expect(readPlacement(dest).kind).toBe("git-checkout");
    rmSync(dest, { recursive: true });

    place({ "SKILL.md": "x" });
    expect(readPlacement(dest).kind).toBe("unmanaged");

    const net = netOf(snapshotOf(COMMIT_A, { "SKILL.md": "x" }), { "SKILL.md": "x" });
    rmSync(dest, { recursive: true });
    await applyOrchestrator({ dest, snapshot: await net.latest(), net, now: NOW });
    const placement = readPlacement(dest);
    expect(placement.kind).toBe("managed");
    if (placement.kind === "managed") expect(placement.record.commit).toBe(COMMIT_A);
  });

  it("treats a record that does not parse as unmanaged", () => {
    place({ "SKILL.md": "x", [RECORD_NAME]: "{not json" });
    expect(readPlacement(dest).kind).toBe("unmanaged");
  });

  it("reports a link, also for a directory link", () => {
    const real = join(root, "real");
    mkdirSync(real);
    mkdirSync(join(root, "skills"), { recursive: true });
    symlinkSync(real, dest, "junction");
    const placement = readPlacement(dest);
    expect(placement.kind).toBe("linked");
  });
});

describe("planOrchestrator", () => {
  const remote = snapshotOf(COMMIT_B, { "SKILL.md": "new", "modes/a.md": "a", "fresh.md": "f" });

  it("plans an install for an absent directory", () => {
    const plan = planOrchestrator({ kind: "absent" }, remote, undefined);
    expect(plan).toMatchObject({ action: "install", commit: COMMIT_B, files: 3 });
  });

  it("is up to date when the recorded commit is the latest", () => {
    const record = { source: "", commit: COMMIT_B, placedAt: "", files: {} };
    const plan = planOrchestrator({ kind: "managed", record }, remote, {
      files: new Map(),
      links: [],
    });
    expect(plan.action).toBe("up-to-date");
  });

  it("lists added, changed, removed, hand-edited and user-added files for an update", () => {
    const before = snapshotOf(COMMIT_A, { "SKILL.md": "old", "modes/a.md": "a", "gone.md": "g" });
    const record = {
      source: "",
      commit: COMMIT_A,
      placedAt: "",
      files: Object.fromEntries(before.files.map((f) => [f.path, f.sha])),
    };
    const local = {
      files: new Map([
        ["SKILL.md", gitBlobSha(Buffer.from("old"))],
        ["modes/a.md", gitBlobSha(Buffer.from("a edited"))],
        ["gone.md", gitBlobSha(Buffer.from("g"))],
        ["mine.md", gitBlobSha(Buffer.from("m"))],
      ]),
      links: [],
    };
    const plan = planOrchestrator({ kind: "managed", record }, remote, local);
    expect(plan.action).toBe("update");
    if (plan.action !== "update") return;
    expect(plan.from).toBe(COMMIT_A);
    expect(plan.diff.added).toEqual(["fresh.md"]);
    expect(plan.diff.changed).toEqual(["SKILL.md", "modes/a.md"].sort());
    expect(plan.diff.removed).toEqual(["gone.md"]);
    expect(plan.diff.locallyEdited).toEqual(["modes/a.md"]);
    expect(plan.diff.userAdded).toEqual(["mine.md"]);
  });

  it("is up to date when the commit moved but every file matches", () => {
    const same = snapshotOf(COMMIT_B, { "SKILL.md": "x" });
    const record = {
      source: "",
      commit: COMMIT_A,
      placedAt: "",
      files: { "SKILL.md": gitBlobSha(Buffer.from("x")) },
    };
    const local = { files: new Map([["SKILL.md", gitBlobSha(Buffer.from("x"))]]), links: [] };
    expect(planOrchestrator({ kind: "managed", record }, same, local).action).toBe("up-to-date");
  });

  it("plans a replace for a directory this setup did not place", () => {
    const local = { files: new Map([["other.md", gitBlobSha(Buffer.from("o"))]]), links: [] };
    const plan = planOrchestrator({ kind: "unmanaged" }, remote, local);
    expect(plan.action).toBe("replace");
    if (plan.action === "replace") expect(plan.diff.userAdded).toEqual(["other.md"]);
  });
});

describe("applyOrchestrator", () => {
  const files = { "SKILL.md": "skill", "modes/a.md": "a" };

  it("writes every file and the record, and leaves no staging directory", async () => {
    const snapshot = snapshotOf(COMMIT_A, files);
    await applyOrchestrator({ dest, snapshot, net: netOf(snapshot, files), now: NOW });
    expect(readFileSync(join(dest, "modes", "a.md"), "utf-8")).toBe("a");
    const record = JSON.parse(readFileSync(join(dest, RECORD_NAME), "utf-8"));
    expect(record.commit).toBe(COMMIT_A);
    expect(record.files["SKILL.md"]).toBe(gitBlobSha(Buffer.from("skill")));
    expect(readdirSync(join(root, "skills"))).toEqual(["orchestrator"]);
  });

  it("replaces an existing directory and removes the old one", async () => {
    place({ "old.md": "o" });
    const snapshot = snapshotOf(COMMIT_A, files);
    const result = await applyOrchestrator({
      dest,
      snapshot,
      net: netOf(snapshot, files),
      now: NOW,
    });
    expect(result.keptBackup).toBeUndefined();
    expect(existsSync(join(dest, "old.md"))).toBe(false);
    expect(existsSync(join(dest, "SKILL.md"))).toBe(true);
    expect(readdirSync(join(root, "skills"))).toEqual(["orchestrator"]);
  });

  it("leaves the target untouched and cleans up when a download fails", async () => {
    place({ "old.md": "o" });
    const snapshot = snapshotOf(COMMIT_A, files);
    const net = netOf(snapshot, files, { failOn: "modes/a.md" });
    await expect(applyOrchestrator({ dest, snapshot, net, now: NOW })).rejects.toThrow(
      "connection reset",
    );
    expect(readFileSync(join(dest, "old.md"), "utf-8")).toBe("o");
    expect(readdirSync(join(root, "skills"))).toEqual(["orchestrator"]);
  });

  it("fails when a download has a different size from the listing", async () => {
    const snapshot = snapshotOf(COMMIT_A, files);
    const net = netOf(snapshot, { ...files, "SKILL.md": "much longer than the listing says" });
    await expect(applyOrchestrator({ dest, snapshot, net, now: NOW })).rejects.toThrow(
      /SKILL\.md: received \d+ bytes, expected 5/,
    );
    expect(existsSync(dest)).toBe(false);
  });

  it("rejects an unsafe snapshot before downloading", async () => {
    const snapshot = snapshotOf(COMMIT_A, { "../escape.md": "x" });
    const net = netOf(snapshot, {});
    await expect(applyOrchestrator({ dest, snapshot, net, now: NOW })).rejects.toThrow("unsafe");
    expect(net.downloads).toEqual([]);
  });

  it("keeps the old directory when it holds a link, and does not touch the link's target", async () => {
    place({ "old.md": "o" });
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "precious.txt"), "keep");
    symlinkSync(outside, join(dest, "linked"), "junction");
    const snapshot = snapshotOf(COMMIT_A, files);
    const result = await applyOrchestrator({
      dest,
      snapshot,
      net: netOf(snapshot, files),
      now: NOW,
    });
    expect(result.keptBackup).toBeDefined();
    expect(existsSync(join(result.keptBackup as string, "old.md"))).toBe(true);
    expect(readFileSync(join(outside, "precious.txt"), "utf-8")).toBe("keep");
    expect(existsSync(join(dest, "SKILL.md"))).toBe(true);
  });
});

function uiOf(options: { check?: boolean; confirm?: boolean } = {}): OrchestratorUi & {
  confirms: { title: string; detail: string }[];
  askToCheck: ReturnType<typeof vi.fn>;
} {
  const confirms: { title: string; detail: string }[] = [];
  return {
    confirms,
    askToCheck: vi.fn(async () => options.check ?? true),
    confirm: async (title, detail) => {
      confirms.push({ title, detail });
      return options.confirm ?? true;
    },
    withProgress: (_title, task) => task(),
  };
}

describe("runOrchestrator", () => {
  const files = { "SKILL.md": "skill", "modes/a.md": "a" };

  it("leaves a link alone without asking or downloading", async () => {
    const real = join(root, "real");
    mkdirSync(real);
    mkdirSync(join(root, "skills"), { recursive: true });
    symlinkSync(real, dest, "junction");
    const ui = uiOf();
    const net = netOf(snapshotOf(COMMIT_A, files), files);
    const result = await runOrchestrator(ui, { dest, net, now: () => NOW });
    expect(result.status).toBe("linked");
    expect(ui.askToCheck).not.toHaveBeenCalled();
    expect(net.downloads).toEqual([]);
  });

  it("refuses a git checkout", async () => {
    place({ ".git/HEAD": "ref" });
    const result = await runOrchestrator(uiOf(), {
      dest,
      net: netOf(snapshotOf(COMMIT_A, files), files),
      now: () => NOW,
    });
    expect(result.status).toBe("refused");
    expect(existsSync(join(dest, ".git", "HEAD"))).toBe(true);
  });

  it("does not contact GitHub when the user declines the check", async () => {
    const latest = vi.fn();
    const result = await runOrchestrator(uiOf({ check: false }), {
      dest,
      net: { latest, download: vi.fn() },
      now: () => NOW,
    });
    expect(result.status).toBe("declined");
    expect(latest).not.toHaveBeenCalled();
  });

  it("reports a network failure as a failure of this stage only", async () => {
    const net: OrchestratorNet = {
      latest: async () => {
        throw new Error("getaddrinfo ENOTFOUND api.github.com");
      },
      download: vi.fn(),
    };
    const result = await runOrchestrator(uiOf(), { dest, net, now: () => NOW });
    expect(result.status).toBe("failed");
    expect(result.message).toContain("ENOTFOUND");
    expect(existsSync(dest)).toBe(false);
  });

  it("installs after a confirmation that names the commit and the target", async () => {
    const snapshot = snapshotOf(COMMIT_A, files);
    const ui = uiOf();
    const result = await runOrchestrator(ui, { dest, net: netOf(snapshot, files), now: () => NOW });
    expect(result).toMatchObject({ status: "placed", commit: COMMIT_A });
    expect(ui.confirms[0]?.detail).toContain(COMMIT_A.slice(0, 7));
    expect(ui.confirms[0]?.detail).toContain(dest);
    expect(readFileSync(join(dest, "SKILL.md"), "utf-8")).toBe("skill");
  });

  it("downloads nothing when the install is declined", async () => {
    const snapshot = snapshotOf(COMMIT_A, files);
    const net = netOf(snapshot, files);
    const result = await runOrchestrator(uiOf({ confirm: false }), { dest, net, now: () => NOW });
    expect(result.status).toBe("declined");
    expect(net.downloads).toEqual([]);
    expect(existsSync(dest)).toBe(false);
  });

  it("is up to date on the second run and does not ask again", async () => {
    const snapshot = snapshotOf(COMMIT_A, files);
    await runOrchestrator(uiOf(), { dest, net: netOf(snapshot, files), now: () => NOW });
    const ui = uiOf();
    const net = netOf(snapshot, files);
    const result = await runOrchestrator(ui, { dest, net, now: () => NOW });
    expect(result.status).toBe("up-to-date");
    expect(ui.confirms).toEqual([]);
    expect(net.downloads).toEqual([]);
  });

  it("shows the differences and the hand edits for an update", async () => {
    const first = snapshotOf(COMMIT_A, files);
    await runOrchestrator(uiOf(), { dest, net: netOf(first, files), now: () => NOW });
    writeFileSync(join(dest, "SKILL.md"), "edited by hand");
    const next = { ...files, "SKILL.md": "skill v2", "new.md": "n" };
    const ui = uiOf();
    const result = await runOrchestrator(ui, {
      dest,
      net: netOf(snapshotOf(COMMIT_B, next), next),
      now: () => NOW,
    });
    expect(result.status).toBe("placed");
    const detail = ui.confirms[0]?.detail ?? "";
    expect(detail).toContain("New files (1)");
    expect(detail).toContain("Files you changed by hand");
    expect(detail).toContain("SKILL.md");
    expect(readFileSync(join(dest, "SKILL.md"), "utf-8")).toBe("skill v2");
  });

  it("refreshes the record when the commit moved but no file differs", async () => {
    await runOrchestrator(uiOf(), {
      dest,
      net: netOf(snapshotOf(COMMIT_A, files), files),
      now: () => NOW,
    });
    const ui = uiOf();
    const result = await runOrchestrator(ui, {
      dest,
      net: netOf(snapshotOf(COMMIT_B, files), files),
      now: () => NOW,
    });
    expect(result.status).toBe("up-to-date");
    expect(ui.confirms).toEqual([]);
    const record = JSON.parse(readFileSync(join(dest, RECORD_NAME), "utf-8"));
    expect(record.commit).toBe(COMMIT_B);
  });

  it("asks before replacing a directory this setup did not place", async () => {
    place({ "mine.md": "m" });
    const ui = uiOf();
    const snapshot = snapshotOf(COMMIT_A, files);
    await runOrchestrator(ui, { dest, net: netOf(snapshot, files), now: () => NOW });
    expect(ui.confirms[0]?.title).toContain("Replace the existing");
    expect(ui.confirms[0]?.detail).toContain("Files you added (they are removed)");
  });

  it("reports an apply failure and leaves the existing directory as it was", async () => {
    place({ "mine.md": "m" });
    const snapshot = snapshotOf(COMMIT_A, files);
    const net = netOf(snapshot, files, { failOn: "SKILL.md" });
    const result = await runOrchestrator(uiOf(), { dest, net, now: () => NOW });
    expect(result.status).toBe("failed");
    expect(readFileSync(join(dest, "mine.md"), "utf-8")).toBe("m");
  });

  it("scanLocal skips the record and reports links", () => {
    place({ "SKILL.md": "x", [RECORD_NAME]: "{}" });
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(dest, "linked"), "junction");
    const scan = scanLocal(dest);
    expect([...scan.files.keys()]).toEqual(["SKILL.md"]);
    expect(scan.links).toEqual(["linked"]);
  });
});
