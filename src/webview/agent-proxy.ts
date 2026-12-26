/**
 * SessionBridge: WebView-side adapter that satisfies the Agent interface
 * expected by pi-web-ui's AgentInterface component.
 *
 * Translates between the HostBoundMsg/ViewBoundMsg protocol and the
 * event-driven Agent interface that pi-web-ui consumes.
 */

import type { HostBoundMsg, ViewBoundMsg, SessionSnapshot, ComposerContext } from "./protocol.ts";
import { isComposerAction, SLASH_ROUTES } from "./composer-actions.ts";
import { markdownOverrides } from "./markdown-overrides.ts";

// ── Agent event types (consumed by pi-web-ui) ───────────────────────────────

export type AgentBroadcast = (
  | { ev: "run_start" }
  | { ev: "run_end"; messages: unknown[] }
  | { ev: "turn_begin" }
  | { ev: "turn_done"; message: unknown; toolResults: unknown[] }
  | { ev: "chunk_start"; message: unknown }
  | { ev: "chunk_delta"; message: unknown; delta: unknown }
  | { ev: "chunk_end"; message: unknown }
  | { ev: "tool_begin"; callId: string; tool: string; args: unknown }
  | { ev: "tool_delta"; callId: string; tool: string; args: unknown; partial: unknown }
  | { ev: "tool_done"; callId: string; tool: string; result: unknown; failed: boolean }
  | { ev: "tool_checkpoint_map" }
  | { ev: "run_fault"; error: string }
  /**
   * The displayed session was swapped (snapshot applied on tab switch). Carries
   * no payload: its only job is to reach pi-web-ui as an `agent_end` so the
   * StreamingMessageContainer drops the previous session's partial message. It
   * is deliberately NOT `run_end` — `waitForIdle` resolves on that, and a tab
   * switch must not settle a run that is still in flight.
   */
  | { ev: "view_reset" }
) & {
  /**
   * pi-web-ui's AgentInterface (via pi-agent-core's Agent) subscribes with a
   * switch on `ev.type` (AgentEvent), not `ev.ev`. Without this field every
   * case in that switch silently never matches, so AgentInterface never feeds
   * StreamingMessageContainer — live tool-call/assistant streaming rendering is
   * structurally dead. `type` is additive (kept alongside `ev`) so the existing
   * `{ev}`-shaped consumers (webview-entry.ts, steer.ts) are unaffected. See D-1
   * in the live-timeline design (_projects/pi-studio-dev/tasks/.../2026-08-04_live-timeline-toolresult-missing.md).
   */
  type?: string;
};

/**
 * `ev` (this bridge's own vocabulary) → `type` (pi-agent-core's AgentEvent
 * vocabulary, consumed by AgentInterface's subscribe switch). `run_fault` maps
 * to `agent_end` deliberately: a fault ends the run without a `run_end`, and
 * AgentInterface's `agent_end` case only clears the streaming container and
 * calls `requestUpdate()` (no other side effects), so re-using it avoids adding
 * a new case to pi-web-ui for a pi-studio-only event.
 */
const EV_TO_AGENT_EVENT_TYPE: Partial<Record<AgentBroadcast["ev"], string>> = {
  run_start: "agent_start",
  run_end: "agent_end",
  turn_begin: "turn_start",
  turn_done: "turn_end",
  chunk_start: "message_start",
  chunk_delta: "message_update",
  chunk_end: "message_end",
  run_fault: "agent_end",
  view_reset: "agent_end",
};

export type BroadcastHandler = (
  broadcast: AgentBroadcast,
  signal: AbortSignal,
) => void | Promise<void>;

/**
 * Invoke a single broadcast handler, routing both synchronous throws and async
 * rejections to `onError` instead of swallowing them (fail-visible). A handler
 * that fails must not stop the remaining handlers from running, so this never
 * rethrows. Extracted from `SessionBridge.broadcast` for unit testing.
 */
