import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const vscodeState = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in vscodeState.config ? vscodeState.config[k] : d),
    }),
  },
}));

await import("../vscode-platform.ts");
const { readDecisionModelsSettings } = await import("./decision-models-settings.ts");

const SERVER = { name: "local-decider", url: "http://127.0.0.1:8080", models: ["m"] };
const BINDING = { provider: "local-decider", model: "m" };

let warn: ReturnType<typeof vi.spyOn>;
let agentDir: string;

beforeEach(() => {
  vscodeState.config = {};
  agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "decision-models-settings-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  vi.unstubAllEnvs();
  fs.rmSync(agentDir, { recursive: true, force: true });
});

describe("readDecisionModelsSettings", () => {
  it("is empty when neither setting is set, without a warning", () => {
    expect(readDecisionModelsSettings()).toEqual({ servers: [], roles: {} });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads the servers and the bound models of the two settings", () => {
    vscodeState.config = {
      "decisionModels.servers": [SERVER],
      "decisionModels.roles": { "shell-review": BINDING },
    };
    expect(readDecisionModelsSettings()).toEqual({
      servers: [SERVER],
      roles: { "shell-review": BINDING },
    });
  });

  it("reads the settings at each call, so a change applies from the next call", () => {
    vscodeState.config = { "decisionModels.roles": { "shell-review": BINDING } };
    expect(readDecisionModelsSettings().roles).toEqual({ "shell-review": BINDING });
    vscodeState.config = {};
    expect(readDecisionModelsSettings().roles).toEqual({});
  });

  it("drops an entry that is not valid and keeps the others, warning once however often it is read", () => {
    vscodeState.config = {
      "decisionModels.servers": [SERVER, { name: "no-url", models: ["m"] }],
      "decisionModels.roles": { good: BINDING, broken: { provider: "p" } },
    };
    for (let i = 0; i < 3; i++) {
      expect(readDecisionModelsSettings()).toEqual({ servers: [SERVER], roles: { good: BINDING } });
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[1])).toContain("no-url");
    expect(String(warn.mock.calls[1]?.[1])).toContain("broken");
  });

  it("drops a setting server whose name models.json declares, with one warning naming it", () => {
    fs.writeFileSync(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-decider": {
            baseUrl: "http://127.0.0.1:9090/v1",
            apiKey: "local",
            models: [{ type: "classifier", id: "m", api: "typesafe-system-one" }],
          },
        },
      }),
    );
    vscodeState.config = { "decisionModels.servers": [SERVER] };
    for (let i = 0; i < 3; i++) {
      expect(readDecisionModelsSettings().servers).toEqual([]);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toContain("local-decider");
  });

  it("ignores a value of the wrong type with a warning", () => {
    vscodeState.config = { "decisionModels.servers": "http://127.0.0.1:8080" };
    expect(readDecisionModelsSettings()).toEqual({ servers: [], roles: {} });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toContain('"servers" must be a list');
  });
});
