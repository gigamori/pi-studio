import { describe, expect, it } from "vitest";
import { parseProjectIndex } from "./project-index.ts";
import type { ProjectIndexRow } from "./project-index.ts";

const HEADER = "| Project | Description | Target |";
const SEP = "|---|---|---|";

function rows(...pairs: [string, string][]): ProjectIndexRow[] {
  return pairs.map(([name, description]) => ({ name, description }));
}

describe("parseProjectIndex — canonical case table (C01..C19)", () => {
  it("C01 header row is not a project", () => {
    expect(parseProjectIndex(HEADER)).toEqual([]);
  });

  it("C02 separator |---|---|---|", () => {
    expect(parseProjectIndex(SEP)).toEqual([]);
  });

  it("C03 separator with padding (session_init.py bootstrap header)", () => {
    expect(parseProjectIndex("|---------|-------------|--------|")).toEqual([]);
  });

  it("C04 separator with alignment colons", () => {
    expect(parseProjectIndex("|:---|---:|:---:|")).toEqual([]);
  });

  it("C05 plain row", () => {
    expect(parseProjectIndex("| alpha | an alpha project | alpha/ |")).toEqual(
      rows(["alpha", "an alpha project"]),
    );
  });

  it("C06 R2: description containing --- is kept", () => {
    expect(parseProjectIndex("| alpha | before --- after | alpha/ |")).toEqual(
      rows(["alpha", "before --- after"]),
    );
  });

  it("C07 R2: description that is only a dash run is kept", () => {
    expect(parseProjectIndex("| alpha | --- | alpha/ |")).toEqual(rows(["alpha", "---"]));
  });

  it("C08 R1: cell 0 that is entirely a link yields the label", () => {
    expect(parseProjectIndex("| [alpha](alpha/index.md) | d | t |")).toEqual(rows(["alpha", "d"]));
  });

  it("C09 R1: link label is stripped of surrounding space", () => {
    expect(parseProjectIndex("| [ alpha ](alpha/index.md) | d | t |")).toEqual(
      rows(["alpha", "d"]),
    );
  });

  it("C10 R1: a cell that merely contains a link is NOT unwrapped", () => {
    expect(parseProjectIndex("| see [alpha](alpha/index.md) | d | t |")).toEqual(
      rows(["see [alpha](alpha/index.md)", "d"]),
    );
  });

  it("C11 non-table lines are ignored", () => {
    expect(parseProjectIndex("# Projects\n\nsome prose\n")).toEqual([]);
  });

  it("C12 row with only one cell yields an empty description", () => {
    expect(parseProjectIndex("| alpha |")).toEqual(rows(["alpha", ""]));
  });

  it("C13 empty cell 0 is dropped", () => {
    expect(parseProjectIndex("|  | d | t |")).toEqual([]);
  });

  it("C14 rule 2: ||alpha| has an empty cell 0 and is dropped", () => {
    expect(parseProjectIndex("|| alpha | d |")).toEqual([]);
  });

  it("C15 missing trailing pipe still parses", () => {
    expect(parseProjectIndex("| alpha | d")).toEqual(rows(["alpha", "d"]));
  });

  it("C16 empty file", () => {
    expect(parseProjectIndex("")).toEqual([]);
  });

  it("C17 duplicate names are both returned (dedup is load_projects' job)", () => {
    const text = `${HEADER}\n${SEP}\n| alpha | first | t |\n| alpha | second | t |`;
    expect(parseProjectIndex(text)).toEqual(rows(["alpha", "first"], ["alpha", "second"]));
  });

  it("C18 a link in the Description column is NOT unwrapped", () => {
    expect(parseProjectIndex("| alpha | [d](d.md) | t |")).toEqual(rows(["alpha", "[d](d.md)"]));
  });

  it("C19 R4: the shape of the live _projects/index.md is unchanged", () => {
    const text = `# Projects\n\n${HEADER}\n${SEP}\n| alpha | a desc | alpha/ |\n| beta | b desc | beta/ |`;
    expect(parseProjectIndex(text)).toEqual(rows(["alpha", "a desc"], ["beta", "b desc"]));
  });
});

describe("parseProjectIndex — line boundaries match Python splitlines()", () => {
  const TWO_ROWS = "| alpha | d | t |SEP| beta | e | t |";
  const BOTH = rows(["alpha", "d"], ["beta", "e"]);

  for (const [label, sep] of [
    ["LF", "\n"],
    ["CRLF", "\r\n"],
    ["lone CR", "\r"],
    ["vertical tab", "\v"],
    ["form feed", "\f"],
    ["file separator", "\x1c"],
    ["group separator", "\x1d"],
    ["record separator", "\x1e"],
    ["NEL", "\x85"],
    ["line separator", "\u2028"],
    ["paragraph separator", "\u2029"],
  ] as [string, string][]) {
    it(`splits on ${label}`, () => {
      expect(parseProjectIndex(TWO_ROWS.replace("SEP", sep))).toEqual(BOTH);
    });
  }

  it("treats CRLF as one boundary, not two", () => {
    const parsed = parseProjectIndex(`| alpha | d |\r\n| beta | e |`);
    expect(parsed).toEqual(rows(["alpha", "d"], ["beta", "e"]));
    expect(JSON.stringify(parsed)).not.toContain("\\r");
  });

  it("does not split on a tab — the two rows stay one line", () => {
    expect(parseProjectIndex("| alpha | d |\t| beta | e |")).toEqual(rows(["alpha", "d"]));
  });
});
