import { type ExtensionAPI, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

const MODEL_SECTION = /^<model>(\r?\n)([^\r\n]*)(\r?\n)<\/model>(?=\r?\n|$)/gm;

function syncModelSection(stored: string, current: string): string {
  const currentMatches = [...current.matchAll(MODEL_SECTION)];
  const storedMatches = [...stored.matchAll(MODEL_SECTION)];
  if (currentMatches.length !== 1 || storedMatches.length !== 1) return stored;
  const body = currentMatches[0]![2]!;
  const match = storedMatches[0]!;
  const replacement = `<model>${match[1]}${body}${match[3]}</model>`;
  return stored.slice(0, match.index) + replacement + stored.slice(match.index + match[0].length);
}

export function createSystemPromptExtension(
  getPrompt: (sessionId: string) => string | null,
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.on("before_agent_start", async (event, ctx) => {
      const prompt = getPrompt(ctx.sessionManager.getSessionId());
      if (prompt === null) return;
      return { systemPrompt: syncModelSection(prompt, event.systemPrompt) };
    });
  };
}
