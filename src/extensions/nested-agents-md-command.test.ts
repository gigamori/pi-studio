import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  lexShellItems,
  shellCommandDirectories,
  splitShellCommands,
} from "./nested-agents-md-command.ts";
import { buildShellPreamble } from "./worktree-binding-guard.ts";

const WIN32 = process.platform === "win32";
const CWD = path.resolve("/ws");
const at = (...parts: string[]) => path.join(CWD, ...parts);
const texts = (command: string, dialect: "bash" | "powershell") =>
  splitShellCommands(command, dialect).map((words) => words.map((w) => w.text));
const items = (command: string, dialect: "bash" | "powershell") =>
  lexShellItems(command, dialect).map((item) =>
    item.kind === "command" ? item.words.map((w) => w.text).join(" ") : item.kind,
  );

describe("splitting a bash command", () => {
  it("splits at &&, ||, ;, |, & and newlines", () => {
    expect(texts("a 1 && b 2 || c; d | e & f\ng", "bash")).toEqual([
      ["a", "1"],
      ["b", "2"],
      ["c"],
      ["d"],
      ["e"],
      ["f"],
      ["g"],
    ]);
  });

  it("keeps separators and cd inside quotes as text", () => {
    expect(texts(`echo 'a && cd x' "b; cd y" c\\;d`, "bash")).toEqual([
      ["echo", "a && cd x", "b; cd y", "c;d"],
    ]);
  });

  it("undoes the double-quote escapes and keeps other backslashes", () => {
    expect(texts(`cd "C:\\Users\\a \\"q\\""`, "bash")).toEqual([["cd", `C:\\Users\\a "q"`]]);
  });

  it("skips heredoc bodies, quoted delimiters and <<- included", () => {
    const command = [
      "cat <<EOF && cd a",
      "cd inside",
      "EOF",
      "cat <<-'END'",
      "\tcd tabbed",
      "\tEND",
      "git status",
    ].join("\n");
    expect(texts(command, "bash")).toEqual([["cat"], ["cd", "a"], ["cat"], ["git", "status"]]);
  });

  it("reads the commands of groups and substitutions, substitutions first", () => {
    expect(texts("(cd a && x) ; { cd b; y; } ; echo $(cd c; z) `cd d`", "bash")).toEqual([
      ["cd", "a"],
      ["x"],
      ["{", "cd", "b"],
      ["y"],
      ["}"],
      ["cd", "c"],
      ["z"],
      ["cd", "d"],
      ["echo", "", ""],
    ]);
  });

  it("marks words holding expansions as not literal", () => {
    const words = splitShellCommands(`cd $HOME ~/x 'a$b' "c$d" e* f?`, "bash")[0]!;
    expect(words.map((w) => w.literal)).toEqual([true, false, false, true, false, false, false]);
  });

  it("drops comments", () => {
    expect(texts("cd a # && cd b\ncd c", "bash")).toEqual([
      ["cd", "a"],
      ["cd", "c"],
    ]);
  });
});

describe("the subshells around bash commands", () => {
  it("enters and leaves ( ), $( ), backticks and process substitutions, substitutions first", () => {
    expect(
      items("(cd a) ; echo $(cd b) `cd c` ; diff <(cd d) >(cd e) ; { cd f; }", "bash"),
    ).toEqual([
      "enter",
      "cd a",
      "leave",
      "enter",
      "cd b",
      "leave",
      "enter",
      "cd c",
      "leave",
      "echo  ",
      "diff",
      "enter",
      "cd d",
      "leave",
      "enter",
      "cd e",
      "leave",
      "{ cd f",
      "}",
    ]);
  });

  it("gives no leave to a ) without its ( or to a subshell the input leaves open", () => {
    expect(items("cd a ) cd b", "bash")).toEqual(["cd a", "cd b"]);
    expect(items("(cd a", "bash")).toEqual(["enter", "cd a"]);
    expect(items("echo $(cd a", "bash")).toEqual(["enter", "cd a", "echo "]);
    expect(items("echo `cd a", "bash")).toEqual(["enter", "cd a", "echo "]);
  });

  it("puts out no subshells for PowerShell", () => {
    expect(items("(cd a); $(cd b); & { cd c }", "powershell")).toEqual([
      "cd a",
      "cd b",
      "",
      "cd c",
    ]);
  });
});

describe("splitting a PowerShell command", () => {
  it("splits at the separators and inside script blocks and subexpressions", () => {
    expect(texts("a; b | c && d || e\nf { cd x } (cd y) $(cd z)", "powershell")).toEqual([
      ["a"],
      ["b"],
      ["c"],
      ["d"],
      ["e"],
      ["f"],
      ["cd", "x"],
      ["cd", "y"],
      ["cd", "z"],
      [""],
    ]);
  });

  it("reads '' as one quote in single quotes and undoes backtick escapes in double quotes", () => {
    expect(texts(`cd 'it''s; x' "a\`"b; y"`, "powershell")).toEqual([["cd", "it's; x", 'a"b; y']]);
  });

  it("skips here-strings", () => {
    const command = ["$t = @'", "cd inside; x", "'@", "cd after"].join("\n");
    expect(texts(command, "powershell")).toEqual([
      ["$t", "=", ""],
      ["cd", "after"],
    ]);
  });

  it("marks words with $ outside single quotes as not literal", () => {
    const words = splitShellCommands(`cd $env:X '$y' "$z"`, "powershell")[0]!;
    expect(words.map((w) => w.literal)).toEqual([true, false, true, false]);
  });
});

