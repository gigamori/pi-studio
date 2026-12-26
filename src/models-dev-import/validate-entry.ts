/**
 * The check before a write: pi's own validation of the one provider entry the import is about
 * to write. pi does not export its models.json validation, but `ModelRuntime` is public, so the
 * entry is written alone to a temporary models.json and a runtime is created on it; its
 * `getError()` carries the schema error and the composition error of that entry.
 *
 * Only the written entry is checked, never the whole file: the schema and the composition are
 * per provider id, so the other entries do not change when this one is written, and a runtime
 * over the whole file would stop an import for an error of a row that depends on an extension
 * or was already broken.
 *
 * What it cannot see: an `api` name pi does not know (pi reports that only when a request is
 * sent, so the conversion tests guarantee the names), an extension registering the same id, a
 * later pi, and the endpoint itself.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Literal prefix `ModelRuntime.getError()` uses for its availability entry. */
const AVAILABILITY_ERROR_PREFIX = "Availability refresh: ";

/**
 * pi's validation error for the entry, or undefined when it passes. The entry is written to a
 * temporary directory (`tmpRoot`, the OS temp directory by default) that is removed afterwards;
 * nothing else is written and nothing is fetched (`refreshOnCreate: false`, no network option).
 */
export async function validateEntry(
  providerId: string,
  entry: unknown,
  tmpRoot: string = os.tmpdir(),
): Promise<string | undefined> {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "pi-studio-models-dev-"));
  try {
    const modelsPath = path.join(dir, "models.json");
    fs.writeFileSync(modelsPath, JSON.stringify({ providers: { [providerId]: entry } }), "utf-8");
    const runtime = await ModelRuntime.create({
      modelsPath,
      authPath: path.join(dir, "auth.json"),
      modelsStorePath: path.join(dir, "models-store.json"),
      refreshOnCreate: false,
    });
    return dropAvailability(runtime.getError());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The availability entry is always last; everything from it on is not about the written entry. */
export function dropAvailability(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const blocks = raw.split("\n\n");
  const at = blocks.findIndex((b) => b.startsWith(AVAILABILITY_ERROR_PREFIX));
  const kept = (at === -1 ? blocks : blocks.slice(0, at)).join("\n\n").trim();
  return kept.length > 0 ? kept : undefined;
}
