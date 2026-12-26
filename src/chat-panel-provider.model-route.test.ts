import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn() },
  workspace: { getConfiguration: vi.fn(() => ({ get: vi.fn() })) },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

describe("model command routing", () => {
  it("opens the model picker on the surface that issued /model", async () => {
    const sendModelList = vi.fn();
    const provider = Object.create(ChatPanelProvider.prototype) as InstanceType<
      typeof ChatPanelProvider
    >;
    (provider as any).authModelController = { sendModelList };
    (provider as any).surfaces = new Map();

    await (provider as any).executeCommandByLabel("/model", "editor-A");

    expect(sendModelList).toHaveBeenCalledWith("editor-A");
  });
});
