import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import * as zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_TAR_LIMITS,
  gunzipLimited,
  readTar,
  readTarball,
  TarError,
  type TarEntry,
} from "./tar.ts";
import { archive, directory, entry, file, pax, tarHeader } from "./tar-fixture.ts";

const made: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-tar-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tree(entries: readonly TarEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of entries) {
    out[item.path] =
      item.kind === "directory"
        ? "<dir>"
        : crypto.createHash("sha256").update(item.data).digest("hex");
  }
  return out;
}

function sha(text: string | Buffer): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function rejected(buf: Buffer, kind: TarError["kind"], limits = DEFAULT_TAR_LIMITS): void {
  let caught: unknown;
  try {
    readTar(buf, limits);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TarError);
  expect((caught as TarError).kind).toBe(kind);
}

function kindOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof TarError ? error.kind : `other:${String(error)}`;
  }
  return undefined;
}

const longDir = `package/${"d".repeat(60)}/${"e".repeat(60)}`;

function normalArchive(): Buffer {
  return archive([
    directory("package/lib/"),
    file("package/package.json", '{"name":"x"}'),
    file("package/lib/a.js", "a\n"),
    file("package/empty.txt", ""),
    file("package/bin.dat", Buffer.from([0, 1, 2, 255, 254, 0, 7])),
    file("package/big.txt", "x".repeat(1500)),
    pax({ path: `${longDir}/long-name.js` }),
    file("package/placeholder", "long path body"),
    file("name-part.js", "split into prefix and name", { prefix: "package/pre/fix" }),
    file("package/gnu.txt", "gnu magic", { magic: "gnu" }),
    pax({ comment: "ignored", mtime: "1700000000.5" }),
    file("package/with-pax.txt", "pax without path"),
    directory("package/late/"),
    file("package/late/in.txt", "late dir"),
  ]);
}

describe("readTar on a well-formed archive", () => {
  it("returns the tree the entries describe", () => {
    expect(tree(readTar(normalArchive()))).toEqual({
      lib: "<dir>",
      "package.json": sha('{"name":"x"}'),
      "lib/a.js": sha("a\n"),
      "empty.txt": sha(""),
      "bin.dat": sha(Buffer.from([0, 1, 2, 255, 254, 0, 7])),
      "big.txt": sha("x".repeat(1500)),
      [`${longDir.slice("package/".length)}/long-name.js`]: sha("long path body"),
      "pre/fix/name-part.js": sha("split into prefix and name"),
      "gnu.txt": sha("gnu magic"),
      "with-pax.txt": sha("pax without path"),
      late: "<dir>",
      "late/in.txt": sha("late dir"),
    });
  });

  it("accepts a directory entry listed after the files inside it", () => {
    const entries = readTar(archive([file("package/lib/a.js", "a"), directory("package/lib/")]));
    expect(entries.map((item) => `${item.kind}:${item.path}`)).toEqual([
      "file:lib/a.js",
      "directory:lib",
    ]);
  });

  it("accepts a pax g header that sets only other keys", () => {
    expect(
      readTar(archive([pax({ comment: "c" }, "g"), file("package/a", "a")])).map(
        (item) => item.path,
      ),
    ).toEqual(["a"]);
  });

  it("accepts a pax path of exactly 200 characters", () => {
    const entries = readTar(
      archive([pax({ path: `package/${"a".repeat(192)}` }), file("package/x", "x")]),
    );
    expect(entries[0]?.path).toHaveLength(192);
  });

  it("returns no entries for an archive with only the end blocks", () => {
    expect(readTar(archive([]))).toEqual([]);
  });

  const tarProbe = spawnSync("tar", ["--version"], { encoding: "utf8", windowsHide: true });
  const hasTar = tarProbe.status === 0;

  it.skipIf(!hasTar)("extracts to the same files as the system tar", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "a.tgz"), zlib.gzipSync(normalArchive()));
    fs.mkdirSync(path.join(dir, "out"));
    const run = spawnSync("tar", ["-xzf", "a.tgz", "-C", "out"], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(run.status, run.stderr).toBe(0);
    const theirs: Record<string, string> = {};
    const walk = (current: string, prefix: string): void => {
      for (const item of fs.readdirSync(current, { withFileTypes: true })) {
        const relative = prefix === "" ? item.name : `${prefix}/${item.name}`;
        if (item.isDirectory()) {
          theirs[relative] = "<dir>";
          walk(path.join(current, item.name), relative);
        } else {
          theirs[relative] = sha(fs.readFileSync(path.join(current, item.name)));
        }
      }
    };
    walk(path.join(dir, "out", "package"), "");
    const ours = tree(readTar(normalArchive()));
    const withParents: Record<string, string> = { ...ours };
    for (const name of Object.keys(ours)) {
      const parts = name.split("/");
      for (let i = 1; i < parts.length; i++) withParents[parts.slice(0, i).join("/")] = "<dir>";
    }
    expect(withParents).toEqual(theirs);
  });
});

