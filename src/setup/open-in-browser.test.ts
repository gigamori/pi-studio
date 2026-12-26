import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runSetup, type OpenInBrowserStage, type SetupHost, type SetupUi } from "./flow.ts";
import {
  ORIGINS_NOT_WRITTEN_NOTE,
  POWER_ENABLED_KEY,
  POWER_ORIGINS_KEY,
  POWER_REACH_NOTE,
  RESTRICTED_ORIGINS_KEY,
  SHARED_NOTE,
  chooseOpenInBrowser,
  describeState,
  looksLikeVpn,
  restrictedAuthNote,
  type NetworkAddress,
  type OpenInBrowserDeps,
  type OpenInBrowserResult,
  type OpenInBrowserUi,
  type OriginsPick,
  type OriginsRequest,
  type ProfileChoice,
} from "./open-in-browser.ts";
import type { SettingReader } from "./plan.ts";
import type { SettingValue } from "./presets.ts";

const AGENT_DIR = join("agent");
const HOME = join("home");
const VPN: NetworkAddress = { name: "tun0", address: "10.8.0.4" };
const WIFI: NetworkAddress = { name: "Wi-Fi", address: "192.168.1.20" };

const POWER_VPN = "https://10.8.0.4:8443";
const POWER_WIFI = "https://192.168.1.20:8443";
const POWER_LOCAL = "https://localhost:8443";
const RESTRICTED_VPN = "https://10.8.0.4:8444";
const RESTRICTED_LOCAL = "https://localhost:8444";

function reader(user: Record<string, unknown> = {}): SettingReader {
  const defaults: Record<string, unknown> = {
    [POWER_ENABLED_KEY]: false,
    [POWER_ORIGINS_KEY]: [],
    [RESTRICTED_ORIGINS_KEY]: [],
    "browserAccess.caddyDir": "",
  };
  return (key) => ({
    userValue: user[key],
    defaultValue: defaults[key] ?? false,
    overrideValues: [],
  });
}

function deps(
  options: { existing?: string[]; addresses?: NetworkAddress[] } = {},
): OpenInBrowserDeps {
  return {
    agentDir: AGENT_DIR,
    home: HOME,
    listAddresses: () => options.addresses ?? [VPN, WIFI],
    validateOrigin: (text) => (text.startsWith("http") ? undefined : "not an origin"),
    exists: (path) => (options.existing ?? []).includes(path),
  };
}

function pick(selected: string[], typeMore = false): OriginsPick {
  return { selected, typeMore };
}

interface Answers {
  profile?: ProfileChoice;
  power?: OriginsPick;
  restricted?: OriginsPick;
  text?: string;
}

type FakeUi = OpenInBrowserUi & {
  pickOrigins: ReturnType<
    typeof vi.fn<(request: OriginsRequest) => Promise<OriginsPick | undefined>>
  >;
  askOrigin: ReturnType<typeof vi.fn>;
};

function ui(answers: Answers): FakeUi {
  return {
    pickProfile: async () => answers.profile,
    pickOrigins: vi.fn(async (request: OriginsRequest) =>
      request.role === "power" ? answers.power : answers.restricted,
    ),
    askOrigin: vi.fn(async (initial: string) => answers.text ?? initial),
  };
}

function notesOf(result: OpenInBrowserResult): string {
  return result.status === "chosen" ? result.notes.join("\n") : "";
}

function targetKeys(result: OpenInBrowserResult): string[] {
  return result.status === "chosen" ? result.targets.map((target) => target.key) : [];
}

async function run(
  answers: Answers,
  user: Record<string, unknown> = {},
  options: Parameters<typeof deps>[0] = {},
): Promise<OpenInBrowserResult> {
  return chooseOpenInBrowser(ui(answers), deps(options), reader(user));
}

