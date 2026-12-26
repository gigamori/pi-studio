import type {
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierResult,
} from "@earendil-works/pi-ai";
import type { DecisionClassifyContext, DecisionModelsConfig } from "@gigamori/pi-decision-models";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDeciderState,
  callDecider,
  classifyShellReview,
  DEFAULT_DECIDER_THRESHOLD,
  DEFAULT_DECIDER_TIMEOUT_SECONDS,
  deciderEndpoint,
  deciderFailureReason,
  deciderHits,
  deciderPublic,
  deciderServerNote,
  hitLine,
  MEASURED_DECIDER_MODEL,
  parseDeciderSettings,
  ruleHits,
  SHELL_REVIEW_ROLE,
} from "./shell-review-decider.ts";
import {
  ADOPTED_PROFILE,
  type DeciderProfile,
  type DeciderQuestion,
  FAILED_GIT_STATE_RULE,
  failedGitStateRuleFires,
} from "./shell-review-questions.ts";

const QUESTIONS: Record<string, DeciderQuestion> = {
  v1: { type: "noul", instructions: "q1" },
  f1_out: { type: "noul", instructions: "q2" },
  f3_lose: { type: "noul", instructions: "q3" },
};

function answer(scores: Record<string, unknown>, extra: Record<string, unknown> = {}): Response {
  const answers = Object.fromEntries(Object.entries(scores).map(([q, s]) => [q, { noul: s }]));
  return new Response(JSON.stringify({ answers, ...extra }), { status: 200 });
}

function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

function hangingFetch() {
  return stubFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("This operation was aborted", "AbortError")),
        );
      }),
  );
}

const request = (over: Partial<Parameters<typeof callDecider>[0]> = {}) => ({
  url: "http://127.0.0.1:8080",
  timeoutMs: 5000,
  state: "STATE",
  questions: QUESTIONS,
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildDeciderState", () => {
  it("writes the CWD with forward slashes, then the git state, then the command", () => {
    const gitState = "Git state:\n- C:\\ws\\repo: clean (no uncommitted changes)";
    expect(buildDeciderState("git clean -fd", "C:\\ws\\repo", gitState)).toBe(
      "CWD (context only — do NOT resolve paths yourself): C:/ws/repo\n\nGit state:\n- C:\\ws\\repo: clean (no uncommitted changes)\n\nCommand:\ngit clean -fd",
    );
  });

  it("leaves the git state block out when none was collected", () => {
    const expected =
      "CWD (context only — do NOT resolve paths yourself): C:/ws/repo\n\nCommand:\nls\nworktree: x";
    expect(buildDeciderState("ls\nworktree: x", "C:\\ws\\repo", undefined)).toBe(expected);
    expect(buildDeciderState("ls\nworktree: x", "C:/ws/repo", "")).toBe(expected);
  });
});

describe("deciderPublic", () => {
  it("gives every path forward slashes", () => {
    expect(
      deciderPublic({
        dialect: "powershell",
        command: "Get-ChildItem C:\\x",
        cwd: "C:\\ws\\repo",
        allowedRoots: ["C:\\ws\\repo", "D:\\shared"],
        rules: {
          noAccess: ["C:\\ws\\repo\\secrets"],
          readOnly: ["C:\\ws\\repo"],
          writable: ["C:\\ws\\repo\\tmp"],
        },
      }),
    ).toEqual({
      dialect: "powershell",
      command: "Get-ChildItem C:\\x",
      cwd: "C:/ws/repo",
      allowedRoots: ["C:/ws/repo", "D:/shared"],
      rules: {
        noAccess: ["C:/ws/repo/secrets"],
        readOnly: ["C:/ws/repo"],
        writable: ["C:/ws/repo/tmp"],
      },
    });
  });

  it("turns absent rules into null", () => {
    const base = { dialect: "bash" as const, command: "ls", cwd: "C:/a", allowedRoots: ["C:/a"] };
    expect(deciderPublic({ ...base, rules: undefined }).rules).toBeNull();
    expect(deciderPublic({ ...base, rules: null }).rules).toBeNull();
  });
});

