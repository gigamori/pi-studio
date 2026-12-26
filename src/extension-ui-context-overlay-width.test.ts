import { DynamicBorder, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Editor,
  hyperlink,
  Input,
  SelectList,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showErrorMessage: vi.fn(),
  },
  env: { clipboard: { writeText: vi.fn() } },
}));

const { createExtensionUIContext, OVERLAY_SCROLL_MAX_COLUMNS, overlayRenderWidth } =
  await import("./extension-ui-context.ts");
const { stripAnsiControl } = await import("./webview/ansi-strip.ts");
const { setUiThemeKind, uiTheme } = await import("./tui-theme.ts");

interface Component {
  render(width: number): readonly string[];
  invalidate(): void;
  handleInput?(data: string): void;
  markdown?: string;
}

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

const accent = (text: string) => uiTheme.fg("accent", text);

function mcpMenu(options: {
  details?: string;
  items: { value: string; label: string; description: string }[];
}): Component {
  const content = new Container();
  content.addChild(new DynamicBorder(accent));
  content.addChild(new Text(accent("MCP servers"), 1, 0));
  if (options.details) content.addChild(new Text(uiTheme.fg("muted", options.details), 1, 0));
  content.addChild(new Spacer(1));
  content.addChild(new SelectList(options.items, 12, getSelectListTheme()));
  content.addChild(new Spacer(1));
  content.addChild(new Text(uiTheme.fg("dim", "enter manage • escape close"), 1, 0));
  content.addChild(new DynamicBorder(accent));
  return {
    render: (width) =>
      content
        .render(width)
        .map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width, "") : line)),
    invalidate: () => content.invalidate(),
  };
}

const PARAGRAPH =
  "A server menu paragraph that has to wrap at the overlay width because it is far longer than fifty-three columns, and goes on so that it wraps more than twice there.";

const shortItems = [
  { value: "a", label: "oauth1", description: "needs sign-in" },
  { value: "b", label: "e2e", description: "disabled" },
  { value: "c", label: "other", description: "starting" },
];

const fixtures: Record<string, () => Component> = {
  "wrapping paragraphs": () => ({
    render: (width) => [
      ...new Text(PARAGRAPH, 1, 0).render(width),
      ...new Text(uiTheme.fg("muted", `${PARAGRAPH} ${PARAGRAPH}`), 2, 1).render(width),
    ],
    invalidate: () => {},
  }),
  "menu with descriptions that fit": () => mcpMenu({ details: PARAGRAPH, items: shortItems }),
  "menu with descriptions that fit and no paragraph": () => mcpMenu({ items: shortItems }),
  "border lines only": () => ({
    render: (width) => new DynamicBorder(accent).render(width),
    invalidate: () => {},
  }),
  "titled rule": () => ({
    render: (width) => [`── Section ${"─".repeat(Math.max(0, width - 11))}`, "plain row"],
    invalidate: () => {},
  }),
  "padded text": () => ({
    render: (width) => [
      ...new Text("short", 1, 0).render(width),
      ...new Text("x".repeat(30), 2, 1, (text) => uiTheme.bg("selectedBg", text)).render(width),
    ],
    invalidate: () => {},
  }),
  "sign-in screen": () => {
    const input = new Input();
    input.focused = true;
    const content = new Container();
    content.addChild(new DynamicBorder(accent));
    content.addChild(new Text(accent("Sign in to oauth1"), 1, 0));
    content.addChild(
      new Text(
        `Open ${hyperlink("the authorization page", "https://example.test/authorize?client_id=abc&state=0123456789abcdef")} and paste the address you are sent back to.`,
        1,
        0,
      ),
    );
    content.addChild(input);
    content.addChild(new Text(uiTheme.fg("dim", "enter submit • escape cancel"), 1, 0));
    content.addChild(new DynamicBorder(accent));
    return {
      render: (width) => content.render(width),
      invalidate: () => content.invalidate(),
      handleInput: (data) => input.handleInput(data),
    };
  },
  "input holding more than it can show": () => {
    const input = new Input();
    input.focused = true;
    input.setValue("v".repeat(120));
    return input;
  },
};

