import { EventEmitter } from "node:events";
import path from "node:path";
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createXmlwfDecisionExtension } from "./xmlwf-decision.ts";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), exists: vi.fn(), realpath: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: mocks.exists,
  realpathSync: { native: mocks.realpath },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({ getAgentDir: () => "agent" }));

const step = "review-v2";
const runDir = path.resolve("run with spaces");
const scripts = path.join("agent", "skills", "xml-wf", "scripts");
const requestId = `${step}_d07`;
const digest = "a9".repeat(32);
const answerPath = path.join(runDir, "decisions", `${requestId}_answer.md`);
const view = {
  step,
  request_id: requestId,
  digest,
  kind: "choice",
  reason: "REASON_CANARY",
  question: "QUESTION_CANARY",
  answer_format: "FORMAT_CANARY",
  recommendation: 2,
  options: [
    { number: 1, text: "OPTION_ONE_CANARY" },
    { number: 2, text: "OPTION_TWO_CANARY" },
  ],
};
const heading = `${view.reason}\n\n${view.question}\n\n${view.answer_format}`;
const other = "Enter an alternative";
const labels = ["1. OPTION_ONE_CANARY", "2. OPTION_TWO_CANARY (recommended)"];
const reply = (line: string) => ({
  content: [{ type: "text", text: `wfrun-decision: ${line}` }],
  details: {},
});

function respond(code: number, output: string | Buffer) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    kill: vi.fn(),
  });
  mocks.spawn.mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.stdout.emit("data", Buffer.from(output));
      child.emit("close", code);
    });
    return child;
  });
  return child;
}

function respondView(overrides = {}) {
  return respond(0, JSON.stringify({ ...view, ...overrides }) + "\n");
}

function respondAnswered() {
  return respond(0, `wfrun-decision: answered ${answerPath}\r\n`);
}

function setup(hasUI = true) {
  const registerTool = vi.fn<(definition: ToolDefinition) => void>();
  createXmlwfDecisionExtension()({ registerTool } as never);
  const tool = registerTool.mock.calls[0]![0];
  const select = vi.fn<ExtensionToolContext["ui"]["select"]>().mockResolvedValue(labels[1]);
  const editor = vi.fn<ExtensionToolContext["ui"]["editor"]>();
  const ctx = { hasUI, ui: { select, editor } } as unknown as ExtensionToolContext;
  return {
    tool,
    select,
    editor,
    execute: (signal?: AbortSignal, dir = runDir) =>
      tool.execute("id", { runDir: dir, step }, signal, undefined, ctx),
  };
}

const command = (...args: string[]) => [
  "run",
  "--no-project",
  "python",
  "-P",
  "-m",
  "wfrun",
  ...args,
];
const save = (option: string, ...extra: string[]) =>
  command(
    "decision-answer",
    runDir,
    step,
    "--request",
    requestId,
    "--digest",
    digest,
    "--option",
    option,
    ...extra,
  );

beforeEach(() => {
  mocks.spawn.mockReset().mockImplementation(() => {
    throw new Error("unexpected spawn");
  });
  mocks.exists.mockReset().mockReturnValue(true);
  mocks.realpath.mockReset().mockReturnValue(runDir);
});

