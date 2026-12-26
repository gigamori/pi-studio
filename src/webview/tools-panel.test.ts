// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ToolsPanel } from "./tools-panel.ts";
import type { HostBoundMsg, ToolEntryInfo } from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const panel = new ToolsPanel({ postMsg: (m) => posts.push(m) });
  return { panel, posts };
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;
}

const TOOLS: ToolEntryInfo[] = [
  { name: "alpha", description: "a", enabled: true },
  { name: "beta", description: "b", enabled: false },
];

describe("ToolsPanel", () => {
  it("keeps pending changes across a refresh and applies a diff payload", () => {
    const { panel, posts } = setup();
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    const boxes = panel.el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    boxes[1]!.checked = true;
    boxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));

    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    btn(panel.el, "Apply")!.click();
    expect(posts.at(-1)).toEqual({
      kind: "apply_tool_changes",
      changes: [{ name: "beta", enabled: true }],
    });
  });

  it("clears pending on close (Cancel) — a subsequent Apply sends nothing", () => {
    const { panel, posts } = setup();
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    const boxes = panel.el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    boxes[0]!.checked = false;
    boxes[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    btn(panel.el, "Cancel")!.click();
    expect(panel.el.style.display).toBe("none");

    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    btn(panel.el, "Apply")!.click();
    expect(posts).toEqual([]);
  });

  it("shows the Enable banner and posts enable_user_defined_tools when the feature is off", () => {
    const { panel, posts } = setup();
    panel.open(TOOLS, "/p/tools.yaml", "project", false);
    btn(panel.el, "Enable")!.click();
    expect(posts.at(-1)).toEqual({ kind: "enable_user_defined_tools" });
  });

  it("shows an empty message when tools.yaml exists but has no entries", () => {
    const { panel } = setup();
    panel.open([], "/p/tools.yaml", "project", true);
    expect(panel.el.textContent).toContain("No tool entries found");
  });

  it("shows the tool list for a project scope (no trust gate)", () => {
    const { panel } = setup();
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    expect(panel.el.querySelectorAll('input[type="checkbox"]').length).toBe(2);
    expect(panel.el.textContent).not.toContain("Trust for this workspace");
  });

  it("renders the checkbox list for a global scope", () => {
    const { panel } = setup();
    panel.open(TOOLS, "/g/tools.yaml", "global", true);
    expect(panel.el.querySelectorAll('input[type="checkbox"]').length).toBe(2);
  });
});

describe("ToolsPanel — backdrop click listener registration (D-f)", () => {
  it("registers the click-to-close listener once, not once per render()", () => {
    const { panel } = setup();
    const closeSpy = vi.spyOn(panel, "close");
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    panel.open(TOOLS, "/p/tools.yaml", "project", true);
    panel.el.dispatchEvent(new Event("click", { bubbles: true }));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