const VIEWPORTS = [40, 61, 80, 104, 200];

function makeBridge() {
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
  return { bridge, posted };
}

async function open(viewport: number, make: () => Component) {
  const { bridge, posted } = makeBridge();
  const ctx = createExtensionUIContext(bridge as never);
  ctx.setViewportWidth(viewport);
  const widths: number[] = [];
  void ctx.custom((() => {
    const component = make();
    return {
      render: (width: number) => {
        widths.push(width);
        return component.render(width);
      },
      invalidate: () => component.invalidate(),
      handleInput: (data: string) => component.handleInput?.(data),
      get markdown() {
        return component.markdown;
      },
    };
  }) as never);
  await vi.waitFor(() => expect(posted.some((m) => m.kind === "ext_custom_open")).toBe(true));
  const opened = posted.find((m) => m.kind === "ext_custom_open");
  return { ctx, posted, opened, widths };
}

describe("the lines an overlay posts when none of its lines is cut at the overlay width", () => {
  describe.each(Object.entries(fixtures))("%s", (_name, make) => {
    it.each(VIEWPORTS)(
      "are what the component draws once at the overlay width: viewport %i",
      async (viewport) => {
        const { opened } = await open(viewport, make);

        expect(
          opened.lines,
          "a component whose lines fit must see no change in what the WebView receives",
        ).toEqual(make().render(overlayRenderWidth(viewport)));
      },
    );

    it.each(VIEWPORTS)(
      "come from the last draw, which is at the overlay width: viewport %i",
      async (viewport) => {
        const { widths } = await open(viewport, make);

        expect(
          widths.at(-1),
          "a component that keeps state from its last draw must be left at the width it is shown at",
        ).toBe(overlayRenderWidth(viewport));
      },
    );
  });

  it.each(VIEWPORTS)(
    "stay what an editor scrolled to the middle of a long text draws after each key: viewport %i",
    async (viewport) => {
      const stubTui = { terminal: { rows: 24, columns: 80 }, requestRender: () => {} };
      const makeEditor = () => {
        const editor = new Editor(
          stubTui as never,
          { borderColor: (text: string) => text, selectList: getSelectListTheme() },
          { paddingX: 0 },
        );
        editor.setText(
          Array.from({ length: 30 }, (_, n) => `line ${n} ${"word ".repeat(18)}`).join("\n"),
        );
        return editor;
      };
      const keys = [
        ...Array.from({ length: 14 }, () => "ArrowUp"),
        "ArrowUp",
        "ArrowUp",
        "ArrowUp",
      ];
      const { ctx, posted, opened } = await open(viewport, makeEditor);
      const width = overlayRenderWidth(viewport);
      const control = makeEditor();
      control.render(width);
      const none = { ctrl: false, alt: false, shift: false, meta: false };

      for (const key of keys) {
        ctx.handleOverlayKey(opened.overlayId, key, none);
        control.handleInput("\x1b[A");
        control.render(width);
      }

      const last = posted.filter((m) => m.kind === "ext_custom_update").at(-1);
      expect(
        last.lines,
        "an editor draws a window of its text that depends on the width of its earlier draws",
      ).toEqual(control.render(width));
    },
  );
});

const plain = (lines: string[]) => lines.map((line) => stripAnsiControl(line));
const widest = (lines: string[]) => Math.max(...lines.map((line) => visibleWidth(line)));

const longItems = [
  { value: "a", label: "oauth1", description: "connected · 1 tool · codemode · global" },
  {
    value: "b",
    label: "e2e",
    description: "failed: connect ECONNREFUSED 127.0.0.1:8080 while starting the stdio server",
  },
  { value: "c", label: "other", description: "disabled · codemode · global, project override" },
];

