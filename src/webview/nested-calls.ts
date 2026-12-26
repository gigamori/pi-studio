/**
 * Rows for the calls a tool makes through `ctx.executeTool()` (a codemode script
 * calling `read`, `mcp__*`, ...), drawn under the card of the tool that made them.
 *
 * A nested call is never an assistant-message tool call, so pi-web-ui builds no
 * `tool-message` for it. The host tags its tool events with `parentToolCallId`;
 * this module keeps them in a store and draws them as a block right after the
 * parent's `tool-message`, the way the diff buttons are drawn (webview-entry.ts).
 *
 * - Keyed by the call's own id (`<parent>/<n>`), never by its arguments: two
 *   nested calls with equal arguments, or one equal to a model-issued call, stay
 *   apart (renderers.ts keeps the args-keyed lookup for model-issued calls only).
 * - Keyed by owner session as well, so the same ids in two sessions do not mix.
 * - Live events first, the saved record second. Nested calls are not in the transcript,
 *   but the parent's tool result message keeps a bounded record of them
 *   (`nestedCalls`: id, tool, arguments unless large, status; no results). A card that
 *   has such a result seeds the store from it once, so a resumed session or a reloaded
 *   WebView shows the rows again. A call the live events already gave keeps its live
 *   arguments. A restored row has no "Show diff": the host pairs only model-issued calls
 *   with checkpoints when it rebuilds the map from history.
 * - A codemode call also keeps `details.calls` of its result, the rows codemode itself reports:
 *   a call it is still waiting to start (`<parent>/?`), a call whose wait failed, and the
 *   `models.*` calls, which never reach `ctx.executeTool`. Those rows sit in a table of their own
 *   per parent, replaced by every partial result and by the final one, never mixed into `calls`
 *   (so the cap and `evictOldest` leave them alone). The rows of a parent are worked out from the
 *   table and the live rows each time they are asked for, so the order the two arrive in does
 *   not matter: a table row and the live row of the same call are shown once.
 * - The block lives in pi-web-ui's light DOM. It is lost with the element that
 *   holds it, so `injectNestedCalls` rebuilds it from the store on every pass, and
 *   changes nothing when the rows are already right (it runs from a
 *   MutationObserver).
 */

import { isMutatingToolName } from "./mutating-tools.ts";

/** Most nested calls kept per owner session. Older ones are dropped and counted. */
export const MAX_NESTED_ROWS = 300;

export type NestedStatus = "running" | "done" | "error" | "ended";

export interface NestedToolMsg {
  kind: "tool_begin" | "tool_done";
  callId: string;
  parentToolCallId: string;
  tool: string;
  args?: unknown;
  failed?: boolean;
}

export interface NestedRow {
  id: string;
  depth: number;
  tool: string;
  args: unknown;
  status: NestedStatus;
  /** Why the call failed, when the saved or reported record says. */
  error?: string;
  /** Cost in USD of a `models.*` call that reported usage. */
  cost?: number;
}

interface NestedCall {
  id: string;
  parentId: string;
  tool: string;
  args: unknown;
  status: NestedStatus;
  error?: string;
}

const CODEMODE_TOOL = "codemode";

type DetailStatus = "running" | "ok" | "error" | "cancelled";

/** `pending`: `<parent>/?`. `resolved`: `<parent>/<n>`. `model`: `<parent>/<name>/<n>`. */
type DetailKind = "pending" | "resolved" | "model";

/** One well-formed entry of a codemode result's `details.calls`. */
interface DetailRow {
  id: string;
  kind: DetailKind;
  name: string;
  args: string;
  status: DetailStatus;
  error?: string;
  cost?: number;
}

interface DetailTable {
  rows: DetailRow[];
  /** Rows dropped from the front, over the table's limit or the owner's. */
  dropped: number;
  /** Ids of the dropped rows of the `<parent>/<n>` shape: a live row of such a call is not shown. */
  gone: Set<string>;
  /** Taken from the call's final result: a partial result no longer replaces it. */
  final: boolean;
  /** Order of the last change among the owner's tables; the least recent loses rows first. */
  touched: number;
}

