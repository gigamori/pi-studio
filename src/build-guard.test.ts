import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import config, { buildGuardPlugin } from "../rolldown.config.ts";

type Checkout = "shared" | "main" | "linked" | "none";

const scriptsDir = join(import.meta.dirname, "..", "scripts");
const guard = createRequire(import.meta.url)(join(scriptsDir, "build-guard.cjs")) as {
  ALLOW_ENV: string;
  SHARED_MARKER: string;
  checkoutKind(root: string): "main" | "linked" | "none";
  isSharedMainCheckout(root: string): boolean;
  buildRefusal(root: string, env?: Record<string, string | undefined>): string | undefined;
};

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function checkout(kind: Checkout): string {
  const root = mkdtempSync(join(tmpdir(), "build-guard-"));
  roots.push(root);
  if (kind === "shared" || kind === "main") mkdirSync(join(root, ".git"));
  if (kind === "shared") writeFileSync(join(root, ".git", guard.SHARED_MARKER), "");
  if (kind === "linked") {
    writeFileSync(join(root, ".git"), "gitdir: /path/to/repo/.git/worktrees/feature\n");
  }
  return root;
}

describe("build guard", () => {
  it.each([
    ["shared", "main"],
    ["main", "main"],
    ["linked", "linked"],
    ["none", "none"],
  ] as const)("tells a %s checkout as %s by its .git", (kind, expected) => {
    expect(guard.checkoutKind(checkout(kind))).toBe(expected);
  });

  it("refuses a main checkout marked as shared, naming it, the marker and the override", () => {
    const root = checkout("shared");
    const refusal = guard.buildRefusal(root, {});
    expect(refusal).toContain(root);
    expect(refusal).toContain(guard.SHARED_MARKER);
    expect(refusal).toContain(`${guard.ALLOW_ENV}=1`);
  });

  it("lets a marked main checkout through only when the override is 1", () => {
    const root = checkout("shared");
    expect(guard.buildRefusal(root, { [guard.ALLOW_ENV]: "1" })).toBeUndefined();
    expect(guard.buildRefusal(root, { [guard.ALLOW_ENV]: "true" })).toBeDefined();
    expect(guard.buildRefusal(root, { [guard.ALLOW_ENV]: "" })).toBeDefined();
  });

  it.each(["main", "linked", "none"] as const)("lets an unmarked %s checkout build", (kind) => {
    const root = checkout(kind);
    expect(guard.isSharedMainCheckout(root)).toBe(false);
    expect(guard.buildRefusal(root, {})).toBeUndefined();
  });
});

describe("clean-dist.cjs run in a checkout", () => {
  function runCleanDist(kind: Checkout, env: Record<string, string>) {
    const root = checkout(kind);
    mkdirSync(join(root, "scripts"));
    for (const file of ["clean-dist.cjs", "build-guard.cjs"]) {
      copyFileSync(join(scriptsDir, file), join(root, "scripts", file));
    }
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "extension.cjs"), "built by another session");
    const result = spawnSync(process.execPath, [join(root, "scripts", "clean-dist.cjs")], {
      env: { ...process.env, [guard.ALLOW_ENV]: "", ...env },
      encoding: "utf8",
    });
    return {
      status: result.status,
      stderr: result.stderr,
      distKept: existsSync(join(root, "dist")),
    };
  }

  it("exits 1 and leaves dist/ in place in a main checkout marked as shared", () => {
    const run = runCleanDist("shared", {});
    expect({ status: run.status, distKept: run.distKept }).toEqual({ status: 1, distKept: true });
    expect(run.stderr).toContain("[build-guard] refused");
  });

  it.each(["main", "linked"] as const)("removes dist/ in an unmarked %s checkout", (kind) => {
    const run = runCleanDist(kind, {});
    expect({ status: run.status, distKept: run.distKept }).toEqual({ status: 0, distKept: false });
  });

  it("removes dist/ in a marked main checkout when the override is set", () => {
    const run = runCleanDist("shared", { [guard.ALLOW_ENV]: "1" });
    expect({ status: run.status, distKept: run.distKept }).toEqual({ status: 0, distKept: false });
  });
});

describe("build guard in the other dist writers", () => {
  it.each(["copy-assets.cjs", "copy-vendor.cjs"])("%s calls the guard", (file) => {
    expect(readFileSync(join(scriptsDir, file), "utf8")).toContain(
      'require("./build-guard.cjs").assertBuildAllowed();',
    );
  });
});

describe("build-guard plugin of the build config", () => {
  it("is in every bundle of the build once", () => {
    const entries = [config].flat();
    const counts = entries.map(
      (entry) =>
        ([entry.plugins] as unknown[])
          .flat(4)
          .filter(
            (plugin) =>
              typeof plugin === "object" &&
              plugin !== null &&
              (plugin as { name?: unknown }).name === "build-guard",
          ).length,
    );
    expect(counts).toEqual(entries.map(() => 1));
  });

  it("throws in buildStart only for a main checkout marked as shared", () => {
    vi.stubEnv(guard.ALLOW_ENV, "");
    const start = (root: string) => () =>
      (buildGuardPlugin(root).buildStart as (this: unknown) => void).call({});
    expect(start(checkout("shared"))).toThrow("[build-guard] refused");
    expect(start(checkout("main"))).not.toThrow();
    expect(start(checkout("linked"))).not.toThrow();
  });
});
