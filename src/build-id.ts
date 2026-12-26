// build-id.ts — the ID of one build of pi-studio (dist/build-id.json, written by
// scripts/write-build-id.cjs at the end of `pnpm build`). pi-studio-web-host's build puts the ID
// into its bundle, and a Restricted access process reports it in `ready`, so the extension can tell
// that the process was built from the same pi-studio build as itself.

import * as fs from "node:fs";
import * as path from "node:path";

/** The file in dist/ that holds the ID. */
export const BUILD_ID_FILE = "build-id.json";

/** An ID: 128 random bits in lowercase hex, new at every build. */
export const BUILD_ID_PATTERN = /^[0-9a-f]{32}$/;

/** The ID in the text of a build-id.json, or undefined when it holds none of the form. */
export function parseBuildId(text: string): string | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const id = raw && typeof raw === "object" ? (raw as { buildId?: unknown }).buildId : undefined;
  return typeof id === "string" && BUILD_ID_PATTERN.test(id) ? id : undefined;
}

/** The ID of the build in `distDir`, or undefined when there is none or it is not of the form. */
export function readBuildId(distDir: string): string | undefined {
  try {
    return parseBuildId(fs.readFileSync(path.join(distDir, BUILD_ID_FILE), "utf8"));
  } catch {
    return undefined;
  }
}
