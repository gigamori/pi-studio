/**
 * Tools-yaml controller (Phase 4 of the ChatPanelProvider split).
 *
 * Owns the `tools.yaml` overlay: resolving the active tools.yaml path,
 * reading/writing tool enable state, pushing the tool list to the WebView, and
 * the `tools_open` / `enable_user_defined_tools` / `apply_tool_changes`
 * command flows. All of this was previously inlined in `ChatPanelProvider`.
 *
 * The controller reaches the host (active session for the streaming guard,
 * session reload, WebView postEvent) exclusively through the injected
 * `ToolsYamlHost` (a superset of the Phase-0 `HostBridge`). The extraction is a
 * behavior-preserving mechanical move plus DI.
 */

import * as vscode from "vscode";
import { getAgentDir, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { SurfaceId, ToolEntryInfo } from "./webview/protocol.ts";
import type { HostBridge } from "./host-bridge.ts";
import type { PostTarget } from "./chat-host.ts";
import { platform } from "./core/platform.ts";
import * as nodePath from "node:path";
import * as nodeFs from "node:fs";
import { parse as parseYaml, parseDocument as parseYamlDocument } from "yaml";
import { getProjectTrust } from "./project-trust.ts";
import { writeFileAtomic } from "./atomic-write.ts";

/**
 * Host surface the `ToolsYamlController` uses. Extends the Phase-0 `HostBridge`
 * (postEvent / activeEntry / sessionRegistry / workspaceState / pushState
 * / pushMessages / pushTabs) with the additional host access the tools logic
 * needs. The provider supplies this as the composition root.
 */
export interface ToolsYamlHost extends HostBridge {
  readonly activeSession: AgentSession | undefined;
  /** isStreaming, or a host-side prompt() that has not settled (pre-processing window). */
  isSessionBusy(session: AgentSession | undefined): boolean;
  /** Session cwd = primary workspace root. Basis for tools.yaml resolution. */
  readonly sessionCwd: string;
  /** The session the face `origin` shows (the active one when it is not a face). */
  originSession(origin: SurfaceId): AgentSession | undefined;
  /** Reload `sessionId`, or the active session when it is undefined. */
  reloadSession(sessionId?: string): Promise<void>;
}

export class ToolsYamlController {
  constructor(private readonly host: ToolsYamlHost) {}

  // Mirrors tools-yaml-dispatcher's resolution EXACTLY. Both now resolve against
  // the session cwd (= primary workspace root): the dispatcher receives it via
  // createToolsYamlDispatcherExtension({ cwd: sessionCwd }) (h S3), so basing the
  // panel on host.sessionCwd keeps the read/write target identical to what the
  // dispatcher loads, including under multi-root primary-root switches.
  //   1. <sessionCwd>/.pi/tools.yaml   (project-local)
  //   2. <agentDir>/tools.yaml         (user-global; agentDir follows PI_CODING_AGENT_DIR)
  //   3. none
  private resolveToolsYamlPath(): {
    yamlPath: string | null;
    scope: "project" | "global" | "none";
  } {
    // Gate B (panel path): mirror the dispatcher's trustProjectScope so the
    // /tools panel reflects what is actually loaded — withhold the PROJECT file
    // in an untrusted workspace and fall through to global (project-trust-gate
    // design §3; without this the panel would list project tools.yaml entries
    // the gated dispatcher never registered).
    if (getProjectTrust(this.host.sessionCwd)) {
      const projectLocal = nodePath.join(this.host.sessionCwd, ".pi", "tools.yaml");
      if (nodeFs.existsSync(projectLocal)) return { yamlPath: projectLocal, scope: "project" };
    }
    const global = nodePath.join(getAgentDir(), "tools.yaml");
    if (nodeFs.existsSync(global)) return { yamlPath: global, scope: "global" };
    return { yamlPath: null, scope: "none" };
  }

  private readToolEntries(yamlPath: string): ToolEntryInfo[] {
    const raw = nodeFs.readFileSync(yamlPath, "utf-8");
    const parsed = parseYaml(raw);
    if (!Array.isArray(parsed)) return [];
    const result: ToolEntryInfo[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      if (typeof e["name"] !== "string" || !e["name"]) continue;
      result.push({
        name: e["name"] as string,
        description: typeof e["description"] === "string" ? (e["description"] as string) : "",
        enabled: e["enabled"] !== false,
      });
    }
    return result;
  }

  private applyToolChanges(yamlPath: string, changes: { name: string; enabled: boolean }[]): void {
    const raw = nodeFs.readFileSync(yamlPath, "utf-8");
    const doc = parseYamlDocument(raw);
    const seq = doc.contents;
    if (!seq || !("items" in seq)) return;
    const changeMap = new Map(changes.map((c) => [c.name, c.enabled]));
    for (const node of (seq as any).items) {
      if (!node || !("items" in node)) continue;
      const nameNode = node.items?.find((p: any) => p?.key?.value === "name");
      const toolName: string | undefined = nameNode?.value?.value;
      if (!toolName || !changeMap.has(toolName)) continue;
      const enabled = changeMap.get(toolName)!;
      const enabledNode = node.items?.find((p: any) => p?.key?.value === "enabled");
      if (enabled) {
        // Remove the enabled field when true (default-on: absence means enabled)
        if (enabledNode) node.delete("enabled");
      } else {
        if (enabledNode) {
          enabledNode.value.value = false;
        } else {
          node.set("enabled", false);
        }
      }
    }
    const written = doc.toString();
    writeFileAtomic(yamlPath, written);
  }

  private pushToolList(target: PostTarget = { to: "activeSurface" }): void {
    const { yamlPath, scope } = this.resolveToolsYamlPath();
    let tools: ToolEntryInfo[] = [];
    if (yamlPath) {
      try {
        tools = this.readToolEntries(yamlPath);
      } catch {
        // unreadable yaml — push empty list with path info
      }
    }
    // The dispatcher is now bundled and gated solely by the feature toggle, so
    // read the toggle directly instead of probing getAllTools() sourceInfo
    // (bundled factories register with an <inline:N> path, not the package name).
    const featureEnabled =
      vscode.workspace.getConfiguration("pi").get<boolean>("userDefinedTools.enabled") ?? false;
    this.host.postEvent(target, { kind: "tool_list", tools, yamlPath, scope, featureEnabled });
  }

  /** Where an answer to `origin` goes: that face, or the active one for a command without one. */
  private replyTarget(origin: SurfaceId | undefined): PostTarget | undefined {
    return origin === undefined ? undefined : { to: "surface", surfaceId: origin };
  }

  /** The session a command from `origin` works on. */
  private commandSession(origin: SurfaceId | undefined): AgentSession | undefined {
    return origin === undefined ? this.host.activeSession : this.host.originSession(origin);
  }

  /** Handle the `tools_open` command: push the current tool list to the face that asked. */
  openPanel(origin?: SurfaceId): void {
    this.pushToolList(this.replyTarget(origin));
  }

  /** Command-palette "Pi: Manage Tools": focus the chat panel and push tools. */
  async manageTools(): Promise<void> {
    await vscode.commands.executeCommand("pi-studio.open");
    this.pushToolList();
  }

  /** Handle `enable_user_defined_tools`: flip the toggle, reload, push. */
  async enableFeatureAndReload(origin?: SurfaceId): Promise<void> {
    const session = this.commandSession(origin);
    if (this.host.isSessionBusy(session)) {
      platform().ui.notify(
        "warning",
        "Cannot change tool settings while streaming — wait for the response to finish.",
      );
      return;
    }
    await vscode.workspace
      .getConfiguration("pi")
      .update("userDefinedTools.enabled", true, vscode.ConfigurationTarget.Global);
    // reloadSession detects the toggle diff (EXTENSION_TOGGLE_KEYS) and rebuilds
    // services so the bundled dispatcher factory loads (Method B).
    await this.host.reloadSession(session?.sessionId);
    this.pushToolList(this.replyTarget(origin));
  }

  /** Handle `apply_tool_changes`: write enable/disable changes, reload, push. */
  async applyChangesAndReload(
    changes: { name: string; enabled: boolean }[],
    origin?: SurfaceId,
  ): Promise<void> {
    const session = this.commandSession(origin);
    if (this.host.isSessionBusy(session)) {
      platform().ui.notify(
        "warning",
        "Cannot apply tool changes while streaming — wait for the response to finish.",
      );
      return;
    }
    const { yamlPath } = this.resolveToolsYamlPath();
    if (!yamlPath) {
      platform().ui.notify("warning", "No tools.yaml found to write to.");
      return;
    }
    try {
      this.applyToolChanges(yamlPath, changes);
    } catch (e) {
      platform().ui.notify(
        "error",
        `Failed to update tools.yaml: ${e instanceof Error ? e.message : String(e)}`,
      );
      this.pushToolList(this.replyTarget(origin));
      return;
    }
    await this.host.reloadSession(session?.sessionId);
    this.pushToolList(this.replyTarget(origin));
  }
}