describe("readTar rejects the whole archive", () => {
  const good = file("package/ok.txt", "ok");

  it.each([
    ["a .. segment", file("package/../evil", "x"), "path"],
    ["a .. segment inside a path", file("package/a/../../evil", "x"), "path"],
    ["a path outside package/", file("other/x", "x"), "path"],
    ["a path that only starts like package/", file("packagex/y", "x"), "path"],
    ["a package/ entry with nothing after it", directory("package/"), "path"],
    ["an absolute path", file("/etc/passwd", "x"), "path"],
    ["an absolute path under package", file("package//etc/passwd", "x"), "path"],
    ["a drive letter", file("package/C:/x", "x"), "path"],
    ["a drive letter at the start", file("C:/x", "x"), "path"],
    ["an alternate data stream", file("package/a.txt:stream", "x"), "path"],
    ["a backslash", file("package\\evil", "x"), "path"],
    ["a backslash in a segment", file("package/a\\..\\b", "x"), "path"],
    ["a dot segment", file("package/./a", "x"), "path"],
    ["a file path with a trailing slash", file("package/a/", "x"), "path"],
    ["a segment ending in a dot", file("package/a./b", "x"), "path"],
    ["a segment ending in a space", file("package/a /b", "x"), "path"],
    ["a reserved Windows name", file("package/con", "x"), "path"],
    ["a reserved Windows name with an extension", file("package/dir/NUL.txt", "x"), "path"],
    ["a reserved numbered device name", file("package/lpt1.js", "x"), "path"],
    [
      "a pax path of 201 characters",
      Buffer.concat([pax({ path: `package/${"a".repeat(193)}` }), file("package/x", "x")]),
      "path",
    ],
    ["a control character", file("package/a\u0001b", "x"), "path"],
    ["a wildcard character", file("package/a*b", "x"), "path"],
    ["data after a NUL in the name", file("package/a\0evil/../../x", "x"), "path"],
    [
      "a path that is not UTF-8",
      entry(
        {
          name: "",
          nameBytes: Buffer.from([0x70, 0x61, 0x63, 0x6b, 0x61, 0x67, 0x65, 0x2f, 0xff]),
        },
        "x",
      ),
      "path",
    ],
  ] as const)("on %s", (_title, bytes, kind) => {
    rejected(archive([bytes]), kind);
  });

  it.each([
    ["a hard link", "1"],
    ["a symlink", "2"],
    ["a character device", "3"],
    ["a block device", "4"],
    ["a fifo", "6"],
    ["a contiguous file", "7"],
    ["a GNU long name", "L"],
    ["a GNU long link name", "K"],
    ["a GNU sparse file", "S"],
    ["a GNU directory dump", "D"],
    ["a vendor pax header", "X"],
  ])("on %s", (_title, type) => {
    rejected(
      archive([entry({ name: "package/link", type, linkname: "../../etc/passwd" }), good]),
      "unsupported",
    );
  });

  it("on a pax path that climbs out", () => {
    rejected(archive([pax({ path: "package/../../evil" }), file("package/ok", "x")]), "path");
  });

  it("on a pax path outside package/", () => {
    rejected(archive([pax({ path: "/abs/evil" }), file("package/ok", "x")]), "path");
  });

  it("on a pax path with a NUL", () => {
    rejected(archive([pax({ path: "package/a\0b" }), file("package/ok", "x")]), "path");
  });

  it("on a pax g header that sets a path", () => {
    rejected(archive([pax({ path: "package/x" }, "g"), good]), "unsupported");
  });

  it("on a pax g header that sets a size", () => {
    rejected(archive([pax({ size: "5" }, "g"), good]), "unsupported");
  });

  it("on two pax x headers in a row", () => {
    rejected(archive([pax({ comment: "a" }), pax({ comment: "b" }), good]), "format");
  });

  it("on a pax x header that is not followed by an entry", () => {
    rejected(archive([pax({ comment: "a" })]), "format");
  });

  it("on a pax record whose length is wrong", () => {
    rejected(
      archive([entry({ name: "PaxHeader", type: "x" }, "99 path=package/x\n"), good]),
      "format",
    );
  });

  it("on a size in base-256 notation", () => {
    const raw = Buffer.alloc(12);
    raw[0] = 0x80;
    raw[11] = 5;
    rejected(
      archive([tarHeader({ name: "package/big", rawSize: raw }), Buffer.alloc(512)]),
      "unsupported",
    );
  });

  it("on a size that is not octal", () => {
    rejected(
      archive([tarHeader({ name: "package/big", rawSize: Buffer.from("00000000089\0") })]),
      "format",
    );
  });

  it("on a wrong checksum", () => {
    rejected(archive([entry({ name: "package/a", badChecksum: true }, "x")]), "format");
  });

  it("on a header without ustar magic", () => {
    rejected(archive([entry({ name: "package/a", magic: "none" }, "x")]), "format");
  });

  it("on a directory that has data", () => {
    rejected(archive([entry({ name: "package/d/", type: "5", size: 4 }, "data")]), "format");
  });

  it("on a missing end of archive", () => {
    rejected(archive([good], { end: "none" }), "format");
  });

  it("on a single zero block at the end", () => {
    rejected(archive([good], { end: "one" }), "format");
  });

  it("on a lone zero block followed by another entry", () => {
    rejected(archive([good], { end: "one", trailing: file("package/hidden", "x") }), "format");
  });

  it("on data after the end blocks", () => {
    rejected(archive([good], { trailing: Buffer.from("tail") }), "format");
  });

  it("on an archive cut inside a file", () => {
    rejected(archive([file("package/cut", "x".repeat(2000))]).subarray(0, 512 + 700), "format");
  });

  it("on a file whose size runs past the archive", () => {
    rejected(
      Buffer.concat([tarHeader({ name: "package/cut", size: 100000 }), Buffer.alloc(2048)]),
      "format",
    );
  });

  it("on two entries that differ only in case", () => {
    rejected(archive([file("package/Lib/A.js", "1"), file("package/lib/a.js", "2")]), "path");
  });

  it("on the same path twice", () => {
    rejected(archive([file("package/a", "1"), file("package/a", "2")]), "path");
  });

  it("on a file and a directory with the same path", () => {
    rejected(archive([directory("package/a/"), file("package/a", "1")]), "path");
  });

  it("on an entry inside an earlier file", () => {
    rejected(archive([file("package/a", "1"), file("package/a/b", "2")]), "path");
  });

  it("on a file that is the path of an implied directory", () => {
    rejected(archive([file("package/a/b", "1"), file("package/a", "2")]), "path");
  });
});