describe("chooseOpenInBrowser", () => {
  it("is cancelled when the profile question is dismissed", async () => {
    expect(await run({})).toEqual({ status: "cancelled" });
  });

  it("is skipped, with no further question, when the choice is to leave it", async () => {
    const asked = ui({ profile: "keep" });
    expect(await chooseOpenInBrowser(asked, deps(), reader())).toEqual({ status: "skipped" });
    expect(asked.pickOrigins).not.toHaveBeenCalled();
  });

  it("turns off only the profile's switch and asks nothing about the origins", async () => {
    const asked = ui({ profile: "off" });
    const result = await chooseOpenInBrowser(asked, deps(), reader());
    expect(result).toEqual({
      status: "chosen",
      targets: [{ key: POWER_ENABLED_KEY, value: false }],
      notes: [],
      remote: false,
    });
    expect(asked.pickOrigins).not.toHaveBeenCalled();
  });

  it("turns on and keeps the origins as they are when nothing is changed", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN], [RESTRICTED_ORIGINS_KEY]: [RESTRICTED_VPN] };
    const result = await run(
      { profile: "on", power: pick([POWER_VPN]), restricted: pick([RESTRICTED_VPN]) },
      user,
    );
    expect(result).toEqual({
      status: "chosen",
      targets: [{ key: POWER_ENABLED_KEY, value: true }],
      notes: [],
      remote: true,
    });
  });

  it("is skipped when only the origins are to change and none does", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN] };
    const result = await run(
      { profile: "origins", power: pick([POWER_VPN]), restricted: pick([]) },
      user,
    );
    expect(result).toEqual({ status: "skipped" });
  });

  it("suggests each adapter address and localhost with the port of the entry", async () => {
    const asked = ui({ profile: "on", power: pick([]), restricted: pick([]) });
    await chooseOpenInBrowser(asked, deps(), reader());
    expect(asked.pickOrigins).toHaveBeenNthCalledWith(1, {
      role: "power",
      current: [],
      suggestions: [
        { origin: POWER_VPN, adapter: VPN },
        { origin: POWER_WIFI, adapter: WIFI },
        { origin: POWER_LOCAL },
      ],
    });
    expect(asked.pickOrigins).toHaveBeenNthCalledWith(2, {
      role: "restricted",
      current: [],
      suggestions: [
        { origin: RESTRICTED_VPN, adapter: VPN },
        { origin: "https://192.168.1.20:8444", adapter: WIFI },
        { origin: RESTRICTED_LOCAL },
      ],
    });
  });

  it("leaves a listed origin out of the suggestions", async () => {
    const asked = ui({ profile: "origins", power: pick([POWER_LOCAL]), restricted: pick([]) });
    await chooseOpenInBrowser(asked, deps(), reader({ [POWER_ORIGINS_KEY]: [POWER_LOCAL] }));
    const request = asked.pickOrigins.mock.calls[0]?.[0];
    expect(request?.current).toEqual([POWER_LOCAL]);
    expect(request?.suggestions.map((s) => s.origin)).not.toContain(POWER_LOCAL);
  });

  it("puts a VPN address and localhost into one list at once", async () => {
    const result = await run({
      profile: "on",
      power: pick([POWER_VPN, POWER_LOCAL]),
      restricted: pick([]),
    });
    expect(result).toMatchObject({
      status: "chosen",
      targets: [
        { key: POWER_ENABLED_KEY, value: true },
        { key: POWER_ORIGINS_KEY, value: [POWER_VPN, POWER_LOCAL] },
      ],
      remote: true,
    });
    expect(notesOf(result)).toContain(POWER_REACH_NOTE);
    expect(notesOf(result)).toContain(SHARED_NOTE);
  });

  it("adds to the listed origins without dropping them", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN] };
    const result = await run(
      { profile: "origins", power: pick([POWER_VPN, POWER_LOCAL]), restricted: pick([]) },
      user,
    );
    expect(result).toMatchObject({
      targets: [{ key: POWER_ORIGINS_KEY, value: [POWER_VPN, POWER_LOCAL] }],
    });
  });

  it("removes an unselected origin and keeps the others", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN, POWER_LOCAL] };
    const result = await run(
      { profile: "origins", power: pick([POWER_LOCAL]), restricted: pick([]) },
      user,
    );
    expect(result).toMatchObject({
      status: "chosen",
      targets: [{ key: POWER_ORIGINS_KEY, value: [POWER_LOCAL] }],
      remote: true,
    });
    expect(notesOf(result)).not.toContain(POWER_REACH_NOTE);
    expect(notesOf(result)).toContain(SHARED_NOTE);
  });

  it("removes every origin when none is selected, and then offers no Caddy skill", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN] };
    const result = await run({ profile: "origins", power: pick([]), restricted: pick([]) }, user);
    expect(result).toMatchObject({
      targets: [{ key: POWER_ORIGINS_KEY, value: [] }],
      remote: false,
    });
  });

  it("sets the two lists separately", async () => {
    const user = { [RESTRICTED_ORIGINS_KEY]: [RESTRICTED_VPN] };
    const result = await run(
      {
        profile: "origins",
        power: pick([POWER_LOCAL]),
        restricted: pick([RESTRICTED_VPN, RESTRICTED_LOCAL]),
      },
      user,
    );
    expect(result).toMatchObject({
      targets: [
        { key: POWER_ORIGINS_KEY, value: [POWER_LOCAL] },
        { key: RESTRICTED_ORIGINS_KEY, value: [RESTRICTED_VPN, RESTRICTED_LOCAL] },
      ],
    });
  });

  it("writes only the list that changed", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN] };
    const result = await run(
      { profile: "origins", power: pick([POWER_VPN]), restricted: pick([RESTRICTED_LOCAL]) },
      user,
    );
    expect(targetKeys(result)).toEqual([RESTRICTED_ORIGINS_KEY]);
  });

  it("adds a typed origin to the selected ones, trimmed, and asks with https://", async () => {
    const asked = ui({
      profile: "origins",
      power: pick([POWER_VPN], true),
      restricted: pick([]),
      text: "  https://pc.example:8443 ",
    });
    const result = await chooseOpenInBrowser(asked, deps(), reader());
    expect(asked.askOrigin).toHaveBeenCalledTimes(1);
    expect(asked.askOrigin).toHaveBeenCalledWith("https://", expect.any(Function));
    expect(result).toMatchObject({
      targets: [{ key: POWER_ORIGINS_KEY, value: [POWER_VPN, "https://pc.example:8443"] }],
    });
  });

  it("does not list a typed origin twice", async () => {
    const user = { [POWER_ORIGINS_KEY]: [POWER_VPN] };
    const result = await run(
      {
        profile: "origins",
        power: pick([POWER_VPN], true),
        restricted: pick([]),
        text: POWER_VPN,
      },
      user,
    );
    expect(result).toEqual({ status: "skipped" });
  });

  it("writes no origin list on a shared port and says why", async () => {
    const result = await run({
      profile: "on",
      power: pick([POWER_LOCAL]),
      restricted: pick([], true),
      text: "https://pc.example:8443",
    });
    expect(result).toMatchObject({
      status: "chosen",
      targets: [{ key: POWER_ENABLED_KEY, value: true }],
    });
    expect(notesOf(result)).toContain("port 8443");
    expect(notesOf(result)).toContain(ORIGINS_NOT_WRITTEN_NOTE);
    expect(notesOf(result)).not.toContain(SHARED_NOTE);
  });

  it("writes nothing at all on a conflict when only the origins were to change", async () => {
    const result = await run({
      profile: "origins",
      power: pick([POWER_LOCAL]),
      restricted: pick([], true),
      text: "https://pc.example:8443",
    });
    expect(result).toMatchObject({ status: "chosen", targets: [] });
    expect(notesOf(result)).toContain(ORIGINS_NOT_WRITTEN_NOTE);
  });

  it("refuses an origin whose port is in a chat server port range", async () => {
    const result = await run({
      profile: "origins",
      power: pick([], true),
      restricted: pick([]),
      text: "https://pc.example:8105",
    });
    expect(result).toMatchObject({ targets: [] });
    expect(notesOf(result)).toContain("port range");
  });

  it("uses the port ranges of the settings for the conflict check", async () => {
    const user = { "browserAccess.power.portRange": "9000-9010" };
    const result = await run(
      {
        profile: "origins",
        power: pick([], true),
        restricted: pick([]),
        text: "https://pc.example:9005",
      },
      user,
    );
    expect(result).toMatchObject({ targets: [] });
    expect(notesOf(result)).toContain("port 9005");
    expect(notesOf(result)).toContain("port range");
  });

  it("warns about an added adapter address that does not look like a VPN", async () => {
    const result = await run({
      profile: "origins",
      power: pick([POWER_WIFI]),
      restricted: pick([]),
    });
    expect(notesOf(result)).toContain("Wi-Fi");
    expect(notesOf(result)).toContain("does not look like a VPN");
  });

  it("does not warn about a VPN adapter, localhost or an origin that stays listed", async () => {
    const added = await run({
      profile: "origins",
      power: pick([POWER_VPN, POWER_LOCAL]),
      restricted: pick([]),
    });
    expect(notesOf(added)).not.toContain("does not look like a VPN");
    const kept = await run(
      { profile: "origins", power: pick([POWER_WIFI]), restricted: pick([RESTRICTED_LOCAL]) },
      { [POWER_ORIGINS_KEY]: [POWER_WIFI] },
    );
    expect(notesOf(kept)).not.toContain("does not look like a VPN");
  });

  it("tells how members sign in when a Restricted access origin is added", async () => {
    const result = await run({
      profile: "origins",
      power: pick([]),
      restricted: pick([RESTRICTED_LOCAL]),
    });
    const dir = join(AGENT_DIR, "caddy");
    expect(notesOf(result)).toContain(restrictedAuthNote(dir));
    expect(notesOf(result)).toContain("restricted-auth.caddy");
    expect(notesOf(result)).toContain("refuses everyone");
    expect(notesOf(result)).not.toContain(POWER_REACH_NOTE);
  });

  it("tells that the Power access URL stays with the admin", async () => {
    expect(POWER_REACH_NOTE).toContain("Keep the URL to yourself");
    expect(POWER_REACH_NOTE).toContain("do not give it to members");
  });

  it("names the new keys in the shared note", async () => {
    expect(SHARED_NOTE).toContain("pi.browserAccess.power.origins");
    expect(SHARED_NOTE).toContain("pi.browserAccess.restricted.origins");
    expect(SHARED_NOTE).toContain("remove its own value by hand");
  });

  it("says nothing about allowedPaths, whatever the Caddy directory is", async () => {
    const outside = resolve(HOME, "elsewhere");
    const inside = {};
    const elsewhere = { "browserAccess.caddyDir": outside };
    for (const user of [inside, elsewhere]) {
      const result = await run(
        {
          profile: "on",
          power: pick([POWER_VPN, POWER_LOCAL]),
          restricted: pick([RESTRICTED_LOCAL]),
        },
        user,
      );
      expect(notesOf(result)).not.toContain("allowedPaths");
      expect(notesOf(result)).not.toContain("Workspace Sandbox");
    }
  });

  it("names the configured Caddy directory in the Restricted access note", async () => {
    const outside = resolve(HOME, "elsewhere");
    const result = await run(
      { profile: "origins", power: pick([]), restricted: pick([RESTRICTED_LOCAL]) },
      { "browserAccess.caddyDir": outside },
    );
    expect(notesOf(result)).toContain(outside);
  });

  it("reports a relative Caddy directory as an error note", async () => {
    const result = await run(
      { profile: "on", power: pick([POWER_VPN]), restricted: pick([]) },
      { "browserAccess.caddyDir": "relative/dir" },
    );
    expect(notesOf(result)).toContain("absolute path");
  });

  it("is cancelled at each question", async () => {
    expect(await run({ profile: "on" })).toEqual({ status: "cancelled" });
    expect(await run({ profile: "on", power: pick([]) })).toEqual({ status: "cancelled" });
    expect(await run({ profile: "origins", restricted: pick([]) })).toEqual({
      status: "cancelled",
    });
    const typedPower = ui({ profile: "on", power: pick([], true), restricted: pick([]) });
    typedPower.askOrigin.mockResolvedValue(undefined);
    expect(await chooseOpenInBrowser(typedPower, deps(), reader())).toEqual({
      status: "cancelled",
    });
    const typedRestricted = ui({ profile: "on", power: pick([]), restricted: pick([], true) });
    typedRestricted.askOrigin.mockResolvedValue(undefined);
    expect(await chooseOpenInBrowser(typedRestricted, deps(), reader())).toEqual({
      status: "cancelled",
    });
  });
});

