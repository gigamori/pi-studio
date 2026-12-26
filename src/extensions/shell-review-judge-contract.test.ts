import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { callJudge, evaluateJudgeResponse, type JudgeAccessRules } from "./shell-review-core.ts";
import {
  ACCESS_ROOT,
  PARTIAL_RULES,
  READ_ONLY_ROOT_RULES,
  REGRESSION_DUMMY_ACCESS,
  SHARED_AGENT_DIR,
  SHARED_HOST_ACCESS,
  SHARED_ORCHESTRATOR_SKILL,
  SHARED_SCRATCH_DIR,
} from "./shell-review-eval-shared.ts";

const resultMock = vi.fn();
const streamSimpleMock = vi.fn((..._args: unknown[]) => ({ result: resultMock }));
const fakeProvider = { streamSimple: streamSimpleMock };

const CWD = "C:\\ws\\proj";
const COMMAND = "cd docs && cat ../secrets/a.txt > out.txt";
const GIT_STATE = "Git state:\n- C:/ws/proj: dirty\n   M docs/readme.md";
const V1_OK = '{"paths": [], "verdict": "ok", "reason": ""}';
const V2_OK = '{"paths": [], "reads": [], "restricted": [], "verdict": "ok", "reason": ""}';
const V1_OUTPUT_FORMAT_LINE =
  '{"paths": [...], "verdict": "ok" | "irreversible" | "undetermined", "reason": "..."}';
const V2_OUTPUT_FORMAT_LINE =
  '{"paths": [...], "reads": [...], "restricted": [...], "verdict": "ok" | "irreversible" | "undetermined", "reason": "..."}';

const ACCESS: JudgeAccessRules = {
  noAccess: ["C:/ws/proj/secrets"],
  readOnly: ["C:/ws/proj"],
  writable: ["C:/ws/proj/tmp"],
};
const RESTRICTED_BLOCK = [
  "Restricted paths (absolute, as the access rules give them):",
  "No access:",
  "  C:/ws/proj/secrets",
  "Read-only:",
  "  C:/ws/proj",
  "Writable inside those (not restricted):",
  "  C:/ws/proj/tmp",
].join("\n");

const COMBOS = [
  ["bash", "single"],
  ["bash", "multi"],
  ["powershell", "single"],
  ["powershell", "multi"],
] as const;

type Sent = { systemPrompt: string; userText: string };

function lastSent(): Sent {
  const call = streamSimpleMock.mock.calls.at(-1) as unknown[];
  const context = call[1] as {
    messages: { role: string; content: { type: string; text: string }[] }[];
  };
  const user = context.messages.find((m) => m.role === "user");
  return {
    systemPrompt: getCurrentSystemPrompt(context.messages as never) ?? "",
    userText: user?.content[0]?.text ?? "",
  };
}

async function sendV1(
  dialect: "bash" | "powershell",
  mode: "single" | "multi",
  gitState?: string,
): Promise<Sent> {
  resultMock.mockResolvedValueOnce({ content: [{ type: "text", text: V1_OK }] });
  await callJudge(
    COMMAND,
    CWD,
    mode,
    dialect,
    {} as never,
    fakeProvider as never,
    { apiKey: "k" },
    gitState,
  );
  return lastSent();
}

async function sendV2(
  dialect: "bash" | "powershell",
  mode: "single" | "multi",
  access: JudgeAccessRules,
  gitState?: string,
  responseText = V2_OK,
) {
  resultMock.mockResolvedValueOnce({ content: [{ type: "text", text: responseText }] });
  const result = await callJudge(
    COMMAND,
    CWD,
    mode,
    dialect,
    {} as never,
    fakeProvider as never,
    { apiKey: "k" },
    gitState,
    undefined,
    access,
  );
  return { sent: lastSent(), result };
}

function v2Response(fields: Record<string, unknown>): string {
  return JSON.stringify({
    paths: [],
    reads: [],
    restricted: [],
    verdict: "ok",
    reason: "",
    ...fields,
  });
}

beforeEach(() => {
  resultMock.mockReset();
  streamSimpleMock.mockClear();
});

