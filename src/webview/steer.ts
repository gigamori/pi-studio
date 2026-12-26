/**
 * Steer / Follow-up UI (P3 of the webview-entry.ts split, fix-design §6 Option A / 08-design §4.4).
 *
 * Injects a Send button + steer/follow-up mode toggle into MessageEditor's button
 * row while the agent is streaming. Activated via `sync(active)`, driven by the
 * entry's activity indicator (run_start sets it, run_end/fault clears it), and also
 * re-run on tab restore.
 *
 * pi-web-ui is read-only; all UI is injected via vanilla DOM. State is encapsulated
 * in the class instead of module-scope `let`s; `ui`, `bridge` (steer/followUp) and
 * the input-textarea getter are dependency-injected. `AgentInterface` is imported as
 * a type only — no runtime pi-web-ui import — so unit tests need only a DOM stub.
 */

import { Send } from "lucide";
import type { AgentInterface } from "@gigamori/pi-web-ui";
import type { SessionBridge } from "./agent-proxy.ts";

export const STEER_BLUE = "oklch(0.65 0.2 250)";
export const FOLLOWUP_GREEN = "oklch(0.65 0.2 145)";

function createLucideSvg(iconData: unknown, size = 16): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const [tag, attrs] of iconData as [string, Record<string, string>][]) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

export interface SteerDeps {
  send?: (text: string, channel: "steer" | "follow_up") => void;
  ui: AgentInterface; // import type only — used for message-editor button-row querySelector
  bridge: Pick<SessionBridge, "steer" | "followUp">;
  getInputTextarea(): HTMLTextAreaElement | null;
}

export class SteerUi {
  private steerUiActive = false;
  private steerMode: "steer" | "follow_up" = "steer";

  private steerSendBtn: HTMLButtonElement | null = null;
  private steerToggleBtn: HTMLButtonElement | null = null;
  private steerKeydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private steerInputHandler: (() => void) | null = null;
  private steerBoundTextarea: HTMLTextAreaElement | null = null;

  constructor(private readonly deps: SteerDeps) {}

  private steerColor(): string {
    return this.steerMode === "steer" ? STEER_BLUE : FOLLOWUP_GREEN;
  }

  private steerPlaceholder(): string {
    return this.steerMode === "steer" ? "Steer the assistant..." : "Queue follow-up...";
  }

  private doSteerSend(): void {
    const textarea = this.deps.getInputTextarea();
    if (!textarea) return;
    const text = textarea.value.trim();
    if (!text) return;
    if (this.deps.send) {
      this.deps.send(text, this.steerMode);
      return;
    }
    if (this.steerMode === "steer") {
      this.deps.bridge.steer(text);
    } else {
      this.deps.bridge.followUp(text);
    }
    textarea.value = "";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  private updateSteerDisabled(): void {
    if (!this.steerSendBtn) return;
    const hasText = !!this.deps.getInputTextarea()?.value.trim();
    this.steerSendBtn.disabled = !hasText;
    this.steerSendBtn.style.opacity = hasText ? "1" : "0.3";
    this.steerSendBtn.style.cursor = hasText ? "pointer" : "default";
  }

  /**
   * Re-evaluate the Send button after the input was written without an `input` event (a
   * `ui.setInput`: a restored message, an inserted completion, an injected draft). `setInput` sets
   * the editor's property and the textarea follows when the editor renders, so the textarea is
   * read only after that. Does nothing while the steer controls are not shown.
   */
  refreshSendDisabled(): void {
    const editor = this.deps.ui.querySelector("message-editor") as {
      updateComplete?: Promise<unknown>;
    } | null;
    void Promise.resolve(editor?.updateComplete)
      .catch(() => {})
      .then(() => this.updateSteerDisabled());
  }

  private applySteerMode(): void {
    const color = this.steerColor();
    if (this.steerSendBtn) this.steerSendBtn.style.color = color;
    if (this.steerToggleBtn) {
      this.steerToggleBtn.style.color = color;
      this.steerToggleBtn.textContent = this.steerMode === "steer" ? "steer▾" : "follow-up▾";
    }
    const textarea = this.deps.getInputTextarea();
    if (textarea && this.steerUiActive) textarea.placeholder = this.steerPlaceholder();
  }

  private injectSteerButtons(): void {
    this.removeSteerButtons();

    const editor = this.deps.ui.querySelector("message-editor");
    if (!editor) return;
    const buttonRow = editor.querySelector(".px-2.pb-2");
    if (!buttonRow) return;
    const rightContainers = buttonRow.querySelectorAll<HTMLElement>(":scope > .flex.gap-2");
    const rightContainer = rightContainers[rightContainers.length - 1];
    if (!rightContainer) return;

    // Last button in right container = abort button (Square icon)
    const buttons = rightContainer.querySelectorAll("button");
    const abortBtn = buttons[buttons.length - 1];
    if (!abortBtn) return;

    // Send button
    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.title = "Send (Ctrl+Enter)";
    sendBtn.className =
      "h-8 w-8 inline-flex items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground";
    sendBtn.style.cssText = `color:${this.steerColor()};transition:color 0.15s;`;
    const sendWrap = document.createElement("div");
    sendWrap.style.transform = "rotate(-45deg)";
    sendWrap.appendChild(createLucideSvg(Send, 16));
    sendBtn.appendChild(sendWrap);
    sendBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.doSteerSend();
    });

