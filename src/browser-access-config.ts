// browser-access-config.ts — the Browser Access settings of Power access (Open in Browser) as the
// extension reads them. Nothing here touches vscode: the reader hands in what `inspect` finds, so
// every case can be tested.

/** The settings of Power access and of the Caddy directory, which both entries share. */
export const POWER_ENABLED_SETTING = "pi.browserAccess.power.enabled";
export const POWER_ORIGINS_SETTING = "pi.browserAccess.power.origins";
export const POWER_PORT_RANGE_SETTING = "pi.browserAccess.power.portRange";
export const POWER_UNRESPONSIVE_TIMEOUT_SETTING =
  "pi.browserAccess.power.unresponsiveTimeoutSeconds";
export const CADDY_DIR_SETTING = "pi.browserAccess.caddyDir";

/** The settings of the members' entry that the generated Caddyfile copies. */
export const RESTRICTED_ORIGINS_SETTING = "pi.browserAccess.restricted.origins";
export const RESTRICTED_PORT_RANGE_SETTING = "pi.browserAccess.restricted.portRange";

/** The default of POWER_PORT_RANGE_SETTING, as the manifest declares it. */
export const DEFAULT_POWER_PORT_RANGE = "8101-8120";

/** The default of RESTRICTED_PORT_RANGE_SETTING, as the manifest declares it. */
export const DEFAULT_RESTRICTED_PORT_RANGE = "8201-8220";

/**
 * Every key that changes what a part of Power access reads: what a configuration change event has
 * to ask `affectsConfiguration` about.
 */
export const POWER_ENABLED_SETTINGS = [POWER_ENABLED_SETTING] as const;
export const POWER_PORT_RANGE_SETTINGS = [POWER_PORT_RANGE_SETTING] as const;
export const POWER_ORIGINS_SETTINGS = [POWER_ORIGINS_SETTING] as const;
export const CADDY_DIR_SETTINGS = [CADDY_DIR_SETTING] as const;
export const RESTRICTED_ENTRY_SETTINGS = [
  RESTRICTED_ORIGINS_SETTING,
  RESTRICTED_PORT_RANGE_SETTING,
] as const;

/** How many seconds a page may stay silent when no setting says otherwise. */
export const DEFAULT_UNRESPONSIVE_TIMEOUT_SECONDS = 600;

/** What `WorkspaceConfiguration.inspect` returns, as far as this module looks at it. */
export interface InspectedSetting {
  readonly globalValue?: unknown;
}

/** Looks a key up, relative to the `pi` section (`browserAccess.power.enabled`). */
export type InspectSetting = (key: string) => InspectedSetting | undefined;

/** The port range from the settings, or why they do not make one. */
export type PortRange =
  | { readonly base: number; readonly count: number }
  | { readonly error: string };

export interface PowerAccessConfig {
  /** Whether Power access is on for this profile. */
  readonly enabled: boolean;
  /** The origin entries as the user wrote them; empty when none. */
  readonly origins: unknown;
  readonly portRange: PortRange;
  /** Seconds as the user wrote them, or the default; the caller checks it is a usable number. */
  readonly unresponsiveTimeoutSeconds: unknown;
  /** The Caddy directory as the user wrote it; empty text when none. */
  readonly caddyDir: unknown;
}

/** `pi.browserAccess.power.enabled` as the key relative to the `pi` section. */
export function relativeKey(fullKey: string): string {
  return fullKey.startsWith("pi.") ? fullKey.slice(3) : fullKey;
}

/**
 * The ports of "<first>-<last>" (each 1 to 65535, first not above last), or why not, naming
 * `setting`.
 */
export function parsePortRange(
  text: unknown,
  setting: string = POWER_PORT_RANGE_SETTING,
): PortRange {
  const match = typeof text === "string" ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(text) : null;
  const first = match ? Number(match[1]) : Number.NaN;
  const last = match ? Number(match[2]) : Number.NaN;
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last > 65535 ||
    first > last
  ) {
    const shown = typeof text === "string" ? text : JSON.stringify(text);
    return {
      error: `"${setting}" must be "<first>-<last>" with ports from 1 to 65535 and the first not above the last, such as ${setting === POWER_PORT_RANGE_SETTING ? "8101-8120" : DEFAULT_RESTRICTED_PORT_RANGE} (it is ${shown}).`,
    };
  }
  return { base: first, count: last - first + 1 };
}

/**
 * The effective settings of Power access. `inspect` is asked for keys relative to the `pi`
 * section and only its `globalValue` is read: these keys are machine or application scope, so the
 * user's settings of the profile are the only place that counts.
 */
