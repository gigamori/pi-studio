import { describe, expect, it } from "vitest";
import {
  isDevicePath,
  normalizeMsysPath,
  parseCygdrivePrefix,
  parseMountOutput,
  type MountEntry,
} from "./msys-path.ts";

const REAL_MOUNT_TEXT = [
  "C:/Program Files/Git on / type ntfs (binary,noacl,auto)",
  "C:/Program Files/Git/usr/bin on /bin type ntfs (binary,noacl,auto)",
  "C:/Users/dev/AppData/Local/Temp on /tmp type ntfs (binary,noacl,posix=0,usertemp)",
  "C: on /c type ntfs (binary,noacl,posix=0,user,noumount,auto)",
].join("\n");

const REAL_CYGDRIVE_P_TEXT = [
  "Prefix               Type         Flags",
  "/                    user         binmode",
].join("\n");

describe("parseMountOutput", () => {
  it("parses the real measured table (4 entries, root present)", () => {
    const entries = parseMountOutput(REAL_MOUNT_TEXT);
    expect(entries).not.toBeNull();
    expect(entries).toEqual([
      { win: "C:/Program Files/Git", posix: "/", fstype: "ntfs", opts: "binary,noacl,auto" },
      {
        win: "C:/Program Files/Git/usr/bin",
        posix: "/bin",
        fstype: "ntfs",
        opts: "binary,noacl,auto",
      },
      {
        win: "C:/Users/dev/AppData/Local/Temp",
        posix: "/tmp",
        fstype: "ntfs",
        opts: "binary,noacl,posix=0,usertemp",
      },
      {
        win: "C:",
        posix: "/c",
        fstype: "ntfs",
        opts: "binary,noacl,posix=0,user,noumount,auto",
      },
    ]);
  });

  it("handles a win-side path containing spaces without mis-splitting on ' on '", () => {
    const entries = parseMountOutput("C:/Program Files/Git on / type ntfs (binary,noacl,auto)");
    expect(entries?.[0]?.win).toBe("C:/Program Files/Git");
    expect(entries?.[0]?.posix).toBe("/");
  });

  it("tolerates the '---' separator line used when mount and mount -p are run together", () => {
    const combined = `${REAL_MOUNT_TEXT}\n---pi-studio-mount-p---\n${REAL_CYGDRIVE_P_TEXT}`;
    const entries = parseMountOutput(combined);
    expect(entries).not.toBeNull();
    expect(entries).toHaveLength(4);
  });

  it("returns null when there is no root '/' mount", () => {
    const entries = parseMountOutput(
      "C:/Program Files/Git/usr/bin on /bin type ntfs (binary,noacl,auto)",
    );
    expect(entries).toBeNull();
  });

  it("returns null when empty/garbage input", () => {
    expect(parseMountOutput("")).toBeNull();
    expect(parseMountOutput("not mount output at all")).toBeNull();
  });

  it("R-H2/defense-in-depth: rejects a table whose root entry is not a Windows path (WSL/Linux mount shape)", () => {
    const linuxLike = "/dev/sda1 on / type ext4 (rw,relatime)";
    expect(parseMountOutput(linuxLike)).toBeNull();
  });

  it("accepts a root entry that is a UNC win path", () => {
    const entries = parseMountOutput("//server/share on / type ntfs (binary,noacl,auto)");
    expect(entries).not.toBeNull();
  });
});

describe("parseCygdrivePrefix", () => {
  it("parses the real measured mount -p output", () => {
    expect(parseCygdrivePrefix(REAL_CYGDRIVE_P_TEXT)).toBe("/");
  });

  it("parses a Cygwin-style /cygdrive prefix", () => {
    const text = [
      "Prefix               Type         Flags",
      "/cygdrive            user         binmode",
    ].join("\n");
    expect(parseCygdrivePrefix(text)).toBe("/cygdrive");
  });

  it("returns null when the header row is absent", () => {
    expect(parseCygdrivePrefix("garbage\nmore garbage")).toBeNull();
  });

  it("returns null when the header row has no following row", () => {
    expect(parseCygdrivePrefix("Prefix               Type         Flags")).toBeNull();
  });
});

describe("isDevicePath (R-H1)", () => {
  it("recognizes the standard bash redirect targets", () => {
    expect(isDevicePath("/dev/null")).toBe(true);
    expect(isDevicePath("/dev/stdout")).toBe(true);
    expect(isDevicePath("/dev/stderr")).toBe(true);
    expect(isDevicePath("/dev/tty")).toBe(true);
  });

  it("does not match arbitrary /dev/* paths or unrelated paths", () => {
    expect(isDevicePath("/dev/sda1")).toBe(false);
    expect(isDevicePath("/c/Users/dev/x")).toBe(false);
    expect(isDevicePath("nul")).toBe(false);
  });
});

