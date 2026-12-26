import type { ComposerContext, ComposerSnapshot, ProjectResolution } from "./protocol.ts";
import {
  buildPrefixString,
  joinPrefixBody,
  mergeInjectedText,
  splitPrefixBody,
} from "./composer-prefix.ts";

/** What the text after the prefix is, as `SessionBridge.classifyComposerBody` decides it. */
export type ComposerBodyClass = "bang" | "local" | "agent" | "message";

export interface ComposerGates {
  taskflow: boolean;
  roleMode: boolean;
  projects: readonly string[];
  modes: readonly string[];
  /** Without it every body is a `message`. */
  classify?: (body: string, hasAttachments: boolean) => ComposerBodyClass;
}

type PrefixKey = "pj" | "mode";

/** The last `pj:`/`mode:` token of a text, when nothing follows it. */
const TRAILING_TOKEN = /(?:^|\s)(pj|mode):(\S+)$/;

/** A line the host reads as a command: a slash command or the bang notation (`! ls`, `!! ls`). */
const COMMAND_LEAD = /^\s*(?:\/|!!?[ \t\u3000])/;

/** Skills taskflow's input handler converts with a leading pj:. Same list as SKILLS in skill-invocation.ts. */
const PROJECT_SKILL = /^\/(?:skill:)?(?:progress|pj-rules)(?=\s|$)/;

interface Draft {
  raw: string;
  stableRaw: string;
  attachments: unknown[];
  project: string | undefined;
  mode: string;
  manualProject?: string;
  manualMode?: string;
  /** Keys whose prefix the user deleted. The selection stays; `render` just does not show them. */
  removed: Set<PrefixKey>;
  resolution: ProjectResolution;
  revision: number;
  composing: boolean;
}

export interface ComposerSend {
  context: ComposerContext;
  channel: "prompt" | "steer" | "follow_up";
  generation: number;
  revision: number;
  text: string;
  attachments: unknown[];
}

export class ComposerState {
  private readonly drafts = new Map<string, Draft>();
  private readonly transfers = new Set<number>();
  private pending: { to: string; revision: number } | undefined;
  private bindingRevision = 0;
  private syncing = false;
  private generation = 0;
  private request = 0;
  private sending: ComposerSend | undefined;
  private readonly sent = new Map<string, ComposerSend>();
  sessionId = "";

  get current(): Draft {
    return this.draft(this.sessionId);
  }

  get transitioning(): boolean {
    return this.pending !== undefined || this.syncing;
  }

  get bindingGeneration(): number {
    return this.generation;
  }

