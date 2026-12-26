import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import type { KanbanData, KanbanSessionRef, PiSessionListing } from "./kanban-data-provider.js";
import {
  buildPiSessionFileIndex,
  extractFirstUserMessage,
  extractSessions,
  groupSessions,
  loadKanbanData,
  readCcSessionInfo,
  resolveCcConfigRoots,
  resolveCcProjectDirs,
  resolvePiAgentRoots,
  resolvePiFlatSessionDir,
  resolvePiSessionDirs,
  resolveProjectRoots,
} from "./kanban-data-provider.js";

function wrapLog(line: string): string {
  return `# task\n\n<!-- @log:begin -->\n${line}\n<!-- @log:end -->\n`;
}

const TAG = "3994e811a1b2";

describe("extractSessions — the current @log entry form only", () => {
  it("matches a positive-offset entry and strips the offset from date", () => {
    const refs = extractSessions(wrapLog(`- 2026-07-14T03:08:03+09:00 [s:${TAG}]: plus offset`));
    expect(refs).toEqual([{ date: "2026-07-14T03:08:03", shortId: TAG, summary: "plus offset" }]);
  });

  it("matches a negative-offset entry and strips the offset from date", () => {
    const refs = extractSessions(wrapLog(`- 2026-07-14T03:08:03-05:00 [s:${TAG}]: minus offset`));
    expect(refs).toEqual([{ date: "2026-07-14T03:08:03", shortId: TAG, summary: "minus offset" }]);
  });

  it("matches a Z (UTC) entry and strips the Z from date", () => {
    const refs = extractSessions(wrapLog(`- 2026-07-14T03:08:03Z [s:${TAG}]: zulu`));
    expect(refs).toEqual([{ date: "2026-07-14T03:08:03", shortId: TAG, summary: "zulu" }]);
  });

  it("does not match an offset-less timestamp", () => {
    expect(extractSessions(wrapLog(`- 2026-07-14T03:08:03 [s:${TAG}]: no offset`))).toEqual([]);
  });

  it("does not match a date-only timestamp", () => {
    expect(extractSessions(wrapLog(`- 2026-07-14 [s:${TAG}]: date only`))).toEqual([]);
  });

  it.each(["3994e811", "3994e811a1", "3994e811a1b2c", "3994E811A1B2"])(
    "does not match a tag that is not exactly 12 lowercase hex chars (%s)",
    (tag) => {
      expect(extractSessions(wrapLog(`- 2026-07-14T03:08:03+09:00 [s:${tag}]: bad tag`))).toEqual(
        [],
      );
    },
  );

  it("drops the old-form lines and keeps the current ones when they are mixed in one block", () => {
    const content = wrapLog(
      [
        "- 2026-07-14T01:00:00 [s:aaaaaaaaaaaa]: offset-less",
        "- 2026-07-14T02:00:00+09:00 [s:bbbbbbbb]: 8-char tag",
        "- 2026-07-14T03:00:00+09:00 [s:cccccccccccc]: current form",
        "- 2026-07-14T04:00:00Z [s:dddddddddddd]: current form, utc",
      ].join("\n"),
    );
    const refs = extractSessions(content);
    expect(refs.map((r) => r.shortId)).toEqual(["cccccccccccc", "dddddddddddd"]);
  });

  it("returns no refs when there is no @log block", () => {
    expect(extractSessions("# task\n\nno log block here")).toEqual([]);
  });
});

describe("extractSessions — tolerant fallback when @log:end is missing", () => {
  it("recovers refs, stopping at a trailing @notes:begin block", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `- 2026-07-14T03:08:03+09:00 [s:${TAG}]: no end marker`,
      "",
      "<!-- @notes:begin -->",
      "<!-- @notes: auto-managed by taskflow; do not hand-edit -->",
      "- specs/x.md [s:aaaaaaaaaaaa] 2026-06-29T00:00:00",
      "- 2026-07-14T04:00:00+09:00 [s:deadbeefdead]: stray decoy inside the @notes block",
      "<!-- @notes:end -->",
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([
      { date: "2026-07-14T03:08:03", shortId: TAG, summary: "no end marker" },
    ]);
  });

  it("does not stop at the legacy Pi auto-comment — it is no longer a boundary", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `- 2026-07-14T03:08:03+09:00 [s:${TAG}]: no end or notes-begin`,
      "",
      "<!-- @notes: auto-managed by taskflow; do not hand-edit -->",
      "- specs/x.md [s:aaaaaaaaaaaa] 2026-06-29T00:00:00",
      "- 2026-07-14T04:00:00+09:00 [s:deadbeefdead]: stray decoy inside the @notes block",
      "<!-- @notes:end -->",
      "",
    ].join("\n");
    expect(() => extractSessions(content)).not.toThrow();
    expect(extractSessions(content)).toEqual([
      { date: "2026-07-14T03:08:03", shortId: TAG, summary: "no end or notes-begin" },
      {
        date: "2026-07-14T04:00:00",
        shortId: "deadbeefdead",
        summary: "stray decoy inside the @notes block",
      },
    ]);
  });

  it("recovers refs, stopping at the shared note-link auto-comment written by Claude Code", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `- 2026-07-14T03:08:03+09:00 [s:${TAG}]: no end or notes-begin`,
      "",
      "<!-- auto-managed by taskflow note-link; do not hand-edit -->",
      "- specs/x.md [s:aaaaaaaaaaaa] 2026-06-29T00:00:00",
      "- 2026-07-14T04:00:00+09:00 [s:deadbeefdead]: stray decoy inside the @notes block",
      "<!-- @notes:end -->",
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([
      { date: "2026-07-14T03:08:03", shortId: TAG, summary: "no end or notes-begin" },
    ]);
  });

  it("recovers refs to EOF when no @notes block follows", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `- 2026-07-14T03:08:03+09:00 [s:${TAG}]: eof damage`,
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([
      { date: "2026-07-14T03:08:03", shortId: TAG, summary: "eof damage" },
    ]);
  });

  it("still returns no refs when there is no @log:begin at all", () => {
    expect(extractSessions("# task\n\nno log region here")).toEqual([]);
  });
});