describe("the directories a command works in", () => {
  it("starts with the session cwd and adds each cd destination in order", () => {
    expect(shellCommandDirectories("cd a && x && cd ../b && y", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("b"),
    ]);
  });

  it("takes pushd and skips the bash options before the destination", () => {
    expect(shellCommandDirectories("cd -P -- -dash && pushd -L b", "bash", CWD)).toEqual([
      CWD,
      at("-dash"),
      at("-dash", "b"),
    ]);
  });

  it("keeps a bash subshell's moves and goes back to where it was entered when it ends", () => {
    expect(shellCommandDirectories("(cd a) && git -C b status", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("b"),
    ]);
  });

  it("carries a move inside PowerShell parentheses over to what follows", () => {
    expect(shellCommandDirectories("(Set-Location a); git -C b x", "powershell", CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
    ]);
  });

  it.each([
    ["a group", "(cd a && cd b) && cd c", ["a"], ["a", "b"], ["c"]],
    ["a $( ) substitution", "echo $(cd a; cd b) && cd c", ["a"], ["a", "b"], ["c"]],
    ["a backtick substitution", "echo `cd a; cd b` && cd c", ["a"], ["a", "b"], ["c"]],
    ["a <( ) substitution", "diff <(cd a; cd b) x && cd c", ["a"], ["a", "b"], ["c"]],
  ])(
    "resolves a relative cd after %s against the directory before it",
    (_label, command, ...dirs) => {
      expect(shellCommandDirectories(command, "bash", CWD)).toEqual([
        CWD,
        ...dirs.map((parts) => at(...parts)),
      ]);
    },
  );

  it("goes back one level at a time out of nested subshells", () => {
    expect(
      shellCommandDirectories("(cd a && (cd b) && git -C c x) && git -C d x", "bash", CWD),
    ).toEqual([CWD, at("a"), at("a", "b"), at("a", "c"), at("d")]);
  });

  it("carries a move inside { ; } over to what follows", () => {
    expect(shellCommandDirectories("{ cd a; } && git -C b x", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
    ]);
  });

  it("keeps carrying a move after an unclosed subshell", () => {
    expect(shellCommandDirectories("(cd a && git -C b x", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
    ]);
  });

  it.each([
    ["bash", "pushd a && pushd b && popd && git -C c x && popd && git -C d x"],
    ["powershell", "Push-Location a; pushd b; Pop-Location; git -C c x; popd; git -C d x"],
  ] as const)("goes back to the directory pushd left with popd in %s", (dialect, command) => {
    expect(shellCommandDirectories(command, dialect, CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
      at("a", "c"),
      at("d"),
    ]);
  });

  it.each([
    ["bash", "popd && cd a"],
    ["powershell", "Pop-Location; cd a"],
  ] as const)("stays put on popd with an empty stack in %s", (dialect, command) => {
    expect(shellCommandDirectories(command, dialect, CWD)).toEqual([CWD, at("a")]);
  });

  it("puts the directory stack back when a bash subshell ends", () => {
    expect(shellCommandDirectories("(pushd a) && popd && cd b", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("b"),
    ]);
  });

  it.each(["pushd +1", "pushd -1", "pushd", "popd +1", "popd -n"])(
    "makes the directory and the stack unknown on %s",
    (op) => {
      const absolute = at("abs");
      const command = `pushd a && ${op} && cd rel && cd '${absolute}' && popd && cd sub`;
      expect(shellCommandDirectories(command, "bash", CWD)).toEqual([CWD, at("a"), absolute]);
    },
  );

  it("pushes without moving on Push-Location without a destination", () => {
    expect(
      shellCommandDirectories("Push-Location; cd a; Pop-Location; git -C b x", "powershell", CWD),
    ).toEqual([CWD, at("a"), at("b")]);
  });

  it.each([
    ["Push-Location -StackName s a", []],
    ["Push-Location a; Pop-Location -StackName s", [at("a")]],
  ])("makes the directory and the stack unknown on %s", (op, before) => {
    const absolute = at("abs");
    const command = `${op}; cd rel; cd '${absolute}'; Pop-Location; cd sub`;
    expect(shellCommandDirectories(command, "powershell", CWD)).toEqual([CWD, ...before, absolute]);
  });

  it("skips NAME=value words before the command name", () => {
    expect(shellCommandDirectories("A=1 B='x y' cd a", "bash", CWD)).toEqual([CWD, at("a")]);
  });

  it.each([
    "env GIT_PAGER=cat git -C a log",
    "command cd a && git commit",
    "command -p cd a",
    "builtin cd a",
    "time git -C a status",
    "time -p cd a",
    "if cd a; then git commit; fi",
    "if false; then :; elif cd a; then :; fi",
    "if false; then :; else cd a; fi",
    "while true; do git -C a pull; done",
    "until git -C a pull; do :; done",
    "! git -C a diff --quiet",
    "timeout 60 git -C a log",
    "timeout -s KILL -k 5 --signal=TERM --kill-after=9 --preserve-status --foreground -v 60 git -C a log",
    "env -i -0 -v -u X --unset=Y -- A=1 git -C a log",
    "exec -c -l -a name git -C a log",
    "nohup git -C a log",
    "nice -n 5 git -C a log",
    "nice -5 git -C a log",
    "env A=1 timeout 60 git -C a log",
  ])("skips the words before the bash command name in %s", (command) => {
    expect(shellCommandDirectories(command, "bash", CWD)).toEqual([CWD, at("a")]);
  });

  it.each(["env cd a", "exec cd a", "nohup cd a", "timeout 5 cd a", "nice cd a"])(
    "does not count a cd started as a program by %s as a move",
    (launch) => {
      expect(shellCommandDirectories(`${launch}; cd b`, "bash", CWD)).toEqual([CWD, at("b")]);
    },
  );

  it("does not judge command -v, which runs nothing", () => {
    expect(shellCommandDirectories("command -v cd a; cd b", "bash", CWD)).toEqual([CWD, at("b")]);
  });

  it("adds the env -C directory and resolves a later git -C against it", () => {
    expect(shellCommandDirectories("env -C a git -C b log", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
    ]);
    expect(shellCommandDirectories("env --chdir=a git -C b log", "bash", CWD)).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
    ]);
  });

  it("does not judge a command hidden in an env -S string", () => {
    expect(shellCommandDirectories("env -S 'git -C a log'", "bash", CWD)).toEqual([CWD]);
    expect(shellCommandDirectories("env --split-string='git -C a log'", "bash", CWD)).toEqual([
      CWD,
    ]);
  });

  it("does not read cd inside quotes or heredocs", () => {
    expect(shellCommandDirectories(`echo "cd a" && cat <<E\ncd b\nE`, "bash", CWD)).toEqual([CWD]);
  });

  it("adds git -C directories before the subcommand without moving, stacking repeated -C", () => {
    expect(
      shellCommandDirectories(
        "git -c core.x=1 -C pi -C packages log -C ignored && git -C other status",
        "bash",
        CWD,
      ),
    ).toEqual([CWD, at("pi"), at("pi", "packages"), at("other")]);
  });

  it.each([
    ["a variable", "cd $D"],
    ["a substitution", "cd $(pwd)/x"],
    ["a home path", "cd ~/x"],
    ["a glob", "cd a*"],
    ["cd -", "cd -"],
    ["no destination", "cd"],
  ])(
    "makes the directory unknown after %s, skipping relative paths until an absolute one",
    (_label, move) => {
      const absolute = at("abs");
      const command = `${move} && cd rel && git -C rel2 x && cd '${absolute}' && cd sub`;
      expect(shellCommandDirectories(command, "bash", CWD)).toEqual([
        CWD,
        absolute,
        at("abs", "sub"),
      ]);
    },
  );

  it("keeps an absolute git -C directory while the directory is unknown", () => {
    const absolute = at("repo");
    expect(shellCommandDirectories(`cd $X && git -C '${absolute}' log`, "bash", CWD)).toEqual([
      CWD,
      absolute,
    ]);
  });

  it("does not read file arguments or other directory flags", () => {
    expect(
      shellCommandDirectories(
        "python pi-studio/x.py && pnpm --dir a test && make -C b",
        "bash",
        CWD,
      ),
    ).toEqual([CWD]);
  });

  it("takes the PowerShell moves case-insensitively, with -Path and -LiteralPath", () => {
    expect(
      shellCommandDirectories(
        "Set-Location -Path a; SL b; chdir -LiteralPath 'c*'; Push-Location -Path:d; pushd e; CD f",
        "powershell",
        CWD,
      ),
    ).toEqual([
      CWD,
      at("a"),
      at("a", "b"),
      at("a", "b", "c*"),
      at("a", "b", "c*", "d"),
      at("a", "b", "c*", "d", "e"),
      at("a", "b", "c*", "d", "e", "f"),
    ]);
  });

  it("makes the directory unknown for a PowerShell wildcard outside -LiteralPath", () => {
    expect(shellCommandDirectories("cd a*; cd b; git -C c x", "powershell", CWD)).toEqual([CWD]);
  });

  it.runIf(WIN32)("reads an MSYS drive path as the Windows path", () => {
    expect(shellCommandDirectories("cd /c/work/repo && git -C /d/x log", "bash", CWD)).toEqual([
      CWD,
      "C:\\work\\repo",
      "D:\\x",
    ]);
  });

  it.each(["bash", "powershell"] as const)(
    "reads the %s preamble of a bound session as a move into the bound worktree",
    (dialect) => {
      const bound = at("wt", "it's here");
      const command = `${buildShellPreamble(dialect, bound)}cd sub && git -C .. status`;
      expect(shellCommandDirectories(command, dialect, CWD)).toEqual([
        CWD,
        bound,
        path.join(bound, "sub"),
      ]);
    },
  );
});
