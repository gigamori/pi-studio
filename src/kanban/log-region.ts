// Locate the `@log` region of a task md by its marker LINES. LOCKSTEP: taskflow's
// `hooks/log_region.py`. A marker is a line that holds nothing but `<!-- @log:begin -->` or
// `<!-- @log:end -->` (whitespace inside the comment is tolerated; indentation and text after the
// comment are not). The same text quoted in a sentence, a code span or a log entry is body text, so
// a task md that talks about its own markers keeps the region it was written with.
//
// The patterns use lookarounds instead of the `m` flag. With `m`, JavaScript's `^` and `$` also
// break at `\r`, U+2028 and U+2029, while the Python original breaks only at `\n`; the lookarounds
// break only at `\n`, so both sides cut the same text into the same lines.

const BEGIN_LINE_RE = /(?<![^\n])<!--\s*@log:begin\s*-->[ \t\r]*(?![^\n])/g;
const END_LINE_RE = /(?<![^\n])<!--\s*@log:end\s*-->[ \t\r]*(?![^\n])/g;

interface Marker {
  start: number;
  end: number;
  isBegin: boolean;
}

function markers(content: string): Marker[] {
  const out: Marker[] = [];
  for (const m of content.matchAll(BEGIN_LINE_RE)) {
    out.push({ start: m.index, end: m.index + m[0].length, isBegin: true });
  }
  for (const m of content.matchAll(END_LINE_RE)) {
    out.push({ start: m.index, end: m.index + m[0].length, isBegin: false });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * The text between the markers of every begin..end pair, in file order. Walking the marker lines in
 * order: a begin opens a region unless one is already open (the earlier begin keeps it), an end
 * closes the open region and is ignored when none is open. A region still open at the end of the
 * text is not returned.
 */
export function logRegionBodies(content: string): string[] {
  const bodies: string[] = [];
  let opened: Marker | null = null;
  for (const marker of markers(content)) {
    if (marker.isBegin) {
      if (opened === null) opened = marker;
    } else if (opened !== null) {
      bodies.push(content.slice(opened.end, marker.start));
      opened = null;
    }
  }
  return bodies;
}

/** Offset just after the first begin marker line, or null when the text has none. */
export function firstLogBeginEnd(content: string): number | null {
  for (const marker of markers(content)) {
    if (marker.isBegin) return marker.end;
  }
  return null;
}

/** True when the text has a begin marker line and no end marker line (a damaged region). */
export function hasUnbalancedLogMarkers(content: string): boolean {
  let begin = false;
  for (const marker of markers(content)) {
    if (!marker.isBegin) return false;
    begin = true;
  }
  return begin;
}
