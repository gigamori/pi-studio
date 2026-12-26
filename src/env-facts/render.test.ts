import { describe, expect, it } from "vitest";
import { detectBlocks } from "./detect.ts";
import { ENV_TAG_CLOSE, ENV_TAG_OPEN, renderBlock, renderBody, shellLine } from "./render.ts";
import type { EnvFacts } from "./types.ts";

const OPEN_RE = /^<pi-studio-env(?=[\s/>])([^>]*)>/m;

const winGitBash: EnvFacts = {
  platform: "win32",
  shell: { kind: "msys", path: "C:\\Program Files\\Git\\bin\\bash.exe" },
  caseSensitive: false,
  codePage: 932,
};

describe("shellLine", () => {
  it("states the drive-letter rule for Git Bash", () => {
    const line = shellLine({ kind: "msys", path: "C:\\Program Files\\Git\\bin\\bash.exe" });
    expect(line).toContain("/c/...");
    expect(line).toContain("Git Bash/MSYS");
  });

  it("states the mount prefix for WSL", () => {
    expect(shellLine({ kind: "wsl", path: "C:\\Windows\\System32\\bash.exe" })).toContain(
      "/mnt/c/...",
    );
  });

  it("states the mount prefix for Cygwin", () => {
    expect(shellLine({ kind: "cygwin", path: "C:\\cygwin64\\bin\\bash.exe" })).toContain(
      "/cygdrive/c/...",
    );
  });

  it("names the path for an unclassified shell, with forward slashes", () => {
    const line = shellLine({ kind: "unknown", path: "C:\\tools\\digitalis\\bash.exe" });
    expect(line).toContain("C:/tools/digitalis/bash.exe");
    expect(line).not.toContain("\\");
  });

  it("stays on one line for every kind, even with a newline in the path", () => {
    for (const kind of ["msys", "wsl", "cygwin", "unknown"] as const) {
      expect(shellLine({ kind, path: "C:\\a\nb\\bash.exe" })).not.toMatch(/[\r\n]/);
    }
  });

  it("differs between shell kinds", () => {
    const lines = (["msys", "wsl", "cygwin", "unknown"] as const).map((kind) =>
      shellLine({ kind, path: "C:\\x\\bash.exe" }),
    );
    expect(new Set(lines).size).toBe(4);
  });
});

describe("renderBody", () => {
  it("a Windows body carries the shell line verbatim, the time section and machine facts", () => {
    const body = renderBody(winGitBash);
    const lines = body.split("\n");
    expect(lines).toContain(shellLine(winGitBash.shell!));
    expect(body).toContain("OS: Windows.");
    expect(body).toContain('"[env] current time: <ISO8601>"');
    expect(body).toContain("case-insensitive");
    expect(body).toContain("`chmod` has no effect");
    expect(body).toContain("932 (Shift_JIS)");
  });

  it("a macOS body has no shell section, chmod line or code page", () => {
    const body = renderBody({ platform: "darwin", caseSensitive: false });
    expect(body).toContain("OS: macOS.");
    expect(body).not.toContain("## bash command paths");
    expect(body).not.toContain("chmod");
    expect(body).not.toContain("code page");
    expect(body).toContain("case-insensitive");
  });

  it("drops the machine facts heading when there is nothing to list", () => {
    const body = renderBody({ platform: "linux" });
    expect(body).not.toContain("## machine facts");
    expect(body).toContain("## current time");
  });

  it("keeps the heading when only the Windows chmod line applies", () => {
    expect(renderBody({ platform: "win32" })).toContain("## machine facts");
  });

  it("omits each fact that was not observed", () => {
    const body = renderBody({ platform: "win32" });
    expect(body).not.toContain("core.autocrlf");
    expect(body).not.toContain("case-");
    expect(body).not.toContain("code page");
    expect(body).not.toContain("## bash command paths");
  });

  it("names other platforms by their raw identifier", () => {
    expect(renderBody({ platform: "freebsd" })).toContain("OS: freebsd.");
  });

  it("is deterministic with LF endings and no trailing whitespace", () => {
    const a = renderBody(winGitBash);
    expect(renderBody(winGitBash)).toBe(a);
    expect(a).not.toContain("\r");
    expect(a.split("\n").filter((l) => /\s$/.test(l))).toEqual([]);
    expect(a.endsWith("\n")).toBe(false);
  });
});