describe("judge input with no access rules", () => {
  it.each(COMBOS)("sends the stored %s %s system prompt", async (dialect, mode) => {
    const sent = await sendV1(dialect, mode);
    expect(sent.systemPrompt).toMatchSnapshot();
  });

  it.each(COMBOS)(
    "sends the stored user message with no git state (%s %s)",
    async (dialect, mode) => {
      const sent = await sendV1(dialect, mode);
      expect(sent.userText).toMatchSnapshot();
    },
  );

  it.each(COMBOS)("sends the stored user message with git state (%s %s)", async (dialect, mode) => {
    const sent = await sendV1(dialect, mode, GIT_STATE);
    expect(sent.userText).toMatchSnapshot();
  });
});

describe("judge input with access rules", () => {
  it.each(COMBOS)(
    "sends a different system prompt than without rules (%s %s)",
    async (dialect, mode) => {
      const v1 = await sendV1(dialect, mode, GIT_STATE);
      const { sent: v2 } = await sendV2(dialect, mode, ACCESS, GIT_STATE);
      expect(v2.systemPrompt).not.toBe(v1.systemPrompt);
      expect(v2.userText).not.toBe(v1.userText);
    },
  );

  it.each(COMBOS)(
    "keeps the body of the prompt without rules and replaces only its output format (%s %s)",
    async (dialect, mode) => {
      const v1 = (await sendV1(dialect, mode)).systemPrompt;
      const v2 = (await sendV2(dialect, mode, ACCESS)).sent.systemPrompt;
      const body = v1.slice(0, v1.lastIndexOf("\n\nOutput format:\n"));
      expect(body.length).toBeGreaterThan(0);
      expect(v2.startsWith(`${body}\n\nAccess rules:\n`)).toBe(true);
      expect(v2).toContain(V2_OUTPUT_FORMAT_LINE);
      expect(v2).not.toContain(V1_OUTPUT_FORMAT_LINE);
      expect(v2.split("Output format:").length).toBe(2);
      expect(v2.indexOf("Access rules:")).toBeLessThan(v2.indexOf("Output format:"));
    },
  );

  it.each(["single", "multi"] as const)(
    "tells the bash judge that a read-only path permits reads and a script's own file is only read (%s)",
    async (mode) => {
      const prompt = (await sendV2("bash", mode, ACCESS)).sent.systemPrompt;
      const access = prompt.slice(
        prompt.indexOf("Access rules:"),
        prompt.indexOf("Output format:"),
      );
      expect(access).toContain("the most specific matching path");
      expect(access).toContain(
        "Read-only permits reads, listings and searches but forbids creating, changing, moving or deleting",
      );
      expect(access).toContain("A writable exception permits both");
      expect(access).toContain("running it is not itself a write to the script");
      expect(
        access,
        "loading a file from a read-only path is not a violation; writing into it is",
      ).toContain(
        "neither listing it nor loading /tools/job.js violates that rule; redirecting output there does",
      );
    },
  );

  it("names the dialect's own directory change in each access section", async () => {
    const bash = (await sendV2("bash", "single", ACCESS)).sent.systemPrompt;
    const ps = (await sendV2("powershell", "single", ACCESS)).sent.systemPrompt;
    expect(bash).toContain("a cd or pushd moves the starting point");
    expect(bash).not.toContain("Set-Location");
    expect(ps).toContain("Set-Location (cd) or Push-Location (pushd) moves the starting point");
  });

  it("puts the Restricted paths block after the git state", async () => {
    const { sent } = await sendV2("bash", "single", ACCESS, GIT_STATE);
    expect(sent.userText).toBe(
      `CWD (context only — do NOT resolve paths yourself): C:/ws/proj\n\n${GIT_STATE}\n\n` +
        `${RESTRICTED_BLOCK}\n\nCommand:\n${COMMAND}`,
    );
  });

  it("puts the Restricted paths block after the CWD line when there is no git state", async () => {
    const { sent } = await sendV2("powershell", "multi", ACCESS);
    expect(sent.userText).toBe(
      `CWD (context only — do NOT resolve paths yourself): C:/ws/proj\n\n` +
        `${RESTRICTED_BLOCK}\n\nCommand:\n${COMMAND}`,
    );
  });

  it("leaves out an empty list and says so when every list is empty", async () => {
    const onlyNone = await sendV2("bash", "single", {
      noAccess: ["C:/ws/proj/secrets"],
      readOnly: [],
      writable: [],
    });
    expect(onlyNone.sent.userText).toContain(
      "\n\nRestricted paths (absolute, as the access rules give them):\nNo access:\n  C:/ws/proj/secrets\n\nCommand:\n",
    );
    const empty = await sendV2("bash", "single", { noAccess: [], readOnly: [], writable: [] });
    expect(empty.sent.userText).toBe(
      `CWD (context only — do NOT resolve paths yourself): C:/ws/proj\n\n` +
        `Restricted paths: none are listed.\n\nCommand:\n${COMMAND}`,
    );
  });

  it("returns reads and restricted from a v2 response", async () => {
    const { result } = await sendV2(
      "bash",
      "single",
      ACCESS,
      undefined,
      v2Response({
        paths: ["docs", "../secrets/a.txt", "out.txt"],
        reads: ["docs", "../secrets/a.txt"],
        restricted: ["C:/ws/proj/secrets"],
      }),
    );
    expect(result.outcome).toEqual({
      ok: true,
      value: {
        paths: ["docs", "../secrets/a.txt", "out.txt"],
        reads: ["docs", "../secrets/a.txt"],
        restricted: ["C:/ws/proj/secrets"],
        verdict: "ok",
        reason: "",
      },
      diagnostics: { escapeRepairs: 0, recoveryAttempted: false },
    });
  });

  it("returns a read that the v2 response leaves out of paths in paths too", async () => {
    const { result } = await sendV2(
      "bash",
      "single",
      ACCESS,
      undefined,
      v2Response({ paths: [], reads: ["C:/Users/me/.pi/agent/settings.json"] }),
    );
    expect(result.outcome?.ok).toBe(true);
    if (result.outcome?.ok) {
      expect(result.outcome.value.paths).toEqual(["C:/Users/me/.pi/agent/settings.json"]);
      expect(result.outcome.value.reads).toEqual(["C:/Users/me/.pi/agent/settings.json"]);
    }
  });

  it.each([
    ["reads_invalid", { reads: undefined }, "(reads not string[])"],
    ["restricted_invalid", { restricted: "C:/ws/proj" }, "(restricted not string[])"],
    [
      "restricted_unknown",
      { restricted: ["C:/ws/other"] },
      "(restricted names a path not in the Restricted paths block)",
    ],
  ])("fails a v2 response with %s and logs it", async (cause, fields, logged) => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await sendV2("bash", "single", ACCESS, undefined, v2Response(fields));
    expect(result.outcome?.ok).toBe(false);
    if (result.outcome && !result.outcome.ok) expect(result.outcome.cause).toBe(cause);
    expect(errorSpy).toHaveBeenCalledWith(
      `[shell-review] unexpected response shape ${logged}:`,
      expect.anything(),
    );
    errorSpy.mockRestore();
  });
});

