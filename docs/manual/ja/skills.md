# skill と prompt template

> English: [en/skills.md](../en/skills.md)

skill は、エージェントが従える手順を書いたものです。prompt template は、1 つのコマンドで送る定型文です。どちらもふつうの Markdown ファイルです。このページでは、置き場所、実行のしかた、skill を専用のセッションで動かす方法を説明します。

## skill とは

skill は、`SKILL.md` というファイルを持つフォルダです。ファイルは短いヘッダ（frontmatter）で始まり、その後に手順が続きます。

```markdown
---
name: release-notes
description: Write release notes from the commits since the last tag
---

1. Run `git describe --tags --abbrev=0` to find the last tag.
2. List the commits since that tag with `git log <tag>..HEAD --oneline`.
3. Group them into Added, Changed and Fixed, and write the notes.
```

- `description` は必須です（1024 文字まで）。エージェントはすべての skill の名前と description を見ていて、タスクが合うときだけ `SKILL.md` の全文を読みます。description は「何をするか、いつ使うか」で書きます。
- `name` は小文字・数字・単独のハイフンで書きます（64 文字まで）。`name` がなければフォルダ名が使われます。
- `description` がない、または空の skill は読み込まれません。`name` が不正な skill は、警告つきで読み込まれます。

## skill の置き場所

| 場所                                                          | 範囲                                                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.pi/agent/skills/<skill>/SKILL.md`                         | あなた用。全ワークスペース（フォルダは `PI_CODING_AGENT_DIR` に従います）                                                                                |
| `<workspace>/.pi/skills/<skill>/SKILL.md`                     | この workspace。信頼された workspace のときだけ読まれます（[Project Trust](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)） |
| skill を含む [pi package](packages.md)                        | パッケージを入れた範囲                                                                                                                                   |
| [Pi Studio に付いてくる skill](#pi-studio-に付いてくる-skill) | Pi Studio 自身が出します                                                                                                                                 |

サブフォルダも探され、`SKILL.md` を持つフォルダが 1 つの skill です。同じ名前の skill が 2 つあれば、先に見つかったほうが使われ、もう一方は衝突として報告されます。skill を足したら `/reload` を実行します。

## skill を実行する

- **名前を入力する。** `/release-notes` で実行できます。`/skill:release-notes` は同じことの明示的な形です。名前の後ろに入力したものは、skill と一緒にエージェントへ渡ります。
- **コマンドメニューから選ぶ。** `/` と入力して選びます。skill は `pi.enableSkillCommands` が on（既定）の間、メニューに並びます。off にしてもメニューから隠れるだけで、`/<name>` と入力すれば実行できます。
- **エージェントに選ばせる。** タスクが description に合えば、エージェントが自分で skill を読みます。

## prompt template

prompt template は、`/<name>` と入力したときに送られる文を書いた Markdown ファイルです。`~/.pi/agent/prompts/`（全ワークスペース）か `<workspace>/.pi/prompts/`（この workspace。信頼された場合だけ）に置きます。ファイル名がコマンドになります。`review.md` なら `/review` です。

```markdown
---
description: Review a file for bugs
argument-hint: <file>
---

Review $1 for bugs. List each problem with its line, then a fix.
```

`/review src/app.ts` は「Review src/app.ts for bugs. …」を送ります。文の中の `$1`・`$2` は引数（空白を含むものは引用符で囲みます）、`$@` と `$ARGUMENTS` はすべての引数、`${1:-default}` は引数がないときの既定値です。`description` がなければ、ファイルの最初の行がメニューに出ます。

## 別のセッションで動く skill（context: fork）

ヘッダに `context: fork` を持つ skill は、サブエージェントのように別のセッションで動き、結果だけを返します。長い作業があなたの会話に残りません。既定では off です。

**有効にする。** `pi.skillFork.enabled` を `true` にして `/reload` を実行します。自分の skill フォルダにある skill は fork し、シェルコマンドも実行できます。workspace の `.pi/skills/` にある skill は、その workspace が信頼されているときだけ fork します。

**書き方。**

```markdown
---
name: summarize-changes
description: Summarize the uncommitted changes of this repository
context: fork
effort: basic
allowed-tools: read, grep, bash
---

Run `git status --short` and `git diff --stat`, then summarize what changed in five bullet points.
```

`/summarize-changes`（または `/skill:summarize-changes`）で実行します。skill は新しいセッションで動き、その出力が答えとして戻ります。エージェント自身が fork の skill の `SKILL.md` を読んだときも同じです。skill の本文の代わりに、子の結果を受け取ります。

fork で意味を持つヘッダのキー:

| キー                                | 内容                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context: fork`                     | 必須。skill を専用のセッションで動かします                                                                                                                           |
| `agent`                             | system prompt と既定値を与える[エージェント定義](subagent.md#エージェント定義)の名前                                                                                 |
| `model`                             | モデル、または順に試すモデルのリスト                                                                                                                                 |
| `effort`                            | `basic`・`pro`・`ultra`。その難度に設定したモデルと thinking level が使われます（[subagent.md](subagent.md#タスク難度モデルの設定)）。`model` が空のときに使われます |
| `allowed-tools`、`disallowed-tools` | 子が使える（使えない）ツール。`allowed-tools` を省くと、子は呼べる全ツールを得ます。Claude Code の書き方も受け付けます                                               |
| `extensions`                        | 子に読み込む拡張パッケージ                                                                                                                                           |
| `arguments`                         | コマンドの後ろに入力する引数の名前。それぞれが本文の `$name` になります                                                                                              |
| `shell`                             | `` !`command` `` の行に使う `bash`（既定）か `powershell`                                                                                                            |

fork の skill の本文にある `` !`git status --short` `` のような行は実行され、その出力が、子が始まる前にその行と置き換わります。信頼できない場所の skill では、代わりに `[shell injection skipped: untrusted source]` が入ります。子の作業は、そのセッションの使用量に数えられ（[subagent.md](subagent.md#停止確認と結果)）、委譲の上限（`pi.childSession.timeoutSeconds`）が適用されます。

## Pi Studio に付いてくる skill

| skill                                                    | 用途                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pi-studio-env`                                          | `AGENTS.md` の環境のブロックを書き、確かめ、規則の雛形を入れます（[env-preamble.md](env-preamble.md)） |
| `pi-studio-caddy`                                        | Browser Access の Caddy の設定を手伝います（[browser-access.md](browser-access.md#caddy-を用意する)）  |
| `wiki-init`、`wiki-query`、`wiki-view`、`wiki-view-stop` | `pi.llmWiki.enabled` のときのナレッジベース（[llm-wiki.md](llm-wiki.md)）                              |
| `progress`、`pj-rules`                                   | `pi.taskflow.enabled` のときの、プロジェクトの進捗と規則（[taskflow.md](taskflow.md)）                 |

## 関連ページ

- [subagent.md](subagent.md): fork の skill が使う子セッション
- [packages.md](packages.md): skill と prompt template をパッケージとして入れる
- [chat.md](chat.md#スラッシュコマンド): スラッシュコマンドの全体
- [custom-tools.md](custom-tools.md): 従う手順ではなく、モデルが呼べるスクリプトが要るとき
