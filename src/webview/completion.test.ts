// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { Completions, formatCompletionPath, type CompletionDeps } from "./completion.ts";
import type { CmdEntry, HostBoundMsg } from "./protocol.ts";
import type { AgentInterface } from "@gigamori/pi-web-ui";

function makeRow(left: string, right: string): HTMLElement {
  const el = document.createElement("div");
  el.textContent = `${left} ${right}`;
  return el;
}

function setup(extra: Partial<CompletionDeps> = {}) {
  const posts: HostBoundMsg[] = [];
  const container = document.createElement("div");
  const editor = document.createElement("message-editor");
  const attachments = [{ id: "image" }];
  (editor as unknown as { attachments: unknown[] }).attachments = attachments;
  const card = document.createElement("div");
  card.className = "rounded-xl";
  const textarea = document.createElement("textarea");
  card.appendChild(textarea);
  editor.appendChild(card);
  container.appendChild(editor);

  const setInput = vi.fn((v: string) => {
    textarea.value = v;
  });
  const ui = {
    querySelector: (sel: string) => container.querySelector(sel),
    setInput,
  } as unknown as AgentInterface;

  const deps: CompletionDeps = {
    postMsg: (m) => posts.push(m),
    ui,
    makeRow,
    esc: (s) => s,
    ...extra,
  };
  const completions = new Completions(deps);
  return { completions, posts, textarea, setInput, attachments };
}

const CATALOG: CmdEntry[] = [
  { label: "/help", description: "show help", category: "built-in" },
  { label: "/init", description: "initialise", category: "built-in" },
  { label: "/mySkill", description: "a skill", category: "skill" },
];

describe("Completions.slash", () => {
  it("filters the catalog by label/description and groups by category header", () => {
    const { completions } = setup();
    completions.setCatalog(CATALOG);
    completions.slash.open(0);
    completions.slash.render("");
    const overlay = completions.slash.overlay;
    expect(overlay.querySelectorAll("[data-si]").length).toBe(3);
    const headers = Array.from(overlay.children)
      .filter((c) => !(c as HTMLElement).dataset.si)
      .map((c) => c.textContent);
    expect(headers).toEqual(["Commands", "Skills"]);

    completions.slash.render("skill");
    expect(overlay.querySelectorAll("[data-si]").length).toBe(1);
  });

  it("accept inserts the highlighted label at the mention start via ui.setInput", () => {
    const { completions, setInput, attachments } = setup();
    completions.setCatalog(CATALOG);
    completions.slash.open(0);
    completions.slash.render("");
    completions.slash.moveDown();
    completions.slash.accept();
    expect(setInput).toHaveBeenLastCalledWith("/init ", attachments);
  });

  it("reports the input it wrote, after ui.setInput", () => {
    const order: string[] = [];
    const { completions, setInput } = setup({ onInputWritten: () => order.push("written") });
    setInput.mockImplementation(() => {
      order.push("setInput");
    });
    completions.setCatalog(CATALOG);
    completions.slash.open(0);
    completions.slash.render("");
    completions.slash.accept();
    expect(order).toEqual(["setInput", "written"]);
  });

  it("close posts overlay_focus:false and clears active", () => {
    const { completions, posts } = setup();
    completions.slash.open(0);
    expect(completions.slash.active).toBe(true);
    completions.slash.close();
    expect(completions.slash.active).toBe(false);
    expect(posts.at(-1)).toEqual({ kind: "overlay_focus", active: false });
  });
});

