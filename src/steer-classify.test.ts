import { describe, expect, it } from "vitest";
import { classifySteer } from "./steer-classify.ts";

const BUILTIN = new Set(["model", "compact", "new", "fork", "checkpoint"]);
const EXTENSION = new Set(["handoff", "kanban"]);

describe("classifySteer", () => {
  it("enqueues plain (non-slash) text", () => {
    expect(classifySteer("just a message", "just a message", BUILTIN, EXTENSION)).toEqual({
      action: "enqueue",
      text: "just a message",
    });
  });

  it("enqueues the rewritten text when a skill rewrite fired (category A)", () => {
    expect(classifySteer("/mySkill do it", "/skill:mySkill do it", BUILTIN, EXTENSION)).toEqual({
      action: "enqueue",
      text: "/skill:mySkill do it",
    });
  });

  it("enqueues the rewritten text when a subagent rewrite fired (category A)", () => {
    const rewritten =
      'Use the subagent tool to delegate this task to the "planner" agent: refactor';
    expect(classifySteer("/@planner refactor", rewritten, BUILTIN, EXTENSION)).toEqual({
      action: "enqueue",
      text: rewritten,
    });
  });

  it("enqueues an already-prefixed /skill: command unchanged (SDK expands it, category A/D boundary)", () => {
    expect(
      classifySteer("/skill:mySkill do it", "/skill:mySkill do it", BUILTIN, EXTENSION),
    ).toEqual({ action: "enqueue", text: "/skill:mySkill do it" });
  });

  it("blocks a built-in command (category B)", () => {
    expect(classifySteer("/model", "/model", BUILTIN, EXTENSION)).toEqual({
      action: "block",
      name: "model",
    });
  });

  it("blocks a built-in command with args (category B)", () => {
    expect(classifySteer("/compact keep tests", "/compact keep tests", BUILTIN, EXTENSION)).toEqual(
      { action: "block", name: "compact" },
    );
  });

  it("blocks an EXEC-style built-in command", () => {
    expect(
      classifySteer("/checkpoint my-label", "/checkpoint my-label", BUILTIN, EXTENSION),
    ).toEqual({ action: "block", name: "checkpoint" });
  });

  it("blocks an extension command (category C)", () => {
    expect(classifySteer("/handoff notes", "/handoff notes", BUILTIN, EXTENSION)).toEqual({
      action: "block",
      name: "handoff",
    });
  });

  it("enqueues an unregistered slash command as literal text (category D)", () => {
    expect(classifySteer("/xyz something", "/xyz something", BUILTIN, EXTENSION)).toEqual({
      action: "enqueue",
      text: "/xyz something",
    });
  });

  it("enqueues a registered prompt command as literal text (SDK expands it, category A/D boundary)", () => {
    expect(classifySteer("/myprompt args", "/myprompt args", BUILTIN, EXTENSION)).toEqual({
      action: "enqueue",
      text: "/myprompt args",
    });
  });

  it.each(["./!date", '"./! notes.md"', '"/export"', "/ws/a.ts", "/tmp/", "src/a.ts"])(
    "enqueues the path %j: its name is no built-in or extension command",
    (text) => {
      expect(classifySteer(text, text, BUILTIN, EXTENSION)).toEqual({ action: "enqueue", text });
    },
  );

  it("still blocks the command a bare /export or /model would be", () => {
    expect(classifySteer("/model", "/model", BUILTIN, EXTENSION)).toMatchObject({
      action: "block",
    });
  });
});