interface OwnerStore {
  calls: Map<string, NestedCall>;
  children: Map<string, string[]>;
  dropped: Map<string, number>;
  /** Of `dropped`, how many are the dropped calls themselves (not the calls below them), by caller. */
  droppedDirect: Map<string, number>;
  /** Model-issued calls whose saved record has been taken into the store. */
  restored: Set<string>;
  /** Latest `details.calls` of each codemode call, by the call's id. Not part of `calls`. */
  details: Map<string, DetailTable>;
}

let touchClock = 0;

const stores = new Map<string, OwnerStore>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Run `listener` after every change to the store. Returns the unsubscribe function. */
export function onNestedCallsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storeOf(owner: string): OwnerStore {
  let store = stores.get(owner);
  if (!store) {
    store = {
      calls: new Map(),
      children: new Map(),
      dropped: new Map(),
      droppedDirect: new Map(),
      restored: new Set(),
      details: new Map(),
    };
    stores.set(owner, store);
  }
  return store;
}

/**
 * Drop the oldest call with every call below it: rows are reached through their callers,
 * so a call left behind its dropped caller could never be shown. All of them, and the
 * calls that were dropped from below them earlier, are counted under the oldest call's caller.
 */
function evictOldest(store: OwnerStore): void {
  const oldest = store.calls.values().next().value as NestedCall | undefined;
  if (!oldest) return;
  const siblings = store.children.get(oldest.parentId);
  if (siblings) {
    const at = siblings.indexOf(oldest.id);
    if (at >= 0) siblings.splice(at, 1);
  }
  let gone = 0;
  const pending = [oldest];
  for (let call = pending.pop(); call; call = pending.pop()) {
    store.calls.delete(call.id);
    gone += 1 + (store.dropped.get(call.id) ?? 0);
    store.dropped.delete(call.id);
    store.droppedDirect.delete(call.id);
    for (const childId of store.children.get(call.id) ?? []) {
      const child = store.calls.get(childId);
      if (child) pending.push(child);
    }
    store.children.delete(call.id);
  }
  store.dropped.set(oldest.parentId, (store.dropped.get(oldest.parentId) ?? 0) + gone);
  store.droppedDirect.set(oldest.parentId, (store.droppedDirect.get(oldest.parentId) ?? 0) + 1);
}

/** Descendants of `callerId`, depth first, in the order the calls began. */
function descendants(store: OwnerStore, callerId: string, depth = 1): Array<[NestedCall, number]> {
  const out: Array<[NestedCall, number]> = [];
  for (const id of store.children.get(callerId) ?? []) {
    const call = store.calls.get(id);
    if (!call) continue;
    out.push([call, depth]);
    out.push(...descendants(store, id, depth + 1));
  }
  return out;
}

function addCall(store: OwnerStore, call: NestedCall): void {
  store.calls.set(call.id, call);
  const siblings = store.children.get(call.parentId) ?? [];
  siblings.push(call.id);
  store.children.set(call.parentId, siblings);
  if (store.calls.size > MAX_NESTED_ROWS) evictOldest(store);
}

/** Take a nested call's `tool_begin` / `tool_done` into the store. */
export function recordNestedToolEvent(owner: string, msg: NestedToolMsg): void {
  const store = storeOf(owner);
  let call = store.calls.get(msg.callId);
  if (!call) {
    call = {
      id: msg.callId,
      parentId: msg.parentToolCallId,
      tool: msg.tool,
      args: msg.args,
      status: "running",
    };
    addCall(store, call);
  } else if (msg.kind === "tool_begin") {
    call.tool = msg.tool;
    call.args = msg.args;
    call.status = "running";
  }
  if (msg.kind === "tool_done") {
    call.status = msg.failed ? "error" : "done";
    for (const [child] of descendants(store, call.id)) {
      if (child.status === "running") child.status = "ended";
    }
  }
  notify();
}

