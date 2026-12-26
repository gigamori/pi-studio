import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MementoLike } from "./core/transport.ts";
import {
  accessRulesWaitSignature,
  claimAccessRulesWarnings,
  describeAccessRulesNotice,
  describeEffectiveAccessRules,
  findAccessRulesWarnings,
} from "./access-rules-notice.ts";
import {
  compileAccessRoot,
  type AccessRuleFile,
  type CompiledAccessRoot,
} from "./extensions/access-rules.ts";
import {
  AccessRulesService,
  type AccessRootState,
  type AccessRulesNotice,
} from "./extensions/access-rules-service.ts";

class MapStore implements MementoLike {
  readonly values = new Map<string, unknown>();
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
  }
}

const SECRETS_NONE = { version: 1, rules: [{ path: "secrets", access: "none" }] };
const DOCS_READ = {
  version: 1,
  scratchDir: "tmp",
  rules: [
    { path: ".", access: "read" },
    { path: "docs", access: "none" },
  ],
};

let base: string;
let counter = 0;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "access-rules-notice-")));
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

function writeRules(root: string, content: unknown): void {
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(
    join(root, ".pi", "access-rules.yaml"),
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

async function noticeAfter(
  service: AccessRulesService,
  root: string,
): Promise<AccessRulesNotice | undefined> {
  const check = await service.refresh([root]);
  return check.notices[0];
}

describe("the access rules notices", () => {
  it("says rules seen for the first time apply, in each host's words", async () => {
    const root = newRoot();
    writeRules(root, SECRETS_NONE);
    const notice = (await noticeAfter(new AccessRulesService({ store: new MapStore() }), root))!;

    const vscode = describeAccessRulesNotice(notice, "vscode");
    const web = describeAccessRulesNotice(notice, "webHost");

    expect(notice.kind).toBe("applied");
    expect(vscode.level).toBe("info");
    expect(vscode.message).toContain(root);
    expect(vscode.message).toContain(".pi/access-rules.yaml");
    expect(vscode.message).toContain("wait for your approval");
    expect(web.level).toBe("info");
    expect(web.message).toContain(root);
    expect(web.message).toContain(".pi/access-rules.yaml");
    expect(web.message).not.toContain("approval");
  });

  it("asks VS Code to approve a change, and tells the web host it stays waiting until a restart", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, SECRETS_NONE);
    await service.refresh([root]);
    writeRules(root, DOCS_READ);
    const notice = (await noticeAfter(service, root))!;

    const vscode = describeAccessRulesNotice(notice, "vscode");
    const web = describeAccessRulesNotice(notice, "webHost");

    expect(notice.kind).toBe("pending");
    expect(vscode.level).toBe("warning");
    expect(vscode.message).toContain("changed");
    expect(vscode.message).toContain(".pi/access-rules.yaml");
    expect(vscode.message).toContain("until you approve the change");
    expect(web.level).toBe("warning");
    expect(web.message).toContain("until it restarts");
    expect(web.message).toContain("cannot approve");
  });

  it("names a deletion and a broken file, and says a broken file cannot be approved", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, SECRETS_NONE);
    await service.refresh([root]);
    rmSync(join(root, ".pi", "access-rules.yaml"));
    const deleted = (await noticeAfter(service, root))!;
    writeRules(root, "{ not json");
    const broken = (await noticeAfter(service, root))!;

    expect(describeAccessRulesNotice(deleted, "vscode").message).toContain(
      "until you approve the deletion",
    );
    expect(describeAccessRulesNotice(deleted, "webHost").message).toContain("was deleted");
    expect(describeAccessRulesNotice(broken, "vscode").message).toContain(
      "A broken file cannot be approved.",
    );
    expect(describeAccessRulesNotice(broken, "webHost").message).toContain("is broken");
  });

  it("says a broken file with nothing approved makes the whole folder no access", async () => {
    const root = newRoot();
    writeRules(root, "version: 1\nrules:\n  - path: a\n    access: maybe\n");
    const notice = (await noticeAfter(new AccessRulesService({ store: new MapStore() }), root))!;
    const vscode = describeAccessRulesNotice(notice, "vscode").message;
    const web = describeAccessRulesNotice(notice, "webHost").message;

    expect(notice.kind).toBe("broken");
    expect(vscode).toContain("whole folder as no access");
    expect(web).toContain("whole folder is no access");
    expect(vscode).toContain("line 4, column 13");
    expect(web).toContain("line 4, column 13");
    expect(vscode).not.toContain("\n");
    expect(web).not.toContain("\n");
  });
});