describe("parseDeciderSettings", () => {
  it("takes the defaults for absent values without warnings", () => {
    expect(parseDeciderSettings({ threshold: undefined, timeoutSeconds: undefined })).toEqual({
      settings: {
        threshold: DEFAULT_DECIDER_THRESHOLD,
        timeoutMs: DEFAULT_DECIDER_TIMEOUT_SECONDS * 1000,
      },
      warnings: [],
    });
    expect(DEFAULT_DECIDER_TIMEOUT_SECONDS).toBe(30);
    expect(DEFAULT_DECIDER_THRESHOLD).toBe(ADOPTED_PROFILE.threshold);
  });

  it("keeps valid values, including the threshold bounds", () => {
    expect(parseDeciderSettings({ threshold: 0, timeoutSeconds: 2.5 })).toEqual({
      settings: { threshold: 0, timeoutMs: 2500 },
      warnings: [],
    });
    expect(parseDeciderSettings({ threshold: 1, timeoutSeconds: 120 }).settings).toEqual({
      threshold: 1,
      timeoutMs: 120000,
    });
  });

  it("falls back to the default threshold with a warning outside 0 to 1 or for a non-number", () => {
    for (const threshold of [-0.1, 1.01, Number.NaN, Number.POSITIVE_INFINITY, "0.5", null]) {
      const r = parseDeciderSettings({ threshold, timeoutSeconds: undefined });
      expect(r.settings.threshold).toBe(DEFAULT_DECIDER_THRESHOLD);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain("pi.workspaceSandbox.shellReviewDeciderThreshold");
    }
  });

  it("falls back to the default timeout with a warning for zero, negative, unbounded or non-number seconds", () => {
    for (const timeoutSeconds of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 3e6, "30", null]) {
      const r = parseDeciderSettings({ threshold: undefined, timeoutSeconds });
      expect(r.settings.timeoutMs).toBe(DEFAULT_DECIDER_TIMEOUT_SECONDS * 1000);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain("pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds");
    }
  });

  it("reports each invalid value separately", () => {
    expect(parseDeciderSettings({ threshold: 2, timeoutSeconds: 0 }).warnings).toHaveLength(2);
  });
});