describe("extractSessions — marker lines, not marker text", () => {
  const FIRST = { date: "2026-07-14T03:08:03", shortId: TAG, summary: "first" };
  const SECOND = { date: "2026-07-14T04:00:00", shortId: TAG, summary: "second" };
  const line1 = `- 2026-07-14T03:08:03+09:00 [s:${TAG}]: first`;
  const line2 = `- 2026-07-14T04:00:00+09:00 [s:${TAG}]: second`;

  it("reads every entry when a log entry quotes the end marker", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `${line1} (saw <!-- @log:end --> inline)`,
      line2,
      "<!-- @log:end -->",
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([
      { ...FIRST, summary: "first (saw <!-- @log:end --> inline)" },
      SECOND,
    ]);
  });

  it("reads the log when prose before it quotes both markers", () => {
    const content = [
      "# task",
      "",
      "The block is `<!-- @log:begin -->` ... `<!-- @log:end -->`.",
      "",
      "<!-- @log:begin -->",
      line1,
      "<!-- @log:end -->",
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([FIRST]);
  });

  it("reads the entries of every pair when a file holds two", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      line1,
      "<!-- @log:end -->",
      "",
      "<!-- @log:begin -->",
      line2,
      "<!-- @log:end -->",
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([FIRST, SECOND]);
  });

  it("reads a CRLF file", () => {
    const content = ["# task", "", "<!-- @log:begin -->", line1, "<!-- @log:end -->", ""].join(
      "\r\n",
    );
    expect(extractSessions(content)).toEqual([FIRST]);
  });

  it("falls back to the begin line when only the end marker is quoted", () => {
    const content = [
      "# task",
      "",
      "<!-- @log:begin -->",
      `${line1} (saw <!-- @log:end --> inline)`,
      "",
    ].join("\n");
    expect(extractSessions(content)).toEqual([
      { ...FIRST, summary: "first (saw <!-- @log:end --> inline)" },
    ]);
  });

  it("returns no refs when the markers are only quoted inline", () => {
    const content = `# task\n\nA line with \`<!-- @log:begin -->\` and \`<!-- @log:end -->\`.\n${line1}\n`;
    expect(extractSessions(content)).toEqual([]);
  });
});

describe("extractFirstUserMessage — noise skip", () => {
  it("returns the first real user message text (Pi format)", () => {
    const head = [
      JSON.stringify({ type: "message", message: { role: "user", content: "hello there" } }),
    ].join("\n");
    expect(extractFirstUserMessage(head)?.firstMessage).toBe("hello there");
  });

  it("skips a CC isMeta entry and falls through to the next real user message", () => {
    const head = [
      JSON.stringify({
        type: "user",
        isMeta: true,
        message: { role: "user", content: "<system-reminder>meta</system-reminder>" },
      }),
      JSON.stringify({ type: "user", message: { role: "user", content: "real first message" } }),
    ].join("\n");
    expect(extractFirstUserMessage(head)?.firstMessage).toBe("real first message");
  });

  it("skips a local-command-caveat wrapped turn and falls through to the next real message", () => {
    const head = [
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content:
            "<local-command-caveat>Caveat: ...</local-command-caveat>\n<command-name>/model</command-name>",
        },
      }),
      JSON.stringify({ type: "user", message: { role: "user", content: "actual question" } }),
    ].join("\n");
    expect(extractFirstUserMessage(head)?.firstMessage).toBe("actual question");
  });
});

const UUID_A = "aaaaaaaa-1111-2222-3333-444444444444";
const UUID_B = "bbbbbbbb-1111-2222-3333-555555555555";

function tailOf(uuid: string): string {
  return uuid.replaceAll("-", "").slice(-12);
}