const DETAIL_STATUSES: ReadonlySet<string> = new Set("running ok error cancelled".split(" "));

const DETAIL_TO_NESTED: Record<DetailStatus, NestedStatus> = {
  running: "running",
  ok: "done",
  error: "error",
  cancelled: "ended",
};

const isDigits = (text: string): boolean => /^\d+$/.test(text);

/** Which of codemode's three id shapes `id` has below `parentId`; undefined for any other. */
function detailKind(parentId: string, id: string): DetailKind | undefined {
  if (!id.startsWith(`${parentId}/`)) return undefined;
  const rest = id.slice(parentId.length + 1);
  if (rest === "?") return "pending";
  if (isDigits(rest)) return "resolved";
  const cut = rest.lastIndexOf("/");
  if (cut <= 0 || !isDigits(rest.slice(cut + 1))) return undefined;
  return isDigits(rest.slice(0, cut)) ? undefined : "model";
}

function parseDetailRows(parentId: string, calls: unknown[]): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const entry of calls) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.name !== "string") continue;
    if (typeof record.args !== "string") continue;
    if (typeof record.status !== "string" || !DETAIL_STATUSES.has(record.status)) continue;
    const kind = detailKind(parentId, record.id);
    if (kind === undefined) continue;
    const row: DetailRow = {
      id: record.id,
      kind,
      name: record.name,
      args: record.args,
      status: record.status as DetailStatus,
    };
    if (typeof record.error === "string" && record.error !== "") row.error = record.error;
    if (typeof record.cost === "number" && Number.isFinite(record.cost)) row.cost = record.cost;
    rows.push(row);
  }
  return rows;
}

/** Keep the owner's table rows within `MAX_NESTED_ROWS`: the least recently changed table loses its oldest rows first. */
function evictDetailRows(store: OwnerStore): void {
  let total = 0;
  for (const table of store.details.values()) total += table.rows.length;
  while (total > MAX_NESTED_ROWS) {
    let stalest: DetailTable | undefined;
    for (const table of store.details.values()) {
      if (table.rows.length > 0 && (!stalest || table.touched < stalest.touched)) stalest = table;
    }
    if (!stalest) return;
    const cut = Math.min(total - MAX_NESTED_ROWS, stalest.rows.length);
    for (const row of stalest.rows.splice(0, cut)) {
      if (row.kind === "resolved") stalest.gone.add(row.id);
    }
    stalest.dropped += cut;
    total -= cut;
  }
}

/** Put the rows of `calls` in the table of `parentId`. False when `calls` is no array or a final table stands. */
function setDetails(owner: string, parentId: string, calls: unknown, final: boolean): boolean {
  if (!Array.isArray(calls)) return false;
  const store = storeOf(owner);
  if (store.details.get(parentId)?.final && !final) return false;
  const rows = parseDetailRows(parentId, calls);
  const dropped = Math.max(0, rows.length - MAX_NESTED_ROWS);
  const gone = new Set<string>();
  for (const row of rows.slice(0, dropped)) if (row.kind === "resolved") gone.add(row.id);
  store.details.set(parentId, {
    rows: dropped > 0 ? rows.slice(dropped) : rows,
    dropped,
    gone,
    final,
    touched: ++touchClock,
  });
  evictDetailRows(store);
  return true;
}

/**
 * Take the `details.calls` of a codemode call's partial (`final` false) or final result into the
 * store. A call of any other tool is not read.
 */
export function recordNestedDetails(
  owner: string,
  parentId: string,
  tool: string,
  calls: unknown,
  final: boolean,
): void {
  if (tool !== CODEMODE_TOOL) return;
  if (setDetails(owner, parentId, calls, final)) notify();
}

