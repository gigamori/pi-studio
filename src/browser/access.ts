// access.ts — the credentials of Browser Access, Power access, that the extension windows' servers
// check (server.ts). No vscode import, no file access: the caller passes the access key.
//
// A device credential is what a browser keeps (its localStorage, so one per origin) after it
// brought the access key once: a device id and the time it was issued, signed with an HMAC keyed by
// the access key. The servers keep no list of devices: any server that reads the access key can
// check one, and making the access key again makes every credential fail at once.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** The request header a page sends its device credential in, and the reply header of a new one. */
export const DEVICE_HEADER = "x-pi-device";

/** How long a device credential works from when it was issued (30 days). */
export const DEVICE_CREDENTIAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** A credential used this long after it was issued is issued again (1 day). */
export const DEVICE_CREDENTIAL_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

/** How far in the future an issue time may be (clock steps between servers on one PC). */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const CREDENTIAL_PATTERN = /^([A-Za-z0-9_-]{22})\.([0-9]{1,15})\.([A-Za-z0-9_-]{43})$/;

function sign(accessKey: string, deviceId: string, issuedAt: number): string {
  return createHmac("sha256", accessKey)
    .update(`pi-studio-device:${deviceId}.${issuedAt}`)
    .digest("base64url");
}

function equal(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** A new device credential: a new device id unless `deviceId` is given, issued at `now`. */
export function issueDeviceCredential(
  accessKey: string,
  now: number,
  deviceId: string = randomBytes(16).toString("base64url"),
): string {
  if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error("Not a device id");
  const issuedAt = Math.floor(now);
  return `${deviceId}.${issuedAt}.${sign(accessKey, deviceId, issuedAt)}`;
}

/** What checking a device credential found. */
export type DeviceCheck =
  | { readonly ok: false }
  | {
      readonly ok: true;
      readonly deviceId: string;
      /** The same device's credential issued again, when the given one is a day old or more. */
      readonly renewed?: string;
    };

/**
 * Check `credential` against `accessKey` at `now`: signed with this key, issued no more than 30
 * days ago and not in the future. A credential a day old or more comes back issued again.
 */
export function checkDeviceCredential(
  accessKey: string | undefined,
  credential: string | undefined,
  now: number,
): DeviceCheck {
  if (!accessKey || !credential) return { ok: false };
  const m = CREDENTIAL_PATTERN.exec(credential);
  if (!m) return { ok: false };
  const deviceId = m[1]!;
  const issuedAt = Number(m[2]);
  if (!equal(m[3]!, sign(accessKey, deviceId, issuedAt))) return { ok: false };
  const age = now - issuedAt;
  if (age < -CLOCK_SKEW_MS || age >= DEVICE_CREDENTIAL_LIFETIME_MS) return { ok: false };
  return age >= DEVICE_CREDENTIAL_RENEW_AFTER_MS
    ? { ok: true, deviceId, renewed: issueDeviceCredential(accessKey, now, deviceId) }
    : { ok: true, deviceId };
}