describe("text a component cut off at the overlay width", () => {
  it.each([40, 80])(
    "is drawn in full by widening the overlay, for a select list: viewport %i",
    async (viewport) => {
      const { opened, widths } = await open(viewport, () => mcpMenu({ items: longItems }));
      const text = plain(opened.lines).join("\n");

      for (const item of longItems) expect(text).toContain(item.description);
      expect(widths.at(-1)).toBeGreaterThan(overlayRenderWidth(viewport));
      expect(widths.at(-1)).toBeLessThan(OVERLAY_SCROLL_MAX_COLUMNS);
    },
  );

  it("widens a menu that also holds a paragraph without making the paragraph one long line", async () => {
    const { opened } = await open(40, () => mcpMenu({ details: PARAGRAPH, items: longItems }));
    const text = plain(opened.lines).join("\n");

    for (const item of longItems) expect(text).toContain(item.description);
    expect(
      widest(opened.lines),
      "the paragraph is drawn again at the new width and wraps there",
    ).toBeLessThan(PARAGRAPH.length);
  });

  it("widens by the columns that were cut and no more", async () => {
    const { opened } = await open(40, () => mcpMenu({ items: longItems }));
    const needed = Math.max(
      ...longItems.map((item) => 2 + 32 + visibleWidth(item.description) + 2),
    );

    expect(widest(opened.lines)).toBeLessThanOrEqual(needed);
    expect(widest(opened.lines)).toBeGreaterThanOrEqual(needed - 4);
  });

  it("leaves a description that just fits at the minimum width, and widens for one column more", async () => {
    const fits = [{ value: "a", label: "oauth1", description: "x".repeat(17) }];
    const cut = [{ value: "a", label: "oauth1", description: "x".repeat(18) }];

    const first = await open(40, () => mcpMenu({ items: fits }));
    const second = await open(40, () => mcpMenu({ items: cut }));

    expect(first.opened.lines).toEqual(mcpMenu({ items: fits }).render(overlayRenderWidth(40)));
    expect(plain(second.opened.lines).join("\n")).toContain("x".repeat(18));
    expect(second.widths.at(-1)).toBe(overlayRenderWidth(40) + 1);
  });

  it("stops at the widest width and does not loop on a line that never fits", async () => {
    const items = [{ value: "a", label: "oauth1", description: "y".repeat(400) }];

    const { opened, widths } = await open(40, () => mcpMenu({ items }));

    expect(widths.at(-1)).toBe(OVERLAY_SCROLL_MAX_COLUMNS);
    expect(widest(opened.lines)).toBeLessThanOrEqual(OVERLAY_SCROLL_MAX_COLUMNS);
    expect(widths.length).toBeLessThanOrEqual(8);
  });

  it("is widened again by a redraw the host starts, not only when the overlay opens", async () => {
    const { ctx, posted } = await open(200, () => mcpMenu({ items: longItems }));
    posted.length = 0;

    ctx.setViewportWidth(40);

    const update = posted.find((m) => m.kind === "ext_custom_update");
    expect(plain(update.lines).join("\n")).toContain(longItems[0]!.description);
  });

  it("is left cut when the component draws a text cursor too", async () => {
    const make = (): Component => {
      const menu = mcpMenu({ items: longItems });
      const input = new Input();
      input.focused = true;
      return {
        render: (width) => [...menu.render(width), ...input.render(width)],
        invalidate: () => menu.invalidate(),
      };
    };

    const { opened } = await open(40, make);

    expect(opened.lines).toEqual(make().render(overlayRenderWidth(40)));
  });

  it("is left cut when the wide draw throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const make = (): Component => {
      const menu = mcpMenu({ items: longItems });
      return {
        render: (width) => {
          if (width > 150) throw new Error("no room");
          return menu.render(width);
        },
        invalidate: () => menu.invalidate(),
      };
    };

    const { opened } = await open(40, make);

    expect(opened.lines).toEqual(make().render(overlayRenderWidth(40)));
    warn.mockRestore();
  });

  it("is drawn once when the WebView shows the component's markdown instead of its lines", async () => {
    const make = (): Component & { markdown: string } => ({
      markdown: "# heading",
      ...mcpMenu({ items: longItems }),
    });

    const { widths } = await open(40, make);

    expect(widths).toEqual([overlayRenderWidth(40)]);
  });
});