/** The card's own result is the final one. Taken once, without telling the listeners (it runs inside a view pass). */
function readCardDetails(owner: string, id: string, calls: unknown): void {
  if (stores.get(owner)?.details.get(id)?.final) return;
  setDetails(owner, id, calls, true);
}

interface SavedCall {
  id: string;
  tool: string;
  args: unknown;
  status: NestedStatus;
  error?: string;
}

// pi's `NestedToolCallRecord.status`. A call still unfinished when its caller ended has no
// outcome, which is what "ended" shows.
const SAVED_STATUS = new Map<string, NestedStatus>([
  ["ok", "done"],
  ["error", "error"],
  ["unfinished", "ended"],
]);

/** The well-formed entries of a tool result's `nestedCalls`, in the order they were saved. */
function savedCalls(nestedCalls: unknown): SavedCall[] {
  const calls = (nestedCalls as { calls?: unknown } | null | undefined)?.calls;
  if (!Array.isArray(calls)) return [];
  const saved: SavedCall[] = [];
  for (const entry of calls) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const status = typeof record.status === "string" ? SAVED_STATUS.get(record.status) : undefined;
    if (typeof record.id !== "string" || record.id === "") continue;
    if (typeof record.name !== "string" || status === undefined) continue;
    const call: SavedCall = { id: record.id, tool: record.name, args: record.arguments, status };
    if (typeof record.error === "string" && record.error !== "") call.error = record.error;
    saved.push(call);
  }
  return saved;
}

/**
 * Take the saved record of the nested calls of the model-issued call `rootId` into the store, once
 * per call and owner. A nested call's id is `<caller id>/<n>`, so the id names its caller; a call
 * whose caller is not in the record goes directly under `rootId`. A call the store already holds
 * keeps its live arguments and takes the saved outcome when the live one never arrived.
 */
export function restoreNestedCalls(owner: string, rootId: string, nestedCalls: unknown): void {
  const store = storeOf(owner);
  if (store.restored.has(rootId)) return;
  const saved = savedCalls(nestedCalls);
  if (saved.length === 0) return;
  store.restored.add(rootId);

  const inRecord = new Set(saved.map((call) => call.id));
  const callerOf = (id: string): string => {
    const cut = id.lastIndexOf("/");
    const caller = id.startsWith(`${rootId}/`) && cut > 0 ? id.slice(0, cut) : rootId;
    return caller === rootId || inRecord.has(caller) || store.calls.has(caller) ? caller : rootId;
  };
  const callers = new Set<string>([rootId]);
  for (const entry of saved) {
    const existing = store.calls.get(entry.id);
    if (existing) {
      if (existing.status === "running" || existing.status === "ended") {
        existing.status = entry.status;
      }
      if (existing.error === undefined && entry.error !== undefined) existing.error = entry.error;
      continue;
    }
    const parentId = callerOf(entry.id);
    callers.add(parentId);
    addCall(store, {
      id: entry.id,
      parentId,
      tool: entry.tool,
      args: entry.args,
      status: entry.status,
      ...(entry.error === undefined ? {} : { error: entry.error }),
    });
  }
  const order = new Map(saved.map((call, index) => [call.id, index]));
  for (const callerId of callers) {
    store.children
      .get(callerId)
      ?.sort((a, b) => (order.get(a) ?? saved.length) - (order.get(b) ?? saved.length));
  }
}

/**
 * The call `callerId` has ended, so nothing below it can still be running. Covers
 * a nested call whose own end this window never saw (its session was not on screen).
 */
export function settleNestedCalls(owner: string, callerId: string): void {
  const store = stores.get(owner);
  if (!store) return;
  let changed = false;
  for (const [child] of descendants(store, callerId)) {
    if (child.status === "running") {
      child.status = "ended";
      changed = true;
    }
  }
  if (changed) notify();
}

/** Drop the rows of every session not in `liveOwners`. The unknown-owner bucket (`""`) stays. */
export function pruneNestedCalls(liveOwners: ReadonlySet<string>): void {
  let changed = false;
  for (const owner of stores.keys()) {
    if (owner !== "" && !liveOwners.has(owner)) {
      stores.delete(owner);
      changed = true;
    }
  }
  if (changed) notify();
}

