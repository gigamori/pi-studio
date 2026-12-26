import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MementoLike } from "../core/transport.ts";
import {
  parseAccessRules,
  realAccessPath,
  resolveAccess,
  type AccessLevel,
  type AccessRuleFile,
} from "./access-rules.ts";
import {
  ACCESS_RULES_RECORD_KEY_PREFIX,
  AccessRulesService,
  canonicalAccessRules,
  sameAccessRules,
  type AccessRulesReader,
} from "./access-rules-service.ts";
import {
  defaultWorktreeFsIo,
  isPathWithin,
  isSamePath,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";

class MapStore implements MementoLike {
  readonly values = new Map<string, unknown>();
  failing = false;
  writes = 0;
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
  }
  update(key: string, value: unknown): Promise<void> {
    this.writes += 1;
    if (this.failing) return Promise.reject(new Error("store is read-only"));
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
    return Promise.resolve();
  }
}

const A = { version: 1, rules: [{ path: "secrets", access: "none" }] };
const B = {
  version: 1,
  rules: [
    { path: "secrets", access: "read" },
    { path: "docs", access: "none" },
  ],
};
const C = { version: 1, rules: [{ path: "docs", access: "read" }] };

let base: string;
let counter = 0;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "access-rules-service-")));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function newRoot(): string {
  counter += 1;
  const root = join(base, `root${counter}`);
  mkdirSync(root, { recursive: true });
  return root;
}

function rulesPath(root: string): string {
  return join(root, ".pi", "access-rules.yaml");
}

function writeRules(root: string, content: unknown): void {
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(
    rulesPath(root),
    typeof content === "string" ? content : JSON.stringify(content, null, 2),
  );
}

function removeRules(root: string): void {
  rmSync(rulesPath(root), { force: true });
}

function recordKey(root: string): string {
  const real = realAccessPath(root);
  if (!real.ok) throw new Error("no real path");
  return ACCESS_RULES_RECORD_KEY_PREFIX + real.path;
}

function level(reader: AccessRulesReader, path: string, io?: WorktreeFsIo): AccessLevel {
  return resolveAccess(path, reader(), io).access;
}

function parsed(text: string): AccessRuleFile {
  const result = parseAccessRules(text);
  if (!result.ok) throw new Error(result.reason);
  return result.file;
}

function recordedFile(store: MapStore, root: string): unknown {
  return (store.values.get(recordKey(root)) as { file?: unknown } | undefined)?.file;
}

async function withRecord(content: unknown): Promise<{
  root: string;
  store: MapStore;
  service: AccessRulesService;
}> {
  const root = newRoot();
  const store = new MapStore();
  const service = new AccessRulesService({ store });
  writeRules(root, content);
  await service.refresh([root]);
  return { root, store, service };
}

function aliasIo(alias: string, target: string): WorktreeFsIo {
  const route = (path: string) =>
    isPathWithin(path, alias) ? join(target, relative(alias, path)) : path;
  return {
    realpath: (path) => defaultWorktreeFsIo.realpath(route(path)),
    stat: (path) => defaultWorktreeFsIo.stat(route(path)),
    readFile: (path) => defaultWorktreeFsIo.readFile(route(path)),
    readdir: (path) => defaultWorktreeFsIo.readdir(route(path)),
  };
}