describe("Completions.file", () => {
  it("renders a no-match placeholder for an empty result", () => {
    const { completions } = setup();
    completions.file.render([]);
    expect(completions.file.overlay.textContent).toContain("No matching files");
  });

  it("accept inserts the path without the @ at the mention start", () => {
    const { completions, setInput, attachments } = setup();
    completions.file.open(0);
    completions.file.render(["src/a.ts"]);
    completions.file.accept();
    expect(setInput).toHaveBeenLastCalledWith("src/a.ts ", attachments);
  });

  it("reports the input it wrote when a file is accepted", () => {
    const onInputWritten = vi.fn();
    const { completions } = setup({ onInputWritten });
    completions.file.open(0);
    completions.file.render(["src/a.ts"]);
    completions.file.accept();
    expect(onInputWritten).toHaveBeenCalledTimes(1);
  });

  it('accept wraps a path that contains whitespace as "path"', () => {
    const { completions, setInput, attachments } = setup();
    completions.file.open(0);
    completions.file.render(["docs/my notes.md"]);
    completions.file.accept();
    expect(setInput).toHaveBeenLastCalledWith('"docs/my notes.md" ', attachments);
  });

  it("accept leaves the caret after the closing quote and space of a wrapped path", async () => {
    const { completions, textarea } = setup();
    completions.file.open(0);
    completions.file.render(["a b.md"]);
    completions.file.accept();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(textarea.selectionStart).toBe('"a b.md" '.length);
  });

  it("shows a scan-limit note after the candidates and keeps it out of the selectable rows", () => {
    const { completions } = setup();
    completions.file.open(0);
    completions.file.render(["src/a.ts", "src/b.ts"], true);
    const overlay = completions.file.overlay;
    expect(overlay.querySelectorAll("[data-fi]").length).toBe(2);
    expect(overlay.lastElementChild?.hasAttribute("data-fi")).toBe(false);
    expect(overlay.lastElementChild?.textContent).toContain("5000");
    completions.file.moveDown();
    completions.file.moveDown();
    completions.file.accept();
    expect(overlay.querySelectorAll("[data-fi]").length).toBe(2);
  });

  it("shows the scan-limit note even when no candidate matched", () => {
    const { completions } = setup();
    completions.file.open(0);
    completions.file.render([], true);
    expect(completions.file.overlay.textContent).toContain("No matching files");
    expect(completions.file.overlay.textContent).toContain("5000");
  });

  it("shows no scan-limit note when the scan was complete", () => {
    const { completions } = setup();
    completions.file.open(0);
    completions.file.render(["src/a.ts"], false);
    expect(completions.file.overlay.textContent).not.toContain("5000");
  });

  it("the file_results guard renders while active but drops a late reply after close (D-e)", () => {
    const { completions } = setup();
    const overlay = completions.file.overlay;
    const onFileResults = (files: string[]) => {
      if (!completions.file.active) return;
      completions.file.render(files);
    };

    completions.file.open(0);
    onFileResults(["src/a.ts", "src/b.ts"]);
    expect(overlay.querySelectorAll("[data-fi]").length).toBe(2);

    completions.file.close();
    expect(completions.file.active).toBe(false);
    onFileResults(["stale/x.ts"]);
    expect(overlay.querySelectorAll("[data-fi]").length).toBe(2);
    expect(overlay.textContent).not.toContain("stale/x.ts");
  });
});

describe("Completions.triggerSlashInsertion", () => {
  it("inserts the slash without dropping the editor's attachments", () => {
    const { completions, setInput, attachments } = setup();
    completions.triggerSlashInsertion();
    expect(setInput).toHaveBeenLastCalledWith("/", attachments);
  });
});

describe("Completions.monitorTextarea trigger detection", () => {
  it("returns false when the textarea is already monitored", () => {
    const { completions } = setup();
    expect(completions.monitorTextarea()).toBe(true);
    expect(completions.monitorTextarea()).toBe(false);
  });

  it("opens file completion on a leading @ and posts an empty file_query", () => {
    const { completions, posts, textarea } = setup();
    completions.monitorTextarea();
    textarea.value = "@";
    textarea.selectionStart = 1;
    textarea.selectionEnd = 1;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(completions.file.active).toBe(true);
    expect(posts.at(-1)).toEqual({ kind: "file_query", query: "" });
  });

  it("opens slash completion on a leading /", () => {
    const { completions, textarea } = setup();
    completions.setCatalog(CATALOG);
    completions.monitorTextarea();
    textarea.value = "/";
    textarea.selectionStart = 1;
    textarea.selectionEnd = 1;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(completions.slash.active).toBe(true);
    expect(completions.slash.overlay.querySelectorAll("[data-si]").length).toBe(3);
  });

  it("updates the file query while @ completion is active", () => {
    const { completions, posts, textarea } = setup();
    completions.monitorTextarea();
    textarea.value = "@";
    textarea.selectionStart = 1;
    textarea.selectionEnd = 1;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.value = "@fo";
    textarea.selectionStart = 3;
    textarea.selectionEnd = 3;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(posts.at(-1)).toEqual({ kind: "file_query", query: "fo" });
  });
});

