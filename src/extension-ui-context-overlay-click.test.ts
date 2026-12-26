import { Container, SelectList, Text } from "@earendil-works/pi-tui";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showErrorMessage: vi.fn(),
  },
  env: { clipboard: { writeText: vi.fn() } },
}));

const { createExtensionUIContext, overlayRenderWidth } = await import("./extension-ui-context.ts");
const { stripAnsiControl } = await import("./webview/ansi-strip.ts");
const { setUiThemeKind, uiTheme } = await import("./tui-theme.ts");
const { McpManagerView } = await import(
  new URL(
    "../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/ui.js",
    import.meta.url,
  ).href
);

const THEME_SLOT = Symbol.for("@earendil-works/pi-coding-agent:theme");
const slots = globalThis as Record<symbol, unknown>;
let savedSlot: unknown;

beforeAll(() => {
  savedSlot = slots[THEME_SLOT];
  slots[THEME_SLOT] = uiTheme;
});

afterAll(() => {
  if (savedSlot === undefined) delete slots[THEME_SLOT];
  else slots[THEME_SLOT] = savedSlot;
});

beforeEach(() => {
  setUiThemeKind("dark");
});

afterEach(() => {
  setUiThemeKind(undefined);
  vi.clearAllMocks();
});

interface Item {
  value: string;
  label: string;
  description: string;
}

const PARAGRAPH =
  "A server menu paragraph that has to wrap at the overlay width because it is far longer than fifty-three columns, and goes on so that it wraps more than twice there.";

const servers: Item[] = [
  { value: "oauth1", label: "oauth1", description: "needs sign-in" },
  { value: "e2e", label: "e2e", description: "connected · 1 tool · codemode · global" },
  { value: "other", label: "other", description: "disabled" },
];

function makeCtx(viewport: number) {
  const posted: any[] = [];
  const bridge = {
    confirmViaWebView: vi.fn(async () => null),
    inputViaWebView: vi.fn(async () => null),
    editorViaWebView: vi.fn(async () => null),
    selectViaWebView: vi.fn(async () => null),
    postEvent: vi.fn((message: unknown) => {
      posted.push(message);
    }),
    setWebViewTitle: vi.fn(),
  };
  const ctx = createExtensionUIContext(bridge as never);
  ctx.setViewportWidth(viewport);
  return { ctx, posted };
}

const overlayPosts = (posted: any[]) =>
  posted.filter((m) => m.kind === "ext_custom_open" || m.kind === "ext_custom_update");
const lastPost = (posted: any[]) => overlayPosts(posted).at(-1);
const plainLines = (message: any): string[] =>
  message.lines.map((line: string) => stripAnsiControl(line));

function rowOf(posted: any[], label: string): number {
  const rows = plainLines(lastPost(posted))
    .map((line, row) => ({ line, row }))
    .filter(({ line }) => new RegExp(`^(→ |  )${label}\\b`).test(line));
  expect(rows, `one row of ${label}`).toHaveLength(1);
  return rows[0]!.row;
}

