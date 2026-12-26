import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createSharedHostPolicy, sharedClosedDirectories } from "./core/shared-host-policy.ts";
import {
  AUDIT_DIR_SETTING,
  authorizedHosts,
  defaultAuditDirOf,
  ensureFrontSecret,
  frontSecretFileOf,
  frontSecretReader,
  liveHosts,
  readFrontSecret,
  removeHostRecord,
  renewFrontSecret,
  resolveAuditDir,
  webHostFolderOf,
  workspaceIdOf,
  writeHostRecord,
  type HostRecord,
} from "./web-host-directory.ts";

const A = "0123456789abcdefabcd";
const B = "abcdefabcd0123456789";
const C = "fedcba9876543210fedc";

describe("the front proof", () => {
  let agentDir: string;

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-host-dir-"));
  });

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  it("is made once as 256 random bits in base64url, under web-host/front-secret", () => {
    const made = ensureFrontSecret(agentDir);

    expect(made).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(frontSecretFileOf(agentDir)).toBe(path.join(agentDir, "web-host", "front-secret"));
    expect(fs.readFileSync(frontSecretFileOf(agentDir), "utf8")).toBe(made);
    expect(ensureFrontSecret(agentDir)).toBe(made);
    expect(readFrontSecret(agentDir)).toBe(made);
  });

  it.skipIf(process.platform === "win32")("is readable by its owner only on POSIX", () => {
    ensureFrontSecret(agentDir);
    expect(fs.statSync(frontSecretFileOf(agentDir)).mode & 0o777).toBe(0o600);
    renewFrontSecret(agentDir);
    expect(fs.statSync(frontSecretFileOf(agentDir)).mode & 0o777).toBe(0o600);
  });

  it("keeps the value another window made first", () => {
    fs.mkdirSync(webHostFolderOf(agentDir), { recursive: true });
    fs.writeFileSync(frontSecretFileOf(agentDir), "theirs");

    expect(ensureFrontSecret(agentDir, () => "mine")).toBe("theirs");
  });

  it("makes an empty file again", () => {
    fs.mkdirSync(webHostFolderOf(agentDir), { recursive: true });
    fs.writeFileSync(frontSecretFileOf(agentDir), "");

    expect(ensureFrontSecret(agentDir, () => "mine")).toBe("mine");
    expect(readFrontSecret(agentDir)).toBe("mine");
  });

  it("is made again over the old one, leaving no other file", () => {
    const old = ensureFrontSecret(agentDir);
    const renewed = renewFrontSecret(agentDir);

    expect(renewed).not.toBe(old);
    expect(renewed).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(readFrontSecret(agentDir)).toBe(renewed);
    expect(fs.readdirSync(webHostFolderOf(agentDir))).toEqual(["front-secret"]);
  });

  it("is read by the reader as the file holds it, and as none while it is missing, empty or not a file", () => {
    const read = frontSecretReader(agentDir);
    expect(read()).toBeUndefined();

    const made = ensureFrontSecret(agentDir);
    expect(read()).toBe(made);
    expect(read()).toBe(made);

    const renewed = renewFrontSecret(agentDir);
    expect(read()).toBe(renewed);

    fs.writeFileSync(frontSecretFileOf(agentDir), "");
    expect(read()).toBeUndefined();

    fs.rmSync(frontSecretFileOf(agentDir));
    expect(read()).toBeUndefined();

    fs.mkdirSync(frontSecretFileOf(agentDir));
    expect(read()).toBeUndefined();
  });

  it("lies in a directory no member path may reach", () => {
    const closed = sharedClosedDirectories({
      agentDir,
      caddyDir: path.join(agentDir, "caddy"),
      sharedDataDir: path.join(agentDir, "pi-studio-web", "shared"),
      sessionDirs: [],
    });
    const file = path.resolve(frontSecretFileOf(agentDir));

    expect(closed.some((dir) => file.startsWith(dir + path.sep))).toBe(true);
  });
});

