import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CADDY_DIR_SETTING,
  GENERATED_CADDYFILE_NAME,
  RESTRICTED_AUTH_FILE_NAME,
  ROOT_CERTIFICATE_RELATIVE_PATH,
  ensureAuthFile,
  inputsFingerprint,
  locateRootCertificate,
  readCaddyfileWriter,
  resolveCaddyDir,
  withCaddyfileWriter,
  writeGeneratedCaddyfile,
  type CaddyfileWriter,
} from "./browser-caddy-files.ts";

const WRITER: CaddyfileWriter = {
  inputs: "inputs-a",
  editor: "VSCodium",
  settingsFile: "/profiles/a/settings.json",
};

const onWindows = process.platform === "win32";

describe("the record of the writer", () => {
  it("is read back from the first line of what withCaddyfileWriter makes", () => {
    const content = withCaddyfileWriter("body\nmore\n", WRITER);

    expect(content.endsWith("\nbody\nmore\n")).toBe(true);
    expect(readCaddyfileWriter(content)).toEqual(WRITER);
  });

  it("is read from a first line that ends in CRLF", () => {
    const content = withCaddyfileWriter("body\n", WRITER).replace("\n", "\r\n");

    expect(readCaddyfileWriter(content)).toEqual(WRITER);
  });

  it.each([
    ["an empty text", ""],
    ["a text without a record", "# a comment\nbody\n"],
    ["a record that is not on the first line", `body\n${withCaddyfileWriter("x", WRITER)}`],
    ["a record that is not JSON", "# pi-studio-writer: not json\nbody\n"],
    ["a record that is not an object", "# pi-studio-writer: null\nbody\n"],
    ["a record without the editor", '# pi-studio-writer: {"inputs":"a","settingsFile":"s"}\n'],
    ["a record without the inputs", '# pi-studio-writer: {"editor":"e","settingsFile":"s"}\n'],
    ["a record without the settings file", '# pi-studio-writer: {"inputs":"a","editor":"e"}\n'],
    [
      "a record with a field that is not a string",
      '# pi-studio-writer: {"inputs":1,"editor":"e","settingsFile":"s"}\n',
    ],
  ])("is undefined for %s", (_label, content) => {
    expect(readCaddyfileWriter(content)).toBeUndefined();
  });

  it("has a fingerprint that is the same for the same inputs and differs for other inputs", () => {
    const inputs = { dir: "/x", ports: [1, 2], secret: "s" };

    expect(inputsFingerprint(inputs)).toBe(inputsFingerprint({ ...inputs, ports: [1, 2] }));
    expect(inputsFingerprint(inputs)).toMatch(/^[0-9a-f]{64}$/);
    expect(inputsFingerprint(inputs)).not.toBe(inputsFingerprint({ ...inputs, secret: "t" }));
  });
});

describe("the Caddy directory", () => {
  const agentDir = path.join(os.tmpdir(), "agent");
  const home = path.join(os.tmpdir(), "home");

  it("is caddy in the agent dir when the setting is empty, blank or not a string", () => {
    for (const raw of [undefined, "", "   ", 42]) {
      expect(resolveCaddyDir(raw, agentDir, home)).toEqual({ dir: path.join(agentDir, "caddy") });
    }
  });

  it("reads a leading ~ as the home directory", () => {
    expect(resolveCaddyDir("~", agentDir, home)).toEqual({ dir: path.normalize(home) });
    expect(resolveCaddyDir("~/caddy", agentDir, home)).toEqual({ dir: path.join(home, "caddy") });
  });

  it("takes an absolute path as it is, normalized", () => {
    const dir = path.join(os.tmpdir(), "x", "..", "caddy");
    expect(resolveCaddyDir(dir, agentDir, home)).toEqual({ dir: path.normalize(dir) });
  });

  it("refuses a relative path and names the setting", () => {
    const result = resolveCaddyDir("caddy", agentDir, home);
    expect(result).toEqual({ error: expect.stringContaining(CADDY_DIR_SETTING) });
  });
});

