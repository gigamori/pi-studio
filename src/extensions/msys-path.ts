// ----------------------------------------------------------------------------
// MSYS path dialect — mount-table parsing and path normalization
// (2026-08-07_sandbox-msys-path-dialect.md, layer 2 of the two-layer design)
//
// Leaf module (no vscode import, same shape as shell-review-core.ts / git-state.ts):
// pure functions over `mount` / `mount -p` text output and a path string. The
// caller (shell-review.ts) owns fetching that output (spawning the resolved
// shell) and feeding it in here.
//
// Ground truth (survey 2026-08-07, this machine's Git for Windows):
//   mount:
//     C:/Program Files/Git          on /     type ntfs (binary,noacl,auto)
//     C:/Program Files/Git/usr/bin  on /bin  type ntfs (binary,noacl,auto)
//     C:/Users/dev/AppData/Local/Temp on /tmp  type ntfs (binary,noacl,posix=0,usertemp)
//     C:                            on /c    type ntfs (binary,noacl,posix=0,user,...)
//   mount -p:
//     Prefix   Type   Flags
//     /        user   binmode
//
// The task doc's originally-assumed "2-rule" model (`/c/...` → drive letter,
// anything else `/...` → Git install root) was DISPROVEN by this table: `/bin`
// and `/tmp` are separate mounts, `/tmp` is user-dependent (`usertemp`), and
// `/proc` / `/dev/null` are not filesystem mounts at all (verified separately
// via direct argv probing, not via `mount`). The mount table AND the syntactic
// drive-letter rule (cygdrive prefix) are both required, and the drive-letter
// rule takes priority (R-L2): it is generative (applies even to unmounted
// drives like `/d/...`, `/z/...`), which longest-prefix mount matching cannot
// express.
// ----------------------------------------------------------------------------

export interface MountEntry {
  /** Windows-side path, forward-slash form (e.g. "C:/Program Files/Git"). */
  win: string;
  /** POSIX mount point (e.g. "/", "/bin", "/tmp"). Never contains a space. */
  posix: string;
  fstype: string;
  opts: string;
}

/**
 * Find the rightmost " on " separator in a `<win> on <posix>` prefix such
 * that everything after it (the posix mount point) contains no space —
 * posix mount points never do, but the Windows-side path commonly does
 * (e.g. "C:/Program Files/Git"), so a plain first-match split would cut the
 * win path in half at its own literal " on " substring if one existed, and a
 * naive last-match split still needs this validation to reject a false split
 * inside a Windows path segment.
 */
function findLastOnSeparator(prefix: string): number {
  let idx = prefix.length;
  for (;;) {
    idx = prefix.lastIndexOf(" on ", idx - 1);
    if (idx === -1) return -1;
    const tail = prefix.slice(idx + 4);
    if (!tail.includes(" ")) return idx;
  }
}

/**
 * Parse full `mount` output (NOT `mount -m`, which omits the system mounts
 * `/` and `/bin` on this machine — measured 2026-08-07, `mount -m` prints
 * only `/tmp` and the cygdrive-prefix fstab line). Format per line:
 * `<win-path> on <posix-path> type <fstype> (<opts>)`.
 *
 * Returns null (fail-closed, R-M1/decision 5) when no line parses as a root
 * ("/") mount, OR when the root entry's Windows-side path does not look like
 * a Windows path (`<letter>:...` or a UNC `//...`) — a defensive check
 * against a non-MSYS bash (WSL's Linux `mount` output has the same textual
 * shape: `<dev> on <mountpoint> type <fs> (<opts>)`) producing a table that
 * *parses* successfully but whose entries are not Windows paths at all. The
 * normalizer's longest-prefix fallback requires a trustworthy root entry to
 * exist, so a table without one cannot be trusted.
 */
export function parseMountOutput(text: string): MountEntry[] | null {
  const entries: MountEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    const m = /^(.*)\s+type\s+(\S+)\s+\(([^)]*)\)\s*$/.exec(line);
    if (!m) continue; // tolerate stray lines (e.g. the `---` separator between mount and mount -p)
    const prefix = m[1] ?? "";
    const fstype = m[2] ?? "";
    const opts = m[3] ?? "";
    const onIdx = findLastOnSeparator(prefix);
    if (onIdx === -1) continue;
    const win = prefix.slice(0, onIdx);
    const posix = prefix.slice(onIdx + 4);
    if (!win || !posix) continue;
    entries.push({ win, posix, fstype, opts });
  }
  const root = entries.find((e) => e.posix === "/");
  if (!root) return null;
  if (!/^[A-Za-z]:/.test(root.win) && !root.win.startsWith("//")) return null;
  return entries;
}

/**
 * Parse `mount -p` output for the cygdrive prefix (the posix path segment
 * drive letters hang off — "/" on this machine's Git Bash, "/cygdrive" on a
 * default Cygwin install; R-L2). Format:
 *   Prefix               Type         Flags
 *   /                    user         binmode
 * Returns null if the header row (or a row after it) is not found.
 */