const tmpRoots: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tmpRoots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("config root resolution", () => {
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let fakeHome: string;

  beforeEach(() => {
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.PI_CODING_AGENT_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    fakeHome = makeTmpDir("kanban-home-");
  });

  afterEach(() => {
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("CC: env unset falls back to the home default only", () => {
    expect(resolveCcConfigRoots(fakeHome)).toEqual([join(fakeHome, ".claude")]);
  });

  it("CC: a blank env value is treated as unset", () => {
    process.env.CLAUDE_CONFIG_DIR = "   ";
    expect(resolveCcConfigRoots(fakeHome)).toEqual([join(fakeHome, ".claude")]);
  });

  it("CC: an absolute env value comes first, home default second", () => {
    const envRoot = makeTmpDir("kanban-ccenv-");
    process.env.CLAUDE_CONFIG_DIR = envRoot;
    expect(resolveCcConfigRoots(fakeHome)).toEqual([envRoot, join(fakeHome, ".claude")]);
  });

  it("CC: env equal to the home default is deduped", () => {
    process.env.CLAUDE_CONFIG_DIR = join(fakeHome, ".claude");
    expect(resolveCcConfigRoots(fakeHome)).toEqual([join(fakeHome, ".claude")]);
  });

  it("CC: '~/cfgtest' stays a cwd-relative literal — no tilde expansion", () => {
    process.env.CLAUDE_CONFIG_DIR = "~/cfgtest";
    const roots = resolveCcConfigRoots(fakeHome);
    expect(roots[0]).toBe(resolve("~/cfgtest"));
    expect(roots[0]).toBe(join(process.cwd(), "~", "cfgtest"));
    expect(roots[0]!.startsWith(fakeHome)).toBe(false);
  });

  it("pi: env unset falls back to <home>/.pi/agent only", () => {
    expect(resolvePiAgentRoots(fakeHome)).toEqual([join(fakeHome, ".pi", "agent")]);
  });

  it("pi: a blank env value is treated as unset", () => {
    process.env.PI_CODING_AGENT_DIR = "  ";
    expect(resolvePiAgentRoots(fakeHome)).toEqual([join(fakeHome, ".pi", "agent")]);
  });

  it("pi: an absolute env value comes first, home default second", () => {
    const envRoot = makeTmpDir("kanban-pienv-");
    process.env.PI_CODING_AGENT_DIR = envRoot;
    expect(resolvePiAgentRoots(fakeHome)).toEqual([envRoot, join(fakeHome, ".pi", "agent")]);
  });

  it("pi: env equal to the home default is deduped", () => {
    process.env.PI_CODING_AGENT_DIR = join(fakeHome, ".pi", "agent");
    expect(resolvePiAgentRoots(fakeHome)).toEqual([join(fakeHome, ".pi", "agent")]);
  });

  it("pi: '~/piagent' IS tilde-expanded, unlike the CC value", () => {
    process.env.PI_CODING_AGENT_DIR = "~/piagent";
    expect(resolvePiAgentRoots(fakeHome)[0]).toBe(join(fakeHome, "piagent"));
  });

  it("never yields the real home config dirs when home is injected", () => {
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-ccenv2-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-pienv2-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-pisession2-");
    const flatRoot = resolvePiFlatSessionDir(fakeHome);
    const roots = [
      ...resolveCcConfigRoots(fakeHome),
      ...resolvePiAgentRoots(fakeHome),
      ...(flatRoot ? [flatRoot] : []),
    ];
    const real = [
      join(homedir(), ".claude"),
      join(homedir(), ".pi", "agent"),
      join(homedir(), ".pi", "agent", "sessions", "--x--"),
    ];
    for (const root of roots) {
      expect(real).not.toContain(root);
    }
  });

  it("keeps the existing cwd encodings for both harnesses", () => {
    expect(resolveCcProjectDirs("C:/ws", fakeHome)).toEqual([
      join(fakeHome, ".claude", "projects", "C--ws"),
    ]);
    expect(resolvePiSessionDirs("C:/ws", fakeHome)).toEqual([
      join(fakeHome, ".pi", "agent", "sessions", "--C--ws--"),
    ]);
  });

  describe("SESSION_DIR (flat pi CLI session store)", () => {
    it("env unset: resolvePiFlatSessionDir is undefined, resolvePiSessionDirs has just the 2 agent-dir roots", () => {
      expect(resolvePiFlatSessionDir(fakeHome)).toBeUndefined();
      expect(resolvePiSessionDirs("C:/ws", fakeHome)).toEqual([
        join(fakeHome, ".pi", "agent", "sessions", "--C--ws--"),
      ]);
    });

    it("a blank env value is treated as unset", () => {
      process.env.PI_CODING_AGENT_SESSION_DIR = "   ";
      expect(resolvePiFlatSessionDir(fakeHome)).toBeUndefined();
    });

    it("an absolute env value is prepended ahead of the agent-dir roots", () => {
      const flatDir = makeTmpDir("kanban-pisession-");
      process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
      expect(resolvePiFlatSessionDir(fakeHome)).toBe(flatDir);
      expect(resolvePiSessionDirs("C:/ws", fakeHome)).toEqual([
        flatDir,
        join(fakeHome, ".pi", "agent", "sessions", "--C--ws--"),
      ]);
    });

    it("'~/flatsessions' IS tilde-expanded, same rule as PI_CODING_AGENT_DIR", () => {
      process.env.PI_CODING_AGENT_SESSION_DIR = "~/flatsessions";
      expect(resolvePiFlatSessionDir(fakeHome)).toBe(join(fakeHome, "flatsessions"));
    });

    it("dedupes when the flat dir equals the per-cwd agent-dir sessions root", () => {
      const cwd = "C:/ws";
      const perCwdRoot = join(fakeHome, ".pi", "agent", "sessions", "--C--ws--");
      process.env.PI_CODING_AGENT_SESSION_DIR = perCwdRoot;
      expect(resolvePiSessionDirs(cwd, fakeHome)).toEqual([perCwdRoot]);
    });

    it("with 3 distinct roots (env agent-dir + home agent-dir + flat), keeps all 3 in priority order", () => {
      const envAgentDir = makeTmpDir("kanban-pienv3-");
      const flatDir = makeTmpDir("kanban-pisession3-");
      process.env.PI_CODING_AGENT_DIR = envAgentDir;
      process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
      expect(resolvePiSessionDirs("C:/ws", fakeHome)).toEqual([
        flatDir,
        join(envAgentDir, "sessions", "--C--ws--"),
        join(fakeHome, ".pi", "agent", "sessions", "--C--ws--"),
      ]);
    });
  });

  describe("settings sessionDir", () => {
    const perCwdRoot = () => join(fakeHome, ".pi", "agent", "sessions", "--C--ws--");

    it("is ranked ahead of the per-cwd agent-dir roots", () => {
      const settingsDir = makeTmpDir("kanban-settings-sessions-");
      expect(resolvePiSessionDirs("C:/ws", fakeHome, settingsDir)).toEqual([
        settingsDir,
        perCwdRoot(),
      ]);
    });

    it("is ranked after the env flat dir", () => {
      const flatDir = makeTmpDir("kanban-flat-first-");
      const settingsDir = makeTmpDir("kanban-settings-second-");
      process.env.PI_CODING_AGENT_SESSION_DIR = flatDir;
      expect(resolvePiSessionDirs("C:/ws", fakeHome, settingsDir)).toEqual([
        flatDir,
        settingsDir,
        perCwdRoot(),
      ]);
    });

    it("is deduped against the env flat dir", () => {
      const shared = makeTmpDir("kanban-shared-");
      process.env.PI_CODING_AGENT_SESSION_DIR = shared;
      expect(resolvePiSessionDirs("C:/ws", fakeHome, shared)).toEqual([shared, perCwdRoot()]);
    });

    it("a blank or missing value changes nothing", () => {
      expect(resolvePiSessionDirs("C:/ws", fakeHome, "   ")).toEqual([perCwdRoot()]);
      expect(resolvePiSessionDirs("C:/ws", fakeHome, undefined)).toEqual([perCwdRoot()]);
    });
  });
});

describe("union session lookup", () => {
  function writeCcSession(projectDir: string, uuid: string, text: string): void {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, `${uuid}.jsonl`),
      [
        JSON.stringify({ type: "queue-operation", timestamp: "2026-07-29T10:00:00Z" }),
        JSON.stringify({ type: "user", message: { role: "user", content: text } }),
      ].join("\n"),
    );
  }

  function writePiSession(sessionDir: string, uuid: string): string {
    mkdirSync(sessionDir, { recursive: true });
    const path = join(sessionDir, `20260729-100000_${uuid}.jsonl`);
    writeFileSync(path, "");
    return path;
  }

  it("CC: reads across both universes and lets the env universe win a collision", () => {
    const envDir = join(makeTmpDir("kanban-ccu-"), "projects", "p");
    const homeDir = join(makeTmpDir("kanban-cch-"), "projects", "p");
    writeCcSession(envDir, UUID_A, "from env universe");
    writeCcSession(homeDir, UUID_A, "from home universe");
    writeCcSession(homeDir, UUID_B, "home only");

    expect(readCcSessionInfo(UUID_A, [envDir, homeDir])?.firstMessage).toBe("from env universe");
    expect(readCcSessionInfo(UUID_B, [envDir, homeDir])?.firstMessage).toBe("home only");
    expect(readCcSessionInfo("cccccccc-0000-0000-0000-000000000000", [envDir, homeDir])).toBeNull();
  });

  it("CC: a missing dir in the union is skipped, not fatal", () => {
    const homeDir = join(makeTmpDir("kanban-ccm-"), "projects", "p");
    writeCcSession(homeDir, UUID_A, "home only");
    const missing = join(tmpdir(), "kanban-does-not-exist", "projects", "p");
    expect(readCcSessionInfo(UUID_A, [missing, homeDir])?.firstMessage).toBe("home only");
  });

  it("pi: union index is env-first, first-wins on a UUID collision", () => {
    const envDir = join(makeTmpDir("kanban-piu-"), "sessions", "--x--");
    const homeDir = join(makeTmpDir("kanban-pih-"), "sessions", "--x--");
    const envPath = writePiSession(envDir, UUID_A);
    writePiSession(homeDir, UUID_A);
    const homeOnlyPath = writePiSession(homeDir, UUID_B);

    const index = buildPiSessionFileIndex([envDir, homeDir]);
    expect(index.get(UUID_A)).toBe(envPath);
    expect(index.get(UUID_B)).toBe(homeOnlyPath);
  });

  it("pi: a missing dir in the union is skipped, not fatal", () => {
    const homeDir = join(makeTmpDir("kanban-pim-"), "sessions", "--x--");
    const homePath = writePiSession(homeDir, UUID_A);
    const missing = join(tmpdir(), "kanban-does-not-exist", "sessions", "--x--");
    const index = buildPiSessionFileIndex([missing, homeDir]);
    expect(index.get(UUID_A)).toBe(homePath);
    expect(index.size).toBe(1);
  });

  it("pi: a flat (SESSION_DIR) root is indexed non-recursively — only top-level .jsonl files", () => {
    const flatDir = makeTmpDir("kanban-flat-");
    const topPath = writePiSession(flatDir, UUID_A);
    writePiSession(join(flatDir, "subagents"), UUID_B);

    const index = buildPiSessionFileIndex([flatDir]);
    expect(index.get(UUID_A)).toBe(topPath);
    expect(index.has(UUID_B)).toBe(false);
    expect(index.size).toBe(1);
  });
});

