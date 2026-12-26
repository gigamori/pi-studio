import { CURSOR_MARKER, Editor, Input, renderFakeCursor } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  parseAnsiRuns,
  resolveFakeCursors,
  splitReverseVideo,
  stripAnsiControl,
} from "./ansi-strip.ts";

describe("stripAnsiControl", () => {
  it("passes plain text through unchanged", () => {
    expect(stripAnsiControl("scout/google/gemini-3-flash-preview")).toBe(
      "scout/google/gemini-3-flash-preview",
    );
  });

  it("strips CSI SGR color codes", () => {
    expect(stripAnsiControl("\x1b[31mred\x1b[0m")).toBe("red");
  });

  it("strips CSI cursor-movement sequences", () => {
    expect(stripAnsiControl("a\x1b[2Kb\x1b[Hc")).toBe("abc");
  });

  it("strips OSC sequences terminated by BEL", () => {
    expect(stripAnsiControl("\x1b]0;window title\x07visible")).toBe("visible");
  });

  it("strips OSC sequences terminated by ST (ESC \\)", () => {
    expect(stripAnsiControl("\x1b]52;c;YmFzZTY0\x1b\\after")).toBe("after");
  });

  it("strips multiple sequences interleaved with text", () => {
    expect(stripAnsiControl("\x1b[1mint\x1b[0m:\x1b[33m50\x1b[0m")).toBe("int:50");
  });

  it("preserves Unicode box-drawing characters", () => {
    expect(stripAnsiControl("┌─┐\n│x│\n└─┘")).toBe("┌─┐\n│x│\n└─┘");
  });

  it("preserves newlines and multi-line structure", () => {
    expect(stripAnsiControl("line1\nline2\nline3")).toBe("line1\nline2\nline3");
  });

  it("handles empty string", () => {
    expect(stripAnsiControl("")).toBe("");
  });

  it("strips colon-form SGR (truecolor) sequences", () => {
    expect(stripAnsiControl("\x1b[38:2:255:0:0mred\x1b[0m")).toBe("red");
  });

  it("strips DCS sequences terminated by ST (ESC \\)", () => {
    expect(stripAnsiControl("\x1bPsomeDCSdata\x1b\\after")).toBe("after");
  });

  it("strips APC sequences terminated by BEL and keeps the text around them", () => {
    expect(stripAnsiControl("before\x1b_pi:c\x07after")).toBe("beforeafter");
  });

  it("strips APC sequences terminated by ST (ESC \\)", () => {
    expect(stripAnsiControl("a\x1b_payload\x1b\\b")).toBe("ab");
  });

  it("strips every APC sequence on a line without swallowing the text between them", () => {
    expect(stripAnsiControl("one\x1b_x\x07two\x1b_y\x07three")).toBe("onetwothree");
  });

  it("strips APC sequences next to CSI and OSC sequences", () => {
    expect(stripAnsiControl("\x1b[7m\x1b_pi:c\x07a\x1b]0;t\x07\x1b[27mb")).toBe("ab");
  });

  it("strips the cursor marker that pi-tui components emit while focused", () => {
    expect(stripAnsiControl(CURSOR_MARKER)).toBe("");
    expect(stripAnsiControl(`> ab${CURSOR_MARKER}cd`)).toBe("> abcd");
  });
});