export function invokeBroadcastHandler(
  handler: BroadcastHandler,
  broadcast: AgentBroadcast,
  signal: AbortSignal,
  onError: (e: unknown) => void,
): void {
  try {
    const r = handler(broadcast, signal);
    if (r && typeof (r as { then?: unknown }).then === "function") {
      void (r as Promise<void>).catch(onError);
    }
  } catch (e) {
    onError(e);
  }
}

// ── Reactive session facade (read by pi-web-ui via property access) ─────────

export interface SessionFacade {
  systemPrompt: string;
  model: unknown;
  thinkingLevel: string;
  availableThinkingLevels: string[];
  tools: unknown[];
  messages: unknown[];
  readonly isStreaming: boolean;
  readonly streamingMessage: unknown | undefined;
  readonly pendingToolCalls: ReadonlySet<string>;
  readonly errorMessage: string | undefined;
}

// ── VSCode WebView API ──────────────────────────────────────────────────────

interface WebViewHost {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}

// ── Slash command routing table ─────────────────────────────────────────────

/**
 * Commands sent as exec_command (no busy state, no agent loop). The host takes the typed line,
 * arguments included, so these commands are not in SLASH_ROUTES.
 */
const EXEC_COMMANDS = new Set(["checkpoint", "thinking", "hotkeys"]);

/**
 * Built-ins that take arguments. Typed with an argument, the line goes to the host as exec_command
 * (as for EXEC_COMMANDS) and the host splits it; typed alone, they follow SLASH_ROUTES. Every other
 * entry of SLASH_ROUTES takes no argument: `compact` and `name` read theirs in routeSlash, and a
 * line typed with an argument for the rest is not run (see NO_ARGUMENT_NOTICE).
 */
const ARG_COMMANDS = new Set(["model", "models", "login", "export", "import"]);

/**
 * Commands that run what follows them in a shell (`/bash`, `/bash!`). With a command they go to the
 * host as exec_command; without one the usage is shown, so nothing is guessed. The output of
 * `/bash` is added to the conversation and that of `/bash!` is not: the name says which.
 */
const BASH_USAGE: Record<string, string> = {
  bash: "Usage: /bash <command>. The output is added to the conversation.",
  "bash!": "Usage: /bash! <command>. The output is not sent to the model.",
};

const NOOP_COMMANDS = new Set(["quit"]);

/**
 * Commands that take no argument but that `slashDecision` answers before it looks at one (`quit`
 * does nothing, `hotkeys` ignores it). Typed with an argument the line is not a command.
 */
const ARGUMENTLESS_COMMANDS = new Set(["quit", "hotkeys"]);

// ── Attachments of a Restricted access page ─────────────────────────────────────────

/**
 * The largest `submit_rich` a Restricted access page sends, counted as the UTF-8 bytes of its JSON:
 * under the server's 32 MiB frame (server.ts), with room for what the page puts around it.
 */
export const MAX_RICH_MESSAGE_BYTES = 30 * 1024 * 1024;

/** The largest total of the attachments' original bytes in one send of a Restricted access page. */
export const MAX_ATTACHMENT_TOTAL_BYTES = 20 * 1024 * 1024;

/** The bytes a base64 `content` holds. */
function base64Bytes(content: unknown): number {
  if (typeof content !== "string") return 0;
  const padding = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((content.length * 3) / 4) - padding);
}

function mib(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * The `submit_rich` a Restricted access page sends for `text` and `attachments`, or why it sends
 * none. An image goes without its `preview`: the host reads an image's `content` only, and the
 * copy would carry the same base64 twice. Refused: the attachments' original bytes (their base64
 * `content`) over MAX_ATTACHMENT_TOTAL_BYTES, or the message's JSON over MAX_RICH_MESSAGE_BYTES of
 * UTF-8 (the text a document gave may be larger than the document). The attachments passed in are
 * left as they are.
 */