    // Toggle button
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.title = "Toggle steer / follow-up";
    toggleBtn.className =
      "h-8 inline-flex items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground";
    toggleBtn.style.cssText = `color:${this.steerColor()};font-size:11px;padding:0 4px;transition:color 0.15s;white-space:nowrap;`;
    toggleBtn.textContent = this.steerMode === "steer" ? "steer▾" : "follow-up▾";
    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.steerMode = this.steerMode === "steer" ? "follow_up" : "steer";
      this.applySteerMode();
    });

    this.steerSendBtn = sendBtn;
    this.steerToggleBtn = toggleBtn;

    rightContainer.insertBefore(sendBtn, abortBtn);
    rightContainer.insertBefore(toggleBtn, abortBtn);

    this.updateSteerDisabled();
  }

  private removeSteerButtons(): void {
    this.steerSendBtn?.remove();
    this.steerToggleBtn?.remove();
    this.steerSendBtn = null;
    this.steerToggleBtn = null;
  }

  private attachSteerListeners(): void {
    this.detachSteerListeners();
    const textarea = this.deps.getInputTextarea();
    if (!textarea) return;

    this.steerBoundTextarea = textarea;

    this.steerKeydownHandler = (e: KeyboardEvent) => {
      if (!this.steerUiActive) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        const text = textarea.value.trim();
        if (text) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.doSteerSend();
        }
      }
    };
    this.steerInputHandler = () => this.updateSteerDisabled();

    textarea.addEventListener("keydown", this.steerKeydownHandler, { capture: true });
    textarea.addEventListener("input", this.steerInputHandler);
    textarea.placeholder = this.steerPlaceholder();
  }

  private detachSteerListeners(): void {
    if (this.steerBoundTextarea) {
      if (this.steerKeydownHandler) {
        this.steerBoundTextarea.removeEventListener("keydown", this.steerKeydownHandler, {
          capture: true,
        });
      }
      if (this.steerInputHandler) {
        this.steerBoundTextarea.removeEventListener("input", this.steerInputHandler);
      }
      this.steerBoundTextarea.placeholder = "Type a message...";
    }
    this.steerKeydownHandler = null;
    this.steerInputHandler = null;
    this.steerBoundTextarea = null;
  }

  /**
   * Reconcile steer UI against the activity state. `active = rawActivityBase !== ""`
   * is computed and passed by the caller (entry's refreshActivity / applyViewToggles).
   */
  sync(active: boolean): void {
    const shouldBeActive = active;
    if (shouldBeActive === this.steerUiActive) return;
    this.steerUiActive = shouldBeActive;

    if (this.steerUiActive) {
      this.steerMode = "steer";
      // Defer injection to allow Lit to render abort button first
      requestAnimationFrame(() => {
        if (!this.steerUiActive) return; // state may have changed
        this.injectSteerButtons();
        this.attachSteerListeners();
      });
    } else {
      this.steerMode = "steer";
      this.removeSteerButtons();
      this.detachSteerListeners();
    }
  }
}
