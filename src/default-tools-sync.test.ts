import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TOOL_NAMES,
  type DefaultToolsSession,
  applyAddedDefaultTools,
  applyAddedDefaultToolsToAll,
  applyRestoreDefaultTools,
  namesMentionedByRecord,
  recordDefaultToolsBaseline,
  resolveDefaultTools,
  transferDefaultToolsBaseline,
} from "./default-tools-sync.ts";

const REGISTERED = ["read", "bash", "edit", "write", "grep", "find", "ls", "tool_search"];

interface FakeState {
  defaultTools: string[] | undefined;
  active: string[];
  branch: unknown[];
  setCalls: string[][];
  failOnSet?: Error;
  failOnResolve?: Error;
}

function fake(init: Partial<FakeState> = {}, registered: string[] = REGISTERED) {
  const state: FakeState = {
    defaultTools: undefined,
    active: ["read", "bash", "edit", "write"],
    branch: [],
    setCalls: [],
    ...init,
  };
  const session: DefaultToolsSession = {
    settingsManager: {
      getDefaultTools: () => {
        if (state.failOnResolve) throw state.failOnResolve;
        return state.defaultTools;
      },
    },
    sessionManager: { getBranch: () => state.branch },
    getActiveToolNames: () => [...state.active],
    getAllTools: () => registered.map((name) => ({ name })),
    setActiveToolsByName: (names) => {
      if (state.failOnSet) throw state.failOnSet;
      state.setCalls.push([...names]);
      state.active = names.filter((name) => registered.includes(name));
    },
  };
  return { session, state };
}

function system(added: string[] = [], removed: string[] = []) {
  return {
    type: "message",
    message: {
      role: "system",
      content: "",
      toolsAdded: added.map((name) => ({ name })),
      toolsRemoved: removed.map((name) => ({ name })),
    },
  };
}

const user = { type: "message", message: { role: "user", content: "hi" } };

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

describe("resolveDefaultTools", () => {
  it("is pi's built-in default when no settings layer sets defaultTools", () => {
    const { session } = fake({ defaultTools: undefined });
    expect(resolveDefaultTools(session)).toEqual(["read", "bash", "edit", "write"]);
    expect(resolveDefaultTools(session)).toEqual([...DEFAULT_TOOL_NAMES]);
  });

  it("returns a copy, so a caller cannot change the built-in default", () => {
    const { session } = fake({ defaultTools: undefined });
    resolveDefaultTools(session).push("grep");
    expect(resolveDefaultTools(session)).toEqual(["read", "bash", "edit", "write"]);
  });

  it("is the resolved list as is, including an empty one", () => {
    expect(resolveDefaultTools(fake({ defaultTools: ["read", "grep"] }).session)).toEqual([
      "read",
      "grep",
    ]);
    expect(resolveDefaultTools(fake({ defaultTools: [] }).session)).toEqual([]);
  });
});

