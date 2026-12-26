import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { createEventBus, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createDecisionModelsExtension } from "@gigamori/pi-decision-models";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const vscodeState = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in vscodeState.config ? vscodeState.config[k] : d),
    }),
  },
  window: { showWarningMessage: vi.fn() },
}));

await import("../vscode-platform.ts");
const { readDecisionModelsSettings } = await import("./decision-models-settings.ts");
const { buildDeciderState, deciderPublic } = await import("./shell-review-decider.ts");
const { ADOPTED_PROFILE, deciderQuestions, QUESTION_META } =
  await import("./shell-review-questions.ts");
const { reviewShellCommand, SHELL_REVIEW_FLAGGED_HEADING } = await import("./shell-review.ts");

const CWD = path.join("C:", "ws", "registry");
const COMMAND = "git push --force";
const MODEL_ID = "dec-model";
const TITLE = SHELL_REVIEW_FLAGGED_HEADING;

interface Received {
  path: string;
  authorization: string | undefined;
  body: unknown;
}

let server: Server;
let baseUrl: string;
let received: Received[] = [];
let scores: Record<string, number> = {};
let systemOneStatus = 200;

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    request.on("data", (chunk) => {
      text += chunk;
    });
    request.on("end", () => resolve(text));
  });

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const text = await readBody(request);
    const url = request.url ?? "";
    response.setHeader("content-type", "application/json");
    if (request.method === "POST" && url === "/v1/systemone") {
      const body = JSON.parse(text) as { questions: Record<string, unknown> };
      received.push({ path: url, authorization: request.headers.authorization, body });
      if (systemOneStatus !== 200) {
        response.statusCode = systemOneStatus;
        response.end(JSON.stringify({ error: { message: "decider is busy" } }));
        return;
      }
      response.end(
        JSON.stringify({
          model: "server-side-name",
          answers: Object.fromEntries(
            Object.keys(body.questions).map((qid) => [
              qid,
              { type: "noul", noul: scores[qid] ?? 0.05 },
            ]),
          ),
        }),
      );
      return;
    }
    if (url === "/health") {
      response.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (url === "/v1/models") {
      response.end(
        JSON.stringify({
          data: [{ id: MODEL_ID, architecture: { output_modalities: ["decisions"] } }],
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "shell-review-registry-"));
  received = [];
  scores = {};
  systemOneStatus = 200;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function startRegistry(): Promise<ModelRegistry> {
  const authPath = path.join(dir, "auth.json");
  writeFileSync(authPath, "{}");
  const runtime = await ModelRuntime.create({
    authPath,
    modelsPath: path.join(dir, "models.json"),
    modelsStorePath: path.join(dir, "models-store.json"),
    allowModelNetwork: false,
  });
  const registry = new ModelRegistry(runtime);
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const pi = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, handler);
      return () => {};
    },
    registerProvider: (provider: Provider) => registry.registerProvider(provider),
    unregisterProvider: (name: string) => registry.unregisterProvider(name),
    registerTool: () => {},
    registerCommand: () => {},
    events: createEventBus(),
  };
  createDecisionModelsExtension({
    config: readDecisionModelsSettings,
    command: false,
    log: () => {},
  })(pi as never);
  await handlers.get("session_start")?.(
    { type: "session_start", reason: "startup" },
    { cwd: dir, isProjectTrusted: () => false, modelRegistry: registry },
  );
  return registry;
}

function bindSettings(model = MODEL_ID) {
  vscodeState.config = {
    "workspaceSandbox.shellReviewEngine": "decider",
    "decisionModels.servers": [{ name: "local-decider", url: baseUrl, models: [MODEL_ID] }],
    "decisionModels.roles": { "shell-review": { provider: "local-decider", model } },
  };
}

function makeCtx(registry: ModelRegistry) {
  return {
    cwd: CWD,
    hasUI: true,
    ui: { confirm: vi.fn().mockResolvedValue(true) },
    sessionManager: {
      getSessionName: () => "test-session",
      getSessionId: () => "0123456789abcdef",
    },
    modelRegistry: registry,
  };
}

function review(ctx: ReturnType<typeof makeCtx>) {
  return reviewShellCommand({
    command: COMMAND,
    rawCommand: COMMAND,
    toolName: "bash",
    toolCallId: "call-1",
    allowedRoots: [CWD],
    bundledRoots: [],
    mode: "single",
    ctx: ctx as never,
    isPathAllowed: () => true,
    dialect: "bash",
  });
}

