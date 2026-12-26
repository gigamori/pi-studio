import { describe, expect, it } from "vitest";
import {
  CADDY_DIR_SETTING,
  POWER_ENABLED_SETTING,
  POWER_ORIGINS_SETTING,
  POWER_PORT_RANGE_SETTING,
  POWER_UNRESPONSIVE_TIMEOUT_SETTING,
  RESTRICTED_ORIGINS_SETTING,
  RESTRICTED_PORT_RANGE_SETTING,
  browserAccessPortConflict,
  originPort,
  parsePortRange,
  relativeKey,
  resolvePowerAccess,
  resolveRestrictedEntry,
  type PortRange,
} from "./browser-access-config.ts";

function user(values: Record<string, unknown>) {
  const byRelativeKey = new Map(Object.entries(values).map(([k, v]) => [relativeKey(k), v]));
  return resolvePowerAccess((key) =>
    byRelativeKey.has(key) ? { globalValue: byRelativeKey.get(key) } : undefined,
  );
}

describe("whether Power access is on", () => {
  it.each([true, false])("follows the key when it is %s", (enabled) => {
    expect(user({ [POWER_ENABLED_SETTING]: enabled }).enabled).toBe(enabled);
  });

  it("is off when the key holds something that is not a boolean", () => {
    expect(user({ [POWER_ENABLED_SETTING]: "yes" }).enabled).toBe(false);
  });

  it("is off with nothing set", () => {
    expect(user({}).enabled).toBe(false);
  });
});

describe("the port range", () => {
  it("is the default range of the key's default when nothing is set", () => {
    expect(user({}).portRange).toEqual({ base: 8101, count: 20 });
  });

  it("is read from the key", () => {
    expect(user({ [POWER_PORT_RANGE_SETTING]: "9001-9003" }).portRange).toEqual({
      base: 9001,
      count: 3,
    });
  });

  it.each(["65530-65540", "0-5", "8101-8100", "8101.5-8103", "8101", "a-b", "", 8101, null])(
    "names the key when it holds %j, which is not a range",
    (value) => {
      const range = user({ [POWER_PORT_RANGE_SETTING]: value }).portRange;

      expect("error" in range && range.error).toContain(POWER_PORT_RANGE_SETTING);
    },
  );

  it.each([
    ["8101-8120", { base: 8101, count: 20 }],
    [" 9001 - 9003 ", { base: 9001, count: 3 }],
    ["65535-65535", { base: 65535, count: 1 }],
    ["1-1", { base: 1, count: 1 }],
  ])("parses %j", (text, expected) => {
    expect(parsePortRange(text)).toEqual(expected);
  });
});

describe("the other settings", () => {
  it("are empty, empty and 600 when nothing is set", () => {
    const config = user({});

    expect(config.origins).toEqual([]);
    expect(config.caddyDir).toBe("");
    expect(config.unresponsiveTimeoutSeconds).toBe(600);
  });

  it("are read from the keys", () => {
    const config = user({
      [POWER_ORIGINS_SETTING]: ["https://new.example"],
      [CADDY_DIR_SETTING]: "/new/caddy",
      [POWER_UNRESPONSIVE_TIMEOUT_SETTING]: 0,
    });

    expect(config.origins).toEqual(["https://new.example"]);
    expect(config.caddyDir).toBe("/new/caddy");
    expect(config.unresponsiveTimeoutSeconds).toBe(0);
  });
});

