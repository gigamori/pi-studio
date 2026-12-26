// Refuse a build in a main checkout that its owner marked as shared.
//
// Where several sessions work on this repository in parallel, each in its own linked worktree, the
// main checkout is shared: a build there replaces the dist/ and the VSIX the others read. Observed
// 2026-11-11: a session verifying its change ran `pnpm build` in the main checkout and overwrote the
// dist/ another session was using.
//
// Opt-in: the guard acts only in a main checkout (`.git` is a directory) holding the marker file
// `.git/pi-studio-shared-checkout`, which its owner creates. A fresh clone, an unmarked main
// checkout, a linked worktree (`.git` is a file, so the marker cannot be seen) and a copy without
// git all build as before. PI_STUDIO_ALLOW_MAIN_CHECKOUT_BUILD=1 lets a build in a marked checkout
// through, for when the user asked for one. The check is by file type only, so it spawns no git.
//
// Callers: clean-dist.cjs, copy-assets.cjs and copy-vendor.cjs before they write dist/, and the
// `build-guard` plugin of rolldown.config.ts in every bundle's buildStart (which covers `pnpm dev`
// and a direct `rolldown -c`).

const fs = require("node:fs");
const path = require("node:path");

const ALLOW_ENV = "PI_STUDIO_ALLOW_MAIN_CHECKOUT_BUILD";
const SHARED_MARKER = "pi-studio-shared-checkout";

/** "main" when `root/.git` is a directory, "linked" when it is a file, "none" without one. */
function checkoutKind(root) {
  let stat;
  try {
    stat = fs.statSync(path.join(root, ".git"));
  } catch {
    return "none";
  }
  return stat.isDirectory() ? "main" : "linked";
}

/** Whether `root` is a main checkout holding the shared marker in its `.git/`. */
function isSharedMainCheckout(root) {
  return checkoutKind(root) === "main" && fs.existsSync(path.join(root, ".git", SHARED_MARKER));
}

/** The refusal message when a build may not run in `root`; undefined when it may. */
function buildRefusal(root, env = process.env) {
  if (!isSharedMainCheckout(root)) return undefined;
  if (env[ALLOW_ENV] === "1") return undefined;
  return [
    `[build-guard] refused: ${root} is a main checkout marked as shared (.git/${SHARED_MARKER}).`,
    "Parallel sessions use it, so a build here replaces the dist/ and the VSIX they read.",
    "Build in your own linked worktree (git worktree add) instead.",
    `If the user asked for a build in this checkout, set ${ALLOW_ENV}=1.`,
  ].join("\n");
}

/** Exits the process with code 1, before anything is written, when a build may not run in `root`. */
function assertBuildAllowed(root = path.join(__dirname, "..")) {
  const refusal = buildRefusal(root);
  if (refusal === undefined) return;
  console.error(refusal);
  process.exit(1);
}

module.exports = {
  ALLOW_ENV,
  SHARED_MARKER,
  assertBuildAllowed,
  buildRefusal,
  checkoutKind,
  isSharedMainCheckout,
};
