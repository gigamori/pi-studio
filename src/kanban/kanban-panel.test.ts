import { resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  groupSessions,
  isInsideProjectRoots,
  resolveProjectRoots,
} from "./kanban-data-provider.ts";
import type { KanbanData, KanbanSessionRef, KanbanWarning } from "./kanban-data-provider.ts";

vi.mock("vscode", () => ({}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => "/agent-dir",
}));

const {
  postProcessPathLinks,
  buildKanbanHtml,
  fenceFrontmatter,
  ENV_NO_VALID_ROOTS_PHRASE,
  ENV_NO_VALID_ROOTS_DENY_MESSAGE,
} = await import("./kanban-panel.ts");

const WS = resolve("/ws").replace(/\\/g, "/");
const PROJECTS_ROOT = WS + "/_projects";
const MD_FILE = PROJECTS_ROOT + "/demo/project-notes/index.md";

function canon(p: string): string {
  return resolve(p).split(sep).join("/");
}

function anchor(dataPath: string, text: string): string {
  return `<a href="#" class="auto-path-link" data-path="${dataPath}">${text}</a>`;
}

describe("postProcessPathLinks", () => {
  it("links an in-bounds rel path and puts the normalized absolute path in data-path", () => {
    const out = postProcessPathLinks("<p>project-notes/specs/foo.md</p>", MD_FILE, PROJECTS_ROOT);
    expect(out).toBe(
      "<p>" +
        anchor(PROJECTS_ROOT + "/demo/project-notes/specs/foo.md", "project-notes/specs/foo.md") +
        "</p>",
    );
  });

  it("resolves a `_projects/<proj>/` prefixed path against cwd, not the derived project root", () => {
    const out = postProcessPathLinks("<p>_projects/other/handoff/x.md</p>", MD_FILE, PROJECTS_ROOT);
    expect(out).toBe(
      "<p>" +
        anchor(PROJECTS_ROOT + "/other/handoff/x.md", "_projects/other/handoff/x.md") +
        "</p>",
    );
    expect(out).not.toContain(PROJECTS_ROOT + "/demo/_projects/");
  });

  it("leaves an out-of-bounds `..` path as plain text instead of an unopenable link", () => {
    const html = "<p>project-notes/../../../x.md</p>";
    const out = postProcessPathLinks(html, MD_FILE, PROJECTS_ROOT);
    expect(out).toBe(html);
    expect(out).not.toContain("<a ");
    expect(out).not.toContain("auto-path-link");
  });

  it("still links an in-bounds path that contains `..`, with a normalized data-path", () => {
    const out = postProcessPathLinks(
      "<p>tasks/../project-notes/foo.md</p>",
      MD_FILE,
      PROJECTS_ROOT,
    );
    expect(out).toBe(
      "<p>" +
        anchor(PROJECTS_ROOT + "/demo/project-notes/foo.md", "tasks/../project-notes/foo.md") +
        "</p>",
    );
    expect(/data-path="([^"]*)"/.exec(out)?.[1]).not.toContain("..");
  });

  it("keeps the link text byte-identical to the matched input string", () => {
    for (const pathStr of [
      "project-notes/specs/foo.md",
      "tasks/../project-notes/foo.md",
      "_projects/other/handoff/x.md",
      "plans/a.b@c-d_e.md",
    ]) {
      const out = postProcessPathLinks(`<p>${pathStr}</p>`, MD_FILE, PROJECTS_ROOT);
      expect(out).toContain(`>${pathStr}</a>`);
    }
  });

  it("does not double-link a path that already sits inside an <a> tag", () => {
    const html = `<p><a href="cmd:open">project-notes/specs/foo.md</a></p>`;
    const out = postProcessPathLinks(html, MD_FILE, PROJECTS_ROOT);
    expect(out).toBe(html);
    expect(out.match(/<a[\s>]/g)).toHaveLength(1);
    expect(out).not.toContain("auto-path-link");
    expect(out).not.toContain("\x00");
  });

  it("passes the html through untouched when the project root cannot be derived", () => {
    const html = "<p>project-notes/specs/foo.md</p>";
    expect(postProcessPathLinks(html, WS + "/notes/index.md", PROJECTS_ROOT)).toBe(html);
    expect(postProcessPathLinks(html, PROJECTS_ROOT + "/loose.md", PROJECTS_ROOT)).toBe(html);
  });
});

