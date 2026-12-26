// pin.ts — the pin of the Claude Agent SDK this build fetches at run time: the version and the
// sha512 integrity of its registry tarball. scripts/write-sdk-pin.cjs writes it into
// dist/claude-agent-sdk-pin.json from the pnpm-lock.yaml SDK entry (scripts/sdk-pin.cjs).
import * as fs from "node:fs";
import * as path from "node:path";

export const SDK_PACKAGE_NAME = "@anthropic-ai/claude-agent-sdk";
export const SDK_PIN_FILE = "claude-agent-sdk-pin.json";

const VERSION = /^\d+\.\d+\.\d+$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const SHA512_BYTES = 64;

export interface SdkPin {
  readonly name: typeof SDK_PACKAGE_NAME;
  readonly version: string;
  readonly integrity: string;
}

/** Throws unless `text` is the JSON of a pin: the SDK name, a plain x.y.z version, a 64-byte sha512 integrity. */
export function parseSdkPin(text: string): SdkPin {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `the SDK pin is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { name, version, integrity } = record;
  if (name !== SDK_PACKAGE_NAME)
    throw new Error(`the SDK pin names ${JSON.stringify(name)}, not ${SDK_PACKAGE_NAME}`);
  if (typeof version !== "string" || !VERSION.test(version)) {
    throw new Error(`the SDK pin has no x.y.z version: ${JSON.stringify(version)}`);
  }
  if (
    typeof integrity !== "string" ||
    !INTEGRITY.test(integrity) ||
    Buffer.from(integrity.slice("sha512-".length), "base64").length !== SHA512_BYTES
  ) {
    throw new Error("the SDK pin has no 64-byte sha512 integrity");
  }
  return { name, version, integrity };
}

/** The pin in `distDir` (the extension's dist/). Throws when the file is missing or malformed. */
export function readSdkPin(distDir: string): SdkPin {
  const file = path.join(distDir, SDK_PIN_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseSdkPin(text);
}