describe("normalizeMsysPath — against the measured table (git bash, cygdrive prefix '/')", () => {
  const mounts = parseMountOutput(REAL_MOUNT_TEXT) as MountEntry[];
  const cygdrivePrefix = "/";
  const norm = (p: string) => normalizeMsysPath(p, mounts, cygdrivePrefix);

  it("passes through non-POSIX-absolute forms unchanged (already win32, relative, or ~)", () => {
    expect(norm("C:\\Users\\dev\\x")).toBe("C:\\Users\\dev\\x");
    expect(norm("C:/Users/dev/x")).toBe("C:/Users/dev/x");
    expect(norm("rel/x.ts")).toBe("rel/x.ts");
    expect(norm("~/x")).toBe("~/x");
  });

  it("/c/Users/dev/x -> C:/Users/dev/x (cygdrive rule, matches measured)", () => {
    expect(norm("/c/Users/dev/x")).toBe("C:/Users/dev/x");
  });

  it("/c and /c/ -> C:/ (bare drive)", () => {
    expect(norm("/c")).toBe("C:/");
    expect(norm("/c/")).toBe("C:/");
  });

  it("/C/Users -> C:/Users (drive letter case-insensitive)", () => {
    expect(norm("/C/Users")).toBe("C:/Users");
  });

  it("/d/x and /z/x convert even though neither drive is mounted (generative rule, R-L2)", () => {
    expect(norm("/d/x")).toBe("D:/x");
    expect(norm("/z/x")).toBe("Z:/x");
  });

  it("/foo/bar -> root-mount fallback (Git install dir), matches measured F2 danger case", () => {
    expect(norm("/foo/bar")).toBe("C:/Program Files/Git/foo/bar");
  });

  it("/usr/bin -> root-mount fallback (no dedicated /usr/bin mount entry)", () => {
    expect(norm("/usr/bin")).toBe("C:/Program Files/Git/usr/bin");
  });

  it("/bin/x -> dedicated /bin mount (longest-prefix beats root fallback)", () => {
    expect(norm("/bin/x")).toBe("C:/Program Files/Git/usr/bin/x");
  });

  it("/tmp/x -> dedicated usertemp mount", () => {
    expect(norm("/tmp/x")).toBe("C:/Users/dev/AppData/Local/Temp/x");
  });

  it("/proc/x -> null (pseudo-filesystem, not convertible)", () => {
    expect(norm("/proc/x")).toBeNull();
    expect(norm("/proc")).toBeNull();
  });

  it("/cygdrive/c/x -> root-mount fallback, NOT drive-converted (this machine's prefix is '/', not '/cygdrive')", () => {
    expect(norm("/cygdrive/c/x")).toBe("C:/Program Files/Git/cygdrive/c/x");
  });

  it("/mnt/c/x -> root-mount fallback, NOT drive-converted (same reasoning)", () => {
    expect(norm("/mnt/c/x")).toBe("C:/Program Files/Git/mnt/c/x");
  });

  it("UNC //server/share/x passes through unchanged", () => {
    expect(norm("//server/share/x")).toBe("//server/share/x");
  });

  it("root '/' alone", () => {
    expect(norm("/")).toBe("C:/Program Files/Git/");
  });
});

describe("normalizeMsysPath — Cygwin-style cygdrive prefix ('/cygdrive')", () => {
  const mounts: MountEntry[] = [
    { win: "C:/cygwin64", posix: "/", fstype: "ntfs", opts: "" },
    { win: "C:", posix: "/cygdrive/c", fstype: "ntfs", opts: "" },
  ];
  const cygdrivePrefix = "/cygdrive";
  const norm = (p: string) => normalizeMsysPath(p, mounts, cygdrivePrefix);

  it("/cygdrive/c/x -> C:/x (drive rule under the /cygdrive prefix)", () => {
    expect(norm("/cygdrive/c/x")).toBe("C:/x");
  });

  it("/c/x -> root-mount fallback, NOT drive-converted (bare /c/ is not this fstab's cygdrive form)", () => {
    expect(norm("/c/x")).toBe("C:/cygwin64/c/x");
  });

  it("/home/x -> root-mount fallback", () => {
    expect(norm("/home/x")).toBe("C:/cygwin64/home/x");
  });
});

describe("normalizeMsysPath — device paths are the caller's responsibility, not normalizeMsysPath's", () => {
  it("does NOT special-case /dev/null itself — normalizes it like any other absolute path (caller must pre-filter via isDevicePath)", () => {
    const mounts = parseMountOutput(REAL_MOUNT_TEXT) as MountEntry[];
    expect(normalizeMsysPath("/dev/null", mounts, "/")).toBe("C:/Program Files/Git/dev/null");
  });
});
