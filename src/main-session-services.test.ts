import { describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntimeDiagnostic } from "@earendil-works/pi-coding-agent";

const calls = vi.hoisted(() => [] as string[]);
const servicesSpy = vi.hoisted(() =>
  vi.fn(async (_options: any): Promise<Record<string, unknown>> => {
    calls.push("createAgentSessionServices");
    return { name: "services" };
  }),
);

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSessionServices: servicesSpy,
}));

import {
  buildOwner,
  DiagnosticAnnouncer,
  type BuildOwnerDeps,
  type DiagnosticSink,
  type ServicesConfig,
} from "./main-session-services.ts";

function makeDeps(onClosed?: BuildOwnerDeps["onClosed"]) {
  const handle = { bind: () => {}, receiver: undefined };
  const factory = () => {};
  const reloadOptions = { resolveProjectTrust: async () => true };
  const release = vi.fn(async (_session: unknown) => {
    calls.push("release");
  });
  const deps: BuildOwnerDeps = {
    webTools: {
      newHandle: () => {
        calls.push("newHandle");
        return handle;
      },
      registerServices: (services: object, registered: unknown) => {
        calls.push("registerServices");
        expect(registered).toBe(handle);
        expect(services).toMatchObject({ name: "services" });
      },
      release,
    } as any,
    extensionFactories: (projectTrusted, received) => {
      calls.push(`extensionFactories:${projectTrusted}`);
      expect(received).toBe(handle);
      return [factory as any];
    },
    loaderOptions: () => {
      calls.push("loaderOptions");
      return { additionalExtensionPaths: ["builtin:mcp"] };
    },
    resourceLoaderReloadOptions: (projectTrusted) => {
      calls.push(`resourceLoaderReloadOptions:${projectTrusted}`);
      return reloadOptions;
    },
    snapshotToggles: () => {
      calls.push("snapshotToggles");
      return { "todolist.enabled": true };
    },
    ...(onClosed ? { onClosed } : {}),
  };
  return { deps, handle, factory, reloadOptions, release };
}

const config: ServicesConfig = {
  cwd: "/path/to/project",
  projectTrusted: true,
  settingsManager: { id: "settings" } as any,
  modelRuntime: { id: "runtime" } as any,
  generation: 7,
};

function makeSession(listens: boolean) {
  const emit = vi.fn(async (event: { type: string }) => {
    calls.push(`emit:${event.type}`);
    return undefined;
  });
  const session = {
    extensionRunner: {
      hasHandlers: vi.fn((type: string) => listens && type === "session_shutdown"),
      emit,
    },
    dispose: vi.fn(() => {
      calls.push("dispose");
    }),
  };
  return { session, emit };
}

describe("buildOwner", () => {
  it("builds the services from the config and returns them with what was built with them", async () => {
    calls.length = 0;
    servicesSpy.mockClear();
    const { deps, handle, factory, reloadOptions } = makeDeps();

    const owner = await buildOwner(config, deps);

    expect(calls).toEqual([
      "newHandle",
      "extensionFactories:true",
      "loaderOptions",
      "resourceLoaderReloadOptions:true",
      "createAgentSessionServices",
      "registerServices",
      "snapshotToggles",
    ]);
    expect(servicesSpy).toHaveBeenCalledTimes(1);
    expect(servicesSpy.mock.calls[0]![0]).toEqual({
      cwd: "/path/to/project",
      modelRuntime: config.modelRuntime,
      settingsManager: config.settingsManager,
      resourceLoaderOptions: {
        extensionFactories: [factory],
        additionalExtensionPaths: ["builtin:mcp"],
      },
      resourceLoaderReloadOptions: reloadOptions,
    });
    expect(owner.services).toEqual({ name: "services" });
    expect(owner.webToolsHandle).toBe(handle);
    expect(owner.toggleSnapshot).toEqual({ "todolist.enabled": true });
    expect(owner.configGeneration).toBe(7);
    expect(owner.session).toBeUndefined();
  });

  it("exposes what the build reported as the owner's diagnostics", async () => {
    const reported: AgentSessionRuntimeDiagnostic[] = [
      { type: "warning", message: "models.json error: broken" },
      { type: "info", message: "note" },
    ];
    servicesSpy.mockResolvedValueOnce({ name: "services", diagnostics: reported });
    const { deps } = makeDeps();

    const owner = await buildOwner(config, deps);

    expect(owner.diagnostics).toEqual(reported);
  });

  it("has no diagnostics when the build reported none", async () => {
    const { deps } = makeDeps();

    const owner = await buildOwner(config, deps);

    expect(owner.diagnostics).toEqual([]);
  });
});