describe("AccessRulesService: the state of a root", () => {
  it("does nothing for a root with no rules file and no record", async () => {
    const root = newRoot();
    const store = new MapStore();
    const service = new AccessRulesService({ store });
    const check = await service.refresh([root]);
    expect(check).toEqual({ notices: [], errors: [] });
    expect(service.state(root)?.status).toBe("unruled");
    expect(store.writes).toBe(0);
    for (const path of [root, join(root, "secrets", "a.txt"), join(root, "src", "x.ts")]) {
      expect(level(service.effectiveRoots, path)).toBe("write");
    }
  });

  it("applies, records and notices a valid rules file seen for the first time", async () => {
    const root = newRoot();
    const store = new MapStore();
    const service = new AccessRulesService({ store });
    writeRules(root, A);
    const check = await service.refresh([root]);
    expect(check.notices.map((notice) => notice.kind)).toEqual(["applied"]);
    expect(check.errors).toEqual([]);
    expect(service.state(root)?.status).toBe("approved");
    expect(recordedFile(store, root)).toEqual(A);
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");
  });

  it("changes nothing when the file differs from the record only in whitespace and order", async () => {
    const { root, store, service } = await withRecord(B);
    const stored = store.values.get(recordKey(root));
    const writes = store.writes;
    writeRules(
      root,
      '{"rules":[{"access":"none","path":"./docs/"},\n\n   {"path":"secrets","access":"read"}],"version":1}',
    );
    const check = await service.refresh([root]);
    expect(check).toEqual({ notices: [], errors: [] });
    expect(service.state(root)?.status).toBe("approved");
    expect(store.writes).toBe(writes);
    expect(store.values.get(recordKey(root))).toBe(stored);
  });

  it("keeps the record in effect for a changed file until it is approved", async () => {
    const { root, store, service } = await withRecord(A);
    writeRules(root, B);
    const check = await service.refresh([root]);
    const state = service.state(root)!;
    expect(check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    expect(state).toMatchObject({ status: "pending", change: "changed", approvable: true });
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");

    const approval = await service.approve(root, state.pendingId!);
    expect(approval).toMatchObject({ ok: true, outcome: "replaced" });
    expect(service.state(root)?.status).toBe("approved");
    expect(recordedFile(store, root)).toEqual(canonicalAccessRules(parsed(JSON.stringify(B))));
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("read");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("none");
  });

  it("keeps the record in effect for a deleted file, and approving the deletion removes the record", async () => {
    const { root, store, service } = await withRecord(A);
    removeRules(root);
    const check = await service.refresh([root]);
    const state = service.state(root)!;
    expect(check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    expect(state).toMatchObject({ status: "pending", change: "deleted", approvable: true });
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");

    const approval = await service.approve(root, state.pendingId!);
    expect(approval).toMatchObject({ ok: true, outcome: "removed" });
    expect(store.values.has(recordKey(root))).toBe(false);
    expect(service.state(root)?.status).toBe("unruled");
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("write");
  });

  it("keeps the record in effect for a broken file and refuses to approve it", async () => {
    const { root, store, service } = await withRecord(A);
    writeRules(root, '{ "version": 1, "rules": [');
    const check = await service.refresh([root]);
    const state = service.state(root)!;
    expect(check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    expect(state).toMatchObject({ status: "pending", change: "broken", approvable: false });
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");

    const approval = await service.approve(root, state.pendingId!);
    expect(approval).toMatchObject({ ok: false, reason: "not-approvable" });
    expect(recordedFile(store, root)).toEqual(A);
    expect(service.state(root)?.status).toBe("pending");
  });

  it("makes the whole root none for a broken file with no record and refuses to approve it", async () => {
    const root = newRoot();
    const store = new MapStore();
    const service = new AccessRulesService({ store });
    writeRules(root, { version: 2, rules: [] });
    const check = await service.refresh([root]);
    const state = service.state(root)!;
    expect(check.notices.map((notice) => notice.kind)).toEqual(["broken"]);
    expect(state.status).toBe("broken");
    expect(state.rootNoneReason).toContain('"version" must be 1');
    expect(store.values.size).toBe(0);
    for (const path of [root, join(root, "docs", "a.md"), join(root, "src")]) {
      expect(level(service.effectiveRoots, path)).toBe("none");
    }

    const approval = await service.approve(root, "anything");
    expect(approval).toMatchObject({ ok: false, reason: "not-approvable" });
    expect(store.values.size).toBe(0);
  });

  it("counts a file that parses but is refused when compiled as broken", async () => {
    const root = newRoot();
    const outside = newRoot();
    const io: WorktreeFsIo = {
      ...defaultWorktreeFsIo,
      realpath: (path) =>
        isSamePath(path, join(root, "tmp")) ? outside : defaultWorktreeFsIo.realpath(path),
    };
    const store = new MapStore();
    const service = new AccessRulesService({ store, io });
    writeRules(root, { version: 1, scratchDir: "tmp", rules: [{ path: ".", access: "read" }] });
    const check = await service.refresh([root]);
    expect(check.notices.map((notice) => notice.kind)).toEqual(["broken"]);
    expect(service.state(root)?.current).toMatchObject({ kind: "broken" });
    expect(service.state(root)?.rootNoneReason).toContain('"scratchDir" "tmp"');
    expect(level(service.effectiveRoots, join(root, "a.txt"), io)).toBe("none");

    writeRules(root, A);
    await service.refresh([root]);
    writeRules(root, { version: 1, scratchDir: "tmp", rules: [] });
    await service.refresh([root]);
    expect(service.state(root)).toMatchObject({
      status: "pending",
      change: "broken",
      approvable: false,
    });
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"), io)).toBe("none");
  });
});

describe("AccessRulesService: the YAML rules file", () => {
  const A_BLOCK = "version: 1\nrules:\n  - path: secrets\n    access: none\n";

  function writeOldName(root: string, name: string): void {
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi", name), JSON.stringify(A));
  }

  it("does not ask again when a JSON-era record meets the same rules written as YAML", async () => {
    const { root, store, service } = await withRecord(A);
    expect((store.values.get(recordKey(root)) as { text: string }).text).toBe(
      JSON.stringify(A, null, 2),
    );
    const writes = store.writes;
    writeRules(root, A_BLOCK);
    const check = await service.refresh([root]);
    expect(check).toEqual({ notices: [], errors: [] });
    expect(service.state(root)?.status).toBe("approved");
    expect(store.writes).toBe(writes);
  });

  it("asks when the same record meets YAML rules that differ", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, "version: 1\nrules:\n  - path: secrets\n    access: read\n");
    await service.refresh([root]);
    expect(service.state(root)).toMatchObject({ status: "pending", change: "changed" });
  });

  it("makes the whole root none for a broken YAML file with no record, and names the line", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, "version: 1\nrules:\n  - path: a\n    access: maybe\n");
    await service.refresh([root]);
    expect(service.state(root)?.status).toBe("broken");
    expect(service.state(root)?.rootNoneReason).toContain("line 4, column 13");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("none");
  });

  it("keeps the record in effect for a broken YAML file", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, "version: 1\nrules: [\n");
    await service.refresh([root]);
    expect(service.state(root)).toMatchObject({
      status: "pending",
      change: "broken",
      approvable: false,
    });
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");
  });

  it.each(["access-rules.json", "access-rules.yml"])(
    "ignores a %s with no record, without a notice",
    async (name) => {
      const root = newRoot();
      const store = new MapStore();
      const service = new AccessRulesService({ store });
      writeOldName(root, name);
      const check = await service.refresh([root]);
      expect(check).toEqual({ notices: [], errors: [] });
      expect(service.state(root)?.status).toBe("unruled");
      expect(store.writes).toBe(0);
      expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("write");
    },
  );

  it.each(["access-rules.json", "access-rules.yml"])(
    "treats a root with a record and only a %s as a deleted file",
    async (name) => {
      const { root, service } = await withRecord(A);
      removeRules(root);
      writeOldName(root, name);
      await service.refresh([root]);
      expect(service.state(root)).toMatchObject({
        status: "pending",
        change: "deleted",
        approvable: true,
      });
      expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    },
  );
});