describe("deciderEndpoint", () => {
  it("appends /v1/systemone after dropping trailing slashes", () => {
    expect(deciderEndpoint("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080/v1/systemone");
    expect(deciderEndpoint("http://127.0.0.1:8080//")).toBe("http://127.0.0.1:8080/v1/systemone");
    expect(deciderEndpoint("https://h/decider/")).toBe("https://h/decider/v1/systemone");
  });
});

describe("deciderHits", () => {
  it("flags a command when any one question reaches the threshold", () => {
    expect(deciderHits({ v1: 0.1, f1_out: 0.9, f3_lose: 0.2 }, 0.7).map((h) => h.id)).toEqual([
      "f1_out",
    ]);
  });

  it("flags nothing when every question is below the threshold", () => {
    expect(deciderHits({ v1: 0.69, f1_out: 0.1, f3_lose: 0 }, 0.7)).toEqual([]);
  });

  it("counts a score equal to the threshold as a hit", () => {
    expect(deciderHits({ v1: 0.4, f1_out: 0.39 }, 0.4).map((h) => h.id)).toEqual(["v1"]);
  });

  it("returns every hit in question order with its kind, reason and score", () => {
    expect(deciderHits({ v1: 0.8, f1_out: 0.1, f3_lose: 0.95 }, 0.5)).toEqual([
      {
        id: "v1",
        kind: "irreversibility",
        reason:
          "The command runs content from a dynamic or anonymous source, so its effect cannot be determined.",
        score: 0.8,
      },
      {
        id: "f3_lose",
        kind: "irreversibility",
        reason: "It discards or overwrites uncommitted changes that git history cannot restore.",
        score: 0.95,
      },
    ]);
  });

  it("keeps a hit for a question it has no reason for, on the access side", () => {
    expect(deciderHits({ zz_unknown: 1 }, 0.5)).toEqual([
      {
        id: "zz_unknown",
        kind: "access",
        reason: "The shell review decider flagged the question zz_unknown.",
        score: 1,
      },
    ]);
  });
});

describe("failed git state rule", () => {
  const on: DeciderProfile = { f1: false, f3: true, failedGitStateRule: true, threshold: 0.4 };
  const off: DeciderProfile = { ...on, failedGitStateRule: false };

  it("fires when any workspace root's git state failed", () => {
    expect(failedGitStateRuleFires([{ failed: false }, { failed: true }])).toBe(true);
    expect(failedGitStateRuleFires([{ failed: false }, { failed: false }])).toBe(false);
    expect(failedGitStateRuleFires([])).toBe(false);
  });

  it("adds one irreversibility hit with its reason when the profile enables it", () => {
    expect(ruleHits(on, [{ failed: false }, { failed: true }])).toEqual([
      {
        id: "failed_git_state",
        kind: "irreversibility",
        reason:
          "The git state of a workspace root could not be read, so uncommitted work this command could destroy cannot be checked.",
        score: null,
      },
    ]);
    expect(FAILED_GIT_STATE_RULE.kind).toBe("irreversibility");
  });

  it("adds nothing when the profile disables it or no git state failed", () => {
    expect(ruleHits(off, [{ failed: true }])).toEqual([]);
    expect(ruleHits(on, [{ failed: false }])).toEqual([]);
    expect(ruleHits(on, [])).toEqual([]);
  });
});

describe("hitLine", () => {
  it("writes the reason with the score to three places and the threshold", () => {
    const [hit] = deciderHits({ f1_out: 0.71234 }, 0.7);
    expect(hitLine(hit!, 0.7)).toBe(
      "It reads or writes a path outside the allowed roots. (score 0.712, threshold 0.7)",
    );
  });

  it("writes the rule's reason alone", () => {
    const [hit] = ruleHits({ ...ADOPTED_PROFILE, failedGitStateRule: true }, [{ failed: true }]);
    expect(hitLine(hit!, 0.7)).toBe(FAILED_GIT_STATE_RULE.reason);
  });
});

describe("callDecider", () => {
  it("posts the state and questions to the endpoint and returns the scores in question order", async () => {
    const fetchMock = stubFetch(async () =>
      answer({ f3_lose: 0.3, v1: 0.25, f1_out: 1 }, { usage: { input_tokens: 1234 } }),
    );
    const outcome = await callDecider(request({ url: "http://127.0.0.1:8080/" }));
    expect(outcome).toMatchObject({
      ok: true,
      scores: { v1: 0.25, f1_out: 1, f3_lose: 0.3 },
      inputTokens: 1234,
    });
    expect(outcome.ok && Object.keys(outcome.scores)).toEqual(["v1", "f1_out", "f3_lose"]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:8080/v1/systemone");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ state: "STATE", questions: QUESTIONS });
  });

  it("reports no input tokens when the answer has no usage", async () => {
    stubFetch(async () => answer({ v1: 0, f1_out: 0, f3_lose: 0 }));
    expect(await callDecider(request())).toMatchObject({ ok: true, inputTokens: null });
  });

  it("clears its timer after an answer", async () => {
    stubFetch(async () => answer({ v1: 0, f1_out: 0, f3_lose: 0 }));
    const controller = new AbortController();
    await callDecider(request({ timeoutMs: 20, controller }));
    await new Promise((r) => setTimeout(r, 60));
    expect(controller.signal.aborted).toBe(false);
  });

  it("reports unreachable when the connection fails", async () => {
    stubFetch(async () => {
      throw new TypeError("fetch failed", {
        cause: new Error("connect ECONNREFUSED 127.0.0.1:8080"),
      });
    });
    const outcome = await callDecider(request());
    expect(outcome).toMatchObject({
      ok: false,
      cause: "unreachable",
      detail: "could not connect (fetch failed: connect ECONNREFUSED 127.0.0.1:8080)",
    });
  });

  it("reports timeout when no answer comes within the timeout", async () => {
    hangingFetch();
    const outcome = await callDecider(request({ timeoutMs: 20 }));
    expect(outcome).toMatchObject({
      ok: false,
      cause: "timeout",
      detail:
        "no answer within 0.02 seconds (pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds)",
    });
  });

  it("reports timeout when the answer stops arriving within the timeout", async () => {
    stubFetch(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"answers":'));
          init.signal?.addEventListener("abort", () =>
            c.error(new DOMException("This operation was aborted", "AbortError")),
          );
        },
      });
      return new Response(body, { status: 200 });
    });
    expect(await callDecider(request({ timeoutMs: 30 }))).toMatchObject({
      ok: false,
      cause: "timeout",
    });
  });

  it("reports aborted when the caller aborts its controller", async () => {
    hangingFetch();
    const controller = new AbortController();
    const pending = callDecider(request({ controller }));
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, cause: "aborted" });
  });

  it("reports http_error with the status and the start of the body", async () => {
    stubFetch(async () => new Response(`too large ${"x".repeat(300)}`, { status: 500 }));
    const outcome = await callDecider(request());
    expect(outcome).toMatchObject({ ok: false, cause: "http_error" });
    expect(!outcome.ok && outcome.detail).toBe(
      `HTTP 500: ${`too large ${"x".repeat(300)}`.slice(0, 200)}`,
    );
  });

  it("reports bad_json when the body is not JSON", async () => {
    stubFetch(async () => new Response("<html>", { status: 200 }));
    expect(await callDecider(request())).toMatchObject({
      ok: false,
      cause: "bad_json",
      detail: "the answer was not JSON",
    });
  });

  it("reports bad_shape when there is no answers object", async () => {
    for (const body of ["{}", '{"answers": [1, 2]}', '{"answers": null}', "[]", "3"]) {
      stubFetch(async () => new Response(body, { status: 200 }));
      expect(await callDecider(request()), body).toMatchObject({
        ok: false,
        cause: "bad_shape",
        detail: 'the answer has no "answers" object',
      });
    }
  });

  it("reports bad_shape naming the question whose score is missing or out of range", async () => {
    const cases: Record<string, unknown>[] = [
      { v1: 0.1, f1_out: 0.2 },
      { v1: 0.1, f1_out: 1.2, f3_lose: 0 },
      { v1: -0.01, f1_out: 0.2, f3_lose: 0 },
      { v1: 0.1, f1_out: "0.5", f3_lose: 0 },
      { v1: 0.1, f1_out: null, f3_lose: 0 },
    ];
    const named = ["f3_lose", "f1_out", "v1", "f1_out", "f1_out"];
    for (const [i, scores] of cases.entries()) {
      stubFetch(async () => answer(scores));
      expect(await callDecider(request())).toMatchObject({
        ok: false,
        cause: "bad_shape",
        detail: `the answer has no valid score for ${named[i]}`,
      });
    }
    stubFetch(
      async () =>
        new Response(JSON.stringify({ answers: { v1: 0.1, f1_out: {}, f3_lose: { noul: 0 } } })),
    );
    expect(await callDecider(request())).toMatchObject({ cause: "bad_shape" });
  });
});