describe("settings sessionDir reaches the board's session lookup", () => {
  const PROJECT_NAME = "alpha";
  const ZERO_USAGE: Usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;
    root = makeTmpDir("kanban-settings-root-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-settings-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-settings-pi-");
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    mkdirSync(join(root, PROJECT_NAME, "tasks"), { recursive: true });
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  function writeCliSession(sessionDir: string, text: string): string {
    const sm = SessionManager.create(root, sessionDir);
    sm.newSession();
    sm.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
    sm.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "reply" }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "test-model",
      usage: ZERO_USAGE,
      stopReason: "stop",
      timestamp: Date.now(),
    });
    return sm.getSessionId();
  }

  function recordStateFor(uuid: string): void {
    const stateDir = join(root, "_state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, `${uuid}.json`),
      JSON.stringify({ origin: "pi", project: PROJECT_NAME }),
    );
  }

  it("the file index finds a session SessionManager wrote into the settings dir", () => {
    const settingsDir = makeTmpDir("kanban-settings-written-");
    const uuid = writeCliSession(settingsDir, "written by the cli");
    const index = buildPiSessionFileIndex(resolvePiSessionDirs(root, undefined, settingsDir));
    expect(index.get(uuid)).toBeDefined();
    expect(index.get(uuid)!.startsWith(settingsDir)).toBe(true);
  });

  it("an unassigned session stored in the settings dir gets its summary", () => {
    const settingsDir = makeTmpDir("kanban-settings-board-");
    const uuid = writeCliSession(settingsDir, "summary from the settings dir");
    recordStateFor(uuid);

    const withDir = loadKanbanData(root, settingsDir).projects[0]!.unassignedSessions[0]!;
    const withoutDir = loadKanbanData(root).projects[0]!.unassignedSessions[0]!;
    expect(withDir.fullUuid).toBe(uuid);
    expect(withDir.summary).toBe("summary from the settings dir");
    expect(
      withoutDir.summary,
      "without the settings dir the same session has no file to read, which is what the board showed before",
    ).toBe("");
  });
});

describe("_state scan — sidecar files never become sessions", () => {
  const STATE_UUID = "11111111-2222-3333-4444-555555555555";
  const PROJECT_NAME = "alpha";

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-state-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-state-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-state-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-state-pisession-");

    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    mkdirSync(join(root, PROJECT_NAME, "tasks"), { recursive: true });

    const stateDir = join(root, "_state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, `${STATE_UUID}.json`),
      JSON.stringify({ origin: "cc", project: PROJECT_NAME }),
    );
    writeFileSync(join(stateDir, `${STATE_UUID}.r1.capture`), "{}");
    writeFileSync(join(stateDir, `${STATE_UUID}.bind`), PROJECT_NAME);
    writeFileSync(join(stateDir, `${STATE_UUID}.touched`), "");
    writeFileSync(join(stateDir, `${STATE_UUID}.reads`), "project-notes/specs/a.md\n");
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("ignores a `<uuid>.r1.capture` round-identity sidecar — only the .json yields a session", () => {
    const data = loadKanbanData(root);
    const project = data.projects.find((p) => p.name === PROJECT_NAME);
    expect(project).toBeDefined();
    expect(project!.unassignedSessions).toHaveLength(1);
    expect(project!.unassignedSessions[0]!.fullUuid).toBe(STATE_UUID);
    expect(project!.unassignedSessions[0]!.shortId).toBe(STATE_UUID.replaceAll("-", "").slice(-12));
    expect(project!.unassignedSessions[0]!.source).toBe("cc");
  });

  it("ignores the .bind, .touched and .reads sidecars as well — no phantom session per file", () => {
    const data = loadKanbanData(root);
    const project = data.projects.find((p) => p.name === PROJECT_NAME);
    expect(project!.unassignedSessions.map((s) => s.fullUuid)).toEqual([STATE_UUID]);
  });

  it("reports no warnings when every index row resolves to a directory", () => {
    const data = loadKanbanData(root);
    expect(
      data.warnings,
      "non-vacuity guard for the missing-directory warning below: every index row in this fixture does resolve to a directory, so nothing may be reported here",
    ).toEqual([]);
  });
});

describe("loadKanbanData — C20 caller half: a root with no index.md", () => {
  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-noindex-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-noindex-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-noindex-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-noindex-pisession-");

    mkdirSync(join(root, "alpha", "tasks"), { recursive: true });
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("yields no projects when index.md cannot be read", () => {
    const data = loadKanbanData(root);
    expect(data.projects).toEqual([]);
  });
});

describe("loadKanbanData — an index row whose project directory is missing", () => {
  const PRESENT = "alpha";
  const MISSING = "ghost";

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-missingdir-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-missingdir-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-missingdir-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-missingdir-pisession-");

    writeFileSync(
      join(root, "index.md"),
      [
        "| Project | Description |",
        "| --- | --- |",
        `| ${PRESENT} | has a directory |`,
        `| ${MISSING} | row only, no directory |`,
        "",
      ].join("\n"),
    );
    mkdirSync(join(root, PRESENT, "tasks"), { recursive: true });
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("keeps the unresolvable project out of `projects`", () => {
    const data = loadKanbanData(root);
    expect(data.projects.map((p) => p.name)).toEqual([PRESENT]);
  });

  it("reports the miss as exactly one project-dir-not-found warning", () => {
    const data = loadKanbanData(root);
    expect(data.warnings).toEqual([{ kind: "project-dir-not-found", project: MISSING }]);
  });
});

function ref(date: string, shortId: string, summary: string, fullUuid = ""): KanbanSessionRef {
  return { date, shortId, summary, fullUuid, source: "unknown" };
}

