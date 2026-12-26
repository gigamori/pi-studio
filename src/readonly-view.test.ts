import { beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  openTextDocument: vi.fn(async (uri: unknown) => ({ uri })),
  showTextDocument: vi.fn(async (_doc: unknown, _options: unknown) => {}),
  closeListeners: [] as Array<(doc: { uri: { scheme: string; toString(): string } }) => void>,
  closeSubscriptions: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
}));

vi.mock("vscode", () => {
  const Uri = {
    from: (parts: { scheme: string; path: string; query?: string }) => ({
      scheme: parts.scheme,
      path: parts.path,
      query: parts.query ?? "",
      toString: () => `${parts.scheme}:${parts.path}?${parts.query ?? ""}`,
    }),
  };
  return {
    Uri,
    ViewColumn: { Active: -1, Beside: -2 },
    window: { showTextDocument: vs.showTextDocument },
    workspace: {
      openTextDocument: vs.openTextDocument,
      onDidCloseTextDocument: (listener: (typeof vs.closeListeners)[number]) => {
        vs.closeListeners.push(listener);
        const subscription = { dispose: vi.fn() };
        vs.closeSubscriptions.push(subscription);
        return subscription;
      },
    },
  };
});

const { READONLY_VIEW_SCHEME, ReadonlyViews } = await import("./readonly-view.ts");

type Views = InstanceType<typeof ReadonlyViews>;

function make(chatEditorActive: () => boolean = () => false): Views {
  return new ReadonlyViews({ isChatEditorActive: chatEditorActive });
}

function openedUri(call = 0): { scheme: string; path: string; query: string; toString(): string } {
  return vs.openTextDocument.mock.calls[call]![0] as never;
}

function closeDocument(uri: unknown): void {
  for (const listener of vs.closeListeners) listener({ uri } as never);
}

beforeEach(() => {
  vs.openTextDocument.mockClear();
  vs.showTextDocument.mockClear();
  vs.closeListeners.length = 0;
  vs.closeSubscriptions.length = 0;
});