export function resolvePowerAccess(inspect: InspectSetting): PowerAccessConfig {
  const user = (fullKey: string): unknown => inspect(relativeKey(fullKey))?.globalValue;
  // A value the user wrote is checked even when it is null; only an absent one takes the default.
  const range = user(POWER_PORT_RANGE_SETTING);

  return {
    enabled: user(POWER_ENABLED_SETTING) === true,
    origins: user(POWER_ORIGINS_SETTING) ?? [],
    portRange: parsePortRange(range === undefined ? DEFAULT_POWER_PORT_RANGE : range),
    unresponsiveTimeoutSeconds:
      user(POWER_UNRESPONSIVE_TIMEOUT_SETTING) ?? DEFAULT_UNRESPONSIVE_TIMEOUT_SECONDS,
    caddyDir: user(CADDY_DIR_SETTING) ?? "",
  };
}

/** The members' entry as the generated Caddyfile copies it. */
export interface RestrictedEntryConfig {
  /** The origin entries as the user wrote them; empty when none. */
  readonly origins: unknown;
  readonly portRange: PortRange;
}

/**
 * The settings of the members' entry: the user's own values (application scope), else the
 * defaults. They have no old keys.
 */
export function resolveRestrictedEntry(inspect: InspectSetting): RestrictedEntryConfig {
  const user = (fullKey: string): unknown => inspect(relativeKey(fullKey))?.globalValue;
  return {
    origins: user(RESTRICTED_ORIGINS_SETTING) ?? [],
    portRange: parsePortRange(
      user(RESTRICTED_PORT_RANGE_SETTING) ?? DEFAULT_RESTRICTED_PORT_RANGE,
      RESTRICTED_PORT_RANGE_SETTING,
    ),
  };
}

/** The port an origin listens on: its own, else the default of its scheme. */
export function originPort(origin: string): number {
  const url = new URL(origin);
  if (url.port !== "") return Number(url.port);
  return url.protocol === "http:" ? 80 : 443;
}

/** The ports and the origins of both entries, as the port check reads them. */
export interface BrowserAccessPorts {
  readonly power: { readonly origins: readonly string[]; readonly range: PortRange };
  readonly restricted: { readonly origins: readonly string[]; readonly range: PortRange };
}

function rangeText(range: { readonly base: number; readonly count: number }): string {
  return `${range.base}-${range.base + range.count - 1}`;
}

function inRange(port: number, range: PortRange): boolean {
  return !("error" in range) && port >= range.base && port < range.base + range.count;
}

/**
 * Why the ports of Browser Access cannot be used together, or undefined. The proxy listens for the
 * admin and for the members on ports of their own; neither may be the other's. The two ranges of
 * the chat servers and the proxy's ports must not overlap either: where they do, a server of one
 * kind could get the requests of the other's routes. A range that is not valid is left out of the
 * comparison; whoever uses it says why it is not valid.
 */
export function browserAccessPortConflict(ports: BrowserAccessPorts): string | undefined {
  const { power, restricted } = ports;
  for (const origin of restricted.origins) {
    const port = originPort(origin);
    const shared = power.origins.find((other) => originPort(other) === port);
    if (shared !== undefined) {
      return `Power access and Restricted access must listen on ports of their own, but ${shared} and ${origin} both use port ${port}. Change the port of one in "${POWER_ORIGINS_SETTING}" or "${RESTRICTED_ORIGINS_SETTING}".`;
    }
  }
  const powerRange = power.range;
  const restrictedRange = restricted.range;
  if (
    !("error" in powerRange) &&
    !("error" in restrictedRange) &&
    powerRange.base < restrictedRange.base + restrictedRange.count &&
    restrictedRange.base < powerRange.base + powerRange.count
  ) {
    return `The port ranges of Power access (${rangeText(powerRange)}) and Restricted access (${rangeText(restrictedRange)}) overlap. Change "${POWER_PORT_RANGE_SETTING}" or "${RESTRICTED_PORT_RANGE_SETTING}" so that they do not.`;
  }
  const entries = [
    ...power.origins.map((origin) => ({ origin, setting: POWER_ORIGINS_SETTING })),
    ...restricted.origins.map((origin) => ({ origin, setting: RESTRICTED_ORIGINS_SETTING })),
  ];
  for (const { origin, setting } of entries) {
    const port = originPort(origin);
    for (const [name, range, rangeSetting] of [
      ["Power access", powerRange, POWER_PORT_RANGE_SETTING],
      ["Restricted access", restrictedRange, RESTRICTED_PORT_RANGE_SETTING],
    ] as const) {
      if (inRange(port, range)) {
        return `The port ${port} of ${origin} ("${setting}") is in the port range of ${name} ("${rangeSetting}"). The proxy and the chat servers must not share a port.`;
      }
    }
  }
  return undefined;
}
