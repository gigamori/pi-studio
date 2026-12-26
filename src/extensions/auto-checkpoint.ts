import { type ExtensionAPI, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

export function autoCheckpointExtension(
  maybeCreateAutoCheckpoint: (
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
  ) => Promise<void>,
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.on("tool_call", async (event, ctx) => {
      try {
        // Pass the executing session's id so the checkpoint is attributed to the
        // session that ran the tool, not the active/foreground one. (finding H)
        await maybeCreateAutoCheckpoint(
          event.toolName,
          event.input,
          event.toolCallId,
          ctx.sessionManager.getSessionId(),
        );
      } catch {
        // Never block tool execution because of a checkpoint failure.
      }
      return undefined;
    });
  };
}