export function parseCygdrivePrefix(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const headerIdx = lines.findIndex((l) => /^Prefix\s+Type\s+Flags/i.test(l));
  if (headerIdx === -1) return null;
  const row = lines[headerIdx + 1];
  if (!row) return null;
  const first = row.split(/\s+/)[0];
  return first && first.length > 0 ? first : null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Device paths that MSYS/Cygwin's bash runtime rewrites to a non-filesystem
 * target (measured 2026-08-07: `/dev/null` → literal `nul`) rather than
 * translating through the mount table. R-H1: these must be excluded from the
 * `isPathAllowed` check entirely — a normalized-but-fictitious filesystem
 * path for them would either always-block a universally common idiom
 * (`>/dev/null 2>&1`) or, worse, resolve to something misleading. Judged
 * exclusion happens BEFORE `normalizeMsysPath` is even called; this is a
 * separate predicate, not a `normalizeMsysPath` return value, because
 * "excluded from the check" and "checked and found unconvertible" (see
 * `/proc` handling below) are different outcomes.
 */
const DEVICE_PATHS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"]);

export function isDevicePath(p: string): boolean {
  return DEVICE_PATHS.has(p);
}

/**
 * Normalize a single POSIX-style absolute path (as extracted verbatim from a
 * bash command by the review judge) to the Windows-side path the resolved
 * MSYS shell will actually operate on, so it can be checked against
 * `isPathAllowed`'s win32 allowed roots — closing the F1/F2 gap the task doc
 * measured (isPathAllowed's `path.resolve` disagreeing with what MSYS argv
 * conversion actually produces).
 *
 * Returns the input UNCHANGED for anything that isn't a leading-`/` POSIX
 * path (relative paths, drive-letter/backslash win32 paths, `~`-forms) —
 * those already resolve identically under both dialects, so touching them
 * would only introduce a NEW divergence (survey finding: file-tool paths are
 * not touched at all, precisely because they don't go through this
 * function).
 *
 * Returns null when the path is syntactically POSIX-absolute but cannot be
 * translated with confidence — the caller must treat null as "block" (R-M1
 * decision 5's fail-closed principle applied per-path): currently only
 * `/proc/...`, which measured 2026-08-07 to pass through bash's argv
 * conversion UNCHANGED (not root-mount-translated like every other
 * non-cygdrive absolute path) — a pseudo-filesystem the mount table cannot
 * express. Accepted consequence (R-H1): `/proc` access from bash becomes
 * unreachable under this gate; rare and safety-side.
 *
 * Precedence (R-L2, measured 2026-08-07):
 *  1. UNC (`//server/share/...`) — passed through unchanged (measured: MSYS
 *     leaves double-slash-prefixed paths alone).
 *  2. `/proc/...` — unconvertible, see above.
 *  3. cygdrive-prefix + single-letter segment (e.g. `/c/...`, or
 *     `/cygdrive/c/...` when the fstab prefix is "/cygdrive") — a SYNTACTIC,
 *     GENERATIVE rule: applies even to drive letters with no mount entry at
 *     all (measured: `/d/x` and `/z/x` both convert although neither `D:`
 *     nor `Z:` exists on this machine). Takes priority over mount-table
 *     matching for exactly this reason — the mount table cannot express an
 *     unmounted drive.
 *  4. Mount-table longest-prefix match (falls back to the root "/" entry for
 *     anything not covered by a more specific mount, e.g. `/etc/...`,
 *     `/home/...`, `/usr/bin/...` when only `/`, `/bin`, `/tmp`, `/c` are
 *     mounted).
 */
export function normalizeMsysPath(
  p: string,
  mounts: MountEntry[],
  cygdrivePrefix: string,
): string | null {
  if (!p.startsWith("/")) return p; // not POSIX-absolute — nothing to convert

  // 1. UNC passthrough: exactly two leading slashes then a non-slash char.
  if (/^\/\/[^/]/.test(p)) return p;

  // 2. /proc — unconvertible pseudo-filesystem (measured; not in the mount table).
  if (p === "/proc" || p.startsWith("/proc/")) return null;

  // 3. cygdrive-prefix + single drive-letter segment (generative, priority over mounts).
  const prefixNormalized = cygdrivePrefix.replace(/\/+$/, "");
  const cygdriveRe = new RegExp(`^${escapeRegExp(prefixNormalized)}/([A-Za-z])(/.*)?$`);
  const driveMatch = cygdriveRe.exec(p);
  if (driveMatch) {
    const letter = driveMatch[1]?.toUpperCase();
    const rest = driveMatch[2];
    return `${letter}:${rest ?? "/"}`;
  }

  // 4. Mount-table longest-prefix match (root "/" always present, verified by parseMountOutput).
  let best: MountEntry | null = null;
  for (const entry of mounts) {
    const matches = p === entry.posix || p.startsWith(`${entry.posix}/`) || entry.posix === "/";
    if (!matches) continue;
    if (!best || entry.posix.length > best.posix.length) best = entry;
  }
  if (!best) return null; // unreachable when parseMountOutput's root-entry invariant holds

  const winBase = best.win.replace(/\/+$/, "");
  if (best.posix === "/") {
    const rest = p.length > 1 ? p.slice(1) : "";
    return rest ? `${winBase}/${rest}` : `${winBase}/`;
  }
  const rest = p.slice(best.posix.length); // "" (exact match) or starts with "/"
  return rest ? `${winBase}${rest}` : winBase;
}
