import { describe, expect, it, vi } from "vitest";
import { createAskUserExtension } from "./ask-user.ts";

const QUESTIONS = [
  {
    question: "Move the two tasks to done?",
    header: "Approve",
    options: [
      { label: "Yes, execute", description: "Apply the move" },
      { label: "No, cancel", description: "Stop without changes" },
    ],
    multiSelect: false,
  },
  {
    question: "Which files should be checked?",
    header: "Files",
    options: [
      { label: "src", description: "Sources" },
      { label: "docs", description: "Documents" },
    ],
    multiSelect: true,
  },
];

function registeredTool(askUser: (request: any) => Promise<any>): any {
  let tool: any;
  createAskUserExtension(askUser)({
    registerTool: (definition: unknown) => {
      tool = definition;
    },
  } as any);
  return tool;
}

const ctx = { sessionManager: { getSessionId: () => "session-1" } };

function run(tool: any, signal?: AbortSignal): Promise<any> {
  return tool.execute("call-1", { questions: QUESTIONS }, signal, undefined, ctx);
}

describe("the ask_user tool", () => {
  it("is registered as ask_user, declared to the model, and asks for at least one question with at least one option", () => {
    const tool = registeredTool(async () => null);

    expect(tool.name).toBe("ask_user");
    expect(tool.exposure ?? "direct").toBe("direct");
    expect(tool.parameters.properties.questions.minItems).toBe(1);
    expect(tool.parameters.properties.questions.items.properties.options.minItems).toBe(1);
    expect(tool.parameters.properties.questions.maxItems).toBeUndefined();
  });

  it("tells the model that an Other field is added and that closing without answers is not approval", () => {
    const tool = registeredTool(async () => null);

    expect(tool.description).toContain('"Other"');
    expect(tool.description).toContain("not approved");
  });

  it("asks the host for the session that runs it, with its tool call, its questions and its signal", async () => {
    const askUser = vi.fn(async () => [{ selected: ["Yes, execute"] }, { selected: [] }]);
    const tool = registeredTool(askUser);
    const signal = new AbortController().signal;

    await run(tool, signal);

    expect(askUser).toHaveBeenCalledWith({
      sessionId: "session-1",
      toolCallId: "call-1",
      questions: QUESTIONS,
      signal,
    });
  });

  it("returns the answers as JSON, one per question in order, with its header, question, labels and Other text", async () => {
    const tool = registeredTool(async () => [
      { selected: ["Yes, execute"] },
      { selected: ["src"], other: "and tests" },
    ]);

    const result = await run(tool);

    const expected = {
      answers: [
        {
          header: "Approve",
          question: "Move the two tasks to done?",
          selected: ["Yes, execute"],
        },
        {
          header: "Files",
          question: "Which files should be checked?",
          selected: ["src"],
          other: "and tests",
        },
      ],
    };
    expect(JSON.parse(result.content[0].text)).toEqual(expected);
    expect(result.details).toEqual(expected);
    expect(result.isError).toBeFalsy();
  });

  it("returns an error result that says the questions were not approved when the user closes them without answering", async () => {
    const tool = registeredTool(async () => null);

    const result = await run(tool);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not approved");
    expect(result.details).toEqual({ answers: null });
  });

  it("fails as aborted when its call is aborted", async () => {
    const controller = new AbortController();
    const tool = registeredTool(async () => {
      controller.abort();
      return null;
    });

    await expect(run(tool, controller.signal)).rejects.toThrow("aborted");
  });
});