describe("groupSessions — every @log entry survives, one group per session", () => {
  it("keeps all entries of a multi-round session in one group, newest-first", () => {
    const groups = groupSessions([
      ref("2026-08-20T01:00:00", "aaaaaaaa", "round 1"),
      ref("2026-08-20T03:00:00", "aaaaaaaa", "round 3"),
      ref("2026-08-20T02:00:00", "aaaaaaaa", "round 2"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.map((s) => s.summary)).toEqual(["round 3", "round 2", "round 1"]);
  });

  it("puts the newest entry at [0] — the row the old dedup used to keep", () => {
    const groups = groupSessions([
      ref("2026-08-19T09:00:00", "aaaaaaaa", "older"),
      ref("2026-08-20T09:00:00", "aaaaaaaa", "newest"),
    ]);
    expect(groups[0]![0]).toMatchObject({ date: "2026-08-20T09:00:00", summary: "newest" });
  });

  it("keys by fullUuid when it resolved, so one session is never split in two", () => {
    const groups = groupSessions([
      ref("2026-08-20T01:00:00", "aaaaaaaa", "first", UUID_A),
      ref("2026-08-20T02:00:00", "aaaaaaaa", "second", UUID_A),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
  });

  it("falls back to shortId when the uuid did not resolve", () => {
    const groups = groupSessions([
      ref("2026-08-20T01:00:00", "aaaaaaaa", "unresolved a"),
      ref("2026-08-20T01:00:00", "bbbbbbbb", "unresolved b"),
    ]);
    expect(groups.map((g) => g[0]!.shortId)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
  });

  it("keeps groups in first-occurrence order, not date order", () => {
    const groups = groupSessions([
      ref("2026-08-18T01:00:00", "aaaaaaaa", "oldest session, listed first"),
      ref("2026-08-20T01:00:00", "bbbbbbbb", "newest session, listed second"),
      ref("2026-08-19T01:00:00", "aaaaaaaa", "back to the first session"),
    ]);
    expect(groups.map((g) => g[0]!.shortId)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    expect(groups[0]).toHaveLength(2);
  });

  it("keeps file order for entries sharing a timestamp (stable sort)", () => {
    const groups = groupSessions([
      ref("2026-08-20T01:00:00", "aaaaaaaa", "written first"),
      ref("2026-08-20T01:00:00", "aaaaaaaa", "written second"),
    ]);
    expect(groups[0]!.map((s) => s.summary)).toEqual(["written first", "written second"]);
  });

  it("returns nothing for a task with no @log entries", () => {
    expect(groupSessions([])).toEqual([]);
  });
});

describe("tag resolution — tail-12 tags only, ambiguity refusal", () => {
  const PROJECT_NAME = "alpha";
  const ZERO_A = "00000000-0000-7000-8000-0000000aaaaa";
  const ZERO_B = "00000000-0000-7000-8000-0000000bbbbb";
  const SHARED_X = "11111111-0000-7000-8000-123456789abc";
  const SHARED_Y = "22222222-0000-7000-8000-123456789abc";
  const SHARED_TAG = "123456789abc";

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-tagres-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-tagres-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-tagres-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-tagres-pisession-");

    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    const todo = join(root, PROJECT_NAME, "tasks", "0_todo");
    mkdirSync(todo, { recursive: true });

    const stateDir = join(root, "_state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, `${ZERO_A}.json`),
      JSON.stringify({ origin: "pi", project: PROJECT_NAME }),
    );
    writeFileSync(
      join(stateDir, `${ZERO_B}.json`),
      JSON.stringify({ origin: "pi", project: PROJECT_NAME }),
    );
    writeFileSync(
      join(stateDir, `${UUID_A}.json`),
      JSON.stringify({ origin: "cc", project: PROJECT_NAME }),
    );
    for (const stem of [SHARED_X, SHARED_Y]) {
      writeFileSync(
        join(stateDir, `${stem}.json`),
        JSON.stringify({ origin: "cc", project: PROJECT_NAME }),
      );
    }

    writeFileSync(
      join(todo, "2026-08-26_tag-resolution.md"),
      [
        "# tag resolution fixture",
        "",
        "<!-- @log:begin -->",
        `- 2026-08-26T01:00:00+09:00 [s:${tailOf(ZERO_A)}]: tail tag of zero-prefix session A`,
        `- 2026-08-26T02:00:00+09:00 [s:${SHARED_TAG}]: tail tag shared by two stems`,
        "- 2026-08-26T03:00:00+09:00 [s:00000000]: 8-char tag shared by two stems",
        "- 2026-08-26T04:00:00+09:00 [s:aaaaaaaa]: 8-char tag with a unique prefix",
        "<!-- @log:end -->",
        "",
      ].join("\n"),
    );
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("resolves a 12-char tail tag to the one stem that owns it, despite the shared 8-char prefix", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    const group = task.sessions.find((g) => g[0]!.shortId === tailOf(ZERO_A));
    expect(group).toBeDefined();
    expect(group![0]).toMatchObject({ fullUuid: ZERO_A, source: "pi" });
  });

  it("attributes a tail tag shared by two stems to NOTHING — it groups under the raw tag string", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    const group = task.sessions.find((g) => g[0]!.shortId === SHARED_TAG);
    expect(group).toBeDefined();
    expect(group![0]!.fullUuid).toBe("");
    expect(group![0]!.source).toBe("unknown");
  });

  it("does not show an 8-char tag line, even one whose prefix has exactly one candidate", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    const shown = task.sessions.flat().map((s) => s.shortId);
    expect(shown).not.toContain("aaaaaaaa");
    expect(shown).not.toContain("00000000");
    expect(task.sessions.flat().map((s) => s.fullUuid)).not.toContain(UUID_A);
  });

  it("yields one group per tag: the resolved tail tag and the raw ambiguous tag", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    expect(task.sessions).toHaveLength(2);
  });

  it("lists every stem no tag resolved to exactly once in unassignedSessions, key-sharing stems included", () => {
    const project = loadKanbanData(root).projects[0]!;
    expect(project.unassignedSessions.map((s) => s.fullUuid).sort()).toEqual(
      [ZERO_B, UUID_A, SHARED_X, SHARED_Y].sort(),
    );
  });
});

describe("loadKanbanData — a task's @log entries reach the card grouped, none dropped", () => {
  const PROJECT_NAME = "alpha";
  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-group-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-group-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-group-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-group-pisession-");

    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    const todo = join(root, PROJECT_NAME, "tasks", "0_todo");
    mkdirSync(todo, { recursive: true });

    const stateDir = join(root, "_state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, `${UUID_A}.json`),
      JSON.stringify({ origin: "cc", project: PROJECT_NAME }),
    );
    writeFileSync(
      join(stateDir, `${UUID_B}.json`),
      JSON.stringify({ origin: "pi", project: PROJECT_NAME }),
    );

    writeFileSync(
      join(todo, "2026-08-20_grouping.md"),
      [
        "---",
        "priority: HIGH",
        "---",
        "",
        "# grouping fixture",
        "",
        "<!-- @log:begin -->",
        `- 2026-08-20T01:00:00+09:00 [s:${tailOf(UUID_A)}]: round one`,
        `- 2026-08-20T02:00:00+09:00 [s:${tailOf(UUID_A)}]: round two`,
        `- 2026-08-20T03:00:00+09:00 [s:${tailOf(UUID_A)}]: round three`,
        `- 2026-08-20T04:00:00+09:00 [s:${tailOf(UUID_B)}]: other session`,
        "<!-- @log:end -->",
        "",
      ].join("\n"),
    );
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("groups per session, not per entry, and keeps every summary", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    expect(task.sessions).toHaveLength(2);
    expect(task.sessions.flat().map((s) => s.summary)).toEqual([
      "round three",
      "round two",
      "round one",
      "other session",
    ]);
  });

  it("resolves each group to its session uuid and source", () => {
    const task = loadKanbanData(root).projects[0]!.tasks[0]!;
    expect(task.sessions[0]![0]).toMatchObject({ fullUuid: UUID_A, source: "cc" });
    expect(task.sessions[1]![0]).toMatchObject({ fullUuid: UUID_B, source: "pi" });
  });

  it("leaves no session unassigned — a grouped entry still counts as referenced", () => {
    const project = loadKanbanData(root).projects[0]!;
    expect(project.unassignedSessions).toEqual([]);
  });
});

describe("loadKanbanData — CRLF-written task file (taskflow's Python writers emit CRLF on win32)", () => {
  const PROJECT_NAME = "alpha";
  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;

  function makeFixture(rootPrefix: string, newline: "\n" | "\r\n"): string {
    const root = makeTmpDir(rootPrefix);
    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    const todo = join(root, PROJECT_NAME, "tasks", "0_todo");
    mkdirSync(todo, { recursive: true });
    const body = [
      "---",
      "priority: HIGH",
      "created: 2026-08-20",
      "updated: 2026-08-21",
      "---",
      "",
      "# crlf fixture",
      "",
      "<!-- @log:begin -->",
      "- 2026-08-20T01:00:00+09:00 [s:aaaaaaaa1111]: first round",
      "<!-- @log:end -->",
      "",
    ].join("\n");
    writeFileSync(join(todo, "2026-08-20_crlf-fixture.md"), body.replace(/\n/g, newline));
    return root;
  }

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-crlf-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-crlf-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-crlf-pisession-");
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("a CRLF task file and its LF twin produce identical priority/created/updated", () => {
    const lfRoot = makeFixture("kanban-crlf-lf-", "\n");
    process.env.TASKFLOW_PROJECT_ROOTS = lfRoot;
    const lfTask = loadKanbanData(lfRoot).projects[0]!.tasks[0]!;

    const crlfRoot = makeFixture("kanban-crlf-crlf-", "\r\n");
    process.env.TASKFLOW_PROJECT_ROOTS = crlfRoot;
    const crlfTask = loadKanbanData(crlfRoot).projects[0]!.tasks[0]!;

    expect(crlfTask.priority).toBe(lfTask.priority);
    expect(crlfTask.created).toBe(lfTask.created);
    expect(crlfTask.updated).toBe(lfTask.updated);
    expect(crlfTask.priority).toBe("HIGH");
    expect(crlfTask.created).toBe("2026-08-20");
    expect(crlfTask.updated).toBe("2026-08-21");
  });

  it("no captured field carries a trailing \\r into display", () => {
    const crlfRoot = makeFixture("kanban-crlf-cr-check-", "\r\n");
    process.env.TASKFLOW_PROJECT_ROOTS = crlfRoot;
    const task = loadKanbanData(crlfRoot).projects[0]!.tasks[0]!;
    expect(task.priority).not.toMatch(/\r/);
    expect(task.created).not.toMatch(/\r/);
    expect(task.updated).not.toMatch(/\r/);
    expect(task.h1).not.toMatch(/\r/);
    expect(task.sessions[0]![0]!.summary).not.toMatch(/\r/);
    expect(task.h1).toBe("crlf fixture");
  });
});

describe("loadKanbanData — a projects root that does not exist", () => {
  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-noroot-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-noroot-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-noroot-pisession-");
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  function seedRoot(prefix: string, project: string): string {
    const root = makeTmpDir(prefix);
    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${project} | seeded |`, ""].join("\n"),
    );
    mkdirSync(join(root, project, "tasks"), { recursive: true });
    return root;
  }

  it("names the missing `<cwd>/_projects` when the env is unset — no silent empty board", () => {
    delete process.env.TASKFLOW_PROJECT_ROOTS;
    const cwd = makeTmpDir("kanban-noroot-cwd-");
    const data = loadKanbanData(cwd);
    expect(data.warnings).toEqual([
      { kind: "projects-root-not-found", root: join(cwd, "_projects") },
    ]);
    expect(data.projects).toEqual([]);
  });

  it("reports the missing root only, when another configured root is present", () => {
    const present = seedRoot("kanban-noroot-present-", "alpha");
    const missing = join(makeTmpDir("kanban-noroot-gone-"), "not-created");
    process.env.TASKFLOW_PROJECT_ROOTS = present + ";" + missing;

    const data = loadKanbanData(present);
    expect(data.warnings).toEqual([{ kind: "projects-root-not-found", root: missing }]);
    expect(data.projects.map((p) => p.name)).toEqual(["alpha"]);
  });

  it("reports one warning per missing root, in the order the env lists them", () => {
    const gone = makeTmpDir("kanban-noroot-multi-");
    const missingA = join(gone, "a");
    const missingB = join(gone, "b");
    const present = seedRoot("kanban-noroot-multi-present-", "alpha");
    process.env.TASKFLOW_PROJECT_ROOTS = [missingA, present, missingB].join(";");

    const data = loadKanbanData(present);
    expect(data.warnings).toEqual([
      { kind: "projects-root-not-found", root: missingA },
      { kind: "projects-root-not-found", root: missingB },
    ]);
  });

  it("reports nothing when every configured root exists", () => {
    const a = seedRoot("kanban-noroot-ok-a-", "alpha");
    const b = seedRoot("kanban-noroot-ok-b-", "beta");
    process.env.TASKFLOW_PROJECT_ROOTS = a + ";" + b;

    const data = loadKanbanData(a);
    expect(
      data.warnings,
      "negative arm: a warning that fired whenever the code runs would satisfy every assertion above without observing anything",
    ).toEqual([]);
    expect(data.projects.map((p) => p.name).sort()).toEqual(["alpha", "beta"]);
  });

  it("diagnoses a separator-only env, which produces no root for the per-root loop to report", () => {
    const cwd = makeTmpDir("kanban-noroot-sep-");
    process.env.TASKFLOW_PROJECT_ROOTS = ";";

    const data = loadKanbanData(cwd);
    expect(data.warnings).toEqual([{ kind: "env-no-valid-roots", raw: ";" }]);
    expect(data.projects).toEqual([]);
    expect(data.warnings).not.toContainEqual(
      expect.objectContaining({ kind: "projects-root-not-found" }),
    );
  });

  it("echoes the raw env value so an invisible one (`;;`) is identifiable", () => {
    const cwd = makeTmpDir("kanban-noroot-sep2-");
    process.env.TASKFLOW_PROJECT_ROOTS = ";;";

    expect(loadKanbanData(cwd).warnings).toEqual([{ kind: "env-no-valid-roots", raw: ";;" }]);
  });

  it("does not fire for an empty env value, which falls back to `<cwd>/_projects`", () => {
    const cwd = makeTmpDir("kanban-noroot-empty-env-");
    mkdirSync(join(cwd, "_projects"), { recursive: true });
    process.env.TASKFLOW_PROJECT_ROOTS = "";

    const data = loadKanbanData(cwd);
    expect(data.warnings).toEqual([]);
  });
});

describe("resolveProjectRoots — values that yield no root at all", () => {
  let savedRoots: string | undefined;

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
  });

  it("returns an empty array for a separator-only value", () => {
    process.env.TASKFLOW_PROJECT_ROOTS = ";";
    expect(resolveProjectRoots("/ws")).toEqual([]);
    process.env.TASKFLOW_PROJECT_ROOTS = ";;";
    expect(resolveProjectRoots("/ws")).toEqual([]);
  });

  it("always yields exactly one root when the env is unset or empty", () => {
    delete process.env.TASKFLOW_PROJECT_ROOTS;
    expect(resolveProjectRoots("/ws")).toEqual([join("/ws", "_projects")]);
    process.env.TASKFLOW_PROJECT_ROOTS = "";
    expect(resolveProjectRoots("/ws")).toEqual([join("/ws", "_projects")]);
    expect(resolveProjectRoots("")).toEqual(["_projects"]);
  });
});

describe("project-notes tree - the board never walks it", () => {
  const TASK_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const PROJECT_NAME = "alpha";

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;

  function makeRoot(): string {
    const root = makeTmpDir("kanban-notes-");
    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    const todo = join(root, PROJECT_NAME, "tasks", "0_todo");
    mkdirSync(todo, { recursive: true });
    writeFileSync(
      join(todo, "2026-09-11_a.md"),
      [
        "---",
        "priority: HIGH",
        "created: 2026-09-11",
        "updated: 2026-09-11",
        "---",
        "",
        "# Task A",
        "",
        "<!-- @log:begin -->",
        `- 2026-09-11T17:00:00+09:00 [s:${TASK_UUID.replaceAll("-", "").slice(-12)}]: started`,
        "<!-- @log:end -->",
        "",
      ].join("\n"),
    );
    mkdirSync(join(root, "_state"), { recursive: true });
    writeFileSync(
      join(root, "_state", `${TASK_UUID}.json`),
      JSON.stringify({ origin: "cc", project: PROJECT_NAME }),
    );
    return root;
  }

  function addNotesTree(root: string): void {
    const notes = join(root, PROJECT_NAME, "project-notes");
    mkdirSync(join(notes, "specs"), { recursive: true });
    writeFileSync(
      join(notes, "index.md"),
      [
        "| File | Description | Tags | Updated |",
        "|------|-------------|------|---------|",
        "| specs/a.md | a spec | x | 2026-09-11 |",
        "| checks/setup.mjs | an attachment, not a note | x | 2026-09-11 |",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(notes, "specs", "a.md"),
      [
        "---",
        "summary: |-",
        "  A spec.",
        "anchors:",
        '  - "src/kanban/kanban-panel.ts"',
        "---",
        "",
        "# A",
        "",
      ].join("\n"),
    );
    const qmd = join(notes, ".qmd");
    mkdirSync(qmd, { recursive: true });
    writeFileSync(join(qmd, "index.sqlite"), "SQLite format 3");
    writeFileSync(join(qmd, "index.sqlite-wal"), "x");
    writeFileSync(join(qmd, "index.sqlite-shm"), "x");
    writeFileSync(join(qmd, "index.yml"), "collection: notes\n");
  }

  function boardShape(root: string): string {
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    const { generatedAt: _generatedAt, ...rest } = loadKanbanData(root);
    return JSON.stringify(rest).replaceAll(root.replaceAll("\\", "\\\\"), "<root>");
  }

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-notes-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-notes-pi-");
    process.env.PI_CODING_AGENT_SESSION_DIR = makeTmpDir("kanban-notes-pisession-");
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("yields the same board with and without project-notes/, .qmd/ and an attachment row", () => {
    const bare = makeRoot();
    const withNotes = makeRoot();
    addNotesTree(withNotes);

    const before = boardShape(bare);
    const after = boardShape(withNotes);

    expect(after).toBe(before);
  });

  it("counts the task once and reports no warning when .qmd/ is present", () => {
    const root = makeRoot();
    addNotesTree(root);
    process.env.TASKFLOW_PROJECT_ROOTS = root;

    const data = loadKanbanData(root);

    expect(data.totalTasks).toBe(1);
    expect(data.warnings).toEqual([]);
    expect(data.projects.map((p) => p.name)).toEqual([PROJECT_NAME]);
  });
});

describe("session source — checked against the Pi sessions the chat can open", () => {
  const PROJECT_NAME = "alpha";
  const PI_ON_TASK = "11110000-0000-7000-8000-00000000a001";
  const PI_UNASSIGNED = "22220000-0000-7000-8000-00000000a002";
  const CC_ON_TASK = "33330000-0000-4000-8000-00000000a003";
  const IN_BOTH = "44440000-0000-7000-8000-00000000a004";
  const PI_RECORDED_CC_ONLY = "55550000-0000-4000-8000-00000000a005";
  const CC_RECORDED_NOWHERE = "66660000-0000-4000-8000-00000000a006";
  const PI_RECORDED_NOWHERE = "77770000-0000-7000-8000-00000000a007";

  let savedRoots: string | undefined;
  let savedCc: string | undefined;
  let savedPi: string | undefined;
  let savedPiSession: string | undefined;
  let root: string;
  let listedDir: string;

  function recordState(uuid: string, origin: string): void {
    writeFileSync(
      join(root, "_state", `${uuid}.json`),
      JSON.stringify({ origin, project: PROJECT_NAME }),
    );
  }

  function writeCcTranscript(uuid: string): void {
    const dir = resolveCcProjectDirs(root)[0]!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${uuid}.jsonl`),
      JSON.stringify({
        type: "user",
        timestamp: "2026-11-27T12:00:00.000Z",
        message: { role: "user", content: "cc transcript" },
      }) + "\n",
    );
  }

  function listed(...ids: string[]): Extract<PiSessionListing, { ok: true }> {
    return {
      ok: true,
      sessions: ids.map((id) => ({
        id,
        path: join(listedDir, `2026-11-27T12-00-00-000Z_${id}.jsonl`),
      })),
    };
  }

  function taskRow(data: KanbanData, uuid: string): KanbanSessionRef | undefined {
    return data.projects[0]!.tasks[0]!.sessions.flat().find((s) => s.fullUuid === uuid);
  }

  function unassignedRow(data: KanbanData, uuid: string): KanbanSessionRef | undefined {
    return data.projects[0]!.unassignedSessions.find((s) => s.fullUuid === uuid);
  }

  beforeEach(() => {
    savedRoots = process.env.TASKFLOW_PROJECT_ROOTS;
    savedCc = process.env.CLAUDE_CONFIG_DIR;
    savedPi = process.env.PI_CODING_AGENT_DIR;
    savedPiSession = process.env.PI_CODING_AGENT_SESSION_DIR;

    root = makeTmpDir("kanban-source-");
    listedDir = makeTmpDir("kanban-source-listed-");
    process.env.TASKFLOW_PROJECT_ROOTS = root;
    process.env.CLAUDE_CONFIG_DIR = makeTmpDir("kanban-source-cc-");
    process.env.PI_CODING_AGENT_DIR = makeTmpDir("kanban-source-pi-");
    delete process.env.PI_CODING_AGENT_SESSION_DIR;

    writeFileSync(
      join(root, "index.md"),
      ["| Project | Description |", "| --- | --- |", `| ${PROJECT_NAME} | first |`, ""].join("\n"),
    );
    const todo = join(root, PROJECT_NAME, "tasks", "0_todo");
    mkdirSync(todo, { recursive: true });
    writeFileSync(
      join(todo, "2026-11-27_source.md"),
      [
        "# source fixture",
        "",
        "<!-- @log:begin -->",
        `- 2026-11-27T10:00:00+09:00 [s:${PI_ON_TASK.replaceAll("-", "").slice(-12)}]: pi on the task`,
        `- 2026-11-27T11:00:00+09:00 [s:${CC_ON_TASK.replaceAll("-", "").slice(-12)}]: cc on the task`,
        "<!-- @log:end -->",
        "",
      ].join("\n"),
    );

    mkdirSync(join(root, "_state"), { recursive: true });
    recordState(PI_ON_TASK, "cc");
    recordState(PI_UNASSIGNED, "cc");
    recordState(CC_ON_TASK, "cc");
    recordState(IN_BOTH, "cc");
    recordState(PI_RECORDED_CC_ONLY, "pi");
    recordState(CC_RECORDED_NOWHERE, "cc");
    recordState(PI_RECORDED_NOWHERE, "pi");

    writeCcTranscript(CC_ON_TASK);
    writeCcTranscript(IN_BOTH);
    writeCcTranscript(PI_RECORDED_CC_ONLY);
  });

  afterEach(() => {
    if (savedRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
    else process.env.TASKFLOW_PROJECT_ROOTS = savedRoots;
    if (savedCc === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedCc;
    if (savedPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedPi;
    if (savedPiSession === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedPiSession;
  });

  it("marks a listed Pi session pi on its task row and in the unassigned list, though its state records cc", () => {
    const unchecked = loadKanbanData(root);
    expect(
      taskRow(unchecked, PI_ON_TASK)?.source,
      "without a listing the recorded origin is all the board has",
    ).toBe("cc");
    expect(unassignedRow(unchecked, PI_UNASSIGNED)?.source).toBe("cc");

    const data = loadKanbanData(root, undefined, listed(PI_ON_TASK, PI_UNASSIGNED, IN_BOTH));
    expect(taskRow(data, PI_ON_TASK)?.source).toBe("pi");
    expect(unassignedRow(data, PI_UNASSIGNED)?.source).toBe("pi");
    expect(data.warnings).toEqual([]);
  });

  it("keeps cc for a session that has a Claude Code transcript and no Pi session", () => {
    const data = loadKanbanData(root, undefined, listed(PI_ON_TASK, PI_UNASSIGNED, IN_BOTH));
    expect(taskRow(data, CC_ON_TASK)?.source).toBe("cc");
  });

  it("marks a session unknown when a Pi session and a Claude Code transcript share its id", () => {
    const data = loadKanbanData(root, undefined, listed(PI_ON_TASK, PI_UNASSIGNED, IN_BOTH));
    expect(unassignedRow(data, IN_BOTH)?.source).toBe("unknown");
  });

  it("marks a recorded pi unknown when only a Claude Code transcript has its id", () => {
    expect(unassignedRow(loadKanbanData(root), PI_RECORDED_CC_ONLY)?.source).toBe("pi");
    const data = loadKanbanData(root, undefined, listed(PI_ON_TASK, PI_UNASSIGNED, IN_BOTH));
    expect(unassignedRow(data, PI_RECORDED_CC_ONLY)?.source).toBe("unknown");
  });

  it("keeps the recorded origin of a session that neither harness has", () => {
    const data = loadKanbanData(root, undefined, listed(PI_ON_TASK, PI_UNASSIGNED, IN_BOTH));
    expect(unassignedRow(data, CC_RECORDED_NOWHERE)?.source).toBe("cc");
    expect(unassignedRow(data, PI_RECORDED_NOWHERE)?.source).toBe("pi");
  });

  it("takes a failed listing as evidence about no id and reports it, unlike an empty listing", () => {
    const failed = loadKanbanData(root, undefined, { ok: false, error: "listing failed: EACCES" });
    expect(unassignedRow(failed, PI_UNASSIGNED)?.source).toBe("cc");
    expect(
      unassignedRow(failed, PI_RECORDED_CC_ONLY)?.source,
      "a recorded pi contradicted by a Claude Code transcript needs no Pi listing to be seen",
    ).toBe("unknown");
    expect(failed.warnings).toEqual([
      { kind: "pi-session-list-failed", error: "listing failed: EACCES" },
    ]);

    const empty = loadKanbanData(root, undefined, { ok: true, sessions: [] });
    expect(unassignedRow(empty, PI_UNASSIGNED)?.source).toBe("cc");
    expect(empty.warnings).toEqual([]);
  });

  it("reads an unassigned Pi session's summary from its listed path when no scanned session dir holds it", () => {
    const listing = listed(PI_UNASSIGNED);
    writeFileSync(
      listing.sessions[0]!.path,
      [
        JSON.stringify({
          type: "session",
          id: PI_UNASSIGNED,
          timestamp: "2026-11-27T12:00:00.000Z",
          cwd: root,
        }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: "summary from the listed path" },
        }),
        "",
      ].join("\n"),
    );

    const row = unassignedRow(loadKanbanData(root, undefined, listing), PI_UNASSIGNED);
    expect(row?.source).toBe("pi");
    expect(row?.summary).toBe("summary from the listed path");
    expect(row?.date).toBe("2026-11-27");
  });
});
