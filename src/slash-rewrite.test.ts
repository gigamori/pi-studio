import { describe, expect, it } from "vitest";
import {
  rewriteAgentSlashCommand,
  rewriteSkillSlashCommand,
  buildSubagentPrompt,
} from "./slash-rewrite.ts";

describe("rewriteAgentSlashCommand", () => {
  it("passes text through unchanged when subagent is disabled", () => {
    expect(rewriteAgentSlashCommand("/@planner do it", false)).toBe("/@planner do it");
    expect(rewriteAgentSlashCommand("/subagent planner do it", false)).toBe(
      "/subagent planner do it",
    );
  });

  it("rewrites /@agent task into a delegate instruction", () => {
    expect(rewriteAgentSlashCommand("/@planner refactor the parser", true)).toBe(
      'Use the subagent tool to delegate this task to the "planner" agent: refactor the parser',
    );
  });

  it("passes /@agent through unchanged when there is no task", () => {
    expect(rewriteAgentSlashCommand("/@planner", true)).toBe("/@planner");
    expect(rewriteAgentSlashCommand("/@planner   ", true)).toBe("/@planner   ");
  });

  it("passes a bare /subagent with no args through unchanged", () => {
    expect(rewriteAgentSlashCommand("/subagent   ", true)).toBe("/subagent   ");
  });

  it("builds a subagent-tool prompt from /subagent with agent + task", () => {
    expect(rewriteAgentSlashCommand("/subagent planner build the thing", true)).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "build the thing" }',
    );
  });

  it("passes non-slash text through unchanged", () => {
    expect(rewriteAgentSlashCommand("just a message", true)).toBe("just a message");
  });
});

describe("buildSubagentPrompt", () => {
  it("extracts --mode, --depth-limit and both --nested forms", () => {
    expect(buildSubagentPrompt("planner do it --mode inherit")).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", contextMode: "inherit" }',
    );
    expect(buildSubagentPrompt("planner do it --depth-limit 3")).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", depthLimit: 3 }',
    );
    expect(buildSubagentPrompt("planner do it --nested")).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", nested: true }',
    );
    expect(buildSubagentPrompt("planner do it --nested false")).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", nested: false }',
    );
  });

  it("extracts --handoff in both double- and single-quote forms", () => {
    expect(buildSubagentPrompt('planner do it --handoff "carry this"')).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", handoff: "carry this" }',
    );
    expect(buildSubagentPrompt("planner do it --handoff 'carry this'")).toBe(
      'Use the subagent tool with these parameters: { agent: "planner", task: "do it", handoff: "carry this" }',
    );
  });

  it("treats the whole input as task when there is no agent word", () => {
    expect(buildSubagentPrompt("dosomething")).toBe(
      'Use the subagent tool with these parameters: { task: "dosomething" }',
    );
  });
});

describe("rewriteSkillSlashCommand", () => {
  it("passes /skill:-prefixed text through unchanged", () => {
    expect(rewriteSkillSlashCommand("/skill:foo bar", ["foo"])).toBe("/skill:foo bar");
  });

  it("rewrites /name into /skill:name when name matches a loaded skill", () => {
    expect(rewriteSkillSlashCommand("/foo bar baz", ["foo", "other"])).toBe("/skill:foo bar baz");
  });

  it("passes /name through unchanged when name is not a known skill", () => {
    expect(rewriteSkillSlashCommand("/foo bar", ["other"])).toBe("/foo bar");
    expect(rewriteSkillSlashCommand("/foo bar", [])).toBe("/foo bar");
  });

  it("passes non-slash text through unchanged", () => {
    expect(rewriteSkillSlashCommand("plain text", ["foo"])).toBe("plain text");
  });
});
