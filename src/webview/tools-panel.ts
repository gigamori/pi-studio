/**
 * Tools panel (P3 of the webview-entry.ts split, fix-design §6 Option A / 08-design §4.3).
 *
 * Manage-tools overlay listing tools.yaml entries with per-entry enable checkboxes.
 * State (`ToolsPanelState`, incl. the `pending` diff map kept across refreshes) is
 * encapsulated in the class; `postMsg` is dependency-injected.
 */

import type { HostBoundMsg, ToolEntryInfo } from "./protocol.ts";

interface ToolsPanelState {
  tools: ToolEntryInfo[];
  yamlPath: string | null;
  scope: "project" | "global" | "none";
  featureEnabled: boolean;
  pending: Map<string, boolean>;
}

export interface ToolsPanelDeps {
  postMsg(msg: HostBoundMsg): void;
}

export class ToolsPanel {
  readonly el: HTMLDivElement;
  private state: ToolsPanelState | null = null;

  constructor(private readonly deps: ToolsPanelDeps) {
    this.el = document.createElement("div");
    this.el.id = "sdk-tools-overlay";
    this.el.className = "pi-auth-overlay";
    this.el.style.display = "none";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });
  }

  open(
    tools: ToolEntryInfo[],
    yamlPath: string | null,
    scope: "project" | "global" | "none",
    featureEnabled: boolean,
  ): void {
    if (!this.state) {
      this.state = { tools, yamlPath, scope, featureEnabled, pending: new Map() };
    } else {
      this.state.tools = tools;
      this.state.yamlPath = yamlPath;
      this.state.scope = scope;
      this.state.featureEnabled = featureEnabled;
      // Keep pending changes across refreshes
    }
    this.render();
    this.el.style.display = "flex";
  }

  close(): void {
    this.el.style.display = "none";
    if (this.state) this.state.pending.clear();
  }

  private render(): void {
    if (!this.state) return;
    const { tools, yamlPath, scope, featureEnabled, pending } = this.state;

    this.el.innerHTML = "";

    const panel = document.createElement("div");
    panel.className = "pi-auth-panel";
    panel.style.cssText = "max-height:80vh;display:flex;flex-direction:column;";

    // Header
    const header = document.createElement("div");
    header.className = "pi-auth-header";
    header.innerHTML = `<span class="pi-auth-title">Manage Tools</span><button class="pi-auth-close">×</button>`;
    header.querySelector(".pi-auth-close")!.addEventListener("click", () => this.close());
    panel.appendChild(header);

    // Warning banner when the user-defined-tools feature is disabled. Per-entry
    // checkboxes have no effect until the feature is on; offer a one-click enable.
    if (!featureEnabled) {
      const warn = document.createElement("div");
      warn.style.cssText =
        "display:flex;align-items:center;gap:10px;padding:8px 12px;background:var(--vscode-inputValidation-warningBackground,#6c4f00);color:var(--vscode-inputValidation-warningForeground,#fff);font-size:12px;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
      const msg = document.createElement("span");
      msg.style.flex = "1";
      msg.textContent = "User-defined tools are disabled. No tools.yaml entry is active.";
      const enableBtn = document.createElement("button");
      enableBtn.className = "pi-auth-btn pi-auth-btn--primary";
      enableBtn.style.flexShrink = "0";
      enableBtn.textContent = "Enable";
      enableBtn.addEventListener("click", () => {
        this.deps.postMsg({ kind: "enable_user_defined_tools" });
      });
      warn.append(msg, enableBtn);
      panel.appendChild(warn);
    }

    // Path info
    const pathInfo = document.createElement("div");
    pathInfo.style.cssText =
      "padding:6px 12px;font-size:11px;opacity:0.6;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
    pathInfo.textContent = yamlPath
      ? `${scope === "global" ? "Global" : "Project"}: ${yamlPath}`
      : "No tools.yaml found — create .pi/tools.yaml or ~/.pi/agent/tools.yaml";
    panel.appendChild(pathInfo);

    if (tools.length === 0 && yamlPath) {
      const empty = document.createElement("div");
      empty.style.cssText = "padding:16px 12px;opacity:0.5;font-size:13px;";
      empty.textContent = "No tool entries found in tools.yaml.";
      panel.appendChild(empty);
    }

    // Tool list (scrollable)
    const list = document.createElement("div");
    list.style.cssText = "overflow-y:auto;flex:1;padding:8px 0;";

    for (const tool of tools) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--border,oklch(0.25 0 0));";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.style.cssText = "flex-shrink:0;cursor:pointer;";
      const effectiveEnabled = pending.has(tool.name) ? pending.get(tool.name)! : tool.enabled;
      checkbox.checked = effectiveEnabled;
      checkbox.addEventListener("change", () => {
        pending.set(tool.name, checkbox.checked);
      });

      const label = document.createElement("label");
      label.style.cssText =
        "display:flex;flex-direction:column;gap:2px;cursor:pointer;flex:1;min-width:0;";
      const nameSpan = document.createElement("span");
      nameSpan.style.cssText = "font-weight:600;font-size:13px;";
      nameSpan.textContent = tool.name;
      label.appendChild(nameSpan);
      if (tool.description) {
        const descSpan = document.createElement("span");
        descSpan.style.cssText =
          "font-size:11px;opacity:0.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        descSpan.textContent = tool.description;
        label.appendChild(descSpan);
      }
      label.addEventListener("click", () => {
        checkbox.checked = !checkbox.checked;
        pending.set(tool.name, checkbox.checked);
      });

      row.append(checkbox, label);
      list.appendChild(row);
    }
    panel.appendChild(list);

    // Footer: Apply / Cancel
    const footer = document.createElement("div");
    footer.style.cssText =
      "display:flex;gap:8px;justify-content:flex-end;padding:10px 12px;border-top:1px solid var(--border,oklch(0.3 0 0));";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "pi-auth-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.close());

    const applyBtn = document.createElement("button");
    applyBtn.className = "pi-auth-btn pi-auth-btn--primary";
    applyBtn.textContent = "Apply";
    applyBtn.addEventListener("click", () => {
      if (this.state!.pending.size === 0) {
        this.close();
        return;
      }
      const changes = Array.from(this.state!.pending.entries()).map(([name, enabled]) => ({
        name,
        enabled,
      }));
      this.deps.postMsg({ kind: "apply_tool_changes", changes });
      this.close();
    });

    footer.append(cancelBtn, applyBtn);
    panel.appendChild(footer);

    this.el.appendChild(panel);
  }
}
