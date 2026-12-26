import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type GhResult,
  type ShareDeps,
  type ShareDestinationSetting,
  type ShareSession,
  authCredential,
  shareConfirmMessage,
  shareSession,
} from "./session-share.ts";

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-test-"));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function fakeSession(
  setting: ShareDestinationSetting,
  auth?: { apiKey?: string; headers?: Record<string, string> },
  hasRadius = true,
): ShareSession & { htmlPaths: string[] } {
  const htmlPaths: string[] = [];
  return {
    htmlPaths,
    state: {
      systemPrompt: "SYSTEM",
      tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
    },
    settingsManager: { getSessionShareDestination: () => setting },
    modelRuntime: {
      getProvider: (id: string) => (id === "radius" && hasRadius ? {} : undefined),
      getAuth: async () => (auth ? { auth } : undefined),
    },
    exportToJsonl(outputPath?: string) {
      const lines = [
        { type: "session", version: 3, id: "s1", timestamp: "2026-11-19T00:00:00.000Z", cwd: "/w" },
        { type: "message", id: "e1", parentId: null },
        { type: "message", id: "e2", parentId: "e1" },
      ];
      fs.writeFileSync(outputPath!, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
      return outputPath!;
    },
    async exportToHtml(outputPath?: string) {
      htmlPaths.push(outputPath!);
      fs.writeFileSync(outputPath!, "<html></html>");
      return outputPath!;
    },
  };
}

function deps(overrides: Partial<ShareDeps> = {}): ShareDeps & {
  confirm: ReturnType<typeof vi.fn>;
  fetch: ReturnType<typeof vi.fn>;
  runGh: ReturnType<typeof vi.fn>;
} {
  return {
    confirm: vi.fn(async () => true),
    fetch: vi.fn(
      async () =>
        new Response(
          JSON.stringify({ artifact: { canonical_url: "https://radius.example/a/1" } }),
          {
            status: 200,
          },
        ),
    ),
    runGh: vi.fn(async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === "auth") return { code: 0, stdout: "", stderr: "" };
      return { code: 0, stdout: "https://gist.github.com/someone/abc123\n", stderr: "" };
    }),
    tmpRoot,
    ...overrides,
  } as never;
}

