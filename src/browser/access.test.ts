import { describe, expect, it } from "vitest";
import {
  checkDeviceCredential,
  DEVICE_CREDENTIAL_LIFETIME_MS,
  DEVICE_CREDENTIAL_RENEW_AFTER_MS,
  DEVICE_HEADER,
  issueDeviceCredential,
} from "./access.ts";

const KEY = "access-key-one";
const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DEVICE_ID = "AAAAAAAAAAAAAAAAAAAAAA";

describe("the header", () => {
  it("is the lower-case name of the device header", () => {
    expect(DEVICE_HEADER).toBe("x-pi-device");
  });
});

describe("issuing and checking a device credential", () => {
  it("issues a credential of a device id, the issue time and a signature", () => {
    const credential = issueDeviceCredential(KEY, NOW);

    expect(credential).toMatch(new RegExp(`^[A-Za-z0-9_-]{22}\\.${NOW}\\.[A-Za-z0-9_-]{43}$`));
  });

  it("issues a new device id each time", () => {
    expect(issueDeviceCredential(KEY, NOW)).not.toBe(issueDeviceCredential(KEY, NOW));
  });

  it("takes the device id it is given", () => {
    expect(issueDeviceCredential(KEY, NOW, DEVICE_ID).startsWith(`${DEVICE_ID}.`)).toBe(true);
  });

  it("refuses to issue for something that is not a device id", () => {
    expect(() => issueDeviceCredential(KEY, NOW, "short")).toThrow();
    expect(() => issueDeviceCredential(KEY, NOW, "AAAAAAAAAAAAAAAAAAAA.A")).toThrow();
  });

  it("accepts what it issued, with the same device id and no new credential", () => {
    const credential = issueDeviceCredential(KEY, NOW, DEVICE_ID);

    expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: true, deviceId: DEVICE_ID });
    expect(checkDeviceCredential(KEY, credential, NOW + 10 * MINUTE)).toEqual({
      ok: true,
      deviceId: DEVICE_ID,
    });
  });

  it("refuses a credential with its signature changed", () => {
    const credential = issueDeviceCredential(KEY, NOW, DEVICE_ID);
    const last = credential.at(-1) === "A" ? "B" : "A";
    const tampered = `${credential.slice(0, -1)}${last}`;

    expect(checkDeviceCredential(KEY, tampered, NOW)).toEqual({ ok: false });
  });

  it("refuses a credential with its issue time changed", () => {
    const [id, issued, signature] = issueDeviceCredential(KEY, NOW - 2 * DAY, DEVICE_ID).split(".");
    const later = `${id}.${Number(issued) + 2 * DAY}.${signature}`;

    expect(checkDeviceCredential(KEY, later, NOW)).toEqual({ ok: false });
  });

  it("refuses a credential with its device id changed", () => {
    const [, issued, signature] = issueDeviceCredential(KEY, NOW, DEVICE_ID).split(".");

    expect(
      checkDeviceCredential(KEY, `BBBBBBBBBBBBBBBBBBBBBB.${issued}.${signature}`, NOW),
    ).toEqual({ ok: false });
  });

  it("refuses a credential made with another access key", () => {
    const credential = issueDeviceCredential("access-key-two", NOW, DEVICE_ID);

    expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: false });
  });

  it.each([
    "",
    "not-a-credential",
    "AAAAAAAAAAAAAAAAAAAAAA.123",
    "AAAAAAAAAAAAAAAAAAAAAA.abc.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "short.123.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  ])("refuses a credential of the wrong form: %j", (credential) => {
    expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: false });
  });

  describe("by its age", () => {
    it("refuses a credential issued the whole lifetime ago", () => {
      const credential = issueDeviceCredential(KEY, NOW - DEVICE_CREDENTIAL_LIFETIME_MS, DEVICE_ID);

      expect(DEVICE_CREDENTIAL_LIFETIME_MS).toBe(30 * DAY);
      expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: false });
    });

    it("refuses a credential issued more than the lifetime ago", () => {
      const credential = issueDeviceCredential(KEY, NOW - 31 * DAY, DEVICE_ID);

      expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: false });
    });

    it("accepts a credential issued just inside the lifetime", () => {
      const credential = issueDeviceCredential(
        KEY,
        NOW - DEVICE_CREDENTIAL_LIFETIME_MS + 1,
        DEVICE_ID,
      );

      const check = checkDeviceCredential(KEY, credential, NOW);

      expect(check.ok).toBe(true);
    });

    it("refuses a credential issued in the future", () => {
      const credential = issueDeviceCredential(KEY, NOW + DAY, DEVICE_ID);

      expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({ ok: false });
    });

    it("accepts an issue time a little ahead, for clocks that differ slightly", () => {
      const credential = issueDeviceCredential(KEY, NOW + MINUTE, DEVICE_ID);

      expect(checkDeviceCredential(KEY, credential, NOW)).toEqual({
        ok: true,
        deviceId: DEVICE_ID,
      });
    });

    it("gives a credential a day old or more back as issued again, for the same device", () => {
      const credential = issueDeviceCredential(
        KEY,
        NOW - DEVICE_CREDENTIAL_RENEW_AFTER_MS,
        DEVICE_ID,
      );

      const check = checkDeviceCredential(KEY, credential, NOW);

      expect(DEVICE_CREDENTIAL_RENEW_AFTER_MS).toBe(DAY);
      expect(check.ok).toBe(true);
      if (!check.ok) return;
      expect(check.deviceId).toBe(DEVICE_ID);
      expect(check.renewed).toBeDefined();
      expect(check.renewed!.startsWith(`${DEVICE_ID}.${NOW}.`)).toBe(true);
      expect(checkDeviceCredential(KEY, check.renewed, NOW)).toEqual({
        ok: true,
        deviceId: DEVICE_ID,
      });
    });

    it("gives the renewed credential the full lifetime again", () => {
      const credential = issueDeviceCredential(KEY, NOW - 29 * DAY, DEVICE_ID);

      const check = checkDeviceCredential(KEY, credential, NOW);

      expect(check.ok && check.renewed).toBeTruthy();
      const renewed = check.ok ? check.renewed : undefined;
      expect(checkDeviceCredential(KEY, renewed, NOW + 29 * DAY).ok).toBe(true);
    });

    it("gives no new credential to one that is less than a day old", () => {
      const credential = issueDeviceCredential(KEY, NOW - DAY + 1, DEVICE_ID);

      const check = checkDeviceCredential(KEY, credential, NOW);

      expect(check).toEqual({ ok: true, deviceId: DEVICE_ID });
      expect(check).not.toHaveProperty("renewed");
    });
  });

  describe("without a key or a credential", () => {
    const credential = issueDeviceCredential(KEY, NOW, DEVICE_ID);

    it("refuses when there is no access key", () => {
      expect(checkDeviceCredential(undefined, credential, NOW)).toEqual({ ok: false });
      expect(checkDeviceCredential("", credential, NOW)).toEqual({ ok: false });
    });

    it("refuses when there is no credential", () => {
      expect(checkDeviceCredential(KEY, undefined, NOW)).toEqual({ ok: false });
      expect(checkDeviceCredential(KEY, "", NOW)).toEqual({ ok: false });
    });
  });
});
