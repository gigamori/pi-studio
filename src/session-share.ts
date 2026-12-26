/**
 * `/share`: upload the current session branch as a Radius artifact or a secret GitHub gist, after
 * the user confirms the destination and what is sent. pi's `shareSession`
 * (`modes/interactive/session-share.ts`) is not exported and drives TUI components, so this module
 * does the same with the public `AgentSession` API. Ported from pi v1.5.2:
 * - the destination: `sessionShareDestination` (`auto` uses Radius when a Radius credential is
 *   available, else a gist; `radius` without a credential is an error; a failed Radius upload does
 *   not fall back to a gist)
 * - the Radius body: the branch as JSONL plus a trailing `pi.share` entry with the system prompt
 *   and the tool definitions (`createShareTrailingEntries`), POSTed to `<gateway>/v1/artifacts`
 * - the gist: `gh auth status`, then `gh gist create --public=false` on the HTML export
 * - the credential read (`getAuthCredential`) and the viewer URL (`getShareViewerUrl`)
 *
 * Different from pi: every share asks first and names the destination and the content, because
 * the whole session leaves the machine and may hold secrets. Nothing is written or sent when the
 * user does not choose to share.
 */
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_RADIUS_GATEWAY } from "@earendil-works/pi-ai/providers/radius-config";

export type ShareDestinationSetting = "auto" | "gist" | "radius";

interface ShareAuthResult {
  auth: { apiKey?: string; headers?: Record<string, unknown> };
}

/** The parts of an `AgentSession` a share reads. */
export interface ShareSession {
  readonly state: {
    readonly systemPrompt: string;
    readonly tools: readonly { name: string; description?: string; parameters?: unknown }[];
  };
  readonly settingsManager: { getSessionShareDestination(): ShareDestinationSetting };
  readonly modelRuntime: {
    getProvider(id: string): unknown;
    getAuth(
      providerId: string,
      overrides?: { minOAuthValidityMs?: number },
    ): Promise<ShareAuthResult | undefined>;
  };
  exportToJsonl(outputPath?: string): string;
  exportToHtml(outputPath?: string): Promise<string>;
}

export interface GhResult {
  /** The exit code, or undefined when `gh` could not be started (not installed). */
  readonly code: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ShareDeps {
  /** Ask the user; true only when they choose to share. */
  confirm(message: string): Promise<boolean>;
  fetch: typeof fetch;
  runGh(args: readonly string[]): Promise<GhResult>;
  /** Where the temporary directory goes (`os.tmpdir()`). */
  tmpRoot: string;
  /** `PI_SHARE_VIEWER_URL`, read from the environment by default. */
  viewerBaseUrl?: string;
}

export type ShareResult =
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "shared"; readonly destination: "radius"; readonly url: string }
  | {
      readonly kind: "shared";
      readonly destination: "gist";
      readonly url: string;
      readonly gistUrl: string;
    };

const RADIUS_NOT_CONFIGURED = "Radius authentication is not configured. Run /login radius first.";
const GH_NOT_INSTALLED =
  "GitHub CLI (gh) is not installed. Install it from https://cli.github.com/";
const GH_NOT_LOGGED_IN = "GitHub CLI is not logged in. Run 'gh auth login' first.";
const DEFAULT_SHARE_VIEWER_URL = "https://pi.dev/session/";

/** The bearer token in an auth result (pi's `getAuthCredential`). */
export function authCredential(auth: ShareAuthResult | undefined): string | undefined {
  if (auth?.auth.apiKey) return auth.auth.apiKey;
  const authorization = Object.entries(auth?.auth.headers ?? {}).find(
    ([name]) => name.toLowerCase() === "authorization",
  )?.[1];
  return typeof authorization === "string"
    ? /^Bearer\s+(.+)$/iu.exec(authorization)?.[1]
    : undefined;
}

async function radiusToken(session: ShareSession): Promise<string | undefined> {
  if (!session.modelRuntime.getProvider("radius")) return undefined;
  return authCredential(
    await session.modelRuntime.getAuth("radius", { minOAuthValidityMs: 5 * 60_000 }),
  );
}

const CONTENT =
  "Sent: the current branch of this session, with every prompt and reply, the tool calls and their results, the system prompt and the tool definitions. " +
  "Anything secret in it, such as a key or a file a tool read, is sent too.";

/** The confirmation text for a destination. */
export function shareConfirmMessage(destination: "radius" | "gist"): string {
  if (destination === "radius") {
    const host = new URL(DEFAULT_RADIUS_GATEWAY).host;
    return `Share this session to Radius (${host})?\n\nIt is uploaded as a Radius artifact with organization visibility. ${CONTENT}`;
  }
  return (
    "Share this session as a secret GitHub gist?\n\nAn HTML export is uploaded with the GitHub CLI (gh). " +
    `A secret gist is not listed, but anyone who has its URL can open it. ${CONTENT}`
  );
}

