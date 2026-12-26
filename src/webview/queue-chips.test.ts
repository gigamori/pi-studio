// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { QueueChips } from "./queue-chips.ts";

function chips(q: QueueChips): HTMLElement[] {
  return Array.from(q.el.querySelectorAll<HTMLElement>("[data-kind]"));
}

describe("QueueChips", () => {
  it("is hidden and empty until something is queued", () => {
    const q = new QueueChips();
    expect(q.el.style.display).toBe("none");
    expect(chips(q)).toEqual([]);
  });

  it("shows the steering messages before the follow-ups, each labelled with its kind", () => {
    const q = new QueueChips();
    q.setState({ steering: ["fix the build"], followUp: ["then write docs", "and test"] });

    expect(q.el.style.display).not.toBe("none");
    expect(chips(q).map((c) => [c.dataset.kind, c.textContent])).toEqual([
      ["steer", "steer: fix the build"],
      ["follow-up", "follow-up: then write docs"],
      ["follow-up", "follow-up: and test"],
    ]);
  });

  it("hides again when the queue empties or the state is dropped", () => {
    const q = new QueueChips();
    q.setState({ steering: ["a"], followUp: [] });
    q.setState({ steering: [], followUp: [] });
    expect(q.el.style.display).toBe("none");
    expect(chips(q)).toEqual([]);

    q.setState({ steering: ["a"], followUp: [] });
    q.setState(undefined);
    expect(q.el.style.display).toBe("none");
    expect(chips(q)).toEqual([]);
  });

  it("replaces the chips on each update instead of adding to them", () => {
    const q = new QueueChips();
    q.setState({ steering: ["one"], followUp: [] });
    q.setState({ steering: ["two"], followUp: [] });
    expect(chips(q).map((c) => c.textContent)).toEqual(["steer: two"]);
  });

  it("shows the first line only, clipped, and keeps the whole text in the tooltip", () => {
    const q = new QueueChips();
    const long = "x".repeat(100);
    q.setState({ steering: [`${long}\nsecond line`], followUp: ["\n\n  first real line\nmore"] });

    const [steer, followUp] = chips(q);
    expect(steer!.textContent).toBe(`steer: ${"x".repeat(60)}…`);
    expect(steer!.title).toBe(`${long}\nsecond line`);
    expect(followUp!.textContent).toBe("follow-up: first real line");
  });

  it("shows five chips and counts the rest", () => {
    const q = new QueueChips();
    q.setState({ steering: ["1", "2", "3"], followUp: ["4", "5", "6", "7"] });

    const shown = chips(q);
    expect(shown).toHaveLength(6);
    expect(shown.slice(0, 5).map((c) => c.textContent)).toEqual([
      "steer: 1",
      "steer: 2",
      "steer: 3",
      "follow-up: 4",
      "follow-up: 5",
    ]);
    expect(shown[5]!.dataset.kind).toBe("more");
    expect(shown[5]!.textContent).toBe("+2 more");
  });

  it("renders message text as text, never as markup", () => {
    const q = new QueueChips();
    q.setState({ steering: ['<img src=x onerror="boom()">'], followUp: [] });

    expect(q.el.querySelector("img")).toBeNull();
    expect(chips(q)[0]!.textContent).toBe('steer: <img src=x onerror="boom()">');
  });
});
