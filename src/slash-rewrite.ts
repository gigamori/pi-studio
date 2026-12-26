/**
 * Slash-command rewrite pure functions (Phase 4 of the ChatPanelProvider split).
 *
 * These were previously private methods on `ChatPanelProvider` that read the
 * `subagent.enabled` VS Code config and the session's loaded skills directly.
 * The external reads are now the caller's responsibility (passed in as
 * `enableSubagent` / `skillNames`), leaving these functions pure so they can be
 * unit-tested under node without a `vscode` mock. See design §2.4.
 *
 * The provider keeps thin private wrappers (`rewriteAgentSlashCommand` /
 * `rewriteSkillSlashCommand`) that read those external deps and delegate here,
 * so the handleCommand call sites stay unchanged and behavior is preserved.
 */

/**
 * Rewrite `/@agent-name task...` or `/subagent [agent] [task] [--options]`
 * into a prompt that instructs the LLM to call the subagent tool.
 * Returns the original text unchanged if the pattern does not match
 * or subagent is disabled.
 */
export function rewriteAgentSlashCommand(text: string, enableSubagent: boolean): string {
  if (!enableSubagent) return text;

  // Pattern 1: /subagent [agent] [task] [--options]
  const subagentMatch = text.match(/^\/subagent\s+([\s\S]*)$/i);
  if (subagentMatch) {
    const rest = subagentMatch[1]?.trim();
    if (!rest) return text;
    return buildSubagentPrompt(rest);
  }

  // Pattern 2: /@agent-name task
  const match = text.match(/^\/@(\S+)\s*([\s\S]*)$/);
  if (!match) return text;

  const agentName = match[1];
  const task = match[2]?.trim();
  if (!task) return text;

  return `Use the subagent tool to delegate this task to the "${agentName}" agent: ${task}`;
}

/**
 * Rewrite `/skill-name ...` into `/skill:skill-name ...` when `skill-name`
 * matches one of the loaded skill names. Returns the original text unchanged
 * when it is already `/skill:`-prefixed, is not a slash command, or does not
 * match a known skill.
 */
export function rewriteSkillSlashCommand(text: string, skillNames: readonly string[]): string {
  if (text.startsWith("/skill:")) return text;

  const match = text.match(/^\/(\S+)([\s\S]*)$/);
  if (!match) return text;

  const name = match[1];
  const rest = match[2] ?? "";

  if (skillNames.some((s) => s === name)) {
    return `/skill:${name}${rest}`;
  }

  return text;
}

/**
 * Parse `/subagent` arguments and build a prompt instructing the LLM
 * to call the subagent tool with the extracted parameters.
 */
export function buildSubagentPrompt(input: string): string {
  // Extract --key value and --flag options
  const opts: Record<string, string> = {};
  let remaining = input;

  // --handoff "quoted text"
  remaining = remaining.replace(/--handoff\s+"([^"]*)"/, (_, v) => {
    opts.handoff = v;
    return "";
  });
  remaining = remaining.replace(/--handoff\s+'([^']*)'/, (_, v) => {
    opts.handoff = v;
    return "";
  });
  // --mode value
  remaining = remaining.replace(/--mode\s+(\S+)/, (_, v) => {
    opts.mode = v;
    return "";
  });
  // --depth-limit N
  remaining = remaining.replace(/--depth-limit\s+(\d+)/, (_, v) => {
    opts.depthLimit = v;
    return "";
  });
  // --nested (flag)
  remaining = remaining.replace(/--nested\s+(true|false)/, (_, v) => {
    opts.nested = v;
    return "";
  });
  remaining = remaining.replace(/--nested(?=\s|$)/, () => {
    opts.nested = "true";
    return "";
  });

  remaining = remaining.trim();

  // First word = agent name (if present), rest = task
  const parts = remaining.match(/^(\S+)\s+([\s\S]+)$/);
  const agentName = parts ? parts[1] : undefined;
  const task = parts ? parts[2]!.trim() : remaining;

  // Build instruction
  const paramParts: string[] = [];
  if (agentName) paramParts.push(`agent: "${agentName}"`);
  paramParts.push(`task: ${JSON.stringify(task)}`);
  if (opts.mode) paramParts.push(`contextMode: "${opts.mode}"`);
  if (opts.handoff) paramParts.push(`handoff: ${JSON.stringify(opts.handoff)}`);
  if (opts.nested) paramParts.push(`nested: ${opts.nested}`);
  if (opts.depthLimit) paramParts.push(`depthLimit: ${opts.depthLimit}`);

  return `Use the subagent tool with these parameters: { ${paramParts.join(", ")} }`;
}
