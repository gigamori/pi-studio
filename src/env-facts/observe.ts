import { execFile, type ExecFileException } from "node:child_process";
import { promises as fsp } from "node:fs";
import { shellFactFor } from "./shell.ts";
import type { EnvFacts, FactsTarget, MachineFacts } from "./types.ts";

/** PowerShell's cold start is slower than git's. */
const POWERSHELL_TIMEOUT_MS = 5000;

export type RunResult = { kind: "exit"; code: number; stdout: string } | { kind: "failed" };

export type RunFn = (
  file: string,
  args: string[],
  opts: { cwd?: string; timeoutMs: number },
) => Promise<RunResult>;

/** `null` when the path does not exist; any other error rejects. */
export type StatFn = (p: string) => Promise<{ dev: bigint; ino: bigint } | null>;

export interface ObserveDeps {
  run?: RunFn;
  stat?: StatFn;
}

/**
 * `execFile` with no shell. A timeout, a kill signal or a spawn error (binary missing, cwd
 * missing) is `failed`; a normal non-zero exit keeps its code so callers can tell "git says
 * unset" (exit 1) from "git could not answer".
 */
export const defaultRun: RunFn = (file, args, opts) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs, encoding: "utf8", windowsHide: true },
      (err, stdout) => {
        if (!err) {
          resolve({ kind: "exit", code: 0, stdout });
          return;
        }
        const e = err as ExecFileException;
        if (e.killed || e.signal || typeof e.code !== "number") {
          resolve({ kind: "failed" });
          return;
        }
        resolve({ kind: "exit", code: e.code, stdout });
      },
    );
  });

export const defaultStat: StatFn = async (p) => {
  try {
    const s = await fsp.stat(p, { bigint: true });
    return { dev: s.dev, ino: s.ino };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
};

/**
 * One probe's answer. `failed` means the probe could not answer (timeout, spawn error, an exit
 * code that is no answer, a throw), as opposed to answering that the fact does not exist or
 * cannot be told on this machine (`value` unset, `failed` false).
 */
interface Probed<T> {
  value: T | undefined;
  failed: boolean;
}

const answered = <T>(value: T | undefined): Probed<T> => ({ value, failed: false });
const unanswered = <T>(): Probed<T> => ({ value: undefined, failed: true });

/**
 * Swap the case of the last path segment that has a letter (the drive segment `C:` is never
 * touched). `null` when no segment qualifies, in which case the probe cannot run.
 */
export function flipCase(p: string): string | null {
  const parts = p.split(/([\\/])/);
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i] ?? "";
    if (i === 0 && /^[A-Za-z]:$/.test(part)) continue;
    if (part.toLowerCase() === part.toUpperCase()) continue;
    parts[i] = [...part]
      .map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
      .join("");
    return parts.join("");
  }
  return null;
}

async function probeCaseSensitive(stat: StatFn, dir: string): Promise<Probed<boolean>> {
  const flipped = flipCase(dir);
  if (flipped === null) return answered<boolean>(undefined);
  const original = await stat(dir);
  if (!original) return unanswered();
  const other = await stat(flipped);
  if (!other) return answered(true);
  if (original.ino === 0n || other.ino === 0n) return answered<boolean>(undefined);
  return answered(!(original.dev === other.dev && original.ino === other.ino));
}

async function probeCodePage(run: RunFn): Promise<Probed<number>> {
  const r = await run(
    "powershell",
    ["-NoProfile", "-Command", "[Console]::OutputEncoding.CodePage"],
    { timeoutMs: POWERSHELL_TIMEOUT_MS },
  );
  if (r.kind !== "exit" || r.code !== 0) return unanswered();
  const text = r.stdout.trim();
  if (!/^\d+$/.test(text)) return unanswered();
  const n = Number(text);
  return n > 0 ? answered(n) : unanswered();
}

/** A probe that throws is an unobserved fact, never a failure of the whole observation. */
async function safely<T>(fn: () => Promise<Probed<T>>): Promise<Probed<T>> {
  try {
    return await fn();
  } catch {
    return unanswered();
  }
}

/** The probe results for one combination, and whether every attempted probe answered. */
export interface Observation {
  machine: MachineFacts;
  complete: boolean;
}

export interface ObserveOptions {
  target: FactsTarget;
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** The session's working directory. It only keys the shared probe results. */
  cwd?: string;
  /** The bash path the bash tool resolves to, supplied by the caller (see `shellFactFor`). */
  shellPath?: string;
  /** A directory that exists, used for the case-sensitivity probe. Without it, no such fact. */
  agentDir?: string;
  deps?: ObserveDeps;
  /** When given, the process/filesystem probes are shared per (target, platform, cwd, agentDir). */
  cache?: FactsCache;
}

/** Probes for one (target, platform, cwd, agentDir) combination. Each fact fails on its own. */
async function observeMachine(
  opts: ObserveOptions,
  platform: NodeJS.Platform,
): Promise<Observation> {
  const run = opts.deps?.run ?? defaultRun;
  const stat = opts.deps?.stat ?? defaultStat;
  const { target, agentDir } = opts;

  const caseP = agentDir
    ? safely(() => probeCaseSensitive(stat, agentDir))
    : Promise.resolve(answered<boolean>(undefined));
  const codePageP =
    target !== "harness" && platform === "win32"
      ? safely(() => probeCodePage(run))
      : Promise.resolve(answered<number>(undefined));

  const [caseSensitive, codePage] = await Promise.all([caseP, codePageP]);
  const machine: MachineFacts = {};
  if (caseSensitive.value !== undefined) machine.caseSensitive = caseSensitive.value;
  if (codePage.value !== undefined) machine.codePage = codePage.value;
  return { machine, complete: !(caseSensitive.failed || codePage.failed) };
}

/**
 * Holds the probe results for the harness: one observation per (target, platform, cwd,
 * agentDir), so starting a child session does not start git again. The shell fact is not
 * cached; `observeFacts` recomputes it from the path it is given on every call.
 *
 * Only an observation in which every probe answered is kept. One that lost a fact to a timeout
 * (git's cold start on Windows can exceed its budget) is handed to the callers that were waiting
 * for it and then dropped, so the next caller observes again instead of inheriting the gap for
 * the life of the extension host.
 */
export class FactsCache {
  private readonly entries = new Map<string, Promise<Observation>>();

  get(key: string, produce: () => Promise<Observation>): Promise<Observation> {
    const hit = this.entries.get(key);
    if (hit) return hit;
    const pending = produce();
    this.entries.set(key, pending);
    const forget = () => {
      if (this.entries.get(key) === pending) this.entries.delete(key);
    };
    pending.then((observation) => {
      if (!observation.complete) forget();
    }, forget);
    return pending;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** The instance the extension host shares across sessions. */
export const sharedFactsCache = new FactsCache();

export async function observeFacts(opts: ObserveOptions): Promise<EnvFacts> {
  const platform = opts.platform ?? process.platform;
  const produce = () => observeMachine(opts, platform);
  const { machine } = opts.cache
    ? await opts.cache.get(
        JSON.stringify([opts.target, platform, opts.cwd ?? null, opts.agentDir ?? null]),
        produce,
      )
    : await produce();
  const facts: EnvFacts = { platform, ...machine };
  const shell = shellFactFor(platform, opts.shellPath);
  if (shell) facts.shell = shell;
  return facts;
}
