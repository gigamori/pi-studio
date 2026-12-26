import { beforeEach, describe, expect, it, vi } from "vitest";

let settle!: (v: string | undefined) => void;
vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(
      () =>
        new Promise<string | undefined>((resolve) => {
          settle = resolve;
        }),
    ),
  },
}));

const { createUndeliveredFaultSink } = await import("./undelivered-fault-log.ts");
const vscode = await import("vscode");

function makeChannel() {
  return { appendLine: vi.fn(), show: vi.fn() };
}

describe("createUndeliveredFaultSink", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes the session id and the error text to the channel and offers to show it", () => {
    const channel = makeChannel();
    const sink = createUndeliveredFaultSink(channel as any);

    sink("session-bg", "boom");

    expect(channel.appendLine).toHaveBeenCalledTimes(1);
    const line = (channel.appendLine as any).mock.calls[0][0] as string;
    expect(line).toContain("session-bg");
    expect(line).toContain("boom");
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect((vscode.window.showErrorMessage as any).mock.calls[0][1]).toBe("Show Log");
  });

  it("shows the channel when the offer is accepted", async () => {
    const channel = makeChannel();
    const sink = createUndeliveredFaultSink(channel as any);

    sink("session-bg", "boom");
    settle("Show Log");
    await Promise.resolve();

    expect(channel.show).toHaveBeenCalledTimes(1);
  });

  it("records every fault in a burst but shows only one notification", () => {
    const channel = makeChannel();
    const sink = createUndeliveredFaultSink(channel as any);

    sink("session-bg", "boom-1");
    sink("session-bg", "boom-2");
    sink("session-bg", "boom-3");

    expect(channel.appendLine).toHaveBeenCalledTimes(3);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
  });

  it("notifies again after the previous notification is dismissed", async () => {
    const channel = makeChannel();
    const sink = createUndeliveredFaultSink(channel as any);

    sink("session-bg", "boom-1");
    sink("session-bg", "boom-2");
    settle(undefined);
    await Promise.resolve();
    sink("session-bg", "boom-3");

    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(2);
  });
});