function dataWith(warnings: KanbanWarning[]): KanbanData {
  return { projects: [], totalTasks: 0, generatedAt: "2026-08-19 12:00:00", warnings };
}

function html(warnings: KanbanWarning[]): string {
  return buildKanbanHtml(dataWith(warnings), "hljs.js", "purify.js", "vscode-webview://x", true);
}

const BANNER_OPEN = '<div class="warn-banner"';

describe("buildKanbanHtml — project-dir-not-found banner", () => {
  it("emits no banner element at all when warnings is empty", () => {
    const out = html([]);
    expect(out).not.toContain(BANNER_OPEN);
    expect(out).not.toContain('<div class="warn-text">');
    expect(out).not.toContain("excluded from this board");
  });

  it("names every unresolved project and says the directory is what is missing", () => {
    const out = html([
      { kind: "project-dir-not-found", project: "ghost" },
      { kind: "project-dir-not-found", project: "phantom" },
    ]);
    expect(out).toContain(BANNER_OPEN);
    expect(out).toContain("2 projects excluded from this board.");
    expect(out).toContain(">ghost</code>");
    expect(out).toContain(">phantom</code>");
    expect(out).toContain("_projects/index.md");
    expect(out).toContain("no directory of that name exists");
    expect(out.indexOf(BANNER_OPEN)).toBeLessThan(out.indexOf('id="board-status"'));
    expect(out.indexOf(BANNER_OPEN)).toBeLessThan(out.indexOf('id="board-project"'));
  });

  it('says "1 project" for a single warning', () => {
    expect(html([{ kind: "project-dir-not-found", project: "ghost" }])).toContain(
      "1 project excluded from this board.",
    );
  });

  it("escapes the project name, which is user-supplied text", () => {
    const out = html([{ kind: "project-dir-not-found", project: '<img src=x onerror="a()">' }]);
    expect(out).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(out).not.toContain("<img src=x");
  });
});

describe("buildKanbanHtml — projects-root-not-found banner", () => {
  const GONE = PROJECTS_ROOT;

  it("names the missing root and says how to opt in", () => {
    const out = html([{ kind: "projects-root-not-found", root: GONE }]);
    expect(out).toContain(BANNER_OPEN);
    expect(out).toContain("1 projects root not found.");
    expect(out).toContain(`>${GONE}</code>`);
    expect(out).toContain("mkdir _projects");
    expect(out).toContain("TASKFLOW_PROJECT_ROOTS");
    expect(out.indexOf(BANNER_OPEN)).toBeLessThan(out.indexOf('id="board-status"'));
  });

  it("does not borrow the project-dir-not-found wording", () => {
    const out = html([{ kind: "projects-root-not-found", root: GONE }]);
    expect(out).not.toContain("excluded from this board");
    expect(out).not.toContain("no directory of that name exists");
  });

  it("lists every missing root when several are configured", () => {
    const out = html([
      { kind: "projects-root-not-found", root: GONE },
      { kind: "projects-root-not-found", root: WS + "/state-b" },
    ]);
    expect(out).toContain("2 projects roots not found.");
    expect(out).toContain(`>${WS}/state-b</code>`);
  });

  it("escapes the root path — it is a value, and this banner is outside DOMPurify", () => {
    const out = html([{ kind: "projects-root-not-found", root: '<img src=x onerror="a()">' }]);
    expect(out).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(out).not.toContain("<img src=x");
  });

  it("renders both banners when a root AND a project directory are missing", () => {
    const out = html([
      { kind: "projects-root-not-found", root: GONE },
      { kind: "project-dir-not-found", project: "ghost" },
    ]);
    expect(out).toContain("1 projects root not found.");
    expect(out).toContain("1 project excluded from this board.");
    expect(out.match(/<div class="warn-banner"/g)).toHaveLength(2);
  });
});

