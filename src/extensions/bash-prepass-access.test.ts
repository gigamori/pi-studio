import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  initBashPrepass,
  runBashPrepass,
  type ExecDir,
  type PrepassResult,
  type SimpleCommand,
} from "./bash-prepass.ts";
import { C2_PATTERNS, M1_PATTERNS, PATTERNS } from "./shell-review-eval-shared.ts";

const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const parse = (input: string) => runBashPrepass(input, locate);

const UNKNOWN = "unknown";

const EXTRA_CORPUS = [
  "cat < in > out",
  "cd tmp && echo x > out",
  "cd tmp; echo x > out",
  "cd -P -- /x && git -C a -C b --git-dir=g status > log",
  "(cd a && make) > build.log 2>&1",
  "{ echo a; echo b; } > both.txt",
  'for f in *.md; do cat "$f" >> all.md; done',
  "source ~/.rc && pushd ../y && popd",
  'echo "$(cd /t && cat < in)" > o',
  "x >> a &> b &>> c >| d 2> e >& f <& g",
];

const CORPUS = [...PATTERNS, ...M1_PATTERNS, ...C2_PATTERNS]
  .map((p) => p.command)
  .concat(EXTRA_CORPUS);

function key(dir: ExecDir): string {
  return dir === UNKNOWN ? UNKNOWN : JSON.stringify(dir);
}

function keys(dirs: readonly ExecDir[]): string[] {
  return dirs.map(key).sort();
}

function command(result: PrepassResult, name: string, nth = 0): SimpleCommand {
  const found = result.commands.filter((c) => c.name.value === name)[nth];
  if (!found) throw new Error(`no command ${name} #${nth}`);
  return found;
}

function dirsOf(result: PrepassResult, name: string, nth = 0): string[] {
  return keys(command(result, name, nth).execDirs);
}

function baseOf(result: PrepassResult, value: string): string[] {
  const found = (result.accessPathCandidates ?? []).find((c) => c.value === value);
  if (!found) throw new Error(`no candidate ${value}`);
  return keys(found.baseDirs);
}

function accessList(result: PrepassResult): [string, string][] {
  return (result.accessPathCandidates ?? []).map((c) => [c.value, c.access]);
}

beforeAll(async () => {
  expect(await initBashPrepass(locate)).toBe(true);
});

describe("path access", () => {
  it("marks < as read and every other file redirect as write", async () => {
    expect(accessList(await parse("cat < in > out"))).toEqual([
      ["in", "read"],
      ["out", "write"],
    ]);
    expect(accessList(await parse("x >> a &> b &>> c >| d 2> e >& f <& g"))).toEqual([
      ["a", "write"],
      ["b", "write"],
      ["c", "write"],
      ["d", "write"],
      ["e", "write"],
      ["f", "write"],
      ["g", "write"],
    ]);
    expect(accessList(await parse("cat 0< in"))).toEqual([["in", "read"]]);
  });

  it("marks cd, pushd, source and git global option values as read", async () => {
    const result = await parse(
      "cd a; pushd b; source c; . d; git -C e --git-dir=f --work-tree=g status",
    );
    expect(accessList(result)).toEqual([
      ["a", "read"],
      ["b", "read"],
      ["c", "read"],
      ["d", "read"],
      ["e", "read"],
      ["f", "read"],
      ["g", "read"],
    ]);
  });

  it("keeps descriptor duplication, here-strings and heredoc bodies out of the list", async () => {
    expect(accessList(await parse("ls 2>&1 >&2 3>&-"))).toEqual([]);
    expect(accessList(await parse("cat <<< /etc/x"))).toEqual([]);
    expect(accessList(await parse("cat <<EOF\n/etc/x\nEOF"))).toEqual([]);
  });

  it("lists the enforced candidates in the same order with the same value, raw and position", async () => {
    for (const input of CORPUS) {
      const result = await parse(input);
      const mirrored = (result.accessPathCandidates ?? []).map(({ value, raw, position }) => ({
        value,
        raw,
        position,
      }));
      expect(mirrored, input).toEqual(result.enforcedPathCandidates);
    }
  });

  it("adds no key to the enforced candidates", async () => {
    for (const input of CORPUS) {
      for (const c of (await parse(input)).enforcedPathCandidates) {
        expect(Object.keys(c).sort(), input).toEqual(["position", "raw", "value"]);
      }
    }
  });

  it("leaves a parse the grammar cannot read on the existing fallback", async () => {
    for (const input of ["cat <> f", "exec 3<> f", "rm -rf dist && > /etc/x &&"]) {
      const result = await parse(input);
      expect(result.status, input).toBe("error");
      expect(result.commands, input).toEqual([]);
      expect(result.enforcedPathCandidates, input).toEqual([]);
      expect(result.accessPathCandidates, input).toEqual([]);
    }
  });

  it("returns an empty list when the input is over the limit", async () => {
    const result = await parse(`echo ${"a".repeat(100_000)} > out`);
    expect(result.status).toBe("too_long");
    expect(result.accessPathCandidates).toEqual([]);
  });
});