describe("the read-only view documents", () => {
  it("opens a document of the pi-studio-view scheme whose path is a serial number and the title", async () => {
    const views = make();

    await views.open("Debug info", "body");

    expect(READONLY_VIEW_SCHEME).toBe("pi-studio-view");
    expect(openedUri().scheme).toBe("pi-studio-view");
    expect(openedUri().path).toBe("/1/Debug info");
  });

  it("counts up the serial number for every document it opens", async () => {
    const views = make();

    await views.open("Debug info", "one");
    await views.open("Debug info", "two");
    await views.open("Package update details", "three");

    expect([0, 1, 2].map((i) => openedUri(i).path)).toEqual([
      "/1/Debug info",
      "/2/Debug info",
      "/3/Package update details",
    ]);
  });

  it("carries a token in the query that is the same within one provider", async () => {
    const views = make();

    await views.open("Debug info", "one");
    await views.open("Debug info", "two");

    expect(openedUri(0).query).toMatch(/^v=.+$/);
    expect(openedUri(1).query).toBe(openedUri(0).query);
  });

  it("does not give the first document of a new provider the URI the first document of an earlier provider had", async () => {
    const earlier = make();
    const later = make();

    await earlier.open("Debug info", "earlier body");
    await later.open("Debug info", "later body");

    expect(openedUri(0).path).toBe(openedUri(1).path);
    expect(openedUri(0).toString()).not.toBe(openedUri(1).toString());
  });

  it("returns the text it was given for the document it opened", async () => {
    const views = make();

    await views.open("Debug info", "the body");
    await views.open("Package update details", "the other body");

    expect(views.provideTextDocumentContent(openedUri(0) as never)).toBe("the body");
    expect(views.provideTextDocumentContent(openedUri(1) as never)).toBe("the other body");
  });

  it("answers a URI it holds no text for with a notice to run the command again", () => {
    const views = make();
    const unknown = { scheme: "pi-studio-view", path: "/9/Debug info", query: "v=zzz" };

    expect(
      views.provideTextDocumentContent({ ...unknown, toString: () => "unknown" } as never),
    ).toBe("This view is no longer available. Run the command again.");
  });

  it("forgets the text of a document of its scheme when that document is closed", async () => {
    const views = make();
    await views.open("Debug info", "kept until closed");
    const uri = openedUri();

    closeDocument(uri);

    expect(views.provideTextDocumentContent(uri as never)).toBe(
      "This view is no longer available. Run the command again.",
    );
  });

  it("keeps the text when a document of another scheme is closed, even with the same string", async () => {
    const views = make();
    await views.open("Debug info", "still here");
    const uri = openedUri();

    closeDocument({ scheme: "file", toString: () => uri.toString() });
    closeDocument({ scheme: "untitled", toString: () => "untitled:Untitled-1" });

    expect(views.provideTextDocumentContent(uri as never)).toBe("still here");
  });

  it("keeps the text of the other documents when one is closed", async () => {
    const views = make();
    await views.open("Debug info", "first");
    await views.open("Debug info", "second");

    closeDocument(openedUri(0));

    expect(views.provideTextDocumentContent(openedUri(1) as never)).toBe("second");
  });

  it("stops listening for closed documents when it is disposed", () => {
    const views = make();

    views.dispose();

    expect(vs.closeSubscriptions).toHaveLength(1);
    expect(vs.closeSubscriptions[0]!.dispose).toHaveBeenCalledTimes(1);
  });

  it("shows the document as a preview that leaves the focus where it was", async () => {
    const views = make();

    await views.open("Debug info", "body");

    const [doc, options] = vs.showTextDocument.mock.calls[0] as unknown as [
      { uri: unknown },
      { preview: boolean; preserveFocus: boolean },
    ];
    expect(doc.uri).toBe(openedUri());
    expect(options.preview).toBe(true);
    expect(options.preserveFocus).toBe(true);
  });

  it("shows the document in the active group while no chat editor tab is the active editor", async () => {
    const views = make(() => false);

    await views.open("Debug info", "body");

    const options = vs.showTextDocument.mock.calls[0]![1] as unknown as { viewColumn: number };
    expect(options.viewColumn).toBe(-1);
  });

  it("shows the document beside while a chat editor tab is the active editor", async () => {
    const views = make(() => true);

    await views.open("Debug info", "body");

    const options = vs.showTextDocument.mock.calls[0]![1] as unknown as { viewColumn: number };
    expect(options.viewColumn).toBe(-2);
  });

  it("asks whether a chat editor tab is active each time it opens a document", async () => {
    let active = false;
    const views = make(() => active);

    await views.open("Debug info", "one");
    active = true;
    await views.open("Debug info", "two");

    const columns = vs.showTextDocument.mock.calls.map(
      (call) => (call[1] as unknown as { viewColumn: number }).viewColumn,
    );
    expect(columns).toEqual([-1, -2]);
  });
});

describe("the URI of a read-only document that is not shown", () => {
  it("returns a pi-studio-view URI that holds the text, and opens and shows nothing", () => {
    const views = make();

    const uri = views.uri("approved access-rules.yaml", "the approved text");

    expect(uri.scheme).toBe("pi-studio-view");
    expect(uri.path).toBe("/1/approved access-rules.yaml");
    expect(views.provideTextDocumentContent(uri)).toBe("the approved text");
    expect(vs.openTextDocument).not.toHaveBeenCalled();
    expect(vs.showTextDocument).not.toHaveBeenCalled();
  });

  it("counts from the same serial number as the documents it opens, so no URI is used twice", async () => {
    const views = make();

    await views.open("Debug info", "opened");
    const uri = views.uri("Debug info", "not shown");

    expect(uri.path).toBe("/2/Debug info");
    expect(uri.toString()).not.toBe(openedUri().toString());
    expect(views.provideTextDocumentContent(openedUri() as never)).toBe("opened");
  });

  it("forgets the text when the document of that URI is closed", () => {
    const views = make();
    const uri = views.uri("approved access-rules.yaml", "text");

    closeDocument(uri);

    expect(views.provideTextDocumentContent(uri)).toBe(
      "This view is no longer available. Run the command again.",
    );
  });
});