describe("splitReverseVideo", () => {
  const run = (text: string, reverse: boolean) => ({ text, reverse });

  it("returns one plain run for text without escape sequences", () => {
    expect(splitReverseVideo("plain")).toEqual([run("plain", false)]);
  });

  it("returns no runs for empty text", () => {
    expect(splitReverseVideo("")).toEqual([]);
  });

  it("marks the text between reverse video on and off", () => {
    expect(splitReverseVideo("ab\x1b[7mc\x1b[27md")).toEqual([
      run("ab", false),
      run("c", true),
      run("d", false),
    ]);
  });

  it("marks the blank cell a pi-tui Input draws at the end of its value", () => {
    expect(splitReverseVideo("> abc\x1b[7m \x1b[27m   ")).toEqual([
      run("> abc", false),
      run(" ", true),
      run("   ", false),
    ]);
  });

  it("ends reverse video on a full reset and on an empty parameter list", () => {
    expect(splitReverseVideo("\x1b[7ma\x1b[0mb\x1b[7mc\x1b[md")).toEqual([
      run("a", true),
      run("b", false),
      run("c", true),
      run("d", false),
    ]);
  });

  it("finds reverse video among other parameters of one sequence", () => {
    expect(splitReverseVideo("\x1b[1;7;31ma\x1b[22;27mb")).toEqual([
      run("a", true),
      run("b", false),
    ]);
  });

  it("does not read the 7 of an extended color as reverse video", () => {
    expect(splitReverseVideo("\x1b[38;5;7ma\x1b[48;2;7;7;7mb\x1b[38:2::7:7:7mc")).toEqual([
      run("abc", false),
    ]);
  });

  it("keeps reverse video on across a color change and off after a later color change", () => {
    expect(splitReverseVideo("\x1b[7ma\x1b[31mb\x1b[27m\x1b[32mc")).toEqual([
      run("ab", true),
      run("c", false),
    ]);
  });

  it("ends reverse video at the end of a line, as a terminal row ends it", () => {
    expect(splitReverseVideo("\x1b[7mab\ncd")).toEqual([run("ab", true), run("\ncd", false)]);
  });

  it("drops other escape sequences and the cursor marker without changing the text", () => {
    expect(
      splitReverseVideo(
        `a\x1b]8;;https://example.test\x07b\x1b]8;;\x07${CURSOR_MARKER}\x1b[2K\x1b[7mc\x1b[27m`,
      ),
    ).toEqual([run("ab", false), run("c", true)]);
  });

  it("keeps the text of every run equal to the text stripAnsiControl returns", () => {
    const samples = [
      "> typed" + CURSOR_MARKER + "\x1b[7m \x1b[27m    ",
      "\x1b[1m\x1b[7mx\x1b[0m\ny\x1b[7mz",
      "\x1b[38;5;7mred\x1b[0m \x1b[?25h end",
      "",
    ];
    for (const sample of samples) {
      expect(
        splitReverseVideo(sample)
          .map((r) => r.text)
          .join(""),
      ).toBe(stripAnsiControl(sample));
    }
  });
});

describe("resolveFakeCursors", () => {
  it("turns pi-tui's fake cursor into reverse video on and off", () => {
    expect(resolveFakeCursors(`ab${renderFakeCursor("c")}d`)).toBe("ab\x1b[7mc\x1b[27md");
  });

  it("leaves text without a fake cursor unchanged", () => {
    const text = `ab${CURSOR_MARKER}\x1b[7mc\x1b[27m`;
    expect(resolveFakeCursors(text)).toBe(text);
  });
});

describe("reverse video of the cursor a real pi-tui component draws", () => {
  const reversed = (lines: string[]) =>
    lines.flatMap((line) =>
      splitReverseVideo(line)
        .filter((r) => r.reverse)
        .map((r) => r.text),
    );
  const styledReversed = (lines: string[]) =>
    lines.flatMap((line) =>
      parseAnsiRuns(line)
        .filter((r) => r.reverse)
        .map((r) => r.text),
    );

  it.each([true, false])(
    "shows one reversed blank after the value of an Input, focused: %s",
    (focused) => {
      const input = new Input();
      input.focused = focused;
      for (const ch of "typed") input.handleInput(ch);
      const lines = input.render(40);
      expect(reversed(lines)).toEqual([" "]);
      expect(styledReversed(lines)).toEqual([" "]);
    },
  );

  it("shows the character under the cursor of an Input as the reversed cell", () => {
    const input = new Input();
    input.setValue("abc");
    input.handleInput("\x01");
    expect(reversed(input.render(40))).toEqual(["a"]);
  });

  it("shows one reversed cell in the lines of an Editor without focus", () => {
    const identity = (s: string) => s;
    const editor = new Editor(
      { requestRender: () => {}, terminal: { rows: 24, columns: 40 } } as never,
      {
        borderColor: identity,
        selectList: {
          selectedPrefix: identity,
          selectedText: identity,
          description: identity,
          scrollInfo: identity,
          noMatch: identity,
        },
      },
    );
    editor.setText("hello");
    expect(reversed(editor.render(40))).toEqual([" "]);
  });

  it("keeps the text of every run equal to the text stripAnsiControl returns", () => {
    const input = new Input();
    input.focused = true;
    input.setValue("typed");
    for (const line of input.render(40)) {
      expect(
        splitReverseVideo(line)
          .map((r) => r.text)
          .join(""),
      ).toBe(stripAnsiControl(line));
    }
  });
});

