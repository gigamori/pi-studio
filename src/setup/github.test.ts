import { describe, expect, it, vi } from "vitest";
import { createGithubNet } from "./github.ts";

const COMMIT = "c".repeat(40);
const SHA = "d".repeat(40);

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

function routed(routes: Record<string, () => Response>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const hit = Object.entries(routes).find(([fragment]) => url.includes(fragment));
    if (!hit) return new Response("not found", { status: 404 });
    return hit[1]();
  });
  return { fetchImpl, calls };
}

const TREE = {
  tree: [
    { path: "modes", mode: "040000", type: "tree", sha: SHA },
    { path: "modes/a.md", mode: "100644", type: "blob", sha: SHA, size: 3 },
    { path: "SKILL.md", mode: "100644", type: "blob", sha: SHA, size: 5 },
  ],
  truncated: false,
};

describe("createGithubNet latest", () => {
  it("returns the commit and the blobs of the directory, sorted, without the trees", async () => {
    const { fetchImpl, calls } = routed({
      "/commits/main": () => json({ sha: COMMIT }),
      "/git/trees/": () => json(TREE),
    });
    const snapshot = await createGithubNet(fetchImpl).latest();
    expect(snapshot.commit).toBe(COMMIT);
    expect(snapshot.files.map((f) => f.path)).toEqual(["modes/a.md", "SKILL.md"]);
    expect(calls[1]?.url).toContain(`/git/trees/${COMMIT}:skills/orchestrator?recursive=1`);
    expect(calls[0]?.headers["User-Agent"]).toBe("pi-studio-setup");
  });

  it("fails on a truncated list", async () => {
    const { fetchImpl } = routed({
      "/commits/main": () => json({ sha: COMMIT }),
      "/git/trees/": () => json({ ...TREE, truncated: true }),
    });
    await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("cut short");
  });

  it("fails on a symbolic link and on a submodule", async () => {
    for (const entry of [
      { path: "l", mode: "120000", type: "blob", sha: SHA, size: 1 },
      { path: "s", mode: "160000", type: "commit", sha: SHA },
    ]) {
      const { fetchImpl } = routed({
        "/commits/main": () => json({ sha: COMMIT }),
        "/git/trees/": () => json({ tree: [entry], truncated: false }),
      });
      await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("unsupported entry");
    }
  });

  it("fails on an entry without a size", async () => {
    const { fetchImpl } = routed({
      "/commits/main": () => json({ sha: COMMIT }),
      "/git/trees/": () =>
        json({ tree: [{ path: "a", mode: "100644", type: "blob", sha: SHA }], truncated: false }),
    });
    await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("incomplete");
  });

  it("names the status on an error answer", async () => {
    const { fetchImpl } = routed({ "/commits/main": () => new Response("x", { status: 500 }) });
    await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("GitHub returned 500");
  });

  it("says when the rate limit is used up", async () => {
    const { fetchImpl } = routed({
      "/commits/main": () =>
        new Response("x", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    });
    await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("rate limit");
  });

  it("fails when the commit answer has no sha", async () => {
    const { fetchImpl } = routed({ "/commits/main": () => json({}) });
    await expect(createGithubNet(fetchImpl).latest()).rejects.toThrow("no commit sha");
  });
});

describe("createGithubNet download", () => {
  it("fetches the file at the commit and encodes each path segment", async () => {
    const { fetchImpl, calls } = routed({
      raw: () => new Response(new Uint8Array([104, 105])),
    });
    const bytes = await createGithubNet(fetchImpl).download(COMMIT, "modes/a b.md");
    expect(Array.from(bytes)).toEqual([104, 105]);
    expect(calls[0]?.url).toBe(
      `https://raw.githubusercontent.com/gigamori/ai-agent-toolkit/${COMMIT}/skills/orchestrator/modes/a%20b.md`,
    );
  });

  it("names the status when the file is missing", async () => {
    const { fetchImpl } = routed({});
    await expect(createGithubNet(fetchImpl).download(COMMIT, "x.md")).rejects.toThrow(
      "GitHub returned 404",
    );
  });
});
