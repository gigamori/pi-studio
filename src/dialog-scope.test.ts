// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { OverlayConfirm, OverlayInput } from "./webview/overlays.ts";

describe("OverlayInput.cancel — id scoping", () => {
  function open(id: string) {
    const posts: any[] = [];
    const overlay = new OverlayInput((m) => posts.push(m));
    document.body.appendChild(overlay.el);
    overlay.open(id, "API key");
    return { overlay, posts };
  }

  it("ignores a dismissal addressed to a different dialog", () => {
    const { overlay, posts } = open("input-mine");

    overlay.cancel("input-someone-else");

    expect(overlay.isOpen).toBe(true);
    expect(posts).toEqual([]);
  });

  it("closes and answers null when the dismissal names it", () => {
    const { overlay, posts } = open("input-mine");

    overlay.cancel("input-mine");

    expect(overlay.isOpen).toBe(false);
    expect(posts).toEqual([{ kind: "input_result", inputId: "input-mine", value: null }]);
  });

  it("still closes an unaddressed dismissal (view teardown)", () => {
    const { overlay, posts } = open("input-mine");

    overlay.cancel();

    expect(overlay.isOpen).toBe(false);
    expect(posts).toEqual([{ kind: "input_result", inputId: "input-mine", value: null }]);
  });
});

describe("OverlayConfirm.cancel — id scoping", () => {
  function open(id: string) {
    const posts: any[] = [];
    const overlay = new OverlayConfirm((m) => posts.push(m));
    document.body.appendChild(overlay.el);
    overlay.open(id, "Proceed?", ["Yes", "No"]);
    return { overlay, posts };
  }

  it("ignores a dismissal addressed to a different dialog", () => {
    const { overlay, posts } = open("confirm-mine");

    overlay.cancel("confirm-other");

    expect(overlay.isOpen).toBe(true);
    expect(posts).toEqual([]);
  });

  it("closes and answers null when the dismissal names it", () => {
    const { overlay, posts } = open("confirm-mine");

    overlay.cancel("confirm-mine");

    expect(overlay.isOpen).toBe(false);
    expect(posts).toEqual([{ kind: "confirm_result", confirmId: "confirm-mine", choice: null }]);
  });
});