describe("parseAnsiRuns", () => {
  const palette = (index: number) => ({ kind: "palette", index });
  const rgb = (r: number, g: number, b: number) => ({ kind: "rgb", r, g, b });
  const only = (text: string) => {
    const runs = parseAnsiRuns(text);
    expect(runs).toHaveLength(1);
    return runs[0]!;
  };

  it("returns one plain run for text without escape sequences", () => {
    expect(parseAnsiRuns("plain")).toEqual([
      {
        text: "plain",
        reverse: false,
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        strike: false,
      },
    ]);
  });

  it("returns no runs for empty text", () => {
    expect(parseAnsiRuns("")).toEqual([]);
  });

  it("reads the eight standard and eight bright colors as palette indexes", () => {
    expect(only("\x1b[31mx").fg).toEqual(palette(1));
    expect(only("\x1b[97mx").fg).toEqual(palette(15));
    expect(only("\x1b[44mx").bg).toEqual(palette(4));
    expect(only("\x1b[103mx").bg).toEqual(palette(11));
  });

  it("reads 256-color and truecolor foregrounds and backgrounds", () => {
    expect(only("\x1b[38;5;196mx").fg).toEqual(palette(196));
    expect(only("\x1b[48;5;17mx").bg).toEqual(palette(17));
    expect(only("\x1b[38;2;10;20;30mx").fg).toEqual(rgb(10, 20, 30));
    expect(only("\x1b[48;2;1;2;3mx").bg).toEqual(rgb(1, 2, 3));
  });

  it("reads the colon form of extended colors, with and without a color space id", () => {
    expect(only("\x1b[38:2::10:20:30mx").fg).toEqual(rgb(10, 20, 30));
    expect(only("\x1b[38:2:10:20:30mx").fg).toEqual(rgb(10, 20, 30));
    expect(only("\x1b[48:5:17mx").bg).toEqual(palette(17));
  });

  it("ignores an extended color whose values are missing or out of range", () => {
    expect(only("\x1b[38;5;300mx").fg).toBeUndefined();
    expect(only("\x1b[38;2;1;2mx").fg).toBeUndefined();
    expect(only("\x1b[38;2;1;2;999mx").fg).toBeUndefined();
  });

  it("keeps reading the parameters that follow an extended color", () => {
    const run = only("\x1b[38;2;1;2;3;1;4mx");
    expect(run.fg).toEqual(rgb(1, 2, 3));
    expect(run.bold).toBe(true);
    expect(run.underline).toBe(true);
  });

  it("reads bold, dim, italic, underline, strike and reverse and turns each off again", () => {
    expect(only("\x1b[1;2;3;4;7;9mx")).toMatchObject({
      bold: true,
      dim: true,
      italic: true,
      underline: true,
      reverse: true,
      strike: true,
    });
    expect(only("\x1b[1;2;3;4;7;9;22;23;24;27;29mx")).toMatchObject({
      bold: false,
      dim: false,
      italic: false,
      underline: false,
      reverse: false,
      strike: false,
    });
  });

  it("turns off bold and dim together with 22", () => {
    expect(only("\x1b[1;2;22mx")).toMatchObject({ bold: false, dim: false });
  });

  it("reads the colon form of underline", () => {
    expect(only("\x1b[4:3mx").underline).toBe(true);
    expect(only("\x1b[4;4:0mx").underline).toBe(false);
  });

  it("returns to the default colors with 39 and 49 and clears everything with 0 or an empty list", () => {
    const run = only("\x1b[31;42m\x1b[39;49mx");
    expect(run.fg).toBeUndefined();
    expect(run.bg).toBeUndefined();
    expect(only("\x1b[1;31;7m\x1b[0mx")).toMatchObject({ bold: false, reverse: false });
    expect(only("\x1b[1;31m\x1b[mx").fg).toBeUndefined();
  });

  it("splits runs where the style changes and joins neighbors of one style", () => {
    const runs = parseAnsiRuns("a\x1b[31mb\x1b[1mc\x1b[22m\x1b[0m\x1b[31md");
    expect(runs.map((r) => r.text)).toEqual(["a", "b", "c", "d"]);
    expect(runs[1]!.fg).toEqual(palette(1));
    expect(runs[2]).toMatchObject({ bold: true, fg: palette(1) });
    expect(runs[3]).toMatchObject({ bold: false, fg: palette(1) });
    expect(parseAnsiRuns("\x1b[31ma\x1b[31mb")).toHaveLength(1);
  });

  it("ends every attribute and the hyperlink at the end of a line", () => {
    const runs = parseAnsiRuns("\x1b[1;31m\x1b]8;;https://a.test\x07ab\ncd");
    expect(runs.map((r) => r.text)).toEqual(["ab", "\ncd"]);
    expect(runs[0]).toMatchObject({ bold: true, href: "https://a.test" });
    expect(runs[1]!.bold).toBe(false);
    expect(runs[1]!.fg).toBeUndefined();
    expect(runs[1]!.href).toBeUndefined();
  });

  it("reads an OSC 8 hyperlink closed by ST or BEL and its end", () => {
    const runs = parseAnsiRuns(
      "a\x1b]8;;https://one.test\x1b\\b\x1b]8;;\x1b\\c\x1b]8;id=7;https://two.test\x07d\x1b]8;;\x07",
    );
    expect(runs.map((r) => [r.text, r.href])).toEqual([
      ["a", undefined],
      ["b", "https://one.test"],
      ["c", undefined],
      ["d", "https://two.test"],
    ]);
  });

  it("keeps the link across a style change inside it", () => {
    const runs = parseAnsiRuns("\x1b]8;;https://a.test\x07x\x1b[31my\x1b]8;;\x07z");
    expect(runs.map((r) => [r.text, r.href])).toEqual([
      ["x", "https://a.test"],
      ["y", "https://a.test"],
      ["z", undefined],
    ]);
  });

  it("does not take another OSC for a hyperlink", () => {
    const runs = parseAnsiRuns("\x1b]8;;https://a.test\x07a\x1b]0;title\x07b\x1b]8;;\x07");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ text: "ab", href: "https://a.test" });
  });

  it("leaves an unterminated sequence as text, as stripAnsiControl does", () => {
    const text = "a\x1b]0;title";
    expect(
      parseAnsiRuns(text)
        .map((r) => r.text)
        .join(""),
    ).toBe(stripAnsiControl(text));
  });

  it("keeps the text of every run equal to the text stripAnsiControl returns", () => {
    const samples = [
      "> typed" + CURSOR_MARKER + "\x1b[7m \x1b[27m    ",
      "\x1b[1m\x1b[7mx\x1b[0m\ny\x1b[7mz",
      "\x1b[38;5;7mred\x1b[0m \x1b[?25h end",
      "\x1b]8;;https://a.test\x1b\\link\x1b]8;;\x1b\\ \x1b[38:2::1:2:3mrgb",
      "\x1bPdcs\x1b\\a\x1b_apc\x07b\x1b[2Kc",
      "",
    ];
    for (const sample of samples) {
      expect(
        parseAnsiRuns(sample)
          .map((r) => r.text)
          .join(""),
      ).toBe(stripAnsiControl(sample));
    }
  });
});