describe("describeState", () => {
  it("names the switch, both origin lists and whether the generated file exists", () => {
    const generated = join(AGENT_DIR, "caddy", "Caddyfile.generated");
    const text = describeState(
      reader({
        [POWER_ENABLED_KEY]: true,
        [POWER_ORIGINS_KEY]: [POWER_VPN, POWER_LOCAL],
        [RESTRICTED_ORIGINS_KEY]: [RESTRICTED_VPN],
      }),
      deps({ existing: [generated] }),
    );
    expect(text).toContain("This profile: Power access on");
    expect(text).toContain(`Power access origins ${POWER_VPN}, ${POWER_LOCAL}`);
    expect(text).toContain(`Restricted access origins ${RESTRICTED_VPN}`);
    expect(text).toContain("Caddyfile.generated present");
  });

  it("reports the defaults as off, none and absent", () => {
    const text = describeState(reader(), deps());
    expect(text).toContain("Power access off");
    expect(text).toContain("Power access origins none");
    expect(text).toContain("Restricted access origins none");
    expect(text).toContain("Caddyfile.generated absent");
  });

  it("reports a Caddy directory that is not an absolute path", () => {
    const text = describeState(reader({ "browserAccess.caddyDir": "relative/dir" }), deps());
    expect(text).toContain("absolute path");
  });
});

