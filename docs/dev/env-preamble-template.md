# 環境プリアンブル: `<pi-studio-env>` の生成結果の例と書き換え方

`local:env-preamble`（ハーネス）は、system prompt に環境のブロック（`id` 無しか `id="env"` の `<pi-studio-env>` ブロック）が無ければ、この機械の観測から作った既定本文を入れる。環境のブロックを置くと、既定本文の代わりにそのブロックの本文が使われる（環境のブロックの有無と本文の有無による 3 状態は [architecture.md](architecture.md) の「環境プリアンブル（`local:env-preamble`）」）。ブロックはスキル `pi-studio-env` の `generate` が作り、`install` が `AGENTS.md` に書く。**optional** — ブロックが無くても pi/pi-studio は動作し、既定本文が入る。この文書は、生成される文面の例と、それを書き換えるときに知っておくことを載せる。ユーザ向けの説明は [../manual/en/env-preamble.md](../manual/en/env-preamble.md)。

文面の正本は `src/env-facts/render.ts`（`renderBody`）で、この文書の例は 1 つの機械の出力である。例と `render.ts` が食い違ったら `render.ts` が正しい。

## 適用条件

生成されるブロックの開きタグは `<pi-studio-env id="env">`。読む属性は `id` だけで、`id` が無いか `id="env"` のブロックが環境のブロック、それ以外の `id` のブロックは AGENTS.md 向けの規則の雛形（この文書の対象外）である。文面は観測から生成するので、特定の OS や shell を前提にした固定の本文は無い。観測に失敗した事実は、行ごと省かれる（推測値を書かない）。

生成の対象は 2 つで、書く事実が違う。

- `generate global`（`install global`）: 機械単位の事実を書く。書き込み先は agent ディレクトリ。
- `generate project`（`install project`）: `generate global` と同じ事実を書く。違うのは書き込み先（作業ディレクトリの context file）だけ。`install project` は、tracked な `AGENTS.md` に機械依存の事実が入ることを実行前に警告する。

文面は改行コードについて何も書かない。触れたファイルの改行は `local:line-endings` がファイルのバイトから扱う（[architecture.md](architecture.md) の「触れたファイルの改行（`local:line-endings`）」）。`check` は、環境のブロックの `- core.autocrlf` で始まる行を、生成した文面とブロックの両側で比べない（今の本文はその行を書かないが、作り直していないブロックには残りうる）。`install` で作り直すと、その行は消える。

コードページは、スキルの生成にだけ入る（ハーネスの既定本文には入れない。取得に PowerShell の起動が要り、毎 session では重いため）。

## 配置

- 案内する置き場所は global の `~/.pi/agent/AGENTS.md`（trust ゲート無し。全プロジェクトに効く）。`install` は、対象の階層で pi が読む context file に書く。
- 検知されるのは、組み立て後の system prompt に入るもの: context files（`AGENTS.md` / `CLAUDE.md`）、`SYSTEM.md`、`APPEND_SYSTEM.md`。後続の拡張が足すもの（`.pi/rules/*.md` など）は検知されない（[known-issues.md](known-issues.md)）。
- context file は、global と、cwd から上の各ディレクトリの分が足される。同じディレクトリでは `AGENTS.override.md` → `AGENTS.md` → `AGENTS.MD` → `CLAUDE.md` → `CLAUDE.MD` の先に見つかった 1 つだけが読まれる（[resource-loader.ts](../../../pi/packages/coding-agent/src/core/resource-loader.ts) の `loadContextFileFromDir`）。`AGENTS.override.md` があるディレクトリの `AGENTS.md` にあるブロックは、読まれないので効かない。
- `APPEND_SYSTEM.md` に置いても検知はされるが、案内する置き場所ではない。pi は project の `.pi/APPEND_SYSTEM.md`（trust 済みのときだけ）と global の `APPEND_SYSTEM.md` を、先に見つかった方だけ読む（`discoverAppendSystemPromptFile`）ので、project 側を置くと global 側は読まれない。

## 自動配布はしない

ハーネスはこのファイルや `AGENTS.md` を書かない。スキルの `install` は、差分と plan digest を出す dry run の後、ユーザが同意して `--yes <digest>` で再実行したときだけ書く。既存のユーザ設定を無断で変更しないため。

## 生成結果の例

次は `generate global` の出力。Windows、Git Bash の機械で観測した本文（`src/env-skill/main.ts` から実行）に、開きタグ（`id="env"` つき）を付けてある。コードページ 932 は、その機械の PowerShell が返した値。`generate project` も同じ本文になる。

