/**
 * The form of an `ask_user` tool call, drawn at that tool call in the timeline
 * (specs/ask-user-tool.md §4.3).
 *
 * The host sends `ask_user` (dialogId, toolCallId, questions, sessionId) to the faces that show the
 * asking session. This module keeps the forms it was sent by tool call; the tool renderer draws a
 * `<pi-ask-user>` element at every `ask_user` tool call, which offers controls only while the host's
 * form for its tool call is open on this face. A `<tool-message>` is not drawn again when nothing
 * of it changed (docs/dev/test-constraints.md, pi-web-ui `ToolMessage`), so each element listens to
 * this module instead and redraws itself when a form arrives or goes.
 *
 * The choices typed so far are kept by dialogId, outside the element, so a timeline that is drawn
 * again (a replaced history, a tab switch and back) shows them unchanged. Only answers that fit the
 * questions (`answersFit`) can be sent; the host checks them again before taking them.
 *
 * Spacing and the look of the controls come from webview.css (the `pi-ask-user-*` classes): its
 * unlayered `* { margin: 0; padding: 0 }` reset beats pi-web-ui's layered padding and margin
 * utilities. While its form waits, the element carries `data-waiting`, which keeps its tool row
 * visible in Simple Mode (webview.css) and in the chat search (message-search.ts).
 */

import { registerToolRenderer, renderHeader } from "@gigamori/pi-web-ui";
import { html, LitElement, type TemplateResult } from "lit";
import { MessageCircleQuestion } from "lucide";
import type { HostBoundMsg } from "./protocol.ts";
import { type AskUserAnswer, type AskUserQuestion, answersFit } from "./ask-user-shape.ts";

/** A form the host asked this face to show. `sessionId` `""`: owned by no session. */
interface OpenForm {
  dialogId: string;
  toolCallId: string;
  questions: AskUserQuestion[];
  sessionId: string;
}

/** What the user has chosen for one question so far. */
interface QuestionDraft {
  chosen: string[];
  /** Single-select only: the Other choice is the one picked. */
  otherPicked: boolean;
  otherText: string;
}

interface Deps {
  post: (message: HostBoundMsg) => void;
  /** Whether a form of `sessionId` belongs to another session than the one this face shows. */
  ofAnotherSession: (sessionId: string | undefined) => boolean;
}

let deps: Deps = { post: () => {}, ofAnotherSession: () => false };
const openByToolCall = new Map<string, OpenForm>();
const drafts = new Map<string, QuestionDraft[]>();
const views = new Set<AskUserView>();

function changed(): void {
  for (const view of views) view.requestUpdate();
}

export function initAskUserForms(next: Deps): void {
  deps = next;
}

/** The host sent the form of a tool call: offer it there, unless it is another session's. */
export function receiveAskUser(message: {
  kind: "ask_user";
  dialogId: string;
  toolCallId: string;
  questions: AskUserQuestion[];
  sessionId?: string;
}): void {
  if (deps.ofAnotherSession(message.sessionId)) return;
  openByToolCall.set(message.toolCallId, {
    dialogId: message.dialogId,
    toolCallId: message.toolCallId,
    questions: message.questions,
    sessionId: message.sessionId ?? "",
  });
  changed();
}

/**
 * The host closed form `dialogId` (answered on some face, aborted, cancelled); with no id, every
 * form (the whole view is torn down). Its choices are dropped with it.
 */
export function dismissAskUser(dialogId?: string): void {
  for (const [toolCallId, form] of openByToolCall) {
    if (dialogId !== undefined && form.dialogId !== dialogId) continue;
    openByToolCall.delete(toolCallId);
    drafts.delete(form.dialogId);
  }
  if (dialogId === undefined) drafts.clear();
  changed();
}

/**
 * This face has come to show `sessionId`: withdraw the forms of other sessions without answering
 * them. They keep waiting in the host, which sends them again when a face shows their session; the
 * choices made so far are kept for then.
 */
export function hideAskUserOfOtherSessions(sessionId: string): void {
  for (const [toolCallId, form] of openByToolCall) {
    if (form.sessionId !== "" && form.sessionId !== sessionId) openByToolCall.delete(toolCallId);
  }
  changed();
}

/** Whether this face offers the form of tool call `toolCallId`. */
export function isAskUserOffered(toolCallId: string): boolean {
  return openByToolCall.has(toolCallId);
}

function draftOf(form: OpenForm): QuestionDraft[] {
  let draft = drafts.get(form.dialogId);
  if (!draft) {
    draft = form.questions.map(() => ({ chosen: [], otherPicked: false, otherText: "" }));
    drafts.set(form.dialogId, draft);
  }
  return draft;
}

