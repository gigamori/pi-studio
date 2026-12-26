import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { LINEAGE_CUSTOM_TYPE } from "@gigamori/pi-child-session-core";
import { Type } from "typebox";
import { platform } from "../core/platform.ts";
import { collectGitState } from "./git-state.ts";
import {
  BIND_TITLES,
  OWN_REPO_TITLE,
  PARENT_UNKNOWN_STATE,
  WORKTREE_BINDING_CHANGE_CUSTOM_TYPE,
  bindConfirmMessage,
  bindNotice,
  confirmTriggers,
  defaultWorktreeFsIo,
  describeBindingChange,
  describeBindingForModel,
  describeBindingOutcome,
  describeOtherSessions,
  describeWorkplaces,
  isMainCheckout,
  isSameBinding,
  laterCallsBlockedReason,
  measureWorkplaces,
  ownRepoMessage,
  planWorkplaces,
  readBindingEntry,
  renderBindingLine,
  resolveBindTarget,
  resolveBindingState,
  resolveBindingStateOfData,
  type BindAction,
  type BindTarget,
  type BindingChangePlan,
  type BindingEntrySource,
  type BindingState,
  type BoundChildKind,
  type ConfirmTrigger,
  type OtherSessions,
  type WorkplaceChange,
  type Workplace,
  type WorktreeBindingData,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";
import {
  WORKTREE_FILE_TOOLS,
  createWorkTreeListCache,
  guardFileToolPath,
  isWorktreeAddCommand,
  rewriteShellCommand,
  stoppedNotice,
  stoppedReason,
  worktreeAddLine,
  type GuardAudience,
  type RewriteNote,
  type ShellDialect,
} from "./worktree-binding-guard.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";

export interface WorktreeBindingOptions {
  /**
   * `main`: a pi-studio main session, bound by its own entries. `child`: a subagent, skill-fork,
   * taskflow Agent or btw child, which takes its parent's binding at its first event.
   */
  context: "main" | "child";
  /** Where the sessions are registered for the other internal extensions to read. */
  registry?: WorktreeBindingRegistry;
  io?: WorktreeFsIo;
  /** Test hook: receives a reader of how many calls still have a note waiting for their result. */
  inspectPending?: (pendingCount: () => number) => void;
  /**
   * The uncommitted changes at a worktree root, for `bind_worktree`'s counts and its M1 case 4.
   * `undefined` is unknown (git failed or timed out). Defaults to `git status` through
   * `collectGitState`; a test replaces it to decide the counts.
   */
  countUncommitted?: (root: string) => Promise<number | undefined>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Where a `wt:` line leaves the session unbound: the user binds it by hand. */
const WT_LINE_NOT_APPLIED =
  "The wt: line was removed from the message and not applied. To bind this session, run /worktree <path>.";

/**
 * The path on the first line of `text` when that line starts with `wt:` and a message follows it,
 * and the message without that line. Everything after `wt:` on the line is the path.
 */
function splitWtLine(text: string): { path: string; rest: string } | undefined {
  const match = /^wt:([^\n]*)(?:\n|$)/.exec(text);
  if (!match) return undefined;
  const path = match[1]!.trim();
  const rest = text.slice(match[0].length);
  if (path === "" || rest.trim() === "") return undefined;
  return { path, rest };
}

const BindWorktreeParams = Type.Object({
  path: Type.Union([Type.String(), Type.Null()], {
    description:
      'The root of the worktree to bind this chat to (absolute, or relative to the working directory), or the string "none" to unbind it.',
  }),
  reason: Type.String({
    description:
      "Why the binding changes. The user is shown it when a change is confirmed or reported.",
  }),
});

const BIND_WORKTREE_DESCRIPTION =
  'Bind this chat to a git worktree under the working directory, or pass the string "none" as the path to unbind it. ' +
  "Bound, file tools and shell commands run in that worktree: relative paths resolve there and " +
  "paths into the repository's other checkouts are redirected to it. The change takes effect at " +
  "once, for the calls after this one too, including calls later in the same message. The user is " +
  "asked first only when the worktree belongs to the repository this chat runs in, is a main " +
  "checkout, or is already bound by another chat of this window, or when you leave a worktree " +
  "that has uncommitted changes (or whose changes cannot be counted); otherwise the user is told " +
  "afterwards. If the change does not take effect (declined, closed, nobody to ask, invalid path, " +
  "write failure), the binding stays as it was and the calls after this one in the same message " +
  "are not run. The result lists the working place before and after the change with the number " +
  "of uncommitted changes in each. Create a worktree before binding to it; merge it and clean it " +
  "up after unbinding. " +
  "Never have a session started in a worktree; bind this chat to it, or run commands there as " +
  "`cd <its path> && …`. Child sessions inherit the binding.";

/** What a `bind_worktree` call came to (`details.outcome`). */
export type BindWorktreeOutcome =
  | "written"
  | "unchanged"
  | "declined"
  | "no-ui"
  | "rejected"
  | "write-failed"
  | "error";

/** The `details` of a `bind_worktree` result. */
export interface BindWorktreeDetails {
  outcome: BindWorktreeOutcome;
  action?: BindAction;
  /** A confirmation was shown. */
  asked: boolean;
  /** The user approved it. */
  confirmed: boolean;
  triggers: ConfirmTrigger[];
  /** The places before and after, one pair per repository involved (`planWorkplaces`). */
  repos: { before: Workplace; after: Workplace }[];
  otherSessions: OtherSessions;
  /** On a failure: which later calls of the message were stopped, `listed` ids or `all` of them. */
  laterCalls?: { scope: "listed" | "all"; count: number };
}

/** The calls after a `bind_worktree`: those after its id in the message, or all while unknown. */
interface LaterCalls {
  scope: "listed" | "all";
  ids: string[];
}

/** Uncommitted changes at `root`: `undefined` when git failed, timed out or `root` is no repository. */
async function defaultCountUncommitted(root: string): Promise<number | undefined> {
  try {
    const [state] = await collectGitState([root]);
    if (!state || state.failed || !state.isRepo) return undefined;
    return state.entries.length + state.truncated;
  } catch {
    return undefined;
  }
}

/**
 * What a child took from its parent at its first event, held per child `SessionManager` (the
 * extension instance is shared by children of different parents through the services cache, so
 * nothing about one child's binding lives in the instance). `unknown`: the child has a lineage
 * entry but the parent is not in the registry.
 */
type ChildBinding = { kind: "data"; data: WorktreeBindingData } | { kind: "unknown" };

function childBindingOfParentState(state: BindingState): ChildBinding {
  if (state.kind === "none") return { kind: "data", data: { root: null } };
  if (state.root !== undefined && state.commonDir !== undefined) {
    return { kind: "data", data: { root: state.root, commonDir: state.commonDir } };
  }
  return { kind: "unknown" };
}

/**
 * A child's resolved binding with what its lineage entry records of it, for the list of other
 * sessions in a confirmation (`listBoundTo`). `parentId` and `childKind` are absent for a child
 * with no lineage entry read (a btw copy, a child of a session with no file) and for a lineage
 * entry that lacks them.
 */
interface ResolvedChild {
  binding: ChildBinding;
  parentId?: string;
  childKind?: BoundChildKind;
}

/** What the binding reads of a child's `SessionManager`: its entries, and whether it has a file. */
interface ChildEntrySource extends BindingEntrySource {
  getSessionFile?(): string | undefined;
}

/**
 * The binding a child starts with. A child that has a session file and a `session-lineage` entry
 * asks the registry for its parent (by `parentSessionId`) and takes the state found now; a parent
 * the registry does not know, or no registry at all (a wiring gap), leaves it `unknown`. A real
 * child's lineage entry is only ever written into a session that has a file, so a child with no
 * file never reads one: it is a btw child (its entries are a copy of the parent's active branch,
 * and a lineage entry in the copy is the parent's own, e.g. the one `/handoff` wrote, not a child's),
 * or a child of a session that has no file. Its binding is the last binding entry it holds, or none.
 */
function resolveChildBinding(
  sessionManager: ChildEntrySource,
  registry: WorktreeBindingRegistry | undefined,
): ResolvedChild {
  const entries = sessionManager.getEntries();
  let lineage: { data?: unknown } | undefined;
  if (sessionManager.getSessionFile?.()) {
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.type === "custom" && entry.customType === LINEAGE_CUSTOM_TYPE) {
        lineage = entry;
        break;
      }
    }
  }
  if (!lineage) {
    return { binding: { kind: "data", data: readBindingEntry(entries) ?? { root: null } } };
  }
  const recorded = lineage.data as { parentSessionId?: unknown; kind?: unknown } | undefined;
  const parentId = recorded?.parentSessionId;
  const kind = recorded?.kind;
  const meta: Pick<ResolvedChild, "parentId" | "childKind"> = {
    ...(typeof parentId === "string" ? { parentId } : {}),
    ...(kind === "subagent" || kind === "skill-fork" ? { childKind: kind } : {}),
  };
  if (typeof parentId !== "string" || !registry) return { binding: { kind: "unknown" }, ...meta };
  try {
    const parent = registry.lookup(parentId);
    return { binding: parent ? childBindingOfParentState(parent) : { kind: "unknown" }, ...meta };
  } catch {
    return { binding: { kind: "unknown" }, ...meta };
  }
}