describe("buildKanbanHtml — env-no-valid-roots banner", () => {
  it("states the cause and echoes the raw value, which is invisible in a settings UI", () => {
    const out = html([{ kind: "env-no-valid-roots", raw: ";" }]);
    expect(out).toContain(BANNER_OPEN);
    expect(out).toContain(ENV_NO_VALID_ROOTS_PHRASE);
    expect(out).toContain(">;</code>");
    expect(out).toContain("the board is empty and every open is denied");
    expect(out.indexOf(BANNER_OPEN)).toBeLessThan(out.indexOf('id="board-status"'));
  });

  it("renders above the projects-root-not-found banner", () => {
    const out = html([
      { kind: "projects-root-not-found", root: PROJECTS_ROOT },
      { kind: "env-no-valid-roots", raw: ";" },
    ]);
    expect(out.match(/<div class="warn-banner"/g)).toHaveLength(2);
    expect(out.indexOf(ENV_NO_VALID_ROOTS_PHRASE)).toBeLessThan(
      out.indexOf("projects root not found."),
    );
  });

  it("does not borrow either sibling banner's wording", () => {
    const out = html([{ kind: "env-no-valid-roots", raw: ";" }]);
    expect(out).not.toContain("excluded from this board");
    expect(out).not.toContain("projects root not found.");
  });

  it("escapes the raw env value — it is a value, and this banner is outside DOMPurify", () => {
    const out = html([{ kind: "env-no-valid-roots", raw: '<img src=x onerror="a()">' }]);
    expect(out).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(out).not.toContain("<img src=x");
  });

  it("does not render for the other warning kinds", () => {
    const out = html([
      { kind: "projects-root-not-found", root: PROJECTS_ROOT },
      { kind: "project-dir-not-found", project: "ghost" },
    ]);
    expect(out).not.toContain(ENV_NO_VALID_ROOTS_PHRASE);
  });
});

describe("buildKanbanHtml — pi-session-list-failed banner", () => {
  it("says the links were not checked and shows the error", () => {
    const out = html([{ kind: "pi-session-list-failed", error: "EACCES: session dir" }]);
    expect(out).toContain(BANNER_OPEN);
    expect(out).toContain("Pi sessions could not be listed.");
    expect(out).toContain("Pi sessions could not be checked; links may show the wrong harness.");
    expect(out).toContain(">EACCES: session dir</code>");
    expect(out.indexOf(BANNER_OPEN)).toBeLessThan(out.indexOf('id="board-status"'));
  });

  it("escapes the error text — it is a value, and this banner is outside DOMPurify", () => {
    const out = html([{ kind: "pi-session-list-failed", error: '<img src=x onerror="a()">' }]);
    expect(out).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(out).not.toContain("<img src=x");
  });

  it("does not render for the other warning kinds", () => {
    const out = html([
      { kind: "projects-root-not-found", root: PROJECTS_ROOT },
      { kind: "project-dir-not-found", project: "ghost" },
      { kind: "env-no-valid-roots", raw: ";" },
    ]);
    expect(out).not.toContain("Pi sessions could not be listed.");
  });
});