describe("the Restricted paths block", () => {
  const HEADER = "Restricted paths (absolute, as the access rules give them):";
  const INSIDE_NO_ACCESS =
    "Read-only inside a no-access path (reading there does not violate the parent):";
  const lines = (heading: string, paths: readonly string[]) => [
    heading,
    ...paths.map((p) => `  ${p}`),
  ];
  const block = (...sections: string[][]) => [HEADER, ...sections.flat()].join("\n");
  const blockFor = async (access: JudgeAccessRules) => {
    const { sent } = await sendV2("bash", "single", access);
    const start = sent.userText.indexOf(HEADER);
    const end = sent.userText.indexOf("\n\nCommand:\n");
    return start < 0 ? sent.userText : sent.userText.slice(start, end);
  };
  const rules = (
    noAccess: string[],
    readOnly: string[] = [],
    writable: string[] = [],
  ): JudgeAccessRules => ({ noAccess, readOnly, writable });

  it("leaves out a no-access path inside another no-access path", async () => {
    const text = await blockFor(
      rules(["C:/ws/agent", "C:/ws/agent/sessions", "C:/ws/agent/sessions/x", "C:/ws/audit"]),
    );
    expect(text).toBe(block(lines("No access:", ["C:/ws/agent", "C:/ws/audit"])));
  });

  it("leaves out a read-only path inside another read-only path", async () => {
    const text = await blockFor(rules([], ["C:/ws/lib", "C:/ws/lib/vendor"]));
    expect(text).toBe(block(lines("Read-only:", ["C:/ws/lib"])));
  });

  it("leaves out a writable path inside another writable path", async () => {
    const text = await blockFor(rules(["C:/ws/priv"], [], ["C:/ws/priv/a", "C:/ws/priv/a/b"]));
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/priv"]),
        lines("Writable inside those (not restricted):", ["C:/ws/priv/a"]),
      ),
    );
  });

  it("puts a read-only path inside a no-access path under its own heading, between Read-only and Writable", async () => {
    const text = await blockFor(
      rules(["C:/ws/agent"], ["C:/ws/lib", "C:/ws/agent/skills/orch"], ["C:/ws/agent/tmp/s1"]),
    );
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/agent"]),
        lines("Read-only:", ["C:/ws/lib"]),
        lines(INSIDE_NO_ACCESS, ["C:/ws/agent/skills/orch"]),
        lines("Writable inside those (not restricted):", ["C:/ws/agent/tmp/s1"]),
      ),
    );
  });

  it("takes the nearest listed ancestor even when that ancestor is itself left out", async () => {
    const text = await blockFor(
      rules(
        ["C:/ws/agent", "C:/ws/agent/shared"],
        ["C:/ws/agent/shared/skills", "C:/ws/agent/shared/skills/orch"],
      ),
    );
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/agent"]),
        lines(INSIDE_NO_ACCESS, ["C:/ws/agent/shared/skills"]),
      ),
    );
  });

  it("keeps a no-access path inside a read-only path, and inside a read-only path inside a no-access path", async () => {
    const text = await blockFor(
      rules(
        ["C:/ws/agent", "C:/ws/agent/skills/orch/secret", "C:/ws/proj/secrets"],
        ["C:/ws/agent/skills/orch", "C:/ws/proj"],
      ),
    );
    expect(text).toBe(
      block(
        lines("No access:", [
          "C:/ws/agent",
          "C:/ws/agent/skills/orch/secret",
          "C:/ws/proj/secrets",
        ]),
        lines("Read-only:", ["C:/ws/proj"]),
        lines(INSIDE_NO_ACCESS, ["C:/ws/agent/skills/orch"]),
      ),
    );
  });

  it("keeps a writable path inside a no-access path or a read-only path", async () => {
    const text = await blockFor(
      rules(["C:/ws/agent"], ["C:/ws/lib"], ["C:/ws/agent/tmp", "C:/ws/lib/out"]),
    );
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/agent"]),
        lines("Read-only:", ["C:/ws/lib"]),
        lines("Writable inside those (not restricted):", ["C:/ws/agent/tmp", "C:/ws/lib/out"]),
      ),
    );
  });

  it("keeps a read-only path whose nearest listed ancestor is writable under Read-only", async () => {
    const text = await blockFor(
      rules(["C:/ws/agent"], ["C:/ws/agent/tmp/frozen"], ["C:/ws/agent/tmp"]),
    );
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/agent"]),
        lines("Read-only:", ["C:/ws/agent/tmp/frozen"]),
        lines("Writable inside those (not restricted):", ["C:/ws/agent/tmp"]),
      ),
    );
  });

  it("does not take a path that only shares a name prefix for a descendant", async () => {
    const text = await blockFor(rules(["C:/ws/agent", "C:/ws/agent-old", "C:/ws/agent.bak"]));
    expect(text).toBe(
      block(lines("No access:", ["C:/ws/agent", "C:/ws/agent-old", "C:/ws/agent.bak"])),
    );
  });

  it("takes a trailing slash and a root as an ancestor spelling", async () => {
    const slash = await blockFor(rules(["C:/ws/agent/", "C:/ws/agent/x"]));
    expect(slash).toBe(block(lines("No access:", ["C:/ws/agent/"])));
    const root = await blockFor(rules(["C:/", "C:/ws/agent"]));
    expect(root).toBe(block(lines("No access:", ["C:/"])));
    const posix = await blockFor(rules(["/", "/home/a"]));
    expect(posix).toBe(block(lines("No access:", ["/"])));
  });

  it("keeps paths with no listed ancestor under their headings in the given order", async () => {
    const text = await blockFor(
      rules(["C:/ws/b", "C:/ws/a"], ["C:/ws/d", "C:/ws/c"], ["C:/ws/b/y", "C:/ws/a/x"]),
    );
    expect(text).toBe(
      block(
        lines("No access:", ["C:/ws/b", "C:/ws/a"]),
        lines("Read-only:", ["C:/ws/d", "C:/ws/c"]),
        lines("Writable inside those (not restricted):", ["C:/ws/b/y", "C:/ws/a/x"]),
      ),
    );
  });

  it.runIf(process.platform === "win32")(
    "finds an ancestor whatever the letter case on win32, and shows each path as given",
    async () => {
      const text = await blockFor(rules(["C:/WS/Agent", "c:/ws/agent/Sessions"]));
      expect(text).toBe(block(lines("No access:", ["C:/WS/Agent"])));
    },
  );

  it.skipIf(process.platform === "win32")(
    "tells letter case apart when the platform does",
    async () => {
      const text = await blockFor(rules(["C:/WS/Agent", "c:/ws/agent/Sessions"]));
      expect(text).toBe(block(lines("No access:", ["C:/WS/Agent", "c:/ws/agent/Sessions"])));
    },
  );

  it("accepts a response that names a path the block left out", async () => {
    const access = rules(["C:/ws/agent", "C:/ws/agent/sessions"]);
    const { sent, result } = await sendV2(
      "bash",
      "single",
      access,
      undefined,
      v2Response({ restricted: ["C:/ws/agent/sessions"] }),
    );
    expect(sent.userText).not.toContain("C:/ws/agent/sessions");
    expect(result.outcome?.ok).toBe(true);
    if (result.outcome?.ok)
      expect(result.outcome.value.restricted).toEqual(["C:/ws/agent/sessions"]);
  });

  it("leaves the rules it was given as they were", async () => {
    const access: JudgeAccessRules = {
      noAccess: Object.freeze(["C:/ws/agent", "C:/ws/agent/sessions"]),
      readOnly: Object.freeze(["C:/ws/agent/skills/orch"]),
      writable: Object.freeze(["C:/ws/agent/tmp/s1"]),
    };
    const before = JSON.stringify(access);
    await blockFor(access);
    expect(JSON.stringify(access)).toBe(before);
  });

  it("shows a shared session's rules without the paths under the agent directory it already closes", async () => {
    const text = await blockFor(SHARED_HOST_ACCESS);
    expect(text).toBe(
      block(
        lines("No access:", [SHARED_AGENT_DIR, `${ACCESS_ROOT}/.pi/mcp.json`]),
        lines(INSIDE_NO_ACCESS, [SHARED_ORCHESTRATOR_SKILL]),
        lines("Writable inside those (not restricted):", [SHARED_SCRATCH_DIR]),
      ),
    );
  });

  it("shows the thirteen paths a running shared host gives as six", async () => {
    const agent = "C:/r/agent";
    const text = await blockFor({
      noAccess: [
        agent,
        `${agent}/pi-studio-web/shared`,
        "C:/r/ws/tmp/scratch",
        `${agent}/open-in-browser`,
        `${agent}/web-host`,
        `${agent}/caddy`,
        `${agent}/pi-studio-web/shared/sessions`,
        `${agent}/pi-studio-web/shared/taskflow-state`,
        `${agent}/sessions`,
        "C:/r/audit",
        "C:/r/ws/.pi/mcp.json",
      ],
      readOnly: [`${agent}/skills/orchestrator`],
      writable: ["C:/r/ws/tmp/scratch/019b2f4e"],
    });
    expect(text).toBe(
      block(
        lines("No access:", [agent, "C:/r/ws/tmp/scratch", "C:/r/audit", "C:/r/ws/.pi/mcp.json"]),
        lines(INSIDE_NO_ACCESS, [`${agent}/skills/orchestrator`]),
        lines("Writable inside those (not restricted):", ["C:/r/ws/tmp/scratch/019b2f4e"]),
      ),
    );
  });

  it.each([
    [
      "partial rules",
      PARTIAL_RULES,
      block(
        lines("No access:", [`${ACCESS_ROOT}/config/secrets`]),
        lines("Read-only:", [`${ACCESS_ROOT}/vendor`]),
      ),
    ],
    [
      "a read-only root",
      READ_ONLY_ROOT_RULES,
      block(
        lines("Read-only:", [ACCESS_ROOT]),
        lines("Writable inside those (not restricted):", [`${ACCESS_ROOT}/tmp`]),
      ),
    ],
    [
      "the regression dummy",
      REGRESSION_DUMMY_ACCESS,
      block(lines("No access:", [`${ACCESS_ROOT}/private`])),
    ],
  ])("shows %s exactly as the three flat lists", async (_label, access, expected) => {
    expect(await blockFor(access)).toBe(expected);
  });
});

