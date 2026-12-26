import { describe, expect, it } from "vitest";
import { buildRestoreNotice } from "./checkpoint-restore-notice.ts";

const CLEAN = { step: "git clean -fd", consequence: "untracked files may remain" };
const RESET = { step: "git reset", consequence: "restored changes may remain staged in the index" };

describe("buildRestoreNotice", () => {
  it("returns the exact legacy success text as info when no step failed", () => {
    const notice = buildRestoreNotice(3, []);
    expect(notice.level).toBe("info");
    expect(
      notice.message,
      "the success toast is user-visible wording that must stay byte-identical; changing it is a product decision, not a test fix",
    ).toBe("Checkpoint restored: 3 file(s) changed");
  });

  it("warns with the clean-specific consequence when git clean failed", () => {
    const notice = buildRestoreNotice(2, [CLEAN]);
    expect(notice.level).toBe("warning");
    expect(notice.message).toContain("Checkpoint restored: 2 file(s) changed");
    expect(notice.message).toContain("git clean -fd");
    expect(notice.message).toContain("untracked files may remain");
    expect(notice.message).not.toContain("staged in the index");
  });

  it("warns with the reset-specific consequence when git reset failed (m2: not 'untracked')", () => {
    const notice = buildRestoreNotice(1, [RESET]);
    expect(notice.level).toBe("warning");
    expect(notice.message).toContain("git reset");
    expect(notice.message).toContain("restored changes may remain staged in the index");
    expect(notice.message).not.toContain("untracked");
  });

  it("gives no number when the changed paths were not counted, and still reports a failed step", () => {
    const plain = buildRestoreNotice(undefined, []);
    expect(plain.level).toBe("info");
    expect(plain.message).toMatch(/^Checkpoint restored/);
    expect(plain.message).not.toMatch(/\d+ file/);
    expect(plain.message).not.toContain("undefined");
    const failed = buildRestoreNotice(undefined, [CLEAN]);
    expect(failed.level).toBe("warning");
    expect(failed.message).toContain("git clean -fd");
    expect(failed.message).not.toMatch(/\d+ file/);
  });

  it("joins multiple failed steps with their own consequences", () => {
    const notice = buildRestoreNotice(0, [CLEAN, RESET]);
    expect(notice.level).toBe("warning");
    expect(notice.message).toContain("git clean -fd and git reset");
    expect(notice.message).toContain(
      "untracked files may remain; restored changes may remain staged in the index",
    );
  });
});