describe("readTar limits", () => {
  it("rejects more than 1000 entries and accepts 1000", () => {
    const names = (count: number) =>
      Array.from({ length: count }, (_unused, index) => file(`package/f${index}`, ""));
    expect(readTar(archive(names(1000)))).toHaveLength(1000);
    rejected(archive(names(1001)), "limit");
  });

  it("counts pax headers as entries", () => {
    const parts = Array.from({ length: 501 }, (_unused, index) => [
      pax({ comment: "c" }),
      file(`package/f${index}`, ""),
    ]).flat();
    rejected(archive(parts), "limit");
  });

  it("rejects a file declared larger than 16 MiB before reading its data", () => {
    rejected(
      Buffer.concat([tarHeader({ name: "package/huge", size: 16 * 1024 * 1024 + 1 })]),
      "limit",
    );
  });

  it("accepts a file of exactly 16 MiB", () => {
    const entries = readTar(archive([file("package/max", Buffer.alloc(16 * 1024 * 1024))]));
    expect(entries[0]?.data.byteLength).toBe(16 * 1024 * 1024);
  });

  it("rejects a total of more than 64 MiB", () => {
    const parts = Array.from({ length: 5 }, (_unused, index) =>
      file(`package/part${index}`, Buffer.alloc(13 * 1024 * 1024)),
    );
    rejected(archive(parts), "limit");
  });

  it("rejects a pax header of more than 64 KiB", () => {
    rejected(archive([pax({ comment: "c".repeat(70 * 1024) }), file("package/a", "")]), "limit");
  });

  it("applies the limits it is given", () => {
    const limits = {
      ...DEFAULT_TAR_LIMITS,
      maxEntries: 2,
      maxFileBytes: 10,
      maxTotalBytes: 15,
      maxPathChars: 20,
    };
    rejected(
      archive([file("package/a", ""), file("package/b", ""), file("package/c", "")]),
      "limit",
      limits,
    );
    rejected(archive([file("package/a", "x".repeat(11))]), "limit", limits);
    rejected(
      archive([file("package/a", "x".repeat(8)), file("package/b", "x".repeat(8))]),
      "limit",
      limits,
    );
    rejected(archive([file("package/abcdefghijklmnopqr", "")]), "path", limits);
  });
});

describe("gunzipLimited and readTarball", () => {
  it("rejects output of more than 64 MiB (a gzip bomb)", () => {
    const bomb = zlib.gzipSync(Buffer.alloc(65 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    expect(() => gunzipLimited(bomb)).toThrowError(TarError);
    expect(kindOf(() => readTarball(bomb))).toBe("limit");
  });

  it("accepts output at the limit that is the given size", () => {
    expect(gunzipLimited(zlib.gzipSync(Buffer.alloc(1000)), 1000).byteLength).toBe(1000);
    expect(() => gunzipLimited(zlib.gzipSync(Buffer.alloc(1001)), 1000)).toThrowError(TarError);
  });

  it("rejects bytes that are not gzip", () => {
    expect(kindOf(() => readTarball(Buffer.from("not gzip at all")))).toBe("gzip");
  });

  it("reads a gzipped archive", () => {
    expect(
      readTarball(zlib.gzipSync(archive([file("package/a", "a")]))).map((item) => item.path),
    ).toEqual(["a"]);
  });
});
