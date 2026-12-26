import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { itemMatchesQuery } from "./item-match.ts";

const item = {
  label: "Fix the Parser",
  description: "2 hours ago",
  detail: "14 messages · Please fix the parser",
};

describe("itemMatchesQuery", () => {
  it("matches a part of the label, the description or the detail", () => {
    expect(itemMatchesQuery(item, "the parser")).toBe(true);
    expect(itemMatchesQuery(item, "hours")).toBe(true);
    expect(itemMatchesQuery(item, "14 messages")).toBe(true);
  });

  it("matches regardless of the case of the item text", () => {
    expect(itemMatchesQuery(item, "fix the parser")).toBe(true);
    expect(itemMatchesQuery({ ...item, searchText: "0190ABCD-ef12" }, "abcd-ef")).toBe(true);
  });

  it("does not match text found in none of the fields", () => {
    expect(itemMatchesQuery(item, "zzz")).toBe(false);
    expect(itemMatchesQuery({ ...item, searchText: "0190abcd" }, "zzz")).toBe(false);
  });

  it("matches a part of the searchText that is in none of the shown fields", () => {
    const withId = { ...item, searchText: "0190abcd-ef12-4567" };

    expect(itemMatchesQuery(withId, "abcd-ef12")).toBe(true);
    expect(itemMatchesQuery(item, "abcd-ef12")).toBe(false);
  });

  it("gives an item without searchText the same result as its three shown fields", () => {
    const bare = { label: "Only a label" };

    expect(itemMatchesQuery(bare, "label")).toBe(true);
    expect(itemMatchesQuery(bare, "other")).toBe(false);
    expect(itemMatchesQuery(item, "0190")).toBe(false);
    expect(itemMatchesQuery({ ...item, searchText: undefined }, "0190")).toBe(false);
    expect(itemMatchesQuery({ ...item, searchText: "" }, "0190")).toBe(false);
  });

  it("does not lower-case the query, as the picker does that before it asks", () => {
    expect(itemMatchesQuery({ ...item, searchText: "abcd" }, "abcd")).toBe(true);
    expect(itemMatchesQuery({ ...item, searchText: "abcd" }, "ABCD")).toBe(false);
  });
});

describe("item picker wiring in the WebView entry", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const entrySource = fs.readFileSync(path.join(here, "webview-entry.ts"), "utf-8");
  const start = entrySource.indexOf("function buildItemPicker()");
  const body = entrySource.slice(start, entrySource.indexOf("\nfunction ", start + 1));

  it("finds the builder of the item picker", () => {
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain('id: "sdk-item-picker"');
  });

  it("filters the item picker with the predicate that also reads searchText", () => {
    expect(body).toContain("matchText: itemMatchesQuery,");
    expect(entrySource).toContain('import { itemMatchesQuery } from "./item-match.ts";');
  });
});
