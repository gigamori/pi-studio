import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  openTextDocument: vi.fn(),
  showTextDocument: vi.fn(async () => undefined),
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  setStatusBarMessage: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: {
    showTextDocument: vs.showTextDocument,
    showInformationMessage: vs.showInformationMessage,
    showWarningMessage: vs.showWarningMessage,
    setStatusBarMessage: vs.setStatusBarMessage,
  },
  workspace: { openTextDocument: vs.openTextDocument },
  ViewColumn: { Beside: 2 },
}));

const { ComposeInEditor } = await import("./compose-in-editor.ts");

interface FakeDoc {
  text: string;
  isClosed: boolean;
  getText(): string;
}

function fakeDoc(text: string): FakeDoc {
  const doc: FakeDoc = { text, isClosed: false, getText: () => doc.text };
  return doc;
}

function makeHost(overrides: Record<string, unknown> = {}) {
  const asked: { surfaceId: string; requestId: string }[] = [];
  const host = {
    activeSurfaceId: vi.fn(() => "s1" as string | undefined),
    surfaceExists: vi.fn((id: string) => id === "s1"),
    displayedSessionId: vi.fn((_id: string) => "sess-1" as string | undefined),
    requestDraft: vi.fn((surfaceId: string, requestId: string) => {
      asked.push({ surfaceId, requestId });
    }),
    injectReplace: vi.fn(),
    focusChat: vi.fn(),
    ...overrides,
  };
  return { host, asked };
}

async function composeWith(
  compose: InstanceType<typeof ComposeInEditor>,
  asked: any[],
  text: string,
) {
  const done = compose.compose();
  await vi.advanceTimersByTimeAsync(0);
  compose.receiveDraft(asked.at(-1).requestId, text);
  await done;
}

describe("ComposeInEditor", () => {
  let doc: FakeDoc;

  beforeEach(() => {
    vi.useFakeTimers();
    doc = fakeDoc("");
    for (const fn of Object.values(vs)) fn.mockClear();
    vs.openTextDocument.mockImplementation(async (options: { content: string }) => {
      doc.text = options.content;
      return doc;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("compose", () => {
    it("opens the draft of the active chat as a markdown document beside it", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);

      await composeWith(compose, asked, "write a plan\nfor the migration");

      expect(asked).toEqual([{ surfaceId: "s1", requestId: expect.any(String) }]);
      expect(vs.openTextDocument).toHaveBeenCalledWith({
        content: "write a plan\nfor the migration",
        language: "markdown",
      });
      expect(vs.showTextDocument).toHaveBeenCalledWith(doc, { viewColumn: 2, preview: false });
    });

    it("opens an empty document for an empty draft", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);

      await composeWith(compose, asked, "");

      expect(vs.openTextDocument).toHaveBeenCalledWith({ content: "", language: "markdown" });
    });

    it("says so and opens nothing when no chat is open", async () => {
      const { host } = makeHost({ activeSurfaceId: vi.fn(() => undefined) });
      const compose = new ComposeInEditor(host);

      await compose.compose();

      expect(host.requestDraft).not.toHaveBeenCalled();
      expect(vs.openTextDocument).not.toHaveBeenCalled();
      expect(vs.showInformationMessage).toHaveBeenCalledTimes(1);
    });

    it("warns and opens nothing when the chat does not answer within 3 seconds", async () => {
      const { host } = makeHost();
      const compose = new ComposeInEditor(host);

      const done = compose.compose();
      await vi.advanceTimersByTimeAsync(2999);
      expect(vs.showWarningMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await done;

      expect(vs.showWarningMessage).toHaveBeenCalledTimes(1);
      expect(vs.openTextDocument).not.toHaveBeenCalled();
    });

    it("ignores a draft that answers no pending request, and one that arrives after the timeout", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);

      compose.receiveDraft("nobody-asked", "stray");
      const done = compose.compose();
      await vi.advanceTimersByTimeAsync(3000);
      await done;
      compose.receiveDraft(asked[0]!.requestId, "late");
      await vi.advanceTimersByTimeAsync(0);

      expect(vs.openTextDocument).not.toHaveBeenCalled();
    });

    it("gives each request its own id, so an answer to an earlier request is not taken", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);

      const first = compose.compose();
      await vi.advanceTimersByTimeAsync(3000);
      await first;
      const second = compose.compose();
      await vi.advanceTimersByTimeAsync(0);
      expect(asked[1]!.requestId).not.toBe(asked[0]!.requestId);
      compose.receiveDraft(asked[0]!.requestId, "old answer");
      compose.receiveDraft(asked[1]!.requestId, "new answer");
      await second;

      expect(vs.openTextDocument).toHaveBeenCalledTimes(1);
      expect(vs.openTextDocument).toHaveBeenCalledWith({
        content: "new answer",
        language: "markdown",
      });
    });
  });

  describe("useContent", () => {
    it("puts the edited text into the chat it came from, replacing the input, and focuses the chat", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);
      await composeWith(compose, asked, "first draft");

      doc.text = "first draft, now edited";
      await compose.useContent();

      expect(host.injectReplace).toHaveBeenCalledWith("s1", "first draft, now edited");
      expect(host.focusChat).toHaveBeenCalledTimes(1);
    });

    it("reads the document again on every call", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);
      await composeWith(compose, asked, "a");

      await compose.useContent();
      doc.text = "b";
      await compose.useContent();

      expect(host.injectReplace.mock.calls.map((c: unknown[]) => c[1])).toEqual(["a", "b"]);
    });

    it("says so when there is no draft, or the draft document was closed", async () => {
      const { host, asked } = makeHost();
      const compose = new ComposeInEditor(host);

      await compose.useContent();
      await composeWith(compose, asked, "text");
      doc.isClosed = true;
      await compose.useContent();

      expect(host.injectReplace).not.toHaveBeenCalled();
      expect(vs.showInformationMessage).toHaveBeenCalledTimes(2);
    });

    it("does not touch a chat that now shows another session, and warns", async () => {
      const displayed = vi.fn((_id: string) => "sess-1" as string | undefined);
      const { host, asked } = makeHost({ displayedSessionId: displayed });
      const compose = new ComposeInEditor(host);
      await composeWith(compose, asked, "text");

      displayed.mockReturnValue("sess-2");
      await compose.useContent();

      expect(host.injectReplace).not.toHaveBeenCalled();
      expect(vs.showWarningMessage).toHaveBeenCalledTimes(1);
    });

    it("falls back to the active chat when the original one is gone but shows the same session", async () => {
      const exists = vi.fn((id: string) => id === "s1");
      const active = vi.fn(() => "s1" as string | undefined);
      const { host, asked } = makeHost({ surfaceExists: exists, activeSurfaceId: active });
      const compose = new ComposeInEditor(host);
      await composeWith(compose, asked, "text");

      exists.mockReturnValue(false);
      active.mockReturnValue("s9");
      await compose.useContent();

      expect(host.injectReplace).toHaveBeenCalledWith("s9", "text");
    });

    it("says so when the original chat is gone and no other chat is open", async () => {
      const exists = vi.fn((id: string) => id === "s1");
      const active = vi.fn(() => "s1" as string | undefined);
      const { host, asked } = makeHost({ surfaceExists: exists, activeSurfaceId: active });
      const compose = new ComposeInEditor(host);
      await composeWith(compose, asked, "text");

      exists.mockReturnValue(false);
      active.mockReturnValue(undefined);
      await compose.useContent();

      expect(host.injectReplace).not.toHaveBeenCalled();
      expect(vs.showInformationMessage).toHaveBeenCalledTimes(1);
    });
  });
});