describe("buildKanbanHtml — a session link carries its source to the click", () => {
  const PI_UUID = "019a0000-0000-7000-8000-0000000000a1";
  const CC_UUID = "bbbb0000-0000-4000-8000-0000000000b2";

  function sessionRef(fullUuid: string, source: KanbanSessionRef["source"]): KanbanSessionRef {
    return { date: "2026-11-27", shortId: fullUuid.slice(-12), summary: source, fullUuid, source };
  }

  it("writes each row's source into data-source on its task row and its no-task row", () => {
    const data: KanbanData = {
      projects: [
        {
          name: "alpha",
          description: "d",
          tasks: [
            {
              status: "0_todo",
              h1: "source fixture",
              priority: "HIGH",
              project: "alpha",
              created: "2026-11-27",
              updated: "2026-11-27",
              filePath: PROJECTS_ROOT + "/alpha/tasks/0_todo/t.md",
              sessions: groupSessions([sessionRef(PI_UUID, "pi")]),
            },
          ],
          unassignedSessions: [sessionRef(CC_UUID, "cc")],
        },
      ],
      totalTasks: 1,
      generatedAt: "2026-11-27 12:00",
      warnings: [],
    };
    const out = buildKanbanHtml(data, "hljs.js", "purify.js", "vscode-webview://x", true);

    expect(out).toContain(`data-uuid="${PI_UUID}" data-source="pi" class="session-link"`);
    expect(out).toContain(`data-uuid="${CC_UUID}" data-source="cc" class="session-link"`);
    expect(out).not.toContain(`data-uuid="${PI_UUID}" data-source="cc"`);
    expect(out).not.toContain(`data-uuid="${CC_UUID}" data-source="pi"`);
    expect(out).toContain("source: link.dataset.source");
  });
});

describe("ENV_NO_VALID_ROOTS_DENY_MESSAGE", () => {
  it("is built from the same phrase the banner uses", () => {
    expect(ENV_NO_VALID_ROOTS_DENY_MESSAGE).toContain(ENV_NO_VALID_ROOTS_PHRASE);
  });

  it("is a denial that names the env, not the generic containment wording", () => {
    expect(ENV_NO_VALID_ROOTS_DENY_MESSAGE.startsWith("Access denied:")).toBe(true);
    expect(ENV_NO_VALID_ROOTS_DENY_MESSAGE).toContain("TASKFLOW_PROJECT_ROOTS");
    expect(ENV_NO_VALID_ROOTS_DENY_MESSAGE).not.toContain("outside _projects/");
  });
});

const UUID_A = "aaaaaaaa-1111-2222-3333-444444444444";

function entry(date: string, shortId: string, summary: string, fullUuid = ""): KanbanSessionRef {
  return { date, shortId, summary, fullUuid, source: fullUuid ? "cc" : "unknown" };
}

function legacyRow(s: KanbanSessionRef): string {
  const cells =
    `<span class="s-date">${s.date}</span>` +
    `<span class="s-id">[${s.shortId}]</span>` +
    `<span class="s-summary">${s.summary}</span>`;
  return s.fullUuid
    ? `<li><a href="#" data-uuid="${s.fullUuid}" data-source="${s.source}" class="session-link">${cells}</a></li>`
    : `<li class="no-uuid">${cells}</li>`;
}

function boardWith(entries: KanbanSessionRef[]): string {
  const data: KanbanData = {
    projects: [
      {
        name: "alpha",
        description: "d",
        tasks: [
          {
            status: "1_in_progress",
            h1: "grouping fixture",
            priority: "HIGH",
            project: "alpha",
            created: "2026-08-01",
            updated: "2026-08-20",
            filePath: PROJECTS_ROOT + "/alpha/tasks/1_in_progress/t.md",
            sessions: groupSessions(entries),
          },
        ],
        unassignedSessions: [],
      },
    ],
    totalTasks: 1,
    generatedAt: "2026-08-20 12:00:00",
    warnings: [],
  };
  return buildKanbanHtml(data, "hljs.js", "purify.js", "vscode-webview://x", true);
}

const ROUND_1 = entry("2026-08-20T01:00:00", "aaaaaaaa", "round one", UUID_A);
const ROUND_2 = entry("2026-08-20T02:00:00", "aaaaaaaa", "round two", UUID_A);
const ROUND_3 = entry("2026-08-20T03:00:00", "aaaaaaaa", "round three", UUID_A);
const LONE = entry("2026-08-20T04:00:00", "bbbbbbbb", "other session");