/**
 * `local:worktree-binding`. A session with no binding does nothing here except register itself
 * (every main session is registered, bound or not: a child looks its parent up by id, and an
 * unregistered parent stops the child).
 */
export function createWorktreeBindingExtension(options: WorktreeBindingOptions): ExtensionFactory {
  const io = options.io ?? defaultWorktreeFsIo;
  return (pi: ExtensionAPI) => {
    const registry = options.registry;
    // One owner per factory run: a session rebuilt on new services registers the same id from a
    // new run, and the old run's shutdown must not remove that registration.
    const owner = {};
    // Per extension instance: the rewrites waiting for their `tool_result`, the lists of worktree
    // roots per repository (repository state, not session state), the sessions already told.
    const pending = new Map<string, { notes: RewriteNote[]; sessionId: string }>();
    const listCache = createWorkTreeListCache();
    const notified = new WeakSet<object>();
    const isChild = options.context === "child";
    const audience: GuardAudience = isChild ? "child" : "main";
    const childBindings = new WeakMap<object, ResolvedChild>();
    options.inspectPending?.(() => pending.size);

    // `bind_worktree`'s stop of the calls after a failed one (02a DR-2), by session id. The tool
    // calls of the last assistant message, in order, and the stop a failed `bind_worktree` set:
    // the ids that follow it, or every call until the next assistant message when its own id is not
    // in the list (called from inside another tool, or the message was not seen).
    const lastToolCallIds = new Map<string, string[]>();
    const stops = new Map<string, { all: true } | { ids: Set<string> }>();
    const forgetCalls = (sessionId: string): void => {
      lastToolCallIds.delete(sessionId);
      stops.delete(sessionId);
    };
    const laterCallsOf = (sessionId: string, toolCallId: string): LaterCalls => {
      const ids = lastToolCallIds.get(sessionId);
      const index = ids ? ids.indexOf(toolCallId) : -1;
      return index < 0 || !ids
        ? { scope: "all", ids: [] }
        : { scope: "listed", ids: ids.slice(index + 1) };
    };
    const stopLaterCalls = (sessionId: string, later: LaterCalls): void => {
      stops.set(sessionId, later.scope === "all" ? { all: true } : { ids: new Set(later.ids) });
    };
    /** Whether this call is one a failed `bind_worktree` stopped (a listed id is stopped once). */
    const isStoppedCall = (sessionId: string, toolCallId: string): boolean => {
      const stop = stops.get(sessionId);
      if (!stop) return false;
      if ("all" in stop) return true;
      return stop.ids.delete(toolCallId);
    };

    const notifyUser = (ctx: ExtensionContext, message: string): void => {
      try {
        if (ctx.hasUI) ctx.ui.notify(message, "info");
        else platform().ui.notify("info", message);
      } catch {
        // A host with no UI to tell: the tool's result still reaches the model.
      }
    };

    /**
     * `bind_worktree` (spec section 6): resolve the target like `/worktree`, work out the places
     * and counts, ask the user in the four cases of M1 and tell them otherwise, then write the
     * entry now. Success is "the binding is what was asked for" (written, or already so); anything
     * else is a failure, returned as an error result (an abort throws), and the caller stops the
     * calls after it.
     */
    const bindWorktree = async (
      params: { path: string | null; reason: string },
      signal: AbortSignal | undefined,
      ctx: ExtensionContext,
      later: LaterCalls,
    ): Promise<AgentToolResult<BindWorktreeDetails>> => {
      const sessionId = ctx.sessionManager.getSessionId();
      const reason = params.reason.trim() || "(no reason given)";
      const countUncommitted = options.countUncommitted ?? defaultCountUncommitted;
      let state: BindingState | undefined;
      let changes: WorkplaceChange[] = [];
      let triggers: ConfirmTrigger[] = [];
      let others: OtherSessions = { count: 0, unreadable: 0, sessions: [] };
      let action: BindAction | undefined;
      let approved = false;
      const details = (outcome: BindWorktreeOutcome, failed: boolean): BindWorktreeDetails => ({
        outcome,
        ...(action ? { action } : {}),
        asked: triggers.length > 0 && outcome !== "no-ui",
        confirmed: approved,
        triggers,
        repos: changes.map((change) => ({ before: change.before, after: change.after })),
        otherSessions: others,
        ...(failed ? { laterCalls: { scope: later.scope, count: later.ids.length } } : {}),
      });
      const currentBinding = (): string => {
        try {
          return describeBindingForModel(state ?? resolveBindingState(ctx.sessionManager, io));
        } catch {
          return "unknown";
        }
      };
      const fail = (
        outcome: BindWorktreeOutcome,
        what: string,
      ): AgentToolResult<BindWorktreeDetails> => ({
        content: [
          {
            type: "text",
            text: [
              `bind_worktree did not change the binding: ${what}`,
              ...describeWorkplaces(changes),
              `The binding is unchanged (${currentBinding()}). The calls after this one in this message will not run.`,
            ].join("\n"),
          },
        ],
        details: details(outcome, true),
        isError: true,
      });

      if (!registry) return fail("error", "This host cannot change the binding.");
      // A model may send an intended null as the string "null"; only here is that read as unbinding.
      const target: BindTarget =
        params.path === null || params.path.trim() === "null"
          ? { ok: true, data: { root: null }, branch: undefined, ownRepo: false }
          : resolveBindTarget(params.path, ctx.cwd, io);
      if (!target.ok) return fail("rejected", target.reason);
      const data = target.data;
      const targetRoot = data.root;
      try {
        state = resolveBindingState(ctx.sessionManager, io);
      } catch (error) {
        return fail("error", `Cannot read the binding: ${describeError(error)}`);
      }
      const isSame =
        targetRoot === null
          ? state.kind === "none"
          : state.kind === "bound" &&
            isSameBinding(data, { root: state.root, commonDir: state.commonDir });
      if (isSame) {
        return {
          content: [
            {
              type: "text",
              text:
                targetRoot === null
                  ? "This chat is not bound to a worktree; nothing changed."
                  : `This chat is already bound to ${targetRoot}; nothing changed.`,
            },
          ],
          details: details("unchanged", false),
        };
      }

      action = state.kind === "none" ? "bind" : targetRoot === null ? "unbind" : "rebind";
      try {
        changes = await measureWorkplaces(
          planWorkplaces(state, data.root === null ? null : data, io),
          state.kind === "stopped" ? state.root : undefined,
          countUncommitted,
        );
        if (targetRoot !== null) {
          const { bound, unreadable } = registry.listBoundTo(targetRoot, sessionId);
          others = { count: bound.length, unreadable, sessions: bound };
        }
        triggers = confirmTriggers({
          target:
            targetRoot === null
              ? undefined
              : { ownRepo: target.ownRepo, mainCheckout: isMainCheckout(targetRoot, io) },
          others,
          leaving: {
            from: state.kind !== "none",
            uncommitted: state.kind === "none" ? 0 : changes[0]?.before.uncommitted,
          },
        });
      } catch (error) {
        return fail("error", describeError(error));
      }
      const plan: BindingChangePlan = {
        action,
        reason,
        from: state.kind === "none" ? undefined : state.root,
        to: targetRoot ?? undefined,
        branch: target.branch,
        changes,
        data,
        others,
        label: (id) => registry.label(id),
      };

      if (triggers.length > 0) {
        if (!ctx.hasUI) {
          return fail(
            "no-ui",
            "this change needs the user's confirmation, and this session has no way to ask.",
          );
        }
        const answer = await ctx.ui.confirm(
          BIND_TITLES[action],
          bindConfirmMessage(plan, triggers),
          { signal },
        );
        // A confirmation the abort closed reports the abort, not a refusal (as `ask_user` does).
        if (signal?.aborted) throw new Error("bind_worktree was aborted");
        if (!answer) {
          return fail("declined", "the user did not approve the change (declined or closed it).");
        }
        approved = true;
      }

      try {
        if (registry.bindNow(sessionId, data) === "unavailable") {
          return fail("write-failed", "the binding could not be written to this session.");
        }
      } catch (error) {
        return fail("error", `the binding could not be written: ${describeError(error)}`);
      }
      if (triggers.length === 0) notifyUser(ctx, bindNotice(plan));
      const runsIn = targetRoot ?? `the working directory ${ctx.cwd}`;
      const done =
        action === "bind"
          ? `Bound this chat to ${targetRoot} (branch ${target.branch ?? "unknown"}).`
          : action === "rebind"
            ? `Switched this chat from ${plan.from} to ${targetRoot} (branch ${target.branch ?? "unknown"}).`
            : `Unbound this chat from ${plan.from}.`;
      const otherSessions =
        targetRoot === null
          ? undefined
          : describeOtherSessions(targetRoot, others, (id) => registry.label(id));
      return {
        content: [
          {
            type: "text",
            text: [
              done,
              ...describeWorkplaces(changes),
              ...(otherSessions ? [otherSessions] : []),
              `The calls after this one, including later calls in this message, run in ${runsIn}. The system prompt of this run still describes the previous binding; the next prompt carries the new one.`,
              triggers.length > 0
                ? "The user was asked and approved."
                : "The user was not asked; they were told.",
            ].join("\n"),
          },
        ],
        details: details("written", false),
      };
    };

    // A child's binding is read at its first event and kept for the child's life; the state is
    // validated against the file system on every call.
    const resolvedChildOf = (ctx: ExtensionContext): ResolvedChild => {
      const sessionManager = ctx.sessionManager;
      let resolved = childBindings.get(sessionManager);
      if (!resolved) {
        resolved = resolveChildBinding(sessionManager, registry);
        childBindings.set(sessionManager, resolved);
      }
      return resolved;
    };
    const childBindingOf = (ctx: ExtensionContext): ChildBinding => resolvedChildOf(ctx).binding;
    const stateOfChildBinding = (binding: ChildBinding): BindingState =>
      binding.kind === "unknown"
        ? PARENT_UNKNOWN_STATE
        : resolveBindingStateOfData(binding.data, io);
    const stateOf = (ctx: ExtensionContext): BindingState =>
      isChild
        ? stateOfChildBinding(childBindingOf(ctx))
        : resolveBindingState(ctx.sessionManager, io);
    // Registered under the child's own id, whatever the state (none included): a grandchild looks
    // it up. Done at every event, not once: `terminateChildSession` drops the registration when a
    // run ends, and a child that gets a second prompt must be readable again.
    const registerChild = (ctx: ExtensionContext): void => {
      if (!registry) return;
      const { binding, parentId, childKind } = resolvedChildOf(ctx);
      registry.registerChild(
        ctx.sessionManager.getSessionId(),
        () => stateOfChildBinding(binding),
        owner,
        parentId === undefined && childKind === undefined
          ? undefined
          : {
              ...(parentId === undefined ? {} : { parentId }),
              ...(childKind === undefined ? {} : { childKind }),
            },
      );
    };

    const describeCurrentBinding = (ctx: ExtensionContext): string => {
      let current: string;
      try {
        const state = resolveBindingState(ctx.sessionManager, io);
        current =
          state.kind === "none"
            ? "Not bound"
            : state.kind === "bound"
              ? `Bound to ${state.root} (branch ${state.branch ?? "unknown"})`
              : `Bound to ${state.root ?? "(unknown)"}, which was not found; calls into its repository are blocked`;
      } catch (error) {
        current = `Cannot read the binding: ${describeError(error)}`;
      }
      return `[worktree] ${current}. Usage: /worktree <path> binds this chat to the root of a git worktree under the working directory; /worktree none unbinds it.`;
    };

    const notifyStopped = (ctx: ExtensionContext, state: BindingState): void => {
      if (state.kind !== "stopped" || notified.has(ctx.sessionManager)) return;
      notified.add(ctx.sessionManager);
      const message = stoppedNotice(state);
      try {
        if (ctx.hasUI) ctx.ui.notify(message, "warning");
        else platform().ui.notify("warning", message);
      } catch {
        // A host with no UI to tell: the blocked call's reason still reaches the model.
      }
    };

    pi.on("session_start", (_event, ctx) => {
      if (isChild || !registry) return;
      const sessionManager = ctx.sessionManager;
      registry.register(
        sessionManager.getSessionId(),
        () => resolveBindingState(sessionManager, io),
        owner,
      );
    });

    pi.on("session_shutdown", (_event, ctx) => {
      if (isChild) return;
      forgetCalls(ctx.sessionManager.getSessionId());
      registry?.unregister(ctx.sessionManager.getSessionId(), owner);
    });

    if (!isChild) {
      pi.registerCommand("worktree", {
        description:
          "Bind this chat to a git worktree under the workspace: /worktree <path>, or /worktree none to unbind",
        handler: async (args, ctx) => {
          const arg = args.trim();
          if (!arg) {
            ctx.ui.notify(describeCurrentBinding(ctx), "info");
            return;
          }
          if (!registry) {
            ctx.ui.notify("[worktree] This host cannot change the binding.", "error");
            return;
          }
          const target = resolveBindTarget(arg, ctx.cwd, io);
          if (!target.ok) {
            ctx.ui.notify(`[worktree] ${target.reason}`, "error");
            return;
          }
          if (
            target.ownRepo &&
            !(await ctx.ui.confirm(OWN_REPO_TITLE, ownRepoMessage(target.data)))
          ) {
            ctx.ui.notify("[worktree] Binding cancelled.", "info");
            return;
          }
          const outcome = registry.requestBinding(ctx.sessionManager.getSessionId(), target.data);
          const told = describeBindingOutcome(outcome, target);
          ctx.ui.notify(told.message, told.level);
        },
      });

      // A new session's first line `wt:<path>` binds it like `/worktree <path>` and is not sent on.
      pi.on("input", async (event, ctx) => {
        if (event.source === "extension") return undefined;
        const line = splitWtLine(event.text);
        if (!line) return undefined;
        const message = { action: "transform" as const, text: line.rest };
        if (!registry) {
          ctx.ui.notify("[worktree] This host cannot change the binding.", "error");
          return message;
        }
        const target = resolveBindTarget(line.path, ctx.cwd, io);
        if (!target.ok) {
          ctx.ui.notify(`[worktree] ${target.reason} ${WT_LINE_NOT_APPLIED}`, "error");
          return message;
        }
        if (
          target.ownRepo &&
          !(await ctx.ui.confirm(OWN_REPO_TITLE, ownRepoMessage(target.data)))
        ) {
          ctx.ui.notify(`[worktree] Binding cancelled. ${WT_LINE_NOT_APPLIED}`, "info");
          return message;
        }
        const outcome = registry.requestBinding(ctx.sessionManager.getSessionId(), target.data);
        const told = describeBindingOutcome(outcome, target, { thisMessage: true });
        ctx.ui.notify(told.message, told.level);
        return message;
      });

      pi.registerTool({
        name: "bind_worktree",
        label: "Bind worktree",
        description: BIND_WORKTREE_DESCRIPTION,
        parameters: BindWorktreeParams,
        // One call at a time, in order: the calls after this one in the same message are prepared
        // only once it has finished, so they already see the new binding (or the stop below).
        executionMode: "sequential",
        async execute(toolCallId, params, signal, _onUpdate, ctx) {
          const sessionId = ctx.sessionManager.getSessionId();
          const later = laterCallsOf(sessionId, toolCallId);
          let succeeded = false;
          try {
            const result = await bindWorktree(params, signal, ctx, later);
            succeeded = result.isError !== true;
            return result;
          } finally {
            if (!succeeded) stopLaterCalls(sessionId, later);
          }
        },
      });

      // The assistant message's tool calls, in order: the calls after a failed `bind_worktree` are
      // the ones after its own id. A new assistant message starts a new list and ends a stop.
      pi.on("message_end", (event, ctx) => {
        const message = event.message;
        if (message.role !== "assistant") return undefined;
        const ids: string[] = [];
        for (const block of message.content) {
          if (block.type === "toolCall") ids.push(block.id);
        }
        const sessionId = ctx.sessionManager.getSessionId();
        lastToolCallIds.set(sessionId, ids);
        stops.delete(sessionId);
        return undefined;
      });

      // A run that ends on a message with no more calls leaves nothing to stop in the next prompt.
      pi.on("agent_end", (_event, ctx) => {
        forgetCalls(ctx.sessionManager.getSessionId());
      });
    }

    pi.on("tool_call", (event, ctx) => {
      if (isChild) {
        try {
          registerChild(ctx);
        } catch {
          // A failed registration only costs a grandchild its lookup; this call is still judged by
          // the child's own state below.
        }
      }
      if (!isChild) {
        const sessionId = ctx.sessionManager.getSessionId();
        if (isStoppedCall(sessionId, event.toolCallId)) {
          let current: string;
          try {
            current = describeBindingForModel(resolveBindingState(ctx.sessionManager, io));
          } catch {
            current = "unknown";
          }
          return { block: true, reason: laterCallsBlockedReason(current) };
        }
      }
      const toolName = event.toolName;
      const isFileTool = WORKTREE_FILE_TOOLS.has(toolName);
      const dialect: ShellDialect | undefined =
        toolName === "bash" ? "bash" : toolName === "powershell" ? "powershell" : undefined;
      if (!isFileTool && !dialect) return undefined;
      let state: BindingState;
      try {
        state = stateOf(ctx);
      } catch {
        return undefined;
      }
      if (state.kind === "none") return undefined;
      try {
        const input = event.input as { path?: unknown; command?: unknown };
        if (state.kind === "stopped") {
          notifyStopped(ctx, state);
          if (dialect) return { block: true, reason: stoppedReason(state, audience) };
          const verdict = guardFileToolPath({
            toolName,
            rawPath: input.path,
            state,
            cwd: ctx.cwd,
            io,
            cache: listCache,
            audience,
          });
          return verdict.action === "block" ? { block: true, reason: verdict.reason } : undefined;
        }
        if (dialect) {
          if (typeof input.command !== "string") return undefined;
          const rewritten = rewriteShellCommand({
            command: input.command,
            dialect,
            bound: state,
            io,
            cache: listCache,
            audience,
          });
          if (rewritten.action === "block") return { block: true, reason: rewritten.reason };
          input.command = rewritten.command;
          if (rewritten.notes.length > 0) {
            pending.set(event.toolCallId, {
              notes: rewritten.notes,
              sessionId: ctx.sessionManager.getSessionId(),
            });
          }
          return undefined;
        }
        const verdict = guardFileToolPath({
          toolName,
          rawPath: input.path,
          state,
          cwd: ctx.cwd,
          io,
          cache: listCache,
          audience,
        });
        if (verdict.action === "block") return { block: true, reason: verdict.reason };
        if (verdict.action === "rewrite") {
          input.path = verdict.path;
          if (verdict.note) {
            pending.set(event.toolCallId, {
              notes: [verdict.note],
              sessionId: ctx.sessionManager.getSessionId(),
            });
          }
        }
        return undefined;
      } catch (error) {
        return {
          block: true,
          reason: `[worktree] An unexpected failure in the worktree binding blocked this call: ${describeError(error)}`,
        };
      }
    });

    // The lines put in front of a result: the note of a rewritten call, then the line of a
    // successful `git worktree add` (bound or not; judged from the command the tool ran with).
    pi.on("tool_result", (event) => {
      const waiting = pending.get(event.toolCallId);
      if (waiting) pending.delete(event.toolCallId);
      const command = (event.input as { command?: unknown } | undefined)?.command;
      const addsWorktree =
        (event.toolName === "bash" || event.toolName === "powershell") &&
        !event.isError &&
        typeof command === "string" &&
        isWorktreeAddCommand(command);
      if (!waiting && !addsWorktree) return undefined;
      const lines: string[] = [];
      if (waiting) {
        // One call counts once, however many places it rewrote, and the line below is no rewrite.
        // A child's call is not counted: it is not a call of the parent's tab.
        if (!isChild) registry?.noteRedirect(waiting.sessionId);
        lines.push(
          waiting.notes
            .map((note) => `[worktree] Ran in the bound worktree: ${note.before} → ${note.after}`)
            .join("\n"),
        );
      }
      if (addsWorktree) lines.push(worktreeAddLine(audience));
      return {
        content: [...lines.map((text) => ({ type: "text" as const, text })), ...event.content],
        structuredContent: event.structuredContent,
      };
    });

    pi.on("tool_execution_end", (event, ctx) => {
      pending.delete(event.toolCallId);
      // A `bind_worktree` call that never reached `execute` (arguments that failed validation,
      // blocked by another extension, tool not found) ends as an error with no `durationMs`, which
      // pi leaves out when the tool did not run. Its `execute` `finally` never ran, so the calls
      // after it in the same message are stopped here (02a DR-2).
      if (
        !isChild &&
        event.toolName === "bind_worktree" &&
        event.isError === true &&
        event.durationMs === undefined
      ) {
        const sessionId = ctx.sessionManager.getSessionId();
        stopLaterCalls(sessionId, laterCallsOf(sessionId, event.toolCallId));
      }
    });

    pi.on("before_agent_start", (event, ctx) => {
      if (isChild) {
        // A child says nothing about a changed binding (it has no earlier conversation of its own);
        // it gets the line when it is bound, like a main session.
        try {
          registerChild(ctx);
        } catch {
          // As in `tool_call`: the line below still follows the child's own state.
        }
        try {
          const childState = stateOf(ctx);
          return childState.kind === "bound"
            ? { systemPrompt: `${event.systemPrompt}\n\n${renderBindingLine(childState)}` }
            : undefined;
        } catch {
          return undefined;
        }
      }
      const sessionManager = ctx.sessionManager;
      const state = resolveBindingState(sessionManager, io);
      // A run started by an idle `pi.sendMessage(..., { triggerTurn: true })` (fired since pi 1.2)
      // gets the bound line but not the change message: no user message follows the change yet, so
      // the next user run would report the same change again.
      const changed =
        event.messageType === "custom"
          ? undefined
          : describeBindingChange(sessionManager.getEntries(), () => sessionManager.getBranch());
      const message = changed
        ? {
            customType: WORKTREE_BINDING_CHANGE_CUSTOM_TYPE,
            content: changed,
            display: false,
          }
        : undefined;
      if (state.kind === "bound") {
        return {
          systemPrompt: `${event.systemPrompt}\n\n${renderBindingLine(state)}`,
          ...(message ? { message } : {}),
        };
      }
      return message ? { message } : undefined;
    });
  };
}