```
<pi-studio-env id="env">
Read these facts instead of falling back on training-data defaults for this machine's shell and clock.

## platform
OS: Windows.

## bash command paths
bash is Git Bash/MSYS: absolute paths in bash commands must lead with a drive letter (/c/...); a leading slash without a drive letter (/foo) is silently rewritten against the Git install directory. File-tool arguments (read, write, edit, grep, find, ls) accept any form.

## current time
Copy the value of an injected "[env] current time: <ISO8601>" line verbatim whenever you need the current date or time; never compute it yourself. In a taskflow `@log` entry, the `iso_ts=` value from `[Progress Session]` takes priority.
Writing a fresh timestamp: offset-aware ISO8601 at second precision (2026-08-06T16:47:44+09:00), not the UTC `Z` form that `new Date().toISOString()` gives.

## machine facts
- The filesystem is case-insensitive (probed on the agent config directory's volume): paths that differ only in case name the same file.
- `chmod` has no effect; new files are mode 755 regardless of umask, so it cannot gate script execution.
- The console code page is 932 (Shift_JIS), not UTF-8: non-ASCII output of a Windows-native executable can appear as mojibake. Corrupted-looking text is not "no output".
</pi-studio-env>
```

構成は `renderBody` の順に、導入文、`## platform`、`## bash command paths`（win32 で shell が解決できたときだけ）、`## current time`、`## machine facts`（大小文字の区別、win32 の `chmod`、コードページ）。観測できなかった事実は行ごと、shell が解決できなければ `## bash command paths` の節ごと無くなる。

## 書き換え方

- ブロックの本文を書き換えると、ハーネスの既定本文は入らない。時刻の message（`[env] current time: <ISO8601>`）は、本文から時刻の段落を消しても入り続ける。
- ブロックが本文を持ち、現在の shell の shell 行（`## bash command paths` の行）がブロックのどこにも文字列としてそのまま含まれないとき、ハーネスは `[env] <shell 行>` を 1 行足す。shell 行を書き換えた場合も足されるが、内容は観測した正しい事実で、害はトークンの増加だけ。
- タグの開き行は、行頭に置く。ハーネスは行頭の開きタグだけを数える（文中やインラインコードの言及は数えない。コードフェンスの中でも、行頭なら数える）。開きタグに属性があっても検知する。読む属性は `id` だけで、`id` が無いか `id="env"` なら環境のブロック、それ以外なら規則の雛形のブロックとして扱う。
- 環境のブロックの閉じタグを消すと、本文ありとみなされる（停止にはならない）。止めるには `<pi-studio-env id="env"></pi-studio-env>`（間が空白だけでもよい）を置く。`id` 無しの `<pi-studio-env></pi-studio-env>` も同じ環境のブロックとして止める。環境のブロックが複数あるときは、1 つでも本文があれば本文あり。project 側の空タグでは global 側の本文は止められない。規則の雛形のブロックは、空でも何も止めず、本文の有無の判定にも入らない。`id='env'` のように綴りが違う空タグは雛形のブロックとして読まれ、止まらない。
- 古くなったかどうかは、スキルの `check` が、生成した文面との行の比較で調べる。意図して直した行は差として毎回出る。
- 旧タグ `<env-preamble>` は検知しない。残っていると既定本文と二重に届く。

## 追加ブロック: scratchpad（コピペ可）

pi には harness による scratchpad の注入が無い（`pi/packages/coding-agent/src` に `scratchpad` の文字列 0 件、`core/system-prompt.ts` に temp dir の注入なし）。Claude Code が system prompt で与えている session 単位の作業ディレクトリに相当するものを、この文面だけで与える。

**AGENTS.md の、`<pi-studio-env>` ブロックの外に置くこと。** 置き場所は `<pi-studio-env>` ブロックと同じ `AGENTS.md`（global は `~/.pi/agent/AGENTS.md`、project は pi が読む `AGENTS.md`）で、ブロックの中には入れない。中身が機械非依存（path はすべて workspace 相対）なので、機械の事実を載せるブロックの文面や、`check` の行の比較に混ぜない。ハーネスの検知は行頭の `<pi-studio-env>` の開きタグだけを数えるので、このブロックは検知の対象外で、ハーネスがこの内容を注入することもない。ブロックの中に置くと、`install` がブロックを置き換えるときに消える。

