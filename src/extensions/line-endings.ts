// Keeps a file's line endings when the model touches it: a `write` over an existing file gets its
// `content` converted to the file's endings, and a CRLF or mixed file that a read, edit or write
// touched is announced once in an invisible custom message. The judgment reads the file's bytes
// (no git), so it holds whatever `core.autocrlf` or `.gitattributes` say.
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { escapeXmlAttr } from "./rules-directory.ts";
import { resolveToolPath } from "./tool-path.ts";
import { comparablePath, isPathWithin } from "./worktree-binding-core.ts";

const CUSTOM_TYPE = "line-endings";

/** Files above this size are not read; they are treated like a file whose endings cannot be told. */
export const MAX_LINE_ENDINGS_BYTES = 4 * 1024 * 1024;

/**
 * What a file's bytes say about its line endings.
 *
 * - `lf`: no CR, at least one LF. `crlf`: every CR is directly before an LF and every LF directly
 *   after a CR.
 * - `mixed`: CRLF and an LF with no CR before it both occur (and no other CR).
 * - `none`: no line break at all (an empty file included).
 * - `other`: a CR that is not directly before an LF.
 * - `skip`: UTF-16 (a BOM) or a NUL byte; the bytes of a line break cannot be told apart from text.
 *
 * `0x0D` and `0x0A` never occur inside a multi-byte character of UTF-8, ASCII or Shift_JIS, so
 * counting bytes is enough for those. A UTF-8 BOM is counted as the bytes it is.
 */
export type LineEndingClass =
  | { kind: "lf" }
  | { kind: "crlf" }
  | { kind: "mixed"; crlf: number; lf: number }
  | { kind: "none" }
  | { kind: "other" }
  | { kind: "skip" };

/** Classifies the line endings of a file's bytes. */
export function classifyLineEndings(bytes: Uint8Array): LineEndingClass {
  const first = bytes[0];
  const second = bytes[1];
  if ((first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff)) {
    return { kind: "skip" };
  }
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 0x00) return { kind: "skip" };
    if (byte === 0x0d) {
      if (bytes[i + 1] === 0x0a) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (byte === 0x0a) {
      lf++;
    }
  }
  if (cr > 0) return { kind: "other" };
  if (crlf > 0 && lf > 0) return { kind: "mixed", crlf, lf };
  if (crlf > 0) return { kind: "crlf" };
  if (lf > 0) return { kind: "lf" };
  return { kind: "none" };
}

/**
 * Rewrites every line ending in `content` to `to`. The CRs directly before an LF are part of its
 * ending, so a run of them is dropped with it; a CR that is not before an LF is left alone.
 * Converting a result again gives the same text, and a text that mixes both endings never gets a
 * `\r\r\n` out of it.
 */
export function convertLineEndings(content: string, to: "lf" | "crlf"): string {
  const lf = content.replace(/\r+\n/g, "\n");
  return to === "crlf" ? lf.replace(/\n/g, "\r\n") : lf;
}

type FileState = { existed: false } | { existed: true; eol: LineEndingClass };

function inspectFile(file: string): FileState {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { existed: false };
    throw e;
  }
  if (!stat.isFile()) return { existed: false };
  if (stat.size > MAX_LINE_ENDINGS_BYTES) return { existed: true, eol: { kind: "skip" } };
  return { existed: true, eol: classifyLineEndings(fs.readFileSync(file)) };
}

/** The ending a `write` over a file with this classification is converted to; undefined: leave it. */
function writeTarget(eol: LineEndingClass): "lf" | "crlf" | undefined {
  switch (eol.kind) {
    case "crlf":
      return "crlf";
    case "lf":
      return "lf";
    case "mixed":
      if (eol.crlf === eol.lf) return undefined;
      return eol.crlf > eol.lf ? "crlf" : "lf";
    default:
      return undefined;
  }
}

function displayPath(file: string, cwd: string): string {
  if (isPathWithin(file, cwd)) return path.relative(cwd, file).replace(/\\/g, "/");
  return file.replace(/\\/g, "/");
}