describe("AccessRulesService: comparing rules files", () => {
  const same = (a: string, b: string) => sameAccessRules(parsed(a), parsed(b));

  it("does not count whitespace, key order or the order of rules", () => {
    expect(
      same(
        '{"version":1,"rules":[{"path":"a","access":"none"},{"path":"b","access":"read"}]}',
        '{ "rules": [ { "access": "read", "path": "b" },\n { "path": "a", "access": "none" } ],\n "version": 1 }',
      ),
    ).toBe(true);
    expect(
      same(
        '{"version":1,"scratchDir":"tmp","rules":[]}',
        '{"rules":[],"scratchDir":"tmp","version":1}',
      ),
    ).toBe(true);
  });

  it("does not count spellings the parse makes the same", () => {
    expect(
      same(
        '{"version":1,"rules":[{"path":"./a//b/","access":"none"}]}',
        '{"version":1,"rules":[{"path":"a/b","access":"none"}]}',
      ),
    ).toBe(true);
  });

  it("counts any other difference", () => {
    const a = '{"version":1,"rules":[{"path":"a","access":"none"}]}';
    expect(same(a, '{"version":1,"rules":[{"path":"a","access":"read"}]}')).toBe(false);
    expect(same(a, '{"version":1,"rules":[{"path":"A","access":"none"}]}')).toBe(false);
    expect(same(a, '{"version":1,"scratchDir":"tmp","rules":[{"path":"a","access":"none"}]}')).toBe(
      false,
    );
    expect(
      same(a, '{"version":1,"rules":[{"path":"a","access":"none"},{"path":"a","access":"none"}]}'),
    ).toBe(false);
    expect(same(a, '{"version":1,"rules":[]}')).toBe(false);
  });
});

