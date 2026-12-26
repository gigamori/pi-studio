/**
 * The time line of a tool card: `formatDuration` writes a duration the way the pi TUI writes it,
 * and `<tool-elapsed>` is the "Elapsed 4.2s" line of a card whose tool is still running.
 *
 * The element redraws its own text once a second while it is attached. A card that finishes or
 * goes away drops the element, so the timer ends with it; no registry of timers is kept.
 */

/**
 * A duration written the way the pi TUI's tool renderers write it, so the card and the terminal agree.
 * Same as pi's `formatToolDuration` (coding-agent `core/tools/render-utils.ts`, not exported from the
 * package root). renderers.test.ts compares the card's line with the terminal bash renderer's.
 */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;

  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}

export class ToolElapsed extends HTMLElement {
  #startedAt = 0;
  #timer: ReturnType<typeof setInterval> | undefined;

  /** `Date.now()` of the moment the tool started. */
  get startedAt(): number {
    return this.#startedAt;
  }

  set startedAt(value: number) {
    this.#startedAt = value;
    if (this.isConnected) this.#draw();
  }

  connectedCallback(): void {
    this.setAttribute("role", "timer");
    this.#draw();
    this.#timer ??= setInterval(() => this.#draw(), 1000);
  }

  disconnectedCallback(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #draw(): void {
    this.textContent = `Elapsed ${formatDuration(Math.max(0, Date.now() - this.#startedAt))}`;
  }
}

if (!customElements.get("tool-elapsed")) customElements.define("tool-elapsed", ToolElapsed);