describe("execution directories", () => {
  it("runs the command after cd X && in X only", async () => {
    const result = await parse("cd tmp && echo x > out");
    expect(dirsOf(result, "echo")).toEqual(keys([["tmp"]]));
    expect(baseOf(result, "out")).toEqual(keys([["tmp"]]));
    expect(dirsOf(result, "cd")).toEqual(keys([[]]));
  });

  it("keeps the starting directory after cd X; and after a newline", async () => {
    for (const input of ["cd tmp; echo x > out", "cd tmp\necho x > out"]) {
      const result = await parse(input);
      expect(dirsOf(result, "echo"), input).toEqual(keys([[], ["tmp"]]));
      expect(baseOf(result, "out"), input).toEqual(keys([[], ["tmp"]]));
    }
  });

  it("chains cd targets in order", async () => {
    expect(dirsOf(await parse("cd a && cd b && x"), "x")).toEqual(keys([["a", "b"]]));
    expect(dirsOf(await parse("cd -P -- /x && y"), "y")).toEqual(keys([["/x"]]));
    expect(dirsOf(await parse("cd ~/w && y"), "y")).toEqual(keys([["~/w"]]));
    expect(dirsOf(await parse("pushd ../y && z"), "z")).toEqual(keys([["../y"]]));
  });

  it("runs the command after cd X || exit in X only", async () => {
    expect(dirsOf(await parse("cd X || exit; B"), "B")).toEqual(keys([["X"]]));
    expect(dirsOf(await parse("cd X || exit 1\nB"), "B")).toEqual(keys([["X"]]));
  });

  it("keeps the starting directory after cd X || return at the top level", async () => {
    expect(
      dirsOf(await parse("cd X || return; B"), "B"),
      "a bash -c shell reports a top-level return as an error and runs the next statement",
    ).toEqual(keys([[], ["X"]]));
  });

  it("follows exit status through && and || and !", async () => {
    expect(dirsOf(await parse("cd X && B || C"), "C")).toEqual(keys([[], ["X"]]));
    expect(dirsOf(await parse("cd X || C"), "C")).toEqual(keys([[]]));
    expect(dirsOf(await parse("! cd a && b"), "b")).toEqual(keys([[]]));
  });

  it("restores the directory when a subshell ends", async () => {
    const result = await parse("(cd a && x); y");
    expect(dirsOf(result, "x")).toEqual(keys([["a"]]));
    expect(dirsOf(result, "y")).toEqual(keys([[]]));
    const exited = await parse("(cd a || exit; x) && y");
    expect(dirsOf(exited, "x")).toEqual(keys([["a"]]));
    expect(dirsOf(exited, "y")).toEqual(keys([[]]));
  });

  it("starts a command substitution where its command starts and keeps its cd inside", async () => {
    const result = await parse('cd a && echo "$(cd b && pwd)" > o');
    expect(dirsOf(result, "pwd")).toEqual(keys([["a", "b"]]));
    expect(dirsOf(result, "echo")).toEqual(keys([["a"]]));
    expect(baseOf(result, "o")).toEqual(keys([["a"]]));
    const assigned = await parse("x=$(cd a && pwd); y");
    expect(dirsOf(assigned, "pwd")).toEqual(keys([["a"]]));
    expect(dirsOf(assigned, "y")).toEqual(keys([[]]));
  });

  it("keeps a cd in a pipeline element or a background statement out of later commands", async () => {
    const piped = await parse("cd a | x; y");
    expect(dirsOf(piped, "x")).toEqual(keys([[]]));
    expect(dirsOf(piped, "y")).toEqual(keys([[]]));
    expect(dirsOf(await parse("cd a & y"), "y")).toEqual(keys([[]]));
  });

  it("follows a cd inside a brace group, which runs in the same shell", async () => {
    expect(dirsOf(await parse("{ cd a; } && y"), "y")).toEqual(keys([["a"]]));
    const grouped = await parse("{ cd a; x; } > o");
    expect(dirsOf(grouped, "x")).toEqual(keys([[], ["a"]]));
    expect(baseOf(grouped, "o")).toEqual(keys([[]]));
  });

  it("resolves a redirect where its statement starts, before the cd in it runs", async () => {
    const result = await parse("cd a > log && x");
    expect(baseOf(result, "log")).toEqual(keys([[]]));
    expect(baseOf(result, "a")).toEqual(keys([[]]));
    expect(dirsOf(result, "x")).toEqual(keys([["a"]]));
    expect(baseOf(await parse("cd a && cat <<EOF > o\nhi\nEOF"), "o")).toEqual(keys([["a"]]));
  });

  it("opens a trailing redirect after a list or pipeline where its last command starts", async () => {
    expect(
      baseOf(await parse("cd a && b || c > o"), "o"),
      "bash gives the redirect to c, which starts after a failed cd or a failed b",
    ).toEqual(keys([[], ["a"]]));
    expect(baseOf(await parse("cd a && { b; } > o"), "o")).toEqual(keys([["a"]]));
    expect(baseOf(await parse("cd a && x | y > o"), "o")).toEqual(keys([["a"]]));
    expect(baseOf(await parse("cd a && ! y > o"), "o")).toEqual(keys([["a"]]));
    expect(baseOf(await parse('cd a && echo > "$(cd b && echo f)"; x'), "b")).toEqual(
      keys([["a"]]),
    );
  });

  it("reports unknown after a cd it cannot follow", async () => {
    for (const input of [
      "cd - && x",
      'cd "$D" && x',
      "cd && x",
      "popd && x",
      "pushd && x",
      "pushd +1 && x",
      "pushd -n a && x",
      "cd a && cd - && x",
    ]) {
      expect(dirsOf(await parse(input), "x"), input).toEqual([UNKNOWN]);
    }
    expect(dirsOf(await parse("cd -; x"), "x")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(await parse("builtin cd a && x"), "x")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(await parse("command cd a; x"), "x")).toEqual(keys([[], UNKNOWN]));
  });

  it("reports unknown inside and after a control structure or function that changes directory", async () => {
    const loop = await parse('for d in a b; do cd "$d"; make; done; x');
    expect(dirsOf(loop, "make")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(loop, "x")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(await parse("if true; then cd a; fi; x"), "x")).toEqual(keys([[], UNKNOWN]));
    const nested = await parse('while read d; do (cd "$d" && make); done; x');
    expect(dirsOf(nested, "make")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(nested, "x")).toEqual(keys([[]]));
    const fn = await parse("f() { cd a; }; f; x");
    expect(dirsOf(fn, "cd")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(fn, "x")).toEqual(keys([[], UNKNOWN]));
  });

  it("reports unknown after a function named after a command it interprets", async () => {
    expect(dirsOf(await parse("cd() { :; }; cd a && x"), "x")).toEqual(keys([[], UNKNOWN]));
    expect(dirsOf(await parse("exit() { :; }; cd a || exit; x"), "x")).toContain(UNKNOWN);
  });

  it("keeps known directories around a control structure or function without a cd", async () => {
    const branch = await parse("if [ -f a ]; then cat a > b; fi; x");
    expect(dirsOf(branch, "cat")).toEqual(keys([[]]));
    expect(baseOf(branch, "b")).toEqual(keys([[]]));
    expect(dirsOf(branch, "x")).toEqual(keys([[]]));
    expect(dirsOf(await parse("cd a && for f in *; do cat x; done"), "cat")).toEqual(keys([["a"]]));
    const fn = await parse("f() { echo x > out; }; y");
    expect(dirsOf(fn, "y")).toEqual(keys([[]]));
    expect(dirsOf(fn, "echo"), "a function body runs where it is called").toEqual(
      keys([[], UNKNOWN]),
    );
    expect(baseOf(fn, "out")).toEqual(keys([[], UNKNOWN]));
  });

  it("gives a command after exit on every path no directory", async () => {
    expect(dirsOf(await parse("exit; x"), "x")).toEqual([]);
    expect(dirsOf(await parse("exit 0\ncd - && x"), "x")).toEqual([]);
  });

  it("caps the number of directories and the length of a cd chain with unknown", async () => {
    const many = command(await parse("cd a; cd b; cd c; cd d; cd e; x"), "x").execDirs;
    expect(many).toHaveLength(17);
    expect(many[16]).toBe(UNKNOWN);
    const long = Array.from({ length: 17 }, (_, i) => `cd d${i}`).join(" && ") + " && x";
    expect(dirsOf(await parse(long), "x")).toEqual([UNKNOWN]);
    const sixteen = Array.from({ length: 16 }, (_, i) => `cd d${i}`).join(" && ") + " && x";
    expect(command(await parse(sixteen), "x").execDirs[0]).toHaveLength(16);
  });

  it("gives every command a directory set and every git command its subcommand", async () => {
    for (const input of CORPUS) {
      const result = await parse(input);
      for (const c of result.commands) {
        expect(Array.isArray(c.execDirs), input).toBe(true);
        const isGit = c.name.value !== null && /(^|[\\/])git(\.exe)?$/.test(c.name.value);
        expect(c.git !== null, input).toBe(isGit);
      }
    }
  });
});