describe("AccessRulesService: notices", () => {
  it("notices the same pending content once", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, B);
    expect((await service.refresh([root])).notices).toHaveLength(1);
    expect((await service.refresh([root])).notices).toHaveLength(0);
    writeRules(root, JSON.stringify(B));
    expect((await service.refresh([root])).notices).toHaveLength(0);
  });

  it("notices again when the pending content changes", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, B);
    await service.refresh([root]);
    writeRules(root, C);
    const check = await service.refresh([root]);
    expect(check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    removeRules(root);
    expect((await service.refresh([root])).notices.map((notice) => notice.state.change)).toEqual([
      "deleted",
    ]);
  });

  it("notices again when the same change comes back after the root settled", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, B);
    await service.refresh([root]);
    writeRules(root, A);
    expect((await service.refresh([root])).notices).toHaveLength(0);
    writeRules(root, B);
    expect((await service.refresh([root])).notices).toHaveLength(1);
  });

  it("notices a broken root with no record once", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, "not json");
    expect((await service.refresh([root])).notices).toHaveLength(1);
    expect((await service.refresh([root])).notices).toHaveLength(0);
  });

  it("does not notice an approval as a new change", async () => {
    const { root, service } = await withRecord(A);
    writeRules(root, B);
    await service.refresh([root]);
    const approval = await service.approve(root, service.state(root)!.pendingId!);
    expect(approval.check.notices).toEqual([]);
    expect((await service.refresh([root])).notices).toEqual([]);
  });
});

