/**
 * (c) tool-bubble file-link rendering (B6-1, specs/chat-search-filelink-design.md
 * §4.3). Visually equivalent to pi-web-ui's `<console-block>` (bordered box,
 * "console" header bar with a copy button, scrollable monospace body,
 * autoscroll-to-bottom on update) but content is produced via declarative Lit
 * bindings with `detectPaths` splicing in `data-path` spans directly in
 * `render()` — NOT a post-hoc DOM mutation over `<console-block>`'s existing
 * content, which would corrupt its Lit ChildPart (review F1: tool bubbles are
 * the direct-Lit-binding zone, unlike the markdown-block unsafeHTML zone that
 * `linkify.ts` mutates after the fact).
 *
 * No decorators (`@customElement`/`@property`/`@state`) — pi-studio's own
 * webview code is plain-DOM throughout and has no other Lit component
 * authored in this package; this uses Lit's non-decorator reactive-property
 * API instead, to avoid introducing a decorator-config dependency for a
 * single component. `content` is `declare`d (not a class-field initializer)
 * specifically to avoid the standard-class-fields shadowing gotcha that
 * would otherwise break the property accessor Lit installs on the prototype.
 */

import { icon } from "@mariozechner/mini-lit";
import { html, LitElement, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { Check, Copy } from "lucide";
import { detectPaths, type DetectPathsOptions } from "./path-detect.ts";

export class LinkedConsoleBlock extends LitElement {
  static override properties = {
    content: { type: String },
    detect: { attribute: false },
  };

  declare content: string;
  /** What counts as a path (path-detect.ts): a Restricted access page passes `broad`. */
  declare detect: DetectPathsOptions | undefined;
  private copied = false;

  constructor() {
    super();
    this.content = "";
    this.detect = undefined;
  }

  protected override createRenderRoot(): HTMLElement | DocumentFragment {
    return this;
  }

  private async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.content || "");
      this.copied = true;
      this.requestUpdate();
      setTimeout(() => {
        this.copied = false;
        this.requestUpdate();
      }, 1500);
    } catch (e) {
      console.error("Copy failed", e);
    }
  }

  override updated(): void {
    const container = this.querySelector(".console-scroll") as HTMLElement | null;
    if (container) container.scrollTop = container.scrollHeight;
  }

  private renderLinkifiedContent(): (string | TemplateResult)[] {
    const text = this.content || "";
    const paths = detectPaths(text, this.detect);
    if (paths.length === 0) return [text];

    const parts: (string | TemplateResult)[] = [];
    let cursor = 0;
    for (const p of paths) {
      if (p.start > cursor) parts.push(text.slice(cursor, p.start));
      parts.push(
        html`<span class="pi-file-link" data-path=${p.path} data-line=${ifDefined(p.line)} data-col=${ifDefined(p.col)}
          >${text.slice(p.start, p.end)}</span
        >`,
      );
      cursor = p.end;
    }
    if (cursor < text.length) parts.push(text.slice(cursor));
    return parts;
  }

  override render() {
    return html`
      <div class="border border-border rounded-lg overflow-hidden">
        <div class="flex items-center justify-between px-3 py-1.5 bg-muted border-b border-border">
          <span class="text-xs text-muted-foreground font-mono">console</span>
          <button
            @click=${() => this.copy()}
            class="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground transition-colors"
            title="Copy output"
          >
            ${this.copied ? icon(Check, "sm") : icon(Copy, "sm")}
            ${
              this.copied
                ? html`
                    <span>Copied!</span>
                  `
                : ""
            }
          </button>
        </div>
        <div class="console-scroll overflow-auto max-h-64">
          <pre
            class="!bg-background !border-0 !rounded-none m-0 p-3 text-xs text-foreground font-mono whitespace-pre-wrap"
          >${this.renderLinkifiedContent()}</pre
          >
        </div>
      </div>
    `;
  }
}

if (!customElements.get("linked-console-block")) {
  customElements.define("linked-console-block", LinkedConsoleBlock);
}
