import { describe, expect, it } from "vitest";
import {
  BLOCKED_KINDS_BY_URGENCY,
  BLOCKED_WAIT_PHRASE,
  isBlockedStatus,
  mostUrgentBlockedKind,
  SESSION_STATUS_DOT,
  sessionStatusOf,
  toBlockedKind,
  type BlockedKind,
  type SessionStatus,
  type SessionStatusInputs,
} from "./session-status.ts";

const FACTS = ["blocked", "busy", "resumeScheduled", "errored"] as const;

function inputsOf(mask: number): SessionStatusInputs {
  return {
    blocked: (mask & 1) !== 0 ? "question" : undefined,
    busy: (mask & 2) !== 0,
    resumeScheduled: (mask & 4) !== 0,
    errored: (mask & 8) !== 0,
  };
}

function expectedOf(i: SessionStatusInputs): SessionStatus | undefined {
  if (i.blocked) return i.blocked;
  if (i.busy) return "running";
  if (i.resumeScheduled) return "waiting";
  if (i.errored) return "error";
  return undefined;
}

const ALL_16 = Array.from({ length: 16 }, (_, mask) => {
  const inputs = inputsOf(mask);
  const set = FACTS.filter((fact) => inputs[fact] !== undefined && inputs[fact] !== false);
  return { name: set.length === 0 ? "no fact" : set.join("+"), inputs };
});

describe("sessionStatusOf", () => {
  it("covers 16 distinct combinations of the four facts", () => {
    expect(new Set(ALL_16.map((c) => c.name)).size).toBe(16);
  });

  it.each(ALL_16)("gives one status for $name", ({ inputs }) => {
    expect(sessionStatusOf(inputs)).toBe(expectedOf(inputs));
  });

  it("gives none only when no fact holds", () => {
    const none = ALL_16.filter((c) => sessionStatusOf(c.inputs) === undefined);
    expect(none.map((c) => c.name)).toEqual(["no fact"]);
  });

  it.each([
    ["permission", { blocked: "permission", busy: true, resumeScheduled: true, errored: true }],
    ["question", { blocked: "question", busy: true, resumeScheduled: true, errored: true }],
    ["auth", { blocked: "auth", busy: true, resumeScheduled: true, errored: true }],
    ["running", { blocked: undefined, busy: true, resumeScheduled: true, errored: true }],
    ["waiting", { blocked: undefined, busy: false, resumeScheduled: true, errored: true }],
    ["error", { blocked: undefined, busy: false, resumeScheduled: false, errored: true }],
  ] as const)("ranks %s above every status after it", (status, inputs) => {
    expect(sessionStatusOf(inputs)).toBe(status);
  });

  it.each(BLOCKED_KINDS_BY_URGENCY)(
    "gives a session that waits in %s that status itself",
    (kind) => {
      expect(
        sessionStatusOf({ blocked: kind, busy: false, resumeScheduled: false, errored: false }),
      ).toBe(kind);
    },
  );

  it("returns a red only while nothing runs and no resume is scheduled", () => {
    const withError = ALL_16.filter((c) => c.inputs.errored);
    const red = withError.filter((c) => sessionStatusOf(c.inputs) === "error");
    expect(red.map((c) => c.name)).toEqual(["errored"]);
  });

  it("returns a gray only while nothing runs and no question waits", () => {
    const withWait = ALL_16.filter((c) => c.inputs.resumeScheduled);
    const gray = withWait.filter((c) => sessionStatusOf(c.inputs) === "waiting");
    expect(gray.map((c) => c.name).sort()).toEqual(["resumeScheduled", "resumeScheduled+errored"]);
  });
});

describe("the blocked kinds", () => {
  it("are the three of pi, most urgent first: permission, auth, question", () => {
    expect([...BLOCKED_KINDS_BY_URGENCY]).toEqual(["permission", "auth", "question"]);
  });

  it.each(["permission", "question", "auth"] as const)("toBlockedKind keeps %s", (kind) => {
    expect(toBlockedKind(kind)).toBe(kind);
  });

  it.each([undefined, null, "", "Permission", "running", "error", 1, {}])(
    "toBlockedKind refuses %j",
    (value) => {
      expect(toBlockedKind(value)).toBeUndefined();
    },
  );

  it.each([
    [[], undefined],
    [["question"], "question"],
    [["question", "auth"], "auth"],
    [["auth", "question"], "auth"],
    [["question", "permission"], "permission"],
    [["auth", "permission", "question"], "permission"],
    [["auth", "permission"], "permission"],
  ] as Array<[BlockedKind[], BlockedKind | undefined]>)(
    "mostUrgentBlockedKind of %j is %s",
    (kinds, expected) => {
      expect(mostUrgentBlockedKind(kinds)).toBe(expected);
    },
  );

  it("are the statuses isBlockedStatus accepts, and no other", () => {
    const all: Array<SessionStatus | undefined> = [
      "permission",
      "question",
      "auth",
      "running",
      "waiting",
      "error",
      undefined,
    ];
    expect(all.filter((s) => isBlockedStatus(s))).toEqual(["permission", "question", "auth"]);
  });
});

describe("SESSION_STATUS_DOT", () => {
  const STATUSES = ["permission", "question", "auth", "running", "waiting", "error"] as const;

  it("has an entry for each status and no other", () => {
    expect(Object.keys(SESSION_STATUS_DOT).sort()).toEqual([...STATUSES].sort());
  });

  it.each(STATUSES)("gives %s a value color, not a theme variable", (status) => {
    expect(SESSION_STATUS_DOT[status].color).toMatch(/^oklch\([\d. ]+\)$/);
    expect(SESSION_STATUS_DOT[status].color).not.toContain("var(");
  });

  it("gives each status its own label, and the three blocked kinds one color", () => {
    const colors = STATUSES.map((s) => SESSION_STATUS_DOT[s].color);
    const labels = STATUSES.map((s) => SESSION_STATUS_DOT[s].label);
    expect(new Set(labels).size).toBe(6);
    expect(new Set(colors).size).toBe(4);
    expect(SESSION_STATUS_DOT.permission.color).toBe(SESSION_STATUS_DOT.question.color);
    expect(SESSION_STATUS_DOT.auth.color).toBe(SESSION_STATUS_DOT.question.color);
  });

  it("words the label of each blocked kind from the phrase the sentences use", () => {
    for (const kind of BLOCKED_KINDS_BY_URGENCY) {
      expect(SESSION_STATUS_DOT[kind].label).toBe(`Waiting ${BLOCKED_WAIT_PHRASE[kind]}`);
    }
  });

  it("names each state in English", () => {
    expect(STATUSES.map((s) => SESSION_STATUS_DOT[s].label)).toEqual([
      "Waiting for your permission",
      "Waiting for your answer",
      "Waiting for authentication",
      "Running",
      "Waiting to resume automatically",
      "Stopped with an error",
    ]);
  });
});
