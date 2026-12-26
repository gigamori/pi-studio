import { describe, expect, it, vi } from "vitest";
import {
  WEB_SEARCH_CAUTIONS,
  WEB_SEARCH_URL,
  runWebSearchIntro,
  webSearchDetail,
} from "./web-search.ts";

describe("webSearchDetail", () => {
  it("links the package page, says it is an introduction, and lists the five cautions in order", () => {
    const text = webSearchDetail();
    expect(text).toContain(WEB_SEARCH_URL);
    expect(text).toContain("introduction, not a recommendation");
    expect(text).toContain("installs nothing");
    expect(WEB_SEARCH_CAUTIONS).toHaveLength(5);
    WEB_SEARCH_CAUTIONS.forEach((caution, index) => {
      expect(text).toContain(`${index + 1}. ${caution}`);
    });
  });

  it("names the version pin and the no-scripts install", () => {
    const text = webSearchDetail();
    expect(text).toContain("npm:<name>@<version>");
    expect(text).toContain("Install without running scripts");
  });

  it("does not call the extension recommended", () => {
    expect(webSearchDetail().toLowerCase()).not.toMatch(/\brecommended extension\b|we recommend/);
  });
});

describe("runWebSearchIntro", () => {
  it("opens the page only when the user chooses to", async () => {
    const open = vi.fn(async () => {});
    await runWebSearchIntro({ show: async () => true }, { open });
    expect(open).toHaveBeenCalledWith(WEB_SEARCH_URL);
  });

  it("opens nothing when the dialog is closed", async () => {
    const open = vi.fn(async () => {});
    await runWebSearchIntro({ show: async () => false }, { open });
    expect(open).not.toHaveBeenCalled();
  });

  it("shows the title and the detail text", async () => {
    const show = vi.fn(async () => false);
    await runWebSearchIntro({ show }, { open: async () => {} });
    expect(show).toHaveBeenCalledWith("Web search extension (optional)", webSearchDetail());
  });
});
