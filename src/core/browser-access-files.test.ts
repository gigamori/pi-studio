import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWSER_ACCESS_FILES_TYPE,
  FILES_CARD_ROW_LIMIT,
  FILES_SCAN_ENTRY_BUDGET,
  browserAccessFilePlaces,
  lastBrowserAccessFilesScanAt,
  readBrowserAccessFilesRecord,
  scanBrowserAccessFiles,
  type BrowserAccessFilePlaces,
  type BrowserAccessFilesFs,
  type BrowserAccessFilesRecord,
} from "./browser-access-files.ts";
import { createSharedHostPolicy, sharedClosedDirectories } from "./shared-host-policy.ts";

const RUN = 1_800_000_000_000;

let fixture: string | undefined;

function realDir(prefix: string) {
  fixture = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  return fixture;
}

afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

function put(file: string, content: string, mtimeMs: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

function places(partial: Partial<BrowserAccessFilePlaces> & { scratch: string }) {
  return { descendants: [], writable: [], workspace: [], skip: [], ...partial };
}

const rowsOf = (record: BrowserAccessFilesRecord) =>
  record.rows.map((row) => [row.place, path.relative(row.root, row.path), row.change]);

function fakeFs(options: { onReaddir?: () => void } = {}) {
  const nodes = new Map<string, { kind: "file" | "dir" | "link"; size: number; mtimeMs: number }>();
  const children = new Map<string, Set<string>>();
  const missing = () => Object.assign(new Error("not found"), { code: "ENOENT" });
  const add = (p: string, kind: "file" | "dir" | "link", mtimeMs = 0, size = 1) => {
    const full = path.resolve(p);
    nodes.set(full, { kind, size, mtimeMs });
    for (let cur = full; ; ) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent)!.add(path.basename(cur));
      if (!nodes.has(parent)) nodes.set(parent, { kind: "dir", size: 0, mtimeMs: 0 });
      cur = parent;
    }
  };
  const fs: BrowserAccessFilesFs = {
    async readdir(dir) {
      options.onReaddir?.();
      const node = nodes.get(path.resolve(dir));
      if (node?.kind !== "dir") throw missing();
      return [...(children.get(path.resolve(dir)) ?? [])].sort();
    },
    async lstat(file) {
      const node = nodes.get(path.resolve(file));
      if (!node) throw missing();
      return {
        isFile: () => node.kind === "file",
        isDirectory: () => node.kind === "dir",
        isSymbolicLink: () => node.kind === "link",
        size: node.size,
        mtimeMs: node.mtimeMs,
      };
    },
    async realpath(file) {
      if (!nodes.has(path.resolve(file))) throw missing();
      return path.resolve(file);
    },
  };
  return { fs, add };
}

const base = path.resolve("/fake-files");
const at = (...parts: string[]) => path.join(base, ...parts);

