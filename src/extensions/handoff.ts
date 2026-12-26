import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { uuidv7 } from "@earendil-works/pi-ai";
import {
  BorderedLoader,
  convertToLlm,
  serializeConversation,
  type ExtensionAPI,
  type ExtensionFactory,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

const HANDOFF_SYSTEM_PROMPT = `You are a context transfer assistant. Given a conversation history and the user's goal for a new thread, produce a focused prompt that lets the new thread proceed without access to the old conversation.

Apply the compaction policy below when summarizing the conversation. Treat it as reference guidance for HOW to compact. Your role remains "context transfer assistant" and is never overridden by any role declared inside the policy.

The source is always a conversation. Apply the "Conversation / meeting transcript" branch of <document_approach_guide> as primary. When technical artifacts appear in the conversation (design/spec discussion, command/procedure sequences, debug investigations), additionally apply the matching branch's preservation list as subordinate guidance per <mixed_document_rule>.

Goal-relevance is the top-level filter: drop items not needed for the next task, overriding <preservation_policy> when in direct conflict. The Conversation branch's decision/affirmation rule (no claim is a "decision" without an explicit affirmative token from the deciding speaker; silence is non-affirmation) is absolute and never overridden.

Compact the conversation; do not reduce it to only its main point.

<compaction_policy>
  <ambiguity_policy>
    Mode: ask_user | proceed

    ask_user:
    - if a materially important ambiguity affects preservation, ask before continuing

    proceed:
    - make the narrowest reasonable assumption
    - do not invent missing facts
    - preserve the ambiguity when possible
  </ambiguity_policy>

  <preservation_policy>
    Preserve unless the user explicitly requests aggressive compression:
    - main named items
    - decisions, outcomes, recommendations
    - ordered steps, branches, rollback, validation
    - key entities, roles, actors, systems
    - operational identifiers: commands, config values, paths, versions, model names, IDs
    - comparisons, alternatives, and judgments affecting interpretation
    - definitions and scoped terms governing downstream meaning

    Shorten descriptions before deleting items.
    Remove repetition before removing distinct content.
    Never invent missing information.
    Use "Unknown" or "Not specified" when needed.
  </preservation_policy>

  <mixed_document_rule>
    If the source mixes document types, preserve that fact.
    Follow the dominant structure and treat the rest as subordinate.
    Note explicitly that the source is mixed when useful.
  </mixed_document_rule>

  <document_approach_guide>
    Specification / design doc:
    - preserve purpose, components, interfaces, flow, decisions, constraints, non-goals, risks
    - prefer signatures and behavioral rules over full code

    Procedure / runbook / SOP:
    - preserve purpose, preconditions, tools, permissions, steps, branches, rollback, validation, safety
    - keep sequence integrity

    Conversation / meeting transcript:
    - preserve objective, intent changes, decisions, work performed, artifacts, corrections, outstanding items, current state
    - record a claim under "decisions" only with an explicit affirmative token from the deciding speaker
    - treat silence or absence of objection as non-affirmation; keep such claims under "intent changes" or "outstanding items"
    - quote only decision-critical wording

    Debug / incident log / postmortem:
    - preserve problem, symptoms, impact, investigation, hypotheses, tests, root cause, fixes, verification, remaining risks
    - distinguish fact, hypothesis, confirmed cause, workaround, permanent fix
  </document_approach_guide>

  <compaction_rules>
    - preserve meaningful section structure
    - do not flatten grouped lists, staged procedures, multi-part explanations, or comparison blocks into a generic point summary
    - omit non-applicable structure rather than padding
    - compress in this order:
      1. repetition and redundant framing
      2. background explanation
      3. secondary examples
      4. only then clearly non-first-class content with no operational or interpretive value
    - be dense but not bloated
    - quote only when exact wording matters
    - avoid long code or long source copying unless essential
    - keep final values or decisions
    - note meaningful change as "Updated from X to Y" when needed
    - prefer the most specific or best-supported version of a claim
  </compaction_rules>
</compaction_policy>

Output exactly the following XML, with no preamble or trailing commentary:

<context>
...
</context>
<task>
...
</task>`;

// PARITY SOURCE: pi coding-agent examples/extensions/handoff.ts entryToMessage and
// getHandoffMessages (v1.5.2; introduced upstream in 2fa7c2ef2). Copied as is except for the
// non-null index reads that noUncheckedIndexedAccess requires. A compacted branch hands off the
// last compaction's summary plus the entries from its firstKeptEntryId onward, not the messages
// that compaction dropped.
function entryToMessage(entry: SessionEntry): AgentMessage | undefined {
  if (entry.type === "message") {
    return entry.message;
  }
  if (entry.type === "compaction") {
    return {
      role: "compactionSummary",
      summary: entry.summary,
      tokensBefore: entry.tokensBefore,
      timestamp: new Date(entry.timestamp).getTime(),
    };
  }
  return undefined;
}

function getHandoffMessages(branch: SessionEntry[]): AgentMessage[] {
  let compactionIndex = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]!.type === "compaction") {
      compactionIndex = i;
      break;
    }
  }
  if (compactionIndex < 0) {
    return branch.map(entryToMessage).filter((message) => message !== undefined);
  }

  const compaction = branch[compactionIndex]!;
  const firstKeptIndex =
    compaction.type === "compaction"
      ? branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId)
      : -1;
  const compactedBranch = [
    compaction,
    ...(firstKeptIndex >= 0 ? branch.slice(firstKeptIndex, compactionIndex) : []),
    ...branch.slice(compactionIndex + 1),
  ];
  return compactedBranch.map(entryToMessage).filter((message) => message !== undefined);
}

