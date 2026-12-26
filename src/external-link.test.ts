import { beforeEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.fn();
const showWarningMessage = vi.fn();

vi.mock("vscode", () => ({
  env: { openExternal: (uri: unknown) => openExternal(uri) },
  window: { showWarningMessage: (message: string) => showWarningMessage(message) },
  Uri: { parse: (value: string) => ({ parsed: value }) },
}));

await import("./vscode-platform.ts");
const { openLinkFromWebview } = await import("./external-link.ts");

describe("openLinkFromWebview", () => {
  beforeEach(() => {
    openExternal.mockReset();
    showWarningMessage.mockReset();
  });

  it("opens an https link", () => {
    openLinkFromWebview("https://example.test/login?a=1&b=2");
    expect(openExternal).toHaveBeenCalledWith({ parsed: "https://example.test/login?a=1&b=2" });
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  it("opens an http link", () => {
    openLinkFromWebview("http://localhost:8080/cb");
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it.each([
    "javascript:alert(1)",
    "file:///C:/Windows/System32/calc.exe",
    "command:workbench.action.reloadWindow",
    "vscode://file/etc/passwd",
    "data:text/html,<script>1</script>",
    "mailto:a@example.test",
    "not a url",
    "",
    "https://example.test/\nsecond",
    "https://example.test/\u0007bell",
  ])("refuses %j and says so", (target) => {
    openLinkFromWebview(target);
    expect(openExternal).not.toHaveBeenCalled();
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, 42, {}, ["https://example.test"]])(
    "refuses a target that is not a string (%j)",
    (target) => {
      openLinkFromWebview(target);
      expect(openExternal).not.toHaveBeenCalled();
      expect(showWarningMessage).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses a target longer than the limit", () => {
    openLinkFromWebview(`https://example.test/${"a".repeat(9000)}`);
    expect(openExternal).not.toHaveBeenCalled();
  });
});
