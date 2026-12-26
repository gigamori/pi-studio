import { beforeEach, describe, expect, it, vi } from "vitest";

const configValues = vi.hoisted(() => new Map<string, unknown>());

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn() },
  workspace: {
    getConfiguration: vi.fn(() => ({ get: (key: string) => configValues.get(key) })),
  },
  Uri: {
    parse: vi.fn(),
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
  },
  ConfigurationTarget: { Global: 1 },
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function fakeHost(): any {
  return {
    webview: {
      html: "",
      options: {},
      asWebviewUri: (u: unknown) => u,
      cspSource: "vscode-resource:",
    },
  };
}

function imgSrcOfPreparedShell(): string {
  const provider = Object.create(ChatPanelProvider.prototype);
  provider.extensionUri = { fsPath: "/ext" };
  const host = fakeHost();
  provider.prepareSurface(host, "surface-1", "sidebar", "");
  const policy =
    /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(host.webview.html)?.[1] ?? "";
  expect(policy, "the shell must carry a Content-Security-Policy meta").not.toBe("");
  const directive = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("img-src "));
  expect(directive, "the policy must carry an img-src directive").toBeDefined();
  return directive!;
}

describe("the chat shell of a VS Code view takes its img-src from pi.browserChat.allowRemoteImages", () => {
  beforeEach(() => {
    configValues.clear();
  });

  it("lists https: sources while the setting is not set", () => {
    expect(imgSrcOfPreparedShell()).toBe("img-src vscode-resource: data: https:");
  });

  it("lists https: sources while the setting is true", () => {
    configValues.set("browserChat.allowRemoteImages", true);

    expect(imgSrcOfPreparedShell()).toBe("img-src vscode-resource: data: https:");
  });

  it("leaves https: out while the setting is false", () => {
    configValues.set("browserChat.allowRemoteImages", false);

    expect(imgSrcOfPreparedShell()).toBe("img-src vscode-resource: data:");
  });

  it("reads the setting each time a shell is built", () => {
    configValues.set("browserChat.allowRemoteImages", false);
    expect(imgSrcOfPreparedShell()).toBe("img-src vscode-resource: data:");

    configValues.set("browserChat.allowRemoteImages", true);
    expect(imgSrcOfPreparedShell()).toBe("img-src vscode-resource: data: https:");
  });
});