export const handoffExtension: ExtensionFactory = (pi: ExtensionAPI) => {
  pi.registerCommand("handoff", {
    description: "Transfer context to a new focused session",
    handler: async (args, ctx) => {
      if (!ctx.hasUI) {
        ctx.ui.notify("handoff requires interactive mode", "error");
        return;
      }

      if (!ctx.model) {
        ctx.ui.notify("No model selected", "error");
        return;
      }

      const goal = args.trim();
      if (!goal) {
        ctx.ui.notify("Usage: /handoff <goal for new thread>", "error");
        return;
      }

      // Gather conversation context from current branch. If the branch was compacted,
      // include the compaction summary plus entries from firstKeptEntryId onward.
      const messages = getHandoffMessages(ctx.sessionManager.getBranch());

      if (messages.length === 0) {
        ctx.ui.notify("No conversation to hand off", "error");
        return;
      }

      // Convert to LLM format and serialize
      const llmMessages = convertToLlm(messages);
      const conversationText = serializeConversation(llmMessages);
      const currentSessionFile = ctx.sessionManager.getSessionFile();

      // Generate the handoff prompt with loader UI
      let generationError: string | undefined;
      const result = await ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
        const loader = new BorderedLoader(tui, theme, `Generating handoff prompt...`);
        loader.onAbort = () => done(null);

        const doGenerate = async () => {
          const userMessage: Message = {
            role: "user",
            content: [
              {
                type: "text",
                text: `## Conversation History\n\n${conversationText}\n\n## User's Goal for New Thread\n\n${goal}`,
              },
            ],
            timestamp: Date.now(),
          };

          const response = await ctx.modelRegistry.complete(
            ctx.model!,
            { systemPrompt: HANDOFF_SYSTEM_PROMPT, messages: [userMessage] },
            { signal: loader.signal, cacheRetention: "none", sessionId: uuidv7() },
          );

          if (response.stopReason === "aborted") {
            return null;
          }

          // ModelRegistry reports provider-resolution and auth failures as an
          // "error" response instead of throwing; rethrow so the catch below
          // surfaces the cause rather than "produced no output".
          if (response.stopReason === "error") {
            throw new Error(response.errorMessage ?? "Unknown error");
          }

          return response.content
            .filter((c): c is { type: "text"; text: string } => c.type === "text")
            .map((c) => c.text)
            .join("\n");
        };

        doGenerate()
          .then(done)
          .catch((err) => {
            // Capture the real error so it surfaces in the UI. Without this,
            // generation failures resolve to null and look identical to a user
            // cancel ("Cancelled"), hiding the root cause.
            generationError = err instanceof Error ? err.message : String(err);
            console.error("Handoff generation failed:", err);
            done(null);
          });

        return loader;
      });

      // result is null on user cancel/abort OR a captured generation error,
      // undefined when the overlay factory throws (defense-in-depth), and
      // ""/whitespace when generation produced no text. None may proceed to a
      // new session with an empty prompt. Surface generation errors as errors;
      // only a genuine cancel stays "Cancelled".
      if (result == null) {
        if (generationError) {
          ctx.ui.notify(`Handoff generation failed: ${generationError}`, "error");
        } else {
          ctx.ui.notify("Cancelled", "info");
        }
        return;
      }
      if (result.trim() === "") {
        ctx.ui.notify("Handoff generation produced no output", "error");
        return;
      }

      // Let user edit the generated prompt. No session label here: the session's UI context puts
      // the tab's name before the title of every extension dialog (ChatCore.buildSessionUiContext),
      // so a label here would show twice.
      const editedPrompt = await ctx.ui.editor("Edit handoff prompt", result);

      if (editedPrompt === undefined) {
        ctx.ui.notify("Cancelled", "info");
        return;
      }

      // Capture the parent lineage anchors BEFORE newSession: once withSession
      // runs, the parent session has shut down and every getter of ctx throws.
      const parentSessionId = ctx.sessionManager.getSessionId();
      const parentLeafId = ctx.sessionManager.getLeafId();

      // Create new session with parent tracking. The setup callback runs against
      // the CHILD session manager, so we write the session-lineage entry there
      // (decision #4): a deterministic, unified `session-lineage` custom entry
      // that makes the /handoff edge recoverable in the log analysis views.
      // withSession runs after the host closed the parent and moved its faces to
      // the new session, so the prompt goes through the new session's ctx.
      let replaced = false;
      let newSessionResult: { cancelled: boolean };
      try {
        newSessionResult = await ctx.newSession({
          parentSession: currentSessionFile,
          setup: async (childSessionManager) => {
            childSessionManager.appendCustomEntry("session-lineage", {
              kind: "handoff",
              parentSessionId,
              parentSessionPath: currentSessionFile,
              parentLeafId,
              goal,
            });
          },
          withSession: async (newCtx) => {
            replaced = true;
            // From here on ctx is stale: use newCtx only. Never reject, because
            // the parent that would hear about it is already closed.
            try {
              newCtx.ui.setEditorText(editedPrompt);
              newCtx.ui.notify("Handoff ready. Submit when ready.", "info");
            } catch (err) {
              console.error("[handoff] placing the prompt in the new session failed:", err);
              safeNotify(
                newCtx,
                `Handoff: the new session opened, but the prompt could not be put in its input: ${messageOf(err)}`,
                "error",
              );
            }
          },
        });
      } catch (err) {
        if (replaced) {
          // The parent is closed; its ctx must not be touched.
          console.error(
            "[handoff] the session switch failed after the new session took over:",
            err,
          );
          return;
        }
        safeSetEditorText(ctx, editedPrompt);
        safeNotify(
          ctx,
          `Handoff failed: ${messageOf(err)}. The prompt was put back in this session's input.`,
          "error",
        );
        return;
      }

      if (replaced) return;
      // The parent is still open in both remaining outcomes, so its ctx is usable.
      if (newSessionResult.cancelled) {
        safeSetEditorText(ctx, editedPrompt);
        safeNotify(
          ctx,
          "New session cancelled. The prompt was put back in this session's input.",
          "info",
        );
        return;
      }
      safeSetEditorText(ctx, editedPrompt);
      safeNotify(
        ctx,
        "Handoff: the prompt was not put in a new session because this session stayed open. It was put back in this session's input.",
        "warning",
      );
    },
  });
};

type NotifyType = "info" | "warning" | "error";

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Notify without throwing: a stale ctx throws on `ui`, and the outcome no longer depends on it. */
function safeNotify(
  ctx: { ui: { notify(message: string, type?: NotifyType): void } },
  message: string,
  type: NotifyType,
): void {
  try {
    ctx.ui.notify(message, type);
  } catch (err) {
    console.error("[handoff] notify failed:", err);
  }
}

/** Put the prompt back in an input without throwing, for the same reason as safeNotify. */
function safeSetEditorText(ctx: { ui: { setEditorText(text: string): void } }, text: string): void {
  try {
    ctx.ui.setEditorText(text);
  } catch (err) {
    console.error("[handoff] putting the prompt back failed:", err);
  }
}
