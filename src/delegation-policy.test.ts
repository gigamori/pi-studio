import { beforeEach, describe, expect, it, vi } from "vitest";

const values: Record<string, unknown> = {};
vi.mock("./core/platform.ts", () => ({
  platform: () => ({
    config: { getConfiguration: () => ({ get: (key: string) => values[key] }) },
  }),
}));

const { readDelegationInputs, readDelegationPolicy } = await import("./delegation-policy.ts");
const env = { cwd: "/path/to/workspace" };
const runtime = { nativeAvailable: true };

beforeEach(() => {
  for (const key of Object.keys(values)) delete values[key];
});

describe("Studio delegation policy publication", () => {
  it("publishes native availability only, with no permission state or CLI route", () => {
    values["subagent.enabled"] = true;
    const policy = readDelegationPolicy(env, runtime);
    expect(policy.routes.native).toEqual({
      state: "available",
      reason: "The current session's native subagent tool is callable.",
    });
    expect(policy).not.toHaveProperty("state");
    expect(policy).not.toHaveProperty("grounds");
    expect(policy.routes).not.toHaveProperty("cli");
    expect(policy.constraints.skills).toBe("enabled");
  });

  it("reports disabled delegation as unavailable with the configuration reason", () => {
    const policy = readDelegationPolicy(env, runtime);
    expect(policy.routes.native).toEqual({
      state: "unavailable",
      reason: "pi.subagent.enabled is off; the subagent tool is not registered.",
    });
    expect(policy.settings.pro.state).toBe("unset");
  });

  it("distinguishes a missing tool from an unregistered session", () => {
    values["subagent.enabled"] = true;
    expect(readDelegationPolicy(env, { nativeAvailable: false }).routes.native).toEqual({
      state: "unavailable",
      reason: "The current session has no callable native subagent tool.",
    });
    expect(readDelegationPolicy(env).routes.native).toEqual({
      state: "unavailable",
      reason:
        "The current session is not registered with the host; native tool availability cannot be confirmed.",
    });
  });

  it("publishes configured candidates even while subagent execution is disabled", () => {
    values["childSession.model.proProvider"] = "test-provider";
    values["childSession.model.proModel"] = "test-model";
    const policy = readDelegationPolicy(env, runtime);
    expect(policy.settings.pro).toEqual({
      state: "configured",
      candidates: {
        candidates: [{ provider: "test-provider", model: "test-model", thinking: "inherit" }],
      },
    });
    expect(policy.routes.native.state).toBe("unavailable");
  });

  it("preserves invalid profile state and reports it as the unavailability reason", () => {
    values["subagent.enabled"] = true;
    values["childSession.model.proProvider"] = "test-provider";
    const policy = readDelegationPolicy(env, runtime);
    expect(policy.settings.pro.state).toBe("invalid");
    expect(policy.settings.basic.state).toBe("invalid");
    expect(policy.routes.native).toEqual({
      state: "unavailable",
      reason: "Invalid child-session profiles prevent subagent tool registration.",
    });
  });

  it("changes generation only with the settings, not with a rebuild", () => {
    values["subagent.enabled"] = true;
    const initial = readDelegationPolicy(env, runtime);
    expect(initial.routes.native.state).toBe("available");
    const built = readDelegationInputs();
    expect(readDelegationPolicy(env, runtime, built).generation).toBe(initial.generation);
    expect(readDelegationPolicy(env, runtime, built).generation).toBe(initial.generation);
    expect(readDelegationPolicy(env, runtime, readDelegationInputs()).generation).toBe(
      initial.generation,
    );
    values["subagent.nested"] = true;
    const changed = readDelegationPolicy(env, runtime);
    expect(changed.generation).not.toBe(initial.generation);
    expect(readDelegationPolicy(env, runtime, built).generation).toBe(initial.generation);
  });
});
