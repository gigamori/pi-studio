import { isAbsolute, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runBashPrepass } from "./bash-prepass.ts";
import {
  evaluateSharedHostFloor,
  isOwnScratchScriptRun,
  isScratchConfined,
} from "./shared-host-floor.ts";

const cwd = resolve("fixture");
const scratchDir = join(cwd, "scratch");
const bundled = join(cwd, "install");
const script = join(
  bundled,
  "dist",
  "taskflow",
  "vendor",
  "taskflow",
  "scripts",
  "view_progress.py",
);
const hardLinked = join(scratchDir, "readme-hard.md");
const asShellPath = (p: string) => p.replace(/\\/g, "/");
const progress = `uv run --script "${asShellPath(script)}" "project"`;
const locate = (name: string) =>
  resolve(
    "node_modules",
    name === "tree-sitter-bash.wasm" ? "tree-sitter-bash" : "web-tree-sitter",
    name,
  );

const floorEnv = {
  cwd,
  bundledRoots: [bundled],
  normalizePath: (p: string) => p,
  dialect: "bash" as const,
  writeAllowed: (target: string) => {
    const rel = relative(scratchDir, target);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && target !== hardLinked;
  },
};

async function decide(input: string) {
  return evaluateSharedHostFloor(
    input,
    await runBashPrepass(input, locate),
    { scratchDir, viewProgressPath: script },
    floorEnv,
  );
}

async function confined(input: string) {
  return isScratchConfined(input, await runBashPrepass(input, locate), { scratchDir }, floorEnv);
}

async function ownScript(input: string) {
  return isOwnScratchScriptRun(
    input,
    await runBashPrepass(input, locate),
    { scratchDir },
    floorEnv,
  );
}

