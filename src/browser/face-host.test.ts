import { describe, expect, it, vi } from "vitest";
import { BrowserFaceHost } from "./face-host.ts";
import { PAGE_TAB_KIND } from "./page.ts";
import type { FaceChannel } from "./server.ts";

function fakeChannel() {
  const closeListeners: (() => void)[] = [];
  const channel: FaceChannel & { sent: string[]; drop(): void } = {
    sent: [],
    send: vi.fn((text: string) => {
      channel.sent.push(text);
    }),
    close: vi.fn(),
    onMessage: vi.fn(),
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    drop: () => {
      for (const listener of closeListeners) listener();
    },
  };
  return channel;
}

describe("BrowserFaceHost", () => {
  it("sends a chat event as one JSON text frame", () => {
    const channel = fakeChannel();

    new BrowserFaceHost(channel, "tab-1").post({ kind: "notice", text: "hi" });

    expect(channel.sent).toEqual(['{"kind":"notice","text":"hi"}']);
  });

  it("closes the connection with the code and the reason it is given", () => {
    const channel = fakeChannel();

    new BrowserFaceHost(channel, "tab-1").close(4003, "closed");

    expect(channel.close).toHaveBeenCalledWith(4003, "closed");
  });

  it("tells the page about a tab it does not show yet, and only when the tab changes", () => {
    const channel = fakeChannel();
    const host = new BrowserFaceHost(channel, "tab-1");

    host.showTab("tab-1");
    host.showTab("tab-2");
    host.showTab("tab-2");

    expect(channel.sent).toEqual([JSON.stringify({ kind: PAGE_TAB_KIND, tabId: "tab-2" })]);
  });

  it("reports the end of the connection to everyone listening, until they stop", () => {
    const channel = fakeChannel();
    const host = new BrowserFaceHost(channel, "tab-1");
    const kept = vi.fn();
    const dropped = vi.fn();
    host.onDidDispose(kept);
    host.onDidDispose(dropped).dispose();

    channel.drop();

    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
  });

  it("tells the page its title, and only when the title differs from the one it sent last", () => {
    const channel = fakeChannel();
    const host = new BrowserFaceHost(channel, "tab-1");

    host.setTitle("Alpha");
    host.setTitle("Alpha");
    host.setTitle("Beta");
    host.setTitle("Alpha");

    expect(channel.sent).toEqual([
      JSON.stringify({ kind: "pi_browser_title", title: "Alpha" }),
      JSON.stringify({ kind: "pi_browser_title", title: "Beta" }),
      JSON.stringify({ kind: "pi_browser_title", title: "Alpha" }),
    ]);
  });

  it("sends a title after the page has been told a tab, as a frame of its own", () => {
    const channel = fakeChannel();
    const host = new BrowserFaceHost(channel, "tab-1");

    host.showTab("tab-2");
    host.setTitle("Beta");

    expect(channel.sent.map((text) => JSON.parse(text).kind)).toEqual([
      PAGE_TAB_KIND,
      "pi_browser_title",
    ]);
  });

  it("is a browser face with nothing to reveal", () => {
    const host = new BrowserFaceHost(fakeChannel(), "tab-1");

    expect(host.kind).toBe("browser");
    expect(() => host.reveal()).not.toThrow();
  });
});
