import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import { splitReverseVideo, stripAnsiControl } from "./webview/ansi-strip.ts";

interface Row {
  compact: string;
  width: number;
}

const NOT_TEXT = /^[^\p{L}\p{N}]*$/u;

function rows(lines: readonly string[]): Row[] {
  const out: Row[] = [];
  for (const line of lines) {
    const text = stripAnsiControl(line).trimEnd();
    const compact = text.replace(/\s+/gu, "");
    if (compact !== "") out.push({ compact, width: visibleWidth(text) });
  }
  return out;
}

/**
 * How many more columns the lines drawn at a narrow width need to show what a component cut off,
 * judged against the same component drawn at a much wider width. 0 when no line was cut.
 *
 * A line was cut when the narrow line is a proper prefix of the wide line (the text, without
 * whitespace and escapes) and the narrow lines after it do not carry on the text. Text a
 * component wrapped is not cut: the narrow lines, joined, give the wide line. Rows are compared
 * in order; a narrow row the wide render does not continue (a boxed row, a centered title) is
 * skipped. What the wide line adds is not text (a border or a rule that is longer when drawn
 * wider) is not a cut either.
 */
export function missingColumns(narrow: readonly string[], wide: readonly string[]): number {
  const n = rows(narrow);
  const w = rows(wide);
  let i = 0;
  let j = 0;
  let rest = n[0]?.compact ?? "";
  let missing = 0;
  while (i < n.length && j < w.length) {
    const target = w[j]!.compact;
    let covered = rest;
    let k = i;
    while (covered.length < target.length && k + 1 < n.length) covered += n[++k]!.compact;
    if (covered.startsWith(target)) {
      const leftover = covered.slice(target.length);
      if (leftover === "") {
        i = k + 1;
        rest = n[i]?.compact ?? "";
      } else {
        i = k;
        rest = leftover;
      }
      j++;
      continue;
    }
    if (rest.length < target.length && target.startsWith(rest)) {
      if (!NOT_TEXT.test(target.slice(rest.length))) {
        missing = Math.max(missing, w[j]!.width - n[i]!.width);
      }
    }
    i++;
    rest = n[i]?.compact ?? "";
    j++;
  }
  return missing;
}

/**
 * Whether the lines draw a text cursor: pi-tui's cursor marker, or a reversed cell one or two
 * columns wide (a pi-tui `Input` or `Editor`, whose fake cursor markers `splitReverseVideo` reads
 * as reverse video, with or without focus). Such a component shows a window of its text that
 * depends on the width it was last drawn at, so it is drawn at one width only.
 */
export function drawsTextCursor(lines: readonly string[]): boolean {
  for (const line of lines) {
    if (line.includes(CURSOR_MARKER)) return true;
    for (const run of splitReverseVideo(line)) {
      if (run.reverse && run.text !== "" && visibleWidth(run.text) <= 2) return true;
    }
  }
  return false;
}
