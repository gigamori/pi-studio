import { describe, expect, it } from "vitest";
import {
  forkBubbleText,
  reconstructSubagent,
  skillBubbleText,
  stripStateToken,
} from "./invocation-display.ts";
import { buildSubagentPrompt, rewriteAgentSlashCommand } from "./slash-rewrite.ts";

describe("stripStateToken", () => {
  it("strips a leading taskflow state token", () => {
    expect(stripStateToken("[state:019f5287-e609.json] check")).toBe("check");
    expect(stripStateToken("[state:abc.json]   check")).toBe("check");
  });
  it("leaves text without a leading state token unchanged", () => {
    expect(stripStateToken("check")).toBe("check");
    expect(stripStateToken("competition [state:x.json]")).toBe("competition [state:x.json]");
  });
});

describe("skillBubbleText", () => {
  it("prefixes /name and keeps args (create-skill: display == editText)", () => {
    const r = skillBubbleText("create-skill", "競馬予想スキルをつくる");
    expect(r.content).toBe("/create-skill 競馬予想スキルをつくる");
    expect(r.editText).toBe("/create-skill 競馬予想スキルをつくる");
  });
  it("keeps [state:] in display but strips it from editText (progress)", () => {
    const r = skillBubbleText("progress", "[state:019f5287.json] check");
    expect(r.content).toBe("/progress [state:019f5287.json] check");
    expect(r.editText).toBe("/progress check");
  });
  it("handles empty args", () => {
    expect(skillBubbleText("progress", "")).toEqual({
      content: "/progress",
      editText: "/progress",
    });
  });
});

describe("forkBubbleText", () => {
  it("builds /name args", () => {
    expect(forkBubbleText("run-sql", "select 1")).toBe("/run-sql select 1");
    expect(forkBubbleText("run-sql", "")).toBe("/run-sql");
  });
});

describe("reconstructSubagent", () => {
  it("round-trips /@agent task", () => {
    const instr = rewriteAgentSlashCommand("/@planner refactor the parser", true);
    expect(reconstructSubagent(instr)).toBe("/@planner refactor the parser");
  });

  it("round-trips /subagent with agent, task and options", () => {
    const instr = buildSubagentPrompt("planner do the thing --mode full --nested");
    expect(reconstructSubagent(instr)).toBe("/subagent planner do the thing --mode full --nested");
  });

  it("round-trips a /subagent where the first word is the agent", () => {
    const instr = buildSubagentPrompt("just do it");
    expect(reconstructSubagent(instr)).toBe("/subagent just do it");
  });

  it("recovers a --handoff quoted value and depth-limit", () => {
    const instr = buildSubagentPrompt('planner fix bug --handoff "prior context" --depth-limit 2');
    expect(reconstructSubagent(instr)).toBe(
      '/subagent planner fix bug --handoff "prior context" --depth-limit 2',
    );
  });

  it("returns undefined for genuine user prose (no false positive)", () => {
    expect(reconstructSubagent("Use the subagent tool when you need parallelism")).toBeUndefined();
    expect(reconstructSubagent("please refactor the parser")).toBeUndefined();
    expect(reconstructSubagent("/progress check")).toBeUndefined();
  });

  it("only matches the exact anchored template, not a prefix", () => {
    expect(
      reconstructSubagent(
        'Use the subagent tool to delegate this task to the "x" agent: do it. Also note: ...trailing',
      ),
    ).toBe("/@x do it. Also note: ...trailing");
  });
});
