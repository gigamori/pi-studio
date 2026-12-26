import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { getAgentDir, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";

const PREFIX = "wfrun-decision: ";
const RUNNER_ERROR = PREFIX + "error runner";
const CANCELLED = PREFIX + "cancelled";
const OTHER = "Enter an alternative";
const NO_PENDING = PREFIX + "unpresentable no-pending";
const UNSAFE_LINE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const Params = Type.Object(
  { runDir: Type.String(), step: Type.String() },
  { additionalProperties: false },
);
const View = Type.Object({
  step: Type.String(),
  request_id: Type.String(),
  digest: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  reason: Type.String(),
  question: Type.String(),
  kind: Type.Union([Type.Literal("choice"), Type.Literal("none"), Type.Literal("approval")]),
  recommendation: Type.Union([Type.Integer(), Type.Null()]),
  answer_format: Type.String(),
  options: Type.Array(Type.Object({ number: Type.Integer(), text: Type.String() }), {
    maxItems: 20,
  }),
});

function runWfrun(scripts: string, args: string[], input: string, signal?: AbortSignal) {
  return new Promise<{ code: 0 | 2; text: string }>((resolve, reject) => {
    const child = spawn("uv", ["run", "--no-project", "python", "-P", "-m", "wfrun", ...args], {
      cwd: scripts,
      env: { ...process.env, PYTHONPATH: scripts, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" },
      shell: false,
      windowsHide: true,
      signal,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = () => {
      clearTimeout(timer);
      reject(new Error("wfrun failed"));
    };
    const stop = () => {
      fail();
      child.kill();
    };
    const timer = setTimeout(stop, 30_000);
    child.once("error", fail);
    child.stdout.on("data", (data: Buffer) => {
      size += data.length;
      if (size > 512 * 1024) stop();
      else chunks.push(data);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input, "utf8");
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && code !== 2) return fail();
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        resolve({ code, text: text.replace(/\r?\n$/, "") });
      } catch {
        fail();
      }
    });
  });
}

function isRequestId(id: string, step: string): boolean {
  const prefix = step + "_d";
  return id.startsWith(prefix) && /^[0-9]+$/u.test(id.slice(prefix.length));
}

function readView(text: string, step: string) {
  const view: unknown = JSON.parse(text);
  if (!Check(View, view) || view.step !== step || !isRequestId(view.request_id, step)) return;
  const count = view.options.length;
  if (
    view.options.some(({ number }, index) => number !== index + 1) ||
    (view.recommendation !== null && (view.recommendation < 1 || view.recommendation > count)) ||
    (view.kind === "none" && count !== 0) ||
    (view.kind === "choice" && count < 2) ||
    (view.kind === "approval" && (count !== 2 || view.recommendation !== null))
  )
    return;
  return view;
}

function status(
  { code, text }: Awaited<ReturnType<typeof runWfrun>>,
  runDir: string,
  step: string,
  requestId?: string,
): string {
  if (UNSAFE_LINE.test(text)) return RUNNER_ERROR;
  if (
    code === 2 &&
    /^wfrun-decision: (?:unpresentable (?:no-pending|oversized|malformed|control-character)|error (?:io|request-changed|invalid-answer))$/.test(
      text,
    )
  )
    return text;
  const label = code === 0 && requestId ? "answered" : code === 2 ? "exists" : undefined;
  if (!label || !text.startsWith(`${PREFIX}${label} `)) return RUNNER_ERROR;
  const target = text.slice(PREFIX.length + label.length + 1);
  const name = path.basename(target);
  const suffix = "_answer.md";
  const id = name.slice(0, -suffix.length);
  if (!name.endsWith(suffix) || !isRequestId(id, step) || (requestId && id !== requestId))
    return RUNNER_ERROR;
  return target === path.join(runDir, "decisions", name) ? text : RUNNER_ERROR;
}

export function createXmlwfDecisionExtension(): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "xmlwf_present_decision",
      label: "Workflow decision",
      description:
        "Show a pending xml-wf decision to the user without returning the question or answer to the model. Pass only the run directory and step ID reported by wfrun.",
      parameters: Params,
      executionMode: "sequential",
      async execute(_id, { runDir, step }, signal, _update, ctx) {
        const result = (text: string) => ({
          content: [{ type: "text" as const, text }],
          details: {},
        });
        if (!ctx.hasUI) return result(PREFIX + "unpresentable no-ui");
        if (signal?.aborted) return result(CANCELLED);
        const root = path.parse(runDir).root;
        if (
          !path.isAbsolute(runDir) ||
          UNSAFE_LINE.test(runDir) ||
          (process.platform === "win32" && /^[\\/]$/.test(root)) ||
          !/^[\p{L}\p{N}_.-]+$/u.test(step) ||
          step === "." ||
          step === ".."
        ) {
          return result(NO_PENDING);
        }
        const scripts = path.join(getAgentDir(), "skills", "xml-wf", "scripts");
        if (!existsSync(path.join(scripts, "wfrun", "__main__.py"))) return result(RUNNER_ERROR);
        try {
          // Pin the run directory before presentation, including when runDir is a symlink.
          const canonicalRunDir = realpathSync.native(runDir);
          if (UNSAFE_LINE.test(canonicalRunDir)) return result(NO_PENDING);
          const raw = await runWfrun(scripts, ["decision-view", canonicalRunDir, step], "", signal);
          if (signal?.aborted) return result(CANCELLED);
          if (raw.code === 2) return result(status(raw, canonicalRunDir, step));
          const view = readView(raw.text, step);
          if (!view) return result(RUNNER_ERROR);
          const heading = `${view.reason}\n\n${view.question}\n\n${view.answer_format}`;
          let option = "none";
          if (view.kind !== "none") {
            const labels = view.options.map(
              ({ number, text }) =>
                `${number}. ${text}${number === view.recommendation ? " (recommended)" : ""}`,
            );
            const choices = view.kind === "choice" ? [...labels, OTHER] : labels;
            const selected = await ctx.ui.select(heading, choices, { signal });
            if (signal?.aborted || selected === undefined || !choices.includes(selected))
              return result(CANCELLED);
            if (selected !== OTHER) option = String(view.options[labels.indexOf(selected)]!.number);
          }
          const text = option === "none" ? await ctx.ui.editor(heading) : undefined;
          if (signal?.aborted || (option === "none" && !text?.trim())) return result(CANCELLED);
          if (text && Buffer.byteLength(text, "utf8") > 65_536)
            return result(PREFIX + "error invalid-answer");
          const args = [
            "decision-answer",
            canonicalRunDir,
            step,
            "--request",
            view.request_id,
            "--digest",
            view.digest,
            "--option",
            option,
          ];
          if (option === "none") args.push("--text-file", "-");
          return result(
            status(
              await runWfrun(scripts, args, text ?? "", signal),
              canonicalRunDir,
              step,
              view.request_id,
            ),
          );
        } catch (err) {
          if (signal?.aborted) return result(CANCELLED);
          const code = (err as NodeJS.ErrnoException).code;
          return result(code === "ENOENT" || code === "ENOTDIR" ? NO_PENDING : RUNNER_ERROR);
        }
      },
    });
  };
}
