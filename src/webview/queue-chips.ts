/**
 * Chips above the message editor that list the messages waiting in the session's steer and
 * follow-up queues. Display only: they follow `queue_state` and the snapshot's `queue`, and the
 * queue itself is changed only by sending or by cancelling the run (which puts the text back in
 * the editor).
 *
 * The strip is plain DOM with `textContent` throughout, so queued text is never parsed as markup.
 */

import { FOLLOWUP_GREEN, STEER_BLUE } from "./steer.ts";

export interface QueueSnapshot {
  readonly steering: readonly string[];
  readonly followUp: readonly string[];
}

const MAX_CHIPS = 5;
const MAX_LABEL_CHARS = 60;

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length > MAX_LABEL_CHARS ? `${trimmed.slice(0, MAX_LABEL_CHARS)}…` : trimmed;
}

export class QueueChips {
  readonly el: HTMLDivElement;
  private shown = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.id = "sdk-queue-chips";
    this.el.setAttribute("role", "status");
    this.el.setAttribute("aria-label", "Queued messages");
    this.el.style.cssText =
      "display:none;flex-wrap:wrap;gap:4px;padding:4px 10px;font-size:11px;line-height:1.5;";
  }

  /** True while at least one message is listed. */
  get hasChips(): boolean {
    return this.shown;
  }

  /** Replace the listed messages; `undefined` (a snapshot with no queue) clears them. */
  setState(state: QueueSnapshot | undefined): void {
    const entries: { kind: "steer" | "follow-up"; text: string }[] = [
      ...(state?.steering ?? []).map((text) => ({ kind: "steer" as const, text })),
      ...(state?.followUp ?? []).map((text) => ({ kind: "follow-up" as const, text })),
    ];
    this.el.replaceChildren();
    this.shown = entries.length > 0;
    this.el.style.display = this.shown ? "flex" : "none";
    for (const entry of entries.slice(0, MAX_CHIPS)) {
      this.el.appendChild(
        this.chip(
          entry.kind,
          `${entry.kind}: ${firstLine(entry.text)}`,
          entry.text,
          entry.kind === "steer" ? STEER_BLUE : FOLLOWUP_GREEN,
        ),
      );
    }
    if (entries.length > MAX_CHIPS) {
      this.el.appendChild(
        this.chip(
          "more",
          `+${entries.length - MAX_CHIPS} more`,
          "",
          "var(--muted-foreground, oklch(0.55 0 0))",
        ),
      );
    }
  }

  private chip(kind: string, label: string, title: string, color: string): HTMLSpanElement {
    const chip = document.createElement("span");
    chip.dataset.kind = kind;
    chip.textContent = label;
    if (title) chip.title = title;
    chip.style.cssText = `border:1px solid ${color};color:${color};border-radius:10px;padding:0 8px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
    return chip;
  }
}