export function clearNestedCalls(): void {
  if (stores.size === 0) return;
  stores.clear();
  notify();
}

function makeRow(
  id: string,
  depth: number,
  tool: string,
  args: unknown,
  status: NestedStatus,
  error?: string,
  cost?: number,
): NestedRow {
  const row: NestedRow = { id, depth, tool, args, status };
  if (error !== undefined) row.error = error;
  if (cost !== undefined) row.cost = cost;
  return row;
}

/** How codemode compares the names a script writes (`comparableName` in pi): lowercase, letters and digits only. */
function comparable(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The rows below the model-issued call `rootId`, depth first, and how many earlier ones were dropped.
 *
 * Without a table of `details.calls` these are the live rows in the order the calls began. With
 * one, the table decides the order, and each call is shown once:
 *
 * - `<root>/<n>`: the live row of that id, when there is one (its arguments are the live ones), else the table's.
 *   A live row still running or ended takes the table's outcome once the table has one.
 * - `<root>/?` that is still running or was cancelled: paired with the first live row, in the order
 *   the calls began, that no `<root>/<n>` row claimed and whose name compares equal. The pair is one row, at the
 *   table's place, with the live row's arguments and status (cancelled shows as ended while the live row has
 *   no outcome). Without a pair it is a waiting row, or an ended one.
 * - `<root>/?` that failed: always a row of its own; the call never reached `executeTool`.
 * - `<root>/<name>/<n>` (`models.*`): a row of its own, which may carry a cost.
 * - Live rows the table has no place for come last, in the order the calls began.
 * - A live `<root>/<n>` row whose table row was dropped is not shown: the table counted it.
 *
 * The count of earlier rows comes from one place for the calls directly below the root: the table's
 * (its `dropped`), not the store's, so a call both dropped is counted once. At most
 * `MAX_NESTED_ROWS` rows are returned; the oldest whole groups beyond that are counted too.
 */
export function nestedRowsOf(
  owner: string,
  rootId: string,
): { rows: NestedRow[]; dropped: number } {
  const store = stores.get(owner);
  if (!store) return { rows: [], dropped: 0 };
  const table = store.details.get(rootId);
  const storeDropped = store.dropped.get(rootId) ?? 0;
  let dropped = table
    ? storeDropped - (store.droppedDirect.get(rootId) ?? 0) + table.dropped
    : storeDropped;
  for (const [call] of descendants(store, rootId)) dropped += store.dropped.get(call.id) ?? 0;

  const direct: NestedCall[] = [];
  for (const id of store.children.get(rootId) ?? []) {
    const call = store.calls.get(id);
    if (call) direct.push(call);
  }

  const rows: NestedRow[] = [];
  const shown = new Set<string>();
  const push = (row: NestedRow, below?: NestedCall): void => {
    if (shown.has(row.id)) return;
    shown.add(row.id);
    rows.push(row);
    if (!below) return;
    for (const [child, depth] of descendants(store, below.id, 2)) {
      if (shown.has(child.id)) continue;
      shown.add(child.id);
      rows.push(makeRow(child.id, depth, child.tool, child.args, child.status, child.error));
    }
  };
  const pushLive = (call: NestedCall): void =>
    push(makeRow(call.id, 1, call.tool, call.args, call.status, call.error), call);

  if (!table) {
    for (const call of direct) pushLive(call);
    return { rows, dropped };
  }

  const used = new Set<string>();
  for (const call of direct) {
    if (!table.gone.has(call.id)) continue;
    used.add(call.id);
    dropped += descendants(store, call.id).length;
  }
  const liveOf = (id: string): NestedCall | undefined => {
    const call = store.calls.get(id);
    return call !== undefined && call.parentId === rootId ? call : undefined;
  };
  for (const row of table.rows) {
    const live = row.kind === "resolved" ? liveOf(row.id) : undefined;
    if (live) used.add(live.id);
  }
  const paired = new Map<DetailRow, NestedCall>();
  for (const row of table.rows) {
    if (row.kind !== "pending" || (row.status !== "running" && row.status !== "cancelled"))
      continue;
    const wanted = comparable(row.name);
    const live = direct.find((call) => !used.has(call.id) && comparable(call.tool) === wanted);
    if (!live) continue;
    used.add(live.id);
    paired.set(row, live);
  }

  table.rows.forEach((row, at) => {
    if (row.kind === "resolved") {
      const live = liveOf(row.id);
      const outcome = DETAIL_TO_NESTED[row.status];
      const status =
        live === undefined
          ? outcome
          : outcome !== "running" && (live.status === "running" || live.status === "ended")
            ? outcome
            : live.status;
      push(
        makeRow(
          row.id,
          1,
          live?.tool ?? row.name,
          live?.args ?? row.args,
          status,
          row.error ?? live?.error,
        ),
        live,
      );
    } else if (row.kind === "model") {
      push(
        makeRow(row.id, 1, row.name, row.args, DETAIL_TO_NESTED[row.status], row.error, row.cost),
      );
    } else if (row.status === "error") {
      push(makeRow(`${rootId}#${at}`, 1, row.name, row.args, "error", row.error));
    } else {
      const live = paired.get(row);
      if (live) {
        const status =
          row.status === "cancelled" && (live.status === "running" || live.status === "ended")
            ? "ended"
            : live.status;
        push(
          makeRow(live.id, 1, live.tool, live.args ?? row.args, status, live.error ?? row.error),
          live,
        );
      } else {
        push(
          makeRow(
            `${rootId}#${at}`,
            1,
            row.name,
            row.args,
            row.status === "running" ? "running" : "ended",
            row.error,
          ),
        );
      }
    }
  });
  for (const call of direct) {
    if (!used.has(call.id)) pushLive(call);
  }
  if (rows.length > MAX_NESTED_ROWS) {
    let cut = rows.length - MAX_NESTED_ROWS;
    while (cut < rows.length && rows[cut]!.depth > 1) cut += 1;
    rows.splice(0, cut);
    dropped += cut;
  }
  return { rows, dropped };
}

// ── View ────────────────────────────────────────────────────────────────────

export interface NestedCallsViewDeps {
  /** The session whose rows are on screen (renderers.ts `getDisplayedSession`, `""` when unknown). */
  owner(): string;
  /** Checkpoint taken before the call `callId`, from the host's tool checkpoint map. */
  checkpointIdOf(callId: string): string | undefined;
  showDiff(checkpointId: string, path: string): void;
}

const BLOCK_ATTR = "data-pi-nested-for";
const ROW_ATTR = "data-pi-nested-id";
const MORE_ATTR = "data-pi-nested-more";
const ERROR_ATTR = "data-pi-nested-error";
const SIG_ATTR = "data-pi-sig";
// Same attribute as the diff button under a model-issued card (webview-entry.ts).
const DIFF_BUTTON_ATTR = "data-pi-diff-for";
const MORE_KEY = "\u0000more";

const GLYPH: Record<NestedStatus, string> = {
  running: "…",
  done: "✓",
  error: "✗",
  ended: "–",
};

function parseArgs(args: unknown): unknown {
  if (typeof args !== "string") return args;
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

function clip(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Same format as pi's codemode card: cents for larger amounts, two significant digits below a cent. */
function formatCost(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function summarize(args: unknown): string {
  const value = parseArgs(args);
  if (value === undefined || value === null) return "";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["path", "command", "pattern", "url", "query"]) {
      if (typeof record[key] === "string") return clip(record[key]);
    }
    try {
      const json = JSON.stringify(value);
      return json === "{}" || json === "[]" ? "" : clip(json);
    } catch {
      return "";
    }
  }
  return clip(String(value));
}

function pathOf(args: unknown): string | undefined {
  const value = parseArgs(args);
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { path?: unknown }).path === "string"
  ) {
    return (value as { path: string }).path;
  }
  return undefined;
}