describe("what a root waits on", () => {
  it("names nothing for a root that waits on nothing", async () => {
    const service = new AccessRulesService({ store: new MapStore() });
    const unruled = newRoot();
    const approved = newRoot();
    writeRules(approved, SECRETS_NONE);
    await service.refresh([unruled, approved]);

    expect(service.states().map(accessRulesWaitSignature)).toEqual([undefined, undefined]);
  });

  it("names the same wait the same way, and a different content differently", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, SECRETS_NONE);
    await service.refresh([root]);
    writeRules(root, DOCS_READ);
    await service.refresh([root]);
    const first = accessRulesWaitSignature(service.state(root)!);
    await service.refresh([root]);
    const again = accessRulesWaitSignature(service.state(root)!);
    writeRules(root, { version: 1, rules: [{ path: "other", access: "read" }] });
    await service.refresh([root]);
    const other = accessRulesWaitSignature(service.state(root)!);

    expect(first).toBeTypeOf("string");
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it("tells two broken contents apart", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, "{ broken");
    await service.refresh([root]);
    const first = accessRulesWaitSignature(service.state(root)!);
    writeRules(root, "{ broken differently");
    await service.refresh([root]);

    expect(first).toBeTypeOf("string");
    expect(accessRulesWaitSignature(service.state(root)!)).not.toBe(first);
  });
});

describe("the read-only document of the rules in effect", () => {
  it("lists every root with its status, its scratch directory and the rules in effect", async () => {
    const service = new AccessRulesService({ store: new MapStore() });
    const ruled = newRoot();
    const plain = newRoot();
    writeRules(ruled, DOCS_READ);
    await service.refresh([ruled, plain]);

    const text = describeEffectiveAccessRules(service.states());

    expect(text).toContain(ruled);
    expect(text).toContain("Scratch directory: tmp");
    expect(text).toMatch(/read +\.\n/);
    expect(text).toMatch(/none +docs\n/);
    expect(text).toContain(plain);
    expect(text).toContain("Status: no rules file");
    expect(text).toContain("In effect: no rules");
  });

  it("shows the record, not the changed file, while a change waits", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, SECRETS_NONE);
    await service.refresh([root]);
    writeRules(root, DOCS_READ);
    await service.refresh([root]);

    const text = describeEffectiveAccessRules(service.states());

    expect(text).toContain("waiting for approval (changed)");
    expect(text).toMatch(/none +secrets\n/);
    expect(text).not.toContain("docs");
  });

  it("says why a root is no access", async () => {
    const root = newRoot();
    const service = new AccessRulesService({ store: new MapStore() });
    writeRules(root, "{ broken");
    await service.refresh([root]);
    const state: AccessRootState = service.state(root)!;

    const text = describeEffectiveAccessRules([state]);

    expect(text).toContain("Why no access:");
    expect(text).toMatch(/none +\.\n/);
  });

  it("says no rules apply when no folder is open", () => {
    expect(describeEffectiveAccessRules([])).toContain("No workspace folder is open");
  });
});

function compiled(root: string, file: AccessRuleFile | undefined): CompiledAccessRoot {
  const result = compileAccessRoot(root, file);
  if (!result.ok) throw new Error(result.reason);
  return result.root;
}

const READ_ONLY_NO_SCRATCH: AccessRuleFile = {
  version: 1,
  rules: [
    { path: ".", access: "read" },
    { path: "secrets", access: "none" },
  ],
};
const ON = { sandbox: true, shellReview: true };