describe("Completions command argument completion", () => {
  const ARG_CATALOG: CmdEntry[] = [
    { label: "/help", description: "show help", category: "built-in" },
    {
      label: "/mcp",
      description: "manage MCP",
      category: "built-in",
      isExtension: true,
      hasArgCompletions: true,
    },
    { label: "/plain", description: "no completions", category: "built-in", isExtension: true },
  ];

  function type(textarea: HTMLTextAreaElement, value: string, caret = value.length) {
    textarea.value = value;
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function armed() {
    const ctx = setup();
    ctx.completions.setCatalog(ARG_CATALOG);
    ctx.completions.monitorTextarea();
    return ctx;
  }

  function argRequests(posts: HostBoundMsg[]) {
    return posts.filter((p) => p.kind === "cmd_arg_complete") as Extract<
      HostBoundMsg,
      { kind: "cmd_arg_complete" }
    >[];
  }

  const LOGIN = { value: "login ", label: "login" };
  const LOGOUT = { value: "logout ", label: "logout", description: "sign out" };

  it("asks for completions 300 ms after the last keystroke behind a command that offers them", () => {
    vi.useFakeTimers();
    try {
      const { posts, textarea } = armed();
      type(textarea, "/mcp l");
      vi.advanceTimersByTime(200);
      type(textarea, "/mcp lo");
      vi.advanceTimersByTime(299);
      expect(argRequests(posts)).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(argRequests(posts)).toEqual([
        { kind: "cmd_arg_complete", requestId: expect.any(String), name: "mcp", prefix: "lo" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask for a command without argument completions, or when the caret is past the first line", () => {
    vi.useFakeTimers();
    try {
      const { posts, textarea } = armed();
      type(textarea, "/plain x");
      type(textarea, "/unknown x");
      type(textarea, "/mcp a\nb");
      vi.advanceTimersByTime(1000);
      expect(argRequests(posts)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the answer in the slash overlay and inserts the chosen value over the typed argument", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea, setInput, attachments } = armed();
      type(textarea, "/mcp l");
      vi.advanceTimersByTime(300);
      const [request] = argRequests(posts);
      completions.receiveArgResults(request!.requestId, [LOGIN, LOGOUT]);
      expect(completions.slash.active).toBe(true);
      expect(completions.slash.overlay.querySelectorAll("[data-si]").length).toBe(2);
      expect(completions.slash.overlay.textContent).toContain("sign out");
      completions.slash.moveDown();
      completions.slash.accept();
      expect(setInput).toHaveBeenLastCalledWith("/mcp logout ", attachments);
      expect(completions.slash.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks again right after a value that ends in a space is inserted", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/mcp ");
      vi.advanceTimersByTime(300);
      completions.receiveArgResults(argRequests(posts)[0]!.requestId, [LOGIN]);
      completions.slash.accept();
      vi.advanceTimersByTime(400);
      const requests = argRequests(posts);
      expect(requests.length).toBe(2);
      expect(requests[1]).toMatchObject({ name: "mcp", prefix: "login " });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores an answer to an earlier request, and one for text that has changed since", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/mcp l");
      vi.advanceTimersByTime(300);
      const first = argRequests(posts)[0]!;
      type(textarea, "/mcp lo");
      completions.receiveArgResults(first.requestId, [LOGIN]);
      expect(completions.slash.active).toBe(false);
      vi.advanceTimersByTime(300);
      const second = argRequests(posts)[1]!;
      completions.receiveArgResults(first.requestId, [LOGIN]);
      expect(completions.slash.active).toBe(false);
      completions.receiveArgResults(second.requestId, [LOGOUT]);
      expect(completions.slash.active).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never opens for an empty answer or for values that equal what is already typed", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/mcp login ");
      vi.advanceTimersByTime(300);
      completions.receiveArgResults(argRequests(posts)[0]!.requestId, []);
      expect(completions.slash.active).toBe(false);
      type(textarea, "/mcp login");
      vi.advanceTimersByTime(300);
      completions.receiveArgResults(argRequests(posts)[1]!.requestId, [
        { value: "login", label: "login" },
      ]);
      expect(completions.slash.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes the overlay on the next keystroke so Enter cannot accept an answer for older text", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/mcp l");
      vi.advanceTimersByTime(300);
      completions.receiveArgResults(argRequests(posts)[0]!.requestId, [LOGIN]);
      expect(completions.slash.active).toBe(true);
      type(textarea, "/mcp lx");
      expect(completions.slash.active).toBe(false);
      expect(posts.at(-1)).toEqual({ kind: "overlay_focus", active: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("swaps the command list for argument completion when a space follows the command name", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/");
      type(textarea, "/mc");
      expect(completions.slash.active).toBe(true);
      type(textarea, "/mcp ");
      expect(completions.slash.active).toBe(false);
      vi.advanceTimersByTime(300);
      expect(argRequests(posts)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for the arguments of a command picked from the command list", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea } = armed();
      type(textarea, "/");
      completions.slash.moveDown();
      expect(completions.slash.active).toBe(true);
      completions.slash.accept();
      textarea.value = "/mcp ";
      textarea.selectionStart = 5;
      textarea.selectionEnd = 5;
      vi.advanceTimersByTime(400);
      expect(argRequests(posts)).toHaveLength(1);
      expect(argRequests(posts)[0]).toMatchObject({ name: "mcp", prefix: "" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for completions behind the pj:/mode: prefix, counting the prefix in the argument offset", () => {
    vi.useFakeTimers();
    try {
      const { completions, posts, textarea, setInput, attachments } = armed();
      type(textarea, "pj:a /mcp l");
      vi.advanceTimersByTime(300);
      type(textarea, "pj:a mode:plan /mcp lo");
      vi.advanceTimersByTime(300);
      expect(argRequests(posts)).toEqual([
        { kind: "cmd_arg_complete", requestId: expect.any(String), name: "mcp", prefix: "l" },
        { kind: "cmd_arg_complete", requestId: expect.any(String), name: "mcp", prefix: "lo" },
      ]);
      completions.receiveArgResults(argRequests(posts)[1]!.requestId, [LOGOUT]);
      completions.slash.accept();
      expect(setInput).toHaveBeenLastCalledWith("pj:a mode:plan /mcp logout ", attachments);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask behind a prefix when the caret is inside the prefix or the body is not a command", () => {
    vi.useFakeTimers();
    try {
      const { posts, textarea } = armed();
      type(textarea, "pj:a /mcp l", 3);
      type(textarea, "pj:a /plain x");
      type(textarea, "pj:a hello /mcp x");
      type(textarea, "pj:a /mcp a\nb");
      vi.advanceTimersByTime(1000);
      expect(argRequests(posts)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("formatCompletionPath", () => {
  const plain = { quoted: false };

  it.each([
    ["src/a.ts", plain, "src/a.ts"],
    ["@types/global.d.ts", plain, "@types/global.d.ts"],
    ["docs/my notes.md", plain, '"docs/my notes.md"'],
    ["!date", plain, "./!date"],
    ["!bin/", plain, "./!bin/"],
    ["! notes.md", plain, '"./! notes.md"'],
    ["/export", plain, '"/export"'],
    ["/tmp/", plain, "/tmp/"],
    ["/tmp/a.ts", plain, "/tmp/a.ts"],
    ["C:\\ws\\a.ts", plain, "C:\\ws\\a.ts"],
    ["src/a.ts", { quoted: true }, '"src/a.ts"'],
    ["my dir/", plain, '"my dir/"'],
  ])("writes %j (%j) as %j", (path, options, expected) => {
    expect(formatCompletionPath(path, options)).toBe(expected);
  });

  it.each([
    ["ideographic comma", "会議、メモ.md"],
    ["ideographic full stop", "会議。メモ.md"],
    ["fullwidth comma", "会議，メモ.md"],
    ["fullwidth parenthesis", "会議（案）.md"],
    ["corner bracket", "「案」.md"],
    ["ideographic space U+3000", "a\u3000b.md"],
    ["no-break space", "a\u00a0b.md"],
    ["tab", "a\tb.md"],
  ])("wraps a name with %s in quotes, as pi-tui's separator set does", (_name, path) => {
    expect(formatCompletionPath(path, { quoted: false })).toBe(`"${path}"`);
  });

  it.each([
    ["Han letters", "会議メモ.md"],
    ["Hiragana", "ひらがな.md"],
    ["a hyphen and a dot", "a-b.c.md"],
  ])("leaves a name with %s as it is", (_name, path) => {
    expect(formatCompletionPath(path, { quoted: false })).toBe(path);
  });
});

describe("Completions.file plain paths", () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

  function type(textarea: HTMLTextAreaElement, value: string, caret = value.length) {
    textarea.value = value;
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function pick(steps: string[], entries: string[]) {
    const h = setup();
    h.completions.monitorTextarea();
    for (const step of steps) type(h.textarea, step);
    h.completions.file.render(entries);
    h.completions.file.accept();
    await frame();
    return h;
  }

  const lastQuery = (posts: HostBoundMsg[]) =>
    [...posts].reverse().find((m) => m.kind === "file_query");

  it.each([
    ["U1 a file", ["@"], "src/a.ts", "src/a.ts ", 9],
    ["U2 a name with a space", ["@"], "docs/my notes.md", '"docs/my notes.md" ', 19],
    ["U6 a name that starts with @", ["@"], "@scope/x.json", "@scope/x.json ", 14],
    ["U7 a name that starts with !", ["@"], "!date", "./!date ", 8],
    ["U8 a name with ! and a space", ["@"], "! notes.md", '"./! notes.md" ', 15],
    ["U9 a file directly under /", ["@"], "/export", '"/export" ', 10],
    ["U11 a quoted prefix", ["@", '@"sr'], "src/a.ts", '"src/a.ts" ', 11],
    ["U12 a name with a CJK comma", ["@"], "会議、メモ.md", '"会議、メモ.md" ', 11],
    ["U13 behind a prefix", ["pj:x mode:plan @"], "src/a.ts", "pj:x mode:plan src/a.ts ", 24],
  ])(
    "%s: writes the path without the @ and closes the list",
    async (_c, steps, entry, text, caret) => {
      const { completions, textarea, setInput } = await pick(steps, [entry]);
      expect(setInput.mock.lastCall![0]).toBe(text);
      expect(textarea.selectionStart).toBe(caret);
      expect(completions.file.active).toBe(false);
    },
  );

  it("U14: keeps what follows the caret", async () => {
    const h = setup();
    h.completions.monitorTextarea();
    type(h.textarea, "see @");
    type(h.textarea, "see @tail", 5);
    h.completions.file.render(["src/a.ts"]);
    h.completions.file.accept();
    await frame();
    expect(h.setInput.mock.lastCall![0]).toBe("see src/a.ts tail");
    expect(h.textarea.selectionStart).toBe(13);
  });

  it.each([
    ["U3 a folder", "src/", "src/", 4, "src/"],
    ["U4 a folder with a space", "my dir/", '"my dir/"', 8, "my dir/"],
    ["U10 a folder directly under /", "/tmp/", "/tmp/", 5, "/tmp/"],
    ["a folder that starts with !", "!bin/", "./!bin/", 7, "./!bin/"],
  ])("%s: keeps the list open and searches inside it", async (_c, entry, text, caret, query) => {
    const { completions, textarea, setInput, posts } = await pick(["@"], [entry]);
    expect(setInput.mock.lastCall![0]).toBe(text);
    expect(textarea.selectionStart).toBe(caret);
    expect(completions.file.active).toBe(true);
    expect(lastQuery(posts)).toEqual({ kind: "file_query", query });
  });

  it("U5: a file picked inside a quoted folder does not double the closing quote", async () => {
    const h = await pick(["@"], ["my dir/"]);
    h.completions.file.render(["my dir/x y.md"]);
    h.completions.file.accept();
    await frame();
    expect(h.setInput.mock.lastCall![0]).toBe('"my dir/x y.md" ');
    expect(h.textarea.selectionStart).toBe(16);
    expect(h.completions.file.active).toBe(false);
  });

  it("continues the search as the user types inside the folder (I2)", async () => {
    const h = await pick(["@"], ["src/"]);
    type(h.textarea, "src/we");
    expect(h.completions.file.active).toBe(true);
    expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "src/we" });
  });

  it("closes when Backspace takes the user out of the folder token (I3)", async () => {
    const h = await pick(["@"], ["src/"]);
    expect(h.completions.file.active).toBe(true);
    expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "src/" });
    type(h.textarea, "src");
    expect(h.completions.file.active).toBe(false);
  });

  it("closes when text is inserted in front of the folder token (I4)", async () => {
    const h = await pick(["@"], ["src/"]);
    expect(h.completions.file.active).toBe(true);
    expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "src/" });
    type(h.textarea, "xsrc/");
    expect(h.completions.file.active).toBe(false);
  });

  it("continues in a folder picked behind a prefix, and keeps the prefix out of the query", async () => {
    const h = await pick(["pj:x mode:plan @"], ["src/"]);
    expect(h.setInput.mock.lastCall![0]).toBe("pj:x mode:plan src/");
    expect(h.completions.file.active).toBe(true);
    type(h.textarea, "pj:x mode:plan src/we");
    expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "src/we" });
  });

  it("keeps a space inside a quoted prefix but ends an unquoted query at a space (I1)", () => {
    const h = setup();
    h.completions.monitorTextarea();
    type(h.textarea, "@");
    type(h.textarea, '@"my n');
    expect(h.completions.file.active).toBe(true);
    expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "my n" });
    type(h.textarea, '@"my n"');
    expect(h.completions.file.active).toBe(false);

    const u = setup();
    u.completions.monitorTextarea();
    type(u.textarea, "@");
    type(u.textarea, "@my n");
    expect(u.completions.file.active).toBe(false);
  });

  it("ends an unquoted query at any whitespace, a tab and U+3000 included", () => {
    for (const space of ["\t", "\u3000"]) {
      const h = setup();
      h.completions.monitorTextarea();
      type(h.textarea, "@");
      type(h.textarea, `@a${space}b`);
      expect(h.completions.file.active).toBe(false);
    }
  });

  it("ignores Enter and Tab in the folder until the next list arrives (F4)", async () => {
    const h = await pick(["@"], ["src/"]);
    const writes = h.setInput.mock.calls.length;
    h.completions.file.accept();
    await frame();
    expect(h.setInput.mock.calls.length).toBe(writes);
    expect(h.completions.file.overlay.querySelectorAll("[data-fi]").length).toBe(0);
  });

  it("shows the last segment of a folder row as its name (the trailing / stays with it)", () => {
    const { completions } = setup();
    completions.file.open(0);
    completions.file.render(["src/webview/", "a.ts"]);
    const [folder, file] = Array.from(completions.file.overlay.querySelectorAll("[data-fi]"));
    expect(folder!.querySelector("span")!.textContent).toBe("src/");
    expect(folder!.textContent).toBe("src/webview/");
    expect(file!.textContent).toBe("a.ts");
  });

  describe("resuming after a file (I5)", () => {
    it("opens the search again when Backspace takes back the space", async () => {
      const h = await pick(["@"], ["src/a.ts"]);
      expect(h.completions.file.active).toBe(false);
      type(h.textarea, "src/a.ts");
      expect(h.completions.file.active).toBe(true);
      expect(lastQuery(h.posts)).toEqual({ kind: "file_query", query: "src/a.ts" });
    });

    it("does not open when the caret is somewhere else or the text changed", async () => {
      const h = await pick(["@"], ["src/a.ts"]);
      type(h.textarea, "src/a.ts x");
      expect(h.completions.file.active).toBe(false);
      type(h.textarea, "src/a.ts ");
      expect(h.completions.file.active).toBe(false);
    });

    it("does not open after a quoted path", async () => {
      const h = await pick(["@"], ["docs/my notes.md"]);
      type(h.textarea, '"docs/my notes.md"');
      expect(h.completions.file.active).toBe(false);
    });
  });
});
