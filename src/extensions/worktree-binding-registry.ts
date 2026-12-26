import {
  isSamePath,
  type BindingState,
  type BoundChildKind,
  type BoundSession,
  type WorktreeBindingData,
} from "./worktree-binding-core.ts";

// Leaf module: no `vscode` import. One registry lives in each ChatCore; the extension registers
// every main session in it (bound or not), a child registers itself under its own session id, and
// the other internal extensions read the tool's working place from it by session id (section 3.2
// of the spec).

/**
 * What a request to change a session's binding came to: `written` (the entry is in the session),
 * `deferred` (the session is answering, so the host writes it when the turn ends; the last request
 * before then wins), `unavailable` (no host behind this registry, or the host does not know the
 * session).
 */
export type BindingRequestOutcome = "written" | "deferred" | "unavailable";

/** What `bindNow` came to: the entry is in the session, or it could not be written. */
export type BindNowOutcome = "written" | "unavailable";

/** The host side of a binding request (ChatCore). Telling the user is the requester's job. */
export interface WorktreeBindingHost {
  requestBinding(sessionId: string, data: WorktreeBindingData): BindingRequestOutcome;
  /**
   * The agent's path (spec section 6, D3): write the entry now, also while the session is
   * answering, and drop a human's request still waiting for the turn to end (this request is the
   * later one). Optional, so a host without the tool's path omits it.
   */
  bindNow?(sessionId: string, data: WorktreeBindingData): BindNowOutcome;
  /**
   * A call of `sessionId` was run in the bound worktree instead (the guard rewrote it). The host
   * counts it for the session's status display. Optional, so a host that shows nothing omits it.
   */
  redirected?(sessionId: string): void;
  /**
   * How the host names a main session to the user (the tab's name). `undefined` when it cannot
   * say. Optional, so a host that names nothing omits it.
   */
  label?(sessionId: string): string | undefined;
}

/** What a child's lineage entry says about it, passed with its registration. */
export interface ChildMeta {
  parentId?: string;
  childKind?: BoundChildKind;
}

interface Registered {
  read: () => BindingState;
  owner: object;
  kind: "main" | "child";
  meta?: ChildMeta;
}

/**
 * child-session-core's `CHILD_SESSION_CLEANUPS_KEY`: the process-wide set `terminateChildSession`
 * calls, with each finished child's id. A child gets no `session_shutdown` and no `dispose()`
 * (pi-extensions `services.ts`), so this is where a child's registration is dropped. The same
 * registered symbol is how claude-agent-sdk adds its own cleanup there.
 */
const CHILD_SESSION_CLEANUPS_KEY = Symbol.for("@gigamori/pi-child-session-core:session-cleanups");

function childSessionCleanupHub(): Set<(sessionId: string) => void> {
  const scope = globalThis as Record<symbol, unknown>;
  const existing = scope[CHILD_SESSION_CLEANUPS_KEY];
  const hub =
    existing instanceof Set
      ? (existing as Set<(sessionId: string) => void>)
      : new Set<(sessionId: string) => void>();
  scope[CHILD_SESSION_CLEANUPS_KEY] = hub;
  return hub;
}

export class WorktreeBindingRegistry {
  private readonly sessions = new Map<string, Registered>();
  private cleanupHooked = false;

  private readonly host: WorktreeBindingHost | undefined;

  constructor(host?: WorktreeBindingHost) {
    this.host = host;
  }

  /**
   * Ask the host to change `sessionId`'s binding on a human's behalf (`/worktree`). The host
   * decides whether the entry is written now or at the end of the turn (spec D11).
   */
  requestBinding(sessionId: string, data: WorktreeBindingData): BindingRequestOutcome {
    return this.host?.requestBinding(sessionId, data) ?? "unavailable";
  }

  /**
   * The agent's path (`bind_worktree`): ask the host to write the entry now, even while the
   * session is answering. Unlike `requestBinding`, nothing is deferred to the end of the turn: the
   * calls that follow in the same assistant message already run in the new place. A host without
   * `bindNow` is `unavailable`.
   */
  bindNow(sessionId: string, data: WorktreeBindingData): BindNowOutcome {
    return this.host?.bindNow?.(sessionId, data) ?? "unavailable";
  }

