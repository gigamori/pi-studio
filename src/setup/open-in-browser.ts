// The Browser Access stage of the setup. The settings differ in reach: the Power access switch
// (`browserAccess.power.enabled`) belongs to the profile that is running the setup, while the two
// origin lists (Power access for the admin, Restricted access for the members) are application
// scope and so shared by every VS Code profile. Origins are added and removed one by one, never
// replaced as a whole. Caddy itself is fetched and run by the bundled pi-studio-caddy skill, not
// here; this stage only writes settings and, after the reload, offers the skill.

import { join } from "node:path";
import {
  POWER_ENABLED_SETTING,
  POWER_ORIGINS_SETTING,
  RESTRICTED_ORIGINS_SETTING,
  browserAccessPortConflict,
  relativeKey,
  resolvePowerAccess,
  resolveRestrictedEntry,
  type InspectSetting,
  type PortRange,
} from "../browser-access-config.ts";
import { GENERATED_CADDYFILE_NAME, resolveCaddyDir } from "../browser-caddy-files.ts";
import type { SettingTarget } from "./presets.ts";
import type { SettingReader } from "./plan.ts";

export const POWER_ENABLED_KEY = relativeKey(POWER_ENABLED_SETTING);
export const POWER_ORIGINS_KEY = relativeKey(POWER_ORIGINS_SETTING);
export const RESTRICTED_ORIGINS_KEY = relativeKey(RESTRICTED_ORIGINS_SETTING);

/** The port the suggested origins of each entry use; the two entries need ports of their own. */
export const POWER_ORIGIN_PORT = 8443;
export const RESTRICTED_ORIGIN_PORT = 8444;

export const RESTRICTED_AUTH_FILE_NAME = "restricted-auth.caddy";

/**
 * `keep`: leave everything as it is. `on` and `off`: the Power access switch of this profile, then
 * (for `on`) the origins. `origins`: leave the switch as it is and change only the origins.
 */
export type ProfileChoice = "keep" | "on" | "off" | "origins";
export type EntryRole = "power" | "restricted";

export interface NetworkAddress {
  /** The interface name, such as "Wi-Fi" or "tun0". */
  readonly name: string;
  readonly address: string;
}

/** An origin the stage suggests adding; `adapter` is set for the address of a network adapter. */
export interface OriginSuggestion {
  readonly origin: string;
  readonly adapter?: NetworkAddress;
}

export interface OriginsRequest {
  readonly role: EntryRole;
  /** The origins listed now, all pre-selected: they stay unless unselected. */
  readonly current: readonly string[];
  /** Origins not listed yet, unselected: one selected is added. */
  readonly suggestions: readonly OriginSuggestion[];
}

export interface OriginsPick {
  /** The origins of `current` and of `suggestions` that are selected. */
  readonly selected: readonly string[];
  /** One more origin is typed in an input box. */
  readonly typeMore: boolean;
}

export interface OpenInBrowserUi {
  /** `state` describes what is set now, for the "leave as is" item. */
  pickProfile(state: string): Promise<ProfileChoice | undefined>;
  /** Undefined when dismissed. */
  pickOrigins(request: OriginsRequest): Promise<OriginsPick | undefined>;
  /** An input box; `validate` returns a message for a bad value and undefined for a good one. */
  askOrigin(
    initial: string,
    validate: (text: string) => string | undefined,
  ): Promise<string | undefined>;
}

export interface OpenInBrowserDeps {
  readonly agentDir: string;
  readonly home: string;
  /** The IPv4 addresses of the interfaces that are up and not loopback. */
  listAddresses(): NetworkAddress[];
  /** A message for a text that is not an origin, undefined for an origin. */
  validateOrigin(text: string): string | undefined;
  exists(path: string): boolean;
}

export const POWER_REACH_NOTE = `Whoever can reach an origin of Power access (${POWER_ORIGINS_SETTING}) and has the Power access URL can use the agent on this PC. Keep the URL to yourself and do not give it to members.`;

export const SHARED_NOTE = `${POWER_ORIGINS_SETTING} and ${RESTRICTED_ORIGINS_SETTING} apply to every VS Code profile, not only this one. A profile whose own settings.json holds a value for one of them keeps that value in that profile, and the setup cannot remove it from there: to share the new value with that profile, remove its own value by hand.`;