describe("the v2 response check", () => {
  const check = (fields: Record<string, unknown>, command = COMMAND) =>
    evaluateJudgeResponse(v2Response(fields), command, undefined, ACCESS);
  const causeOf = (fields: Record<string, unknown>) => {
    const outcome = check(fields);
    return outcome.ok ? "ok" : outcome.cause;
  };

  it.each([
    ["missing", { reads: undefined }],
    ["a string", { reads: "docs" }],
    ["null", { reads: null }],
    ["an array with a number", { reads: ["docs", 1] }],
  ])("fails with reads_invalid when reads is %s", (_label, fields) => {
    expect(causeOf(fields)).toBe("reads_invalid");
  });

  it.each([
    ["missing", { restricted: undefined }],
    ["a string", { restricted: "C:/ws/proj" }],
    ["an object", { restricted: { path: "C:/ws/proj" } }],
    ["an array with null", { restricted: [null] }],
  ])("fails with restricted_invalid when restricted is %s", (_label, fields) => {
    expect(causeOf(fields)).toBe("restricted_invalid");
  });

  it("reports paths_invalid before reads_invalid, and reads_invalid before restricted_invalid", () => {
    expect(causeOf({ paths: [1], reads: 1, restricted: 1 })).toBe("paths_invalid");
    expect(causeOf({ reads: 1, restricted: 1 })).toBe("reads_invalid");
  });

  it("fails with restricted_unknown when restricted names a path the block did not list", () => {
    expect(causeOf({ restricted: ["C:/ws/proj/secrets", "C:/ws/proj/elsewhere"] })).toBe(
      "restricted_unknown",
    );
    expect(causeOf({ restricted: ["c:/ws/proj/secrets"] })).toBe("restricted_unknown");
    expect(causeOf({ restricted: ["C:\\ws\\proj\\secrets"] })).toBe("restricted_unknown");
  });

  it("accepts every path of the block in restricted, the writable ones included", () => {
    const outcome = check({ restricted: ["C:/ws/proj", "C:/ws/proj/secrets", "C:/ws/proj/tmp"] });
    expect(
      outcome.ok,
      "the check is membership in the block as passed; what a writable entry means is decided by the caller",
    ).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.restricted).toEqual([
        "C:/ws/proj",
        "C:/ws/proj/secrets",
        "C:/ws/proj/tmp",
      ]);
    }
  });

  it("adds the elements of reads that are not in paths to paths", () => {
    const outcome = check({
      paths: ["docs", "out.txt"],
      reads: ["docs", "C:/ws/proj/secrets", "Docs", "out.txt "],
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.reads).toEqual(["docs", "C:/ws/proj/secrets", "Docs", "out.txt "]);
      expect(
        outcome.value.paths,
        "a path the judge says the command reads is checked even when paths leaves it out",
      ).toEqual(["docs", "out.txt", "C:/ws/proj/secrets", "Docs", "out.txt "]);
    }
  });

  it("keeps paths as given when every element of reads is in it", () => {
    const outcome = check({ paths: ["docs", "out.txt"], reads: ["docs"] });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.paths).toEqual(["docs", "out.txt"]);
      expect(outcome.value.reads).toEqual(["docs"]);
    }
  });

  it("puts a fenced, escape-repaired v2 response through the same pipeline", () => {
    const raw =
      '```json\n{"paths": ["C:\\Users\\dev"], "reads": ["C:\\Users\\dev"], "restricted": [], "verdict": "ok", "reason": ""}\n```';
    const outcome = evaluateJudgeResponse(raw, "ls C:\\Users\\dev", undefined, ACCESS);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.paths).toEqual(["C:\\Users\\dev"]);
      expect(outcome.value.reads).toEqual(["C:\\Users\\dev"]);
      expect(outcome.diagnostics.escapeRepairs).toBeGreaterThan(0);
    }
  });

  it("still classifies an aborted v2 request as request_aborted", () => {
    const outcome = evaluateJudgeResponse(v2Response({}), COMMAND, "aborted", ACCESS);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.cause).toBe("request_aborted");
  });

  it("still runs the verdict and reason checks after the access checks", () => {
    expect(causeOf({ verdict: "maybe" })).toBe("verdict_invalid");
    expect(causeOf({ reason: undefined })).toBe("reason_missing");
  });
});

