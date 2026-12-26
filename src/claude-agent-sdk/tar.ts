// tar.ts — reads the Claude Agent SDK's registry tarball. It accepts a narrow subset of tar
// (regular files and directories, ustar or GNU magic, pax `x`/`g` headers) and rejects the whole
// archive on anything else, so a hostile archive cannot name a place outside the target, link to
// one, or exhaust memory or disk. It has no side effects: store.ts writes the entries.
import * as zlib from "node:zlib";

const BLOCK = 512;
const MIB = 1024 * 1024;
const PREFIX = "package/";
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FORBIDDEN_PRINTABLE = '\\:<>"|?*';

export interface TarLimits {
  /** Headers of any kind, pax headers included. */
  readonly maxEntries: number;
  readonly maxFileBytes: number;
  /** File data plus pax header data. */
  readonly maxTotalBytes: number;
  readonly maxPathChars: number;
  readonly maxPaxBytes: number;
  /** Size of the gunzip output. */
  readonly maxGunzipBytes: number;
}

export const DEFAULT_TAR_LIMITS: TarLimits = {
  maxEntries: 1000,
  maxFileBytes: 16 * MIB,
  maxTotalBytes: 64 * MIB,
  maxPathChars: 200,
  maxPaxBytes: 64 * 1024,
  maxGunzipBytes: 64 * MIB,
};

export type TarErrorKind = "gzip" | "format" | "unsupported" | "path" | "limit";

export class TarError extends Error {
  readonly kind: TarErrorKind;
  constructor(kind: TarErrorKind, message: string) {
    super(message);
    this.name = "TarError";
    this.kind = kind;
  }
}

export interface TarEntry {
  /** Relative to the archive's `package/` directory, `/`-separated, no trailing slash. */
  readonly path: string;
  readonly kind: "file" | "directory";
  /** Empty for a directory. A view into the archive buffer. */
  readonly data: Uint8Array;
}