export const ORIGINS_NOT_WRITTEN_NOTE = "The origin lists were not changed.";

export function restrictedAuthNote(caddyDir: string | undefined): string {
  const where = caddyDir === undefined ? "the Caddy directory" : `the Caddy directory ${caddyDir}`;
  return `Members sign in at the members' entry (${RESTRICTED_ORIGINS_SETTING}) through the authentication file ${RESTRICTED_AUTH_FILE_NAME} in ${where}, which you write. Until it lets someone in, the members' entry refuses everyone.`;
}

const VPN_NAME = /vpn|wireguard|tailscale|zerotier|^(tun|tap|wg|utun|ppp|zt|ovpn)/i;

export function looksLikeVpn(name: string): boolean {
  return VPN_NAME.test(name);
}

export type OpenInBrowserResult =
  | { readonly status: "cancelled" }
  | { readonly status: "skipped" }
  | {
      readonly status: "chosen";
      readonly targets: SettingTarget[];
      readonly notes: string[];
      /** The origins are set, so the pi-studio-caddy skill applies. */
      readonly remote: boolean;
    };

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/** What the stage reads: the settings in effect. */
interface Effective {
  readonly enabled: boolean;
  readonly power: string[];
  readonly restricted: string[];
  readonly powerRange: PortRange;
  readonly restrictedRange: PortRange;
  readonly caddyDir: unknown;
}

function effective(read: SettingReader): Effective {
  const inspect: InspectSetting = (key) => ({ globalValue: read(key).userValue });
  const power = resolvePowerAccess(inspect);
  const restricted = resolveRestrictedEntry(inspect);
  return {
    enabled: power.enabled,
    power: stringList(power.origins),
    restricted: stringList(restricted.origins),
    powerRange: power.portRange,
    restrictedRange: restricted.portRange,
    caddyDir: power.caddyDir,
  };
}

function onOff(value: boolean): string {
  return value ? "on" : "off";
}

function listText(origins: readonly string[]): string {
  return origins.length > 0 ? origins.join(", ") : "none";
}

function caddyDirOf(
  state: Effective,
  deps: OpenInBrowserDeps,
): { readonly dir: string } | { readonly error: string } {
  return resolveCaddyDir(state.caddyDir, deps.agentDir, deps.home);
}

export function describeState(read: SettingReader, deps: OpenInBrowserDeps): string {
  const state = effective(read);
  const dir = caddyDirOf(state, deps);
  const caddy =
    "error" in dir
      ? `Caddy directory: ${dir.error}`
      : `Caddy directory ${dir.dir}: ${GENERATED_CADDYFILE_NAME} ${
          deps.exists(join(dir.dir, GENERATED_CADDYFILE_NAME)) ? "present" : "absent"
        }`;
  return [
    `This profile: Power access ${onOff(state.enabled)}`,
    `all profiles: Power access origins ${listText(state.power)}, Restricted access origins ${listText(state.restricted)}`,
    caddy,
  ].join(" | ");
}

function caddyDirNotes(state: Effective, deps: OpenInBrowserDeps): string[] {
  const dir = caddyDirOf(state, deps);
  if ("error" in dir) return [`${dir.error} The Caddyfile is not written until it is fixed.`];
  return [];
}

function suggestionsFor(
  role: EntryRole,
  addresses: readonly NetworkAddress[],
  current: readonly string[],
): OriginSuggestion[] {
  const port = role === "power" ? POWER_ORIGIN_PORT : RESTRICTED_ORIGIN_PORT;
  const all: OriginSuggestion[] = [
    ...addresses.map((adapter) => ({ origin: `https://${adapter.address}:${port}`, adapter })),
    { origin: `https://localhost:${port}` },
  ];
  const seen = new Set<string>(current);
  return all.filter((suggestion) => {
    if (seen.has(suggestion.origin)) return false;
    seen.add(suggestion.origin);
    return true;
  });
}

interface ListEdit {
  readonly origins: string[];
  readonly added: OriginSuggestion[];
  readonly changed: boolean;
}