/** The current branch as JSONL with pi's trailing `pi.share` entry appended. */
export function writeShareJsonl(session: ShareSession, filePath: string): void {
  session.exportToJsonl(filePath);
  const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
  const header = JSON.parse(lines[0] ?? "{}") as { timestamp?: string };
  const last = lines.length > 1 ? (JSON.parse(lines.at(-1)!) as { id?: string }) : undefined;
  const entry = {
    type: "custom",
    customType: "pi.share",
    id: crypto.randomUUID().slice(0, 8),
    parentId: last?.id ?? null,
    timestamp: header.timestamp ?? new Date().toISOString(),
    data: {
      systemPrompt: session.state.systemPrompt,
      tools: session.state.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    },
  };
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

async function uploadToRadius(file: string, token: string, deps: ShareDeps): Promise<ShareResult> {
  try {
    const body = fs.readFileSync(file);
    const url = new URL("/v1/artifacts", DEFAULT_RADIUS_GATEWAY);
    url.searchParams.set("visibility", "organization");
    url.searchParams.set("title", "Pi session");
    const response = await deps.fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-ndjson",
        "Content-Length": String(body.byteLength),
      },
      body,
    });
    const json = (await response.json().catch(() => null)) as {
      artifact?: { canonical_url?: string };
      error?: string;
    } | null;
    const shareUrl = json?.artifact?.canonical_url;
    if (!response.ok || !shareUrl) {
      return {
        kind: "error",
        message: `Failed to upload Radius artifact: ${json?.error || response.statusText || response.status}`,
      };
    }
    return { kind: "shared", destination: "radius", url: shareUrl };
  } catch (error) {
    return { kind: "error", message: `Failed to upload Radius artifact: ${message(error)}` };
  }
}

async function uploadToGist(
  session: ShareSession,
  file: string,
  deps: ShareDeps,
): Promise<ShareResult> {
  const status = await deps.runGh(["auth", "status"]);
  if (status.code === undefined) return { kind: "error", message: GH_NOT_INSTALLED };
  if (status.code !== 0) return { kind: "error", message: GH_NOT_LOGGED_IN };
  try {
    await session.exportToHtml(file);
  } catch (error) {
    return { kind: "error", message: `Failed to export session: ${message(error)}` };
  }
  const created = await deps.runGh(["gist", "create", "--public=false", file]);
  if (created.code !== 0) {
    return {
      kind: "error",
      message: `Failed to create gist: ${created.stderr.trim() || "Unknown error"}`,
    };
  }
  const gistUrl = created.stdout.trim();
  const gistId = gistUrl.split("/").pop();
  if (!gistId) return { kind: "error", message: "Failed to parse gist ID from gh output" };
  const viewer = deps.viewerBaseUrl || DEFAULT_SHARE_VIEWER_URL;
  return { kind: "shared", destination: "gist", url: `${viewer}#${gistId}`, gistUrl };
}

/** Decide the destination, ask, and upload. Temporary files are removed whatever happens. */
export async function shareSession(session: ShareSession, deps: ShareDeps): Promise<ShareResult> {
  const setting = session.settingsManager.getSessionShareDestination();
  const token = setting === "gist" ? undefined : await radiusToken(session);
  if (setting === "radius" && !token) return { kind: "error", message: RADIUS_NOT_CONFIGURED };
  const destination = token ? "radius" : "gist";

  if (!(await deps.confirm(shareConfirmMessage(destination)))) return { kind: "cancelled" };

  const tempDir = fs.mkdtempSync(path.join(deps.tmpRoot, "pi-share-"));
  try {
    if (destination === "radius") {
      const file = path.join(tempDir, "session.jsonl");
      try {
        writeShareJsonl(session, file);
      } catch (error) {
        return { kind: "error", message: `Failed to export session: ${message(error)}` };
      }
      return await uploadToRadius(file, token!, deps);
    }
    return await uploadToGist(session, path.join(tempDir, "session.html"), deps);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/** Run `gh` without a shell. `code` is undefined when it cannot be started. */
export function runGh(args: readonly string[]): Promise<GhResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("gh", [...args], { shell: false, windowsHide: true });
    } catch {
      resolve({ code: undefined, stdout, stderr });
      return;
    }
    child.stdout?.on("data", (data: Buffer) => {
      stdout += data.toString("utf8");
    });
    child.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString("utf8");
    });
    child.on("error", () => resolve({ code: undefined, stdout, stderr }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export function defaultShareDeps(confirm: ShareDeps["confirm"]): ShareDeps {
  return {
    confirm,
    fetch: (input, init) => fetch(input, init),
    runGh,
    tmpRoot: os.tmpdir(),
    viewerBaseUrl: process.env.PI_SHARE_VIEWER_URL,
  };
}
