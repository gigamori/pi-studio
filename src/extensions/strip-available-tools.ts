import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

// pi >= 1.1.0 renders the tool list as a `<tools>` section (core/system-prompt.ts
// buildSystemPromptSections); the "Available tools:" header of earlier versions is gone.
// pi >= 1.5.0 ends the section with "Additional tools may be available." instead of
// "In addition to the tools above, ...".
const STRIP_AVAILABLE_TOOLS_RE =
  /<tools>\n[\s\S]*?Additional tools may be available\.\n<\/tools>\n\n/;

// D-p: if the SDK's exact wording ever drifts, the regex above silently stops
// matching and this extension becomes a permanent no-op. Warn once per
// extension host session (module-scope flag) so a wording change is
// fail-visible instead of silent, without spamming a warning on every turn.
let warned = false;

export const stripAvailableToolsExtension: ExtensionFactory = (pi: ExtensionAPI) => {
  pi.on("before_agent_start", (event) => {
    const stripped = event.systemPrompt.replace(STRIP_AVAILABLE_TOOLS_RE, "");
    if (stripped === event.systemPrompt) {
      if (!warned) {
        warned = true;
        console.warn(
          "[strip-available-tools] pattern did not match system prompt; SDK wording may have changed",
        );
      }
      return undefined;
    }
    return { systemPrompt: stripped };
  });
};