describe("line endings are not an environment fact", () => {
  it("states no core.autocrlf line, in the same body that states the case-sensitivity line", () => {
    const body = renderBody(winGitBash);
    expect(body).toContain("case-insensitive");
    expect(body).toContain("`chmod` has no effect");
    expect(body).not.toContain("core.autocrlf");
    expect(body).not.toContain("CRLF");
  });
});

describe("case-sensitivity and code page wording", () => {
  it("case-sensitive filesystems say different files", () => {
    expect(renderBody({ platform: "linux", caseSensitive: true })).toContain(
      "case-sensitive (probed",
    );
  });

  it("code page 65001 is UTF-8 without the mojibake warning", () => {
    const body = renderBody({ platform: "win32", codePage: 65001 });
    expect(body).toContain("65001 (UTF-8)");
    expect(body).not.toContain("mojibake");
  });

  it("an unnamed code page is shown as a number with the warning", () => {
    const body = renderBody({ platform: "win32", codePage: 1252 });
    expect(body).toContain("code page is 1252, not UTF-8");
    expect(body).toContain("mojibake");
  });
});

describe("renderBlock", () => {
  const block = renderBlock(winGitBash);

  it("opens and closes with the tags", () => {
    expect(block.startsWith(`${ENV_TAG_OPEN}\n`)).toBe(true);
    expect(block.endsWith(`\n${ENV_TAG_CLOSE}`)).toBe(true);
  });

  it('is matched exactly once by the detection pattern, with only the id="env" attribute', () => {
    const matches = block.match(new RegExp(OPEN_RE.source, "gm"));
    expect(matches).toHaveLength(1);
    expect(OPEN_RE.exec(block)?.[1]).toBe(' id="env"');
  });

  it('opens with exactly <pi-studio-env id="env"> on its own line', () => {
    expect(ENV_TAG_OPEN).toBe('<pi-studio-env id="env">');
    expect(block.split("\n")[0]).toBe('<pi-studio-env id="env">');
  });

  it("is read back by the detector as one closed environment block with id env", () => {
    const detected = detectBlocks(block);
    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({ kind: "env", id: "env", closed: true, empty: false });
    expect(detected[0]?.body.trim()).toBe(renderBody(winGitBash));
  });

  it("the body never contains a closing tag or a line starting with the opening tag", () => {
    for (const facts of [
      winGitBash,
      { platform: "linux" } as EnvFacts,
      {
        platform: "win32",
        shell: { kind: "unknown", path: "C:\\x\\</pi-studio-env>\\bash.exe" },
      } as EnvFacts,
    ]) {
      const body = renderBody(facts);
      expect(body.split("\n").some((l) => l.startsWith("<pi-studio-env"))).toBe(false);
    }
    expect(renderBody(winGitBash)).not.toContain(ENV_TAG_CLOSE);
  });

  it("a mention of the tag inside running text is not matched", () => {
    expect(OPEN_RE.test("Use the `<pi-studio-env>` block to stop injection.")).toBe(false);
    expect(OPEN_RE.test("see <pi-studio-env> in AGENTS.md")).toBe(false);
    expect(OPEN_RE.test(`preface\n${block}`)).toBe(true);
  });

  it("wraps the unmodified body", () => {
    expect(block).toBe(`${ENV_TAG_OPEN}\n${renderBody(winGitBash)}\n${ENV_TAG_CLOSE}`);
  });
});
