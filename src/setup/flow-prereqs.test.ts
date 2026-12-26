import { describe, expect, it, vi } from "vitest";
import { runSetup, type SetupHost, type SetupStages, type SetupUi } from "./flow.ts";
import type { GuardLevel } from "./presets.ts";
import { UV_TASKFLOW_WARNING, type ToolCheck } from "./prereqs.ts";
import { WEB_SEARCH_URL } from "./web-search.ts";

function setup(options: {
  guard?: GuardLevel;
  convenience?: boolean;
  user?: Record<string, unknown>;
}) {
  const confirmed: string[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const pickGuard = vi.fn(async () => options.guard);
  const ui: SetupUi = {
    pickGuard,
    pickConvenience: async () => options.convenience,
    confirm: async (detail) => {
      confirmed.push(detail);
      return true;
    },
    info: (message) => infos.push(message),
    error: (message) => errors.push(message),
  };
  const host: SetupHost = {
    read: (key) => ({
      userValue: options.user?.[key],
      defaultValue: false,
      overrideValues: [],
    }),
    write: async () => {},
    reload: async () => {},
  };
  return { ui, host, confirmed, infos, errors, pickGuard };
}

const MISSING_UV: ToolCheck[] = [{ id: "uv", label: "uv", found: undefined }];
const ALL_FOUND: ToolCheck[] = [{ id: "uv", label: "uv", found: "/bin/uv" }];

function prereqs(
  checks: ToolCheck[],
  action: "again" | "continue" | "dismiss" = "continue",
): NonNullable<SetupStages["prereqs"]> {
  return {
    platform: "linux",
    check: () => checks,
    ui: { pickAction: async () => (action === "dismiss" ? undefined : action) },
  };
}

describe("runSetup with the prerequisite check", () => {
  it("stops before anything else when the check is dismissed", async () => {
    const s = setup({ guard: "recommended", convenience: true });
    expect(await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV, "dismiss") })).toBe(
      "cancelled",
    );
    expect(s.pickGuard).not.toHaveBeenCalled();
  });

  it("warns on the confirmation when taskflow is turned on without uv", async () => {
    const s = setup({ guard: "recommended", convenience: true });
    await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV) });
    expect(s.confirmed[0]).toContain(UV_TASKFLOW_WARNING);
  });

  it("does not warn when uv is present", async () => {
    const s = setup({ guard: "recommended", convenience: true });
    await runSetup(s.ui, s.host, { prereqs: prereqs(ALL_FOUND) });
    expect(s.confirmed[0]).not.toContain(UV_TASKFLOW_WARNING);
  });

  it("does not warn when taskflow is not turned on", async () => {
    const s = setup({ guard: "recommended", convenience: false });
    await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV) });
    expect(s.confirmed[0]).not.toContain(UV_TASKFLOW_WARNING);
  });

  it("does not warn at the pi level, which turns taskflow off", async () => {
    const s = setup({ guard: "pi", user: { "taskflow.enabled": true } });
    await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV) });
    expect(s.confirmed[0]).not.toContain(UV_TASKFLOW_WARNING);
  });

  it("puts the warning in the message when the settings already match", async () => {
    const targets = await import("./presets.ts");
    const user = Object.fromEntries(
      targets.settingsFor({ guard: "recommended", convenience: true }).map((t) => [t.key, t.value]),
    );
    const s = setup({ guard: "recommended", convenience: true, user });
    await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV) });
    expect(
      s.infos.some((m) => m.includes("already match") && m.includes(UV_TASKFLOW_WARNING)),
    ).toBe(true);
  });
});

describe("runSetup with the web search introduction", () => {
  function webSearch(open = vi.fn(async () => {}), choose = true) {
    const show = vi.fn(async () => choose);
    return { stage: { ui: { show }, deps: { open } }, show, open };
  }

  it("shows it last, also when nothing changed", async () => {
    const s = setup({ guard: "pi" });
    const w = webSearch();
    expect(await runSetup(s.ui, s.host, { webSearch: w.stage })).toBe("nothing");
    expect(w.show).toHaveBeenCalledTimes(1);
    expect(w.open).toHaveBeenCalledWith(WEB_SEARCH_URL);
  });

  it("does not show it when the setup was cancelled", async () => {
    const s = setup({});
    const w = webSearch();
    expect(await runSetup(s.ui, s.host, { webSearch: w.stage })).toBe("cancelled");
    expect(w.show).not.toHaveBeenCalled();
  });

  it("does not show it when the prerequisite check was dismissed", async () => {
    const s = setup({ guard: "pi" });
    const w = webSearch();
    await runSetup(s.ui, s.host, { prereqs: prereqs(MISSING_UV, "dismiss"), webSearch: w.stage });
    expect(w.show).not.toHaveBeenCalled();
  });

  it("reports a failure to show it and keeps the result of the setup", async () => {
    const s = setup({ guard: "recommended", convenience: false });
    const stage = {
      ui: {
        show: async (): Promise<boolean> => {
          throw new Error("no window");
        },
      },
      deps: { open: async () => {} },
    };
    expect(await runSetup(s.ui, s.host, { webSearch: stage })).toBe("applied");
    expect(s.errors.some((m) => m.includes("no window"))).toBe(true);
  });
});