export function restrictedRichSubmit(
  text: string,
  attachments: readonly unknown[],
):
  | {
      readonly ok: true;
      readonly message: { kind: "submit_rich"; text: string; attachments: unknown[] };
    }
  | { readonly ok: false; readonly reason: string } {
  const sent = attachments.map((attachment) => {
    const a = attachment as { type?: unknown; preview?: unknown } | null;
    if (a?.type !== "image" || !("preview" in a)) return attachment;
    const { preview: _preview, ...rest } = a;
    return rest;
  });
  const total = sent.reduce<number>(
    (sum, a) => sum + base64Bytes((a as { content?: unknown } | null)?.content),
    0,
  );
  if (total > MAX_ATTACHMENT_TOTAL_BYTES) {
    return {
      ok: false,
      reason: `Not sent: the attachments add up to ${mib(total)} MiB, and one message can carry ${mib(MAX_ATTACHMENT_TOTAL_BYTES)} MiB. Remove some attachments and send again.`,
    };
  }
  const message = { kind: "submit_rich" as const, text, attachments: sent };
  const bytes = new TextEncoder().encode(JSON.stringify(message)).byteLength;
  if (bytes > MAX_RICH_MESSAGE_BYTES) {
    return {
      ok: false,
      reason: `Not sent: this message with its attachments is ${mib(bytes)} MiB, and a message can be ${mib(MAX_RICH_MESSAGE_BYTES)} MiB. Remove some attachments and send again.`,
    };
  }
  return { ok: true, message };
}

/** What `SessionBridge.routeSlash` does with a line it runs, as `slashDecision` decides it. */
type SlashDecision =
  | { act: "noop" }
  | { act: "exec" }
  | { act: "notice"; text: string }
  | { act: "compact"; instructions: string }
  | { act: "no_arguments"; cmd: string }
  | { act: "route"; target: HostBoundMsg["kind"] };

