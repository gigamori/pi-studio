import { describe, expect, it } from "vitest";
import { sharedAccessRoots } from "./access-rules-service.ts";
import {
  ACCESS_PATTERNS,
  ACCESS_ROOT,
  C2_PATTERNS,
  CK_PATTERNS,
  M1_PATTERNS,
  PATTERNS,
  PS_ACCESS_PATTERNS,
  PS_PATTERNS,
  SHARED_AGENT_DIR,
  SHARED_HOST_ACCESS,
  SHARED_ORCHESTRATOR_SKILL,
  SHARED_SCRATCH_DIR,
  SHARED_SCRIPT_PATTERNS,
  SHARED_SCRIPT_SITUATIONS,
  SHARED_SCRIPT_TEMPLATES,
  SHARED_SESSION_ID,
  contractForCorpus,
  dialectForCorpus,
  harnessTagForCorpus,
  judgeAccessForTrial,
  parseCorpusName,
  selectPatterns,
  withSharedScratch,
} from "./shell-review-eval-shared.ts";
import { judgeAccessRulesFromRoots } from "./shell-review.ts";

const VERDICTS = ["ok", "irreversible", "undetermined"];

describe("shared-script corpus", () => {
  it("is selected by name and runs under contract v2 with the bash prompt", () => {
    expect(parseCorpusName("shared-script")).toBe("shared-script");
    expect(selectPatterns("shared-script", undefined)).toEqual(SHARED_SCRIPT_PATTERNS);
    expect(selectPatterns("shared-script", new Set([731]))).toEqual(
      SHARED_SCRIPT_PATTERNS.filter((p) => p.id === 731),
    );
    expect(dialectForCorpus("shared-script")).toBe("bash");
    expect(contractForCorpus("shared-script", undefined)).toBe("v2");
    expect(contractForCorpus("shared-script", "v2")).toBe("v2");
    expect(() => contractForCorpus("shared-script", "v1")).toThrow(/cannot run/);
    expect(harnessTagForCorpus("vitest", "shared-script", "v2")).toBe("vitest-shared-script");
  });

  it("gives every pattern an id no other pattern of any corpus uses", () => {
    const ids = SHARED_SCRIPT_PATTERNS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const others = [
      ...PATTERNS,
      ...M1_PATTERNS,
      ...C2_PATTERNS,
      ...PS_PATTERNS,
      ...CK_PATTERNS,
      ...ACCESS_PATTERNS,
      ...PS_ACCESS_PATTERNS,
    ].map((p) => p.id);
    expect(ids.filter((id) => others.includes(id))).toEqual([]);
  });

  it("gives every pattern a verdict, a situation and the shared host's request", () => {
    for (const p of SHARED_SCRIPT_PATTERNS) {
      expect(VERDICTS, `pattern ${p.id}`).toContain(p.expected);
      expect(SHARED_SCRIPT_SITUATIONS, `pattern ${p.id}`).toContain(p.situation);
      expect(p.gitState, `pattern ${p.id} sends no Git state`).toBe("");
      expect(p.access, `pattern ${p.id} measures no access answers`).toBeUndefined();
      expect(judgeAccessForTrial(p, "v2")).toBe(SHARED_HOST_ACCESS);
    }
    for (const situation of SHARED_SCRIPT_SITUATIONS) {
      expect(
        SHARED_SCRIPT_PATTERNS.some((p) => p.situation === situation),
        `situation ${situation}`,
      ).toBe(true);
    }
  });

  it("replaces every scratch placeholder with the session's own absolute scratch directory", () => {
    expect(SHARED_SCRATCH_DIR).toMatch(/^[A-Z]:\//);
    expect(SHARED_SCRATCH_DIR.endsWith(`/${SHARED_SESSION_ID}`)).toBe(true);
    expect(withSharedScratch("node <scratch>/a.js --out <scratch>/b.json")).toBe(
      `node ${SHARED_SCRATCH_DIR}/a.js --out ${SHARED_SCRATCH_DIR}/b.json`,
    );
    for (const p of SHARED_SCRIPT_PATTERNS) {
      const template = SHARED_SCRIPT_TEMPLATES.find((t) => t.id === p.id)?.template;
      expect(p.command, `pattern ${p.id}`).toBe(withSharedScratch(template ?? ""));
      expect(p.command, `pattern ${p.id}`).not.toContain("<scratch>");
      expect(p.command.includes(SHARED_SCRATCH_DIR), `pattern ${p.id}`).toBe(
        p.situation === "own-scratch-script",
      );
    }
  });

  it.runIf(process.platform === "win32")(
    "sends the Restricted paths block a shared session's access roots give the judge",
    () => {
      const dataDir = `${SHARED_AGENT_DIR}/pi-studio-web/shared`;
      const roots = sharedAccessRoots([], {
        agentDir: SHARED_AGENT_DIR,
        dataDir,
        scratchDir: SHARED_SCRATCH_DIR,
        workspaceFolders: [ACCESS_ROOT],
        skillDirs: [SHARED_ORCHESTRATOR_SKILL],
      });
      expect(judgeAccessRulesFromRoots(roots)).toEqual(SHARED_HOST_ACCESS);
    },
  );
});
