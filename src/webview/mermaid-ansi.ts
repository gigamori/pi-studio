/**
 * Colors and links of transcript mermaid diagrams. The transformer (`mermaid-transform.ts`) writes
 * each diagram row as inline code holding `MERMAID_ROW_MARK` and the row's `toAnsi` output (SGR
 * colors, OSC 8 links); `<markdown-block>` renders that as text. This pass replaces the content of
 * such a `<code>` with the nodes `ansiNodes` builds: text nodes and spans, and an `<a data-href>`
 * only for an http or https target, which `installExternalLinkClick` hands to the host. The nodes
 * are built with `textContent`, so nothing in a row is read as markup. In a high contrast theme
 * `ansiNodes` leaves the colors out.
 *
 * A row it has restyled no longer starts with the mark, so a second pass leaves it alone.
 */
import { ansiNodes } from "./ansi-render.ts";
import { MERMAID_ROW_MARK } from "./mermaid-transform.ts";

/** Restyle one `<code>` when it holds a marked diagram row. */
export function styleMermaidRow(code: Element): boolean {
  const text = code.textContent ?? "";
  if (!text.startsWith(MERMAID_ROW_MARK)) return false;
  code.replaceChildren(...ansiNodes(text.slice(MERMAID_ROW_MARK.length)));
  return true;
}

function styleIfRow(code: Element): void {
  if (code.closest("markdown-block")) styleMermaidRow(code);
}

// `code` first, then `closest("markdown-block")`: a descendant selector given to `querySelectorAll`
// of an element inside the block would have to match an ancestor outside that element.
function styleSubtree(node: Node): void {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return;
  const code = el.closest("code");
  if (code) {
    styleIfRow(code);
    return;
  }
  if (node !== el) return;
  for (const inner of Array.from(el.querySelectorAll("code"))) styleIfRow(inner);
}

export interface MermaidRowStyleController {
  disconnect(): void;
}

/**
 * Restyle the marked rows under `root` now and whenever `<markdown-block>` renders new ones
 * (streaming, restored messages, re-renders after a width change). The observer is disconnected
 * while this pass changes the DOM, so its own changes do not call it again.
 */
export function installMermaidRowStyles(root: Element): MermaidRowStyleController {
  const options = { childList: true, subtree: true, characterData: true };
  const observer = new MutationObserver((records) => {
    observer.disconnect();
    try {
      for (const record of records) {
        if (record.type === "characterData") styleSubtree(record.target);
        for (const added of Array.from(record.addedNodes)) styleSubtree(added);
      }
    } finally {
      observer.observe(root, options);
    }
  });
  observer.observe(root, options);
  styleSubtree(root);
  return { disconnect: () => observer.disconnect() };
}
