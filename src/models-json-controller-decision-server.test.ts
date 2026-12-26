import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const showErrorMessage = vi.fn();
const showWarningMessage = vi.fn();
const showInformationMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
  },
}));

import { ModelsJsonController, type ModelsJsonHost } from "./models-json-controller.ts";

const SERVER = { name: "local-decider", url: "http://127.0.0.1:8080", models: ["m1"] };
const classifier = (id: string) => ({
  type: "classifier",
  id,
  api: "typesafe-system-one",
  contextWindow: 8192,
});

describe("ModelsJsonController.addDecisionServer", () => {
  let dir: string;
  let modelsPath: string;
  let busy: boolean;
  interface FakeRuntime {
    getRegisteredProviderIds: () => string[];
    getRegisteredNativeProvider: () => unknown;
    getProviders: () => unknown[];
    getModels: () => unknown[];
    getError: () => string | undefined;
    refresh: () => Promise<{ aborted: boolean; errors: Map<string, Error> }>;
  }
  const fakeRuntime = (ids: string[], native: () => unknown): FakeRuntime => ({
    getRegisteredProviderIds: () => ids,
    getRegisteredNativeProvider: native,
    getProviders: () => [],
    getModels: () => [],
    getError: () => undefined,
    refresh: async () => ({ aborted: false, errors: new Map() }),
  });
  let runtime: FakeRuntime | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-dm-add-"));
    modelsPath = path.join(dir, "models.json");
    busy = false;
    runtime = undefined;
    showWarningMessage.mockReset().mockResolvedValue("Move");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const controller = () =>
    new ModelsJsonController(
      {
        postEvent: () => {},
        get modelRuntime() {
          return runtime as never;
        },
        activeSession: undefined,
        isSessionBusy: () => busy,
        isModelsDevImportEnabled: () => false,
        refreshModelList: async () => {},
        refreshAuthStatus: async () => {},
      } as unknown as ModelsJsonHost,
      modelsPath,
    );
  const read = () => JSON.parse(fs.readFileSync(modelsPath, "utf-8"));

  it("asks naming the file and the older-pi warning, then writes the provider and keeps everything else", async () => {
    fs.writeFileSync(
      modelsPath,
      JSON.stringify({
        note: 1,
        providers: { keep: { baseUrl: "http://k", models: [{ id: "c" }] } },
      }),
    );
    const result = await controller().addDecisionServer(SERVER);
    expect(result).toEqual({ ok: true, created: true, addedKey: true });
    const [message, options, button] = showWarningMessage.mock.calls[0]!;
    expect(message).toContain(modelsPath);
    expect(message).toContain("older than 1.11");
    expect(options).toEqual({ modal: true });
    expect(button).toBe("Move");
    expect(read()).toEqual({
      note: 1,
      providers: {
        keep: { baseUrl: "http://k", models: [{ id: "c" }] },
        "local-decider": {
          baseUrl: "http://127.0.0.1:8080/v1",
          apiKey: "local",
          models: [classifier("m1")],
        },
      },
    });
  });

  it("creates the file when there is none", async () => {
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: true });
    expect(Object.keys(read().providers)).toEqual(["local-decider"]);
  });

  it("writes nothing when the user cancels", async () => {
    showWarningMessage.mockResolvedValue(undefined);
    expect(await controller().addDecisionServer(SERVER)).toEqual({
      ok: false,
      message: "Cancelled.",
    });
    expect(fs.existsSync(modelsPath)).toBe(false);
  });

  it("refuses, without asking or writing, a busy session, a file with comments, a broken file and another base URL", async () => {
    busy = true;
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: false });
    busy = false;

    const commented = `{\n // mine\n "providers": {}\n}`;
    fs.writeFileSync(modelsPath, commented);
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: false });
    expect(fs.readFileSync(modelsPath, "utf-8")).toBe(commented);

    fs.writeFileSync(modelsPath, "{ nope");
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: false });
    expect(fs.readFileSync(modelsPath, "utf-8")).toBe("{ nope");

    const other = JSON.stringify({
      providers: { "local-decider": { baseUrl: "http://elsewhere/v1", models: [] } },
    });
    fs.writeFileSync(modelsPath, other);
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: false });
    expect(fs.readFileSync(modelsPath, "utf-8")).toBe(other);
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  it("refuses an id another registered provider holds, but not the server's own native provider", async () => {
    runtime = fakeRuntime(["local-decider"], () => ({}));
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: false });
    expect(fs.existsSync(modelsPath)).toBe(false);
    const own = Symbol.for("@gigamori/pi-decision-models/provider");
    runtime = fakeRuntime(["local-decider"], () => ({ [own]: true }));
    expect(await controller().addDecisionServer(SERVER)).toMatchObject({ ok: true });
  });
});
