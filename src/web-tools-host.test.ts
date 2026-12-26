import { describe, expect, it, vi } from "vitest";
import { StudioWebTools } from "./web-tools-host.ts";

const S = "claude_web_search";
const F = "claude_web_fetch";

type Def = { name: string };
type Reply = Record<string, any>;

function services(extensionTools: string[] = [], trusted = true) {
  return {
    cwd: "/work",
    settingsManager: { isProjectTrusted: () => trusted },
    resourceLoader: {
      getExtensions: () => ({
        extensions: [{ tools: new Map(extensionTools.map((n) => [n, {}])) }],
      }),
    },
  };
}

function fakeSession(customTools: Def[] | undefined, id = "sid") {
  const byName = new Map((customTools ?? []).map((d) => [d.name, d]));
  let active = ["read", ...byName.keys()];
  return {
    sessionId: id,
    model: { provider: "pi-claude-agent-sdk" },
    customTools,
    dispose: vi.fn(),
    getAllTools: () => [...byName.keys()].map((name) => ({ name })),
    getToolDefinition: (name: string) => byName.get(name),
    getActiveToolNames: () => [...active],
    setActiveToolsByName: (names: string[]) => {
      active = [...names];
    },
  };
}

type Scenario = {
  attach?: Array<
    | { ok: true; owned: string[]; warnings: string[] }
    | { ok: false; retry: boolean; collisions: string[]; warnings: string[] }
  >;
  mutate?: (reply: Reply, request: any) => Reply;
  replies?: number;
  ok?: boolean;
  names?: string[];
};

function fakeProvider(scenario: Scenario = {}) {
  const requests: any[] = [];
  const replies: Reply[] = [];
  let attachIndex = 0;
  const receiver = (request: any) => {
    requests.push(request);
    for (let i = 0; i < (scenario.replies ?? 1); i++) {
      const definitions = (scenario.names ?? [S, F]).map((name) => ({ name }));
      let reply: Reply = {
        version: 1,
        requestToken: request.requestToken,
        servicesToken: request.servicesToken,
        nonce: "n1",
        ok: scenario.ok ?? true,
        definitions,
        warnings: [],
        attach: vi.fn((target: any) => {
          reply.target = target;
          return (
            scenario.attach?.[attachIndex++] ?? {
              ok: true,
              owned: definitions.map((d) => d.name),
              warnings: [],
            }
          );
        }),
        gate: vi.fn(),
        release: vi.fn(async () => {}),
      };
      if (scenario.mutate) reply = scenario.mutate(reply, request);
      replies.push(reply);
      request.reply(reply);
    }
  };
  return { receiver, requests, replies };
}

function setup(scenario: Scenario = {}, extensionTools: string[] = [], bound = true) {
  const warnings: string[] = [];
  const web = new StudioWebTools((m) => warnings.push(m));
  const svc = services(extensionTools);
  const handle = web.newHandle();
  const provider = fakeProvider(scenario);
  if (bound) handle.bind(provider.receiver);
  web.registerServices(svc, handle);
  const sessionManager = {};
  const created: ReturnType<typeof fakeSession>[] = [];
  const create = vi.fn(async (customTools: Def[] | undefined) => {
    const session = fakeSession(customTools, `sid-${created.length + 1}`);
    created.push(session);
    return { session };
  });
  const run = (customTools: Def[] = [{ name: "subagent" }]) =>
    web.createSession({
      services: svc,
      sessionManager,
      customTools: customTools as any,
      create: create as any,
    });
  return { web, svc, handle, provider, sessionManager, created, create, run, warnings };
}

