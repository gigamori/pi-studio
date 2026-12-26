import { afterEach, describe, expect, it, vi } from "vitest";
import type { Platform } from "./platform.ts";

function fakePlatform(): Platform {
  return {
    config: { getConfiguration: () => ({ get: () => undefined }) },
    workspace: { folders: () => [], readFile: async () => new Uint8Array() },
    ui: {
      notify: () => {},
      ask: async () => undefined,
      setStatusMessage: () => {},
      withProgress: (_title, task) => task(new AbortController().signal),
      showSaveDialog: async () => undefined,
    },
    env: {
      clipboardWrite: async () => {},
      openExternal: async () => {},
      extensionPath: "/path/to/extension",
      globalStoragePath: "/path/to/storage",
    },
    commands: { execute: async () => undefined },
  };
}

describe("platform registry", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("throws when no platform is registered", async () => {
    const { platform } = await import("./platform.ts");
    expect(() => platform()).toThrow(/not registered/);
  });

  it("returns the registered platform", async () => {
    const { platform, registerPlatform } = await import("./platform.ts");
    const impl = fakePlatform();
    registerPlatform(impl);
    expect(platform()).toBe(impl);
  });

  it("replaces an earlier registration", async () => {
    const { platform, registerPlatform } = await import("./platform.ts");
    const first = fakePlatform();
    const second = fakePlatform();
    registerPlatform(first);
    registerPlatform(second);
    expect(platform()).toBe(second);
  });
});
