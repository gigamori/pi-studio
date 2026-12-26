// restricted.ts — what the front (the reverse proxy that authenticates the members) and a Restricted
// access server agree on (Browser Access). The front takes out the X-Pi-* headers a client sent,
// then adds its own: the front proof, the member's id, and the workspaces the member may use. The
// server only checks them: a header that is missing, repeated or not of its form refuses the
// request, and nothing is mended to make it pass. No vscode import.

/** The front proof: the value of `<agentDir>/web-host/front-secret` (web-host-directory.ts). */
export const FRONT_HEADER = "x-pi-front";
/** The member's id. */
export const USER_HEADER = "x-pi-user";
/** The workspaces the member may use: workspace ids separated by spaces, or "*" for all of them. */
export const WORKSPACES_HEADER = "x-pi-workspaces";

/** A member's id: 1 to 128 of these characters, as the front sends it. */
export const USER_ID_PATTERN = /^[A-Za-z0-9._@+-]{1,128}$/;

/** A workspace id (workspaceIdOf in web-host-directory.ts): 20 lowercase letters and digits. */
export const WORKSPACE_ID_PATTERN = /^[a-z0-9]{20}$/;

/**
 * The fixed text a Restricted access server answers on IDENTITY_PATH (server.ts), so the front sends
 * the members' requests only to a server of this feature. Power access answers another text.
 */
export const RESTRICTED_IDENTITY_TEXT = "pi-studio-restricted-access";

/** The workspaces a member may use: every one, or those ids. */
export type MemberWorkspaces = "*" | readonly string[];

/** Who a request or a connection of Restricted access comes from, as the front said. */
export interface Member {
  readonly user: string;
  readonly workspaces: MemberWorkspaces;
  /** The origin of the members' entry the request came through. */
  readonly origin: string;
}

/**
 * The workspaces of a WORKSPACES_HEADER value: "*", or one or more workspace ids separated by spaces
 * or tabs. Undefined for anything else (empty, an id not of its form, "*" among ids).
 */
export function parseMemberWorkspaces(value: string): MemberWorkspaces | undefined {
  const parts = value.split(/[ \t]+/).filter((part) => part.length > 0);
  if (parts.length === 1 && parts[0] === "*") return "*";
  if (parts.length === 0 || !parts.every((part) => WORKSPACE_ID_PATTERN.test(part))) {
    return undefined;
  }
  return parts;
}

/** How long a member's page stays connected before it signs in again, when nothing else is set. */
export const DEFAULT_REAUTH_SECONDS = 900;
/** The shortest time pi.browserAccess.restricted.reauthSeconds may set. */
export const MIN_REAUTH_SECONDS = 60;

/**
 * The time of a pi.browserAccess.restricted.reauthSeconds value, in milliseconds: a number of
 * seconds from 60 up (less counts as 60); anything that is not a finite number gives the default.
 */
export function reauthMsOf(seconds: unknown): number {
  if (typeof seconds !== "number" || !Number.isFinite(seconds))
    return DEFAULT_REAUTH_SECONDS * 1000;
  return Math.max(Math.floor(seconds), MIN_REAUTH_SECONDS) * 1000;
}

/** Whether `workspaces` lets the member use workspace `workspaceId`. */
export function memberMayUse(workspaces: MemberWorkspaces, workspaceId: string): boolean {
  return workspaces === "*" || workspaces.includes(workspaceId);
}
