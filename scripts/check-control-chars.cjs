/**
 * Repository guard: scan every git-tracked text file for stray control
 * characters and fail if any are found.
 *
 * Why this exists: tool-call parameters travel as JSON strings, and any run
 * that forms a valid JSON escape is turned into the real character before it
 * reaches the tool. Writing a four-hex-digit Unicode escape as literal text
 * therefore lands an actual, invisible control byte in the file. It happened
 * twice in this repository (comments in src/extensions/shell-review-core.ts and
 * shell-review-eval-shared.ts) and was caught only by hand. oxlint's
 * no-control-regex rule covers regular-expression literals only, so a byte
 * that lands in a comment or an ordinary string literal passes every other
 * gate we have.
 *
 * Usage:
 *   node scripts/check-control-chars.cjs [repo-root]
 *
 * Exit codes: 0 clean, 1 control characters found, 2 usage/internal error.
 *
 * Note on style: the ranges below are written as numeric comparisons rather
 * than a regex character class. That keeps any escape notation out of this
 * file (the very hazard being guarded against) and sidesteps no-control-regex.
 * See _projects/pi-studio-dev/project-notes/procedures/agent-write-safety.md.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const repo = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, "..");

// Binary payloads are skipped by extension first, then by a UTF-8 round-trip
// check. Both reasons are reported, never merged into one silent counter: a
// merged count cannot tell "binary asset, correctly ignored" apart from "text
// file dropped by a faulty heuristic".
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".webp",
  ".bmp",
  ".pdf",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".zip",
  ".gz",
  ".tgz",
  ".vsix",
  ".exe",
  ".dll",
  ".node",
  ".wasm",
  ".mp3",
  ".mp4",
  ".webm",
  ".ogg",
  ".class",
  ".jar",
]);

const TAB = 9;
const LF = 10;
const CR = 13;
const LAST_C0 = 0x1f;
const DEL = 0x7f;
const FIRST_C1 = 0x80;
const LAST_C1 = 0x9f;

/** C0 (minus TAB/LF/CR), DEL, and C1. C1 is included as a precaution: the same
 *  escape conversion applies to it, though that was never reproduced. */
function isControl(code) {
  if (code === TAB || code === LF || code === CR) return false;
  return code <= LAST_C0 || code === DEL || (code >= FIRST_C1 && code <= LAST_C1);
}

/** Tracked files plus untracked ones that .gitignore does not exclude. The
 *  untracked half matters most: a control byte lands when a file is written,
 *  and checking only the index would miss it until it is already staged. */
function listCandidateFiles(root) {
  try {
    const out = execFileSync(
      "git",
      ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { maxBuffer: 512 * 1024 * 1024 },
    );
    return out.toString("utf8").split("\0").filter(Boolean);
  } catch (e) {
    console.error(`[check-control-chars] git ls-files failed in ${root}: ${e.message}`);
    process.exit(2);
  }
}

const files = listCandidateFiles(repo);
const skipped = { binaryExtension: [], readError: [], notUtf8: [] };
const findings = [];
let scanned = 0;

for (const rel of files) {
  if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) {
    skipped.binaryExtension.push(rel);
    continue;
  }
  let buf;
  try {
    buf = fs.readFileSync(path.join(repo, rel));
  } catch (e) {
    skipped.readError.push(`${rel} (${e.code})`);
    continue;
  }
  const text = buf.toString("utf8");
  // A lossless UTF-8 round trip means the bytes really were UTF-8 text.
  if (Buffer.byteLength(text, "utf8") !== buf.length) {
    skipped.notUtf8.push(rel);
    continue;
  }
  scanned++;
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === LF) {
      line++;
      continue;
    }
    if (isControl(code)) {
      findings.push({ file: rel, line, code });
    }
  }
}

for (const f of findings) {
  console.error(
    `[check-control-chars] ${f.file}:${f.line} control character 0x${f.code.toString(16).padStart(2, "0")}`,
  );
}

const skipTotal =
  skipped.binaryExtension.length + skipped.readError.length + skipped.notUtf8.length;
console.log(
  `[check-control-chars] tracked=${files.length} scanned=${scanned} skipped=${skipTotal} findings=${findings.length}`,
);
for (const [reason, list] of Object.entries(skipped)) {
  if (list.length)
    console.log(`[check-control-chars]   skipped[${reason}] n=${list.length}: ${list.join(", ")}`);
}

if (findings.length) {
  console.error(
    "[check-control-chars] Control characters must not be committed. They are invisible in diffs and",
  );
  console.error(
    "[check-control-chars] usually arrive from an escape notation written as literal text. See",
  );
  console.error(
    "[check-control-chars] _projects/pi-studio-dev/project-notes/procedures/agent-write-safety.md",
  );
  process.exit(1);
}