describe("what the scan reports as changed", () => {
  it("reports files created and modified in the scratch places against the last scan", async () => {
    const root = realDir("pi-files-scratch-");
    const scratch = path.join(root, "scratch", "own");
    const kid = path.join(root, "scratch", "kid");
    put(path.join(scratch, "same.txt"), "same", RUN - 60_000);
    put(path.join(scratch, "changed.txt"), "old", RUN - 60_000);
    mkdirSync(kid, { recursive: true });
    const where = places({ scratch, descendants: [kid] });
    const first = await scanBrowserAccessFiles({
      places: where,
      snapshot: undefined,
      since: RUN,
      runStartedAt: RUN,
    });
    expect(first.record.rows).toEqual([]);
    put(path.join(scratch, "changed.txt"), "changed", RUN - 60_000);
    put(path.join(scratch, "new.txt"), "new", RUN - 60_000);
    put(path.join(kid, "child.txt"), "child", RUN + 1000);
    const second = await scanBrowserAccessFiles({
      places: where,
      snapshot: first.snapshot,
      since: RUN,
      runStartedAt: RUN,
    });
    expect(rowsOf(second.record).sort()).toEqual(
      [
        ["descendant", "child.txt", "created"],
        ["scratch", "changed.txt", "modified"],
        ["scratch", "new.txt", "created"],
      ].sort(),
    );
    expect(second.worthRecording).toBe(true);
  });

  it("reports the shared places' files written since the run began, with two seconds of slack", async () => {
    const root = realDir("pi-files-shared-");
    const scratch = path.join(root, "scratch");
    const out = path.join(root, "out");
    const ws = path.join(root, "workspace");
    mkdirSync(scratch);
    put(path.join(out, "result.csv"), "r", RUN + 1000);
    put(path.join(ws, "inside-slack.txt"), "a", RUN - 1500);
    put(path.join(ws, "outside-slack.txt"), "b", RUN - 2500);
    put(path.join(ws, "untouched.txt"), "c", RUN - 600_000);
    const where = places({ scratch, writable: [out], workspace: [ws], skip: [out] });
    const scan = await scanBrowserAccessFiles({
      places: where,
      snapshot: new Map(),
      since: RUN,
      runStartedAt: RUN,
    });
    expect(rowsOf(scan.record)).toEqual([
      ["writable", "result.csv", "written"],
      ["workspace", "inside-slack.txt", "written"],
    ]);
    const unknownStart = await scanBrowserAccessFiles({
      places: where,
      snapshot: new Map(),
      since: RUN,
      runStartedAt: undefined,
    });
    expect(unknownStart.record.rows).toEqual([]);
    expect(unknownStart.record.runStartedAt).toBeUndefined();
  });

  it("reports the scratch files newer than the baseline as written on the first scan after loading", async () => {
    const root = realDir("pi-files-first-");
    const scratch = path.join(root, "scratch", "own");
    const kid = path.join(root, "scratch", "kid");
    put(path.join(scratch, "after.txt"), "a", RUN + 10_000);
    put(path.join(scratch, "inside-slack.txt"), "b", RUN - 1500);
    put(path.join(scratch, "before.txt"), "c", RUN - 2500);
    put(path.join(kid, "child.txt"), "d", RUN + 1);
    const where = places({ scratch, descendants: [kid] });
    const first = await scanBrowserAccessFiles({
      places: where,
      snapshot: undefined,
      since: RUN,
      runStartedAt: undefined,
    });
    expect(rowsOf(first.record).sort()).toEqual(
      [
        ["scratch", "after.txt", "written"],
        ["scratch", "inside-slack.txt", "written"],
        ["descendant", "child.txt", "written"],
      ].sort(),
    );
    expect([...first.snapshot.keys()].length).toBe(4);
    const next = await scanBrowserAccessFiles({
      places: where,
      snapshot: first.snapshot,
      since: RUN,
      runStartedAt: undefined,
    });
    expect(next.record.rows).toEqual([]);
    expect(next.worthRecording).toBe(false);
    expect(next.snapshot.size).toBe(4);
  });

  it("marks an upload as uploaded while it is as it was saved, and modified once changed", async () => {
    const { fs, add } = fakeFs();
    add(at("scratch", "uploads", "a.txt"), "file", RUN - 100, 3);
    add(at("scratch", "uploads", "b.txt"), "file", RUN + 500, 5);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch") }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        uploads: [
          { path: at("scratch", "uploads", "a.txt"), size: 3, mtimeMs: RUN - 100 },
          { path: at("scratch", "uploads", "b.txt"), size: 4, mtimeMs: RUN - 100 },
        ],
      },
      { fs },
    );
    expect(rowsOf(scan.record)).toEqual([
      ["scratch", path.join("uploads", "b.txt"), "modified"],
      ["scratch", path.join("uploads", "a.txt"), "uploaded"],
    ]);
  });
});

