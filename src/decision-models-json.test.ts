import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decisionServerRootUrl,
  decisionServersOfProviders,
  planDecisionServerMove,
  readModelsJsonDecisionServers,
  withoutDeclaredServers,
} from "./decision-models-json.ts";

const classifier = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "classifier",
  id,
  api: "typesafe-system-one",
  contextWindow: 8192,
  ...extra,
});
const SERVER = { name: "local-decider", url: "http://127.0.0.1:8080", models: ["m1"] };
const never = () => false;

describe("decisionServersOfProviders", () => {
  it("lists a provider with a classifier entry on the System One API and strips /v1", () => {
    expect(
      decisionServersOfProviders({
        a: { baseUrl: "http://h:1/v1", models: [classifier("m"), classifier("n")] },
        chat: { baseUrl: "http://h:2/v1", models: [{ id: "c" }] },
        otherApi: { baseUrl: "http://h:3/v1", models: [classifier("x", { api: "other" })] },
        noUrl: { models: [classifier("y")] },
      }),
    ).toEqual([{ name: "a", url: "http://h:1", models: ["m", "n"] }]);
  });

  it("prefers the base URL of the entry to the provider's", () => {
    expect(
      decisionServersOfProviders({
        a: { baseUrl: "http://p/v1", models: [classifier("m", { baseUrl: "http://e:9/v1/" })] },
      }),
    ).toEqual([{ name: "a", url: "http://e:9", models: ["m"] }]);
    expect(decisionServerRootUrl("http://h/v1/")).toBe("http://h");
  });
});

describe("readModelsJsonDecisionServers", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-dm-json-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads a file with comments and trailing commas, and lists nothing for a missing or broken file", () => {
    const file = path.join(dir, "models.json");
    expect(readModelsJsonDecisionServers(file)).toEqual([]);
    fs.writeFileSync(
      file,
      `{ // mine\n "providers": { "a": { "baseUrl": "http://h:1/v1", "models": [ { "type": "classifier", "id": "m", "api": "typesafe-system-one", "contextWindow": 1, }, ] } } }`,
    );
    expect(readModelsJsonDecisionServers(file)).toEqual([
      { name: "a", url: "http://h:1", models: ["m"] },
    ]);
    fs.writeFileSync(file, "{ nope");
    expect(readModelsJsonDecisionServers(file)).toEqual([]);
  });
});

describe("withoutDeclaredServers", () => {
  it("drops the servers models.json declares, with one warning each, and keeps the roles", () => {
    const warn = vi.fn();
    const config = {
      servers: [SERVER, { name: "other", url: "http://h:2", models: ["m"] }],
      roles: { r: { provider: "local-decider", model: "m1" } },
    };
    expect(withoutDeclaredServers(config, new Set(["local-decider"]), warn)).toEqual({
      servers: [config.servers[1]],
      roles: config.roles,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(withoutDeclaredServers(config, new Set(), warn)).toBe(config);
  });
});

describe("planDecisionServerMove", () => {
  it("creates the provider with the keyless key, the /v1 base URL and a classifier entry with a context window", () => {
    expect(planDecisionServerMove({}, SERVER, never)).toEqual({
      ok: true,
      created: true,
      addedKey: true,
      providers: {
        "local-decider": {
          baseUrl: "http://127.0.0.1:8080/v1",
          apiKey: "local",
          models: [classifier("m1")],
        },
      },
    });
  });

  it("merges into a provider with the same base URL, keeps its key and other entries, and keeps the contextWindow of a known id", () => {
    const providers = {
      "local-decider": {
        baseUrl: "http://127.0.0.1:8080/v1/",
        apiKey: "secret",
        extra: true,
        models: [{ id: "chat" }, classifier("m1", { contextWindow: 99 }), classifier("old")],
      },
      keep: { baseUrl: "http://k" },
    };
    const plan = planDecisionServerMove(providers, SERVER, never);
    expect(plan).toMatchObject({ ok: true, created: false, addedKey: false });
    if (!plan.ok) return;
    expect(plan.providers["keep"]).toEqual({ baseUrl: "http://k" });
    expect(plan.providers["local-decider"]).toEqual({
      baseUrl: "http://127.0.0.1:8080/v1/",
      apiKey: "secret",
      extra: true,
      models: [{ id: "chat" }, classifier("m1", { contextWindow: 99 }), classifier("old")],
    });
  });

  it("adds the keyless key only when the provider has none and serves nothing else", () => {
    const bare = {
      "local-decider": { baseUrl: "http://127.0.0.1:8080/v1", models: [classifier("old")] },
    };
    expect(planDecisionServerMove(bare, SERVER, never)).toMatchObject({ ok: true, addedKey: true });
    const withChat = {
      "local-decider": { baseUrl: "http://127.0.0.1:8080/v1", models: [{ id: "chat" }] },
    };
    expect(planDecisionServerMove(withChat, SERVER, never)).toMatchObject({ ok: false });
  });

  it("refuses a provider with another base URL, a reserved id and a server without models", () => {
    const other = { "local-decider": { baseUrl: "http://elsewhere/v1", models: [] } };
    const refused = planDecisionServerMove(other, SERVER, never);
    expect(refused.ok).toBe(false);
    expect(planDecisionServerMove({}, SERVER, () => true)).toMatchObject({ ok: false });
    expect(planDecisionServerMove({}, { ...SERVER, models: [] }, never)).toMatchObject({
      ok: false,
    });
  });
});
