import { describe, expect, it } from "vitest";
import {
  memberMayUse,
  parseMemberWorkspaces,
  reauthMsOf,
  USER_ID_PATTERN,
  WORKSPACE_ID_PATTERN,
} from "./restricted.ts";

const A = "0123456789abcdefabcd";
const B = "abcdefabcd0123456789";

describe("parseMemberWorkspaces", () => {
  it.each([
    ["*", "*"],
    [A, [A]],
    [`${A} ${B}`, [A, B]],
    [`${A}\t ${B}`, [A, B]],
    [` ${A} `, [A]],
  ])("reads %j", (value, expected) => {
    expect(parseMemberWorkspaces(value)).toEqual(expected);
  });

  it.each([
    "",
    " ",
    "**",
    `* ${A}`,
    `${A} *`,
    A.toUpperCase(),
    `${A},${B}`,
    A.slice(1),
    `${A}0`,
    "all",
  ])("refuses %j without mending it", (value) => {
    expect(parseMemberWorkspaces(value)).toBeUndefined();
  });
});

describe("memberMayUse", () => {
  it("lets a star use any workspace and a list only its own", () => {
    expect(memberMayUse("*", A)).toBe(true);
    expect(memberMayUse([A], A)).toBe(true);
    expect(memberMayUse([B], A)).toBe(false);
    expect(memberMayUse([], A)).toBe(false);
  });
});

describe("the forms of the front's values", () => {
  it.each(["a", "alice@example.com", "A.b_c+d-e", "x".repeat(128)])(
    "takes the member id %j",
    (id) => {
      expect(USER_ID_PATTERN.test(id)).toBe(true);
    },
  );

  it.each(["", "x".repeat(129), "a b", "a/b", "a:b", "al\u00efce", "a\nb", "a,b"])(
    "refuses the member id %j",
    (id) => {
      expect(USER_ID_PATTERN.test(id)).toBe(false);
    },
  );

  it("takes 20 lowercase letters and digits as a workspace id", () => {
    expect(WORKSPACE_ID_PATTERN.test(A)).toBe(true);
    expect(WORKSPACE_ID_PATTERN.test(A.toUpperCase())).toBe(false);
  });
});

describe("reauthMsOf", () => {
  it.each([
    [900, 900_000],
    [60, 60_000],
    [61.9, 61_000],
    [10, 60_000],
    [0, 60_000],
    [-5, 60_000],
    [Number.NaN, 900_000],
    [Number.POSITIVE_INFINITY, 900_000],
    ["900", 900_000],
    [undefined, 900_000],
  ])("reads %j seconds as %j ms", (seconds, ms) => {
    expect(reauthMsOf(seconds)).toBe(ms);
  });
});
