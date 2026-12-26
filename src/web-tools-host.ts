/**
 * Host side of the Claude Agent SDK Web tools (claude_web_search / claude_web_fetch) for
 * pi-studio's main sessions (design specs/studio-web-tools-host.md).
 *
 * The SDK's named factory provides Web tools only to a session whose creator asked for them
 * before creating it (the managed prepare protocol). Each services build gets one handle that
 * the main factory binds its receiver to; every main session has a services build of its own
 * (main-session-services.ts), so each session has its own handle. A plain /reload re-runs the
 * factory, which binds a new receiver (a new provider generation) to the same handle. Every
 * main-session creation goes through `createSession`: prepare → create → attach → gate. The
 * record of a created session is kept by the session object (S4/S5 recreate a session under the
 * same id), gated again before each send and at each agent start, and released when the session
 * is closed (its owner's `close`). Child sessions do not come here: subagent / skill-fork deliver the tools through
 * child-session-core on their services' event bus.
 *
 * vscode-free so it can be unit-tested; warnings go to the given sink.
 */

import { randomUUID } from "node:crypto";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  WEB_TOOL_NAMES,
  WEB_TOOLS_PROTOCOL_VERSION,
  listExtensionToolNames,
  type WebToolsAttachResult,
  type WebToolsPrepareReply,
  type WebToolsPrepareRequest,
} from "@gigamori/pi-child-session-core";

/** The receiver handle the SDK's named factory binds to (`webToolsPrepareHandle`). */
export interface StudioWebToolsHandle {
  bind(receiver: (request: WebToolsPrepareRequest) => void): void;
  /** The last bound receiver: the current provider generation of this services build. */
  readonly receiver: ((request: WebToolsPrepareRequest) => void) | undefined;
}

/** The parts of a services bundle the prepare reads. */
export interface WebToolsServices {
  cwd: string;
  settingsManager?: { isProjectTrusted?: () => boolean };
}

/** The parts of a created session the attach and the fallback read. */
export interface WebToolsSessionLike {
  readonly sessionId: string;
  readonly model: unknown;
  getAllTools(): unknown[];
  getToolDefinition(name: string): unknown;
  getActiveToolNames(): string[];
  setActiveToolsByName(names: string[]): void;
}

export interface CreateSessionWithWebToolsOptions<R extends { session: WebToolsSessionLike }> {
  services: object;
  sessionManager: object;
  /** Studio's own customTools (the subagent tool); never Web. */
  customTools: ToolDefinition[];
  /** Creates the session with these customTools (undefined when there are none). */
  create(customTools: ToolDefinition[] | undefined): Promise<R>;
}

/** Bounded by the SDK itself (twice its cleanup wait); the callers never await it. */
type SessionRecord = {
  reply: WebToolsPrepareReply;
  sessionManager: object;
  gate(): void;
  release(): Promise<void>;
};

const WEB_NAMES: readonly string[] = WEB_TOOL_NAMES;

export function createStudioWebToolsHandle(): StudioWebToolsHandle {
  let receiver: ((request: WebToolsPrepareRequest) => void) | undefined;
  return {
    bind(next) {
      receiver = next;
    },
    get receiver() {
      return receiver;
    },
  };
}