describe("workspaceIdOf", () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "web-host-ws-"));
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const sha = (text: string): string =>
    createHash("sha256").update(text).digest("hex").slice(0, 20);

  it("is the first 20 characters of the sha256 of the real path, lowercased on Windows only", () => {
    const real = fs.realpathSync.native(folder);

    expect(workspaceIdOf(folder, "win32")).toBe(sha(real.toLowerCase()));
    expect(workspaceIdOf(folder, "linux")).toBe(sha(real));
    expect(workspaceIdOf(folder)).toMatch(/^[a-z0-9]{20}$/);
  });

  it("is the same for a path that names the folder another way", () => {
    expect(workspaceIdOf(path.join(folder, "."))).toBe(workspaceIdOf(folder));
  });

  it.runIf(process.platform === "win32")("is the same for a path that differs in case only", () => {
    expect(workspaceIdOf(folder.toUpperCase())).toBe(workspaceIdOf(folder));
  });

  it("fails for a folder that is not there", () => {
    expect(() => workspaceIdOf(path.join(folder, "missing"))).toThrow();
  });
});

describe("the records of the Restricted access servers", () => {
  let agentDir: string;

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-host-records-"));
  });

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  it("lists the live ones by port, removes the dead and skips what is not a record", () => {
    writeHostRecord(agentDir, { pid: 30, port: 8203, workspaceId: C, workspace: "charlie" });
    writeHostRecord(agentDir, { pid: 10, port: 8201, workspaceId: A, workspace: "alpha" });
    writeHostRecord(agentDir, { pid: 20, port: 8202, workspaceId: B });
    const hosts = path.join(agentDir, "web-host", "hosts");
    fs.writeFileSync(path.join(hosts, "40.json"), "{not json");
    fs.writeFileSync(
      path.join(hosts, "50.json"),
      JSON.stringify({ pid: 50, port: 8205, workspaceId: "../x" }),
    );

    const live = liveHosts(agentDir, (pid) => pid !== 30);

    expect(live).toEqual([
      { pid: 10, port: 8201, workspaceId: A, workspace: "alpha" },
      { pid: 20, port: 8202, workspaceId: B },
    ]);
    expect(fs.existsSync(path.join(hosts, "30.json"))).toBe(false);
    expect(fs.existsSync(path.join(hosts, "40.json"))).toBe(true);
  });

  it("removes a record, and lists none without the folder", () => {
    expect(liveHosts(agentDir)).toEqual([]);
    writeHostRecord(agentDir, { pid: 10, port: 8201, workspaceId: A });
    removeHostRecord(agentDir, 10);
    removeHostRecord(agentDir, 10);

    expect(liveHosts(agentDir, () => true)).toEqual([]);
  });

  it("keeps for a member only the workspaces the member may use", () => {
    const hosts: HostRecord[] = [
      { pid: 10, port: 8201, workspaceId: A, workspace: "alpha" },
      { pid: 20, port: 8202, workspaceId: B, workspace: "bravo" },
      { pid: 30, port: 8203, workspaceId: C },
    ];

    expect(authorizedHosts(hosts, [C, A]).map((h) => h.workspaceId)).toEqual([A, C]);
    expect(authorizedHosts(hosts, "*")).toEqual(hosts);
    expect(authorizedHosts(hosts, ["0000000000aaaaaaaaaa"])).toEqual([]);
  });
});

