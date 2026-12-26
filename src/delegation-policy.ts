import {
  delegationRevision,
  delegationSettings,
  type DelegationEnvironment,
  type DelegationPolicy,
} from "@gigamori/pi-child-session-core";
import { platform } from "./core/platform.ts";
import {
  readChildSessionExecutionProfiles,
  readChildSessionStopGraceSeconds,
  readChildSessionTimeoutSeconds,
  readExplicitModelChannel,
} from "./child-session-profiles.ts";

/** The settings a subagent tool is built from, read once per build. */
export interface DelegationInputs {
  enabled: boolean;
  nested: boolean;
  depthLimit: number;
  stopGraceSeconds: number;
  timeoutSeconds: number;
  profiles: ReturnType<typeof readChildSessionExecutionProfiles>;
  channel: ReturnType<typeof readExplicitModelChannel>;
}

export function readDelegationInputs(): DelegationInputs {
  const config = platform().config.getConfiguration("pi");
  return {
    enabled: config.get<boolean>("subagent.enabled") ?? false,
    nested: config.get<boolean>("subagent.nested") ?? false,
    depthLimit: config.get<number>("subagent.depthLimit") ?? 2,
    stopGraceSeconds: readChildSessionStopGraceSeconds().stopGraceSeconds,
    timeoutSeconds: readChildSessionTimeoutSeconds().timeoutSeconds,
    profiles: readChildSessionExecutionProfiles(),
    channel: readExplicitModelChannel(),
  };
}

/**
 * `built` is what the current subagent tool was built with: a launch uses those values until the
 * next `/reload`, so the contract must not report a setting saved since then as in force.
 */
export function readDelegationPolicy(
  env: Pick<DelegationEnvironment, "cwd">,
  runtime?: { nativeAvailable: boolean },
  built: DelegationInputs = readDelegationInputs(),
): DelegationPolicy {
  const { enabled, profiles, channel } = built;
  const constraints: DelegationPolicy["constraints"] = {
    cwd: env.cwd,
    nested: built.nested,
    depthLimit: built.depthLimit,
    maxParallelTasks: 8,
    maxConcurrency: 4,
    maxTimeoutSeconds: built.timeoutSeconds,
    defaultTimeoutSeconds: built.timeoutSeconds,
    stopGraceSeconds: built.stopGraceSeconds,
    skills: "enabled",
    tools: "agent-declaration-clamp",
  };
  const settings = delegationSettings(
    profiles.profiles,
    profiles.errors.length ? "invalid" : "unset",
  );
  const revisionInput = {
    enabled,
    constraints,
    settings,
    explicitModels: channel.channel,
    channelInvalid: channel.errors.length > 0,
    runtime,
  };
  // Availability only: a refusal is decided per call at the call boundary (tool_call
  // handlers, tool replacement), so neither their presence nor an extension load error
  // decides anything here.
  const unavailable = !enabled
    ? "pi.subagent.enabled is off; the subagent tool is not registered."
    : profiles.errors.length
      ? "Invalid child-session profiles prevent subagent tool registration."
      : runtime === undefined
        ? "The current session is not registered with the host; native tool availability cannot be confirmed."
        : !runtime.nativeAvailable
          ? "The current session has no callable native subagent tool."
          : undefined;
  return {
    scope: "studio-host-managed-delegation",
    routes: {
      native: unavailable
        ? { state: "unavailable", reason: unavailable }
        : { state: "available", reason: "The current session's native subagent tool is callable." },
    },
    settings,
    ...(channel.channel ? { explicitModels: channel.channel } : {}),
    constraints,
    generation: delegationRevision(revisionInput),
  };
}