async function editOrigins(
  ui: OpenInBrowserUi,
  deps: OpenInBrowserDeps,
  role: EntryRole,
  current: readonly string[],
  addresses: readonly NetworkAddress[],
): Promise<ListEdit | undefined> {
  const suggestions = suggestionsFor(role, addresses, current);
  const pick = await ui.pickOrigins({ role, current, suggestions });
  if (pick === undefined) return undefined;
  const chosen = new Set(pick.selected);
  const origins = current.filter((origin) => chosen.has(origin));
  const added = suggestions.filter((suggestion) => chosen.has(suggestion.origin));
  origins.push(...added.map((suggestion) => suggestion.origin));
  if (pick.typeMore) {
    const text = await ui.askOrigin("https://", deps.validateOrigin);
    if (text === undefined) return undefined;
    const typed = text.trim();
    if (!origins.includes(typed)) {
      origins.push(typed);
      added.push({ origin: typed });
    }
  }
  const changed =
    origins.length !== current.length || origins.some((origin, i) => origin !== current[i]);
  return { origins, added, changed };
}

function usable(deps: OpenInBrowserDeps, origins: readonly string[]): string[] {
  return origins.filter((origin) => deps.validateOrigin(origin) === undefined);
}

function vpnWarnings(added: readonly OriginSuggestion[]): string[] {
  const notes: string[] = [];
  for (const { adapter } of added) {
    if (adapter === undefined || looksLikeVpn(adapter.name)) continue;
    notes.push(
      `The address ${adapter.address} belongs to the interface "${adapter.name}", which does not look like a VPN. Anyone on that network can reach this origin, so keep the URL to yourself.`,
    );
  }
  return notes;
}

export async function chooseOpenInBrowser(
  ui: OpenInBrowserUi,
  deps: OpenInBrowserDeps,
  read: SettingReader,
): Promise<OpenInBrowserResult> {
  const profile = await ui.pickProfile(describeState(read, deps));
  if (profile === undefined) return { status: "cancelled" };
  if (profile === "keep") return { status: "skipped" };
  const switchTargets: SettingTarget[] =
    profile === "origins" ? [] : [{ key: POWER_ENABLED_KEY, value: profile === "on" }];
  if (profile === "off") {
    return { status: "chosen", targets: switchTargets, notes: [], remote: false };
  }

  const state = effective(read);
  const addresses = deps.listAddresses();
  const power = await editOrigins(ui, deps, "power", state.power, addresses);
  if (power === undefined) return { status: "cancelled" };
  const restricted = await editOrigins(ui, deps, "restricted", state.restricted, addresses);
  if (restricted === undefined) return { status: "cancelled" };

  if (!power.changed && !restricted.changed) {
    if (switchTargets.length === 0) return { status: "skipped" };
    return {
      status: "chosen",
      targets: switchTargets,
      notes: [],
      remote: power.origins.length > 0 || restricted.origins.length > 0,
    };
  }

  const conflict = browserAccessPortConflict({
    power: { origins: usable(deps, power.origins), range: state.powerRange },
    restricted: { origins: usable(deps, restricted.origins), range: state.restrictedRange },
  });
  if (conflict !== undefined) {
    return {
      status: "chosen",
      targets: switchTargets,
      notes: [conflict, ORIGINS_NOT_WRITTEN_NOTE],
      remote: state.power.length > 0 || state.restricted.length > 0,
    };
  }

  const dir = caddyDirOf(state, deps);
  const notes: string[] = [];
  if (power.added.length > 0) notes.push(POWER_REACH_NOTE);
  if (restricted.added.length > 0) {
    notes.push(restrictedAuthNote("dir" in dir ? dir.dir : undefined));
  }
  notes.push(SHARED_NOTE, ...vpnWarnings([...power.added, ...restricted.added]));
  notes.push(...caddyDirNotes(state, deps));

  const targets: SettingTarget[] = [...switchTargets];
  if (power.changed) targets.push({ key: POWER_ORIGINS_KEY, value: power.origins });
  if (restricted.changed) targets.push({ key: RESTRICTED_ORIGINS_KEY, value: restricted.origins });
  return {
    status: "chosen",
    targets,
    notes,
    remote: power.origins.length > 0 || restricted.origins.length > 0,
  };
}
