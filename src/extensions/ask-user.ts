/**
 * ask_user: the tool the model asks the user with. Each question shows its header, its full text
 * and its options with their descriptions in a form at the tool call in the timeline; every
 * question also gets an "Other" field. The form is the host's (ChatCore.askUserViaWebView), so the
 * question waits in its own session's tab like the other dialogs. Design: project-notes
 * specs/ask-user-tool.md.
 */

import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AskUserAnswer, AskUserQuestion } from "../webview/ask-user-shape.ts";

/** What the tool hands the host: the host shows the form and returns the answers, or null. */
export interface AskUserRequest {
  sessionId: string;
  toolCallId: string;
  questions: AskUserQuestion[];
  signal?: AbortSignal;
}

export type AskUserHost = (request: AskUserRequest) => Promise<AskUserAnswer[] | null>;

const Option = Type.Object({
  label: Type.String({ description: "Short text of the choice" }),
  description: Type.String({ description: "What the choice means or what happens if chosen" }),
});

const Question = Type.Object({
  question: Type.String({ description: "The full question" }),
  header: Type.String({ description: "A short heading for the question" }),
  options: Type.Array(Option, { minItems: 1 }),
  multiSelect: Type.Boolean({ description: "Let the user choose several options" }),
});

const AskUserParams = Type.Object({
  questions: Type.Array(Question, { minItems: 1 }),
});

const DESCRIPTION =
  "Ask the user questions and wait for the answers. Use it to get approval before an action, to " +
  "let the user choose between alternatives, or to get information only the user has. Do not use " +
  "it for facts you can find yourself by reading files or running commands. Each question shows " +
  "its header, its full text, and its options with their descriptions; set multiSelect to let the " +
  'user pick several options. Every question also gets an "Other" free-text field automatically, ' +
  'so do not add an "Other" option yourself. If the user closes the questions without answering, ' +
  "the call fails; treat that as not approved.";

const NOT_ANSWERED =
  "The user closed the questions without answering. Treat this as not approved: do not take the " +
  "action you asked about.";

/** One answer as the model reads it: the question it answers, the labels chosen, the Other text. */
interface AnswerForModel {
  header: string;
  question: string;
  selected: string[];
  other?: string;
}

export function createAskUserExtension(askUser: AskUserHost): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.registerTool({
      name: "ask_user",
      label: "Ask user",
      description: DESCRIPTION,
      parameters: AskUserParams,
      async execute(
        toolCallId,
        params,
        signal,
        _onUpdate,
        ctx,
      ): Promise<AgentToolResult<{ answers: AnswerForModel[] | null }>> {
        const answers = await askUser({
          sessionId: ctx.sessionManager.getSessionId(),
          toolCallId,
          questions: params.questions,
          signal,
        });
        if (answers === null) {
          // A form the abort dismissed reports the abort, not a refusal.
          if (signal?.aborted) throw new Error("ask_user was aborted");
          return {
            content: [{ type: "text", text: NOT_ANSWERED }],
            details: { answers: null },
            isError: true,
          };
        }
        const details = {
          answers: params.questions.map((question, index): AnswerForModel => {
            const answer = answers[index]!;
            return {
              header: question.header,
              question: question.question,
              selected: answer.selected,
              ...(answer.other !== undefined ? { other: answer.other } : {}),
            };
          }),
        };
        return { content: [{ type: "text", text: JSON.stringify(details) }], details };
      },
    });
  };
}