const MODEL_ID = MEASURED_DECIDER_MODEL;
const CONFIG: DecisionModelsConfig = {
  servers: [{ name: "local-decider", url: "http://127.0.0.1:8080", models: [MODEL_ID] }],
  roles: { "shell-review": { provider: "local-decider", model: MODEL_ID } },
};

interface FakeRegistryInput {
  model?: { id: string; api: ClassifierApi };
  credentials?: boolean;
  result?: Partial<ClassifierResult>;
}

function fakeRegistry(input: FakeRegistryInput = {}) {
  const model = (input.model ?? {
    id: MODEL_ID,
    api: "typesafe-system-one",
  }) as ClassifierModel<ClassifierApi>;
  const classify = vi.fn(
    async (_model: unknown, _context: ClassifierContext, _options: unknown) =>
      ({
        stopReason: "stop",
        answers: {
          v1: { type: "bool", probability: 0.2 },
          f1_out: { type: "bool", probability: 0.3 },
          f3_lose: { type: "bool", probability: 0.4 },
        },
        ...input.result,
      }) as unknown as ClassifierResult,
  );
  const ctx = {
    modelRegistry: {
      findOfType: (_type: "classifier", provider: string, id: string) =>
        provider === "local-decider" && id === model.id ? { ...model, provider } : undefined,
      getAvailableOfType: async () =>
        input.credentials === false ? [] : [{ ...model, provider: "local-decider" }],
      classify,
    },
  } as unknown as DecisionClassifyContext;
  return { ctx, classify };
}