describe("renderCard — many @log entries from one session", () => {
  it("labels the card by SESSIONS, not by entries", () => {
    const out = boardWith([ROUND_1, ROUND_2, ROUND_3, LONE]);
    expect(out).toContain('<span class="expand-hint">▸ 2 sessions</span>');
    expect(out).not.toContain("4 sessions</span>");
  });

  it("says `1 session` (singular) when every entry belongs to one session", () => {
    const out = boardWith([ROUND_1, ROUND_2, ROUND_3]);
    expect(out).toContain('<span class="expand-hint">▸ 1 session</span>');
    expect(out).not.toContain("3 sessions</span>");
  });

  it("renders every entry's text — none is dropped from the card", () => {
    const out = boardWith([ROUND_1, ROUND_2, ROUND_3, LONE]);
    for (const s of [ROUND_1, ROUND_2, ROUND_3, LONE]) {
      expect(out).toContain(`<span class="s-summary">${s.summary}</span>`);
    }
  });

  it("nests the older entries behind a `+N` group, N counting only what is hidden", () => {
    const out = boardWith([ROUND_1, ROUND_2, ROUND_3, LONE]);
    expect(out).toContain('<details class="sgroup">');
    expect(out).toContain('<span class="more-badge">+2</span>');
    expect(out).not.toContain('<span class="more-badge">+3</span>');
    const summaryStart = out.indexOf("<summary>" + '<a href="#" data-uuid="' + UUID_A);
    expect(summaryStart).toBeGreaterThan(-1);
    expect(out.indexOf("round three")).toBeLessThan(out.indexOf('<ul class="sessions sub">'));
    expect(out.indexOf('<ul class="sessions sub">')).toBeLessThan(out.indexOf("round two"));
  });

  it("leaves a single-entry group byte-identical to the pre-grouping row", () => {
    const out = boardWith([ROUND_3, LONE]);
    expect(out).toContain(legacyRow(ROUND_3));
    expect(out).toContain(legacyRow(LONE));
    expect(out).not.toContain('<details class="sgroup">');
    expect(out).not.toContain('<span class="more-badge">');
  });
});

const ENV_ROOT_A = canon("/state-a");
const ENV_ROOT_B = canon("/state-b");

let savedProjectRoots: string | undefined;

function saveProjectRootsEnv(): void {
  savedProjectRoots = process.env.TASKFLOW_PROJECT_ROOTS;
}

function restoreProjectRootsEnv(): void {
  if (savedProjectRoots === undefined) delete process.env.TASKFLOW_PROJECT_ROOTS;
  else process.env.TASKFLOW_PROJECT_ROOTS = savedProjectRoots;
}

describe("isInsideProjectRoots — TASKFLOW_PROJECT_ROOTS unset", () => {
  beforeEach(() => {
    saveProjectRootsEnv();
    delete process.env.TASKFLOW_PROJECT_ROOTS;
  });
  afterEach(restoreProjectRootsEnv);

  it("resolves to exactly `<cwd>/_projects`", () => {
    expect(resolveProjectRoots(WS).map(canon)).toEqual([PROJECTS_ROOT]);
  });

  it("allows the root itself and a file under it", () => {
    const roots = resolveProjectRoots(WS);
    expect(
      isInsideProjectRoots(PROJECTS_ROOT, roots),
      "allow arm: every deny case below also holds for a predicate that returns false unconditionally, so this is what proves the subject is reached",
    ).toBe(true);
    expect(isInsideProjectRoots(PROJECTS_ROOT + "/demo/tasks/0_todo/a.md", roots)).toBe(true);
  });

  it("denies a sibling that merely shares the root's prefix, and an unrelated path", () => {
    const roots = resolveProjectRoots(WS);
    expect(
      isInsideProjectRoots(WS + "/_projects-evil/x.md", roots),
      'this case is why the check is `path === root || path.startsWith(root + "/")` and not a bare startsWith',
    ).toBe(false);
    expect(isInsideProjectRoots(WS + "/notes/x.md", roots)).toBe(false);
  });

  it("denies a non-canonical path that escapes the root through `..`", () => {
    const roots = resolveProjectRoots(WS);
    expect(isInsideProjectRoots(PROJECTS_ROOT + "/../secrets.md", roots)).toBe(false);
    expect(isInsideProjectRoots(PROJECTS_ROOT + "/../_projects-evil/x.md", roots)).toBe(false);
  });

  it("still allows a `..` path that lands back inside the root after normalization", () => {
    const roots = resolveProjectRoots(WS);
    expect(isInsideProjectRoots(PROJECTS_ROOT + "/demo/../demo/a.md", roots)).toBe(true);
  });
});

