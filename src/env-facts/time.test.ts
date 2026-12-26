import { describe, expect, it, vi } from "vitest";
import { nowIsoOffset } from "./time.ts";

describe("nowIsoOffset", () => {
  it("renders an offset-aware ISO8601 at second precision, not the UTC Z form", () => {
    const out = nowIsoOffset(new Date(2026, 0, 2, 3, 4, 5));
    expect(out).toMatch(/^2026-01-02T03:04:05[+-]\d{2}:\d{2}$/);
    expect(out).not.toMatch(/Z/);
  });

  it("renders a negative UTC offset", () => {
    const d = new Date("2026-08-07T12:00:00Z");
    const spy = vi.spyOn(d, "getTimezoneOffset").mockReturnValue(300);
    try {
      expect(nowIsoOffset(d)).toMatch(/-05:00$/);
    } finally {
      spy.mockRestore();
    }
  });

  it("renders a positive offset with minutes", () => {
    const d = new Date("2026-08-07T12:00:00Z");
    const spy = vi.spyOn(d, "getTimezoneOffset").mockReturnValue(-330);
    try {
      expect(nowIsoOffset(d)).toMatch(/\+05:30$/);
    } finally {
      spy.mockRestore();
    }
  });

  it("defaults to the current time", () => {
    expect(nowIsoOffset()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });
});