interface Desired {
  key: string;
  sig: string;
  build(doc: Document): HTMLElement;
}

function rowDesired(row: NestedRow, parentEnded: boolean, deps: NestedCallsViewDeps): Desired {
  const status: NestedStatus = row.status === "running" && parentEnded ? "ended" : row.status;
  const summary = summarize(row.args);
  const path = isMutatingToolName(row.tool) ? pathOf(row.args) : undefined;
  const checkpointId = path === undefined ? undefined : deps.checkpointIdOf(row.id);
  const cost = row.cost ? formatCost(row.cost) : "";
  const sig = [
    row.depth,
    status,
    row.tool,
    summary,
    checkpointId ?? "",
    path ?? "",
    cost,
    row.error ?? "",
  ].join("\u0001");
  return {
    key: row.id,
    sig,
    build(doc) {
      const el = doc.createElement("div");
      el.setAttribute(ROW_ATTR, row.id);
      el.setAttribute(SIG_ATTR, sig);
      el.setAttribute("data-status", status);
      el.setAttribute("data-depth", String(row.depth));
      el.title = row.id;
      el.style.cssText = `display:flex;flex-wrap:wrap;align-items:baseline;gap:0 6px;padding:1px 0 1px ${12 * (row.depth - 1)}px;`;

      const glyph = doc.createElement("span");
      glyph.textContent = GLYPH[status];
      glyph.style.cssText = `width:1em;text-align:center;flex:none;${
        status === "error" ? "color:var(--destructive, oklch(0.6 0.2 25));" : ""
      }`;
      const name = doc.createElement("span");
      name.textContent = row.tool;
      name.style.cssText = "font-weight:500;color:var(--foreground, oklch(0.85 0 0));flex:none;";
      el.append(glyph, name);

      if (summary) {
        const detail = doc.createElement("span");
        detail.textContent = summary;
        detail.style.cssText =
          "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;";
        el.append(detail);
      }
      if (cost) {
        const price = doc.createElement("span");
        price.textContent = cost;
        price.style.cssText = "opacity:0.7;flex:none;";
        el.append(price);
      }
      if (checkpointId !== undefined && path !== undefined) {
        const button = doc.createElement("button");
        button.setAttribute(DIFF_BUTTON_ATTR, row.id);
        button.textContent = "\u{1F4C4} Show diff";
        button.title = `Show diff for ${path}`;
        button.style.cssText =
          "margin:0 0 0 4px;padding:0 6px;font-size:11px;line-height:1.4;border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;background:transparent;color:var(--muted-foreground, oklch(0.55 0 0));cursor:pointer;flex:none;";
        button.addEventListener("click", () => deps.showDiff(checkpointId, path));
        el.append(button);
      }
      if (row.error) {
        const reason = doc.createElement("div");
        reason.setAttribute(ERROR_ATTR, "");
        reason.textContent = clip(row.error, 160);
        reason.title = row.error;
        reason.style.cssText =
          "flex:0 0 100%;min-width:0;padding-left:calc(1em + 6px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--destructive, oklch(0.6 0.2 25));";
        el.append(reason);
      }
      return el;
    },
  };
}

