// browser-caddyfile.ts — the Caddyfile pi-studio writes as Caddyfile.generated in the Caddy directory
// (browser-caddy-files.ts), which "Pi: Browser Access: Create Caddyfile" also opens. Caddy serves
// two entries, each on ports of its own: the admin's (Power access, the origins of
// pi.browserAccess.power.origins) and the members' (Restricted access, the origins of
// pi.browserAccess.restricted.origins). Each sends "/p/<port>/" to the chat server on that port of
// its own range (src/browser/server.ts).
//
// Each port of a range has a route of its own to the same port on 127.0.0.1. No upstream is taken
// from the request: a route that read the port from the path would let anyone who reaches Caddy
// through to any local port. Every route, and the entry level ("/" and the paths next to it), goes
// only to a port whose server answers "/.pi-studio" with its feature's fixed text: an active health
// check, which counts an upstream as down until it has passed, so a device's credential, a
// member's chat or the front secret never reaches another program that happens to listen in the
// range, nor a server of the other feature. A program that takes a port of the range first and
// copies the text is not stopped by any of this (docs/manual security.md says so).
//
// The members' site drops the X-Pi-Front, X-Pi-User and X-Pi-Workspaces headers a client sends,
// then runs the admin's authentication file (restricted-auth.caddy), which sets the variables
// pi_user and pi_workspaces. While either is empty the site answers 403 to everything. Only its
// routes add the front secret and those two values to what they forward; the admin's site adds
// none of them.

import {
  ENTRY_API_PREFIX,
  ENTRY_LEVEL_PATHS,
  IDENTITY_PATH,
  IDENTITY_TEXT,
} from "./browser/server.ts";
import {
  FRONT_HEADER,
  RESTRICTED_IDENTITY_TEXT,
  USER_HEADER,
  WORKSPACES_HEADER,
} from "./browser/restricted.ts";

/** The ports and the origins of one entry. */
export interface CaddyEntry {
  /** The origins to serve, as checked by the caller (scheme, host and port only). */
  readonly origins: readonly string[];
  readonly portBase: number;
  readonly portCount: number;
}

/** The members' entry: also the front secret and where the admin's authentication file is. */
export interface CaddyRestrictedEntry extends CaddyEntry {
  /** The value of `<agentDir>/web-host/front-secret`, which the members' routes forward. */
  readonly frontSecret: string;
  /** The front secret's file, named in the head (never its value). */
  readonly frontSecretFile: string;
  /** The admin's authentication file, which the members' site imports. */
  readonly authFile: string;
}

export interface CaddyfileOptions {
  /** The admin's entry; undefined when it has no origin. */
  readonly power: CaddyEntry | undefined;
  /** The members' entry; undefined when it has no origin. */
  readonly restricted: CaddyRestrictedEntry | undefined;
}

/** The variables the authentication file sets, which the members' routes forward. */
export const USER_VARIABLE = "pi_user";
export const WORKSPACES_VARIABLE = "pi_workspaces";

/** What the opened copy shows in place of the front secret. */
export const HIDDEN_FRONT_SECRET = "(hidden)";

/** "x-pi-front" as Caddy's own spelling of a header name, "X-Pi-Front". */
function headerName(name: string): string {
  return name.replace(
    /(^|-)([a-z])/g,
    (_, dash: string, letter: string) => dash + letter.toUpperCase(),
  );
}

/** Every header the members' routes set: a client's own is dropped first, on both entries. */
const MEMBER_HEADERS = [FRONT_HEADER, USER_HEADER, WORKSPACES_HEADER].map(headerName);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A path as one quoted Caddyfile token, with forward slashes. */
function quotedPath(file: string): string {
  return `"${file.replace(/\\/g, "/").replace(/"/g, '\\"')}"`;
}

/**
 * The authentication file as an import that a missing file does not fail: a "?" for the last
 * character of the name makes it a glob (Caddy takes one "?" but no "[...]"), and a glob that
 * matches nothing imports nothing, so the admin's entry still starts and the members' entry
 * refuses everyone. A path that holds a glob character of its own is imported as it is.
 */
function authImport(file: string): string {
  const forward = file.replace(/\\/g, "/");
  if (/[*?[\]]/.test(forward) || forward.length === 0) return quotedPath(file);
  return quotedPath(`${forward.slice(0, -1)}?`);
}

function ports(entry: CaddyEntry): number[] {
  return Array.from({ length: entry.portCount }, (_, i) => entry.portBase + i);
}