前提: session id は bash / powershell tool の子プロセス env にのみ入る（`PI_SESSION_ID`。`core/tools/bash.ts` の `resolveSpawnContext`、既定有効）。pi-studio と同じ session 作成経路（`createAgentSessionServices` → `createAgentSessionFromServices`）の組み込み bash tool で、`PI_SESSION_ID` など 5 変数が入り、`AI_AGENT` と `PI_CODING_AGENT` が空であることを実測した（SDK 層で tool を直接実行。installed VSIX の window は未確認）。file tool の path 解決は `~` 展開のみで環境変数を展開しないため、bash で一度絶対 path を得てから file tool に渡す手順になっている。

```
## scratchpad
Scratchpad root: <cwd>/.pi/scratchpad/
Session scratch dir: <root>/$PI_SESSION_ID/ ($PI_SESSION_ID is set only in the bash tool; if empty, use <root>/unknown/).
- On first use in a session, and again after context compaction, run:
  d="$PWD/.pi/scratchpad/${PI_SESSION_ID:-unknown}"; mkdir -p "$d"; printf '*\n' > "$PWD/.pi/scratchpad/.gitignore"; echo "$d"
  then pass the printed absolute path to file tools.
- Every temporary file goes there (intermediate results, throwaway scripts, captured output) — never under _projects/, elsewhere in the repo, /tmp, or the OS temp dir.
- A scratchpad path given in the prompt wins over one you derive. When you spawn a child session, pass yours in its prompt.
- A later "Scratchpad root:" line anywhere in this conversation replaces this one for the rest of the session.
- Nothing there is indexed, captured, committed, or cleaned up. Copy out anything worth keeping.
```

補足:

- **根の差し替え**は `Scratchpad root:` 行の後出し優先。extension（`before_agent_start` の戻り値 `systemPrompt` に 1 行追記）でも skill（本文に 1 行）でも出せる。モデルは注入元を区別しない（`before_agent_start` が受け取るのは組み立て済みの 1 本の文字列）。extension の追記は `APPEND_SYSTEM.md` の後ろ、skill 本文は user turn 側なので、両方ある場合は skill が勝つ。
- 差し替え先は `.pi/scratchpad/` か `tmp/` 配下に限ること。pi 版 taskflow はこの 2 つの prefix を capture 対象外にする方針で、それ以外の根に書くと source 変更として記録される。
- **step 別の出力先という概念は置かない。** path を名指しする行はすべて根の差し替えとして扱う。「今の作業に応じてモデルが根を選ぶ」形は成立しない（モデルには判定材料が無い）。
- `.gitignore` を根に置くため、その配下は pi の `find` / `grep` tool から見えなくなる（両 tool は `.gitignore` を尊重する）。中身を探すときは bash の `rg --no-ignore` か絶対 path の `read` を使う。
- `.pi/scratchpad/` は project trust を要求しない。trust 対象は `settings.json` / `mcp.json` / `extensions` / `skills` / `prompts` / `themes` / `SYSTEM.md` / `APPEND_SYSTEM.md` の名前指定のみ（`core/trust-manager.ts`）。resource 走査の対象にも入らない。
- child session: `general-purpose` のように systemPrompt が空の agent はこのブロックを読むため、放っておくと自分の session id で別 dir を作る。親が prompt に自分の path を書いて渡すこと（上記文面の 3 番目の項目がその受け側）。

## pi-studio-env スキル: install と check の仕様