/** Gunzips `gz`; throws TarError("limit") when the output would exceed `maxBytes`. */
export function gunzipLimited(
  gz: Uint8Array,
  maxBytes: number = DEFAULT_TAR_LIMITS.maxGunzipBytes,
): Uint8Array {
  try {
    return zlib.gunzipSync(gz, { maxOutputLength: maxBytes });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ERR_BUFFER_TOO_LARGE") {
      throw new TarError("limit", `the tarball expands past ${maxBytes} bytes`);
    }
    throw new TarError(
      "gzip",
      `the tarball is not valid gzip: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Gunzips and reads a registry tarball (see readTar). */
export function readTarball(gz: Uint8Array, limits: TarLimits = DEFAULT_TAR_LIMITS): TarEntry[] {
  return readTar(gunzipLimited(gz, limits.maxGunzipBytes), limits);
}

function isZeroBlock(buf: Uint8Array, offset: number): boolean {
  for (let i = offset; i < offset + BLOCK; i++) if (buf[i] !== 0) return false;
  return true;
}

function asciiOf(buf: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(buf[i] ?? 0);
  return out;
}

function parseOctal(field: string, what: string): number {
  if (field.charCodeAt(0) >= 0x80)
    throw new TarError("unsupported", `${what} uses base-256 notation`);
  let end = field.length;
  while (end > 0 && (field[end - 1] === "\0" || field[end - 1] === " ")) end--;
  let start = 0;
  while (start < end && field[start] === " ") start++;
  const text = field.slice(start, end);
  if (!/^[0-7]+$/.test(text)) throw new TarError("format", `${what} is not an octal number`);
  return Number.parseInt(text, 8);
}

function checksumOk(buf: Uint8Array, offset: number): boolean {
  const stored = parseOctal(asciiOf(buf, offset + 148, offset + 156), "the header checksum");
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : (buf[offset + i] ?? 0);
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

function textField(buf: Uint8Array, start: number, end: number, what: string): string {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop++;
  for (let i = stop; i < end; i++) {
    if (buf[i] !== 0) throw new TarError("path", `${what} has data after a NUL`);
  }
  return decodeUtf8(buf.subarray(start, stop), what);
}

function decodeUtf8(bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TarError("path", `${what} is not valid UTF-8`);
  }
}

function parsePax(data: Uint8Array): Map<string, string> {
  const records = new Map<string, string>();
  let pos = 0;
  while (pos < data.length) {
    let space = pos;
    while (space < data.length && data[space] !== 0x20) space++;
    const lengthText = asciiOf(data, pos, space);
    if (!/^[1-9][0-9]*$/.test(lengthText))
      throw new TarError("format", "a pax record has no length");
    const length = Number(lengthText);
    const end = pos + length;
    if (end > data.length || end <= space + 1 || data[end - 1] !== 0x0a) {
      throw new TarError("format", "a pax record has a wrong length");
    }
    const body = decodeUtf8(data.subarray(space + 1, end - 1), "a pax record");
    const equals = body.indexOf("=");
    if (equals < 1) throw new TarError("format", "a pax record has no key");
    records.set(body.slice(0, equals), body.slice(equals + 1));
    pos = end;
  }
  return records;
}

/** Whether `text` has a control character or one of the characters Windows paths cannot hold or treat specially. */
function hasForbiddenChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || FORBIDDEN_PRINTABLE.includes(text.charAt(i))) return true;
  }
  return false;
}

/** Throws TarError("path") unless `full` is a safe path under `package/`; returns the part after it. */
function checkedRelativePath(full: string, kind: "file" | "directory", maxChars: number): string {
  if (full.length > maxChars)
    throw new TarError("path", `a path is longer than ${maxChars} characters`);
  if (hasForbiddenChar(full))
    throw new TarError("path", `a path has a forbidden character: ${JSON.stringify(full)}`);
  if (!full.startsWith(PREFIX))
    throw new TarError("path", `a path is outside ${PREFIX}: ${JSON.stringify(full)}`);
  let rest = full.slice(PREFIX.length);
  if (rest.endsWith("/")) {
    if (kind === "file")
      throw new TarError("path", `a file path ends with a slash: ${JSON.stringify(full)}`);
    rest = rest.slice(0, -1);
  }
  if (rest === "") throw new TarError("path", "a path has nothing after package/");
  for (const segment of rest.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new TarError("path", `a path has an empty, . or .. segment: ${JSON.stringify(full)}`);
    }
    if (/[. ]$/.test(segment))
      throw new TarError(
        "path",
        `a path segment ends with a dot or space: ${JSON.stringify(full)}`,
      );
    if (RESERVED.test(segment.split(".")[0] ?? "")) {
      throw new TarError(
        "path",
        `a path segment is a Windows reserved name: ${JSON.stringify(full)}`,
      );
    }
  }
  return rest;
}

/** Reads an uncompressed tar. Throws TarError for the first problem; the archive is accepted or rejected whole. */
export function readTar(buf: Uint8Array, limits: TarLimits = DEFAULT_TAR_LIMITS): TarEntry[] {
  const entries: TarEntry[] = [];
  const seenPaths = new Set<string>();
  const filePaths = new Set<string>();
  const directoryPaths = new Set<string>();
  let headers = 0;
  let total = 0;
  let pax: Map<string, string> | undefined;
  let offset = 0;

  const countData = (size: number): void => {
    total += size;
    if (total > limits.maxTotalBytes)
      throw new TarError(
        "limit",
        `the archive holds more than ${limits.maxTotalBytes} bytes of data`,
      );
  };

  for (;;) {
    if (offset + BLOCK > buf.length)
      throw new TarError("format", "the archive ends without two zero blocks");
    if (isZeroBlock(buf, offset)) break;
    headers++;
    if (headers > limits.maxEntries)
      throw new TarError("limit", `the archive has more than ${limits.maxEntries} entries`);
    if (!checksumOk(buf, offset)) throw new TarError("format", "a header checksum does not match");
    const magic = asciiOf(buf, offset + 257, offset + 265);
    const gnu = magic === "ustar  \0";
    if (!gnu && !(magic.startsWith("ustar\0") && magic.slice(6) === "00")) {
      throw new TarError("format", `a header has no ustar magic: ${JSON.stringify(magic)}`);
    }
    const type = String.fromCharCode(buf[offset + 156] ?? 0);
    let size = parseOctal(asciiOf(buf, offset + 124, offset + 136), "an entry size");
    const dataStart = offset + BLOCK;

    if (type === "x" || type === "g") {
      if (size > limits.maxPaxBytes)
        throw new TarError("limit", `a pax header is larger than ${limits.maxPaxBytes} bytes`);
      if (dataStart + size > buf.length)
        throw new TarError("format", "the archive is cut inside a pax header");
      countData(size);
      const records = parsePax(buf.subarray(dataStart, dataStart + size));
      if (type === "x") {
        if (pax !== undefined) throw new TarError("format", "two pax x headers in a row");
        pax = records;
      } else if (records.has("path") || records.has("size")) {
        throw new TarError("unsupported", "a pax g header sets path or size");
      }
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }

    if (type !== "0" && type !== "\0" && type !== "5") {
      throw new TarError(
        "unsupported",
        `an entry has the unsupported type ${JSON.stringify(type)}`,
      );
    }
    const kind = type === "5" ? "directory" : "file";
    const paxSize = pax?.get("size");
    if (paxSize !== undefined) {
      if (!/^[0-9]{1,15}$/.test(paxSize))
        throw new TarError("format", "a pax size is not a decimal number");
      size = Number(paxSize);
    }
    const paxPath = pax?.get("path");
    pax = undefined;
    let full: string;
    if (paxPath !== undefined) {
      full = paxPath;
    } else {
      const name = textField(buf, offset, offset + 100, "an entry name");
      const prefix = gnu ? "" : textField(buf, offset + 345, offset + 500, "an entry path prefix");
      full = prefix === "" ? name : `${prefix}/${name}`;
    }
    const relative = checkedRelativePath(full, kind, limits.maxPathChars);

    if (kind === "directory" && size !== 0)
      throw new TarError("format", `a directory entry has data: ${JSON.stringify(full)}`);
    if (size > limits.maxFileBytes)
      throw new TarError(
        "limit",
        `an entry is larger than ${limits.maxFileBytes} bytes: ${JSON.stringify(full)}`,
      );
    countData(size);
    if (dataStart + size > buf.length)
      throw new TarError("format", `the archive is cut inside ${JSON.stringify(full)}`);

    const key = relative.toLowerCase();
    if (seenPaths.has(key)) {
      throw new TarError(
        "path",
        `two entries have the same path, ignoring case: ${JSON.stringify(full)}`,
      );
    }
    if (kind === "file" && directoryPaths.has(key)) {
      throw new TarError("path", `a file has the path of a directory: ${JSON.stringify(full)}`);
    }
    const ancestors: string[] = [];
    const segments = key.split("/");
    for (let i = 1; i < segments.length; i++) ancestors.push(segments.slice(0, i).join("/"));
    if (ancestors.some((ancestor) => filePaths.has(ancestor))) {
      throw new TarError("path", `an entry lies inside a file: ${JSON.stringify(full)}`);
    }
    seenPaths.add(key);
    if (kind === "file") filePaths.add(key);
    else directoryPaths.add(key);
    for (const ancestor of ancestors) directoryPaths.add(ancestor);

    entries.push({
      path: relative,
      kind,
      data: kind === "file" ? buf.subarray(dataStart, dataStart + size) : new Uint8Array(0),
    });
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }

  if (pax !== undefined) throw new TarError("format", "a pax x header is not followed by an entry");
  if (offset + 2 * BLOCK > buf.length || !isZeroBlock(buf, offset + BLOCK)) {
    throw new TarError("format", "the archive ends without two zero blocks");
  }
  for (let i = offset; i < buf.length; i++) {
    if (buf[i] !== 0) throw new TarError("format", "the archive has data after its end");
  }
  return entries;
}
