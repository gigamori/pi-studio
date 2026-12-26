/**
 * The state of a loaded session that a dot marks: on the sidebar's tab strip (`tabs.statuses`,
 * `session_statuses`), on the rows of VS Code's open tabs on the browser's start page
 * (`StartRow.status`) and on the rows of VS Code's session dashboard
 * (`SessionDashboardEntry.status`, `session_status`). Shared by the host and the webviews, so it
 * uses neither the DOM nor node.
 *
 * - `permission`, `question`, `auth`: the session waits for the user, whether a face shows what it
 *   waits in or it is held. The three are what pi calls a blocked kind (`blockedKind` of a
 *   dialog, `blocked.kind` of `custom()`): `permission` for a confirm unless the extension says
 *   otherwise, `question` for a select, an input, an editor and an `ask_user` form, `auth` for what
 *   waits for a sign-in or a key. See {@link BlockedKind}.
 * - `running`: a run is in progress, or a host prompt has not settled.
 * - `waiting`: local:usage-limit-resume will resume the session by itself (a wait that is not
 *   overdue, or its resume being sent).
 * - `error`: the session's last run ended on an error of the model's provider.
 *
 * The host works it out per session in one place (`ChatCore.sessionStatus`) with
 * {@link sessionStatusOf}.
 */
export type SessionStatus = BlockedKind | "running" | "waiting" | "error";

/** What a session waits for the user for. The values of pi's `blockedKind` and `blocked.kind`. */
export type BlockedKind = "permission" | "question" | "auth";

/**
 * The blocked kinds, most urgent first. A session that waits in more than one kind shows the first
 * one it has: a permission holds a tool call that nothing moves on from, and an authentication
 * holds a login, while a question is the common case.
 */
export const BLOCKED_KINDS_BY_URGENCY: readonly BlockedKind[] = ["permission", "auth", "question"];

/** How many things wait of each kind; a kind that is absent has none. */
export type BlockedKindCounts = Readonly<Partial<Record<BlockedKind, number>>>;

/** `value` if it is one of the three blocked kinds, else undefined (pi's own check is a type). */
export function toBlockedKind(value: unknown): BlockedKind | undefined {
  return BLOCKED_KINDS_BY_URGENCY.find((kind) => kind === value);
}

/** The most urgent of `kinds` ({@link BLOCKED_KINDS_BY_URGENCY}), or undefined when empty. */
export function mostUrgentBlockedKind(kinds: Iterable<BlockedKind>): BlockedKind | undefined {
  const present = new Set(kinds);
  return BLOCKED_KINDS_BY_URGENCY.find((kind) => present.has(kind));
}

/** Whether `status` is one of the three waiting-for-the-user states. */
export function isBlockedStatus(status: SessionStatus | undefined): status is BlockedKind {
  return toBlockedKind(status) !== undefined;
}

/**
 * What follows "waiting" for each blocked kind, in the dot's label ("Waiting for your answer") and
 * in the sentences that name a waiting tab (`"x" is waiting for your answer`).
 */
export const BLOCKED_WAIT_PHRASE: Readonly<Record<BlockedKind, string>> = {
  permission: "for your permission",
  question: "for your answer",
  auth: "for authentication",
};

/** The four facts a session's {@link SessionStatus} is worked out from. */
export interface SessionStatusInputs {
  /** What the session waits for the user for, or undefined when it waits for nothing. */
  readonly blocked: BlockedKind | undefined;
  readonly busy: boolean;
  readonly resumeScheduled: boolean;
  readonly errored: boolean;
}

/**
 * The one dot a session gets: the blocked kind it waits in > `running` > `waiting` > `error`, or
 * none. A question is asked during a run, so it wins over `running`; `waiting` and `error` show
 * only while nothing runs, and a wait wins over the error it waits to resume from. The choice
 * between blocked kinds is made before ({@link mostUrgentBlockedKind}).
 */
export function sessionStatusOf(i: SessionStatusInputs): SessionStatus | undefined {
  if (i.blocked) return i.blocked;
  if (i.busy) return "running";
  if (i.resumeScheduled) return "waiting";
  if (i.errored) return "error";
  return undefined;
}

const BLOCKED_COLOR = "oklch(0.75 0.15 60)";

/**
 * How each {@link SessionStatus} is drawn: the dot's color, and the text its `title` and
 * `aria-label` both give. The dot is a `●` with `role="img"`. The colors are values, not theme
 * variables: the browser's pages have no VS Code theme. `running` is the green of the webview's
 * "● Processing..." indicator.
 */
export const SESSION_STATUS_DOT: Readonly<
  Record<SessionStatus, { readonly color: string; readonly label: string }>
> = {
  // The three blocked kinds share one color: orange means it is the user's turn.
  permission: { color: BLOCKED_COLOR, label: `Waiting ${BLOCKED_WAIT_PHRASE.permission}` },
  question: { color: BLOCKED_COLOR, label: `Waiting ${BLOCKED_WAIT_PHRASE.question}` },
  auth: { color: BLOCKED_COLOR, label: `Waiting ${BLOCKED_WAIT_PHRASE.auth}` },
  running: { color: "oklch(0.75 0.15 145)", label: "Running" },
  waiting: { color: "oklch(0.65 0 0)", label: "Waiting to resume automatically" },
  error: { color: "oklch(0.65 0.2 25)", label: "Stopped with an error" },
};
