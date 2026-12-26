import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Shared by the tests that build real git repositories. A test builds its repository once as a
// template and gives each test a copy, so the git processes that built it run once per file.

export interface GitTemplate {
  /** Copies the template to `dest` (a path that does not exist, or an empty directory) and returns `dest`. Builds the template on first use. */
  copyTo(dest: string): string;
  /** Removes the template's own directory. A no-op if it was never built. */
  dispose(): void;
}

export interface GitTemplateOptions {
  /** Directory that holds the template, which then goes away with it. Read when the template is built. */
  under?: () => string;
  /** Prefix of the directory made under the OS temp directory when `under` is not given. */
  prefix?: string;
}

let sequence = 0;

// `.git/worktrees/*/gitdir` and a linked worktree's `.git` file hold absolute paths, so a copy of
// a repository that has one would point back at the template.
function findWorktreeLink(dir: string): string | undefined {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === ".git") return full;
    if (!entry.isDirectory() || entry.name === "objects") continue;
    if (
      entry.name === "worktrees" &&
      fs
        .readdirSync(full, { withFileTypes: true })
        .some(
          (child) => child.isDirectory() && fs.existsSync(path.join(full, child.name, "gitdir")),
        )
    ) {
      return full;
    }
    const found = findWorktreeLink(full);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * `build` receives an empty directory and builds the template in it. It runs on the first
 * `copyTo`, so an environment a test file sets in `beforeAll` is already in force. A template that
 * holds a linked worktree is refused. If `build` throws, the partial template is removed and the
 * next `copyTo` builds again.
 */
export function gitTemplate(
  build: (dir: string) => void,
  options: GitTemplateOptions = {},
): GitTemplate {
  let dir: string | undefined;
  let owned = false;
  const ensure = (): string => {
    if (dir !== undefined) return dir;
    let made: string;
    let own: boolean;
    if (options.under) {
      made = path.join(options.under(), `template-${++sequence}`);
      fs.mkdirSync(made, { recursive: true });
      own = false;
    } else {
      made = fs.realpathSync.native(
        fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? "git-template-")),
      );
      own = true;
    }
    try {
      build(made);
      const link = findWorktreeLink(made);
      if (link !== undefined) {
        throw new Error(`A git template must not hold a linked worktree: ${link}`);
      }
    } catch (error) {
      fs.rmSync(made, { recursive: true, force: true });
      throw error;
    }
    dir = made;
    owned = own;
    return made;
  };
  return {
    copyTo(dest) {
      fs.cpSync(ensure(), dest, { recursive: true, preserveTimestamps: true });
      return dest;
    },
    dispose() {
      if (dir === undefined) return;
      if (owned) fs.rmSync(dir, { recursive: true, force: true });
      dir = undefined;
      owned = false;
    },
  };
}