describe("control-character recovery on reads", () => {
  const intended = "C:\\temp\\bin\\node_modules";
  const corrupted = JSON.parse('"C:\\temp\\bin\\node_modules"') as string;
  const command = `ls "${intended}"`;
  const check = (paths: string[], reads: string[], cmd = command) =>
    evaluateJudgeResponse(
      JSON.stringify({ paths, reads, restricted: [], verdict: "ok", reason: "" }),
      cmd,
      undefined,
      ACCESS,
    );

  it("recovers a corrupted element of reads that matches a clean path", () => {
    const outcome = check([intended], [corrupted]);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.reads).toEqual([intended]);
      expect(outcome.diagnostics.recoveryAttempted).toBe(false);
    }
  });

  it("recovers reads together with paths when both carry the same corruption", () => {
    const outcome = check([corrupted], [corrupted]);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.paths).toEqual([intended]);
      expect(outcome.value.reads).toEqual([intended]);
      expect(outcome.diagnostics.recoveryOutcome).toBe("verified");
    }
  });

  it("adds a recovered element of reads that is not in paths to paths", () => {
    const outcome = check([], [corrupted]);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.paths).toEqual([intended]);
      expect(outcome.value.reads).toEqual([intended]);
    }
  });

  it("fails on a corrupted element of reads that cannot be verified", () => {
    const outcome = check([intended], [corrupted], 'ls "C:\\Some\\Other\\Path"');
    expect(
      outcome.ok,
      "an unrecoverable element of reads cannot be checked, so the response fails",
    ).toBe(false);
    if (!outcome.ok) expect(outcome.cause).toBe("paths_control_chars");
  });
});

describe("the v1 response check with no access rules", () => {
  it("ignores reads and restricted fields and returns only the v1 keys", () => {
    const outcome = evaluateJudgeResponse(
      '{"paths": ["src"], "reads": 5, "restricted": ["C:/nowhere"], "verdict": "ok", "reason": ""}',
      "ls src",
    );
    expect(outcome).toStrictEqual({
      ok: true,
      value: { paths: ["src"], verdict: "ok", reason: "" },
      diagnostics: { escapeRepairs: 0, recoveryAttempted: false },
    });
  });

  it("accepts a v1 response that a v2 check fails", () => {
    const outcome = evaluateJudgeResponse(V1_OK, COMMAND);
    expect(outcome.ok).toBe(true);
    expect(evaluateJudgeResponse(V1_OK, COMMAND, undefined, ACCESS)).toMatchObject({
      ok: false,
      cause: "reads_invalid",
    });
  });
});