describe("the audit directory", () => {
  const winAgent = "C:\\Users\\a\\.pi\\agent";
  const winHome = "C:\\Users\\a";

  it("is under web-host/audit/<workspace id> when the workspace names none", () => {
    const fallback = { dir: path.join("/agent", "web-host", "audit", A) };
    for (const value of [undefined, null, "", "   "]) {
      expect(resolveAuditDir(value, "/agent", A), String(value)).toEqual(fallback);
    }
    expect(defaultAuditDirOf("/agent", A)).toBe(fallback.dir);
    expect(AUDIT_DIR_SETTING).toBe("pi.browserAccess.restricted.auditDir");
  });

  it("takes an absolute path and one that starts with ~", () => {
    expect(resolveAuditDir("D:\\audit\\x", winAgent, A, "win32", winHome)).toEqual({
      dir: "D:\\audit\\x",
    });
    expect(resolveAuditDir("D:/audit/x", winAgent, A, "win32", winHome)).toEqual({
      dir: "D:\\audit\\x",
    });
    expect(resolveAuditDir("~\\audit", winAgent, A, "win32", winHome)).toEqual({
      dir: "C:\\Users\\a\\audit",
    });
    expect(resolveAuditDir("~/audit", "/home/a/.pi/agent", A, "linux", "/home/a")).toEqual({
      dir: "/home/a/audit",
    });
    expect(resolveAuditDir("~", "/home/a/.pi/agent", A, "linux", "/home/a")).toEqual({
      dir: "/home/a",
    });
    expect(resolveAuditDir("/var/audit", "/home/a/.pi/agent", A, "linux", "/home/a")).toEqual({
      dir: "/var/audit",
    });
  });

  it("refuses a relative path, a UNC or device path, a path without a drive, and what is not a path", () => {
    const refusedOnWindows = [
      "audit",
      ".\\audit",
      "..\\audit",
      "\\\\server\\share\\audit",
      "//server/share/audit",
      "\\\\?\\C:\\audit",
      "\\\\.\\C:\\audit",
      "\\audit",
      "C:audit",
      "~user\\audit",
    ];
    for (const value of refusedOnWindows) {
      expect(resolveAuditDir(value, winAgent, A, "win32", winHome), value).toHaveProperty("error");
    }
    for (const value of ["audit", "./audit", "//server/share/audit", "~user/audit"]) {
      expect(
        resolveAuditDir(value, "/home/a/.pi/agent", A, "linux", "/home/a"),
        value,
      ).toHaveProperty("error");
    }
    for (const value of [1, true, ["/x"], { dir: "/x" }]) {
      expect(resolveAuditDir(value, "/agent", A), JSON.stringify(value)).toHaveProperty("error");
    }
  });

  describe("among the closed directories", () => {
    let root: string;
    let workspace: string;

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "web-host-audit-"));
      workspace = path.join(root, "repo");
      fs.mkdirSync(workspace);
    });

    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    function policyWith(
      auditDir: string,
      options: { scratchRoot?: string; writablePaths?: string[] } = {},
    ) {
      const agentDir = path.join(root, "agent");
      return createSharedHostPolicy(path.join(agentDir, "pi-studio-web", "shared"), {
        workspaceFolders: [workspace],
        ...options,
        closedDirectories: sharedClosedDirectories({
          agentDir,
          caddyDir: path.join(agentDir, "caddy"),
          sharedDataDir: path.join(agentDir, "pi-studio-web", "shared"),
          sessionDirs: [],
          extra: [auditDir],
        }),
      });
    }

    it("refuses to start when the audit lies in the workspace, a writable path or the scratch root", () => {
      expect(() => policyWith(path.join(workspace, "audit"))).toThrow(
        /overlaps the closed directory/,
      );
      expect(() =>
        policyWith(path.join(root, "out", "audit"), { writablePaths: [path.join(root, "out")] }),
      ).toThrow(/overlaps the closed directory/);
      expect(() =>
        policyWith(path.join(root, "scratch", "audit"), {
          scratchRoot: path.join(root, "scratch"),
        }),
      ).toThrow(/overlaps the closed directory/);
    });

    it("closes an audit directory outside the members' places to every member path", () => {
      const auditDir = path.join(root, "audit");
      const policy = policyWith(auditDir);
      expect(policy.closedDirectories).toContain(path.resolve(auditDir));
    });
  });
});