describe("looksLikeVpn", () => {
  it.each(["tun0", "utun3", "wg0", "OpenVPN TAP-Windows", "Tailscale", "ZeroTier One"])(
    "treats %s as a VPN interface",
    (name) => {
      expect(looksLikeVpn(name)).toBe(true);
    },
  );
  it.each(["Wi-Fi", "Ethernet", "en0", "eth0"])("does not treat %s as a VPN interface", (name) => {
    expect(looksLikeVpn(name)).toBe(false);
  });
});

interface FlowFakes {
  setupUi: SetupUi;
  host: SetupHost;
  writes: [string, SettingValue | undefined][];
  confirmed: string[];
  infos: string[];
  errors: string[];
  reload: ReturnType<typeof vi.fn>;
}

function flowFakes(user: Record<string, unknown> = {}): FlowFakes {
  const writes: [string, SettingValue | undefined][] = [];
  const confirmed: string[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const reload = vi.fn(async () => {});
  const before = reader(user);
  return {
    setupUi: {
      pickGuard: async () => "pi",
      pickConvenience: async () => false,
      confirm: async (detail) => {
        confirmed.push(detail);
        return true;
      },
      info: (message) => infos.push(message),
      error: (message) => errors.push(message),
    },
    host: {
      read: before,
      write: async (key, value) => {
        writes.push([key, value]);
      },
      reload,
    },
    writes,
    confirmed,
    infos,
    errors,
    reload,
  };
}

function stage(answers: Answers, offer: () => Promise<void> = async () => {}): OpenInBrowserStage {
  return { ui: ui(answers), deps: deps(), offerCaddySkill: offer };
}

describe("runSetup with the Browser Access stage", () => {
  it("writes the choice in the same plan and confirmation as the other settings", async () => {
    const f = flowFakes();
    const result = await runSetup(f.setupUi, f.host, {
      openInBrowser: stage({
        profile: "on",
        power: pick([POWER_VPN, POWER_LOCAL]),
        restricted: pick([RESTRICTED_LOCAL]),
      }),
    });
    expect(result).toBe("applied");
    expect(f.confirmed).toHaveLength(1);
    expect(f.confirmed[0]).toContain(`pi.${POWER_ORIGINS_KEY}`);
    expect(f.confirmed[0]).toContain(POWER_REACH_NOTE);
    expect(f.writes).toEqual([
      [POWER_ENABLED_KEY, true],
      [POWER_ORIGINS_KEY, [POWER_VPN, POWER_LOCAL]],
      [RESTRICTED_ORIGINS_KEY, [RESTRICTED_LOCAL]],
    ]);
    expect(f.reload).toHaveBeenCalledTimes(1);
  });

  it("adds to the origins that are listed and keeps the others", async () => {
    const f = flowFakes({ [POWER_ORIGINS_KEY]: [POWER_VPN] });
    await runSetup(f.setupUi, f.host, {
      openInBrowser: stage({
        profile: "origins",
        power: pick([POWER_VPN, POWER_LOCAL]),
        restricted: pick([]),
      }),
    });
    expect(f.writes).toEqual([[POWER_ORIGINS_KEY, [POWER_VPN, POWER_LOCAL]]]);
  });

  it("offers the Caddy skill once, after the reload, when origins are set", async () => {
    const f = flowFakes();
    const order: string[] = [];
    f.reload.mockImplementation(async () => {
      order.push("reload");
    });
    const offer = vi.fn(async () => {
      order.push("offer");
    });
    await runSetup(f.setupUi, f.host, {
      openInBrowser: stage(
        { profile: "on", power: pick([POWER_VPN]), restricted: pick([]) },
        offer,
      ),
    });
    expect(offer).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["reload", "offer"]);
  });

  it("offers the skill when only Restricted access has an origin", async () => {
    const f = flowFakes();
    const offer = vi.fn(async () => {});
    await runSetup(f.setupUi, f.host, {
      openInBrowser: stage(
        { profile: "on", power: pick([]), restricted: pick([RESTRICTED_LOCAL]) },
        offer,
      ),
    });
    expect(offer).toHaveBeenCalledTimes(1);
  });

  it("does not offer the skill when the switch is turned off or every origin is removed", async () => {
    const off = flowFakes({ [POWER_ENABLED_KEY]: true });
    const offOffer = vi.fn(async () => {});
    await runSetup(off.setupUi, off.host, {
      openInBrowser: stage({ profile: "off" }, offOffer),
    });
    expect(offOffer).not.toHaveBeenCalled();
    expect(off.writes).toEqual([[POWER_ENABLED_KEY, false]]);

    const emptied = flowFakes({ [POWER_ORIGINS_KEY]: [POWER_VPN] });
    const emptiedOffer = vi.fn(async () => {});
    await runSetup(emptied.setupUi, emptied.host, {
      openInBrowser: stage(
        { profile: "origins", power: pick([]), restricted: pick([]) },
        emptiedOffer,
      ),
    });
    expect(emptiedOffer).not.toHaveBeenCalled();
    expect(emptied.writes).toEqual([[POWER_ORIGINS_KEY, []]]);
  });

  it("writes nothing and does not ask again when the stage is skipped", async () => {
    const f = flowFakes();
    const result = await runSetup(f.setupUi, f.host, { openInBrowser: stage({ profile: "keep" }) });
    expect(result).toBe("nothing");
    expect(f.writes).toEqual([]);
  });

  it("changes nothing when the stage is dismissed", async () => {
    const f = flowFakes();
    const result = await runSetup(f.setupUi, f.host, { openInBrowser: stage({}) });
    expect(result).toBe("cancelled");
    expect(f.confirmed).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("writes the switch but no origin list on a port conflict, and the confirmation says why", async () => {
    const f = flowFakes();
    await runSetup(f.setupUi, f.host, {
      openInBrowser: stage({
        profile: "on",
        power: pick([POWER_LOCAL]),
        restricted: pick([], true),
        text: "https://pc.example:8443",
      }),
    });
    expect(f.writes).toEqual([[POWER_ENABLED_KEY, true]]);
    expect(f.confirmed[0]).toContain("port 8443");
    expect(f.confirmed[0]).toContain(ORIGINS_NOT_WRITTEN_NOTE);
  });

  it("tells in the confirmation that a profile's own settings.json wins and has to be edited by hand", async () => {
    const f = flowFakes();
    await runSetup(f.setupUi, f.host, {
      openInBrowser: stage({ profile: "on", power: pick([POWER_VPN]), restricted: pick([]) }),
    });
    expect(f.confirmed).toHaveLength(1);
    expect(f.confirmed[0]).toContain(SHARED_NOTE);
    expect(f.errors).toEqual([]);
  });

  it("reports a failed skill offer without failing the setup", async () => {
    const f = flowFakes();
    const result = await runSetup(f.setupUi, f.host, {
      openInBrowser: stage(
        { profile: "on", power: pick([POWER_VPN]), restricted: pick([]) },
        async () => {
          throw new Error("no chat");
        },
      ),
    });
    expect(result).toBe("applied");
    expect(f.errors.join("\n")).toContain("no chat");
  });
});