function buildMessage(toolName: string, shownPath: string, eol: "crlf" | "mixed"): string {
  const open = `<line-endings trigger="${escapeXmlAttr(toolName)}" path="${escapeXmlAttr(shownPath)}" eol="${eol}">`;
  const text =
    eol === "crlf"
      ? "This file uses CRLF line endings. Keep them: do not convert it to LF unless the user asks. `edit` keeps each line's ending, and a `write` over this file is converted to CRLF before it is written. A command you run (bash, powershell) writes exactly what you give it."
      : "This file mixes CRLF and LF line endings. Keep each line's ending as it is unless the user asks. `edit` keeps each line's ending; a `write` over this file is written with the ending most of its lines use. A command you run (bash, powershell) writes exactly what you give it.";
  return `${open}\n${text}\n</line-endings>`;
}

/**
 * Keys of the announcements of this extension whose message is still in the session context: the
 * custom messages that survive context edits in the session projection.
 */
function collectVisibleKeys(sessionManager: ExtensionContext["sessionManager"]): Set<string> {
  const visible = new Set<string>();
  for (const projected of sessionManager.buildSessionProjection().entries) {
    const entry = projected.sourceEntry;
    if (entry.type !== "custom_message" || entry.customType !== CUSTOM_TYPE) continue;
    if (projected.messages.length === 0) continue;
    const key = (entry.details as { key?: unknown } | null | undefined)?.key;
    if (typeof key === "string") visible.add(key);
  }
  return visible;
}

/**
 * Registers the line endings handlers: `tool_call` converts the `content` of a `write` over an
 * existing file to that file's endings; `tool_result` announces a CRLF or mixed file that a read,
 * edit or write touched, once while the announcement is in the context.
 *
 * The handlers send through the captured `pi`, so a host that shares one services bundle between
 * sessions running at the same time must not use this factory (the same limit as
 * `RulesDirectoryOptions.toolTrigger`); child sessions are safe because each child takes its
 * bundle with a lease.
 */
export function createLineEndingsExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    // What each `write` found before it ran, by tool call id; the call's result needs it.
    const before = new Map<string, boolean>();
    const pending = new Map<string, Set<string>>();

    pi.on("tool_call", (event, ctx) => {
      try {
        if (event.toolName !== "write") return undefined;
        const input = event.input as { path?: unknown; content?: unknown };
        if (typeof input.path !== "string") return undefined;
        const state = inspectFile(resolveToolPath(event.toolName, input.path, ctx.cwd));
        before.set(event.toolCallId, state.existed);
        if (!state.existed || typeof input.content !== "string") return undefined;
        const target = writeTarget(state.eol);
        if (target === undefined) return undefined;
        const converted = convertLineEndings(input.content, target);
        if (converted !== input.content) input.content = converted;
      } catch (e) {
        console.error("[line-endings] tool_call handler failed:", e);
      }
      return undefined;
    });

    pi.on("turn_start", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
    });

    pi.on("agent_end", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
      before.clear();
    });

    // Everything from the dedup checks to the pending update is synchronous, so a sibling call
    // cannot slip in between the visibility check and the pending add.
    pi.on("tool_result", (event, ctx) => {
      try {
        const existedBefore = before.get(event.toolCallId);
        before.delete(event.toolCallId);
        if (event.toolName !== "read" && event.toolName !== "edit" && event.toolName !== "write") {
          return undefined;
        }
        if (event.isError) return undefined;
        if (event.toolName === "write" && existedBefore !== true) return undefined;
        const rawPath = event.input.path;
        if (typeof rawPath !== "string") return undefined;

        const file = resolveToolPath(event.toolName, rawPath, ctx.cwd);
        const state = inspectFile(file);
        if (!state.existed) return undefined;
        const eol = state.eol.kind;
        if (eol !== "crlf" && eol !== "mixed") return undefined;

        const key = `${eol}\0${comparablePath(file)}`;
        const sessionId = ctx.sessionManager.getSessionId();
        const sent = pending.get(sessionId);
        if (sent?.has(key)) return undefined;
        if (collectVisibleKeys(ctx.sessionManager).has(key)) return undefined;

        const shown = displayPath(file, ctx.cwd);
        pi.sendMessage(
          {
            customType: CUSTOM_TYPE,
            content: buildMessage(event.toolName, shown, eol),
            display: false,
            details: {
              key,
              path: shown,
              eol,
              toolName: event.toolName,
              toolCallId: event.toolCallId,
            },
          },
          { triggerTurn: false },
        );
        const marked = sent ?? new Set<string>();
        marked.add(key);
        pending.set(sessionId, marked);
      } catch (e) {
        console.error("[line-endings] tool_result handler failed:", e);
      }
      return undefined;
    });
  };
}