describe("writing the generated Caddyfile", () => {
  let dir: string;

  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "caddy-files-")), "caddy");
  });

  afterEach(() => {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  const file = () => path.join(dir, GENERATED_CADDYFILE_NAME);

  const read = () => fs.readFileSync(file(), "utf-8");
  const other = (changes: Partial<CaddyfileWriter>): CaddyfileWriter => ({ ...WRITER, ...changes });

  it("creates the directory and the file with the record first, then leaves the same body alone", () => {
    expect(writeGeneratedCaddyfile(dir, "one\n", WRITER)).toEqual({
      kind: "created",
      file: file(),
    });
    const before = fs.statSync(file()).mtimeMs;

    expect(writeGeneratedCaddyfile(dir, "one\n", WRITER)).toEqual({
      kind: "unchanged",
      file: file(),
    });

    expect(fs.statSync(file()).mtimeMs).toBe(before);
    expect(read()).toBe(withCaddyfileWriter("one\n", WRITER));
    expect(readCaddyfileWriter(read())).toEqual(WRITER);
  });

  it("replaces a different body, with the new record, and leaves no temporary file", () => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);

    expect(writeGeneratedCaddyfile(dir, "two\n", other({ inputs: "inputs-b" }))).toEqual({
      kind: "updated",
      file: file(),
    });

    expect(read()).toBe(withCaddyfileWriter("two\n", other({ inputs: "inputs-b" })));
    expect(fs.readdirSync(dir)).toEqual([GENERATED_CADDYFILE_NAME]);
  });

  it("counts a body that is the same as unchanged although the writer line differs, and keeps the old line", () => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);
    const before = read();

    const result = writeGeneratedCaddyfile(
      dir,
      "one\n",
      other({ inputs: "inputs-b", editor: "Visual Studio Code", settingsFile: "/b/settings.json" }),
    );

    expect(result).toEqual({ kind: "unchanged", file: file() });
    expect(read()).toBe(before);
  });

  it.each([
    ["another editor", other({ inputs: "inputs-b", editor: "Visual Studio Code" })],
    [
      "another settings file",
      other({ inputs: "inputs-b", settingsFile: "/profiles/b/settings.json" }),
    ],
    [
      "another editor and settings file",
      other({ inputs: "inputs-b", editor: "Cursor", settingsFile: "/c/settings.json" }),
    ],
  ])("holds the file, naming who wrote it, when %s made it from other inputs", (_label, mine) => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);
    const before = read();

    const result = writeGeneratedCaddyfile(dir, "two\n", mine);

    expect(result).toEqual({ kind: "held", file: file(), writer: WRITER });
    expect(read(), "a held file is not touched").toBe(before);
    expect(fs.readdirSync(dir)).toEqual([GENERATED_CADDYFILE_NAME]);
  });

  it.each([
    ["the same editor and settings file", other({ inputs: "inputs-b" })],
    ["the same inputs, whatever the editor", other({ editor: "Cursor" })],
    [
      "the same inputs, whatever the settings file",
      other({ settingsFile: "/profiles/b/settings.json" }),
    ],
  ])("writes over the file when it is written by %s", (_label, mine) => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);

    const result = writeGeneratedCaddyfile(dir, "two\n", mine);

    expect(result).toEqual({ kind: "updated", file: file() });
    expect(read()).toBe(withCaddyfileWriter("two\n", mine));
  });

  it.each([
    ["no record", "# written by hand\none\n"],
    ["a record that cannot be read", "# pi-studio-writer: broken\none\n"],
  ])("writes over a file with %s", (_label, existing) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file(), existing, "utf-8");

    const result = writeGeneratedCaddyfile(dir, "two\n", WRITER);

    expect(result).toEqual({ kind: "updated", file: file() });
    expect(read()).toBe(withCaddyfileWriter("two\n", WRITER));
  });

  it("writes over a held file when forced, with its own record", () => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);
    const mine = other({ inputs: "inputs-b", editor: "Visual Studio Code" });

    const result = writeGeneratedCaddyfile(dir, "two\n", mine, { force: true });

    expect(result).toEqual({ kind: "updated", file: file() });
    expect(readCaddyfileWriter(read())).toEqual(mine);
    expect(fs.readdirSync(dir)).toEqual([GENERATED_CADDYFILE_NAME]);
  });

  it.skipIf(onWindows)("makes the file owner-only, also over a file that was more open", () => {
    writeGeneratedCaddyfile(dir, "one\n", WRITER);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    fs.chmodSync(file(), 0o644);

    writeGeneratedCaddyfile(dir, "two\n", WRITER);

    expect(fs.statSync(file()).mode & 0o777, "the file holds the front secret").toBe(0o600);
  });

  it("says why when it cannot write", () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, "a file where the directory should be", "utf-8");

    const result = writeGeneratedCaddyfile(dir, "one\n", WRITER);

    expect(result).toMatchObject({ kind: "failed", file: file() });
    expect(result.kind === "failed" && result.reason.length > 0).toBe(true);
  });
});