describe("where the scan looks", () => {
  it("does not enter links, junctions or the skipped directories, and lists no directories", async () => {
    const root = realDir("pi-files-skip-");
    const scratch = path.join(root, "scratch");
    const ws = path.join(root, "workspace");
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(scratch);
    for (const name of [
      ".git",
      "node_modules",
      "__pycache__",
      ".venv",
      "venv",
      ".cache",
      ".pytest_cache",
      ".mypy_cache",
      path.join("sub", ".git"),
      path.join("sub", "node_modules", "deep"),
    ]) {
      put(path.join(ws, name, "inside.txt"), "x", RUN + 1000);
    }
    put(path.join(elsewhere, "linked.txt"), "x", RUN + 1000);
    symlinkSync(
      elsewhere,
      path.join(ws, "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    mkdirSync(path.join(ws, "fresh-empty-dir"));
    put(path.join(ws, "sub", "new.txt"), "x", RUN + 1000);
    put(path.join(ws, "top.txt"), "x", RUN + 1000);
    const scan = await scanBrowserAccessFiles({
      places: places({ scratch, workspace: [ws] }),
      snapshot: new Map(),
      since: RUN,
      runStartedAt: RUN,
    });
    expect(rowsOf(scan.record).sort()).toEqual(
      [
        ["workspace", path.join("sub", "new.txt"), "written"],
        ["workspace", "top.txt", "written"],
      ].sort(),
    );
  });

  it("gives a file to the first place that holds it and skips the scratch root, closed places and writable places in the workspace", async () => {
    const root = realDir("pi-files-order-");
    const ws = path.join(root, "workspace");
    const scratchRoot = path.join(ws, "scratch-root");
    const own = path.join(scratchRoot, "own");
    const out = path.join(ws, "out");
    const closed = path.join(ws, "closed");
    put(path.join(own, "mine.txt"), "x", RUN + 1000);
    put(path.join(scratchRoot, "other", "theirs.txt"), "x", RUN + 1000);
    put(path.join(out, "result.csv"), "x", RUN + 1000);
    put(path.join(closed, "secret.txt"), "x", RUN + 1000);
    put(path.join(ws, ".pi", "mcp.json"), "{}", RUN + 1000);
    put(path.join(ws, "new.txt"), "x", RUN + 1000);
    const scan = await scanBrowserAccessFiles({
      places: places({
        scratch: own,
        writable: [out],
        workspace: [ws],
        skip: [scratchRoot, closed, out, path.join(ws, ".pi", "mcp.json")],
      }),
      snapshot: new Map(),
      since: RUN,
      runStartedAt: RUN,
    });
    expect(rowsOf(scan.record)).toEqual([
      ["scratch", "mine.txt", "created"],
      ["writable", "result.csv", "written"],
      ["workspace", "new.txt", "written"],
    ]);
    const unskipped = await scanBrowserAccessFiles({
      places: places({
        scratch: own,
        writable: [out],
        workspace: [ws],
        skip: [scratchRoot, closed, path.join(ws, ".pi", "mcp.json")],
      }),
      snapshot: new Map(),
      since: RUN,
      runStartedAt: RUN,
    });
    expect(rowsOf(unskipped.record)).toEqual(rowsOf(scan.record));
  });

  it("builds a session's places and what the workspace walk skips from the host policy", () => {
    const root = realDir("pi-files-places-");
    const ws = path.join(root, "workspace");
    const agentDir = path.join(root, "agent");
    mkdirSync(path.join(ws, "out"), { recursive: true });
    mkdirSync(path.join(agentDir, "sessions"), { recursive: true });
    const shared = path.join(agentDir, "pi-studio-web", "shared");
    const policy = createSharedHostPolicy(shared, {
      workspaceFolders: [ws],
      writablePaths: ["out"],
      closedDirectories: sharedClosedDirectories({
        agentDir,
        caddyDir: path.join(root, "caddy"),
        sharedDataDir: shared,
        sessionDirs: [path.join(agentDir, "sessions")],
      }),
    });
    const kidFile = path.join(policy.sessionsDir, "kid.jsonl");
    writeFileSync(kidFile, "{}\n");
    const entries = [
      { type: "message", details: { childSessionId: "kid", childSessionPath: kidFile } },
    ];
    const found = browserAccessFilePlaces(policy, { sessionId: "own", entries, agentDir })!;
    expect(found.scratch).toBe(path.join(policy.scratchRoot!, "own"));
    expect(found.descendants).toEqual([path.join(policy.scratchRoot!, "kid")]);
    expect(found.writable).toEqual([path.join(ws, "out")]);
    expect(found.workspace).toEqual([ws]);
    expect(found.skip).toEqual(
      expect.arrayContaining([
        policy.scratchRoot!,
        policy.dataDir,
        agentDir,
        ...policy.closedDirectories!,
        path.join(ws, "out"),
        path.join(ws, ".pi", "mcp.json"),
      ]),
    );
    expect(browserAccessFilePlaces(policy, { sessionId: "../x", entries, agentDir })).toBe(
      undefined,
    );
  });

  it("leaves out the rows the session may not read", async () => {
    const { fs, add } = fakeFs();
    add(at("ws", "open.txt"), "file", RUN + 10);
    add(at("ws", "secret", "hidden.txt"), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        listable: (file) => !file.includes(`${path.sep}secret${path.sep}`),
      },
      { fs },
    );
    expect(rowsOf(scan.record)).toEqual([["workspace", "open.txt", "written"]]);
    expect(scan.record.cuts).toEqual([]);
  });
});

describe("the limits of one scan", () => {
  it("gives each place its own entry budget, so a huge writable place starves neither the scratch nor the workspace", async () => {
    const { fs, add } = fakeFs();
    for (let i = 0; i < 5; i++) add(at("scratch", `s${i}.txt`), "file", RUN + 10);
    for (let i = 0; i < FILES_SCAN_ENTRY_BUDGET + 5000; i++) {
      add(at("out", `f${String(i).padStart(5, "0")}.txt`), "file", 0);
    }
    for (let i = 0; i < 3; i++) add(at("ws", `w${i}.txt`), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), writable: [at("out")], workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs },
    );
    const count = (place: string) => scan.record.rows.filter((row) => row.place === place).length;
    expect(count("scratch")).toBe(5);
    expect(count("workspace")).toBe(3);
    expect(scan.record.cuts).toEqual([{ place: "writable", omittedRows: 0, stopped: "entries" }]);
  });

  it("gives the writable places a budget of their own when the scratch directory is huge", async () => {
    const { fs, add } = fakeFs();
    const before = new Map<string, { size: number; mtimeMs: number }>();
    for (let i = 0; i < FILES_SCAN_ENTRY_BUDGET + 500; i++) {
      const file = at("scratch", `f${String(i).padStart(5, "0")}.txt`);
      add(file, "file", 0);
      before.set(file, { size: 1, mtimeMs: 0 });
    }
    add(at("out", "result.csv"), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), writable: [at("out")] }),
        snapshot: before,
        since: RUN,
        runStartedAt: RUN,
      },
      { fs },
    );
    expect(rowsOf(scan.record)).toEqual([["writable", "result.csv", "written"]]);
    expect(scan.record.cuts).toEqual([{ place: "scratch", omittedRows: 0, stopped: "entries" }]);
    expect(scan.snapshot.size).toBe(before.size);
    expect(scan.snapshot.get(at("scratch", "f20499.txt"))).toEqual({ size: 1, mtimeMs: 0 });
  });

  it("walks the shared places' directories newest first, so a new run directory is seen before the budget runs out", async () => {
    const { fs, add } = fakeFs();
    for (let d = 0; d < 30; d++) {
      const dir = at("out", `old-${String(d).padStart(2, "0")}`);
      add(dir, "dir", 1000 + d);
      for (let i = 0; i < 1000; i++) add(path.join(dir, `f${i}.txt`), "file", 0);
    }
    add(at("out", "zzz-run", "result.csv"), "file", RUN + 5);
    add(at("out", "zzz-run"), "dir", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), writable: [at("out")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs },
    );
    expect(rowsOf(scan.record)).toEqual([
      ["writable", path.join("zzz-run", "result.csv"), "written"],
    ]);
    expect(scan.record.cuts).toEqual([{ place: "writable", omittedRows: 0, stopped: "entries" }]);
  });

  it("does not look deeper than the depth limit and names the place", async () => {
    const { fs, add } = fakeFs();
    const chain = Array.from({ length: 12 }, (_, i) => `d${i + 1}`);
    add(at("scratch", ...chain.slice(0, 11), "ok.txt"), "file", RUN + 10);
    add(at("scratch", ...chain, "deep.txt"), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch") }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs },
    );
    expect(scan.record.rows.map((row) => path.basename(row.path))).toEqual(["ok.txt"]);
    expect(scan.record.cuts).toEqual([{ place: "scratch", omittedRows: 0, stopped: "depth" }]);
  });

  it("stops at the time limit and names every place it did not see in full", async () => {
    const clock = { now: 0 };
    const { fs, add } = fakeFs({ onReaddir: () => (clock.now += 3000) });
    add(at("scratch", "a.txt"), "file", RUN + 10);
    add(at("scratch", "one", "b.txt"), "file", RUN + 10);
    add(at("scratch", "two", "c.txt"), "file", RUN + 10);
    add(at("kid", "d.txt"), "file", RUN + 10);
    add(at("out", "e.txt"), "file", RUN + 10);
    add(at("ws", "f.txt"), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({
          scratch: at("scratch"),
          descendants: [at("kid")],
          writable: [at("out")],
          workspace: [at("ws")],
        }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs, now: () => clock.now },
    );
    expect(scan.record.rows.map((row) => path.basename(row.path)).sort()).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    expect(scan.record.cuts).toEqual([
      { place: "descendant", omittedRows: 0, stopped: "time" },
      { place: "writable", omittedRows: 0, stopped: "time" },
      { place: "workspace", omittedRows: 0, stopped: "time" },
    ]);
    expect(scan.worthRecording).toBe(true);
  });

  it("keeps a limited number of rows by place and newest first, and counts the rest per place", async () => {
    const { fs, add } = fakeFs();
    for (let i = 0; i < 30; i++) add(at("scratch", `s${i}.txt`), "file", RUN + i);
    for (let i = 0; i < 40; i++) add(at("ws", `w${i}.txt`), "file", RUN + i);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs },
    );
    expect(scan.record.rows.length).toBe(FILES_CARD_ROW_LIMIT);
    expect(scan.record.rows[0]!.path).toBe(at("scratch", "s29.txt"));
    expect(scan.record.rows[30]!.path).toBe(at("ws", "w39.txt"));
    expect(scan.record.rows.at(-1)!.path).toBe(at("ws", "w20.txt"));
    expect(scan.record.cuts).toEqual([{ place: "workspace", omittedRows: 20 }]);
  });

  it("read-checks only the rows that fill the card and counts the rest unchecked", async () => {
    const { fs, add } = fakeFs();
    for (let i = 0; i < 5000; i++) {
      add(at("ws", `w${String(i).padStart(4, "0")}.txt`), "file", RUN + i);
    }
    const checked: string[] = [];
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        listable: (file) => {
          checked.push(file);
          return true;
        },
      },
      { fs },
    );
    expect(checked.length).toBe(FILES_CARD_ROW_LIMIT);
    expect(checked).toEqual(scan.record.rows.map((row) => row.path));
    expect(scan.record.rows[0]!.path).toBe(at("ws", "w4999.txt"));
    expect(scan.record.cuts).toEqual([
      { place: "workspace", omittedRows: 5000 - FILES_CARD_ROW_LIMIT },
    ]);
  });

  it("skips the rows the session may not read until the card is full, and counts the unchecked rest as left out", async () => {
    const { fs, add } = fakeFs();
    for (let i = 0; i < 200; i++) add(at("ws", "secret", `n${i}.txt`), "file", RUN + 1000 + i);
    for (let i = 0; i < 100; i++) {
      add(at("ws", "open", `o${String(i).padStart(3, "0")}.txt`), "file", RUN + 500 + i);
    }
    for (let i = 0; i < 100; i++) add(at("ws", "secret", `old${i}.txt`), "file", RUN + i);
    let calls = 0;
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        listable: (file) => {
          calls++;
          return !file.includes(`${path.sep}secret${path.sep}`);
        },
      },
      { fs },
    );
    expect(calls).toBe(200 + FILES_CARD_ROW_LIMIT);
    expect(scan.record.rows.length).toBe(FILES_CARD_ROW_LIMIT);
    expect(scan.record.rows.every((row) => path.dirname(row.path) === at("ws", "open"))).toBe(true);
    expect(scan.record.rows[0]!.path).toBe(at("ws", "open", "o099.txt"));
    expect(scan.record.rows.at(-1)!.path).toBe(at("ws", "open", "o050.txt"));
    expect(scan.record.cuts).toEqual([{ place: "workspace", omittedRows: 150 }]);
  });

  it("stops the read checks at the time limit and names the places whose rows were left unchecked", async () => {
    const clock = { now: 0 };
    const { fs, add } = fakeFs();
    for (let i = 0; i < 20; i++) {
      add(at("scratch", `s${String(i).padStart(2, "0")}.txt`), "file", RUN + i);
    }
    for (let i = 0; i < 5; i++) add(at("ws", `w${i}.txt`), "file", RUN + i);
    let calls = 0;
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch"), workspace: [at("ws")] }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        listable: () => {
          calls++;
          clock.now += 1000;
          return true;
        },
      },
      { fs, now: () => clock.now },
    );
    expect(calls).toBe(10);
    expect(scan.record.rows.map((row) => path.basename(row.path))).toEqual(
      Array.from({ length: 10 }, (_, i) => `s${19 - i}.txt`),
    );
    expect(scan.record.cuts).toEqual([
      { place: "scratch", omittedRows: 0, stopped: "time" },
      { place: "workspace", omittedRows: 0, stopped: "time" },
    ]);
    expect(scan.worthRecording).toBe(true);
  });

  it("leaves time to read-check the rows of a walk that ran out of time", async () => {
    const clock = { now: 0 };
    const { fs, add } = fakeFs({ onReaddir: () => (clock.now += 3000) });
    add(at("scratch", "a.txt"), "file", RUN + 10);
    add(at("scratch", "one", "b.txt"), "file", RUN + 10);
    add(at("kid", "c.txt"), "file", RUN + 10);
    add(at("ws", "d.txt"), "file", RUN + 10);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({
          scratch: at("scratch"),
          descendants: [at("kid")],
          workspace: [at("ws")],
        }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
        listable: () => true,
      },
      { fs, now: () => clock.now },
    );
    expect(scan.record.rows.map((row) => path.basename(row.path))).toEqual(["a.txt", "b.txt"]);
    expect(scan.record.cuts).toEqual([
      { place: "descendant", omittedRows: 0, stopped: "time" },
      { place: "workspace", omittedRows: 0, stopped: "time" },
    ]);
  });
});