利用者向けの要約は [env-preamble.md](../manual/en/env-preamble.md#the-pi-studio-env-skill)。ここには、`install` が書くのを拒む場合と、`check` の出力の文言を置く。

### install

- **書き込み先のファイル**: そのフォルダで pi が読むファイル（`AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD` のうち最初に存在するもの）。どれも無いときだけ `AGENTS.md` を作る（`CLAUDE.md` の隣に `AGENTS.md` を作ると、pi が `CLAUDE.md` を読まなくなるため）。`global` は agent ディレクトリ、`project` は作業ディレクトリ。
- **2 段の実行**: 1 回目は何も書かず、変更を diff と `Plan digest` で出力する。同意の後に `--yes <digest>` を付けて同じコマンドを実行すると書く。その間にファイルか観測した事実が変わると、digest が合わず `REFUSED` を出し、exit 1 で何も書かない。
- **何も書かない 3 つの場合**: 置き換える環境のブロックに閉じタグがない。置き換え先が無く、かつファイルに閉じタグのない種類を問わないブロックがある（後ろに足したブロックが、そのブロックの一部として読まれるため）。ファイルの改行が CRLF と LF の混在。それ以外では、ファイルの改行コードと先頭の BOM を保つ。
- **置き換える範囲**: 最初の環境のブロックだけ。規則の雛形はそのまま。`id` のないブロックは `id="env"` の形に書き直す。環境のブロックが複数あるときは最初だけを置き換え、残りは報告する。`id='env'` のように別の綴りの `id` を持つブロックは置き換えず、そのまま残すと警告する。
- **`- core.autocrlf…` の行**: 生成する文面は改行コードの行を持たない。`- core.autocrlf…` の行を持つ既存のブロックは、`install` で作り直すとその行が落ちる。
- **リンクの先**: 書き込み先がリンク（シンボリックリンク、または親フォルダがリンクかジャンクション）なら、実パスを出力し、同じファイルを読む別のプログラムにも届くと警告する。Windows では、大文字小文字や区切り文字だけが違うパスはリンクではない。
- `install project` は、環境のブロックがこの機械の事実で、たいてい追跡されるファイルに入ることを先に警告する。`--policy <id>` の規則の雛形にはこの警告は出ない（雛形は機械の事実を持たない）。

### check

`check` は、pi が読む context file（global、続いて作業ディレクトリの最も外側の祖先から作業ディレクトリ自身まで）を並べ、環境のブロックを、その場所向けに新しく生成した文面と比べる。global のファイルは global の事実、project のフォルダはそのフォルダの事実と比べる。規則の雛形のブロックは同梱の雛形と 1 行ずつ比べる。出力は次の部分から成る。

- ファイルごとに `environment blocks: N`。規則の雛形があれば `, policy blocks: N` が続く（コマンドと出力は規則の雛形を「policy」と呼ぶ）。
- どのファイルにも環境のブロックがないとき: `No environment block (<pi-studio-env id="env">, or one without an id) in the context files: the harness injects its default body for this machine.`
- 環境のブロックごとに、`up to date`、`empty block, the harness injects nothing (stop marker)`、`no closing tag, not compared`、`differs from the freshly generated text` のいずれか。本文のある閉じたブロックには、生成文にだけある行と、ブロックにだけある行を出す。
- `id` のない環境のブロックには、環境のブロックとして読まれるという注記。本文があれば `install` で `id="env"` の形に書き直せると添える。空のブロックには、そのまま止めること、形だけを変えるなら `<pi-studio-env id="env"></pi-studio-env>` を手で書くことを添える（`install` は生成文で置き換えてしまうため）。閉じタグのないブロックには、`install` が拒むので先に閉じることを添える。
- `Policy blocks:` の節。規則の雛形ごとに 1 行: `up to date`、`empty block`、`no closing tag, not compared`、`unknown id (no bundled template), not compared`、`differs from the bundled template`（雛形にだけある行とブロックにだけある行を添える）。`id` が小文字・数字・ハイフンの `id="<value>"` の形でないブロックは比べない。その `id` が `env`（`id='env'`、`id = "env"`）のときは、環境のブロックとして読まれないこと、空でも既定の文面を止めないこと、`<pi-studio-env id="env">` と書くべきことを出す。

警告として出すもの: 閉じタグのない環境のブロックまたは規則の雛形。本文のある環境のブロックが複数ある（それぞれがそのままモデルに届く）。同じ `id` の規則の雛形が複数ある（同梱の雛形がある `id` では、`install --policy <id>` がファイル内の最初の 1 つだけを置き換えることを添える）。同じフォルダの別のファイルが優先されて pi が読まないファイル（`AGENTS.override.md` の隣の `AGENTS.md` など）。そのファイルのブロックの数も添える。

`check` は、環境のブロックの `- core.autocrlf` で始まる行を、両側とも比較から外す。その行だけが違うブロックは `up to date` で、その行を変えても差には出ない。意図して変えた行と古くなった行は区別できず、規則の雛形にもバージョン番号がないので、変えた行は `check` のたびに差として出る。`check` が読むのは `AGENTS.override.md`・`AGENTS.md`・`CLAUDE.md` だけで、`SYSTEM.md` と `APPEND_SYSTEM.md` は読まない。

## 設計判断の由来

- 決定は spec 保守者の内部記録「pi-studio-env-preamble」（`id` の扱いと規則の雛形の詳細は `specs/pi-studio-env-policy.md`）と、[design-notes.md](design-notes.md) の「環境プリアンブルの再設計（`<pi-studio-env>`、2026-11-10）」。タグは版の属性を持たず、版不一致の警告も無い
- 適用条件は観測から生成する（spec D5）。機械非依存の内容は scratchpad ブロックだけで、`<pi-studio-env>` の外に置く
- 時刻の参照優先順位（`@log` は taskflow の `iso_ts=` が正）は、生成本文の `## current time` 節にある（`render.ts`）