async function openMcpMenu(
  viewport: number,
  menu: { items: Item[]; details?: string; selected?: string },
) {
  const { ctx, posted } = makeCtx(viewport);
  let view: any;
  void ctx.custom(((tui: any, theme: any, keybindings: any) => {
    view = new McpManagerView(tui, theme, keybindings);
    return view;
  }) as never);
  await vi.waitFor(() => expect(view).toBeDefined());
  let settled = false;
  const choice = (
    view.menu(() => ({
      title: "MCP servers",
      ...menu,
      confirmLabel: "manage",
      cancelLabel: "close",
    })) as Promise<string | undefined>
  ).then((value) => {
    settled = true;
    return value;
  });
  await vi.waitFor(() =>
    expect(plainLines(lastPost(posted)).some((line) => line.includes("manage"))).toBe(true),
  );
  const overlayId = lastPost(posted).overlayId as string;
  return { ctx, posted, choice, overlayId, isSettled: () => settled };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("a click on a row of a pi-tui SelectList in an overlay", () => {
  it.each(servers.map((s) => s.value))(
    "chooses the clicked item of the /mcp server list, as Enter would: %s",
    async (value) => {
      const { ctx, posted, choice, overlayId } = await openMcpMenu(80, {
        items: servers,
        details: PARAGRAPH,
      });

      ctx.handleOverlayClick(overlayId, rowOf(posted, value), lastPost(posted).rev);

      await expect(choice).resolves.toBe(value);
    },
  );

  it("chooses the right item when the overlay was drawn wider to show a cut description", async () => {
    const long: Item[] = [
      ...servers,
      {
        value: "broken",
        label: "broken",
        description: "failed: connect ECONNREFUSED 127.0.0.1:8080 while starting the stdio server",
      },
    ];
    const { ctx, posted, choice, overlayId } = await openMcpMenu(40, {
      items: long,
      details: PARAGRAPH,
    });
    const shown = plainLines(lastPost(posted));
    expect(
      Math.max(...shown.map((line) => line.length)),
      "the fixture must be one the host widened",
    ).toBeGreaterThan(overlayRenderWidth(40));

    ctx.handleOverlayClick(overlayId, rowOf(posted, "broken"), lastPost(posted).rev);

    await expect(choice).resolves.toBe("broken");
  });

  it("chooses the clicked item of a list scrolled to its middle", async () => {
    const many: Item[] = Array.from({ length: 20 }, (_, n) => ({
      value: `s${n}`,
      label: `s${n}`,
      description: `server ${n}`,
    }));
    const { ctx, posted, choice, overlayId } = await openMcpMenu(80, {
      items: many,
      selected: "s15",
    });
    const shown = plainLines(lastPost(posted));
    expect(
      shown.some((line) => /^\s*s0\b/.test(line)),
      "the list must be scrolled",
    ).toBe(false);

    ctx.handleOverlayClick(overlayId, rowOf(posted, "s10"), lastPost(posted).rev);

    await expect(choice).resolves.toBe("s10");
  });

  it("does nothing for a row that is no item: border, title, paragraph, scroll line, key hints", async () => {
    const many: Item[] = Array.from({ length: 20 }, (_, n) => ({
      value: `s${n}`,
      label: `s${n}`,
      description: `server ${n}`,
    }));
    const { ctx, posted, overlayId, isSettled } = await openMcpMenu(80, {
      items: many,
      details: PARAGRAPH,
      selected: "s15",
    });
    const before = lastPost(posted);
    const shown = plainLines(before);
    const itemRows = new Set(
      many
        .map((s) => s.value)
        .flatMap((v) => {
          const row = shown.findIndex((line) => new RegExp(`^(→ |  )${v}\\b`).test(line));
          return row === -1 ? [] : [row];
        }),
    );
    const otherRows = shown.map((_, row) => row).filter((row) => !itemRows.has(row));
    expect(
      otherRows.some((row) => /\(16\/20\)/.test(shown[row]!)),
      "the scroll line is one of the rows",
    ).toBe(true);

    for (const row of otherRows) ctx.handleOverlayClick(overlayId, row, before.rev);
    await flush();

    expect(isSettled()).toBe(false);
    expect(lastPost(posted), "nothing is drawn again").toBe(before);
  });

  it("drops a click on lines the overlay has replaced since", async () => {
    const { ctx, posted, choice, overlayId, isSettled } = await openMcpMenu(80, {
      items: servers,
    });
    const seen = lastPost(posted);
    const row = rowOf(posted, "other");
    ctx.setViewportWidth(81);
    expect(lastPost(posted).rev).not.toBe(seen.rev);

    ctx.handleOverlayClick(overlayId, row, seen.rev);
    await flush();
    expect(isSettled(), "a click on an older revision").toBe(false);

    ctx.handleOverlayClick(overlayId, row, lastPost(posted).rev);
    await expect(choice).resolves.toBe("other");
  });

  it("does nothing for a line outside the lines or another overlay's id", async () => {
    const { ctx, posted, overlayId, isSettled } = await openMcpMenu(80, { items: servers });
    const { rev, lines } = lastPost(posted);

    for (const line of [-1, lines.length, 1.5, Number.NaN]) {
      ctx.handleOverlayClick(overlayId, line, rev);
    }
    ctx.handleOverlayClick("not-open", rowOf(posted, "e2e"), rev);
    await flush();

    expect(isSettled()).toBe(false);
  });

  it("keeps the keys working: a click on a non-item row, then ArrowDown and Enter", async () => {
    const { ctx, posted, choice, overlayId } = await openMcpMenu(80, { items: servers });

    ctx.handleOverlayClick(overlayId, 0, lastPost(posted).rev);
    const none = { ctrl: false, alt: false, shift: false, meta: false };
    ctx.handleOverlayKey(overlayId, "ArrowDown", none);
    ctx.handleOverlayKey(overlayId, "Enter", none);

    await expect(choice).resolves.toBe("e2e");
  });

  it("moves the cursor and chooses on a SelectList the overlay shows on its own, which closes it", async () => {
    const { ctx, posted } = makeCtx(80);
    const result = ctx.custom(((_tui: any, _theme: any, _kb: any, done: (v: unknown) => void) => {
      const list = new SelectList(servers, 10, getSelectListTheme());
      list.onSelect = (item) => done(item.value);
      return list;
    }) as never);
    await vi.waitFor(() => expect(lastPost(posted)).toBeDefined());
    const { overlayId, rev } = lastPost(posted);

    ctx.handleOverlayClick(overlayId, rowOf(posted, "other"), rev);

    await expect(result).resolves.toBe("other");
    expect(posted.at(-1)).toEqual({ kind: "ext_custom_close", overlayId });
  });

  it("does nothing when the same list lines appear twice and the row cannot be told apart", async () => {
    const { ctx, posted } = makeCtx(80);
    const onSelect = vi.fn();
    void ctx.custom((() => {
      const content = new Container();
      for (let n = 0; n < 2; n++) {
        const list = new SelectList(servers, 10, getSelectListTheme());
        list.onSelect = onSelect;
        content.addChild(list);
      }
      return content;
    }) as never);
    await vi.waitFor(() => expect(lastPost(posted)).toBeDefined());
    const { overlayId, rev } = lastPost(posted);

    for (let row = 0; row < lastPost(posted).lines.length; row++) {
      ctx.handleOverlayClick(overlayId, row, rev);
    }

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("a click on an overlay without a pi-tui SelectList", () => {
  it("does nothing for an extension's own component, even one with a mouse handler", async () => {
    const { ctx, posted } = makeCtx(80);
    const handleInput = vi.fn();
    const handleMouse = vi.fn(() => ({ handled: true }));
    void ctx.custom((() => ({
      render: () => ["  → first choice", "    second choice", "  enter choose"],
      invalidate: () => {},
      handleInput,
      handleMouse,
    })) as never);
    await vi.waitFor(() => expect(lastPost(posted)).toBeDefined());
    const before = lastPost(posted);

    for (let row = 0; row < before.lines.length; row++) {
      ctx.handleOverlayClick(before.overlayId, row, before.rev);
    }

    expect(handleInput).not.toHaveBeenCalled();
    expect(handleMouse).not.toHaveBeenCalled();
    expect(lastPost(posted)).toBe(before);
  });

  it("leaves the input of the /mcp sign-in screen alone", async () => {
    const { ctx, posted } = makeCtx(80);
    let view: any;
    void ctx.custom(((tui: any, theme: any, keybindings: any) => {
      view = new McpManagerView(tui, theme, keybindings);
      return view;
    }) as never);
    await vi.waitFor(() => expect(view).toBeDefined());
    void view.redirectUrl(
      "Sign in to oauth1",
      "https://example.test/authorize?client_id=abc",
      new AbortController().signal,
    );
    const typed = "https://example.test/callback?code=1";
    const none = { ctrl: false, alt: false, shift: false, meta: false };
    for (const key of typed) ctx.handleOverlayKey(lastPost(posted).overlayId, key, none);
    const before = lastPost(posted);

    for (let row = 0; row < before.lines.length; row++) {
      ctx.handleOverlayClick(before.overlayId, row, before.rev);
    }

    expect(lastPost(posted), "nothing is drawn again: the input's cursor did not move").toBe(
      before,
    );
  });
});

describe("the revision of an overlay's lines", () => {
  it("comes with every open and update and grows", async () => {
    const { ctx, posted } = makeCtx(80);
    void ctx.custom((() => new Text("a line", 0, 0)) as never);
    await vi.waitFor(() => expect(lastPost(posted)).toBeDefined());
    ctx.setViewportWidth(90);
    ctx.setViewportWidth(100);

    const revs = overlayPosts(posted).map((m) => m.rev);
    expect(revs).toHaveLength(3);
    expect(revs.every((rev) => typeof rev === "number")).toBe(true);
    expect([...revs].sort((a, b) => a - b)).toEqual(revs);
    expect(new Set(revs).size).toBe(3);
  });
});
