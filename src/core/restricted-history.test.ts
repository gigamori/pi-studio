import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { BROWSER_ACCESS_FORK_TYPE, browserAccessForkRecord } from "./shared-host-policy.ts";
import {
  completeLines,
  forkSessionManager,
  listVsCodeHistory,
  writeHistorySnapshot,
} from "./restricted-history.ts";

let fixture: string | undefined;

afterEach(() => {
  if (fixture) fs.rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

function dirs() {
  fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-vscode-history-")));
  const workspace = path.join(fixture, "workspace");
  const other = path.join(fixture, "other");
  const vscodeDir = path.join(fixture, "vscode-sessions");
  const configuredDir = path.join(fixture, "configured-sessions");
  const sessionsDir = path.join(fixture, "shared", "sessions");
  for (const dir of [workspace, other, vscodeDir, configuredDir, sessionsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return { workspace, other, vscodeDir, configuredDir, sessionsDir };
}

const time = "2026-12-01T00:00:00.000Z";

function sessionLines(id: string, cwd: string, name?: string): string[] {
  const message = (entryId: string, parentId: string | null, role: string, text: string) =>
    JSON.stringify({
      type: "message",
      id: entryId,
      parentId,
      timestamp: time,
      message:
        role === "user"
          ? { role, content: text, timestamp: 1 }
          : { role, content: [{ type: "text", text }], timestamp: 2 },
    });
  return [
    JSON.stringify({ type: "session", version: 3, id, timestamp: time, cwd }),
    message("u1", null, "user", "first question"),
    message("a1", "u1", "assistant", "first answer"),
    message("u2", "a1", "user", "second question"),
    message("a2", "u2", "assistant", "second answer"),
    ...(name
      ? [JSON.stringify({ type: "session_info", id: "n1", parentId: "a2", timestamp: time, name })]
      : []),
  ];
}

const PARTIAL = '{"type":"message","id":"u3","parentId":"a2","message":{"role":"us';

function writeSession(dir: string, id: string, cwd: string, options: { partial?: boolean } = {}) {
  const file = path.join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`);
  const lines = sessionLines(id, cwd, `name of ${id}`);
  fs.writeFileSync(file, `${lines.join("\n")}\n${options.partial ? PARTIAL : ""}`);
  return file;
}

describe("completeLines", () => {
  it("keeps the lines up to the last newline only", () => {
    expect(completeLines(Buffer.from("a\nb\nhalf")).toString()).toBe("a\nb\n");
    expect(completeLines(Buffer.from("a\n")).toString()).toBe("a\n");
    expect(completeLines(Buffer.from("half")).length).toBe(0);
  });
});

describe("listVsCodeHistory", () => {
  it("lists the sessions of the workspace from every directory once, and writes none of them", async () => {
    const d = dirs();
    const own = writeSession(d.vscodeDir, "v-own", d.workspace, { partial: true });
    const elsewhere = writeSession(d.vscodeDir, "v-other", d.other);
    const configured = writeSession(d.configuredDir, "v-conf", d.workspace);
    fs.copyFileSync(own, path.join(d.configuredDir, path.basename(own)));
    const before = [own, elsewhere, configured].map((f) => fs.readFileSync(f));

    const found = await listVsCodeHistory(
      [d.vscodeDir, d.configuredDir, path.join(d.workspace, "missing")],
      d.workspace,
    );

    expect(found.map((s) => s.id).sort()).toEqual(["v-conf", "v-own"]);
    expect(found.find((s) => s.id === "v-own")?.name).toBe("name of v-own");
    expect([own, elsewhere, configured].map((f) => fs.readFileSync(f))).toEqual(before);
    expect(fs.existsSync(path.join(d.workspace, "missing"))).toBe(false);
  });
});

describe("writeHistorySnapshot", () => {
  it("copies the whole lines only, and leaves the original byte for byte", () => {
    const d = dirs();
    const original = writeSession(d.vscodeDir, "v1", d.workspace, { partial: true });
    const before = fs.readFileSync(original);
    const snapshot = path.join(fixture!, "snapshots", "v1.jsonl");

    expect(writeHistorySnapshot(original, snapshot)).toBe(true);

    const copied = fs.readFileSync(snapshot, "utf8");
    expect(copied.endsWith("\n")).toBe(true);
    expect(copied).not.toContain('"u3"');
    expect(copied.split("\n").filter((l) => l).length).toBe(6);
    expect(fs.readFileSync(original)).toEqual(before);
  });

  it("writes nothing for a file that does not start with a session header", () => {
    const d = dirs();
    const original = path.join(d.vscodeDir, "not-a-session.jsonl");
    fs.writeFileSync(original, '{"type":"message"}\n');
    const snapshot = path.join(fixture!, "snapshots", "x.jsonl");
    expect(writeHistorySnapshot(original, snapshot)).toBe(false);
    expect(fs.existsSync(snapshot)).toBe(false);
  });

  it("is needed: pi's loader appends to an original whose last line has no newline", () => {
    const d = dirs();
    const original = writeSession(d.vscodeDir, "v1", d.workspace, { partial: true });
    const before = fs.readFileSync(original);
    SessionManager.open(original, d.sessionsDir, d.workspace);
    expect(fs.readFileSync(original).equals(before), "pi's loader left the file as it was").toBe(
      false,
    );
  });
});

describe("forkSessionManager", () => {
  it("forks a copy of the VS Code history into the shared history with its record, and leaves the copy", () => {
    const d = dirs();
    const original = writeSession(d.vscodeDir, "v1", d.other, { partial: true });
    const originalBytes = fs.readFileSync(original);
    const copy = path.join(fixture!, "fork-snapshots", "v1.jsonl");
    writeHistorySnapshot(original, copy);
    const copyBytes = fs.readFileSync(copy);

    const { manager, record } = forkSessionManager({
      file: copy,
      entryId: "u2",
      sessionsDir: d.sessionsDir,
      cwd: d.workspace,
      sourceSessionId: "v1",
      sourceKind: "vscode",
    });

    expect(record).toEqual({ sourceSessionId: "v1", sourceEntryId: "a1", sourceKind: "vscode" });
    const file = manager.getSessionFile()!;
    expect(path.dirname(file)).toBe(d.sessionsDir);
    const lines = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l)
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ type: "session", cwd: d.workspace, parentSession: copy });
    expect(lines[0].id).not.toBe("v1");
    expect(lines.map((e) => e.id).slice(1, 3)).toEqual(["u1", "a1"]);
    expect(lines.some((e) => e.id === "u2")).toBe(false);
    expect(lines.at(-1)).toMatchObject({ type: "custom", customType: BROWSER_ACCESS_FORK_TYPE });
    expect(browserAccessForkRecord(lines)).toEqual(record);
    expect(fs.readFileSync(copy)).toEqual(copyBytes);
    expect(fs.readFileSync(original)).toEqual(originalBytes);
  });

  it("forks a session of the shared history without writing its file", () => {
    const d = dirs();
    const source = writeSession(d.sessionsDir, "s1", d.workspace);
    const before = fs.readFileSync(source);
    const { manager, record } = forkSessionManager({
      file: source,
      entryId: "u2",
      sessionsDir: d.sessionsDir,
      cwd: d.workspace,
      sourceSessionId: "s1",
      sourceKind: "shared",
    });
    expect(record.sourceKind).toBe("shared");
    expect(manager.getSessionId()).not.toBe("s1");
    expect(manager.getHeader()?.parentSession).toBe(source);
    expect(fs.readFileSync(source)).toEqual(before);
  });

  it("starts a session with only the record when it forks before the first message", () => {
    const d = dirs();
    const source = writeSession(d.sessionsDir, "s1", d.workspace);
    const { manager, record } = forkSessionManager({
      file: source,
      entryId: "u1",
      sessionsDir: d.sessionsDir,
      cwd: d.workspace,
      sourceSessionId: "s1",
      sourceKind: "shared",
    });
    expect(record.sourceEntryId).toBeNull();
    expect(manager.getHeader()?.parentSession).toBe(path.resolve(source));
    expect(manager.getHeader()?.cwd).toBe(d.workspace);
    expect(browserAccessForkRecord(manager.getEntries())).toEqual(record);
    expect(manager.getEntries().filter((e) => e.type === "message")).toEqual([]);
  });

  it("refuses an entry that is not a saved user message", () => {
    const d = dirs();
    const source = writeSession(d.sessionsDir, "s1", d.workspace);
    const fork = (entryId: string) =>
      forkSessionManager({
        file: source,
        entryId,
        sessionsDir: d.sessionsDir,
        cwd: d.workspace,
        sourceSessionId: "s1",
        sourceKind: "shared",
      });
    expect(() => fork("a1")).toThrow(/not saved/);
    expect(() => fork("u9")).toThrow(/not saved/);
  });
});
