import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SHARED_UPLOAD_NAME_BYTES,
  SharedUploadError,
  saveSharedUpload,
  sharedUploadName,
  sharedUploadNumberedName,
  sharedUploadsDir,
  sharedUploadsParagraph,
} from "./shared-host-policy.ts";

const utf8 = (text: string) => Buffer.byteLength(text, "utf8");
const cp = (...codes: number[]) => String.fromCodePoint(...codes);

let fixture: string | undefined;

function setup() {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shared-upload-")));
  const scratch = join(fixture, "scratch", "session");
  const outside = join(fixture, "outside");
  mkdirSync(scratch, { recursive: true });
  mkdirSync(outside, { recursive: true });
  return { scratch, outside };
}

afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

const savedBytes = (text: string) => new TextEncoder().encode(text);

function refusalCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof SharedUploadError ? error.code : `other: ${String(error)}`;
  }
  return undefined;
}

describe("the name an uploaded file is saved under", () => {
  it("guards Windows device names, leading dashes, separators and control characters", () => {
    const table: [string, string][] = [
      ["CON.txt", "_CON.txt"],
      ["con", "_con"],
      ["nul.tar.gz", "_nul.tar.gz"],
      ["Aux", "_Aux"],
      ["prn.log", "_prn.log"],
      ["COM0.txt", "_COM0.txt"],
      ["com9", "_com9"],
      ["LPT1.dat", "_LPT1.dat"],
      ["lpt0.tar.gz", "_lpt0.tar.gz"],
      ["CON .txt", "_CON .txt"],
      [`COM${cp(0xb9)}.txt`, `_COM${cp(0xb9)}.txt`],
      [`com${cp(0xb2)}.txt`, `_com${cp(0xb2)}.txt`],
      [`LPT${cp(0xb3)}`, `_LPT${cp(0xb3)}`],
      [`COM${cp(0x2074)}.txt`, `COM${cp(0x2074)}.txt`],
      ["COM10.txt", "COM10.txt"],
      ["CONSOLE.txt", "CONSOLE.txt"],
      ["my.con.txt", "my.con.txt"],
      ["-rf", "_-rf"],
      ["-n.txt", "_-n.txt"],
      ["-CON.txt", "_-CON.txt"],
      ["a-b.txt", "a-b.txt"],
      ["../../etc/passwd", "passwd"],
      ["..\\..\\boot.ini", "boot.ini"],
      ["C:\\Users\\me\\report.xlsx", "report.xlsx"],
      ["dir/", "upload"],
      ['a<b>c:d"e|f?g*h.txt', "a_b_c_d_e_f_g_h.txt"],
      [`tab${cp(9)}name${cp(0x7f)}.txt`, "tab_name_.txt"],
      [`next${cp(0x85)}line.txt`, "next_line.txt"],
      ["name. . .", "name"],
      ["report.txt.", "report.txt"],
      ["...", "upload"],
      ["", "upload"],
      ["   ", "upload"],
      [".bashrc", ".bashrc"],
      ["売上レポート 2026年12月.xlsx", "売上レポート 2026年12月.xlsx"],
      [`cafe${cp(0x301)}.txt`, `caf${cp(0xe9)}.txt`],
    ];
    for (const [original, expected] of table) {
      expect(sharedUploadName(original), JSON.stringify(original)).toBe(expected);
    }
  });

  it("keeps names within the byte limit, keeps the extension and cuts between characters", () => {
    const table: [string, string][] = [
      [`${"あ".repeat(100)}.xlsx`, `${"あ".repeat(65)}.xlsx`],
      [`${cp(0x1f600).repeat(60)}.txt`, `${cp(0x1f600).repeat(49)}.txt`],
      [`a${"あ".repeat(70)}.txt`, `a${"あ".repeat(65)}.txt`],
      [`${"x".repeat(300)}.${"e".repeat(16)}`, `${"x".repeat(183)}.${"e".repeat(16)}`],
      [`${"a".repeat(250)}.${"b".repeat(20)}`, "a".repeat(200)],
      [`${"y".repeat(198)} .txt`, `${"y".repeat(196)}.txt`],
    ];
    for (const [original, expected] of table) {
      const name = sharedUploadName(original);
      expect(name, original.slice(0, 12)).toBe(expected);
      expect(utf8(name)).toBeLessThanOrEqual(SHARED_UPLOAD_NAME_BYTES);
      expect(name.includes(cp(0xfffd))).toBe(false);
    }
  });

  it("numbers a taken name before its extension, still within the byte limit", () => {
    expect(sharedUploadNumberedName("report.txt", 1)).toBe("report.txt");
    expect(sharedUploadNumberedName("report.txt", 2)).toBe("report (2).txt");
    expect(sharedUploadNumberedName("README", 3)).toBe("README (3)");
    expect(sharedUploadNumberedName("archive.tar.gz", 2)).toBe("archive.tar (2).gz");
    const long = sharedUploadName(`${"あ".repeat(100)}.xlsx`);
    const numbered = sharedUploadNumberedName(long, 12);
    expect(numbered).toBe(`${"あ".repeat(63)} (12).xlsx`);
    expect(utf8(numbered)).toBeLessThanOrEqual(SHARED_UPLOAD_NAME_BYTES);
  });
});

