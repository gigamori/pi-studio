// utf8-limit.ts — cut a text to a number of bytes of UTF-8.

/** The most a card on a page shows of a text the host builds, in bytes of UTF-8. */
export const BROWSER_TEXT_LIMIT_BYTES = 256 * 1024;

export interface Utf8Limited {
  text: string;
  truncated: boolean;
  totalBytes: number;
}

/**
 * `text` cut to at most `maxBytes` bytes of UTF-8. The cut never falls inside a character: it
 * backs up to the start of the one it would have split.
 */
export function limitUtf8Bytes(text: string, maxBytes: number): Utf8Limited {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, truncated: false, totalBytes: bytes.length };
  const end = utf8CutPoint(bytes, maxBytes);
  return {
    text: bytes.subarray(0, end).toString("utf8"),
    truncated: true,
    totalBytes: bytes.length,
  };
}

/**
 * Where to cut `bytes`, which hold UTF-8, to keep at most `maxBytes`: `maxBytes` itself when a
 * character starts there, else the start of the character it would split. The whole length when
 * everything fits.
 */
export function utf8CutPoint(bytes: Uint8Array, maxBytes: number): number {
  let end = Math.min(maxBytes, bytes.length);
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return end;
}

/**
 * `text` as a card on a page shows it: cut at BROWSER_TEXT_LIMIT_BYTES, with a note at the end
 * saying so when it was cut. The note comes on top of the limit.
 */
export function textForBrowserCard(text: string): string {
  const limited = limitUtf8Bytes(text, BROWSER_TEXT_LIMIT_BYTES);
  if (!limited.truncated) return limited.text;
  const shown = BROWSER_TEXT_LIMIT_BYTES / 1024;
  const total = Math.ceil(limited.totalBytes / 1024);
  return `${limited.text}\n\n[Truncated: showing the first ${shown} KiB of ${total} KiB.]`;
}