/** The health check that keeps a route to servers that answer with `identity`. */
function healthCheck(identity: string, indent: string): string[] {
  return [
    `${indent}lb_try_duration 5s`,
    `${indent}health_uri ${IDENTITY_PATH}`,
    `${indent}health_body ^${escapeRegex(identity)}$`,
    `${indent}health_interval 5s`,
    `${indent}health_timeout 2s`,
    `${indent}health_headers {`,
    `${indent}\tHost {http.reverse_proxy.active.target_upstream}`,
    `${indent}}`,
  ];
}

/** The paths of the entry level as matcher arguments; a prefix ends in "*". */
function entryPaths(paths: readonly string[]): string {
  return paths.map((p) => (p === ENTRY_API_PREFIX ? `${p}*` : p)).join(" ");
}

interface RouteOptions {
  readonly identity: string;
  /** The header_up lines (without indent) every route of the entry adds. */
  readonly headersUp: readonly string[];
  readonly entryLevel: readonly string[];
  readonly listComment: string;
}

/** The routes of one entry: each port to itself, the entry level, and 404 for the rest. */
function routes(entry: CaddyEntry, options: RouteOptions, indent: string): string[] {
  const inner = `${indent}\t\t`;
  const upstreamBody = [
    ...options.headersUp.map((line) => `${inner}${line}`),
    ...healthCheck(options.identity, inner),
  ];
  const lines: string[] = [];
  for (const port of ports(entry)) {
    lines.push(
      `${indent}handle /p/${port}/* {`,
      `${indent}\treverse_proxy 127.0.0.1:${port} {`,
      ...upstreamBody,
      `${indent}\t}`,
      `${indent}}`,
    );
  }
  lines.push(
    "",
    `${indent}# ${options.listComment}`,
    `${indent}@entry path ${entryPaths(options.entryLevel)}`,
    `${indent}handle @entry {`,
    `${indent}\treverse_proxy ${ports(entry)
      .map((port) => `127.0.0.1:${port}`)
      .join(" ")} {`,
    `${inner}lb_policy first`,
    ...upstreamBody,
    `${indent}\t}`,
    `${indent}}`,
    "",
    `${indent}handle {`,
    `${indent}\trespond 404`,
    `${indent}}`,
  );
  return lines;
}

function siteOpening(origin: string): string[] {
  const lines = [`${origin} {`];
  if (origin.startsWith("https:")) lines.push("\ttls internal");
  lines.push(
    "",
    "\t# The address Caddy listens on is set by default_bind in the Caddyfile that imports this one.",
    "",
  );
  return lines;
}

function dropMemberHeaders(indent: string): string[] {
  return MEMBER_HEADERS.map((name) => `${indent}request_header -${name}`);
}

function powerSite(origin: string, entry: CaddyEntry): string {
  return [
    ...siteOpening(origin),
    "\t# The admin's entry (Power access). The keys in its URLs are 256-bit random; it never forwards",
    "\t# the members' headers, and drops a client's own.",
    ...dropMemberHeaders("\t"),
    "",
    ...routes(
      entry,
      {
        identity: IDENTITY_TEXT,
        headersUp: [],
        entryLevel: ENTRY_LEVEL_PATHS,
        listComment:
          "The entry page, its sign-in API and the list of the windows, from a server that says it is a window's chat server.",
      },
      "\t",
    ),
    "}",
  ].join("\n");
}

function restrictedSite(origin: string, entry: CaddyRestrictedEntry): string {
  const indent = "\t\t";
  return [
    ...siteOpening(origin),
    "\t# The members' entry (Restricted access). In this order: drop the headers a client sends under",
    "\t# the names the chat servers trust, sign the member in with the admin's file, refuse anyone it",
    `\t# leaves without ${USER_VARIABLE} or ${WORKSPACES_VARIABLE}, then forward with the front secret.`,
    "\troute {",
    ...dropMemberHeaders(indent),
    "",
    `${indent}import ${authImport(entry.authFile)}`,
    "",
    `${indent}@anonymous vars ${USER_VARIABLE} ""`,
    `${indent}respond @anonymous 403`,
    `${indent}@unauthorized vars ${WORKSPACES_VARIABLE} ""`,
    `${indent}respond @unauthorized 403`,
    "",
    ...routes(
      entry,
      {
        identity: RESTRICTED_IDENTITY_TEXT,
        headersUp: [
          `header_up ${headerName(FRONT_HEADER)} "${entry.frontSecret}"`,
          `header_up ${headerName(USER_HEADER)} {vars.${USER_VARIABLE}}`,
          `header_up ${headerName(WORKSPACES_HEADER)} {vars.${WORKSPACES_VARIABLE}}`,
        ],
        entryLevel: ["/", IDENTITY_PATH],
        listComment:
          "The list of the workspaces this member may use, from a server that says it serves Restricted access.",
      },
      indent,
    ),
    "\t}",
    "}",
  ].join("\n");
}