describe("AccessRulesService: approval", () => {
  it("refuses an approval whose content changed after it was shown", async () => {
    const { root, store, service } = await withRecord(A);
    writeRules(root, B);
    await service.refresh([root]);
    const shown = service.state(root)!.pendingId!;
    writeRules(root, C);
    const approval = await service.approve(root, shown);
    expect(approval).toMatchObject({ ok: false, reason: "stale" });
    expect(approval.check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    expect(recordedFile(store, root)).toEqual(A);
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");
  });

  it("refuses to approve a root that waits for nothing", async () => {
    const { root, service } = await withRecord(A);
    expect(await service.approve(root, "anything")).toMatchObject({
      ok: false,
      reason: "not-pending",
    });
  });

  it("refuses a root it does not check", async () => {
    const { service } = await withRecord(A);
    expect(await service.approve(newRoot(), "anything")).toMatchObject({
      ok: false,
      reason: "unknown-root",
    });
  });

  it("changes nothing when the store does not take the approval", async () => {
    const { root, store, service } = await withRecord(A);
    writeRules(root, B);
    await service.refresh([root]);
    store.failing = true;
    const approval = await service.approve(root, service.state(root)!.pendingId!);
    expect(approval).toMatchObject({ ok: false, reason: "store-failed" });
    expect(service.state(root)?.status).toBe("pending");
    expect(recordedFile(store, root)).toEqual(A);
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
  });
});

describe("AccessRulesService: the store", () => {
  it("keys the record by the root's real path, so two spellings of one root share it", async () => {
    const root = newRoot();
    const alias = join(base, "alias-of-root");
    const io = aliasIo(alias, root);
    const store = new MapStore();
    const service = new AccessRulesService({ store, io });
    writeRules(root, A);
    const check = await service.refresh([root, alias]);
    expect(check.notices.map((notice) => [notice.kind, notice.state.root])).toEqual([
      ["applied", root],
    ]);
    expect([...store.values.keys()]).toEqual([recordKey(root)]);
    expect(service.state(alias)?.status).toBe("approved");
    expect(level(service.effectiveRoots, join(alias, "secrets", "a.txt"), io)).toBe("none");

    writeRules(root, B);
    await service.refresh([root, alias]);
    const pending = service.state(alias)!;
    expect(pending.status).toBe("pending");
    expect(await service.approve(alias, pending.pendingId!)).toMatchObject({ ok: true });
    expect(service.state(root)?.status).toBe("approved");
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"), io)).toBe("none");
  });

  it("makes the whole root none while the record cannot be read, until a human approves", async () => {
    const root = newRoot();
    const store = new MapStore();
    store.values.set(recordKey(root), { version: 99 });
    const service = new AccessRulesService({ store });
    writeRules(root, A);
    const check = await service.refresh([root]);
    const state = service.state(root)!;
    expect(check.notices.map((notice) => notice.kind)).toEqual(["pending"]);
    expect(state).toMatchObject({
      status: "pending",
      change: "changed",
      record: "unusable",
      approvable: true,
    });
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("none");

    expect(await service.approve(root, state.pendingId!)).toMatchObject({
      ok: true,
      outcome: "replaced",
    });
    expect(level(service.effectiveRoots, join(root, "docs", "a.md"))).toBe("write");
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
  });

  it("applies a first-seen file even when the store cannot record it, and notices it once", async () => {
    const root = newRoot();
    const store = new MapStore();
    store.failing = true;
    const service = new AccessRulesService({ store });
    writeRules(root, A);
    const first = await service.refresh([root]);
    expect(first.notices.map((notice) => notice.kind)).toEqual(["applied"]);
    expect(first.errors).toHaveLength(1);
    expect(level(service.effectiveRoots, join(root, "secrets", "a.txt"))).toBe("none");
    const second = await service.refresh([root]);
    expect(second.notices).toEqual([]);
    expect(second.errors).toHaveLength(1);
    expect(store.values.size).toBe(0);
  });
});

describe("AccessRulesService: the reader", () => {
  it("reads the rules in effect at each call, not when the reader was taken", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    const reader = service.effectiveRoots;
    expect(reader()).toEqual([]);
    writeRules(root, A);
    await service.refresh([root]);
    expect(level(reader, join(root, "secrets", "a.txt"))).toBe("none");
    writeRules(root, B);
    await service.refresh([root]);
    expect(level(reader, join(root, "docs", "a.md"))).toBe("write");
    await service.approve(root, service.state(root)!.pendingId!);
    expect(level(reader, join(root, "docs", "a.md"))).toBe("none");
  });

  it("leaves every path at write when no root has a rules file", async () => {
    const first = newRoot();
    const second = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    await service.refresh([first, second]);
    expect(service.effectiveRoots()).toHaveLength(2);
    for (const path of [
      first,
      join(first, "secrets", "a.txt"),
      join(first, ".pi", "settings.json"),
      join(second, "src", "x.ts"),
      join(base, "outside.txt"),
    ]) {
      expect(level(service.effectiveRoots, path)).toBe("write");
    }
  });

  it("keeps each root's rules file at read even when no root has rules", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    await service.refresh([root]);
    expect(level(service.effectiveRoots, rulesPath(root))).toBe("read");
  });

  it("drops the roots a later refresh does not name", async () => {
    const kept = newRoot();
    const dropped = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(dropped, A);
    await service.refresh([kept, dropped]);
    expect(level(service.effectiveRoots, join(dropped, "secrets", "a.txt"))).toBe("none");
    await service.refresh([kept]);
    expect(service.effectiveRoots()).toHaveLength(1);
    expect(service.state(dropped)).toBeUndefined();
    expect(level(service.effectiveRoots, join(dropped, "secrets", "a.txt"))).toBe("write");
  });
});