describe("StudioWebTools.createSession", () => {
  it("without a bound receiver creates the session once with Studio's tools only", async () => {
    const t = setup({}, [], false);
    await t.run();
    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.create.mock.calls[0]![0]).toEqual([{ name: "subagent" }]);
    await t.run([]);
    expect(t.create.mock.calls[1]![0]).toBeUndefined();
    expect(t.warnings).toEqual([]);
  });

  it("sends one parent prepare for the real SessionManager with the services' cwd, trust and taken names", async () => {
    const t = setup({}, ["ext_tool"]);
    await t.run();
    const request = t.provider.requests[0];
    expect(t.provider.requests).toHaveLength(1);
    expect(request.role).toBe("parent");
    expect(request.sessionManager).toBe(t.sessionManager);
    expect(request.cwd).toBe("/work");
    expect(request.projectTrusted).toBe(true);
    expect([...request.collisionNames].sort()).toEqual(["ext_tool", "subagent"]);
    expect([...request.readCandidateNames()]).toEqual(["ext_tool"]);
  });

  it("passes the delivered definitions as they are, attaches the created session, then gates once", async () => {
    const t = setup();
    const { session } = await t.run();
    const reply = t.provider.replies[0]!;
    expect(t.create.mock.calls[0]![0]).toEqual([{ name: "subagent" }, ...reply.definitions]);
    expect(t.create.mock.calls[0]![0]![1]).toBe(reply.definitions[0]);
    expect(reply.attach).toHaveBeenCalledTimes(1);
    expect(reply.target.getSessionId()).toBe(session.sessionId);
    expect(reply.target.getModel()).toBe(session.model);
    expect(reply.gate).toHaveBeenCalledTimes(1);
    expect(reply.attach.mock.invocationCallOrder[0]).toBeLessThan(
      reply.gate.mock.invocationCallOrder[0],
    );
  });

  it("gates again by session and by SessionManager, and releases once", async () => {
    const t = setup();
    const { session } = await t.run();
    const reply = t.provider.replies[0]!;
    t.web.gate(session);
    t.web.gateBySessionManager(t.sessionManager);
    expect(reply.gate).toHaveBeenCalledTimes(3);
    await t.web.release(session);
    await t.web.release(session);
    t.web.gate(session);
    t.web.gateBySessionManager(t.sessionManager);
    expect(reply.release).toHaveBeenCalledTimes(1);
    expect(reply.gate).toHaveBeenCalledTimes(3);
  });

  it("a gate that throws falls back to taking the delivered tools out, and a failing fallback does not throw either", async () => {
    const t = setup({ mutate: (r) => ({ ...r, gate: vi.fn() }) });
    const { session } = await t.run();
    const reply = t.provider.replies[0]!;
    reply.gate.mockImplementation(() => {
      throw new Error("gate boom");
    });
    t.web.gate(session);
    expect(session.getActiveToolNames()).toEqual(["read", "subagent"]);
    session.setActiveToolsByName = () => {
      throw new Error("set boom");
    };
    session.getActiveToolNames = () => ["read", S];
    expect(() => t.web.gate(session)).not.toThrow();
    expect(t.warnings.some((w) => w.includes("could not be deactivated"))).toBe(true);
  });

  it("a session without a record is left alone by gate and release", async () => {
    const t = setup({}, [], false);
    const { session } = await t.run();
    t.web.gate(session);
    await expect(t.web.release(session)).resolves.toBeUndefined();
    t.web.gateBySessionManager({});
  });

  it("retry: drops the unbound session without dispose, releases, and creates once more on the same SessionManager", async () => {
    const t = setup({ attach: [{ ok: false, retry: true, collisions: [S], warnings: [] }] });
    const { session } = await t.run();
    expect(t.create).toHaveBeenCalledTimes(2);
    expect(t.provider.requests).toHaveLength(2);
    expect(t.provider.requests[1].sessionManager).toBe(t.sessionManager);
    expect(t.created[0]!.dispose).not.toHaveBeenCalled();
    expect(t.provider.replies[0]!.release).toHaveBeenCalledTimes(1);
    expect(session).toBe(t.created[1]);
    expect(t.provider.replies[1]!.gate).toHaveBeenCalledTimes(1);
  });

  it("a second retry creates the session without Web tools", async () => {
    const retry = { ok: false as const, retry: true, collisions: [S], warnings: [] };
    const t = setup({ attach: [retry, retry] });
    const { session } = await t.run();
    expect(t.create).toHaveBeenCalledTimes(3);
    expect(t.create.mock.calls[2]![0]).toEqual([{ name: "subagent" }]);
    expect(session).toBe(t.created[2]);
    expect(t.provider.replies.every((r) => r.release.mock.calls.length === 1)).toBe(true);
    expect(t.created.every((s) => s.dispose.mock.calls.length === 0)).toBe(true);
  });

  it("a failed attach keeps the session, takes the delivered tools out of the active set, and keeps no record", async () => {
    const t = setup({ attach: [{ ok: false, retry: false, collisions: [], warnings: ["x"] }] });
    const { session } = await t.run();
    expect(t.create).toHaveBeenCalledTimes(1);
    expect(session.getActiveToolNames()).toEqual(["read", "subagent"]);
    expect(t.provider.replies[0]!.release).toHaveBeenCalledTimes(1);
    t.web.gate(session);
    expect(t.provider.replies[0]!.gate).not.toHaveBeenCalled();
  });

  it.each<[string, Scenario, string[]?]>([
    ["two replies", { replies: 2 }],
    ["a refused prepare", { ok: false }],
    ["another request token", { mutate: (r) => ({ ...r, requestToken: "other" }) }],
    ["other services", { mutate: (r) => ({ ...r, servicesToken: "other" }) }],
    ["another protocol version", { mutate: (r) => ({ ...r, version: 2 }) }],
    ["missing closures", { mutate: (r) => ({ ...r, gate: undefined }) }],
    ["a non-Web definition", { names: [S, "read"] }],
    ["a duplicate definition", { names: [S, S] }],
    ["a colliding definition", { names: [S] }, [S]],
  ])(
    "%s: releases the reply and creates the session without Web tools",
    async (_name, scenario, extensionTools) => {
      const t = setup(scenario, extensionTools ?? []);
      await t.run();
      expect(t.create).toHaveBeenCalledTimes(1);
      expect(t.create.mock.calls[0]![0]).toEqual([{ name: "subagent" }]);
      for (const reply of t.provider.replies) {
        if (typeof reply.release === "function") expect(reply.release).toHaveBeenCalled();
        if (typeof reply.attach === "function") expect(reply.attach).not.toHaveBeenCalled();
      }
      expect(t.warnings.some((w) => w.includes("no web tool"))).toBe(true);
    },
  );

  it("a changed provider nonce across prepares is a new generation, not a refusal", async () => {
    let nonce = 0;
    const t = setup({ mutate: (r) => ({ ...r, nonce: `n${++nonce}` }) });
    await t.run();
    await t.run();
    expect(t.create.mock.calls.every((call) => (call[0] as Def[]).length === 3)).toBe(true);
  });

  it("the last receiver bound to the handle answers (plain /reload)", async () => {
    const t = setup();
    const next = fakeProvider();
    t.handle.bind(next.receiver);
    await t.run();
    expect(t.provider.requests).toHaveLength(0);
    expect(next.requests).toHaveLength(1);
  });

  it("a creation failure releases the reply and rethrows", async () => {
    const warnings: string[] = [];
    const web = new StudioWebTools((m) => warnings.push(m));
    const svc = services();
    const handle = web.newHandle();
    const provider = fakeProvider();
    handle.bind(provider.receiver);
    web.registerServices(svc, handle);
    await expect(
      web.createSession({
        services: svc,
        sessionManager: {},
        customTools: [],
        create: async () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");
    expect(provider.replies[0]!.release).toHaveBeenCalledTimes(1);
  });

  it("a reply that arrives after the decision is released", async () => {
    const t = setup();
    let late: ((reply: Reply) => void) | undefined;
    t.handle.bind((request: any) => {
      late = request.reply;
    });
    await t.run();
    const release = vi.fn(async () => {});
    late!({ release });
    expect(release).toHaveBeenCalledTimes(1);
    expect(t.create.mock.calls[0]![0]).toEqual([{ name: "subagent" }]);
  });
});