describe("shared bash floor (parse and classify only)", () => {
  it.each([
    ["git status", "git"],
    ["env git --version", "git"],
    ["command 'git' log", "git"],
    ["ln a b", "link"],
    ["ln -s scratch/a scratch/b", "link"],
    ["mklink /J scratch/x C:/elsewhere", "link"],
    ["cp -l scratch/a scratch/b", "link"],
    ["subst X: C:/elsewhere", "link"],
    ["uv run --script install/other.py project", "bundled-exec"],
    ["python install/x.py", "bundled-exec"],
    ["bash install/x.sh", "bundled-exec"],
    ["source install/x.sh", "bundled-exec"],
    ["./install/x.sh", "bundled-exec"],
    ["cmd /c dir", "inline-exec"],
    ["cmd.exe /c scratch/x.bat", "inline-exec"],
    ["powershell -c Get-ChildItem", "inline-exec"],
    ["pwsh -File scratch/x.ps1", "inline-exec"],
    ["wsl ls", "inline-exec"],
    ["zsh -c 'echo hi'", "inline-exec"],
    ["dash -c 'echo hi'", "inline-exec"],
    ["trap 'rm -rf x' EXIT", "inline-exec"],
    ["bash -s", "stdin-program"],
    ["echo hi | sh", "stdin-program"],
    ["zsh", "stdin-program"],
    ["env python -c 'import os' && git status", "git"],
  ])("refuses %s before Shell Review", async (input, rule) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule });
  });

  it.each([
    'node -e "console.log(1)"',
    "node -p 1+1",
    "nodejs --eval 'x()'",
    "python -c 'print(1)'",
    "python3 -c 'import sys; print(sys.argv)' a b",
    "py -c 1",
    "echo 'print(1)' | python",
    "python - < data.txt",
    "python",
    "ruby -e 'puts 1'",
    "perl -e 'print 1'",
    "perl -E 'say 1'",
    "php -r 'echo 1;'",
    "deno eval 'console.log(1)'",
    "bun -e 'console.log(1)'",
    "bun run -e 'console.log(1)'",
    "bash -c 'echo hi'",
    "sh -c 'ls -la'",
    "eval 'echo hi'",
    "uv run python -c 'print(1)'",
    "env python -c 'print(1)'",
  ])("leaves the program given as text in %s to the judge", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it.each([
    "python scratch/script.py",
    "python3 scratch/script.py --out scratch/out.txt",
    "node scratch/build.js",
    "bash scratch/run.sh",
    "sh scratch/run.sh a b",
    "ruby scratch/x.rb",
    "perl scratch/x.pl",
    "php scratch/x.php",
    "deno run scratch/x.ts",
    "bun run scratch/x.ts",
    "uv run scratch/x.py",
    "./scratch/run.sh",
    "source scratch/env.sh",
    "awk -f scratch/x.awk data.txt",
    "sed -f scratch/x.sed data.txt",
    "cd scratch && python x.py",
    "python ok.py scratch/data.txt",
    "make -f scratch/Makefile",
    "F=scratch/x.py; cat $F",
    "env - python scratch/x.py",
    "timeout 5 python scratch/x.py",
    "find scratch -exec tool {} ';'",
    "uv --python 3.12 run scratch/x.py",
    "uv run -pscratch/bin/python x.py",
    "uv run --no-project scratch/x.py",
    "uv run --no-project scratch/x.py a --flag 3",
  ])("leaves the scratch program in %s to the judge", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it.each([
    "python scratch/script.py",
    "python3 scratch/script.py a b",
    'python "scratch/my script.py" --flag',
    "node scratch/build.js",
    "bash scratch/run.sh",
    "sh scratch/run.sh",
    "ruby scratch/x.rb",
    "perl scratch/x.pl",
    "php scratch/x.php",
    "./scratch/run.sh",
    `${asShellPath(scratchDir)}/run.sh arg`,
    "python scratch/x.py > scratch/out.txt",
    "python scratch/x.py < data.txt",
    "uv run --no-project scratch/x.py",
    "uv run --no-project scratch/x.py a --flag 3",
    "uv run --no-project scratch/x.py --no-project",
    'uv run --no-project "scratch/my script.py" --flag',
    `uv run --no-project ${asShellPath(scratchDir)}/x.py arg`,
    "uv run --no-project scratch/x.py > scratch/out.txt",
    "uv run --no-project scratch/x.py < data.txt",
  ])("reads %s as a run of the session's own scratch script", async (input) => {
    expect(await ownScript(input)).toBe(true);
  });

  it.each([
    "python ok.py",
    "python install/x.py",
    "python scratch",
    "python ../scratch/x.py",
    "python -u scratch/x.py",
    "python -c 'print(1)' scratch/x.py",
    "python scratch/x.py $ARG",
    'python scratch/x.py "$ARG"',
    "python scratch/x.py > $OUT",
    "F=1 python scratch/x.py",
    "python scratch/x.py | cat",
    "python scratch/x.py && echo done",
    "python scratch/x.py; echo done",
    "python scratch/x.py &",
    "python scratch/*.py",
    "python scratch/x.py $(date)",
    "(python scratch/x.py)",
    "python scratch/x.py <<EOF\nhi\nEOF",
    "python scratch/x.py # note",
    "env python scratch/x.py",
    "timeout 5 python scratch/x.py",
    "uv run scratch/x.py",
    "uv run",
    "uv run --no-project",
    "uv run --no-project scratch/x.txt",
    "uv run --no-project ok.py",
    "uv run --no-project -m scratch.x",
    "uv run --no-project -- scratch/x.py",
    "uv run --no-project --with requests scratch/x.py",
    "uv run --project scratch --no-project scratch/x.py",
    "uv run --no-project https://example.com/x.py",
    "uv run --no-project scratch/$NAME.py",
    "uv run --no-project scratch/x.py $ARG",
    "uv run --no-project scratch/x.py > $OUT",
    "uv run --no-project scratch/x.py $(date)",
    "uv run --no-project scratch/x.py | cat",
    "uv run --no-project scratch/x.py && echo done",
    "zsh scratch/x.sh",
    "cat scratch/x.py",
    "cd scratch && python x.py",
    "python C:/home/PI-STU~1/scratch/x.py",
    "/usr/bin/python scratch/x.py",
    "./ok.sh scratch/x.py",
  ])("does not read %s as a run of the session's own scratch script", async (input) => {
    expect(await ownScript(input)).toBe(false);
  });

  it.each([
    ["env -C scratch python run.py", "unresolved-program"],
    ["env -Cscratch python run.py", "unresolved-program"],
    ["env -iC scratch python run.py", "unresolved-program"],
    ["env --chdir=scratch python run.py", "unresolved-program"],
    ["env --chdir scratch python run.py", "unresolved-program"],
    ["env --chd=scratch python run.py", "unresolved-program"],
    ["env --ch scratch python run.py", "unresolved-program"],
    ['env -C "$WHERE" python run.py', "unresolved-program"],
    ["env -C scratch ./run.sh", "unresolved-program"],
    ["env -C scratch echo hi", "unresolved-program"],
    ["env -C /opt/elsewhere python /opt/elsewhere/ok.py", "unresolved-program"],
    ["command cd scratch", "unresolved-program"],
    ['cd "$FIXTURE_DIR" && env echo hi', "unresolved-program"],
    ["env -C scratch -C other python run.py", "unresolved-program"],
    ["env --spl='python run.py'", "dynamic-command"],
    ["env --no-such-option python scratch/x.py", "dynamic-command"],
    ["env --d python scratch/x.py", "dynamic-command"],
    ["env --ign echo hi", "dynamic-command"],
    ["xargs python", "unresolved-program"],
    ["xargs bun run", "unresolved-program"],
    ["xargs -I'{}' python {}", "unresolved-program"],
    ["xargs -I @ python @", "unresolved-program"],
    ["xargs -i python {}", "unresolved-program"],
    ["xargs --replace=@ python @", "unresolved-program"],
    ["xargs -I'{}' {}", "dynamic-command"],
    ["xargs -I{} echo {}", "dynamic-command"],
    ["find . -execdir ./run.sh {} ';'", "unresolved-program"],
    ["find . -execdir python run.py ';'", "unresolved-program"],
    ["find . -okdir python run.py ';'", "unresolved-program"],
    ["find scratch -exec python {} ';'", "unresolved-program"],
    ["find scratch -execdir python {} +", "unresolved-program"],
    ["find . -execdir echo {} ';'", "unresolved-program"],
    ["find . -execdir python /opt/elsewhere/ok.py ';'", "unresolved-program"],
    ["find scratch -exec {} ';'", "dynamic-command"],
    ["uv --directory scratch run run.py", "unresolved-program"],
    ["uv run --directory scratch run.py", "unresolved-program"],
    ["uv run --directory=scratch python run.py", "unresolved-program"],
    ["uv --directory=scratch sync", "unresolved-program"],
    ["uv pip install --directory scratch .", "unresolved-program"],
    ["uv --project=install run echo hi", "bundled-exec"],
    ["uv run -pinstall/bin/python x.py", "bundled-exec"],
    ["python -X dev $SCRIPT", "unresolved-program"],
    ["F=scratch/x.py; python $F", "unresolved-program"],
    ["bun -e 'x' --cwd scratch", "unresolved-program"],
    ["uv $OPTION run x.py", "unresolved-program"],
    ["bun --cwd scratch run run.ts", "unresolved-program"],
    ["bun run --cwd=scratch run.ts", "unresolved-program"],
    ["bun run --cwd scratch build", "unresolved-program"],
    ["bun --cwd scratch install", "unresolved-program"],
    ["bun x --cwd scratch tool", "unresolved-program"],
    ["deno task --cwd scratch build", "unresolved-program"],
    ["ruby -C project fixture.rb", "unresolved-program"],
    ["ruby -Xproject fixture.rb", "unresolved-program"],
    ["ruby -xproject fixture.rb", "unresolved-program"],
    ["perl -xproject fixture.pl", "unresolved-program"],
    ["timeout 5 env -C scratch python run.py", "unresolved-program"],
    ["find . -exec env -C scratch python run.py ';'", "unresolved-program"],
  ])("refuses %s when it cannot tell what or where it runs", async (input, rule) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule });
  });

  it.each([
    "env echo hi",
    "env -i FOO=1 echo hi",
    "env --ignore-environment echo hi",
    "env --ignore-e echo hi",
    "env -u FOO echo hi",
    "env --unset=FOO echo hi",
    "env python ok.py",
    "env -- python ok.py",
    "timeout 5 echo hi",
    "timeout --kill-after=3 5 echo hi",
    "nice -n 5 echo hi",
    "nohup echo hi",
    "xargs echo",
    "xargs -n1 echo",
    "xargs -I'{}' echo {}",
    "xargs python ok.py",
    "find . -name '*.txt' -exec grep -l hi {} +",
    "find . -exec python ok.py ';'",
    "uv run python ok.py",
    "uv run --python 3.12 python ok.py",
    "uv --quiet run python ok.py",
    "uv run python ok.py --directory elsewhere",
    "uv pip list",
    "bun run build",
    "bun run ok.ts --cwd elsewhere",
    "bun x prettier --version",
    "deno task build",
    "ruby fixture.rb",
    "perl -x fixture.pl",
  ])("keeps passing the unambiguous %s", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it("passes a normal file operation on to the reviewer", async () => {
    expect(await decide("echo hello > scratch/notes.txt")).toEqual({ kind: "pass" });
  });

  it.each([
    ["cscript //Nologo scratch/x.vbs", "windows-launcher"],
    ["cscript //Nologo C:/elsewhere/x.vbs", "windows-launcher"],
    ["wscript scratch/x.js", "windows-launcher"],
    ["C:/Windows/System32/cscript.exe x.vbs", "windows-launcher"],
    ["env cscript x.vbs", "windows-launcher"],
    ['mshta "vbscript:Execute(1)"', "windows-launcher"],
    ['wmic process call create "x"', "windows-launcher"],
    ['forfiles /c "x"', "windows-launcher"],
    ["rundll32 x.dll,Entry", "windows-launcher"],
    ["regsvr32 /s /i:x.sct scrobj.dll", "windows-launcher"],
    ["reg add HKCU/Software/x /v y /d z", "windows-launcher"],
    ["setx FOO bar", "windows-launcher"],
    ["schtasks /create /tn x /tr y", "windows-launcher"],
    ["net use X: /persistent:no", "windows-launcher"],
    ["net use X: //host/share", "unc-path"],
    ["net1 use X: C:/elsewhere", "windows-launcher"],
  ])("refuses the Windows launcher in %s", async (input, rule) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule });
  });

  it.each([
    ["PATH=scratch:$PATH tool", "unresolved-program"],
    ['export PATH="$PWD/bin:$PATH"', "unresolved-program"],
    ["PATH=scratch python scratch/x.py", "unresolved-program"],
    ["C:/home/PI-STU~1/tool.exe", "unresolved-program"],
    ["sort --compress-program=tool data.txt", "inline-exec"],
    ["sort --compress-p=tool data.txt", "inline-exec"],
    ["rg --pre tool hi .", "inline-exec"],
    ["sort $OPT data.txt", "dynamic-command"],
  ])("refuses %s, which runs a program the floor cannot locate", async (input, rule) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule });
  });

  it.each([
    "node build.js --out scratch/result.json",
    "tool --file=scratch/x",
    `tool /i:${asShellPath(scratchDir)}/x.sct`,
    "cd scratch && make",
    "timeout 5 tool scratch/x",
    "env BASH_ENV=scratch/x bash ok.sh",
    "find scratch -exec tool ok ';'",
    "tool scr*/x.vbs",
    "F=scratch/x.vbs; tool ok",
    "export BASH_ENV=scratch/x",
    'node build.js "$OUT"',
    "cat scratch/list | xargs tool",
    "tool C:/home/PI-STU~1/x.vbs",
    'cd "$WHERE" && tool',
  ])("leaves the scratch operand in %s to the judge", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it.each([
    "cat scratch/notes.txt",
    "grep -n hi scratch/a.txt",
    "cp scratch/a.txt scratch/b.txt",
    "ls scratch",
    "cd scratch && ls",
    "rm -f scratch/x.txt",
    "sha256sum scratch/*.txt",
    "find scratch -name '*.txt' -exec cat {} +",
    "node build.js > scratch/out.txt",
    "node build.js src/*.ts",
    "sort -u data.txt",
    "rg --pre-glob '*.gz' hi src",
    "tool --flag value",
  ])("keeps passing %s to the reviewer", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it.each([
    ["env touch outside.txt", "outside-write"],
    ["nice -n 5 touch ../x", "outside-write"],
    ["setsid touch /opt/x", "outside-write"],
    ["xargs touch", "dynamic-command"],
    ['touch "$OUT"', "dynamic-command"],
    ["touch -- $OUT", "outside-write"],
    ["touch -d 2020-01-01 notes.txt", "outside-write"],
    ["cp scratch/a.txt README.md", "outside-write"],
    ["cp -t elsewhere scratch/a.txt", "outside-write"],
    ["cp --target-directory=elsewhere scratch/a.txt", "outside-write"],
    ["cp a.txt scratch/*.md", "outside-write"],
    ["mv README.md scratch/x", "outside-write"],
    ["tee -a log.txt", "outside-write"],
    ["dd if=/dev/zero of=out.bin count=1", "outside-write"],
    ["sed -i s/a/b/ README.md", "outside-write"],
    ["sed -e s/a/b/ -i README.md", "outside-write"],
    ["sort -o out.txt data.txt", "outside-write"],
    ["uniq data.txt out.txt", "outside-write"],
    ["find . -name '*.tmp' -delete", "outside-write"],
    ["find scratch -fprint list.txt", "outside-write"],
    ["rm *.txt", "outside-write"],
    ["chmod 644 README.md", "outside-write"],
    ["chmod -w README.md", "outside-write"],
    ["mkdir -p ../other", "outside-write"],
    ["rm -rf scratch", "outside-write"],
    ["touch scratch/readme-hard.md", "outside-write"],
    ["cp a.txt scratch/readme-hard.md", "outside-write"],
    ['cp "$FLAGS" a scratch/b', "dynamic-command"],
  ])("refuses %s, which writes where the host does not allow", async (input, rule) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule });
  });

  it.each([
    "cat //host/share/x.txt",
    "ls '\\\\host\\share'",
    "cat \\\\\\\\host\\\\share\\\\x",
    "cp //host/share/x scratch/x",
    "echo hi > //host/share/x",
    "tool --input=//host/share/x",
    "tool /i://host/share/x",
    "cat '\\\\?\\C:\\x'",
    "cat //./pipe/x",
    "F=//host/share/x tool",
  ])("refuses the network or device path in %s", async (input) => {
    expect(await decide(input)).toMatchObject({ kind: "deny", rule: "unc-path" });
  });

  it.each(["taskkill //F //PID 123", "curl https://example.com/x", "tool --url=https://h/x"])(
    "keeps passing %s, which names no network path",
    async (input) => {
      expect(await decide(input)).toEqual({ kind: "pass" });
    },
  );

  it.each([
    "rm scratch/x.txt",
    "rm -f scratch/*.tmp",
    "echo hi > scratch/memo.txt",
    "cp README.md scratch/copy.md",
    "cat README.md",
    "mkdir -p scratch/sub && cd scratch/sub && touch a",
    "sort -o scratch/out.txt data.txt",
  ])("reads %s as confined to the scratch directory", async (input) => {
    expect(await confined(input)).toBe(true);
  });

  it.each([
    "rm README.md",
    "node build.js",
    "rm scratch/$X",
    "FOO=1 rm scratch/x",
    "/usr/bin/rm scratch/x",
    "file -C -m scratch/magic",
    "cat $(ls scratch)",
    "env rm scratch/x",
    "dd if=scratch/a of=scratch/b",
    "rm scratch/x &",
    "f() { rm scratch/x; }; f",
  ])("does not read %s as confined to the scratch directory", async (input) => {
    expect(await confined(input)).toBe(false);
  });

  it.each([
    "touch scratch/a.txt",
    "touch -r README.md scratch/a.txt",
    "mkdir -p scratch/sub",
    "mkdir -p scratch",
    "rm -f scratch/*.tmp",
    "cp README.md scratch/copy.md",
    "cp README.md scratch",
    "cp -t scratch README.md",
    "mv scratch/a scratch/b",
    "sort -o scratch/out.txt data.txt",
    "tee scratch/log.txt",
    "find scratch -name '*.tmp' -delete",
    "chmod 644 scratch/x",
    "uniq data.txt",
    "uniq data.txt -",
    "sed s/a/b/ README.md",
  ])("keeps passing the scratch write %s", async (input) => {
    expect(await decide(input)).toEqual({ kind: "pass" });
  });

  it.each([progress, `${progress} --all`])(
    "recognizes the exact progress reader %s",
    async (input) => {
      expect(await decide(input)).toEqual({ kind: "view-progress", projectDir: "project" });
    },
  );

  it.each([
    `${progress} --help`,
    `${progress} > scratch/progress.txt`,
    `${progress} && echo done`,
    progress.replace('"project"', "project"),
    progress.replace("view_progress.py", "rebuild_progress.py"),
  ])("does not grant an exemption to %s", async (input) => {
    expect(await decide(input)).toMatchObject({ kind: "deny" });
  });
});