  /** The input starts with a prefix whose quote is not closed, which holds all of it back. */
  get heldByOpenQuote(): boolean {
    const draft = this.current;
    return (
      !draft.composing && /^(pj|mode|role):"[^"]*$/.test(splitPrefixBody(draft.raw).body.trim())
    );
  }

  get needsResync(): boolean {
    return this.syncing;
  }

  acceptsSnapshot(sessionId: string, snapshot?: ComposerSnapshot): boolean {
    return (
      (!snapshot ||
        snapshot.bindingRevision >= Math.max(this.bindingRevision, this.pending?.revision ?? 0)) &&
      (!this.pending || this.pending.to === sessionId)
    );
  }

  project(): string {
    return this.current.project ?? this.current.resolution.resolvedProject ?? "";
  }

  transition(from: string, to: string, revision: number): boolean {
    if (revision <= Math.max(this.bindingRevision, this.pending?.revision ?? 0)) return false;
    if (from !== this.sessionId && from !== this.pending?.to) {
      this.syncing = true;
      this.pending = undefined;
      this.generation++;
      this.sending = undefined;
      return false;
    }
    this.pending = { to, revision };
    this.generation++;
    this.sending = undefined;
    return true;
  }

  bind(sessionId: string, snapshot?: ComposerSnapshot): boolean {
    const revision = snapshot?.bindingRevision ?? 0;
    if (snapshot && revision < Math.max(this.bindingRevision, this.pending?.revision ?? 0))
      return false;
    if (this.pending && this.pending.to !== sessionId) return false;
    if (snapshot?.transferFrom && snapshot.transferRevision !== undefined) {
      this.transfer(snapshot.transferFrom, sessionId, snapshot.transferRevision);
    }
    if (!this.sessionId && sessionId) this.adoptUnbound(sessionId);
    if (sessionId !== this.sessionId || revision !== this.bindingRevision) {
      this.generation++;
      this.sending = undefined;
    }
    this.sessionId = sessionId;
    this.bindingRevision = revision;
    this.pending = undefined;
    this.syncing = false;
    this.draft(sessionId);
    if (snapshot) this.resolve(snapshot.project);
    return true;
  }

  transfer(from: string, to: string, revision: number): void {
    if (this.transfers.has(revision)) return;
    const source = this.drafts.get(from);
    const target = this.drafts.get(to);
    if (source && (!target || target.revision === 0)) {
      this.drafts.set(to, {
        ...source,
        attachments: [...source.attachments],
        removed: new Set(source.removed),
        resolution: this.emptyResolution(to),
      });
    }
    this.transfers.add(revision);
  }

  /** The webview can take input before the host names a session; that input is the first session's. */
  private adoptUnbound(sessionId: string): void {
    const source = this.drafts.get(this.sessionId);
    const target = this.drafts.get(sessionId);
    if (!source || source.revision === 0 || (target && target.revision !== 0)) return;
    this.drafts.set(sessionId, { ...source, resolution: this.emptyResolution(sessionId) });
    this.drafts.delete(this.sessionId);
  }

  resolve(resolution: ProjectResolution): boolean {
    const draft = this.draft(resolution.sessionId);
    if (resolution.revision < draft.resolution.revision) return false;
    draft.resolution = resolution;
    return resolution.sessionId === this.sessionId;
  }

  capture(
    raw: string,
    attachments: unknown[],
    user: boolean,
    gates: ComposerGates,
    composing = false,
  ): void {
    const draft = this.current;
    if (user && !composing && !this.incomplete(raw)) this.sync(draft, raw, gates);
    if (
      draft.raw !== raw ||
      draft.attachments.length !== attachments.length ||
      draft.attachments.some((a, i) => a !== attachments[i])
    ) {
      draft.revision++;
    }
    draft.raw = raw;
    if (!composing && !this.incomplete(raw)) draft.stableRaw = raw;
    draft.attachments = [...attachments];
    draft.composing = composing;
  }

  chooseProject(project: string): void {
    const draft = this.current;
    this.reread(draft, "pj");
    draft.project = project === "(none)" || project === "none" ? "" : project;
    draft.manualProject = undefined;
    draft.removed.delete("pj");
    draft.revision++;
  }

  chooseMode(mode: string): void {
    const draft = this.current;
    this.reread(draft, "mode");
    draft.mode = mode;
    draft.manualMode = undefined;
    draft.removed.delete("mode");
    draft.revision++;
  }

  render(gates: ComposerGates): string {
    const draft = this.current;
    if (draft.composing || this.incomplete(draft.raw) || COMMAND_LEAD.test(draft.raw))
      return draft.raw;
    const rendered = this.compose(draft, gates, false);
    if (rendered !== draft.raw) draft.revision++;
    draft.raw = rendered;
    draft.stableRaw = rendered;
    return draft.raw;
  }

  inject(text: string, replaceBody: boolean, gates: ComposerGates): string {
    if (!replaceBody) this.replaceHalfWritten(gates);
    const draft = this.current;
    const base = replaceBody
      ? buildPrefixString(
          gates.taskflow ? this.projectPrefix(draft) : "",
          gates.roleMode ? draft.mode : "",
        )
      : draft.raw;
    const { prefixes, body, gap } = mergeInjectedText(base, text, replaceBody);
    const added = splitPrefixBody(text).prefixes;
    const pj = added.get("pj");
    const mode = added.get("mode");
    if (pj !== undefined && gates.taskflow) {
      if (pj === "none" || gates.projects.includes(pj)) this.chooseProject(pj);
      else draft.manualProject = pj;
      draft.removed.delete("pj");
    }
    if (mode !== undefined && gates.roleMode) {
      if (gates.modes.includes(mode)) this.chooseMode(mode);
      else draft.manualMode = mode;
      draft.removed.delete("mode");
    }
    draft.raw = joinPrefixBody(
      buildPrefixString(prefixes.get("pj") ?? "", prefixes.get("mode") ?? "", prefixes.get("role")),
      gap,
      body,
    );
    draft.stableRaw = draft.raw;
    if (replaceBody) {
      draft.attachments = [];
      draft.removed.clear();
    }
    draft.revision++;
    return draft.raw;
  }

  /**
   * A text that goes behind a half-written `pj:`/`mode:` token would absorb the token as typed
   * while the selection says another value. Replace it from the selection first, as a selector
   * change does. A token before a half-written role is complete, so it is followed instead.
   */
  replaceHalfWritten(gates: ComposerGates): void {
    const draft = this.current;
    if (draft.composing || !this.halfWritten(draft.raw)) return;
    const last = TRAILING_TOKEN.exec(draft.raw);
    if (!last) {
      this.sync(draft, draft.raw, gates);
      draft.stableRaw = draft.raw;
      return;
    }
    if (last[1] === "pj") draft.manualProject = undefined;
    else draft.manualMode = undefined;
    draft.raw = this.compose(draft, gates, false);
    draft.stableRaw = draft.raw;
    draft.revision++;
  }

  /**
   * Build what the draft sends on `channel`, or nothing. It reads a half-written prefix token as
   * complete, but only in a copy: the draft takes that reading, and `revision` does not move, only
   * when a send comes out of it.
   */
  begin(gates: ComposerGates, channel: "prompt" | "steer" | "follow_up"): ComposerSend | undefined {
    const draft = this.current;
    if (
      !this.sessionId ||
      !this.bindingRevision ||
      this.transitioning ||
      this.sending ||
      draft.composing
    )
      return undefined;
    // A steer or follow-up cannot carry attachments: they stay in the draft for a later prompt.
    const attachments = channel === "prompt" ? [...draft.attachments] : [];
    const view: Draft = { ...draft, removed: new Set(draft.removed) };
    if (this.halfWritten(draft.raw)) this.sync(view, draft.raw, gates);
    this.adopt(view, "pj", gates);
    this.adopt(view, "mode", gates);
    const text = this.assemble(view, gates, channel, attachments);
    if (text === undefined) return undefined;
    draft.project = view.project;
    draft.mode = view.mode;
    draft.manualProject = view.manualProject;
    draft.manualMode = view.manualMode;
    draft.removed = view.removed;
    const transaction: ComposerSend = {
      context: {
        sessionId: this.sessionId,
        bindingRevision: this.bindingRevision,
        requestId: `${this.bindingRevision}:${++this.request}:${channel}`,
      },
      channel,
      generation: this.generation,
      revision: draft.revision,
      text,
      attachments,
    };
    this.sending = transaction;
    return transaction;
  }

  valid(transaction: ComposerSend): boolean {
    return (
      this.sending === transaction &&
      transaction.context.sessionId === this.sessionId &&
      transaction.context.bindingRevision === this.bindingRevision &&
      transaction.generation === this.generation &&
      transaction.revision === this.current.revision &&
      !this.pending
    );
  }

  /**
   * `dispatched` is whether the line went on as a message. The mode is consumed only by a prompt
   * whose text carries a `mode:` token: a steer or follow-up does not start a turn, and a text
   * without the token never applied the mode.
   */
  finish(transaction: ComposerSend, dispatched: boolean, gates: ComposerGates): string | undefined {
    if (!this.valid(transaction)) {
      if (this.sending === transaction) this.sending = undefined;
      return undefined;
    }
    const draft = this.current;
    this.sent.set(this.sessionId, transaction);
    draft.raw = "";
    if (transaction.channel === "prompt") draft.attachments = [];
    draft.manualProject = undefined;
    draft.manualMode = undefined;
    draft.removed.clear();
    if (
      dispatched &&
      transaction.channel === "prompt" &&
      splitPrefixBody(transaction.text).prefixes.has("mode")
    )
      draft.mode = "";
    draft.revision++;
    this.sending = undefined;
    return this.render(gates);
  }

  cancel(transaction: ComposerSend): void {
    if (this.sending === transaction) this.sending = undefined;
  }

  retry(sessionId: string, requestId: string): ComposerSend | undefined {
    const transaction = this.sent.get(sessionId);
    return transaction?.context.requestId === requestId ? transaction : undefined;
  }

  prune(live: readonly string[]): void {
    const keep = new Set([...live, this.sessionId, this.pending?.to]);
    for (const id of this.drafts.keys()) {
      if (!keep.has(id)) {
        this.drafts.delete(id);
        this.sent.delete(id);
      }
    }
  }

  /**
   * Follow the prefix tokens the user typed. A token with a value selects that value; deleting a
   * token only drops what was typed by hand and keeps the selection. A token that only got shorter
   * is on its way to being deleted, so it does not move the selection either: a send takes it
   * (`adopt`).
   */
  private sync(draft: Draft, raw: string, gates: ComposerGates): void {
    const previous = splitPrefixBody(draft.stableRaw).prefixes;
    const next = splitPrefixBody(raw).prefixes;
    for (const key of ["pj", "mode"] as const) {
      const value = next.get(key);
      if (value === previous.get(key)) continue;
      if (value === undefined) {
        draft.removed.add(key);
        if (key === "pj") draft.manualProject = undefined;
        else draft.manualMode = undefined;
        continue;
      }
      draft.removed.delete(key);
      if (key === "pj") draft.manualProject = value;
      else draft.manualMode = value;
      const was = previous.get(key);
      if (was === undefined || !was.startsWith(value)) this.adopt(draft, key, gates);
    }
  }

  /** Select the value typed for `key` when it is none or names a listed project or mode. */
  private adopt(draft: Draft, key: PrefixKey, gates: ComposerGates): void {
    if (key === "pj") {
      const value = draft.manualProject;
      if (value === "none") draft.project = "";
      else if (value !== undefined && gates.projects.includes(value)) draft.project = value;
    } else {
      const value = draft.manualMode;
      if (value !== undefined && gates.modes.includes(value)) draft.mode = value;
    }
  }

  /**
   * The draft with its prefix rebuilt from the selection. Role is the only key kept from the text.
   * `withRemoved` also writes the keys the user deleted, as a send does.
   */
  private compose(draft: Draft, gates: ComposerGates, withRemoved: boolean): string {
    const { prefixes, body, gap } = splitPrefixBody(draft.raw);
    const project =
      draft.manualProject ??
      (gates.taskflow && (withRemoved || !draft.removed.has("pj"))
        ? this.projectPrefix(draft)
        : "");
    const mode =
      draft.manualMode ??
      (gates.roleMode && (withRemoved || !draft.removed.has("mode")) ? draft.mode : "");
    return joinPrefixBody(buildPrefixString(project, mode, prefixes.get("role")), gap, body);
  }

  /** The send text of `draft` on `channel` (section 3.2 to 3.4 of the design), or undefined. */
  private assemble(
    draft: Draft,
    gates: ComposerGates,
    channel: "prompt" | "steer" | "follow_up",
    attachments: unknown[],
  ): string | undefined {
    const raw = draft.raw;
    const { prefixes, body } = splitPrefixBody(raw);
    const prompt = channel === "prompt";
    if (!body.trim() && attachments.length === 0) {
      return prompt && this.differs(draft) ? this.compose(draft, gates, true) : undefined;
    }
    // An unfinished token such as `mode:` is not a message the user finished: `render` leaves it
    // alone and nothing is sent, so the input keeps it.
    if (!this.halfWritten(raw) && this.incomplete(raw)) return undefined;
    if (prompt) {
      const selected = this.withSelectedProject(draft, gates, prefixes, body, attachments);
      if (selected !== undefined) return selected;
    }
    if (prefixes.size === 0) {
      // A steer is not completed, and a line that starts as a command goes to the host as typed.
      if (!prompt || COMMAND_LEAD.test(raw)) return raw;
    } else {
      const kind = gates.classify?.(body, attachments.length > 0) ?? "message";
      if (kind === "bang" || kind === "local") return body;
      if (kind === "agent" && this.carried(draft, gates, prefixes)) return body;
      if (!prompt) return raw;
    }
    if (gates.taskflow && draft.project === undefined && draft.resolution.stateStatus === "loading")
      return undefined;
    return this.compose(draft, gates, true);
  }

  /**
   * Whether a send with no body is worth making: the project is chosen (selector or typed) and
   * differs from the confirmed one, or a mode was typed. Unknown confirmed counts as different.
   */
  private differs(draft: Draft): boolean {
    if (draft.manualMode !== undefined) return true;
    const explicit = draft.manualProject ?? draft.project;
    if (explicit === undefined) return false;
    const value = explicit === "none" ? "" : explicit;
    return value !== this.confirmed(draft);
  }

  /** The project the host confirmed, `""` for none, or undefined while it is not known. */
  private confirmed(draft: Draft): string | undefined {
    const { stateStatus, resolvedProject } = draft.resolution;
    return stateStatus === "known" || stateStatus === "missing"
      ? (resolvedProject ?? "")
      : undefined;
  }

  /**
   * A skill the prefix may be dropped from: the selection already carries everything the prefix
   * says. A skill's expansion leaves the window the project is read from, so a project cannot go
   * that way, and a role is not part of the selection.
   */
  private carried(draft: Draft, gates: ComposerGates, prefixes: Map<string, string>): boolean {
    if (prefixes.has("role")) return false;
    const project = prefixes.get("pj");
    if (project !== undefined) {
      const confirmed = this.confirmed(draft);
      if (confirmed === undefined || (project === "none" ? "" : project) !== confirmed)
        return false;
    }
    const mode = prefixes.get("mode");
    return mode === undefined || gates.modes.includes(mode);
  }

  /**
   * `pj:<selection> <command>` for a `/progress` or `/pj-rules` line the host would take as typed,
   * when the selected project differs from the confirmed one (section 9 of the design).
   */
  private withSelectedProject(
    draft: Draft,
    gates: ComposerGates,
    prefixes: Map<string, string>,
    body: string,
    attachments: unknown[],
  ): string | undefined {
    if (!gates.taskflow || attachments.length > 0) return undefined;
    if (prefixes.has("pj") || !this.carried(draft, gates, prefixes)) return undefined;
    const command = body.trimStart();
    if (/[\r\n]/.test(command)) return undefined;
    if (!PROJECT_SKILL.test(command) || /(?<!\S)pj:/.test(command)) return undefined;
    const project = draft.project;
    if (project === undefined || /\s/.test(project) || project === this.confirmed(draft))
      return undefined;
    const kind = gates.classify?.(command, false);
    return kind === "local" || kind === "bang" ? undefined : `pj:${project || "none"} ${command}`;
  }

  /** Read a half-written token as complete so that a selector can replace it. */
  private reread(draft: Draft, key: PrefixKey): void {
    if (!this.halfWritten(draft.raw)) return;
    const last = TRAILING_TOKEN.exec(draft.raw);
    if (last && last[1] !== key) {
      if (last[1] === "pj") draft.manualProject = undefined;
      else draft.manualMode = undefined;
    }
    draft.raw += " ";
  }

  private projectPrefix(draft: Draft): string {
    if (draft.project !== undefined) return draft.project || "none";
    return (
      draft.resolution.resolvedProject ?? (draft.resolution.stateStatus === "error" ? "none" : "")
    );
  }

  /** A prefix and then nothing, with no space after the last token: it may still be growing. */
  private halfWritten(raw: string): boolean {
    const { prefixes, body } = splitPrefixBody(raw);
    return prefixes.size > 0 && body === "" && /\S$/.test(raw);
  }

  private incomplete(raw: string): boolean {
    return (
      /^(pj|mode|role):(?:"[^"]*)?$/.test(splitPrefixBody(raw).body.trim()) || this.halfWritten(raw)
    );
  }

  private emptyResolution(sessionId: string): ProjectResolution {
    return { sessionId, resolvedProject: null, stateStatus: "loading", revision: 0 };
  }

  private draft(sessionId: string): Draft {
    let draft = this.drafts.get(sessionId);
    if (!draft) {
      draft = {
        raw: "",
        stableRaw: "",
        attachments: [],
        project: undefined,
        mode: "",
        removed: new Set(),
        resolution: this.emptyResolution(sessionId),
        revision: 0,
        composing: false,
      };
      this.drafts.set(sessionId, draft);
    }
    return draft;
  }
}