describe("applyAddedDefaultTools", () => {
  it("activates only the names defaultTools added since the baseline", () => {
    const { session, state } = fake({ defaultTools: ["read", "bash", "edit", "write"] });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "bash", "edit", "write", "grep", "find"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep", "find"]);
    expect(state.active).toEqual(["read", "bash", "edit", "write", "grep", "find"]);
  });

  it("keeps the tools the session has active and adds to them", () => {
    const { session, state } = fake({
      defaultTools: ["read"],
      active: ["read", "ls", "tool_search"],
    });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "grep"];
    applyAddedDefaultTools(session);
    expect(state.setCalls).toEqual([["read", "ls", "tool_search", "grep"]]);
  });

  it("does not deactivate a name removed from defaultTools", () => {
    const { session, state } = fake({ defaultTools: ["read", "bash", "edit", "write", "grep"] });
    state.active = ["read", "bash", "edit", "write", "grep"];
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "bash"];
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.active).toEqual(["read", "bash", "edit", "write", "grep"]);
    expect(state.setCalls).toEqual([]);
  });

  it("moves the baseline to the new value, so a second call adds nothing", () => {
    const { session, state } = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "grep"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toHaveLength(1);
  });

  it("activates a name again that was removed and added back", () => {
    const { session, state } = fake({ defaultTools: ["read", "grep"] });
    state.active = ["read", "grep"];
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read"];
    applyAddedDefaultTools(session);
    state.active = ["read"];
    state.defaultTools = ["read", "grep"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
    expect(state.active).toEqual(["read", "grep"]);
  });

  it("does not call setActiveToolsByName for a name that is already active", () => {
    const { session, state } = fake({ defaultTools: ["read"], active: ["read", "grep"] });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "grep"];
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
  });

  it("reports only the names that became active, not the names it asked for", () => {
    const { session, state } = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "codemode", "grep"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
    expect(state.setCalls).toEqual([["read", "bash", "edit", "write", "grep"]]);
  });

  it("retries a default tool that was not registered when added", () => {
    const registered = ["read"];
    const { session, state } = fake({ defaultTools: ["read"], active: ["read"] }, registered);
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "tool_search"];
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
    registered.push("tool_search");
    expect(applyAddedDefaultTools(session)).toEqual(["tool_search"]);
  });

  it("retries an unregistered default tool present at baseline recording", () => {
    const registered = ["read"];
    const { session } = fake(
      { defaultTools: ["read", "tool_search"], active: ["read"] },
      registered,
    );
    recordDefaultToolsBaseline(session);
    registered.push("tool_search");
    expect(applyAddedDefaultTools(session)).toEqual(["tool_search"]);
  });

  it("only records a baseline for a session that has none", () => {
    const { session, state } = fake({ defaultTools: ["read", "grep"] });
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
    state.defaultTools = ["read", "grep", "find"];
    expect(applyAddedDefaultTools(session)).toEqual(["find"]);
  });

  it("treats an unset defaultTools as the built-in default on both sides", () => {
    const { session, state } = fake({ defaultTools: undefined });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["grep"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
    state.active = ["read", "bash", "edit", "write"];
    state.defaultTools = undefined;
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.active).toEqual(["read", "bash", "edit", "write"]);
  });

  it("does not add the built-in default back when a session removed one of them", () => {
    const { session, state } = fake({ defaultTools: undefined, active: ["bash", "edit", "write"] });
    recordDefaultToolsBaseline(session);
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(state.active).toEqual(["bash", "edit", "write"]);
  });

  it("keeps the baseline when the session throws, so the next call tries the same names", () => {
    const { session, state } = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "grep"];
    state.failOnSet = new Error("closing");
    expect(applyAddedDefaultTools(session)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    state.failOnSet = undefined;
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
  });

  it("gives each session its own baseline", () => {
    const first = fake({ defaultTools: ["read"] });
    const second = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(first.session);
    recordDefaultToolsBaseline(second.session);
    first.state.defaultTools = ["read", "grep"];
    expect(applyAddedDefaultTools(first.session)).toEqual(["grep"]);
    expect(applyAddedDefaultTools(second.session)).toEqual([]);
  });
});

describe("transferDefaultToolsBaseline", () => {
  it("makes a replacement session continue from the baseline of the session it replaces", () => {
    const old = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(old.session);
    const replacement = fake({ defaultTools: ["read", "grep"] });
    recordDefaultToolsBaseline(replacement.session);
    transferDefaultToolsBaseline(old.session, replacement.session);
    expect(applyAddedDefaultTools(replacement.session)).toEqual(["grep"]);
  });

  it("leaves the replacement's own baseline when the old session has none", () => {
    const old = fake({ defaultTools: ["read"] });
    const replacement = fake({ defaultTools: ["read", "grep"] });
    recordDefaultToolsBaseline(replacement.session);
    transferDefaultToolsBaseline(old.session, replacement.session);
    expect(applyAddedDefaultTools(replacement.session)).toEqual([]);
  });
});

