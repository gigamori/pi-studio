import * as path from "node:path";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { expandToolPath, readCandidates } from "./tool-path.ts";

// Template/example variants of `.env` are not secrets and must pass through (D2).
const ENV_TEMPLATE_SUFFIXES = [".example", ".sample", ".template", ".dist", ".defaults"];

/**
 * A single path segment (already lowercased) is protected when it is a protected
 * directory/file name or a real `.env` secret variant. Matching on full segments (D2)
 * avoids the old substring false positives (`config.environment.ts`, `.env.example`),
 * while `.env.local` / `.env.production` (real secrets) are still caught.
 */
function isProtectedSegment(seg: string): boolean {
  if (seg === ".git" || seg === "node_modules" || seg === ".env") return true;
  if (seg.startsWith(".env.")) return !ENV_TEMPLATE_SUFFIXES.some((suf) => seg.endsWith(suf));
  return false;
}

/**
 * Win32 file-name normalization applied per path segment: an NTFS ADS suffix
 * (":stream") is ignored and trailing dots/spaces are stripped, so `.git.`, `.env ` and
 * `.env::$DATA` are judged as the real `.git`/`.env`. A raw-segment gate would let them slip
 * past if some API resolves them to the real entry. This is a fail-safe judgment, not a
 * claim that the OS does: Node v24.22.1 on win32 (`fs.lstatSync`) reported ENOENT for `.env `
 * and `.env.` while `.env` existed; other APIs are unobserved. No-op off
 * win32, where such trailing chars form a genuinely distinct name.
 */
function normalizeSegmentForPlatform(seg: string): string {
  if (process.platform !== "win32") return seg;
  const noAds = seg.split(":")[0]!; // drop ADS ":stream[:$TYPE]" (and harmless drive-letter ":" on the head segment)
  return noAds.replace(/[. ]+$/, ""); // strip trailing dots/spaces
}

/**
 * D1: always case-insensitive. Windows/macOS filesystems are case-insensitive, so
 * `.ENV` / `.GIT\` resolve to the same entity as `.env` / `.git`; treating Linux
 * uppercase variants as protected too is the fail-safe direction. The previous
 * case-sensitive `includes` let `.ENV` and `.GIT\hooks\...` through (review H3).
 */
function hasProtectedSegment(filePath: string): boolean {
  return filePath
    .toLowerCase()
    .split(/[/\\]+/)
    .map(normalizeSegmentForPlatform)
    .some(isProtectedSegment);
}

/**
 * The spellings of `filePath` the write/edit tool may open: the string as given, and the string
 * with `file://` decoded and `~` expanded (what `write` creates). `edit` also opens the first
 * of its candidate spellings that names an entry (Unicode spaces as ASCII spaces, NFD, curly
 * apostrophes, ` AM.`), so every candidate spelling counts, whether or not it names an entry:
 * on win32 `.env` + NBSP has the ASCII candidate `.env `, which the segment normalization reads
 * as `.env`, so it is blocked. That is a fail-safe over-block: with Node v24.22.1 on win32 the
 * real edit tool did not open `.env` for this name (ENOENT) and write created a different entry
 * (tool-path.test.ts); other OSes and APIs are unobserved. A leading `@` is part of the name,
 * as for the tools.
 */
function openedSpellings(filePath: string, toolName: string, cwd: string): string[] {
  const spellings = [filePath, expandToolPath(filePath)];
  if (toolName === "edit") {
    for (const candidate of readCandidates(filePath, cwd)) {
      spellings.push(expandToolPath(candidate.spelling));
    }
  }
  return spellings;
}

/**
 * The guard judges the string it was given AND the names the write/edit tool may open for it
 * (`openedSpellings`). Any one of them being protected blocks: the result is the union, so
 * everything the raw-only check blocked is still blocked. The expanded form is not used alone
 * because it would stop protecting a name like `.env.example` + NBSP, which the raw check
 * blocks today (a template-suffix test that fails on the trailing NBSP).
 */
export function isProtectedPath(
  filePath: string,
  toolName = "write",
  cwd = process.cwd(),
): boolean {
  return openedSpellings(filePath, toolName, cwd).some(hasProtectedSegment);
}

/**
 * Absolute form of `p` for comparing two paths. On win32 it is also lowercased and each segment
 * gets the same trailing-dot/space and ADS normalization as `hasProtectedSegment`. Both sides of a
 * comparison go through this, so the drive's `c:` becoming `c` does not change the outcome.
 */
function comparablePath(p: string, cwd: string): string {
  const resolved = path.resolve(cwd, p);
  if (process.platform !== "win32") return resolved;
  return resolved
    .toLowerCase()
    .split(/[/\\]+/)
    .map(normalizeSegmentForPlatform)
    .join("\\");
}

/**
 * Whether `filePath` is one of the two settings files pi merges into a session's settings:
 * `<agentDir>/settings.json` and `<cwd>/<CONFIG_DIR_NAME>/settings.json`. `shellCommandPrefix`
 * and the `packages` list come from them. The test is the absolute path, not the file name, so
 * `.vscode/settings.json` and any other `settings.json` are not matched. As in `isProtectedPath`,
 * the string as given and the files the write/edit tool may open for it are all judged.
 * Symlinks, junctions, hard links and 8.3 short names are not resolved.
 */
export function isProtectedSettingsFile(
  filePath: string,
  cwd: string,
  agentDir: string,
  toolName = "write",
): boolean {
  const targets = [
    comparablePath(path.join(agentDir, "settings.json"), cwd),
    comparablePath(path.join(cwd, CONFIG_DIR_NAME, "settings.json"), cwd),
  ];
  const opened = [filePath, expandToolPath(filePath)];
  if (toolName === "edit") {
    for (const candidate of readCandidates(filePath, cwd)) opened.push(candidate.absolutePath);
  }
  return opened.some((p) => targets.includes(comparablePath(p, cwd)));
}

export const protectedPathsExtension: ExtensionFactory = (pi: ExtensionAPI) => {
  const agentDir = getAgentDir();

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "write" && event.toolName !== "edit") return undefined;

    const filePath = (event.input as { path?: string }).path;
    if (!filePath) return undefined;

    if (
      !isProtectedPath(filePath, event.toolName, ctx.cwd) &&
      !isProtectedSettingsFile(filePath, ctx.cwd, agentDir, event.toolName)
    )
      return undefined;

    return { block: true, reason: `Path "${filePath}" is protected` };
  });
};