describe("Shell Review's decider through a real model registry and a decision server", () => {
  it("sends the request that was measured: a text state and questions without criteria, plus the model id", async () => {
    bindSettings();
    const registry = await startRegistry();
    expect(await review(makeCtx(registry))).toBeUndefined();

    expect(received).toHaveLength(1);
    expect(received[0]!.authorization).toBe("Bearer local");
    const { model, ...measured } = received[0]!.body as Record<string, unknown>;
    expect(model).toBe(MODEL_ID);
    const questions = deciderQuestions(
      deciderPublic({
        dialect: "bash",
        command: COMMAND,
        cwd: CWD,
        allowedRoots: [CWD],
        rules: null,
      }),
      ADOPTED_PROFILE,
    );
    expect(measured).toEqual({ state: buildDeciderState(COMMAND, CWD, undefined), questions });
    expect(typeof measured.state).toBe("string");
    const sent = measured.questions as Record<string, Record<string, unknown>>;
    expect(Object.keys(sent).length).toBeGreaterThan(2);
    for (const question of Object.values(sent)) {
      expect(Object.keys(question).sort()).toEqual(["instructions", "type"]);
      expect(question.type).toBe("noul");
    }
  });

  it("reads the server's noul answers as the scores: a quiet answer passes without a dialog", async () => {
    bindSettings();
    const ctx = makeCtx(await startRegistry());
    expect(await review(ctx)).toBeUndefined();
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
  });

  it("reads the server's noul answers as the scores: an answer at the threshold flags the command", async () => {
    bindSettings();
    scores = { v2: 0.4 };
    const ctx = makeCtx(await startRegistry());
    expect(await review(ctx)).toBeUndefined();
    const reason = QUESTION_META.v2!.reason;
    expect(ctx.ui.confirm).toHaveBeenCalledWith(
      TITLE,
      `${COMMAND}\n\n${reason} (score 0.400, threshold 0.4)`,
    );
  });

  it("blocks without asking the server when no model is bound to the use", async () => {
    bindSettings();
    vscodeState.config["decisionModels.roles"] = {};
    const ctx = makeCtx(await startRegistry());
    const result = await review(ctx);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("pi.decisionModels.roles");
    expect(received).toEqual([]);
  });

  it("blocks when the bound model is one the server was never registered with", async () => {
    bindSettings("absent-model");
    const result = await review(makeCtx(await startRegistry()));
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("local-decider/absent-model");
    expect(received).toEqual([]);
  });

  it("blocks on a server error and names what the server says now", async () => {
    bindSettings();
    systemOneStatus = 503;
    const result = await review(makeCtx(await startRegistry()));
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("503");
    expect(result?.reason).toContain(
      `local-decider (${baseUrl}) answers and lists the decision models ${MODEL_ID}.`,
    );
  });
});

describe("Shell Review's decider with a decision server declared in models.json", () => {
  const declare = (provider: Record<string, unknown>) =>
    writeFileSync(
      path.join(dir, "models.json"),
      JSON.stringify({
        providers: {
          "local-decider": {
            baseUrl: `${baseUrl}/v1`,
            ...provider,
            models: [
              { type: "classifier", id: MODEL_ID, api: "typesafe-system-one", contextWindow: 8192 },
            ],
          },
        },
      }),
    );
  const bindOnly = () => {
    vscodeState.config = {
      "workspaceSandbox.shellReviewEngine": "decider",
      "decisionModels.servers": [],
      "decisionModels.roles": { "shell-review": { provider: "local-decider", model: MODEL_ID } },
    };
  };

  it("answers through pi's own classifier entry with the keyless key", async () => {
    declare({ apiKey: "local" });
    bindOnly();
    const registry = await startRegistry();
    expect(await review(makeCtx(registry))).toBeUndefined();
    expect(received).toHaveLength(1);
    expect(received[0]!.authorization).toBe("Bearer local");
  });

  it("blocks with no_credentials and names the fix when the entry has no apiKey", async () => {
    declare({});
    bindOnly();
    const registry = await startRegistry();
    const result = (await review(makeCtx(registry))) as
      | { block?: boolean; reason?: string }
      | undefined;
    expect(received).toHaveLength(0);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("has no credentials");
    expect(result?.reason).toContain('"apiKey": "local"');
  });
});