describe("applyAddedDefaultToolsToAll", () => {
  it("returns the union of the names that became active", () => {
    const a = fake({ defaultTools: ["read"] });
    const b = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(a.session);
    recordDefaultToolsBaseline(b.session);
    a.state.defaultTools = ["read", "grep", "find"];
    b.state.defaultTools = ["read", "find", "ls"];
    expect(applyAddedDefaultToolsToAll([a.session, b.session]).sort()).toEqual([
      "find",
      "grep",
      "ls",
    ]);
  });

  it("continues with the other sessions when one throws, and logs it", () => {
    const broken = fake({ defaultTools: ["read"] });
    const healthy = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(broken.session);
    recordDefaultToolsBaseline(healthy.session);
    broken.state.defaultTools = ["read", "grep"];
    broken.state.failOnSet = new Error("closing");
    healthy.state.defaultTools = ["read", "find"];
    expect(applyAddedDefaultToolsToAll([broken.session, healthy.session])).toEqual(["find"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("closing");
  });

  it("skips a session whose defaultTools cannot be read", () => {
    const broken = fake({ defaultTools: ["read"] });
    const healthy = fake({ defaultTools: ["read"] });
    recordDefaultToolsBaseline(broken.session);
    recordDefaultToolsBaseline(healthy.session);
    broken.state.failOnResolve = new Error("unreadable");
    healthy.state.defaultTools = ["read", "find"];
    expect(applyAddedDefaultToolsToAll([broken.session, healthy.session])).toEqual(["find"]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("returns nothing for no sessions", () => {
    expect(applyAddedDefaultToolsToAll([])).toEqual([]);
  });
});

describe("namesMentionedByRecord", () => {
  it("is undefined when the branch has no system message", () => {
    expect(namesMentionedByRecord([])).toBeUndefined();
    expect(namesMentionedByRecord([user, { type: "custom" }])).toBeUndefined();
  });

  it("collects the added and the removed names of every system message", () => {
    const mentioned = namesMentionedByRecord([
      system(["read", "bash"]),
      user,
      system(["grep"], ["bash"]),
    ]);
    expect([...(mentioned ?? [])].sort()).toEqual(["bash", "grep", "read"]);
  });

  it("is an empty set for a system message that names no tool", () => {
    expect(namesMentionedByRecord([{ type: "message", message: { role: "system" } }])).toEqual(
      new Set(),
    );
  });
});

describe("applyRestoreDefaultTools", () => {
  it("activates the defaultTools names the record never mentioned", () => {
    const { session, state } = fake({
      defaultTools: ["read", "bash", "edit", "write", "grep", "find"],
      active: ["read", "bash", "edit", "write"],
      branch: [system(["read", "bash", "edit", "write"]), user],
    });
    expect(applyRestoreDefaultTools(session)).toEqual(["grep", "find"]);
    expect(state.active).toEqual(["read", "bash", "edit", "write", "grep", "find"]);
  });

  it("does not add a name the record removed", () => {
    const { session, state } = fake({
      defaultTools: ["read", "bash", "edit", "write", "grep"],
      active: ["read", "edit", "write"],
      branch: [system(["read", "bash", "edit", "write"]), system([], ["bash"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual(["grep"]);
    expect(state.active).toEqual(["read", "edit", "write", "grep"]);
  });

  it("does not add a name the record only removed and never added", () => {
    const { session, state } = fake({
      defaultTools: ["read", "bash"],
      active: ["read"],
      branch: [system(["read"]), system([], ["bash"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
  });

  it("does not add a removed name that defaultTools lists", () => {
    const { session, state } = fake({
      defaultTools: ["read", "bash", "edit", "write", "grep"],
      active: ["read", "bash", "write", "grep"],
      branch: [system(["read", "bash", "edit", "write", "grep"]), system([], ["edit"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual([]);
    expect(state.active).toEqual(["read", "bash", "write", "grep"]);
    expect(state.setCalls).toEqual([]);
  });

  it("does nothing for a session with no record", () => {
    const { session, state } = fake({
      defaultTools: ["read", "grep"],
      active: ["read"],
      branch: [user],
    });
    expect(applyRestoreDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
    expect(state.active).toEqual(["read"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("adds nothing when every name is mentioned or active", () => {
    const { session, state } = fake({
      defaultTools: ["read", "grep"],
      active: ["read", "grep"],
      branch: [system(["read"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual([]);
    expect(state.setCalls).toEqual([]);
  });

  it("uses the built-in default when defaultTools is unset", () => {
    const { session, state } = fake({
      defaultTools: undefined,
      active: ["read"],
      branch: [system(["read"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual(["bash", "edit", "write"]);
    expect(state.active).toEqual(["read", "bash", "edit", "write"]);
  });

  it("reports only the names that became active", () => {
    const { session } = fake({
      defaultTools: ["read", "codemode", "grep"],
      active: ["read"],
      branch: [system(["read"])],
    });
    expect(applyRestoreDefaultTools(session)).toEqual(["grep"]);
  });

  it("logs and returns nothing when the session throws", () => {
    const { session, state } = fake({
      defaultTools: ["read", "grep"],
      active: ["read"],
      branch: [system(["read"])],
    });
    state.failOnSet = new Error("closing");
    expect(applyRestoreDefaultTools(session)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("does not move the baseline", () => {
    const { session, state } = fake({
      defaultTools: ["read"],
      active: ["read"],
      branch: [system(["read"])],
    });
    recordDefaultToolsBaseline(session);
    state.defaultTools = ["read", "grep"];
    applyRestoreDefaultTools(session);
    state.active = ["read"];
    expect(applyAddedDefaultTools(session)).toEqual(["grep"]);
  });
});