function safeRelease(reply: WebToolsPrepareReply | undefined): Promise<void> {
  if (!reply || typeof reply.release !== "function") return Promise.resolve();
  try {
    return Promise.resolve(reply.release()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class StudioWebTools {
  private readonly handles = new WeakMap<object, StudioWebToolsHandle>();
  private readonly servicesTokens = new WeakMap<object, string>();
  private readonly bySession = new WeakMap<object, SessionRecord>();
  private readonly bySessionManager = new WeakMap<object, SessionRecord>();

  constructor(private readonly warnSink: (message: string) => void = (m) => console.warn(m)) {}

  private warn(message: string): void {
    this.warnSink(`[pi-studio] web tools: ${message}`);
  }

  /** A fresh handle for one services build; pass it to the main SDK factory, then `registerServices`. */
  newHandle(): StudioWebToolsHandle {
    return createStudioWebToolsHandle();
  }

  registerServices(services: object, handle: StudioWebToolsHandle): void {
    this.handles.set(services, handle);
  }

  private servicesToken(services: object): string {
    let token = this.servicesTokens.get(services);
    if (!token) {
      token = randomUUID();
      this.servicesTokens.set(services, token);
    }
    return token;
  }

  /**
   * One prepare for `sessionManager`, validated with the same checks as child-session-core's
   * prepareChildWebTools except the nonce: a changed nonce is a new provider generation (plain
   * /reload), not an error. Undefined: no Web tool for this session.
   */
  private prepare(
    services: object,
    sessionManager: object,
    customToolNames: readonly string[],
  ): WebToolsPrepareReply | undefined {
    const receiver = this.handles.get(services)?.receiver;
    if (!receiver) return undefined;
    const servicesLike = services as Partial<WebToolsServices>;
    const readCandidateNames = () => listExtensionToolNames(services);
    let candidates: string[];
    try {
      candidates = readCandidateNames();
    } catch (error) {
      this.warn(`extension tool names could not be read (${describe(error)}) — no web tool`);
      return undefined;
    }
    const collisionNames = [...new Set([...candidates, ...customToolNames])];
    const servicesToken = this.servicesToken(services);
    const requestToken = randomUUID();
    const replies: WebToolsPrepareReply[] = [];
    let decided = false;
    const request: WebToolsPrepareRequest = {
      version: WEB_TOOLS_PROTOCOL_VERSION,
      servicesToken,
      requestToken,
      sessionManager,
      role: "parent",
      cwd: String(servicesLike.cwd ?? ""),
      projectTrusted: servicesLike.settingsManager?.isProjectTrusted?.() === true,
      collisionNames,
      readCandidateNames,
      reply: (reply) => {
        if (decided) {
          this.warn("a prepare reply arrived after the decision — ignored");
          void safeRelease(reply);
          return;
        }
        replies.push(reply);
      },
    };
    try {
      receiver(request);
    } catch (error) {
      this.warn(`the prepare receiver failed (${describe(error)}) — no web tool`);
    }
    decided = true;

    if (replies.length === 0) {
      this.warn("no prepare reply — no web tool");
      return undefined;
    }
    if (replies.length > 1) {
      this.warn(`${replies.length} prepare replies for one request — no web tool`);
      for (const reply of replies) void safeRelease(reply);
      return undefined;
    }
    const reply = replies[0]!;
    const refuse = (reason: string): undefined => {
      this.warn(`${reason} — no web tool`);
      void safeRelease(reply);
      return undefined;
    };
    if (!reply || typeof reply !== "object") return refuse("malformed prepare reply");
    if (reply.version !== WEB_TOOLS_PROTOCOL_VERSION)
      return refuse(`unsupported prepare reply version ${String(reply.version)}`);
    if (reply.requestToken !== requestToken) return refuse("prepare reply for another request");
    if (reply.servicesToken !== servicesToken) return refuse("prepare reply for other services");
    for (const line of Array.isArray(reply.warnings) ? reply.warnings : []) this.warn(String(line));
    if (!reply.ok) return refuse("the provider refused the prepare");
    if (
      typeof reply.attach !== "function" ||
      typeof reply.gate !== "function" ||
      typeof reply.release !== "function"
    ) {
      return refuse("prepare reply without attach/gate/release");
    }
    const definitions = Array.isArray(reply.definitions) ? reply.definitions : [];
    const seen = new Set<string>();
    for (const definition of definitions) {
      const name = definition?.name;
      if (
        typeof name !== "string" ||
        !WEB_NAMES.includes(name) ||
        seen.has(name) ||
        collisionNames.includes(name)
      ) {
        return refuse(`prepare reply carries an unexpected definition '${String(name)}'`);
      }
      seen.add(name);
    }
    if (definitions.length === 0) {
      void safeRelease(reply);
      return undefined;
    }
    return reply;
  }

  /** Takes the delivered tools out of the active set. Never throws: it runs on send and creation paths. */
  private deactivateDelivered(session: WebToolsSessionLike, definitions: readonly unknown[]): void {
    try {
      const delivered = new Set(
        (definitions as Array<{ name: string }>)
          .filter((d) => session.getToolDefinition(d.name) === d)
          .map((d) => d.name),
      );
      const active = session.getActiveToolNames();
      if (active.some((name) => delivered.has(name))) {
        session.setActiveToolsByName(active.filter((name) => !delivered.has(name)));
      }
    } catch (error) {
      this.warn(`the delivered tools could not be deactivated: ${describe(error)}`);
    }
  }

  /**
   * prepare → create → attach → gate. The caller binds the session after this returns (bind
   * emits session_start, so the attach must come first). A `retry` drops the unbound session
   * without dispose (dispose would invalidate the extension runtime of the services, which the
   * session created again uses) and creates it once more on the same SessionManager; a second
   * `retry` creates it without Web tools.
   */
  async createSession<R extends { session: WebToolsSessionLike }>(
    opts: CreateSessionWithWebToolsOptions<R>,
  ): Promise<R> {
    const customToolNames = opts.customTools.map((tool) => tool.name);
    const plain = () => opts.create(opts.customTools.length > 0 ? opts.customTools : undefined);
    for (let attempt = 1; ; attempt++) {
      const reply = this.prepare(opts.services, opts.sessionManager, customToolNames);
      if (!reply) return plain();
      let created: R;
      try {
        created = await opts.create([...opts.customTools, ...reply.definitions]);
      } catch (error) {
        void safeRelease(reply);
        throw error;
      }
      const session = created.session;
      const target = {
        getAllTools: () => session.getAllTools(),
        getToolDefinition: (name: string) => session.getToolDefinition(name),
        getActiveToolNames: () => session.getActiveToolNames(),
        setActiveToolsByName: (names: string[]) => session.setActiveToolsByName(names),
        getSessionId: () => session.sessionId,
        getModel: () => session.model,
      };
      let result: WebToolsAttachResult | undefined;
      try {
        result = reply.attach!(target as never);
      } catch (error) {
        this.warn(`attach failed: ${describe(error)}`);
      }
      for (const line of result?.warnings ?? []) this.warn(String(line));
      if (result?.ok === true) {
        const record: SessionRecord = {
          reply,
          sessionManager: opts.sessionManager,
          gate: () => {
            try {
              reply.gate!();
            } catch (error) {
              this.warn(`gate failed: ${describe(error)}`);
              this.deactivateDelivered(session, reply.definitions);
            }
          },
          release: () => safeRelease(reply),
        };
        this.bySession.set(session, record);
        this.bySessionManager.set(opts.sessionManager, record);
        record.gate();
        return created;
      }
      void safeRelease(reply);
      if (result?.ok === false && result.retry) {
        if (attempt < 2) {
          this.warn("a tool name appeared before attach — the session is created again");
          continue;
        }
        this.warn(
          "web tool names changed again before attach — the session is created without web tools",
        );
        return plain();
      }
      this.deactivateDelivered(session, reply.definitions);
      return created;
    }
  }

  /** The record's gate (two-way for a parent). A session without a record is left alone. */
  gate(session: object | undefined): void {
    if (session) this.bySession.get(session)?.gate();
  }

  /** The gate looked up by SessionManager, for an extension handler's ctx (agent start). */
  gateBySessionManager(sessionManager: object | undefined): void {
    if (sessionManager) this.bySessionManager.get(sessionManager)?.gate();
  }

  /**
   * Abort the record's running inner queries and drop it. Not awaited by the session's close;
   * the returned promise is for tests.
   */
  release(session: object | undefined): Promise<void> {
    if (!session) return Promise.resolve();
    const record = this.bySession.get(session);
    if (!record) return Promise.resolve();
    this.bySession.delete(session);
    if (this.bySessionManager.get(record.sessionManager) === record) {
      this.bySessionManager.delete(record.sessionManager);
    }
    return record.release();
  }
}