describe("isInsideProjectRoots — TASKFLOW_PROJECT_ROOTS set (data and boundary agree)", () => {
  beforeEach(() => {
    saveProjectRootsEnv();
    process.env.TASKFLOW_PROJECT_ROOTS = ENV_ROOT_A + ";" + ENV_ROOT_B;
  });
  afterEach(restoreProjectRootsEnv);

  it("splits on `;` and ignores cwd entirely (taskflow contract, unchanged)", () => {
    expect(resolveProjectRoots(WS)).toEqual([ENV_ROOT_A, ENV_ROOT_B]);
  });

  it("allows a file under each env root — the arm the old boundary always denied", () => {
    const roots = resolveProjectRoots(WS);
    expect(isInsideProjectRoots(ENV_ROOT_A + "/demo/tasks/0_todo/a.md", roots)).toBe(true);
    expect(isInsideProjectRoots(ENV_ROOT_B + "/other/handoff/x.md", roots)).toBe(true);
  });

  it("denies anything outside every listed root, `<cwd>/_projects` included", () => {
    const roots = resolveProjectRoots(WS);
    expect(isInsideProjectRoots(PROJECTS_ROOT + "/demo/a.md", roots)).toBe(false);
    expect(isInsideProjectRoots(ENV_ROOT_A + "-evil/x.md", roots)).toBe(false);
    expect(isInsideProjectRoots(canon("/elsewhere") + "/x.md", roots)).toBe(false);
  });

  it("canonicalizes a root written with a trailing separator", () => {
    process.env.TASKFLOW_PROJECT_ROOTS = ENV_ROOT_A + "/";
    const roots = resolveProjectRoots(WS);
    expect(roots).toEqual([ENV_ROOT_A + "/"]);
    expect(isInsideProjectRoots(ENV_ROOT_A + "/demo/a.md", roots)).toBe(true);
    expect(isInsideProjectRoots(ENV_ROOT_A, roots)).toBe(true);
    expect(isInsideProjectRoots(ENV_ROOT_A + "-evil/x.md", roots)).toBe(false);
  });

  it("canonicalizes a root written in the host's native separator form", () => {
    process.env.TASKFLOW_PROJECT_ROOTS = ENV_ROOT_A.split("/").join(sep);
    const roots = resolveProjectRoots(WS);
    expect(isInsideProjectRoots(ENV_ROOT_A + "/demo/a.md", roots)).toBe(true);
    expect(isInsideProjectRoots(ENV_ROOT_A + "-evil/x.md", roots)).toBe(false);
  });
});

describe("postProcessPathLinks — projects root that does not end in `_projects`", () => {
  const ENV_MD = ENV_ROOT_A + "/demo/project-notes/index.md";

  it("keeps a `_projects/…` path a link instead of dropping it to plain text", () => {
    const out = postProcessPathLinks("<p>_projects/other/handoff/x.md</p>", ENV_MD, ENV_ROOT_A);
    expect(out).toBe(
      "<p>" +
        anchor(ENV_ROOT_A + "/_projects/other/handoff/x.md", "_projects/other/handoff/x.md") +
        "</p>",
    );
    expect(out).toContain("auto-path-link");
  });

  it("resolves the link inside the root — never above it", () => {
    const out = postProcessPathLinks("<p>_projects/other/handoff/x.md</p>", ENV_MD, ENV_ROOT_A);
    const dataPath = /data-path="([^"]*)"/.exec(out)?.[1];
    expect(dataPath).toBeDefined();
    expect(dataPath!.startsWith(ENV_ROOT_A + "/")).toBe(true);
  });

  it("still resolves a project-relative path against the derived project root", () => {
    const out = postProcessPathLinks("<p>project-notes/specs/foo.md</p>", ENV_MD, ENV_ROOT_A);
    expect(out).toBe(
      "<p>" +
        anchor(ENV_ROOT_A + "/demo/project-notes/specs/foo.md", "project-notes/specs/foo.md") +
        "</p>",
    );
  });

  it("still refuses to link a path that escapes the root", () => {
    const html = "<p>project-notes/../../../x.md</p>";
    expect(postProcessPathLinks(html, ENV_MD, ENV_ROOT_A)).toBe(html);
  });
});

