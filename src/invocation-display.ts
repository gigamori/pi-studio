/**
 * Pure helpers for reconstructing the `/command` form of an invocation for the
 * timeline user bubble (skill / skill-fork / subagent). Kept pure and separate
 * from ChatPanelProvider so they can be unit-tested under node without a vscode
 * mock (same pattern as slash-rewrite.ts). See
 * `_projects/pi-studio-dev/project-notes/specs/timeline-invocation-bubble.md`.
 */

/**
 * Strip a leading taskflow state token (`[state:<uuid>.json] `) that taskflow's
 * input hook prepends to `/progress` args. Kept in the DISPLAY string but removed
 * from the edit/resubmit string so an edit-and-resend does not double-inject
 * (taskflow re-injects a fresh token on resend). Review M1.
 */
export function stripStateToken(s: string): string {
  return s.replace(/^\[state:[^\]]*\.json\]\s*/, "");
}

/**
 * Build the skill-invocation bubble strings from the parsed `<skill name>` and the
 * trailing args. `content` is what is displayed (state token kept); `editText` is
 * the resubmittable form (state token stripped).
 */
export function skillBubbleText(
  skillName: string,
  userText: string,
): { content: string; editText: string } {
  const content = userText ? `/${skillName} ${userText}` : `/${skillName}`;
  const editUserText = stripStateToken(userText);
  const editText = editUserText ? `/${skillName} ${editUserText}` : `/${skillName}`;
  return { content, editText };
}

const SKILL_BLOCK = /<skill\s+name="([^"]+)"[^>]*>[\s\S]*?<\/skill>/;

/**
 * How a queued steer / follow-up message is listed. The queue holds the text that will be sent,
 * after skill and subagent commands were expanded, so the command that was typed is rebuilt from
 * the expansion (same shape as the timeline bubble); any other text is returned unchanged.
 */
export function queuedMessageLabel(text: string): string {
  const skill = SKILL_BLOCK.exec(text);
  if (skill) return skillBubbleText(skill[1] ?? "", text.replace(SKILL_BLOCK, "").trim()).content;
  return reconstructSubagent(text) ?? text;
}

/** Build the skill-fork bubble command from the result entry's `details`. */
export function forkBubbleText(skillName: string, args: string): string {
  return args ? `/${skillName} ${args}` : `/${skillName}`;
}

/**
 * Reconstruct the `/@agent …` / `/subagent …` command from the English instruction
 * produced by rewriteAgentSlashCommand (slash-rewrite.ts). Matches the EXACT generated
 * templates (anchored ^…$) so genuine user prose is never mis-transformed (review M3).
 * Returns undefined when the text is not one of the two templates.
 */
export function reconstructSubagent(text: string): string | undefined {
  const at = text.match(
    /^Use the subagent tool to delegate this task to the "([^"]+)" agent: ([\s\S]+)$/,
  );
  if (at) return `/@${at[1] ?? ""} ${(at[2] ?? "").trim()}`;

  const params = text.match(/^Use the subagent tool with these parameters: \{ ([\s\S]+) \}$/)?.[1];
  if (!params) return undefined;

  const parseJson = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw;
    }
  };
  const agent = params.match(/agent:\s*"([^"]*)"/)?.[1];
  const task = parseJson(params.match(/task:\s*("(?:[^"\\]|\\.)*")/)?.[1]);
  const contextMode = params.match(/contextMode:\s*"([^"]*)"/)?.[1];
  const handoff = parseJson(params.match(/handoff:\s*("(?:[^"\\]|\\.)*")/)?.[1]);
  const nested = /nested:\s*true/.test(params);
  const depthLimit = params.match(/depthLimit:\s*(\d+)/)?.[1];

  let cmd = "/subagent";
  if (agent) cmd += ` ${agent}`;
  if (task) cmd += ` ${task}`;
  if (contextMode) cmd += ` --mode ${contextMode}`;
  if (handoff) cmd += ` --handoff "${handoff}"`;
  if (nested) cmd += " --nested";
  if (depthLimit) cmd += ` --depth-limit ${depthLimit}`;
  return cmd;
}