function rangeText(entry: CaddyEntry): string {
  return `${entry.portBase}-${entry.portBase + entry.portCount - 1}`;
}

/** The Caddyfile for both entries, as the settings are now (no record of who wrote it). */
export function buildCaddyfile(options: CaddyfileOptions): string {
  const { power, restricted } = options;
  const head = [
    "# Caddyfile for pi-studio's Browser Access. pi-studio makes it from these settings:",
    `#   pi.browserAccess.power.origins = ${power ? power.origins.join(", ") : "(none)"}`,
    ...(power ? [`#   pi.browserAccess.power.portRange = ${rangeText(power)}`] : []),
    `#   pi.browserAccess.restricted.origins = ${restricted ? restricted.origins.join(", ") : "(none)"}`,
    ...(restricted
      ? [
          `#   pi.browserAccess.restricted.portRange = ${rangeText(restricted)}`,
          `# and the front secret in ${restricted.frontSecretFile.replace(/\\/g, "/")}, which this file`,
          "# holds: whoever reads it can pass as the members' entry to a chat server, so keep it to yourself.",
          `# The members sign in through ${restricted.authFile.replace(/\\/g, "/")}, which is yours.`,
        ]
      : []),
    "# pi-studio writes it again as Caddyfile.generated in the Caddy directory",
    "# (pi.browserAccess.caddyDir) when one of them changes. A running Caddy keeps the routes it",
    "# started with: restart it then (ask the agent: /skill:pi-studio-caddy). Change the settings,",
    "# not this file.",
  ].join("\n");
  const sites = [
    ...(power ? power.origins.map((origin) => powerSite(origin, power)) : []),
    ...(restricted ? restricted.origins.map((origin) => restrictedSite(origin, restricted)) : []),
  ];
  return `${[head, ...sites].join("\n\n")}\n`;
}

/** `content` with the front secret hidden, for a copy that is shown or kept by an editor. */
export function hideFrontSecret(content: string, frontSecret: string | undefined): string {
  if (frontSecret === undefined || frontSecret === "") return content;
  return content.split(frontSecret).join(HIDDEN_FRONT_SECRET);
}

/** The template of the admin's authentication file: it lets nobody in. */
export function authFileTemplate(): string {
  return [
    "# restricted-auth.caddy: how the members' entry of pi-studio's Browser Access (Restricted access)",
    "# signs a member in. Caddyfile.generated imports it inside the members' site, after it has dropped",
    `# the ${MEMBER_HEADERS.join(", ")} headers a client sent. pi-studio put it here because it`,
    "# was missing and never writes it again: it is yours.",
    "#",
    "# It has to sign the member in, then set two variables:",
    `#   ${USER_VARIABLE}        the member's ID: 1 to 128 of the letters A-Z a-z, the digits and . _ @ + -`,
    `#   ${WORKSPACES_VARIABLE}  the IDs of the workspaces the member may use, separated by spaces, or *`,
    "#                  for every workspace",
    "# Take both from what the sign-in decided (such as {http.auth.user.id}), never from a header, a",
    "# query or a cookie the client sent. While either is empty, the members' entry answers 403 to",
    "# everything. As it is, this file sets neither, so it lets nobody in.",
    "#",
    "# An example with passwords (`caddy hash-password` prints the hash of one):",
    "#",
    "# basic_auth {",
    "# \talice <hash>",
    "# \tbob <hash>",
    "# }",
    `# map {http.auth.user.id} {${WORKSPACES_VARIABLE}_of_member} {`,
    "# \talice *",
    '# \tbob "<workspace ID> <workspace ID>"',
    '# \tdefault ""',
    "# }",
    `# vars ${USER_VARIABLE} {http.auth.user.id}`,
    `# vars ${WORKSPACES_VARIABLE} {${WORKSPACES_VARIABLE}_of_member}`,
    "#",
    "# Restart Caddy after a change: a running Caddy keeps the file it started with, and the restart",
    "# also closes the connections of a member you took out.",
    "",
  ].join("\n");
}