describe("git subcommand", () => {
  it("takes the first word after the global options", async () => {
    expect(
      command(await parse("git -c a=b --no-pager log -C x"), "git").git?.subcommand?.value,
    ).toBe("log");
    expect(
      command(await parse("git -C /r --git-dir=/g status"), "git").git?.subcommand?.value,
    ).toBe("status");
    expect(
      command(await parse("/usr/bin/git.exe status"), "/usr/bin/git.exe").git?.subcommand?.value,
    ).toBe("status");
  });

  it("reports no subcommand when only options follow", async () => {
    expect(command(await parse("git --version"), "git").git).toEqual({
      subcommand: null,
      execDirs: [[]],
    });
  });

  it("keeps a non-literal subcommand as a non-literal word", async () => {
    const sub = command(await parse('git "$SUB" x'), "git").git?.subcommand;
    expect(sub?.literal).toBe(false);
    expect(sub?.raw).toBe('"$SUB"');
  });

  it("attaches nothing to a command that is not git", async () => {
    expect(command(await parse("echo git status"), "echo").git).toBeNull();
  });

  it("applies each -C to the directory the previous one left", async () => {
    const result = await parse("cd r && git -C a -C b --git-dir=g status");
    expect(keys(command(result, "git").git?.execDirs ?? [])).toEqual(keys([["r", "a", "b"]]));
    expect(baseOf(result, "a")).toEqual(keys([["r"]]));
    expect(baseOf(result, "b")).toEqual(keys([["r", "a"]]));
    expect(baseOf(result, "g")).toEqual(keys([["r", "a", "b"]]));
    expect(
      baseOf(await parse("git --git-dir=g -C a status"), "g"),
      "git reads --git-dir from the directory the last -C leaves",
    ).toEqual(keys([["a"]]));
  });

  it("reports unknown after a non-literal -C and ignores -C after the subcommand", async () => {
    expect(command(await parse('git -C "$R" status'), "git").git?.execDirs).toEqual([UNKNOWN]);
    expect(command(await parse("git log -C /x"), "git").git).toMatchObject({
      subcommand: { value: "log" },
      execDirs: [[]],
    });
  });
});