describe("xml-wf decision tool", () => {
  it("takes only the run directory and step from the model", () => {
    const { tool } = setup();
    expect(tool.name).toBe("xmlwf_present_decision");
    expect(tool.parameters).toMatchObject({
      properties: { runDir: { type: "string" }, step: { type: "string" } },
      required: ["runDir", "step"],
      additionalProperties: false,
    });
    expect(Object.keys((tool.parameters as unknown as { properties: object }).properties)).toEqual([
      "runDir",
      "step",
    ]);
  });

  it("shows the recommendation and writes the selected option with the request ID and digest", async () => {
    const lookup = respondView();
    const write = respondAnswered();
    const { execute, select, editor } = setup();
    const { signal } = new AbortController();
    const alias = path.resolve("alias for run");

    expect(await execute(signal, alias)).toEqual(reply(`answered ${answerPath}`));
    expect(mocks.realpath).toHaveBeenCalledWith(alias);
    expect(mocks.exists).toHaveBeenCalledWith(path.join(scripts, "wfrun", "__main__.py"));
    expect(mocks.spawn).toHaveBeenNthCalledWith(
      1,
      "uv",
      command("decision-view", runDir, step),
      expect.objectContaining({ cwd: scripts, shell: false, signal }),
    );
    expect(mocks.spawn).toHaveBeenNthCalledWith(
      2,
      "uv",
      save("2"),
      expect.objectContaining({ signal }),
    );
    expect(select).toHaveBeenCalledWith(heading, [...labels, other], { signal });
    expect(lookup.stdin.end).toHaveBeenCalledWith("", "utf8");
    expect(write.stdin.end).toHaveBeenCalledWith("", "utf8");
    expect(editor).not.toHaveBeenCalled();
  });

  it.each(["none", "choice"])(
    "writes a %s free answer only through stdin and returns only the status",
    async (kind) => {
      respondView(kind === "none" ? { kind, options: [], recommendation: null } : {});
      const write = respondAnswered();
      const { execute, select, editor } = setup();
      const text = "日本語の回答\nANSWER_CANARY";
      select.mockResolvedValue(other);
      editor.mockResolvedValue(text);

      expect(await execute()).toEqual(reply(`answered ${answerPath}`));
      expect(select).toHaveBeenCalledTimes(kind === "choice" ? 1 : 0);
      expect(editor).toHaveBeenCalledWith(heading);
      expect(mocks.spawn.mock.calls[1]![1]).toEqual(save("none", "--text-file", "-"));
      expect(write.stdin.end).toHaveBeenCalledWith(text, "utf8");
    },
  );

  it("offers only the runner's numbered approval choices", async () => {
    respondView({ kind: "approval", recommendation: null });
    respondAnswered();
    const { execute, select, editor } = setup();
    select.mockResolvedValue(labels[0]);

    expect(await execute()).toEqual(reply(`answered ${answerPath}`));
    expect(select).toHaveBeenCalledWith(heading, [labels[0], "2. OPTION_TWO_CANARY"], {
      signal: undefined,
    });
    expect(editor).not.toHaveBeenCalled();
    expect(mocks.spawn.mock.calls[1]![1]).toEqual(save("1"));
  });

  it.each([undefined, "not an offered label"])(
    "does not save after the picker returns %s",
    async (choice) => {
      respondView();
      const { execute, select, editor } = setup();
      select.mockResolvedValue(choice);
      expect(await execute()).toEqual(reply("cancelled"));
      expect(editor).not.toHaveBeenCalled();
      expect(mocks.spawn).toHaveBeenCalledTimes(1);
    },
  );

  it.each([undefined, " \n "])(
    "does not save after a dismissed or blank editor (%j)",
    async (text) => {
      respondView({ kind: "none", options: [], recommendation: null });
      const { execute, editor } = setup();
      editor.mockResolvedValue(text);
      expect(await execute()).toEqual(reply("cancelled"));
      expect(mocks.spawn).toHaveBeenCalledTimes(1);
    },
  );

  it("does not save if the signal aborts while the editor is open", async () => {
    respondView({ kind: "none", options: [], recommendation: null });
    const { execute, editor } = setup();
    const controller = new AbortController();
    editor.mockImplementation(async () => {
      controller.abort();
      return "an answer";
    });
    expect(await execute(controller.signal)).toEqual(reply("cancelled"));
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it("rejects free text larger than the runner's UTF-8 byte limit", async () => {
    respondView({ kind: "none", options: [], recommendation: null });
    const { execute, editor } = setup();
    editor.mockResolvedValue("あ".repeat(21_846));
    expect(await execute()).toEqual(reply("error invalid-answer"));
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it("does not try to load the runner without UI", async () => {
    expect(await setup(false).execute()).toEqual(reply("unpresentable no-ui"));
    expect(mocks.exists).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("returns a runner error if the skill is missing", async () => {
    mocks.exists.mockReturnValue(false);
    expect(await setup().execute()).toEqual(reply("error runner"));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([
    "unpresentable no-pending",
    "unpresentable oversized",
    "unpresentable malformed",
    "unpresentable control-character",
    "error io",
    `exists ${answerPath}`,
  ])("passes through view exit 2 with %s without opening UI", async (line) => {
    respond(2, `wfrun-decision: ${line}\n`);
    const { execute, select, editor } = setup();
    expect(await execute()).toEqual(reply(line));
    expect(select).not.toHaveBeenCalled();
    expect(editor).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it.each(["error request-changed", "error invalid-answer", `exists ${answerPath}`])(
    "passes through answer exit 2 with %s without claiming success",
    async (line) => {
      respondView();
      respond(2, `wfrun-decision: ${line}\n`);
      expect(await setup().execute()).toEqual(reply(line));
    },
  );

  it.each([
    [0, `answered ${path.resolve("another run", "decisions", `${requestId}_answer.md`)}`],
    [0, `answered ${path.join(runDir, "decisions", `${step}_d08_answer.md`)}`],
    [0, `answered ${answerPath}\nANSWER_CANARY`],
    [0, `answered ${answerPath}\n`],
    [0, `answered ${answerPath}\u2028`],
    [2, `answered ${answerPath}`],
    [1, `answered ${answerPath}`],
    [2, "error ANSWER_CANARY"],
    [0, "error request-changed"],
  ])("does not forward unexpected answer output (exit %d, %s)", async (code, line) => {
    respondView();
    respond(code, `wfrun-decision: ${line}\n`);
    expect(await setup().execute()).toEqual(reply("error runner"));
  });

  it.each([
    [0, `wfrun-decision: answered ${answerPath}`],
    [2, `wfrun-decision: exists ${path.join(runDir, "decisions", "unrelated_d07_answer.md")}`],
    [2, JSON.stringify(view)],
    [0, JSON.stringify({ ...view, request_id: "unrelated_d07" })],
    [0, JSON.stringify({ ...view, digest: "wrong" })],
    [0, "not JSON: QUESTION_CANARY"],
  ])("rejects invalid view output without opening UI (exit %d, %s)", async (code, text) => {
    respond(code, text);
    const { execute, select, editor } = setup();
    expect(await execute()).toEqual(reply("error runner"));
    expect(select).not.toHaveBeenCalled();
    expect(editor).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });
});