function moreDesired(dropped: number): Desired {
  return {
    key: MORE_KEY,
    sig: String(dropped),
    build(doc) {
      const el = doc.createElement("div");
      el.setAttribute(MORE_ATTR, "");
      el.setAttribute(SIG_ATTR, String(dropped));
      el.textContent = `… ${dropped} earlier nested ${dropped === 1 ? "call" : "calls"} not shown`;
      el.style.cssText = "opacity:0.7;font-style:italic;";
      return el;
    },
  };
}

/** Bring the children of `block` to `wanted`, touching only the nodes that differ. */
function reconcile(block: HTMLElement, wanted: Desired[]): void {
  const doc = block.ownerDocument;
  const existing = new Map<string, HTMLElement>();
  for (const child of Array.from(block.children) as HTMLElement[]) {
    const key = child.hasAttribute(MORE_ATTR) ? MORE_KEY : child.getAttribute(ROW_ATTR);
    if (key === null) child.remove();
    else existing.set(key, child);
  }
  let index = 0;
  for (const want of wanted) {
    let el = existing.get(want.key);
    existing.delete(want.key);
    if (el && el.getAttribute(SIG_ATTR) !== want.sig) {
      const fresh = want.build(doc);
      el.replaceWith(fresh);
      el = fresh;
    } else if (!el) {
      el = want.build(doc);
    }
    if (block.children[index] !== el) block.insertBefore(el, block.children[index] ?? null);
    index++;
  }
  for (const stale of existing.values()) stale.remove();
}