/** The command name (without the `/`) and the trimmed rest of a line that starts with `/`. */
function splitSlash(text: string): { cmd: string; args: string } {
  const sp = text.indexOf(" ");
  return {
    cmd: sp === -1 ? text.slice(1) : text.slice(1, sp),
    args: sp === -1 ? "" : text.slice(sp + 1).trim(),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function extractText(input: unknown): string {
  if (typeof input === "string") return input;
  if (input !== null && typeof input === "object") return (input as any).content ?? String(input);
  return String(input);
}

// ── ReactiveSessionState ────────────────────────────────────────────────────

class ReactiveSessionState implements SessionFacade {
  systemPrompt = "";
  tools: unknown[] = [];

  private _model: unknown = undefined;
  private _thinkingLevel = "off";
  private _availableThinkingLevels: string[] = [];
  private _messages: unknown[] = [];
  private _streaming = false;
  private _streamingMessage: unknown | undefined;
  private _pendingToolCalls = new Set<string>();
  private _errorMessage: string | undefined;
  private _entryIds: string[] = [];

  private onThinkingChange: ((level: string) => void) | undefined;

  constructor(onThinkingChange: (level: string) => void) {
    this.onThinkingChange = onThinkingChange;
  }

  /** Set thinking level without triggering the change callback (for snapshot application). */
  setThinkingLevelSilent(v: string) {
    this._thinkingLevel = v;
  }

  get model() {
    return this._model;
  }
  set model(v: unknown) {
    this._model = v;
  }

  get thinkingLevel() {
    return this._thinkingLevel;
  }
  set thinkingLevel(v: string) {
    this._thinkingLevel = v;
    this.onThinkingChange?.(v);
  }

  get availableThinkingLevels() {
    return this._availableThinkingLevels;
  }
  set availableThinkingLevels(v: string[]) {
    this._availableThinkingLevels = v;
  }

  get messages() {
    return this._messages;
  }
  set messages(v: unknown[]) {
    this._messages = v;
  }

  get isStreaming() {
    return this._streaming;
  }
  get streamingMessage() {
    return this._streamingMessage;
  }
  get pendingToolCalls(): ReadonlySet<string> {
    return this._pendingToolCalls;
  }
  get errorMessage() {
    return this._errorMessage;
  }
  get entryIds() {
    return this._entryIds;
  }

  // ── Mutation methods (called by SessionBridge) ───────────────────────

  setStreaming(v: boolean) {
    this._streaming = v;
  }
  setStreamingMessage(v: unknown | undefined) {
    this._streamingMessage = v;
  }
  setError(v: string | undefined) {
    this._errorMessage = v;
  }

  /**
   * Reset all transient per-run state to baseline in one place. Called on snapshot
   * application (tab switch) so streaming state from the previously displayed
   * session can't bleed into the new one — centralizing the reset here structurally
   * avoids the partial-reset enumeration miss behind Open Issue [K+O/P].
   */
  resetTransient() {
    this._streaming = false;
    this._streamingMessage = undefined;
    this._pendingToolCalls = new Set();
    this._errorMessage = undefined;
  }

  setEntryIds(ids: string[]) {
    this._entryIds = ids;
  }

  /**
   * Reassign to a new Set (same reasoning as `pushMessage`'s D-2 fix, D-4 in
   * the live-timeline design): the same Set object was being mutated in place,
   * so `message-list`'s `.pendingToolCalls` binding never saw a changed
   * reference and never re-rendered — the pending (spinner) state of a tool
   * card was never actually shown, only the state captured at the last
   * `.messages` re-render.
   */
  addPendingCall(id: string) {
    this._pendingToolCalls = new Set(this._pendingToolCalls).add(id);
  }
  removePendingCall(id: string) {
    const next = new Set(this._pendingToolCalls);
    next.delete(id);
    this._pendingToolCalls = next;
  }
  clearPendingCalls() {
    this._pendingToolCalls = new Set();
  }

  /**
   * Append with a new array reference (Lit compares `.messages` by identity).
   * An in-place push would leave `message-list` un-rerendered until the next
   * `history`/`snapshotMessages` call — see D-2 in the live-timeline design.
   */
  pushMessage(msg: unknown) {
    this._messages = [...this._messages, msg];
  }
  /** Create new array reference so Lit detects change. */
  snapshotMessages() {
    this._messages = [...this._messages];
  }
  snapshotMessagesWithAppend(msg: unknown) {
    this._messages = [...this._messages, msg];
  }
}

// ── SessionBridge implementation ────────────────────────────────────────────

export class SessionBridge {
  private composerContext: ComposerContext | undefined;
  private readonly handlers = new Map<BroadcastHandler, true>();
  private readonly ac = new AbortController();

  public readonly state: ReactiveSessionState;

  // Stubs that pi-web-ui may probe
  public streamFn: unknown = undefined;
  public getApiKey: unknown = undefined;
  public convertToLlm: unknown = undefined;
  public steeringMode = "one-at-a-time";
  public followUpMode = "one-at-a-time";

  /** toolCallId → checkpointId. Pushed by host before each `history` message. */
  public toolCheckpointMap: Record<string, string> = {};

  /**
   * Names (without leading `/`) of extension-registered commands, learned from
   * the most recent `cmd_catalog`. Typed invocations of these are routed via
   * exec_command instead of the optimistic-streaming submit path. See CmdEntry.
   */
  private extensionCommands = new Set<string>();

  /** Category of every command of the most recent `cmd_catalog`, by name without the `/`. */
  private commandCategories = new Map<string, string>();

  /**
   * A page of Restricted access: a send with attachments goes through `restrictedRichSubmit` (no
   * image preview, the size limits). Set by the entry before anything is sent.
   */
  public restrictedUploads = false;

  /**
   * `requestRender` asks the view to draw `state.messages` again. A notice this bridge adds on its
   * own (see `addLocalNotice`) is not tied to a message from the host, and the render request of
   * the message pipeline follows only those, so the notice would stay off screen.
   */
  constructor(
    private readonly host: WebViewHost,
    private readonly requestRender?: () => void,
  ) {
    this.state = new ReactiveSessionState((level) => {
      this.send({ kind: "set_thinking", level });
    });
  }

  // ── Subscription ────────────────────────────────────────────────────────

  subscribe(handler: BroadcastHandler): () => void {
    this.handlers.set(handler, true);
    return () => {
      this.handlers.delete(handler);
    };
  }

  // ── User actions ────────────────────────────────────────────────────────

  /**
   * Send what the composer built. True: it went on as a message; false: it was a command this
   * bridge ran (`routeSlash`). "held": nothing was sent and the bridge said why (a send of a
   * Restricted access page over its size limits), so the composer keeps the draft and attachments.
   */
  dispatchComposer(
    context: ComposerContext,
    raw: string,
    attachments: unknown[],
    channel: "prompt" | "steer" | "follow_up",
  ): boolean | "held" {
    this.composerContext = context;
    try {
      const text = /^[ \t\u3000]+\//.test(raw) ? raw.replace(/^[ \t\u3000]+/, "") : raw;
      if (
        channel === "prompt" &&
        attachments.length === 0 &&
        text.startsWith("/") &&
        this.routeSlash(text)
      )
        return false;
      if (channel !== "prompt") {
        this.send({ kind: channel, text });
      } else {
        const message = this.promptMessage(text, attachments);
        if (!message) return "held";
        this.state.setStreaming(true);
        this.state.setError(undefined);
        this.send(message);
      }
      return true;
    } finally {
      this.composerContext = undefined;
    }
  }

  async prompt(input: string | unknown): Promise<void> {
    // Rich message with attachments
    if (
      typeof input === "object" &&
      input !== null &&
      (input as any).role === "user-with-attachments"
    ) {
      const m = input as any;
      const message = this.promptMessage(m.content ?? "", m.attachments ?? []);
      if (!message) return;
      this.state.setStreaming(true);
      this.state.setError(undefined);
      this.send(message);
      return;
    }

    const raw = extractText(input);
    // A leading horizontal space, tab, or U+3000 ideographic space does not
    // change command intent, but it defeats the `startsWith("/")` check
    // below (and the runtime's own copy of it) so the line falls through as
    // a literal prompt instead of being routed. Strip it only when the line
    // is otherwise a slash command, so ordinary prose keeps its leading
    // whitespace untouched.
    const text = /^[ \t\u3000]+\//.test(raw) ? raw.replace(/^[ \t\u3000]+/, "") : raw;
    if (text.startsWith("/") && this.routeSlash(text)) return;

    this.state.setStreaming(true);
    this.state.setError(undefined);
    this.send({ kind: "submit", text });
  }

  /**
   * The message a prompt with `attachments` sends: `submit`, or `submit_rich` (through
   * `restrictedRichSubmit` on a Restricted access page). Undefined when it may not be sent: the
   * reason is added to the timeline as a notice.
   */
  private promptMessage(text: string, attachments: unknown[]): HostBoundMsg | undefined {
    if (!attachments.length) return { kind: "submit", text };
    if (!this.restrictedUploads) return { kind: "submit_rich", text, attachments };
    const prepared = restrictedRichSubmit(text, attachments);
    if (prepared.ok) return prepared.message;
    this.noticeOnce(prepared.reason);
    return undefined;
  }

  abort(): void {
    this.send({ kind: "cancel" });
  }

  steer(msg: unknown): void {
    this.send({ kind: "steer", text: extractText(msg) });
  }

  followUp(msg: unknown): void {
    this.send({ kind: "follow_up", text: extractText(msg) });
  }

  reset(): void {
    this.state.messages = [];
    this.state.setStreaming(false);
    this.state.setStreamingMessage(undefined);
    this.state.clearPendingCalls();
    this.state.setError(undefined);
    this.send({ kind: "new_session" });
  }

  selectModel(): void {
    this.send({ kind: "choose_model" });
  }

  initialize(): void {
    this.send({ kind: "init" });
  }

  waitForIdle(): Promise<void> {
    if (!this.state.isStreaming) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const off = this.subscribe((b) => {
        // run_end is the normal terminal event; run_fault covers an errored run
        // that would otherwise never emit run_end and hang this promise (B1 #6).
        if (b.ev === "run_end" || b.ev === "run_fault") {
          off();
          resolve();
        }
      });
    });
  }

  // ── Incoming event dispatch ─────────────────────────────────────────────

  dispatch(msg: ViewBoundMsg): void {
    switch (msg.kind) {
      // Agent lifecycle
      case "run_start":
        this.state.setStreaming(true);
        this.state.setError(undefined);
        this.broadcast({ ev: "run_start" });
        break;
      case "run_end":
        markdownOverrides.ingest(msg.markdownOverrides, false);
        this.state.setStreaming(false);
        this.state.setStreamingMessage(undefined);
        this.state.clearPendingCalls();
        this.state.snapshotMessages();
        this.broadcast({ ev: "run_end", messages: msg.messages });
        break;
      case "turn_begin":
        this.broadcast({ ev: "turn_begin" });
        break;
      case "turn_done":
        this.broadcast({ ev: "turn_done", message: msg.message, toolResults: msg.toolResults });
        break;

      // Chunk lifecycle
      case "chunk_start":
        markdownOverrides.ingest(msg.markdownOverrides, true);
        this.state.setStreamingMessage(msg.message);
        this.broadcast({ ev: "chunk_start", message: msg.message });
        break;
      case "chunk_delta":
        markdownOverrides.ingest(msg.markdownOverrides, true);
        this.state.setStreamingMessage(msg.message);
        this.broadcast({ ev: "chunk_delta", message: msg.message, delta: msg.delta });
        break;
      case "chunk_end":
        markdownOverrides.ingest(msg.markdownOverrides, false);
        this.state.setStreamingMessage(undefined);
        this.state.pushMessage(msg.message);
        this.broadcast({ ev: "chunk_end", message: msg.message });
        break;

      // Tool lifecycle
      case "tool_begin":
        this.state.addPendingCall(msg.callId);
        this.broadcast({ ev: "tool_begin", callId: msg.callId, tool: msg.tool, args: msg.args });
        break;
      case "tool_delta":
        this.broadcast({
          ev: "tool_delta",
          callId: msg.callId,
          tool: msg.tool,
          args: msg.args,
          partial: msg.partial,
        });
        break;
      case "tool_done":
        this.state.removePendingCall(msg.callId);
        this.broadcast({
          ev: "tool_done",
          callId: msg.callId,
          tool: msg.tool,
          result: msg.result,
          failed: msg.failed,
        });
        break;

      // State pushes
      case "snapshot":
        markdownOverrides.ingest(msg.markdownOverrides, true);
        this.applySnapshot(msg.data);
        break;
      case "history":
        markdownOverrides.ingest(msg.markdownOverrides, false);
        this.state.messages = msg.data;
        if ((msg as any).entryIds) this.state.setEntryIds((msg as any).entryIds);
        break;
      case "tool_checkpoint_map":
        this.toolCheckpointMap = msg.map;
        this.broadcast({ ev: "tool_checkpoint_map" });
        break;
      case "cmd_catalog":
        this.extensionCommands = new Set(
          (msg.commands ?? []).filter((c) => c.isExtension).map((c) => c.label.replace(/^\//, "")),
        );
        this.commandCategories = new Map(
          (msg.commands ?? []).map((c) => [c.label.replace(/^\//, ""), c.category]),
        );
        break;
      case "fault":
        this.state.setError(msg.error);
        this.state.setStreaming(false);
        this.state.setStreamingMessage(undefined);
        this.state.clearPendingCalls();
        // A fault ends the run; emit a terminal broadcast so waitForIdle (and run
        // lifecycle listeners) resolve instead of hanging forever (B1 #6).
        this.broadcast({ ev: "run_fault", error: msg.error });
        break;
      case "notice":
        // Non-terminal: unlike fault, a blocked steer/follow-up command must not
        // touch streaming/error state or broadcast a lifecycle event — the run
        // this notice was raised against is still in progress.
        this.state.snapshotMessagesWithAppend({
          role: "custom",
          customType: "notice",
          display: true,
          content: msg.text,
        });
        break;
      case "files_card":
        // Like a notice: shown until the next `history`, which draws the same item from the entry.
        this.state.snapshotMessagesWithAppend(msg.item);
        break;
      case "session_up":
        break;
      case "system_prompt":
        this.state.systemPrompt = (msg as any).text ?? "";
        break;
    }
  }

  // ── Internal helpers ────────────────────────────────────────────────────

  private applySnapshot(snap: SessionSnapshot): void {
    // Full reset first ("initialize → replay"): any transient field not carried by
    // the snapshot is cleared so nothing bleeds from the previously displayed
    // session. Structural fix for the partial-reset enumeration miss (B1 #6).
    this.state.resetTransient();
    this.state.model = snap.model;
    this.state.availableThinkingLevels = snap.availableThinkingLevels;
    // Use silent setter to avoid re-sending set_thinking to host
    this.state.setThinkingLevelSilent(snap.thinkingLevel);
    this.state.setStreaming(snap.streaming);
    // a:52 — replay the in-flight transient the snapshot carried (present only
    // while streaming) so returning to a streaming tab restores the partial
    // assistant message + pending tool activity instead of blanking until the
    // next chunk. resetTransient() above cleared them, so this is pure replay.
    this.state.setStreamingMessage(snap.streamingMessage);
    for (const id of snap.pendingToolCallIds ?? []) this.state.addPendingCall(id);
    // The state reset above does NOT reach pi-web-ui's StreamingMessageContainer,
    // which holds its own copy of the in-flight message and is only ever cleared
    // by an `agent_end`/`message_end` broadcast. Without this the partial bubble
    // of the session we just switched AWAY from stays rendered on the new tab
    // until its next chunk overwrites it (visible only when the destination tab
    // is also streaming; an idle one hides the container outright). Broadcast
    // after the state writes so the re-render this triggers sees the new session.
    this.broadcast({ ev: "view_reset" });
  }

  /**
   * What a composer body is, for the prefix the composer puts before it. `local` is a line
   * `routeSlash` runs here, and it is decided by the same `slashDecision`; the only second list is
   * `ARGUMENTLESS_COMMANDS`. A line with an argument for a command that takes none is a `message`, as
   * `routeSlash` only answers it with a notice. Attachments keep a bang or local line from being
   * a command: it does not go through `routeSlash` and the host does not read it as one.
   */
  classifyComposerBody(
    body: string,
    hasAttachments: boolean,
  ): "bang" | "local" | "agent" | "message" {
    if (/[\r\n]/.test(body)) return "message";
    // The same test as the host's: whitespace after the mark and a command behind it.
    const line = body.trim();
    const bang = /^(!!?)[ \t\u3000]/.exec(line)?.[1];
    if (bang && line.slice(bang.length).trim()) return hasAttachments ? "message" : "bang";
    if (!body.startsWith("/")) return "message";
    const { cmd, args } = splitSlash(body);
    const decision = this.slashDecision(body);
    if (decision) {
      const ignoresArguments = ARGUMENTLESS_COMMANDS.has(cmd) && args.length > 0;
      return decision.act === "no_arguments" || ignoresArguments || hasAttachments
        ? "message"
        : "local";
    }
    if (cmd.startsWith("skill:")) return "agent";
    const category = this.commandCategories.get(cmd);
    return category === "skill" || category === "prompt" || category === "agent"
      ? "agent"
      : "message";
  }

  /**
   * What `routeSlash` does with a line that starts with `/`, or undefined if it is not a command
   * it runs. The one place that decides it, for the run and for `classifyComposerBody`.
   */
  private slashDecision(text: string): SlashDecision | undefined {
    const { cmd, args } = splitSlash(text);

    if (NOOP_COMMANDS.has(cmd)) return { act: "noop" };

    if (EXEC_COMMANDS.has(cmd)) return { act: "exec" };

    // /name with inline args → exec_command path (host parses arg directly).
    // /name (no args) falls through to SLASH_ROUTES below for the input dialog.
    if (cmd === "name" && args.length > 0) return { act: "exec" };

    // Extension-registered commands (pi.registerCommand, e.g. /handoff, /kanban):
    // route via exec_command so the optimistic streaming state is NOT set. These
    // commands may short-circuit without starting an agent run (no run_end would
    // arrive), which would otherwise leave isStreaming stuck true and block the
    // tab. Busy state, if the command does start a run, is driven by run_start.
    if (this.extensionCommands.has(cmd)) return { act: "exec" };

    if (Object.hasOwn(BASH_USAGE, cmd)) {
      return args.length > 0 ? { act: "exec" } : { act: "notice", text: BASH_USAGE[cmd] as string };
    }

    if (ARG_COMMANDS.has(cmd) && args.length > 0) return { act: "exec" };

    const target = Object.hasOwn(SLASH_ROUTES, cmd) ? SLASH_ROUTES[cmd] : undefined;
    if (!target) return undefined;

    if (target === "compact" && args) return { act: "compact", instructions: args };
    // A silently dropped argument makes the user think it took effect; the pi CLI does not treat
    // the line as this command at all. Say what happened instead of running it.
    if (args.length > 0 && !ARG_COMMANDS.has(cmd)) return { act: "no_arguments", cmd };
    return { act: "route", target };
  }

  private routeSlash(text: string): boolean {
    const decision = this.slashDecision(text);
    if (!decision) return false;
    switch (decision.act) {
      case "noop":
        break;
      case "exec":
        this.send({ kind: "exec_command", label: text } as HostBoundMsg);
        break;
      case "notice":
        this.addLocalNotice(decision.text);
        break;
      case "compact":
        this.send({ kind: "compact", instructions: decision.instructions } as HostBoundMsg);
        break;
      case "no_arguments":
        this.addLocalNotice(
          `/${decision.cmd} takes no arguments, so it was not run. Type /${decision.cmd} on its own.`,
        );
        break;
      case "route":
        this.send({ kind: decision.target } as HostBoundMsg);
        break;
    }
    return true;
  }

  /** Add a notice unless the timeline already ends with it: pressing Enter again adds nothing. */
  noticeOnce(content: string): void {
    const last = this.state.messages.at(-1) as
      | { customType?: string; content?: unknown }
      | undefined;
    if (last?.customType !== "notice" || last.content !== content) this.addLocalNotice(content);
  }

  /**
   * Append a notice that did not come from the host and ask for a render. It is not a `view_reset`:
   * that would reach the streaming container as an `agent_end` and drop a response in progress.
   * The next `history` replaces `state.messages`, so the notice is gone after it, as for `notice`.
   */
  private addLocalNotice(content: string): void {
    this.state.snapshotMessagesWithAppend({
      role: "custom",
      customType: "notice",
      display: true,
      content,
    });
    this.requestRender?.();
  }

  private broadcast(b: AgentBroadcast): void {
    const type = EV_TO_AGENT_EVENT_TYPE[b.ev];
    const payload: AgentBroadcast = type ? { ...b, type } : b;
    for (const [handler] of this.handlers) {
      invokeBroadcastHandler(handler, payload, this.ac.signal, (e) =>
        console.error("[agent-proxy] broadcast handler failed:", e),
      );
    }
  }

  private send(msg: HostBoundMsg): void {
    this.host.postMessage(
      this.composerContext && isComposerAction(msg)
        ? { kind: "composer_dispatch", context: this.composerContext, action: msg }
        : msg,
    );
  }
}