function answersOf(questions: AskUserQuestion[], draft: QuestionDraft[]): AskUserAnswer[] {
  return questions.map((question, index) => {
    const { chosen, otherPicked, otherText } = draft[index]!;
    const hasOther = otherText.trim() !== "";
    if (!question.multiSelect) {
      return otherPicked ? { selected: [], other: otherText } : { selected: chosen.slice(0, 1) };
    }
    const selected = question.options
      .map((option) => option.label)
      .filter((label) => chosen.includes(label));
    return hasOther ? { selected, other: otherText } : { selected };
  });
}

/** The questions as the tool call's arguments hold them; arguments still streaming may be partial. */
function questionsOf(params: unknown): AskUserQuestion[] {
  const questions = (params as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions)) return [];
  return questions
    .filter((q): q is Record<string, unknown> => typeof q === "object" && q !== null)
    .map((q) => ({
      question: typeof q.question === "string" ? q.question : "",
      header: typeof q.header === "string" ? q.header : "",
      options: Array.isArray(q.options)
        ? q.options
            .filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null)
            .map((o) => ({
              label: typeof o.label === "string" ? o.label : "",
              description: typeof o.description === "string" ? o.description : "",
            }))
        : [],
      multiSelect: q.multiSelect === true,
    }));
}

interface ResultLike {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  details?: unknown;
}

interface AnsweredQuestion {
  header?: string;
  question?: string;
  selected?: string[];
  other?: string;
}

/** The answers a finished call reports, from its details, else from its JSON text. */
function answeredOf(result: ResultLike): AnsweredQuestion[] | null {
  const fromDetails = (result.details as { answers?: unknown } | undefined)?.answers;
  if (Array.isArray(fromDetails)) return fromDetails as AnsweredQuestion[];
  const text = result.content?.find((part) => part.type === "text")?.text;
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { answers?: unknown };
    return Array.isArray(parsed.answers) ? (parsed.answers as AnsweredQuestion[]) : null;
  } catch {
    return null;
  }
}

export class AskUserView extends LitElement {
  static override properties = {
    toolCallId: { type: String },
    params: { attribute: false },
    result: { attribute: false },
    streaming: { type: Boolean },
  };

  declare toolCallId: string;
  declare params: unknown;
  declare result: ResultLike | undefined;
  declare streaming: boolean;

  constructor() {
    super();
    this.toolCallId = "";
    this.params = undefined;
    this.result = undefined;
    this.streaming = false;
  }

  protected override createRenderRoot(): HTMLElement | DocumentFragment {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    views.add(this);
  }

  override disconnectedCallback(): void {
    views.delete(this);
    super.disconnectedCallback();
  }

  override updated(): void {
    this.toggleAttribute("data-waiting", !this.result && openByToolCall.has(this.toolCallId));
  }

  override render(): TemplateResult {
    const form = this.result ? undefined : openByToolCall.get(this.toolCallId);
    const state = this.result
      ? this.result.isError
        ? "error"
        : "complete"
      : this.streaming
        ? "inprogress"
        : "complete";
    const title = form ? "Ask user · waiting for your answer" : "Ask user";
    let body: TemplateResult;
    if (this.result) body = this.renderAnswered(this.result);
    else if (form) body = this.renderForm(form);
    else body = this.renderQuestions(questionsOf(this.params));
    return html`<div>${renderHeader(state, MessageCircleQuestion, title)}${body}</div>`;
  }

  private renderQuestions(questions: AskUserQuestion[]): TemplateResult {
    return html`<div class="pi-ask-user-body flex flex-col gap-3">
      ${questions.map(
        (q) => html`<div class="flex flex-col gap-1">
          <div class="text-xs font-semibold text-muted-foreground">${q.header}</div>
          <div class="whitespace-pre-wrap leading-relaxed text-foreground">${q.question}</div>
          ${q.options.map(
            (o) => html`<div>
              <span class="font-medium">${o.label}</span>
              <span class="text-xs text-muted-foreground">${o.description}</span>
            </div>`,
          )}
        </div>`,
      )}
    </div>`;
  }

