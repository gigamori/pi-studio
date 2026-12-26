import { ORCHESTRATOR_SOURCE, type OrchestratorNet, type RemoteFile } from "./orchestrator.ts";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const TIMEOUT_MS = 30_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface TreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  sha?: unknown;
  size?: unknown;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function createGithubNet(fetchImpl: FetchLike = fetch): OrchestratorNet {
  const { owner, repo, ref, dir } = ORCHESTRATOR_SOURCE;
  const headers = {
    "User-Agent": "pi-studio-setup",
    Accept: "application/vnd.github+json",
  };

  async function get(url: string, extra: Record<string, string> = {}): Promise<Response> {
    const response = await fetchImpl(url, {
      headers: { ...headers, ...extra },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      const limited =
        response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0"
          ? " (GitHub's rate limit for this network is used up; try again later)"
          : "";
      throw new Error(`GitHub returned ${response.status} for ${new URL(url).pathname}${limited}`);
    }
    return response;
  }

  return {
    async latest() {
      const commitBody = (await (
        await get(`${API}/repos/${owner}/${repo}/commits/${ref}`)
      ).json()) as { sha?: unknown };
      const commit = commitBody.sha;
      if (typeof commit !== "string") throw new Error("GitHub's answer has no commit sha");
      const treeBody = (await (
        await get(`${API}/repos/${owner}/${repo}/git/trees/${commit}:${dir}?recursive=1`)
      ).json()) as { tree?: TreeEntry[]; truncated?: unknown };
      if (treeBody.truncated === true) throw new Error("GitHub's file list was cut short");
      if (!Array.isArray(treeBody.tree)) throw new Error("GitHub's answer has no file list");
      const files: RemoteFile[] = [];
      for (const entry of treeBody.tree) {
        if (entry.type === "tree") continue;
        if (entry.type !== "blob" || entry.mode === "120000") {
          throw new Error(
            `unsupported entry in ${dir}: ${String(entry.path)} (${String(entry.type)} ${String(entry.mode)})`,
          );
        }
        if (
          typeof entry.path !== "string" ||
          typeof entry.sha !== "string" ||
          typeof entry.size !== "number"
        ) {
          throw new Error("GitHub's file list has an incomplete entry");
        }
        files.push({ path: entry.path, sha: entry.sha, size: entry.size });
      }
      files.sort((a, b) => a.path.localeCompare(b.path));
      return { commit, files };
    },
    async download(commit, path) {
      const response = await get(`${RAW}/${owner}/${repo}/${commit}/${dir}/${encodePath(path)}`, {
        Accept: "*/*",
      });
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