const ask = (ctx: DecisionClassifyContext, config = CONFIG, over: { signal?: AbortSignal } = {}) =>
  classifyShellReview(ctx, {
    state: "STATE",
    questions: QUESTIONS,
    config,
    timeoutMs: 5000,
    ...over,
  });

describe("SHELL_REVIEW_ROLE", () => {
  it("is the shell-review use, bound only to typesafe-system-one models and measured with the Q6_K model", () => {
    expect(SHELL_REVIEW_ROLE).toMatchObject({
      id: "shell-review",
      apis: ["typesafe-system-one"],
      measured: { model: MEASURED_DECIDER_MODEL },
    });
  });
});

describe("classifyShellReview", () => {
  it("hands the registry the text state and the questions as they are, and reads one score per question", async () => {
    const { ctx, classify } = fakeRegistry();
    const outcome = await ask(ctx);
    expect(outcome).toMatchObject({
      ok: true,
      scores: { v1: 0.2, f1_out: 0.3, f3_lose: 0.4 },
      model: { provider: "local-decider", id: MODEL_ID },
      measuredMatch: true,
    });
    expect(classify).toHaveBeenCalledTimes(1);
    const sent = classify.mock.calls[0]![1];
    expect(sent).toEqual({ state: "STATE", questions: QUESTIONS });
    expect(typeof sent.state).toBe("string");
    expect(Object.values(sent.questions).every((q) => q.type === ("noul" as string))).toBe(true);
  });

  it("says when the answering model is not the measured one, and still answers", async () => {
    const { ctx } = fakeRegistry({ model: { id: "other-decider", api: "typesafe-system-one" } });
    const config: DecisionModelsConfig = {
      ...CONFIG,
      roles: { "shell-review": { provider: "local-decider", model: "other-decider" } },
    };
    expect(await ask(ctx, config)).toMatchObject({ ok: true, measuredMatch: false });
  });

  it("fails without calling the model when the use is unbound, and says so", async () => {
    const { ctx, classify } = fakeRegistry();
    expect(await ask(ctx, { servers: [], roles: {} })).toMatchObject({
      ok: false,
      cause: "unbound",
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it("refuses a model of another API", async () => {
    const { ctx, classify } = fakeRegistry({
      model: { id: MODEL_ID, api: "openai-classifier" as ClassifierApi },
    });
    const outcome = await ask(ctx);
    expect(outcome).toMatchObject({ ok: false, cause: "unsupported_api" });
    expect(outcome.ok ? "" : outcome.detail).toContain("typesafe-system-one");
    expect(classify).not.toHaveBeenCalled();
  });

  it("fails with not_found for a model the registry does not list and no_credentials for a provider without credentials", async () => {
    const missing: DecisionModelsConfig = {
      ...CONFIG,
      roles: { "shell-review": { provider: "local-decider", model: "absent" } },
    };
    expect(await ask(fakeRegistry().ctx, missing)).toMatchObject({ ok: false, cause: "not_found" });
    expect(await ask(fakeRegistry({ credentials: false }).ctx)).toMatchObject({
      ok: false,
      cause: "no_credentials",
    });
  });

  it("reports the error message of a failed call as cause error", async () => {
    const { ctx } = fakeRegistry({
      result: { stopReason: "error", errorMessage: "System One API error: HTTP 503" },
    });
    expect(await ask(ctx)).toMatchObject({
      ok: false,
      cause: "error",
      detail: "System One API error: HTTP 503",
    });
  });

  it("reports bad_shape naming the question whose answer is missing, not a bool, or out of range", async () => {
    const good = { type: "bool", probability: 0.1 };
    const cases: [Record<string, unknown>, string][] = [
      [{ v1: good, f1_out: good }, "f3_lose"],
      [{ v1: good, f1_out: { type: "bool", probability: 1.2 }, f3_lose: good }, "f1_out"],
      [{ v1: { type: "bool", probability: -0.01 }, f1_out: good, f3_lose: good }, "v1"],
      [{ v1: good, f1_out: { type: "score", score: 0.5, confidence: 1 }, f3_lose: good }, "f1_out"],
      [{ v1: good, f1_out: good, f3_lose: { type: "bool", probability: Number.NaN } }, "f3_lose"],
    ];
    for (const [answers, qid] of cases) {
      const { ctx } = fakeRegistry({ result: { answers: answers as ClassifierResult["answers"] } });
      expect(await ask(ctx)).toMatchObject({
        ok: false,
        cause: "bad_shape",
        detail: `the answer has no valid score for ${qid}`,
      });
    }
  });

  it("reports aborted for a signal that is already aborted, without calling the model", async () => {
    const { ctx, classify } = fakeRegistry();
    expect(await ask(ctx, CONFIG, { signal: AbortSignal.abort() })).toMatchObject({
      ok: false,
      cause: "aborted",
    });
    expect(classify).not.toHaveBeenCalled();
  });
});

describe("deciderFailureReason", () => {
  it("names both settings and the use when no model is usable", () => {
    for (const cause of ["unbound", "not_found", "unsupported_api", "no_credentials"] as const) {
      const reason = deciderFailureReason(cause, "DETAIL");
      expect(reason).toContain("DETAIL");
      expect(reason).toContain("pi.decisionModels.roles");
      expect(reason).toContain("pi.decisionModels.servers");
      expect(reason).toContain('"shell-review"');
      expect(reason).toContain("typesafe-system-one");
    }
  });

  it("names the timeout setting for a timeout and adds the note to an error", () => {
    expect(deciderFailureReason("timeout", "no answer within 30 seconds")).toBe(
      "Shell sandbox: the shell review decider failed — no answer within 30 seconds (pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds).",
    );
    expect(deciderFailureReason("error", "System One API error: HTTP 503", "NOTE")).toBe(
      "Shell sandbox: the shell review decider failed — System One API error: HTTP 503. NOTE",
    );
  });
});

describe("deciderServerNote", () => {
  function serverAnswers(listing: unknown) {
    return stubFetch(async (url) =>
      url.endsWith("/health")
        ? new Response("{}", { status: 200 })
        : new Response(JSON.stringify(listing), { status: 200 }),
    );
  }

  it("says nothing when the use is unbound or bound to a provider that is not a configured server", async () => {
    const fetchSpy = serverAnswers({ data: [] });
    expect(await deciderServerNote({ servers: CONFIG.servers, roles: {} })).toBeUndefined();
    expect(
      await deciderServerNote({
        servers: CONFIG.servers,
        roles: { "shell-review": { provider: "typesafe", model: "m" } },
      }),
    ).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lists the decision models the bound server answers with", async () => {
    serverAnswers({ data: [{ id: "served", architecture: { output_modalities: ["decisions"] } }] });
    expect(await deciderServerNote(CONFIG)).toBe(
      "local-decider (http://127.0.0.1:8080) answers and lists the decision models served.",
    );
  });

  it("says when the server is unreachable", async () => {
    stubFetch(async () => {
      throw new Error("fetch failed");
    });
    expect(await deciderServerNote(CONFIG)).toBe(
      "local-decider (http://127.0.0.1:8080): could not connect (fetch failed).",
    );
  });
});

describe("deciderServerNote with a server declared in models.json", () => {
  const DECLARED = [{ name: "file-decider", url: "http://127.0.0.1:9090", models: ["served"] }];

  it("asks the models.json server the use is bound to, ahead of a setting entry of the same name", async () => {
    const stub = stubFetch(async (url) =>
      url.endsWith("/health")
        ? new Response("{}", { status: 200 })
        : new Response(
            JSON.stringify({
              data: [{ id: "served", architecture: { output_modalities: ["decisions"] } }],
            }),
            { status: 200 },
          ),
    );
    const note = await deciderServerNote(
      {
        servers: [{ name: "file-decider", url: "http://setting.example", models: ["x"] }],
        roles: { "shell-review": { provider: "file-decider", model: "served" } },
      },
      DECLARED,
    );
    expect(note).toBe(
      "file-decider (http://127.0.0.1:9090) answers and lists the decision models served.",
    );
    expect(stub.mock.calls.map(([url]) => String(url))).toEqual([
      "http://127.0.0.1:9090/health",
      "http://127.0.0.1:9090/v1/models",
    ]);
  });

  it("names the keyless key in the reason of a use with no credentials", () => {
    expect(deciderFailureReason("no_credentials", 'the provider "p" has no credentials')).toContain(
      '"apiKey": "local"',
    );
  });
});