describe("the settings of the members' entry", () => {
  function restricted(values: Record<string, unknown>) {
    const byRelativeKey = new Map(Object.entries(values).map(([k, v]) => [relativeKey(k), v]));
    return resolveRestrictedEntry((key) =>
      byRelativeKey.has(key) ? { globalValue: byRelativeKey.get(key) } : undefined,
    );
  }

  it("are no origin and the range 8201-8220 when nothing is set", () => {
    expect(restricted({})).toEqual({ origins: [], portRange: { base: 8201, count: 20 } });
  });

  it("are the user's origins and range", () => {
    const config = restricted({
      [RESTRICTED_ORIGINS_SETTING]: ["https://pc.example:8444"],
      [RESTRICTED_PORT_RANGE_SETTING]: "9001-9005",
    });

    expect(config.origins).toEqual(["https://pc.example:8444"]);
    expect(config.portRange).toEqual({ base: 9001, count: 5 });
  });

  it("hand the origins on as the user wrote them, for the caller to check", () => {
    expect(restricted({ [RESTRICTED_ORIGINS_SETTING]: ["not an origin", 5] }).origins).toEqual([
      "not an origin",
      5,
    ]);
  });

  it.each(["8220-8201", "a-b", "0-5", "8201", "8201-70000", 8201])(
    "name the members' range key, not the admin's, for the bad range %j",
    (range) => {
      const { portRange } = restricted({ [RESTRICTED_PORT_RANGE_SETTING]: range });

      expect(portRange).toEqual({ error: expect.stringContaining(RESTRICTED_PORT_RANGE_SETTING) });
      expect("error" in portRange && portRange.error).not.toContain(POWER_PORT_RANGE_SETTING);
    },
  );

  it("are not read from the keys of Power access", () => {
    const config = restricted({
      [POWER_ORIGINS_SETTING]: ["https://pc.example"],
      [POWER_PORT_RANGE_SETTING]: "9001-9005",
    });

    expect(config).toEqual({ origins: [], portRange: { base: 8201, count: 20 } });
  });
});

describe("the port of an origin", () => {
  it.each([
    ["https://pc.example", 443],
    ["http://pc.example", 80],
    ["https://pc.example:8443", 8443],
    ["http://10.8.0.4:8080", 8080],
    ["http://[::1]:8444", 8444],
    ["https://pc.example:443", 443],
  ])("of %s is %i", (origin, port) => {
    expect(originPort(origin)).toBe(port);
  });
});

