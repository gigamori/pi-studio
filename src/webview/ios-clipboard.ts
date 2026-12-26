/**
 * Copy on iOS WebKit.
 *
 * `navigator.clipboard.writeText` and `ClipboardItem` put a URL representation (text/uri-list,
 * percent-encoded) on the pasteboard beside the text when the string parses as a URL, such as
 * `pj:xxx --workflow=a`. A paste into a text field takes that representation, so the spaces come
 * out as `%20`. `document.execCommand("copy")` of a selection writes no URL representation.
 * Observed on iPhone Safari 18.7 (docs/dev/design-notes.md).
 *
 * `installIosClipboardWorkaround` makes `writeText` copy by selection on iOS, so every caller
 * (the page's own buttons and mini-lit's CopyButton) is covered without being edited.
 */

interface IosProbe {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

/** iPhone, iPad and iPod, and an iPad whose Safari reports a Mac user agent. Every browser on iOS is WebKit. */
export function isIosWebKit(nav: IosProbe): boolean {
  if (/iPad|iPhone|iPod/.test(nav.userAgent)) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

function isTextField(el: Element | null): el is TextField {
  return !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT");
}

/**
 * Copy `text` by selecting it in a hidden read-only textarea and running the copy command, then put
 * the focus and the selection back. Needs the user's gesture, like any copy. False when the command
 * did not run.
 */
export function copyTextBySelection(text: string, doc: Document): boolean {
  const previous = doc.activeElement as HTMLElement | null;
  const selection = doc.getSelection();
  const ranges: Range[] = [];
  for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));
  let fieldState: { start: number | null; end: number | null } | undefined;
  if (isTextField(previous)) {
    try {
      fieldState = { start: previous.selectionStart, end: previous.selectionEnd };
    } catch {
      // An input type that has no selection (a checkbox): nothing to put back.
    }
  }

  const box = doc.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.setAttribute("aria-hidden", "true");
  // 16px keeps iOS from zooming the page when the box takes the focus.
  box.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;";
  doc.body.appendChild(box);
  let copied = false;
  try {
    box.focus({ preventScroll: true });
    box.select();
    box.setSelectionRange(0, text.length);
    copied = doc.execCommand("copy");
  } finally {
    box.remove();
    if (previous && previous !== doc.body) previous.focus({ preventScroll: true });
    if (
      isTextField(previous) &&
      fieldState &&
      fieldState.start !== null &&
      fieldState.end !== null
    ) {
      try {
        previous.setSelectionRange(fieldState.start, fieldState.end);
      } catch {
        // The field no longer accepts a selection.
      }
    }
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
  return copied;
}

const INSTALLED = Symbol.for("pi-studio.iosClipboardWorkaround");

/**
 * Make `navigator.clipboard.writeText` copy by selection on iOS. The original runs when the copy
 * command does not (no gesture, the command is refused) and for an empty string. Returns whether it
 * installed: false off iOS, when the page has no clipboard (not a secure context), or when it
 * already ran.
 */
export function installIosClipboardWorkaround(win: Window & typeof globalThis): boolean {
  const nav = win.navigator;
  if (!isIosWebKit(nav)) return false;
  const clipboard = nav.clipboard as (Clipboard & { [INSTALLED]?: true }) | undefined;
  if (!clipboard || typeof clipboard.writeText !== "function" || clipboard[INSTALLED]) return false;
  const original = clipboard.writeText.bind(clipboard);
  Object.defineProperty(clipboard, "writeText", {
    configurable: true,
    writable: true,
    value: (text: string): Promise<void> => {
      const value = String(text);
      if (value !== "") {
        try {
          if (copyTextBySelection(value, win.document)) return Promise.resolve();
        } catch {
          // Fall through to the original, which reports its own refusal.
        }
      }
      return original(value);
    },
  });
  Object.defineProperty(clipboard, INSTALLED, { value: true });
  return true;
}