describe("DiagnosticAnnouncer", () => {
  const brokenModels: AgentSessionRuntimeDiagnostic = {
    type: "warning",
    message: "models.json error: Failed to parse models.json",
  };
  const brokenSchema: AgentSessionRuntimeDiagnostic = {
    type: "warning",
    message: "models.json error: Invalid models.json schema",
  };
  const failedProvider: AgentSessionRuntimeDiagnostic = {
    type: "error",
    message: 'Extension "/ext/a.ts" error: boom',
  };

  function makeAnnouncer() {
    const sink = vi.fn<DiagnosticSink>();
    return { sink, announcer: new DiagnosticAnnouncer(sink) };
  }

  it("shows a warning as a warning and an error as an error, with the diagnostic's own text", () => {
    const { sink, announcer } = makeAnnouncer();

    announcer.announce([brokenModels, failedProvider]);

    expect(sink.mock.calls).toEqual([
      ["warning", brokenModels.message],
      ["error", failedProvider.message],
    ]);
  });

  it("does not show info", () => {
    const { sink, announcer } = makeAnnouncer();

    announcer.announce([{ type: "info", message: "for the log" }]);

    expect(sink).not.toHaveBeenCalled();
  });

  it("shows a diagnostic of the same type and text once, however many builds report it", () => {
    const { sink, announcer } = makeAnnouncer();

    announcer.announce([brokenModels]);
    announcer.announce([brokenModels, brokenModels]);
    announcer.announce([brokenModels, failedProvider]);

    expect(sink.mock.calls).toEqual([
      ["warning", brokenModels.message],
      ["error", failedProvider.message],
    ]);
  });

  it("shows a changed text, and the same text under another type", () => {
    const { sink, announcer } = makeAnnouncer();

    announcer.announce([brokenModels]);
    announcer.announce([brokenSchema]);
    announcer.announce([{ type: "error", message: brokenModels.message }]);

    expect(sink.mock.calls).toEqual([
      ["warning", brokenModels.message],
      ["warning", brokenSchema.message],
      ["error", brokenModels.message],
    ]);
  });

  it("shows what it showed before again once it has forgotten", () => {
    const { sink, announcer } = makeAnnouncer();

    announcer.announce([brokenModels]);
    announcer.forget();
    announcer.announce([brokenModels]);

    expect(sink).toHaveBeenCalledTimes(2);
  });

  it("does not let a sink that throws reach the caller, and still shows the rest", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { sink, announcer } = makeAnnouncer();
      sink.mockImplementationOnce(() => {
        throw new Error("no window");
      });

      expect(() => announcer.announce([brokenModels, failedProvider])).not.toThrow();

      expect(sink).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("closing an owner", () => {
  it("emits session_shutdown with the reason, then disposes the session, then releases its Web tools and runs onClosed", async () => {
    const onClosed = vi.fn(() => {
      calls.push("onClosed");
    });
    const { deps, release } = makeDeps(onClosed);
    const owner = await buildOwner(config, deps);
    const { session, emit } = makeSession(true);
    owner.attach(session as any);
    calls.length = 0;

    await owner.close("resume", "/path/to/next.jsonl");

    expect(calls).toEqual(["emit:session_shutdown", "dispose", "release", "onClosed"]);
    expect(emit).toHaveBeenCalledWith({
      type: "session_shutdown",
      reason: "resume",
      targetSessionFile: "/path/to/next.jsonl",
    });
    expect(release).toHaveBeenCalledWith(session);
    expect(onClosed).toHaveBeenCalledWith(owner);
  });

  it("emits session_shutdown with reason new and the file of the session that replaced it", async () => {
    const { deps } = makeDeps();
    const owner = await buildOwner(config, deps);
    const { session, emit } = makeSession(true);
    owner.attach(session as any);

    await owner.close("new", "/path/to/next.jsonl");

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      type: "session_shutdown",
      reason: "new",
      targetSessionFile: "/path/to/next.jsonl",
    });
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it("does all of it once however often it is closed", async () => {
    const onClosed = vi.fn();
    const { deps, release } = makeDeps(onClosed);
    const owner = await buildOwner(config, deps);
    const { session, emit } = makeSession(true);
    owner.attach(session as any);

    const first = owner.close("quit");
    const second = owner.close("reload");
    await Promise.all([first, second]);
    await owner.close("quit");

    expect(second).toBe(first);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ type: "session_shutdown", reason: "quit" });
    expect(session.dispose).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("does not emit session_shutdown again when it was emitted before the close", async () => {
    const { deps } = makeDeps();
    const owner = await buildOwner(config, deps);
    const { session, emit } = makeSession(true);
    owner.attach(session as any);

    await owner.shutdown("reload");
    expect(session.dispose).not.toHaveBeenCalled();
    await owner.shutdown("reload");
    await owner.close("reload");

    expect(emit).toHaveBeenCalledTimes(1);
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it("emits nothing when no extension listens to session_shutdown, and still disposes", async () => {
    const { deps } = makeDeps();
    const owner = await buildOwner(config, deps);
    const { session, emit } = makeSession(false);
    owner.attach(session as any);

    await owner.close("quit");

    expect(emit).not.toHaveBeenCalled();
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it("still disposes and releases when a shutdown handler run or the dispose throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const onClosed = vi.fn();
      const { deps, release } = makeDeps(onClosed);
      const owner = await buildOwner(config, deps);
      const { session, emit } = makeSession(true);
      emit.mockRejectedValueOnce(new Error("stale"));
      session.dispose.mockImplementationOnce(() => {
        throw new Error("cleanup failed");
      });
      owner.attach(session as any);

      await expect(owner.close("quit")).resolves.toBeUndefined();

      expect(release).toHaveBeenCalledWith(session);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("runs only onClosed for an owner whose session was never created", async () => {
    const onClosed = vi.fn();
    const { deps, release } = makeDeps(onClosed);
    const owner = await buildOwner(config, deps);

    await owner.close("quit");

    expect(release).not.toHaveBeenCalled();
    expect(onClosed).toHaveBeenCalledWith(owner);
  });
});
