// tar-fixture.ts — builds tar archives for the claude-agent-sdk tests, including malformed ones.
import * as zlib from "node:zlib";

const BLOCK = 512;

export interface HeaderSpec {
  name: string;
  nameBytes?: Buffer;
  type?: string;
  size?: number;
  linkname?: string;
  prefix?: string;
  magic?: "ustar" | "gnu" | "none";
  badChecksum?: boolean;
  rawSize?: Buffer;
}

function put(header: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > length) throw new Error(`field too long: ${value}`);
  bytes.copy(header, offset);
}

function octal(value: number, digits: number): string {
  return `${value.toString(8).padStart(digits, "0")}\0`;
}

export function tarHeader(spec: HeaderSpec): Buffer {
  const header = Buffer.alloc(BLOCK);
  if (spec.nameBytes !== undefined) spec.nameBytes.copy(header, 0);
  else put(header, 0, 100, spec.name);
  // A directory without the execute bit cannot be written into by GNU tar (the system tar of Linux).
  put(header, 100, 8, spec.type === "5" ? "0000755\0" : "0000644\0");
  put(header, 108, 8, "0000000\0");
  put(header, 116, 8, "0000000\0");
  if (spec.rawSize !== undefined) spec.rawSize.copy(header, 124);
  else put(header, 124, 12, octal(spec.size ?? 0, 11));
  put(header, 136, 12, "00000000000\0");
  header.fill(0x20, 148, 156);
  header[156] = (spec.type ?? "0").charCodeAt(0);
  if (spec.linkname !== undefined) put(header, 157, 100, spec.linkname);
  const magic = spec.magic ?? "ustar";
  if (magic === "ustar") put(header, 257, 8, "ustar\u000000");
  else if (magic === "gnu") put(header, 257, 8, "ustar  \0");
  if (spec.prefix !== undefined) put(header, 345, 155, spec.prefix);
  let sum = 0;
  for (const byte of header) sum += byte;
  if (spec.badChecksum === true) sum += 1;
  put(header, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return header;
}

function padded(data: Buffer): Buffer {
  const rest = data.length % BLOCK;
  return rest === 0 ? data : Buffer.concat([data, Buffer.alloc(BLOCK - rest)]);
}

export function entry(spec: HeaderSpec, data: Buffer | string = Buffer.alloc(0)): Buffer {
  const body = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  return Buffer.concat([tarHeader({ size: body.length, ...spec }), padded(body)]);
}

export function file(name: string, data: Buffer | string, spec: Partial<HeaderSpec> = {}): Buffer {
  return entry({ name, ...spec }, data);
}

export function directory(name: string): Buffer {
  return entry({ name, type: "5" });
}

export function paxRecords(records: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(records)) {
    const body = Buffer.from(` ${key}=${value}\n`, "utf8");
    let length = body.length + 1;
    while (String(length).length + body.length !== length)
      length = String(length).length + body.length;
    parts.push(Buffer.from(String(length), "ascii"), body);
  }
  return Buffer.concat(parts);
}

export function pax(records: Record<string, string>, type: "x" | "g" = "x"): Buffer {
  return entry({ name: "PaxHeader", type }, paxRecords(records));
}

export function archive(
  parts: Buffer[],
  options: { end?: "normal" | "none" | "one"; trailing?: Buffer } = {},
): Buffer {
  const end = options.end ?? "normal";
  const zero = Buffer.alloc(BLOCK);
  const tail = end === "normal" ? [zero, zero] : end === "one" ? [zero] : [];
  return Buffer.concat([...parts, ...tail, options.trailing ?? Buffer.alloc(0)]);
}

export function tarball(parts: Buffer[]): Buffer {
  return zlib.gzipSync(archive(parts));
}

export function packageTree(
  version: string,
  extra: Record<string, string> = {},
  name = "@anthropic-ai/claude-agent-sdk",
): Buffer[] {
  return [
    file("package/package.json", JSON.stringify({ name, version, claudeCodeVersion: "2.1.354" })),
    file("package/sdk.mjs", "export const query = () => 'q';\n"),
    directory("package/lib/"),
    file("package/lib/helper.js", "module.exports = 1;\n"),
    ...Object.entries(extra).map(([entryName, data]) => file(`package/${entryName}`, data)),
  ];
}
