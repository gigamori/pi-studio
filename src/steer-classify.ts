/**
 * Slash-command classification for steer/follow-up input (Phase: steer-slash
 * fix-design). Pure function so it can be unit-tested under node without a
 * vscode mock, matching the slash-rewrite.ts pattern (§2.4).
 *
 * Decides, for a piece of steer/follow-up text, whether it should be queued
 * to the running agent (A: skill/subagent/prompt expansions, D: unregistered
 * `/xxx` and plain text) or blocked because streaming-time execution is not
 * supported (B: built-in UI/session commands, C: extension commands).
 */

export type SteerClassification =
  | { action: "enqueue"; text: string }
  | { action: "block"; name: string };

/**
 * @param originalText Raw text as typed by the user.
 * @param rewrittenText Result of applying rewriteAgentSlashCommand then
 *   rewriteSkillSlashCommand to originalText. A difference from originalText
 *   means a skill or subagent rewrite fired (category A).
 * @param builtinNames Command names (no leading `/`) with category "built-in"
 *   and no isExtension flag, sourced from the command catalog.
 * @param extensionNames Command names (no leading `/`) with isExtension true,
 *   sourced from the command catalog.
 */
export function classifySteer(
  originalText: string,
  rewrittenText: string,
  builtinNames: ReadonlySet<string>,
  extensionNames: ReadonlySet<string>,
): SteerClassification {
  if (!originalText.startsWith("/")) {
    return { action: "enqueue", text: originalText };
  }

  if (rewrittenText !== originalText) {
    return { action: "enqueue", text: rewrittenText };
  }

  const spaceIndex = originalText.indexOf(" ");
  const name = (
    spaceIndex === -1 ? originalText.slice(1) : originalText.slice(1, spaceIndex)
  ).trim();

  if (extensionNames.has(name)) {
    return { action: "block", name };
  }
  if (builtinNames.has(name)) {
    return { action: "block", name };
  }

  return { action: "enqueue", text: originalText };
}
