import { describe, expect, it, vi } from "vitest";
import "./vscode-platform.ts";

let workspaceFolders: { uri: { fsPath: string } }[] | undefined;

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return workspaceFolders;
    },
  },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => "/agent-dir",
}));

const { resolveWorkspaceCwd } = await import("./workspace-cwd.ts");

describe("resolveWorkspaceCwd", () => {
  it("prefers the given session cwd", () => {
    workspaceFolders = [{ uri: { fsPath: "/repoA" } }];
    expect(resolveWorkspaceCwd("/session")).toBe("/session");
  });

  it("falls back to the first workspace folder when sessionCwd is empty", () => {
    workspaceFolders = [{ uri: { fsPath: "/repoA" } }, { uri: { fsPath: "/repoB" } }];
    expect(resolveWorkspaceCwd("")).toBe("/repoA");
  });

  it("falls back to the agent dir when sessionCwd is empty and no folders", () => {
    workspaceFolders = [];
    expect(resolveWorkspaceCwd("")).toBe("/agent-dir");
  });

  it("falls back to the agent dir when called with no argument and no folders", () => {
    workspaceFolders = undefined;
    expect(resolveWorkspaceCwd()).toBe("/agent-dir");
  });
});