describe("shareSession", () => {
  it("auto with a Radius credential asks with the Radius text, then posts the JSONL with a pi.share entry", async () => {
    const d = deps();
    const result = await shareSession(fakeSession("auto", { apiKey: "tok" }), d);
    expect(result).toEqual({
      kind: "shared",
      destination: "radius",
      url: "https://radius.example/a/1",
    });
    expect(d.confirm).toHaveBeenCalledWith(shareConfirmMessage("radius"));
    expect(d.runGh).not.toHaveBeenCalled();
    const [url, init] = d.fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://radius.pi.dev/v1/artifacts?visibility=organization&title=Pi+session",
    );
    expect(init.headers.Authorization).toBe("Bearer tok");
    const lines = Buffer.from(init.body)
      .toString("utf8")
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.id)).toEqual(["s1", "e1", "e2", lines[3].id]);
    expect(lines[3]).toMatchObject({
      type: "custom",
      customType: "pi.share",
      parentId: "e2",
      timestamp: "2026-11-19T00:00:00.000Z",
      data: {
        systemPrompt: "SYSTEM",
        tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
      },
    });
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it("auto without a Radius credential uses a gist: gh auth status, then gh gist create on the HTML export", async () => {
    const d = deps();
    const session = fakeSession("auto", undefined);
    const result = await shareSession(session, d);
    expect(result).toEqual({
      kind: "shared",
      destination: "gist",
      url: "https://pi.dev/session/#abc123",
      gistUrl: "https://gist.github.com/someone/abc123",
    });
    expect(d.confirm).toHaveBeenCalledWith(shareConfirmMessage("gist"));
    expect(d.runGh.mock.calls.map((c) => c[0])).toEqual([
      ["auth", "status"],
      ["gist", "create", "--public=false", session.htmlPaths[0]],
    ]);
    expect(d.fetch).not.toHaveBeenCalled();
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it("gist never reads the Radius credential and follows the viewer URL override", async () => {
    const d = deps({ viewerBaseUrl: "https://viewer.example/" });
    const getAuth = vi.fn();
    const session = fakeSession("gist", { apiKey: "tok" });
    session.modelRuntime.getAuth = getAuth;
    const result = await shareSession(session, d);
    expect(getAuth).not.toHaveBeenCalled();
    expect(result).toMatchObject({ destination: "gist", url: "https://viewer.example/#abc123" });
  });

  it("radius without a credential stops before asking", async () => {
    const d = deps();
    const result = await shareSession(fakeSession("radius", undefined), d);
    expect(result).toEqual({
      kind: "error",
      message: "Radius authentication is not configured. Run /login radius first.",
    });
    expect(d.confirm).not.toHaveBeenCalled();
  });

  it("radius without the Radius provider stops before asking", async () => {
    const d = deps();
    const result = await shareSession(fakeSession("radius", { apiKey: "tok" }, false), d);
    expect(result.kind).toBe("error");
    expect(d.confirm).not.toHaveBeenCalled();
  });

  it("does not export, upload or start gh when the user does not choose to share", async () => {
    const d = deps({ confirm: vi.fn(async () => false) });
    const session = fakeSession("auto", undefined);
    expect(await shareSession(session, d)).toEqual({ kind: "cancelled" });
    expect(d.runGh).not.toHaveBeenCalled();
    expect(d.fetch).not.toHaveBeenCalled();
    expect(session.htmlPaths).toEqual([]);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it("reports gh not installed and gh not logged in without creating a gist", async () => {
    const notInstalled = deps({
      runGh: vi.fn(async () => ({ code: undefined, stdout: "", stderr: "" })),
    });
    expect(await shareSession(fakeSession("gist"), notInstalled)).toEqual({
      kind: "error",
      message: "GitHub CLI (gh) is not installed. Install it from https://cli.github.com/",
    });
    const loggedOut = deps({ runGh: vi.fn(async () => ({ code: 1, stdout: "", stderr: "no" })) });
    const session = fakeSession("gist");
    expect(await shareSession(session, loggedOut)).toEqual({
      kind: "error",
      message: "GitHub CLI is not logged in. Run 'gh auth login' first.",
    });
    expect(loggedOut.runGh).toHaveBeenCalledTimes(1);
    expect(session.htmlPaths).toEqual([]);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it("does not fall back to a gist when the Radius upload fails", async () => {
    const d = deps({
      fetch: vi.fn(async () => new Response(JSON.stringify({ error: "denied" }), { status: 403 })),
    });
    expect(await shareSession(fakeSession("auto", { apiKey: "tok" }), d)).toEqual({
      kind: "error",
      message: "Failed to upload Radius artifact: denied",
    });
    expect(d.runGh).not.toHaveBeenCalled();
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it("reports a gh gist create failure with its stderr", async () => {
    const d = deps({
      runGh: vi.fn(async (args: readonly string[]) =>
        args[0] === "auth"
          ? { code: 0, stdout: "", stderr: "" }
          : { code: 1, stdout: "", stderr: "HTTP 422\n" },
      ),
    });
    expect(await shareSession(fakeSession("gist"), d)).toEqual({
      kind: "error",
      message: "Failed to create gist: HTTP 422",
    });
  });
});

describe("shareConfirmMessage", () => {
  it("names the destination, the content and the secrets for both destinations", () => {
    const radius = shareConfirmMessage("radius");
    expect(radius).toContain("Radius (radius.pi.dev)");
    expect(radius).toContain("organization visibility");
    const gist = shareConfirmMessage("gist");
    expect(gist).toContain("secret GitHub gist");
    expect(gist).toContain("anyone who has its URL can open it");
    for (const text of [radius, gist]) {
      expect(text).toContain("system prompt and the tool definitions");
      expect(text).toContain("Anything secret in it");
    }
  });
});

describe("authCredential", () => {
  it("takes the API key, else the bearer token of an Authorization header", () => {
    expect(authCredential({ auth: { apiKey: "k" } })).toBe("k");
    expect(authCredential({ auth: { headers: { authorization: "Bearer t" } } })).toBe("t");
    expect(authCredential({ auth: { headers: { Authorization: "Basic x" } } })).toBeUndefined();
    expect(authCredential(undefined)).toBeUndefined();
  });
});