  /**
   * How many sessions of this window other than `exceptSessionId` hold a binding to `root` now
   * (main sessions and children alike; a finished child is no longer registered). `unreadable`
   * counts the registrations whose reader threw: they may be bound to `root`, so a caller treats
   * them as a reason to ask. A `stopped` session is not counted: the guard stops its calls into the
   * repository, so it writes nowhere in `root`. Only this window's registry is seen, not another
   * window's or a web host's sessions.
   */
  countBoundTo(root: string, exceptSessionId: string): { count: number; unreadable: number } {
    let count = 0;
    let unreadable = 0;
    for (const [sessionId, registered] of this.sessions) {
      if (sessionId === exceptSessionId) continue;
      try {
        const state = registered.read();
        if (state.kind === "bound" && isSamePath(state.root, root)) count++;
      } catch {
        unreadable++;
      }
    }
    return { count, unreadable };
  }

  /**
   * The sessions of this window other than `exceptSessionId` that hold a binding to `root` now,
   * with their kind and, for a child, what its registration recorded of its parent and its kind.
   * The same scan as `countBoundTo` (same sessions, same `unreadable`), in registration order.
   */
  listBoundTo(
    root: string,
    exceptSessionId: string,
  ): { bound: BoundSession[]; unreadable: number } {
    const bound: BoundSession[] = [];
    let unreadable = 0;
    for (const [sessionId, registered] of this.sessions) {
      if (sessionId === exceptSessionId) continue;
      try {
        const state = registered.read();
        if (state.kind !== "bound" || !isSamePath(state.root, root)) continue;
      } catch {
        unreadable++;
        continue;
      }
      bound.push({
        sessionId,
        kind: registered.kind,
        ...(registered.meta?.parentId === undefined ? {} : { parentId: registered.meta.parentId }),
        ...(registered.meta?.childKind === undefined
          ? {}
          : { childKind: registered.meta.childKind }),
      });
    }
    return { bound, unreadable };
  }

  /** The host's name for `sessionId`; `undefined` when there is no host, or it cannot say. */
  label(sessionId: string): string | undefined {
    return this.host?.label?.(sessionId);
  }

  /**
   * Tell the host that a call of `sessionId` ran in the bound worktree. Never throws: it is called
   * from a `tool_result` handler.
   */
  noteRedirect(sessionId: string): void {
    try {
      this.host?.redirected?.(sessionId);
    } catch {
      // The count is a display; a failure must not touch the tool's result.
    }
  }

  /** Called by `terminateChildSession` for every finished child of the process, ours or not. */
  private readonly onChildTerminated = (sessionId: string): void => {
    if (this.sessions.get(sessionId)?.kind === "child") this.sessions.delete(sessionId);
  };

  /**
   * Make `sessionId` readable. `read` is called on every lookup, so it reflects the binding as it
   * is then. A second registration of the same id (the same session rebuilt on new services)
   * replaces the first.
   */
  register(sessionId: string, read: () => BindingState, owner: object): void {
    this.sessions.set(sessionId, { read, owner, kind: "main" });
  }

  /**
   * Make a child's `sessionId` readable (a grandchild looks its parent up by it). Calling it again
   * for the same id replaces the registration, so a child can register at every event: the
   * registration is dropped when the child's run ends (`terminateChildSession`), and the next run
   * of the same child registers it again. The first call hooks this registry into the cleanup set.
   * `meta` is what the child's lineage records (parent id, kind) for `listBoundTo`; a child with
   * none registers without it.
   */
  registerChild(
    sessionId: string,
    read: () => BindingState,
    owner: object,
    meta?: ChildMeta,
  ): void {
    this.hookChildCleanup();
    this.sessions.set(sessionId, { read, owner, kind: "child", ...(meta ? { meta } : {}) });
  }

  /**
   * Remove `sessionId`, but only when `owner` is the one that registered it: a rebuilt session
   * registers the same id from a new extension instance before the old instance's shutdown
   * handler would run again, and that later removal must not take the new registration away.
   */
  unregister(sessionId: string, owner: object): void {
    if (this.sessions.get(sessionId)?.owner === owner) this.sessions.delete(sessionId);
  }

  /** The state of a registered session; `undefined` when the id is not registered. */
  lookup(sessionId: string): BindingState | undefined {
    return this.sessions.get(sessionId)?.read();
  }

  /** B for a bound session; `fallbackCwd` (R) for any other session, registered or not. */
  toolWorkplace(sessionId: string, fallbackCwd: string): string {
    const state = this.lookup(sessionId);
    return state?.kind === "bound" ? state.root : fallbackCwd;
  }

  /** Take this registry out of the process-wide cleanup set. A later child registration hooks it again. */
  dispose(): void {
    if (!this.cleanupHooked) return;
    this.cleanupHooked = false;
    childSessionCleanupHub().delete(this.onChildTerminated);
  }

  private hookChildCleanup(): void {
    if (this.cleanupHooked) return;
    this.cleanupHooked = true;
    childSessionCleanupHub().add(this.onChildTerminated);
  }
}
