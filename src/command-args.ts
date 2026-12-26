import * as nodePath from "node:path";

/**
 * The path argument of `/export <path>` and `/import <path>`, read the way the pi CLI reads it
 * (`getPathCommandArgument`): a path in single or double quotes may contain spaces and ends at the
 * closing quote; an unquoted path ends at the first whitespace. `rest` is the text after the
 * command name. Returns `undefined` when there is no argument, or when a quote is not closed.
 */
export function parsePathArgument(rest: string): string | undefined {
  const args = rest.trimStart();
  if (!args) return undefined;
  const first = args[0];
  if (first === '"' || first === "'") {
    const close = args.indexOf(first, 1);
    if (close < 0) return undefined;
    return args.slice(1, close) || undefined;
  }
  const space = args.search(/\s/);
  return space < 0 ? args : args.slice(0, space);
}

/**
 * What `/export` writes for a chosen path, by the rule of the pi CLI: a name ending in `.jsonl`
 * (any case) is the session branch as JSONL, anything else is HTML. A name with no extension at
 * all gets `.html`, so the file opens as what it is.
 */
export function exportTargetForPath(path: string): { kind: "html" | "jsonl"; path: string } {
  const extension = nodePath.extname(path);
  if (extension.toLowerCase() === ".jsonl") return { kind: "jsonl", path };
  return { kind: "html", path: extension === "" ? `${path}.html` : path };
}

/**
 * Absolute form of a typed path. The extension host's own working directory is not the
 * workspace, so a relative path is taken from `cwd`, the session's working directory.
 */
export function resolveTypedPath(typed: string, cwd: string): string {
  return nodePath.resolve(cwd, typed);
}