describe("the authentication file", () => {
  let dir: string;

  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "caddy-auth-")), "caddy");
  });

  afterEach(() => {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  const file = () => path.join(dir, RESTRICTED_AUTH_FILE_NAME);

  it("is created with the template in a directory that is made, once", () => {
    expect(ensureAuthFile(dir, "# template\n")).toEqual({ kind: "created", file: file() });
    expect(fs.readFileSync(file(), "utf-8")).toBe("# template\n");

    expect(ensureAuthFile(dir, "# other template\n")).toEqual({ kind: "exists", file: file() });
    expect(fs.readFileSync(file(), "utf-8")).toBe("# template\n");
  });

  it("never overwrites what the admin wrote, not even an empty file", () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file(), "basic_auth {\n}\n", "utf-8");
    expect(ensureAuthFile(dir, "# template\n")).toEqual({ kind: "exists", file: file() });
    expect(fs.readFileSync(file(), "utf-8")).toBe("basic_auth {\n}\n");

    fs.writeFileSync(file(), "", "utf-8");
    expect(ensureAuthFile(dir, "# template\n")).toEqual({ kind: "exists", file: file() });
    expect(fs.readFileSync(file(), "utf-8")).toBe("");
  });

  it.skipIf(onWindows)("is owner-only", () => {
    ensureAuthFile(dir, "# template\n");

    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("says why when the directory cannot be made", () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, "a file where the directory should be", "utf-8");
    const below = path.join(dir, "below");

    const result = ensureAuthFile(below, "# template\n");

    expect(result).toMatchObject({
      kind: "failed",
      file: path.join(below, RESTRICTED_AUTH_FILE_NAME),
    });
    expect(result.kind === "failed" && result.reason.length > 0).toBe(true);
  });
});

describe("locating Caddy's root certificate", () => {
  let dir: string;

  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "caddy-root-cert-")), "caddy");
  });

  afterEach(() => {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  const certFile = () => path.join(dir, ROOT_CERTIFICATE_RELATIVE_PATH);

  it("names the place under the data directory of the wrapper's storage", () => {
    expect(ROOT_CERTIFICATE_RELATIVE_PATH.split(path.sep)).toEqual([
      "data",
      "pki",
      "authorities",
      "local",
      "root.crt",
    ]);
  });

  it("finds the certificate in the place Caddy puts it, without reading it", () => {
    fs.mkdirSync(path.dirname(certFile()), { recursive: true });
    fs.writeFileSync(certFile(), "not a certificate, never read", "utf-8");

    expect(locateRootCertificate(dir)).toEqual({ kind: "found", file: certFile() });
  });

  it("says missing, with the place it looked at, while Caddy has not made one", () => {
    expect(locateRootCertificate(dir)).toEqual({ kind: "missing", file: certFile() });
  });

  it("says missing when only the other files of the Caddy directory are there", () => {
    fs.mkdirSync(path.dirname(certFile()), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(certFile()), "root.key"), "key", "utf-8");
    fs.writeFileSync(path.join(dir, "root.crt"), "in the wrong place", "utf-8");

    expect(locateRootCertificate(dir)).toEqual({ kind: "missing", file: certFile() });
  });

  it("fails, and does not find it, when the place is a directory", () => {
    fs.mkdirSync(certFile(), { recursive: true });

    const result = locateRootCertificate(dir);

    expect(result).toMatchObject({ kind: "failed", file: certFile() });
    expect(result.kind === "failed" && result.reason).toContain("regular file");
  });

  it("says missing when a parent of the place is a file (Caddy made nothing there)", () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, "a file where the Caddy directory should be", "utf-8");

    expect(locateRootCertificate(dir)).toEqual({ kind: "missing", file: certFile() });
  });
});