describe("the record of a scan", () => {
  it("reads back what a scan wrote, refuses another form, and finds the time of the last one", async () => {
    const { fs, add } = fakeFs();
    add(at("scratch", "a.txt"), "file", RUN + 10, 7);
    const scan = await scanBrowserAccessFiles(
      {
        places: places({ scratch: at("scratch") }),
        snapshot: new Map(),
        since: RUN,
        runStartedAt: RUN,
      },
      { fs, now: () => RUN + 99 },
    );
    const stored = JSON.parse(JSON.stringify(scan.record)) as unknown;
    expect(readBrowserAccessFilesRecord(stored)).toEqual(scan.record);
    expect(scan.record).toMatchObject({ version: 1, runStartedAt: RUN, scannedAt: RUN + 99 });
    expect(scan.record.rows[0]).toEqual({
      path: at("scratch", "a.txt"),
      root: at("scratch"),
      place: "scratch",
      change: "created",
      size: 7,
      mtimeMs: RUN + 10,
    });
    expect(readBrowserAccessFilesRecord({ ...scan.record, version: 2 })).toBeUndefined();
    expect(
      readBrowserAccessFilesRecord({
        ...scan.record,
        rows: [{ ...scan.record.rows[0], change: "deleted" }],
      }),
    ).toBeUndefined();
    expect(
      readBrowserAccessFilesRecord({
        ...scan.record,
        cuts: [{ place: "scratch", omittedRows: 1, stopped: "tired" }],
      }),
    ).toBeUndefined();
    const entry = (data: unknown) => ({
      type: "custom",
      customType: BROWSER_ACCESS_FILES_TYPE,
      data,
    });
    expect(
      lastBrowserAccessFilesScanAt([
        entry({ ...scan.record, scannedAt: 5 }),
        entry(scan.record),
        entry({ broken: true }),
        { type: "message" },
      ]),
    ).toBe(RUN + 99);
    expect(lastBrowserAccessFilesScanAt([{ type: "message" }])).toBeUndefined();
  });
});