describe("the warnings about access rules that cannot take effect", () => {
  it("warns nothing when no root has rules in effect, whatever the settings", () => {
    const roots = [compiled(newRoot(), undefined), compiled(newRoot(), undefined)];
    for (const sandbox of [false, true]) {
      for (const shellReview of [false, true]) {
        expect(findAccessRulesWarnings(roots, { sandbox, shellReview })).toEqual([]);
        expect(findAccessRulesWarnings([], { sandbox, shellReview })).toEqual([]);
      }
    }
  });

  it("warns only that the rules are not enforced while the Sandbox is off", () => {
    const ruled = newRoot();
    const roots = [compiled(newRoot(), undefined), compiled(ruled, READ_ONLY_NO_SCRATCH)];

    const warnings = findAccessRulesWarnings(roots, { sandbox: false, shellReview: false });

    expect(warnings.map((w) => w.kind)).toEqual(["sandbox-off"]);
    expect(warnings[0]!.id).toBe("sandbox-off");
    expect(warnings[0]!.message).toContain(ruled);
    expect(warnings[0]!.message).toContain("pi.workspaceSandbox.enabled is off");
  });

  it("warns that the shell is not checked while Shell Review is off, and not when it is on", () => {
    const ruled = newRoot();
    const roots = [compiled(ruled, { version: 1, rules: [{ path: "secrets", access: "none" }] })];

    const off = findAccessRulesWarnings(roots, { sandbox: true, shellReview: false });

    expect(off.map((w) => w.kind)).toEqual(["shell-review-off"]);
    expect(off[0]!.message).toContain(ruled);
    expect(off[0]!.message).toContain("pi.workspaceSandbox.shellReview is off");
    expect(findAccessRulesWarnings(roots, ON)).toEqual([]);
  });

  it("warns about each root that is read-only as a whole with no scratch directory", () => {
    const first = newRoot();
    const second = newRoot();
    const roots = [
      compiled(first, READ_ONLY_NO_SCRATCH),
      compiled(second, READ_ONLY_NO_SCRATCH),
      compiled(newRoot(), { ...READ_ONLY_NO_SCRATCH, scratchDir: "tmp" }),
      compiled(newRoot(), { version: 1, rules: [{ path: "docs", access: "read" }] }),
      compiled(newRoot(), { version: 1, rules: [{ path: ".", access: "none" }] }),
    ];

    const warnings = findAccessRulesWarnings(roots, ON);

    expect(warnings.map((w) => w.kind)).toEqual(["no-scratch", "no-scratch"]);
    expect(warnings[0]!.message).toContain(first);
    expect(warnings[0]!.message).toContain(join(first, ".pi", "access-rules.yaml"));
    expect(warnings[1]!.message).toContain(second);
    expect(new Set(warnings.map((w) => w.id)).size).toBe(2);
  });

  it("gives both warnings with the Sandbox on and Shell Review off", () => {
    const roots = [compiled(newRoot(), READ_ONLY_NO_SCRATCH)];

    expect(
      findAccessRulesWarnings(roots, { sandbox: true, shellReview: false }).map((w) => w.kind),
    ).toEqual(["shell-review-off", "no-scratch"]);
  });

  it("counts a folder made no access by a broken file as one with rules in effect", async () => {
    const root = newRoot();
    writeRules(root, "{ broken");
    const service = new AccessRulesService({ store: new MapStore() });
    await service.refresh([root]);

    const warnings = findAccessRulesWarnings(service.effectiveRoots(), {
      sandbox: false,
      shellReview: false,
    });

    expect(warnings.map((w) => w.kind)).toEqual(["sandbox-off"]);
  });

  it("shows each warning once, forgets one that no longer holds and shows it again when it comes back", () => {
    const roots = [compiled(newRoot(), READ_ONLY_NO_SCRATCH)];
    const both = findAccessRulesWarnings(roots, { sandbox: true, shellReview: false });
    const scratchOnly = findAccessRulesWarnings(roots, ON);

    const first = claimAccessRulesWarnings([], both);
    const again = claimAccessRulesWarnings(first.shown, both);
    const cleared = claimAccessRulesWarnings(again.shown, scratchOnly);
    const back = claimAccessRulesWarnings(cleared.shown, both);

    expect(first.show.map((w) => w.kind)).toEqual(["shell-review-off", "no-scratch"]);
    expect(again.show).toEqual([]);
    expect(cleared.show).toEqual([]);
    expect(cleared.shown).toEqual(scratchOnly.map((w) => w.id));
    expect(back.show.map((w) => w.kind)).toEqual(["shell-review-off"]);
    expect(claimAccessRulesWarnings(back.shown, []).shown).toEqual([]);
  });
});