describe("fenceFrontmatter — note frontmatter is opaque", () => {
  const NOTE = [
    "---",
    "summary: |-",
    "  A note summary that runs to a second line.",
    "  It mentions `anchors:` and a path like src/kanban/kanban-panel.ts::fenceFrontmatter.",
    "anchors:",
    '  - "src/kanban/kanban-data-provider.ts::scanStateDir"',
    '  - "docs/dev/architecture.md"',
    "tags: [kanban, notes]",
    "---",
    "",
    "# Title",
    "",
    "Body.",
    "",
  ].join("\n");

  it("wraps the whole frontmatter in a yaml fence and parses no field", () => {
    const out = fenceFrontmatter(NOTE);

    expect(out.startsWith("```yaml\nsummary: |-\n")).toBe(true);
    expect(out).toContain('  - "src/kanban/kanban-data-provider.ts::scanStateDir"');
    expect(out).toContain("tags: [kanban, notes]\n```\n\n\n# Title");
    expect(out.endsWith("# Title\n\nBody.\n")).toBe(true);
  });

  it("keeps a summary containing replacement patterns byte-identical", () => {
    const body = "  Broken by String.replace: $& and $` and $1 and $$ all survive.";
    const note = ["---", "summary: |-", body, "---", "", "Body.", ""].join("\n");

    const out = fenceFrontmatter(note);

    expect(out).toBe("```yaml\nsummary: |-\n" + body + "\n```\n\n\nBody.\n");
  });

  it("returns content unchanged when there is no frontmatter", () => {
    const plain = "# Title\n\nBody.\n";

    expect(fenceFrontmatter(plain)).toBe(plain);
  });

  it("closes the fence at the frontmatter terminator, not at a later rule", () => {
    const note = ["---", "tags: [a]", "---", "", "Intro.", "", "---", "", "After.", ""].join("\n");

    const out = fenceFrontmatter(note);

    expect(out).toBe("```yaml\ntags: [a]\n```\n\n\nIntro.\n\n---\n\nAfter.\n");
  });
});

describe("buildKanbanHtml — img-src follows allowRemoteImages", () => {
  function policyOf(allowRemoteImages: boolean): string {
    const out = buildKanbanHtml(
      dataWith([]),
      "hljs.js",
      "purify.js",
      "vscode-webview://x",
      allowRemoteImages,
    );
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(out)?.[1] ?? "";
    expect(csp, "the board must carry a Content-Security-Policy meta").not.toBe("");
    return csp;
  }

  function imgSrcOf(allowRemoteImages: boolean): string {
    const directive = policyOf(allowRemoteImages)
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("img-src "));
    expect(directive, "the policy must carry an img-src directive").toBeDefined();
    return directive!;
  }

  it("lists data: and https: sources when remote images are allowed", () => {
    expect(imgSrcOf(true)).toBe("img-src vscode-webview://x data: https:");
  });

  it("drops https: and keeps the webview's own and data: sources when they are not", () => {
    expect(imgSrcOf(false)).toBe("img-src vscode-webview://x data:");
  });

  it("changes nothing else in the policy", () => {
    const strip = (policy: string) =>
      policy
        .replace(/nonce-[A-Za-z0-9+/=_-]+/, "nonce-N")
        .replace(/img-src [^;]*;?/, "")
        .trim();

    expect(strip(policyOf(false))).toBe(strip(policyOf(true)));
  });
});