describe("saving an uploaded file in the session's scratch directory", () => {
  it("saves the bytes under uploads/ and reports the path, size, mtime and hash", () => {
    const { scratch } = setup();
    const saved = saveSharedUpload(scratch, "../../売上.xlsx", savedBytes("data"));
    expect(saved.path).toBe(join(sharedUploadsDir(scratch), "売上.xlsx"));
    expect(sharedUploadsDir(scratch)).toBe(join(scratch, "uploads"));
    expect(saved.name).toBe("売上.xlsx");
    expect(readFileSync(saved.path, "utf8")).toBe("data");
    expect(saved.size).toBe(4);
    expect(saved.mtimeMs).toBe(statSync(saved.path).mtimeMs);
    expect(saved.sha256).toBe(createHash("sha256").update("data").digest("hex"));
  });

  it("moves to the next number when the name is taken, also when only the case differs", () => {
    const { scratch } = setup();
    const first = saveSharedUpload(scratch, "report.txt", savedBytes("1"));
    const second = saveSharedUpload(scratch, "report.txt", savedBytes("2"));
    const third = saveSharedUpload(scratch, "report.txt", savedBytes("3"));
    expect([first.name, second.name, third.name]).toEqual([
      "report.txt",
      "report (2).txt",
      "report (3).txt",
    ]);
    expect(readFileSync(first.path, "utf8")).toBe("1");
    expect(readFileSync(third.path, "utf8")).toBe("3");
    const caseBlind = existsSync(join(sharedUploadsDir(scratch), "REPORT.TXT"));
    const upper = saveSharedUpload(scratch, "REPORT.TXT", savedBytes("4"));
    expect(upper.name).toBe(caseBlind ? "REPORT (4).TXT" : "REPORT.TXT");
    expect(readFileSync(first.path, "utf8")).toBe("1");
  });

  it("refuses to save through a link that leaves the scratch directory", () => {
    const { scratch, outside } = setup();
    symlinkSync(
      outside,
      sharedUploadsDir(scratch),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(refusalCode(() => saveSharedUpload(scratch, "a.txt", savedBytes("x")))).toBe(
      "outside-scratch",
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses to save at a name that is a hard link to a file outside the scratch directory", () => {
    const { scratch, outside } = setup();
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "secret");
    mkdirSync(sharedUploadsDir(scratch));
    linkSync(secret, join(sharedUploadsDir(scratch), "report.txt"));
    expect(refusalCode(() => saveSharedUpload(scratch, "report.txt", savedBytes("x")))).toBe(
      "outside-scratch",
    );
    expect(readFileSync(secret, "utf8")).toBe("secret");
    expect(readdirSync(sharedUploadsDir(scratch))).toEqual(["report.txt"]);
  });
});

describe("the paragraph that tells the model where the uploads are", () => {
  it("lists each absolute path with slashes and its size after a fixed heading", () => {
    expect(
      sharedUploadsParagraph([
        { path: "C:\\s\\uploads\\a.xlsx", size: 1200 },
        { path: "/s/uploads/b", size: 1 },
      ]),
    ).toBe(
      [
        "[Uploaded files] saved in this session's scratch directory:",
        "- C:/s/uploads/a.xlsx (1200 bytes)",
        "- /s/uploads/b (1 byte)",
      ].join("\n"),
    );
    expect(sharedUploadsParagraph([])).toBe("");
  });
});
