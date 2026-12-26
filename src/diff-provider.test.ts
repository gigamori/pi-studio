import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

const { PiCheckpointContentProvider } = await import("./diff-provider.ts");

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let repo = "";
let sha = "";

function makeUri(cwd: string, id: string, relPath: string) {
  const query = new URLSearchParams({ cwd, kind: "sha" }).toString();
  return { query, path: `/${id}/${relPath}` } as never;
}

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), "pi-diff-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
      stdio: "ignore",
    });
  git("init");
  writeFileSync(path.join(repo, "a.txt"), "hello\nworld\n");
  writeFileSync(path.join(repo, "b.bin"), Buffer.from([0x41, 0x00, 0x42]));
  git("add", "-A");
  git("commit", "-m", "init");
  sha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim();
});

afterAll(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

describe("PiCheckpointContentProvider (#5 async + branch preservation)", () => {
  it("returns a Thenable (async) and resolves to the blob content", async () => {
    const p = new PiCheckpointContentProvider();
    const ret = p.provideTextDocumentContent(makeUri(repo, sha, "a.txt"));
    expect(typeof (ret as { then?: unknown }).then).toBe("function");
    await expect(ret).resolves.toBe("hello\nworld\n");
  });

  it("resolves to the placeholder when the path is missing in the ref (git errors)", async () => {
    const p = new PiCheckpointContentProvider();
    await expect(p.provideTextDocumentContent(makeUri(repo, sha, "nope.txt"))).resolves.toContain(
      "file does not exist",
    );
  });

  it("resolves to empty string for binary content (null byte)", async () => {
    const p = new PiCheckpointContentProvider();
    await expect(p.provideTextDocumentContent(makeUri(repo, sha, "b.bin"))).resolves.toBe("");
  });

  it("resolves to empty string when cwd is absent", async () => {
    const p = new PiCheckpointContentProvider();
    await expect(
      p.provideTextDocumentContent({ query: "", path: `/${sha}/a.txt` } as never),
    ).resolves.toBe("");
  });
});
