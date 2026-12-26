import { CURSOR_MARKER, Input, renderFakeCursor } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { drawsTextCursor, missingColumns } from "./overlay-cut-lines.ts";

const ESC = String.fromCharCode(27);

describe("missingColumns", () => {
  it("is 0 when the two draws are the same", () => {
    expect(missingColumns(["alpha", "", "beta"], ["alpha", "", "beta"])).toBe(0);
  });

  it("is the columns a line lacks when the narrow draw is the start of the wide line", () => {
    expect(
      missingColumns(["  one  connected · 1 too"], ["  one  connected · 1 tool · global"]),
    ).toBe("l · global".length);
  });

  it("takes the largest shortage of several cut lines", () => {
    const narrow = ["a short", "b longer cut"];
    const wide = ["a shorter text", "b longer cut off text here"];
    expect(missingColumns(narrow, wide)).toBe("b longer cut off text here".length - 12);
  });

  it("is 0 for a paragraph the narrow draw wrapped over several lines", () => {
    const narrow = ["the quick brown fox", "jumps over the lazy", "dog again"];
    const wide = ["the quick brown fox jumps over the lazy dog again"];
    expect(missingColumns(narrow, wide)).toBe(0);
  });

  it("is 0 for a paragraph that both draws wrapped, at different places", () => {
    const narrow = ["one two three four", "five six seven eight", "nine ten eleven"];
    const wide = ["one two three four five six", "seven eight nine ten eleven"];
    expect(missingColumns(narrow, wide)).toBe(0);
  });

  it("finds a cut line after a wrapped paragraph", () => {
    const narrow = ["aaa bbb", "ccc ddd", "item   cut tex"];
    const wide = ["aaa bbb ccc ddd", "item   cut text here"];
    expect(missingColumns(narrow, wide)).toBe(
      "item   cut text here".length - "item   cut tex".length,
    );
  });

  it("is 0 when the wide line only adds more of a rule or a border", () => {
    expect(missingColumns(["─────"], ["────────────"])).toBe(0);
    expect(missingColumns(["── Section ───"], ["── Section ──────────"])).toBe(0);
    expect(missingColumns(["- - - -"], ["- - - - - - -"])).toBe(0);
  });

  it("skips rows the wide draw does not continue", () => {
    expect(missingColumns(["│ text    │"], ["│ text          │"])).toBe(0);
  });

  it("ignores blank lines, trailing spaces and escape sequences", () => {
    const link = `${ESC}]8;;https://example.test${ESC}\\site${ESC}]8;;${ESC}\\`;
    const narrow = [`${ESC}[31mred${ESC}[0m   `, "", `see ${link}`];
    const wide = ["red", `see ${link}`, ""];
    expect(missingColumns(narrow, wide)).toBe(0);
  });

  it("counts the width of wide characters", () => {
    expect(missingColumns(["日本"], ["日本語テキスト"])).toBe(10);
  });
});

describe("drawsTextCursor", () => {
  it("sees pi-tui's cursor marker", () => {
    expect(drawsTextCursor(["plain", `text${CURSOR_MARKER}`])).toBe(true);
  });

  it("sees a reversed cell of one or two columns", () => {
    expect(drawsTextCursor([`> ab${ESC}[7mc${ESC}[27m`])).toBe(true);
    expect(drawsTextCursor([`> ab${ESC}[7m ${ESC}[0m`])).toBe(true);
    expect(drawsTextCursor([`${ESC}[1;7m日${ESC}[0m`])).toBe(true);
  });

  it("sees pi-tui's fake cursor of one cell", () => {
    expect(drawsTextCursor([`> ab${renderFakeCursor("c")}`])).toBe(true);
  });

  it.each([true, false])("sees the cursor a real pi-tui Input draws, focused: %s", (focused) => {
    const input = new Input();
    input.focused = focused;
    input.setValue("typed");
    expect(drawsTextCursor(input.render(40))).toBe(true);
  });

  it("does not take a reversed row or colored text for a cursor", () => {
    expect(drawsTextCursor([`${ESC}[7m  a selected row of a list  ${ESC}[0m`])).toBe(false);
    expect(drawsTextCursor([`${ESC}[38;2;1;2;3mcolored${ESC}[0m`, "plain"])).toBe(false);
  });
});
