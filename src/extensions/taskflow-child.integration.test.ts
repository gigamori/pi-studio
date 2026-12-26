import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const settings: Record<string, unknown> = { "taskflow.enabled": true };

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => settings[key],
    }),
    workspaceFolders: [],
  },
  Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({ fsPath: "" }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));

await import("../vscode-platform.ts");
const { buildExtensionRegistrations } = await import("./index.ts");

type Handler = (event: any, ctx: any) => unknown;
type Factory = (pi: never) => unknown;

const HAS_UV = spawnSync("uv", ["--version"], { shell: false }).status === 0;
const TASKFLOW_ID = "@gigamori/pi-taskflow";
const GATE_REASON_FRAGMENT = "Grep over project-notes/ without `::`";
const VENDOR_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "node_modules",
  "@gigamori",
  "pi-taskflow",
  "vendor",
  "taskflow",
);

function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const pi = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      if (prop === "then") return undefined;
      if (prop === "on") {
        return (event: string, handler: Handler) => {
          handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        };
      }
      if (prop === "events") return { on: () => () => {}, emit: () => {} };
      return () => undefined;
    },
  });
  const fire = async (event: string, payload: unknown, ctx: unknown) => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(await handler(payload, ctx));
    return results;
  };
  return { pi: pi as never, handlers, fire };
}

let root: string;
let extensionPath: string;
let cwd: string;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "taskflow-child-gate-")));
  extensionPath = join(root, "extension");
  cpSync(VENDOR_SOURCE, join(extensionPath, "dist", "taskflow", "vendor", "taskflow"), {
    recursive: true,
  });
  cwd = join(root, "work");
  const specs = join(cwd, "_projects", "demo", "project-notes", "specs");
  mkdirSync(join(cwd, "_projects", "_state"), { recursive: true });
  mkdirSync(specs, { recursive: true });
  writeFileSync(join(specs, "a.md"), "widget\n");
  writeFileSync(join(specs, "b.md"), "widget\n");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function childFactories(): Record<string, Factory> {
  const { registrations, childEntries } = buildExtensionRegistrations({
    extensionPath,
    projectTrusted: true,
    taskflowLog: () => {},
  });
  const row = registrations.find((r) => r.id === TASKFLOW_ID);
  expect(row?.childPolicy).toBe("include");
  const rowFactory = row?.buildFactory("child");
  const entry = childEntries.find((e) => e.id === TASKFLOW_ID);
  const entryFactory = (entry?.factory as { factory?: Factory } | undefined)?.factory;
  expect(rowFactory).toBeTypeOf("function");
  expect(entryFactory).toBeTypeOf("function");
  return {
    "registration row child variant": rowFactory as Factory,
    "childEntries parity entry": entryFactory as Factory,
  };
}

async function grepFromChild(source: string, input: object) {
  const { pi, handlers, fire } = fakePi();
  childFactories()[source]!(pi);
  expect(handlers.has("tool_call")).toBe(true);
  const ctx = {
    cwd,
    sessionManager: {
      getSessionId: () => "ffffffff-ffff-7fff-8fff-000000000001",
      getSessionFile: () => undefined,
      getEntries: () => [],
    },
    signal: undefined,
  };
  const results = await fire(
    "tool_call",
    { type: "tool_call", toolCallId: "call-1", toolName: "grep", input },
    ctx,
  );
  return results[0] as { block?: boolean; reason?: string } | undefined;
}

describe.skipIf(!HAS_UV)(
  "taskflow child factory runs the notes scan gate on a child's grep",
  () => {
    it.each(["registration row child variant", "childEntries parity entry"])(
      "%s: denies a corpus-scan grep with the gate's reason, with no lineage entry",
      async (source) => {
        const result = await grepFromChild(source, {
          path: "_projects/demo/project-notes",
          pattern: "widget",
        });
        expect(result?.block).toBe(true);
        expect(result?.reason).toContain(GATE_REASON_FRAGMENT);
      },
    );

    it.each(["registration row child variant", "childEntries parity entry"])(
      "%s: lets a :: symbol grep through",
      async (source) => {
        const result = await grepFromChild(source, {
          path: "_projects/demo/project-notes",
          pattern: "a.md::widget",
        });
        expect(result).toBeUndefined();
      },
    );
  },
);