describe("the check of the ports of Browser Access", () => {
  const POWER_RANGE = { base: 8101, count: 20 };
  const RESTRICTED_RANGE = { base: 8201, count: 20 };

  function conflictOf(
    over: {
      powerOrigins?: string[];
      restrictedOrigins?: string[];
      powerRange?: PortRange;
      restrictedRange?: PortRange;
    } = {},
  ): string | undefined {
    return browserAccessPortConflict({
      power: {
        origins: over.powerOrigins ?? ["https://pc.example:8443"],
        range: over.powerRange ?? POWER_RANGE,
      },
      restricted: {
        origins: over.restrictedOrigins ?? ["https://pc.example:8444"],
        range: over.restrictedRange ?? RESTRICTED_RANGE,
      },
    });
  }

  it("finds nothing when every port is its own", () => {
    expect(conflictOf()).toBeUndefined();
    expect(conflictOf({ powerOrigins: [], restrictedOrigins: [] })).toBeUndefined();
  });

  it("finds the same port in both entries, naming both origins and both settings", () => {
    const message = conflictOf({
      powerOrigins: ["https://a.example:8443"],
      restrictedOrigins: ["http://b.example:8443"],
    });

    expect(message).toContain("https://a.example:8443");
    expect(message).toContain("http://b.example:8443");
    expect(message).toContain("8443");
    expect(message).toContain(POWER_ORIGINS_SETTING);
    expect(message).toContain(RESTRICTED_ORIGINS_SETTING);
  });

  it("finds the same default port of two origins", () => {
    const message = conflictOf({
      powerOrigins: ["https://a.example"],
      restrictedOrigins: ["https://b.example"],
    });

    expect(message).toContain("port 443");
  });

  it("finds one of several origins that shares a port", () => {
    const message = conflictOf({
      powerOrigins: ["https://a.example:8443", "https://a.example:9443"],
      restrictedOrigins: ["https://b.example:8444", "https://b.example:9443"],
    });

    expect(message).toContain("port 9443");
  });

  it.each([
    ["partly overlap", { base: 8110, count: 20 }, "8110-8129"],
    ["are the same", { base: 8101, count: 20 }, "8101-8120"],
    ["nest", { base: 8105, count: 2 }, "8105-8106"],
    ["share only the last port", { base: 8120, count: 5 }, "8120-8124"],
  ])("finds ranges that %s, naming both ranges and both keys", (_label, restrictedRange, text) => {
    const message = conflictOf({ restrictedRange });

    expect(message).toContain("overlap");
    expect(message).toContain("8101-8120");
    expect(message).toContain(text);
    expect(message).toContain(POWER_PORT_RANGE_SETTING);
    expect(message).toContain(RESTRICTED_PORT_RANGE_SETTING);
  });

  it("finds ranges that overlap although neither entry has an origin", () => {
    const message = conflictOf({
      powerOrigins: [],
      restrictedOrigins: [],
      restrictedRange: { base: 8110, count: 20 },
    });

    expect(message).toContain("overlap");
  });

  it("finds nothing for ranges that touch without sharing a port", () => {
    expect(conflictOf({ restrictedRange: { base: 8121, count: 5 } })).toBeUndefined();
    expect(
      conflictOf({
        powerRange: { base: 8201, count: 5 },
        restrictedRange: { base: 8101, count: 100 },
      }),
    ).toBeUndefined();
    expect(
      conflictOf({
        powerRange: { base: 8101, count: 101 },
        restrictedRange: { base: 8201, count: 5 },
      }),
    ).toContain("overlap");
  });

  it.each([
    [
      "a Power access origin in its own range",
      { powerOrigins: ["https://pc.example:8105"] },
      "Power access",
      POWER_ORIGINS_SETTING,
      POWER_PORT_RANGE_SETTING,
    ],
    [
      "a Power access origin in the members' range",
      { powerOrigins: ["https://pc.example:8205"] },
      "Restricted access",
      POWER_ORIGINS_SETTING,
      RESTRICTED_PORT_RANGE_SETTING,
    ],
    [
      "a members' origin in the admin's range",
      { restrictedOrigins: ["https://pc.example:8105"] },
      "Power access",
      RESTRICTED_ORIGINS_SETTING,
      POWER_PORT_RANGE_SETTING,
    ],
    [
      "a members' origin in its own range",
      { restrictedOrigins: ["https://pc.example:8205"] },
      "Restricted access",
      RESTRICTED_ORIGINS_SETTING,
      RESTRICTED_PORT_RANGE_SETTING,
    ],
  ])(
    "finds %s, naming the origin's key and the range's key",
    (_label, over, name, originKey, rangeKey) => {
      const message = conflictOf(over);

      const origin = ("powerOrigins" in over ? over.powerOrigins : over.restrictedOrigins)[0]!;
      expect(message).toContain(origin);
      expect(message).toContain(`range of ${name}`);
      expect(message).toContain(originKey);
      expect(message).toContain(rangeKey);
    },
  );

  it.each([
    [8101, true],
    [8120, true],
    [8100, false],
    [8121, false],
    [8201, true],
    [8220, true],
    [8200, false],
    [8221, false],
  ])("treats the origin port %i as inside a range: %s", (port, inside) => {
    const message = conflictOf({ powerOrigins: [`https://pc.example:${port}`] });

    expect(message !== undefined).toBe(inside);
  });

  it("leaves a range that is not valid out, and still checks the rest", () => {
    const invalid: PortRange = { error: "not a range" };

    expect(conflictOf({ powerRange: invalid })).toBeUndefined();
    expect(conflictOf({ restrictedRange: invalid })).toBeUndefined();
    expect(conflictOf({ powerRange: invalid, restrictedRange: invalid })).toBeUndefined();
    expect(
      conflictOf({ powerRange: invalid, restrictedOrigins: ["https://pc.example:8205"] }),
    ).toContain(RESTRICTED_PORT_RANGE_SETTING);
    expect(
      conflictOf({
        restrictedRange: invalid,
        powerOrigins: ["https://a.example:8443"],
        restrictedOrigins: ["https://b.example:8443"],
      }),
    ).toContain("port 8443");
  });
});
