# 環境の事実

> English: [en/env-preamble.md](../en/env-preamble.md)

Pi Studio は、モデルが学習データの既定値から推測する代わりに、動いているこの機械の事実をモデルに伝えます。どの bash が使えるか、そのパスをどう書くか、時計をどう読むか、などです。推測を外したモデルは、bash コマンドを実行して失敗を見てから、やり直します。

- **何をするか。** この機械についての事実の短い文が、子セッションを含むすべてのセッションの system prompt に加わります。毎ターン、現在時刻の 1 行のメッセージも付きます。
- **on か off か。** 常に on です。VS Code の設定はなく、[Workspace Sandbox](security.md#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効) にも依存しません。Pi Studio だけの機能で、pi CLI にはありません。
- **変える。** `AGENTS.md` に `<pi-studio-env id="env">` のブロックを書きます。本文があれば既定の文面を置き換え、空なら事実を止めます。そのブロックを書き、確かめるのが、スキル `pi-studio-env` です（[スキル `pi-studio-env`](#スキル-pi-studio-env)）。
- **動いているか見る。** エージェントに「あなたへの指示から、この機械について何が分かっていますか。OS、シェル、パスの書き方は？」と尋ねます。伝えられた事実から答えます。

改行コードは、この事実には含まれません。Pi Studio は、モデルが触れたファイルそのものを見て、その改行コードを保ちます。[触れたファイルの改行](defaults-and-tools.md#触れたファイルの改行)を参照してください。同じスキルは、`AGENTS.md` 向けの規則の雛形も入れます（[`AGENTS.md` 向けの規則の雛形](context-files.md#agentsmd-向けの規則の雛形)）。

## 既定でモデルに伝えること

system prompt のどこにも環境のブロックがないとき、Pi Studio はこの機械で観測した内容から作った文面を追記します。

- **OS** — Windows、macOS、Linux のどれか。
- **bash のパス**（Windows のみ）— このセッションで実際に解決された bash（Git Bash/MSYS、WSL、Cygwin のいずれか）と、その絶対パスの書き方。WSL のセッションが MSYS 前提の助言に誘導されません。
- **時刻** — 注入されたタイムスタンプを、今日の日付を自分で計算せずにそのまま写すこと、新しいタイムスタンプはオフセット付きの ISO8601 で書くこと、の指示。
- **機械の事実** — ファイルシステムが大文字小文字を区別するか（agent の設定ディレクトリ `~/.pi/agent/` のボリュームで調べます）。Windows では、`chmod` が効かないこと。

例として、Windows で Git Bash を使う機械の文面は次のようになります（抜粋。モデルに届く文面は英語です）:

```
## platform
OS: Windows.

## bash command paths
bash is Git Bash/MSYS: absolute paths in bash commands must lead with a drive letter (/c/...); ...

## current time
Copy the value of an injected "[env] current time: <ISO8601>" line verbatim whenever you need the current date or time; never compute it yourself. ...

## machine facts
- The filesystem is case-insensitive (probed on the volume of the agent config directory): paths that differ only in case name the same file.
- `chmod` has no effect; new files are mode 755 regardless of umask, so it cannot gate script execution.
```

観測できなかった事実（調べても答えが得られなかったもの）は、行ごと省かれます。推測で書くことはありません。コンソールのコードページは既定の文面に入りません。読むには PowerShell を起動するためで、書くのはスキルだけです。

現在時刻の値そのものは、毎ターン会話に加わる短いメッセージ `[env] current time: <ISO8601>` です。セッションに保存され、チャットには表示されません。セッションが待機中に拡張が自分のメッセージで始めるターン（たとえば todolist のピッカーで **Execute now** を選んだ後や、skill-fork の結果が戻ったとき）では、system prompt には事実が加わりますが、時刻のメッセージは加わりません。

事実は作業ディレクトリごとに 1 回だけ読み、同じ VS Code ウィンドウの後続のセッションと子セッションが再利用します。答えが得られない調べがあった読み取りは保持されないので、次のセッションが読み直します。

## `<pi-studio-env>` ブロックで置き換える・止める

Pi Studio は組み立て後の system prompt から環境のブロックを探し、見つかったものに応じて追記する内容を決めます。環境のブロックは、`id` がない `<pi-studio-env>` ブロック、またはちょうど `id="env"` の `<pi-studio-env>` ブロックです。`generate` と `install` が書くのは後者の形です。それ以外の `id` を持つブロックは[規則の雛形](context-files.md#agentsmd-向けの規則の雛形)で、ここでは数えません。

| system prompt にあるもの                                      | 既定の文面 | 現在時刻   | その他                                                                                                                       |
| ------------------------------------------------------------- | ---------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 環境のブロックなし                                            | 追記する   | 追記する   | —                                                                                                                            |
| 本文のある環境のブロック                                      | 追記しない | 追記する   | Windows で、このセッションで解決された shell の bash 行がブロックにそのまま含まれていなければ、`[env] <bash 行>` を 1 行追記 |
| 空の環境のブロック `<pi-studio-env id="env"></pi-studio-env>` | 追記しない | 追記しない | 何も追記しない                                                                                                               |

- 止める方法は空の環境のブロックだけです。タグの間が空白だけでも空として扱われます。書く形は `<pi-studio-env id="env"></pi-studio-env>` です。`id` のない `<pi-studio-env></pi-studio-env>` も同じ環境のブロックとして読まれ、同じように止まります。`id` が `id='env'` など別の綴りの空のブロックは規則の雛形として読まれ、何も止めません。
- 本文のある環境のブロックは、既定の文面を、書いた文面に置き換えます。自由に編集できます。時刻の段落を消しても、時刻のメッセージは止まりません。追記される bash 行は、Git Bash 向けに書いたブロックが、WSL に解決されたセッションを誤らせないためのものです。
- 閉じタグのない環境のブロックは、本文のあるブロックとして扱われます。自己終了の `<pi-studio-env/>` も同じで、既定の文面は止まりますが、時刻は止まりません。両方を止めるには、空のブロックを書きます。

### 置き場所

global の `~/.pi/agent/AGENTS.md` に置きます。pi が組み立てる system prompt の一部になるテキストは、すべて見えます。context file（`AGENTS.md`、`CLAUDE.md`）、`SYSTEM.md`、`APPEND_SYSTEM.md` です。そのあとで別の拡張が足すテキストは見えません。`.pi/rules/*.md` や `.claude/rules/*.md` のルール（Rules Directory）や、taskflow、Role Mode が足すテキストに置いたブロックは効きません。[トラブルシューティング](#rules-directory-のファイルに置いた-pi-studio-env-のブロックが効かず既定の文面も届く) を参照してください。

pi は、agent ディレクトリと、作業ディレクトリからファイルシステムの root までのすべてのフォルダの `AGENTS.md` を読み、すべてを足します。1 つのフォルダで読むのは 1 ファイルだけで、`AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD` のうち最初に存在するものです。そのため、`AGENTS.override.md` があるフォルダでは、そのフォルダの `AGENTS.md` はまったく読まれず、そこにあるブロックは効きません。

### ブロックとして数えるもの

- 行の先頭にある開きタグだけが数えられます。文中、インラインコード、字下げした行の言及は数えられません。コードフェンスの中でも、行の先頭にあるタグは数えられます。そのため、`AGENTS.md` のフェンス付きコードブロックにブロックの例を載せると、それも書いたブロックとして扱われます。
- ブロックは、種類にかかわらず、開きタグから、その後で最初に現れる `</pi-studio-env>` までです。閉じタグのないブロックはプロンプトの末尾まで続き、その後ろの開きタグをすべて取り込みます。そのため、閉じていない規則の雛形は、後ろにある環境のブロックを隠します。そのブロックは数えられません。
- Pi Studio が開きタグから読む属性は `id` だけで、ほかの属性は無視されます。`id` がないブロック、またはちょうど `id="env"`（二重引用符で、`=` の前後に空白がない）のブロックが環境のブロックです。それ以外の `id` を持つブロックは規則の雛形です。`id='env'`、`id = "env"`、`id=env`、`id="ENV"`、`id=""`、`id="worktree"` はすべて雛形です。
- 環境のブロックが複数あるとき（たとえば global のファイルと project のファイルに 1 つずつ）、本文のある環境のブロックが 1 つでもあれば、全体が「本文のあるブロック」になります。空になるのは、すべての環境のブロックが空のときだけです。そのため、project の空の環境のブロックでは、global のブロックの文面を止められません。
- 数えるのは環境のブロックだけです。規則の雛形があっても環境のブロックがなければ、ブロックなしとして扱われ、既定の文面と時刻が追記されます。bash 行を追記するかどうかを決めるときも、規則の雛形の文面は見ません。
- 旧タグ `<env-preamble>` は認識されません。`APPEND_SYSTEM.md` に残っていても、その文面はただのテキストで、既定の文面も追記されるので、同じ事実が 2 回モデルに届きます。旧ブロックを消すか、環境のブロックに置き換えてください。

## スキル `pi-studio-env`

このスキルは、この機械で観測した内容から環境のブロックを生成し、変更を見せたあとで `AGENTS.md` に書き込み、書いたブロックが古くなっていないかを確かめます。エージェントに普通の言葉で頼みます。例: 「global の AGENTS.md に pi-studio-env のブロックを生成して」「pi-studio-env のブロックが古くなっていないか確認して」。拡張に同梱されたスクリプトがあれば、メインセッションに出ます。子セッションには出ません。

- **`generate [global|project]`** は環境のブロックを出力します（既定は `global`）。どちらも同じ事実を出力し（Windows ではコンソールのコードページも含みます）、違いは `install` が書く場所だけです。
- **`install [global|project]`** は、そのフォルダで pi が読む context file にブロックを足します（`global` は agent ディレクトリ、`project` は作業フォルダ）。すでに環境のブロックがあれば置き換えます。最初の実行は何も書かず、変更を diff と `Plan digest` で出力します。エージェントが diff を見せて尋ね、あなたが同意したあとにだけ、`--yes <digest>` つきで同じコマンドをもう一度実行して書きます。その間にファイルや観測した事実が変わると、コマンドは `REFUSED` と出して何も書かないので、最初からやり直します。置き換えると、生成された文面に加えたあなたの編集は消えます。残したいときは `check` を使います。`install project` は先に警告します。ブロックはこの機械の事実なのに、たいてい git で管理されるファイルに入るためです。
- **`check`** は、pi が読む context file の環境のブロックを、その場所向けに新しく生成した文面と比べ、結果を `up to date`、`differs from the freshly generated text`、空のブロック（書いたとおり事実を止めます）、閉じタグのないブロックとして報告します。片側にしかない行を並べます。意図して変えた行と、古くなった行は区別できません。エージェントが差分を読んで書き直しを提案し、何かが書かれる前に diff を見られます。

このスキルは、規則の雛形の一覧表示とインストールもします（[`AGENTS.md` 向けの規則の雛形](context-files.md#agentsmd-向けの規則の雛形)）。`install` が書くのを拒む場合、`check` の各結果の文言と警告は、[env-preamble-template.md](../../dev/env-preamble-template.md#pi-studio-env-スキル-install-と-check-の仕様)にあります。生成される文面とその書き換え方も同じファイルにあります。

## この機能に含まれないもの

Workspace Sandbox がモデルに見せる allowed roots の一覧は sandbox の機能で、有効な間だけ入ります。[security.md](security.md#システムプロンプトに入る-allowed-roots) を参照してください。

## トラブルシューティング

### Rules Directory のファイルに置いた `<pi-studio-env>` のブロックが効かず、既定の文面も届く

**症状**: `.pi/rules/*.md` や `.claude/rules/*.md` のファイルや、拡張が system prompt に足すほかのテキストに `<pi-studio-env>` ブロックを置いても、モデルには既定の文面が届く。本文のあるブロックは既定の文面と並んで届くので、同じ事実が 2 回届く。空のブロックは何も止めない。

**原因**: Pi Studio は、自分の処理が走る時点の system prompt からブロックを探す。それは pi が組み立てたテキストで、context file（`AGENTS.md`、`CLAUDE.md`）、`SYSTEM.md`、`APPEND_SYSTEM.md` である。その後に Rules Directory、taskflow、Role Mode が足すものは探されず、そこにあるブロックはただのテキストである。

**対処**: ブロックを `~/.pi/agent/AGENTS.md`（または project で pi が読む `AGENTS.md`）に移す。[置き場所](#置き場所) を参照。
