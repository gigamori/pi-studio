// session-entry.ts — the per-session record the chat code keeps for each open session.

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { PiStudioExtensionUIContext } from "../extension-ui-context.ts";
import type { SessionExtUiCache } from "../ui-routing.ts";

/** Session entry for parallel execution — holds session + checkpoint state. */
export interface SessionEntry {
  session: AgentSession;
  tabId: string;
  sessionId: string;
  sessionPath: string;
  unsubscribe: () => void;
  uiCache: SessionExtUiCache;
  uiContext?: PiStudioExtensionUIContext;
  // Per-session checkpoint state (independent for parallel execution)
  turnFirstMutatingSeen: boolean;
  pendingTurnCheckpoint: Promise<string | undefined> | undefined;
  currentTurnCheckpointId: string | undefined;
  // Per-session streaming transient (a:52): tracked for EVERY session (even
  // inactive ones) so a tab-switch snapshot can restore the in-flight partial
  // assistant message + pending tool calls instead of blanking. Bookkept in the
  // subscriber alongside checkpoints; surfaced by pushState only while streaming.
  streamingMessage: unknown | undefined;
  pendingToolCallIds: Set<string>;
  // Host-issued session.prompt() calls that have not settled (see promptTracked).
  // pi's isStreaming turns true when prompt() starts the run: _startRun marks the run
  // active before it prepares the run, so the pre-run compaction check and
  // before_agent_start already count as busy. It stays false while prompt() first runs
  // extension commands, input hooks, template expansion and the model/auth checks, so
  // this count is the only host-side busy signal in that window. Initialised to 0 by
  // SessionTabRegistry.createEntry.
  promptsInFlight?: number;
}
