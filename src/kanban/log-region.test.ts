import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { firstLogBeginEnd, hasUnbalancedLogMarkers, logRegionBodies } from "./log-region.ts";

interface RegionCase {
  name: string;
  text: string;
  bodies: string[];
  sole: boolean;
}

const cases = JSON.parse(
  readFileSync(new URL("./fixtures/log-region-cases.json", import.meta.url), "utf-8"),
) as RegionCase[];

const ENTRY = "- 2026-12-11T10:00:00+09:00 [s:aaaaaaaaaaaa]: entry";

describe("logRegionBodies — the cases taskflow's log_region.py is checked against", () => {
  it("has the 15 shared cases", () => {
    expect(cases).toHaveLength(15);
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(logRegionBodies(c.text)).toEqual(c.bodies);
  });
});

describe("logRegionBodies — line breaks other than LF do not end a marker line", () => {
  it("does not treat a marker followed by U+2028 as a marker", () => {
    const text = `<!-- @log:begin -->\u2028\n${ENTRY}\n<!-- @log:end -->\n`;
    expect(logRegionBodies(text)).toEqual([]);
  });

  it("does not treat a marker followed by U+2029 as a marker", () => {
    const text = `<!-- @log:begin -->\n${ENTRY}\n<!-- @log:end -->\u2029\n`;
    expect(logRegionBodies(text)).toEqual([]);
  });

  it("does not treat a marker followed by a bare CR as a marker", () => {
    const text = `<!-- @log:begin -->\r${ENTRY}\r<!-- @log:end -->\r`;
    expect(logRegionBodies(text)).toEqual([]);
  });

  it("does not treat a marker preceded by U+2028 as a marker", () => {
    const text = `\u2028<!-- @log:begin -->\n${ENTRY}\n<!-- @log:end -->\n`;
    expect(logRegionBodies(text)).toEqual([]);
  });
});

describe("hasUnbalancedLogMarkers", () => {
  const unbalanced = ["begin marker without an end marker"];

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(hasUnbalancedLogMarkers(c.text)).toBe(unbalanced.includes(c.name));
  });

  it("ignores an end marker that is only quoted inline", () => {
    const text = `<!-- @log:begin -->\n${ENTRY} said \`<!-- @log:end -->\` inline\n`;
    expect(hasUnbalancedLogMarkers(text)).toBe(true);
  });
});

describe("firstLogBeginEnd", () => {
  it("is null without a begin marker line", () => {
    expect(firstLogBeginEnd("# t\n\nno marker\n")).toBeNull();
    expect(firstLogBeginEnd("a `<!-- @log:begin -->` quote\n")).toBeNull();
  });

  it("is the offset just after the first begin marker line", () => {
    const text = `# t\n<!-- @log:begin -->\n${ENTRY}\n<!-- @log:begin -->\n`;
    const at = firstLogBeginEnd(text);
    expect(text.slice(0, at!)).toBe("# t\n<!-- @log:begin -->");
  });
});
