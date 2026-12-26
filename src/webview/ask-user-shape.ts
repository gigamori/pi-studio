/**
 * The shape of an `ask_user` form, shared by the tool (extensions/ask-user.ts), the host
 * (ChatCore, which checks each answer before taking it) and the face that shows the form
 * (ask-user-form.ts, which offers only answers that fit). Design: project-notes
 * specs/ask-user-tool.md §4.1.
 */

/** One question of an `ask_user` call, as the model wrote it. */
export interface AskUserQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

/**
 * The answer to one question: the labels chosen, in the order the question offers them, and the
 * text of the "Other" field, present only when the user typed one.
 */
export interface AskUserAnswer {
  selected: string[];
  other?: string;
}

/**
 * Whether `answer` is an answer `question` takes. A single-select question takes one label, or no
 * label and an Other text; a multi-select question takes any labels it offers, each once, with or
 * without an Other text. An Other text is never empty.
 */
export function answerFits(question: AskUserQuestion, answer: unknown): answer is AskUserAnswer {
  if (typeof answer !== "object" || answer === null) return false;
  const { selected, other } = answer as { selected?: unknown; other?: unknown };
  if (!Array.isArray(selected)) return false;
  const labels = new Set(question.options.map((option) => option.label));
  if (!selected.every((label) => typeof label === "string" && labels.has(label))) return false;
  if (new Set(selected).size !== selected.length) return false;
  if (other !== undefined && (typeof other !== "string" || other.trim() === "")) return false;
  if (question.multiSelect) return true;
  return other === undefined ? selected.length === 1 : selected.length === 0;
}

/** Whether `answers` answers `questions`: one fitting answer per question, in order. */
export function answersFit(
  questions: readonly AskUserQuestion[],
  answers: unknown,
): answers is AskUserAnswer[] {
  return (
    Array.isArray(answers) &&
    answers.length === questions.length &&
    questions.every((question, index) => answerFits(question, answers[index]))
  );
}
