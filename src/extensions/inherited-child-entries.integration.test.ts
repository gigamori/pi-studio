import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildInheritedExtensionEntries } from "@gigamori/pi-child-session-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
    file: (p: string) => ({ fsPath: p }),
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => "trusted" }));

await import("../vscode-platform.ts");
const { buildExtensionRegistrations } = await import("./index.ts");

const SUBAGENT_ID = "@gigamori/pi-subagent";

let root: string;
let agentDir: string;
let cwd: string;

function writeEntryPackage(dir: string, manifest: Record<string, unknown>): string {
  const file = join(dir, "dist", "index.js");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.0.0", ...manifest }));
  writeFileSync(file, "export default function () {}\n");
  return file;
}

const topLevel = (...parts: string[]) => join(agentDir, "extensions", ...parts);

const pathsOf = (entries: Array<{ paths?: string[] }>) =>
  entries.flatMap((entry) => (entry.paths ?? []).map((p) => resolve(p)));

async function resolveChildEntries() {
  const inherited = await buildInheritedExtensionEntries({ cwd, agentDir });
  const child = buildExtensionRegistrations({
    getInheritedChildEntries: () => inherited,
  }).readChildEntries();
  return { inherited, child };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pi-child-entries-")));
  agentDir = join(root, "agent");
  cwd = join(root, "work");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("a top-level copy of a bundled package, through the real core and the real table", () => {
  it("is found by the parent's discovery but is not handed to a child", async () => {
    const copy = writeEntryPackage(topLevel("subagent"), {
      name: SUBAGENT_ID,
      pi: { extensions: ["dist/index.js"] },
    });

    const { inherited, child } = await resolveChildEntries();

    expect(pathsOf(inherited)).toContain(resolve(copy));
    expect(pathsOf(child)).not.toContain(resolve(copy));
    expect(child.map((entry) => entry.id)).not.toContain("local:dist");
    expect(child.map((entry) => entry.id)).not.toContain(SUBAGENT_ID);
  });

  it("is dropped while an unrelated package beside it keeps its own id and path", async () => {
    const copy = writeEntryPackage(topLevel("subagent"), {
      name: SUBAGENT_ID,
      pi: { extensions: ["dist/index.js"] },
    });
    const other = writeEntryPackage(topLevel("other"), {
      name: "@t/other",
      pi: { extensions: ["dist/index.js"] },
    });

    const { child } = await resolveChildEntries();

    expect(pathsOf(child)).not.toContain(resolve(copy));
    const kept = child.find((entry) => entry.id === "@t/other");
    expect(kept?.paths?.map((p) => resolve(p))).toEqual([resolve(other)]);
    expect(child.map((entry) => entry.id)).not.toContain("local:dist");
  });

  it("leaves a single-file top-level extension in the child set under its local id", async () => {
    mkdirSync(topLevel(), { recursive: true });
    const single = topLevel("orca-agent-status.ts");
    writeFileSync(single, "export default function () {}\n");

    const { child } = await resolveChildEntries();

    const kept = child.find((entry) => entry.id === "local:orca-agent-status");
    expect(kept?.paths?.map((p) => resolve(p))).toEqual([resolve(single)]);
  });
});
