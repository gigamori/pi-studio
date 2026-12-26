/**
 * Services builds of pi-studio's main sessions (design specs/services-per-session.md).
 *
 * `buildOwner` is the single place a main-session services bundle is built: it takes the
 * window-level inputs (`ServicesConfig`) and returns the bundle together with what was built
 * with it (`SessionServicesOwner`). Each main session gets its own owner, so its resource loader,
 * extension instances and extension runtime are its own: a `reload()` or `dispose()` of one
 * session no longer reaches the extensions of another, and the runtime's action slots that each
 * session's runner binds (`bindCore`) are never overwritten by another session.
 *
 * `close` ends the owner the way upstream ends a replaced session: `session_shutdown` to its
 * extensions (which closes its MCP servers), then `dispose()`. A path that replaces a session by
 * one with the same sessionId emits the shutdown first (`shutdown`), creates the new session, and
 * closes the old owner afterwards, which then does not emit it again: the shutdown handlers clear
 * state keyed by sessionId, which the new session's own start fills again.
 *
 * vscode-free: the extension factories, loader options and toggle snapshot come from the caller.
 */

import {
  createAgentSessionServices,
  type AgentSession,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type CreateAgentSessionServicesOptions,
  type InlineExtension,
  type ModelRuntime,
  type SessionShutdownEvent,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { StudioWebTools, StudioWebToolsHandle } from "./web-tools-host.ts";

/** Values of the extension toggles a build was made with (`snapshotExtensionToggles`). */
export type ExtensionToggleSnapshot = Record<string, boolean | number | string | undefined>;

/** The window-level inputs of a services build. */
export interface ServicesConfig {
  readonly cwd: string;
  /** The single trust read of this config (read-once invariant), fed to every gate. */
  readonly projectTrusted: boolean;
  readonly settingsManager: SettingsManager;
  readonly modelRuntime: ModelRuntime;
  /** Increases each time the provider makes a new config. */
  readonly generation: number;
}

/**
 * Why an owner ends, as the `session_shutdown` reason: `quit` (tab closed, last surface gone),
 * `resume` (the tab moved to another session file), `reload` (the
 * session is regenerated on new services), `new` (a `ctx.newSession({ withSession })` replaced
 * the session, as in the pi CLI).
 */
export type OwnerCloseReason = Extract<
  SessionShutdownEvent["reason"],
  "quit" | "resume" | "reload" | "new"
>;

/** The services bundle of one main session and what was built with it. */
export interface SessionServicesOwner {
  readonly services: AgentSessionServices;
  /** What the build reported (`AgentSessionServices.diagnostics`); empty when it reported none. */
  readonly diagnostics: readonly AgentSessionRuntimeDiagnostic[];
  readonly webToolsHandle: StudioWebToolsHandle;
  /** The toggles the build was made with: the baseline of this session's reload diff. */
  readonly toggleSnapshot: ExtensionToggleSnapshot;
  /** The cwd of the config the build was made on (`ServicesConfig.cwd`, as given). */
  readonly cwd: string;
  readonly configGeneration: number;
  /** The session created on these services, once `attach` has tied it. */
  readonly session: AgentSession | undefined;
  /** Ties the session created on these services to this owner. */
  attach(session: AgentSession): void;
  /**
   * Emits `session_shutdown` to the session's extensions, when one listens, and waits for the
   * handlers. Runs once: later calls, and a later `close`, do not emit it again.
   */
  shutdown(reason: OwnerCloseReason, targetSessionFile?: string): Promise<void>;
  /**
   * Forgets a `shutdown` whose replacement could not be created: the caller reloads the session so
   * its extensions start again, and a later `close` emits `session_shutdown` to them. Does nothing
   * once `close` has started.
   */
  revive(): void;
  /**
   * `shutdown` unless it ran already, then `dispose()` of the session, then the release of its Web
   * tools record and `onClosed`. With no session (its creation failed), the extension runtime of
   * the services is invalidated instead, as the dispose of a session would have done. Idempotent:
   * every call returns the first call's promise.
   */
  close(reason: OwnerCloseReason, targetSessionFile?: string): Promise<void>;
}

type ResourceLoaderOptions = NonNullable<
  CreateAgentSessionServicesOptions["resourceLoaderOptions"]
>;

export interface BuildOwnerDeps {
  readonly webTools: StudioWebTools;
  extensionFactories(projectTrusted: boolean, handle: StudioWebToolsHandle): InlineExtension[];
  /** The loader options besides the factories. */
  loaderOptions(): Omit<ResourceLoaderOptions, "extensionFactories">;
  resourceLoaderReloadOptions(
    projectTrusted: boolean,
  ): CreateAgentSessionServicesOptions["resourceLoaderReloadOptions"];
  snapshotToggles(): ExtensionToggleSnapshot;
  /** Runs last in `close`, once. */
  onClosed?(owner: SessionServicesOwner): void;
}

function warn(message: string, error: unknown): void {
  console.warn(`[pi-studio] ${message}:`, error);
}

/** Where `DiagnosticAnnouncer` shows a message. */
export type DiagnosticSink = (level: "warning" | "error", message: string) => void;

/**
 * Shows what services builds report (`SessionServicesOwner.diagnostics`) to the user. `info` is
 * not shown. The main sessions share one `ModelRuntime`, so a `models.json` warning comes back
 * with the same text on every build: a diagnostic of the same type and text is shown once, until
 * `forget`. A sink that throws does not reach the caller.
 */
export class DiagnosticAnnouncer {
  private readonly shown = new Set<string>();

  constructor(private readonly sink: DiagnosticSink) {}

  announce(diagnostics: readonly AgentSessionRuntimeDiagnostic[]): void {
    for (const { type, message } of diagnostics) {
      if (type === "info") continue;
      const key = `${type}\n${message}`;
      if (this.shown.has(key)) continue;
      this.shown.add(key);
      try {
        this.sink(type, message);
      } catch (error) {
        warn("showing a services diagnostic failed", error);
      }
    }
  }

  /** The next diagnostics are shown again, whatever was shown before. */
  forget(): void {
    this.shown.clear();
  }
}

export async function buildOwner(
  config: ServicesConfig,
  deps: BuildOwnerDeps,
): Promise<SessionServicesOwner> {
  const webToolsHandle = deps.webTools.newHandle();
  const extensionFactories = deps.extensionFactories(config.projectTrusted, webToolsHandle);
  const services = await createAgentSessionServices({
    cwd: config.cwd,
    modelRuntime: config.modelRuntime,
    settingsManager: config.settingsManager,
    resourceLoaderOptions: { extensionFactories, ...deps.loaderOptions() },
    resourceLoaderReloadOptions: deps.resourceLoaderReloadOptions(config.projectTrusted),
  });
  deps.webTools.registerServices(services, webToolsHandle);
  const toggleSnapshot = deps.snapshotToggles();
  let session: AgentSession | undefined;
  let shutdown: Promise<void> | undefined;
  let closed: Promise<void> | undefined;
  const owner: SessionServicesOwner = {
    services,
    diagnostics: services.diagnostics ?? [],
    webToolsHandle,
    toggleSnapshot,
    cwd: config.cwd,
    configGeneration: config.generation,
    get session() {
      return session;
    },
    attach(created) {
      session = created;
    },
    shutdown(reason, targetSessionFile) {
      shutdown ??= (async () => {
        const runner = session?.extensionRunner;
        if (!runner?.hasHandlers("session_shutdown")) return;
        try {
          await runner.emit({
            type: "session_shutdown",
            reason,
            ...(targetSessionFile ? { targetSessionFile } : {}),
          });
        } catch (error) {
          warn("session_shutdown of a closed main session failed", error);
        }
      })();
      return shutdown;
    },
    revive() {
      if (!closed) shutdown = undefined;
    },
    close(reason, targetSessionFile) {
      closed ??= (async () => {
        await owner.shutdown(reason, targetSessionFile);
        if (session) {
          try {
            session.dispose();
          } catch (error) {
            warn("disposing a closed main session failed", error);
          }
          void deps.webTools.release(session);
        } else {
          try {
            services.resourceLoader.getExtensions().runtime.invalidate();
          } catch (error) {
            warn("invalidating the extensions of a main session never created failed", error);
          }
        }
        try {
          deps.onClosed?.(owner);
        } catch (error) {
          warn("releasing the virtual models of a closed main session failed", error);
        }
      })();
      return closed;
    },
  };
  return owner;
}
