import { describe, it, expect, vi } from "vitest";
import { createSidebarHost, createEditorHost } from "./chat-host.ts";

describe("createSidebarHost", () => {
  function fakeView() {
    const webview = { postMessage: vi.fn() };
    const disposable = { dispose: vi.fn() };
    return {
      webview,
      title: "",
      show: vi.fn(),
      onDidDispose: vi.fn(() => disposable),
      _disposable: disposable,
    };
  }

  it("reports kind=sidebar and exposes the backing webview", () => {
    const view = fakeView();
    const host = createSidebarHost(view as any);
    expect(host.kind).toBe("sidebar");
    expect(host.webview).toBe(view.webview);
  });

  it("setTitle writes the view title", () => {
    const view = fakeView();
    createSidebarHost(view as any).setTitle("Session A");
    expect(view.title).toBe("Session A");
  });

  it("reveal calls view.show", () => {
    const view = fakeView();
    createSidebarHost(view as any).reveal();
    expect(view.show).toHaveBeenCalledTimes(1);
  });

  it("onDidDispose forwards the listener and returns the disposable", () => {
    const view = fakeView();
    const listener = vi.fn();
    const d = createSidebarHost(view as any).onDidDispose(listener);
    expect(view.onDidDispose).toHaveBeenCalledWith(listener);
    expect(d).toBe(view._disposable);
  });
});

describe("createEditorHost", () => {
  function fakePanel() {
    const webview = { postMessage: vi.fn() };
    const disposable = { dispose: vi.fn() };
    return {
      webview,
      title: "",
      reveal: vi.fn(),
      onDidDispose: vi.fn(() => disposable),
      _disposable: disposable,
    };
  }

  it("reports kind=editor and exposes the backing webview", () => {
    const panel = fakePanel();
    const host = createEditorHost(panel as any);
    expect(host.kind).toBe("editor");
    expect(host.webview).toBe(panel.webview);
  });

  it("setTitle writes the panel title", () => {
    const panel = fakePanel();
    createEditorHost(panel as any).setTitle("Session B");
    expect(panel.title).toBe("Session B");
  });

  it("reveal calls panel.reveal", () => {
    const panel = fakePanel();
    createEditorHost(panel as any).reveal();
    expect(panel.reveal).toHaveBeenCalledTimes(1);
  });

  it("onDidDispose forwards the listener and returns the disposable", () => {
    const panel = fakePanel();
    const listener = vi.fn();
    const d = createEditorHost(panel as any).onDidDispose(listener);
    expect(panel.onDidDispose).toHaveBeenCalledWith(listener);
    expect(d).toBe(panel._disposable);
  });
});