  private renderForm(form: OpenForm): TemplateResult {
    const draft = draftOf(form);
    const answers = answersOf(form.questions, draft);
    const canSend = answersFit(form.questions, answers);
    const update = () => this.requestUpdate();
    return html`<div class="pi-ask-user-body flex flex-col gap-3">
      ${form.questions.map((q, index) => {
        const d = draft[index]!;
        const name = `${form.dialogId}-${index}`;
        return html`<div class="flex flex-col gap-1" data-ask-user-question=${index}>
          <div class="text-xs font-semibold text-muted-foreground">${q.header}</div>
          <div class="whitespace-pre-wrap leading-relaxed text-foreground">${q.question}</div>
          ${q.options.map(
            (o) => html`<label class="flex items-start gap-2 cursor-pointer">
              <input
                type=${q.multiSelect ? "checkbox" : "radio"}
                name=${name}
                data-ask-user-option
                .value=${o.label}
                .checked=${d.chosen.includes(o.label) && !(!q.multiSelect && d.otherPicked)}
                @change=${(event: Event) => {
                  const checked = (event.target as HTMLInputElement).checked;
                  if (q.multiSelect) {
                    d.chosen = checked
                      ? [...d.chosen.filter((l) => l !== o.label), o.label]
                      : d.chosen.filter((l) => l !== o.label);
                  } else if (checked) {
                    d.chosen = [o.label];
                    d.otherPicked = false;
                  }
                  update();
                }}
              />
              <span class="flex flex-col">
                <span class="font-medium">${o.label}</span>
                <span class="text-xs text-muted-foreground">${o.description}</span>
              </span>
            </label>`,
          )}
          <label class="flex items-center gap-2">
            ${
              q.multiSelect
                ? html`
                    <span>Other</span>
                  `
                : html`<input
                    type="radio"
                    name=${name}
                    data-ask-user-other-choice
                    .checked=${d.otherPicked}
                    @change=${(event: Event) => {
                      if (!(event.target as HTMLInputElement).checked) return;
                      d.otherPicked = true;
                      d.chosen = [];
                      update();
                    }}
                  /><span>Other</span>`
            }
            <input
              type="text"
              class="pi-ask-user-other flex-1"
              data-ask-user-other
              .value=${d.otherText}
              @input=${(event: Event) => {
                d.otherText = (event.target as HTMLInputElement).value;
                if (!q.multiSelect && d.otherText !== "") {
                  d.otherPicked = true;
                  d.chosen = [];
                }
                update();
              }}
            />
          </label>
        </div>`;
      })}
      <div class="flex gap-2">
        <button
          class="pi-ask-user-btn pi-ask-user-btn--primary"
          data-ask-user-submit
          ?disabled=${!canSend}
          @click=${() => {
            const current = answersOf(form.questions, draft);
            if (!answersFit(form.questions, current)) return;
            deps.post({ kind: "ask_user_result", dialogId: form.dialogId, answers: current });
          }}
        >
          Send
        </button>
        <button
          class="pi-ask-user-btn"
          data-ask-user-close
          @click=${() =>
            deps.post({ kind: "ask_user_result", dialogId: form.dialogId, answers: null })}
        >
          Close without answering
        </button>
      </div>
    </div>`;
  }

  private renderAnswered(result: ResultLike): TemplateResult {
    const answered = result.isError ? null : answeredOf(result);
    if (!answered) {
      return html`
        <div class="pi-ask-user-body text-sm text-muted-foreground">Not answered</div>
      `;
    }
    return html`<div class="pi-ask-user-body flex flex-col gap-2">
      ${answered.map(
        (a) => html`<div class="flex flex-col gap-1">
          <div class="text-xs font-semibold text-muted-foreground">${a.header ?? ""}</div>
          <div class="whitespace-pre-wrap leading-relaxed text-foreground">${a.question ?? ""}</div>
          <div class="font-medium">
            ${
              [...(a.selected ?? []), ...(a.other !== undefined ? [`Other: ${a.other}`] : [])].join(
                ", ",
              ) || "(none)"
            }
          </div>
        </div>`,
      )}
    </div>`;
  }
}

if (!customElements.get("pi-ask-user")) customElements.define("pi-ask-user", AskUserView);

/** The tool renderer of `ask_user`: a `<pi-ask-user>` for the tool call. */
export const askUserRenderer = {
  render(
    _toolName: string,
    params: unknown,
    result: ResultLike | undefined,
    isStreaming?: boolean,
    toolCallId?: string,
  ) {
    return {
      content: html`<pi-ask-user
        .toolCallId=${toolCallId ?? ""}
        .params=${params}
        .result=${result}
        .streaming=${isStreaming === true}
      ></pi-ask-user>`,
      isCustom: false,
    };
  },
};

export function registerAskUserRenderer(): void {
  registerToolRenderer("ask_user", askUserRenderer);
}