function blockFor(card: HTMLElement, id: string): HTMLElement | undefined {
  for (let n = card.nextElementSibling; n; n = n.nextElementSibling) {
    if (n.getAttribute(BLOCK_ATTR) === id) return n as HTMLElement;
    if (n.tagName.toLowerCase() === "tool-message") return undefined;
  }
  return undefined;
}

/**
 * Draw (or update, or remove) the block of nested-call rows after every
 * `tool-message` whose call has rows in the store. Idempotent.
 */
export function injectNestedCalls(deps: NestedCallsViewDeps, root: ParentNode = document): void {
  const owner = deps.owner();
  const claimed = new Set<Element>();
  const cards = Array.from(root.querySelectorAll<HTMLElement>("tool-message"));
  // Every record goes into the store before any row is drawn: the cap drops the oldest calls, so
  // a card drawn before a later record is taken in could show rows that are gone by the end.
  for (const card of cards) {
    const call = (card as { toolCall?: { id?: unknown; name?: unknown } }).toolCall;
    const result = (
      card as { result?: { nestedCalls?: unknown; details?: { calls?: unknown } | null } }
    ).result;
    if (typeof call?.id !== "string" || !result) continue;
    // The saved `nestedCalls` is absent when no call went through `executeTool`, yet `details.calls`
    // may still hold the one call whose wait failed.
    if (call.name === CODEMODE_TOOL) readCardDetails(owner, call.id, result.details?.calls);
    if (result.nestedCalls !== undefined) restoreNestedCalls(owner, call.id, result.nestedCalls);
  }
  for (const card of cards) {
    const id = (card as { toolCall?: { id?: unknown } }).toolCall?.id;
    if (typeof id !== "string") continue;
    const { rows, dropped } = nestedRowsOf(owner, id);
    if (rows.length === 0 && dropped === 0) continue;
    const parentEnded = Boolean((card as { result?: unknown }).result);

    let block = blockFor(card, id);
    if (!block) {
      block = card.ownerDocument.createElement("div");
      block.setAttribute(BLOCK_ATTR, id);
      block.setAttribute("role", "group");
      block.setAttribute("aria-label", "Nested tool calls");
      block.style.cssText =
        "margin:2px 16px 8px 16px;padding:2px 0 2px 8px;border-left:2px solid var(--border, oklch(0.3 0 0));font-size:12px;line-height:1.5;color:var(--muted-foreground, oklch(0.55 0 0));font-family:var(--vscode-editor-font-family, monospace);";
      card.parentElement?.insertBefore(block, card.nextSibling);
    }
    claimed.add(block);

    const wanted: Desired[] = [];
    if (dropped > 0) wanted.push(moreDesired(dropped));
    for (const row of rows) wanted.push(rowDesired(row, parentEnded, deps));
    reconcile(block, wanted);
  }
  for (const stale of Array.from(root.querySelectorAll(`[${BLOCK_ATTR}]`))) {
    if (!claimed.has(stale)) stale.remove();
  }
}
