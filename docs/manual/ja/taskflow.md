# プロジェクトとタスク（taskflow）

> English: [en/taskflow.md](../en/taskflow.md)

taskflow は、フォルダの `_projects/` の下にあるふつうのファイルで、仕事を**プロジェクト**と**[タスク](glossary.md#タスク)**として管理し、いま取り組んでいるプロジェクトの文脈をエージェントに渡します。このページでは、プロジェクトとは何か、どう始めるか、何ができるかを説明します。メッセージがどのプロジェクトのものかを伝える（`pj:`）、進捗を記録する（`/progress`）、プロジェクトの規則を持つ（`/pj-rules`）の 3 つです。同じプロジェクトを、[kanban.md](kanban.md) はボードとして見せます。

## taskflow がすること

- **プロジェクト**は、1 つのまとまった仕事（機能、リポジトリ、長い調査など）です。`_projects/` の下のフォルダで、`_projects/index.md` に載ります。
- **タスク**は、プロジェクトの中の 1 つの仕事です。Markdown ファイル 1 つで、**入っているフォルダがそのまま状態**になります: `tasks/0_todo/`（未着手）、`tasks/1_in_progress/`（作業中）、`tasks/2_done/`（終わって、あなたが承認したもの）。各タスクのファイルにはログがあり、そのタスクに取り組んだセッションごとに 1 行が付きます。
- **セッションのプロジェクト**は、チャットがいま取り組んでいるプロジェクトです。メッセージの先頭に `pj:<project>` と書くか、入力欄の上のプロジェクトのドロップダウンで選びます。それ以後、エージェントは毎ターン、そのプロジェクトの文脈を受け取ります: プロジェクトの概要、作業中のタスクの要約、プロジェクトの規則です。ターンが終わると、したことをタスクのログに記録します。
- すべてがフォルダの中のファイルです。ほかのファイルと同じように、読む・編集する・commit することができ、[カンバンボード](kanban.md)が描くのも、このファイルです。

taskflow は既定では off です。別の pi package（[`@gigamori/pi-taskflow`](https://github.com/gigamori/pi-extensions/blob/main/packages/taskflow/README.md)）でもあり、Pi Studio が同梱しています。

## 有効にする

1. `pi.taskflow.enabled` を on にします（VS Code の設定、または設定パネル `/settings` の **VS Code settings** セクション。**Pi: Setup** からも on にできます）。
2. すでに開いているチャットでは `/reload` を実行します。
3. [`uv`](https://docs.astral.sh/uv/) を入れ、VS Code の `PATH` に通します。taskflow は、スクリプトを `uv run` で動かします。起動できなかったとき（たとえば `uv` が無いとき）は、そのセッションの残りの間 hook を止め、[Pi Taskflow の出力 channel](#出力-channelpi-taskflow) に警告を 1 つ書きます。

見えるもの: 入力欄の上の **context row** に、プロジェクトのドロップダウン、**?**、**+** が出ます（[chat-screen.md](chat-screen.md#入力欄の上の行)）。taskflow が on の間は、エージェントの `ask_user` tool（チャットの中のフォームでの質問）も、`pi.askUser.enabled` の値にかかわらず on になります。`/progress` と `/pj-rules` の skill は、変更の承認をあなたに尋ねるのにこれを使います。

次の設定が taskflow のものです（全部の一覧は [settings.md](settings.md)）。

| 設定                                                    | 既定    | 内容                                                                                                                                                                                                                 |
| ------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pi.taskflow.enabled`                                   | `false` | taskflow を on にします。`/reload` で反映されます。メインのセッションでだけ動きます。[Restricted access](browser-access.md#restricted-access) のページは、プロジェクトを読めますが、何も変えません。                 |
| `pi.taskflow.kanban.enabled`                            | `false` | [カンバンボード](kanban.md)を足します。`pi.taskflow.enabled` も要ります。                                                                                                                                            |
| `pi.taskflow.routerProvider`、`pi.taskflow.routerModel` | 空      | 2 つの router ヘルパー（[下記](#プロジェクトが自動で選ばれる仕組み)）のモデルです。設定パネルの **Taskflow router model** の行か、`Pi: Select Router Model` で選びます。空のときは、ヘルパー自身のモデルを使います。 |
| `pi.taskflow.reminderMode`                              | `full`  | `full` か `manifest`: taskflow のガイドラインを、毎ターン、どこまで繰り返すか。`manifest` は短く、安く済みます。`/reload` で反映されます。                                                                           |
| `pi.taskflow.sweepMax`                                  | `50`    | 各ターンの終わりに、古い状態ファイル（プロジェクトの無いセッションの状態で、7 日より前のもの）を、古いものから最大この数だけ削除します。`0` は何も削除しません。`/reload` で反映されます。                           |

## 最初のプロジェクトを用意する

最小の構成は次のとおりです（フォルダは、VS Code で開いているフォルダです）。

```
_projects/
  index.md                      プロジェクトの一覧
  my-project/
    index.md                    プロジェクトの目的
    tasks/
      0_todo/
        2026-12-22_first-task.md   タスク 1 つ
```

`_projects/index.md` は、1 列目がプロジェクトのフォルダ名の表です。

```markdown
| Project    | Description              | Target        |
| ---------- | ------------------------ | ------------- |
| my-project | What this project is for | the repo/path |
```

`_projects/my-project/index.md` は短い概要です。

```markdown
# my-project

1 行: このプロジェクトの目的。

## Target

- 仕事が着地するリポジトリ・package・path

## Scope

- プロジェクトが扱う範囲
```

タスクは、状態のフォルダに置く `<日付>_<短い名前>.md` という Markdown ファイルです。`priority`（`HIGH`・`MID`・`LOW`）、`created`、`updated` が必須で、題名は最初の見出し、ログは最後の部分です。

```markdown
---
priority: MID
created: 2026-12-22
updated: 2026-12-22
---

# Add the export button

## Goal

The report page has an Export button that downloads a CSV.

## Next Steps

- Write the endpoint.

<!-- @log:begin -->
<!-- @log:end -->
```

2 つのマーカーの間のログは、エージェントが書きます。そのタスクに取り組んだセッションごとに 1 行です（`- 2026-12-22T09:15:00+09:00 [s:1a2b3c4d5e6f]: started`）。手で書くものではなく、中の行が書き換えられることもありません。

これらのファイルを自分で作る必要はありません。

1. context row のプロジェクトのドロップダウンの隣の **+** を押して名前を打つ（またはメッセージの先頭に `pj:my-project` と書く）。**+** は、名前をドロップダウンに足して選ぶだけで、ファイルは作りません。
2. メッセージを送ります。フォルダに `_projects/` がまだ無ければ、taskflow がヘッダー行つきの `_projects/index.md` と、各セッションの状態（どのプロジェクトか）を入れる `_projects/_state/` フォルダを作ります。
3. プロジェクトに `progress.md` がまだ無ければ、エージェントは、プロジェクトのファイルを作ってよいかの承認を求め、承認するまで何も書きません。承認すると、`_projects/my-project/index.md` を作り、`_projects/index.md` に行を足し、`progress.md` を生成します（`progress.md` は、`/progress rebuild` がタスクファイルから作り直すタスクの表で、手では書きません）。
4. エージェントにタスクを頼みます（「…のタスクを作って」）。エージェントは、`tasks/0_todo/` にタスクファイルを書きます。

そのほかのファイルは任意です。`rules.md`（[プロジェクトの規則](#プロジェクトの規則pj-rules)）と、プロジェクトと一緒に残したい知識を入れる `project-notes/` フォルダです。プロジェクト名はフォルダ名で、英数字・`_`・`-` を使います。`_projects/index.md` の Project のセルは、その名前そのもの（Markdown のリンクなら、ラベルがその名前のもの）でなければならず、どのセルにも `|` を入れられません。[kanban.md](kanban.md#プロジェクト名はディレクトリに解決される必要がある)を参照してください。複数のフォルダを開いているときは、taskflow はチャットの primary root を使います（[kanban.md](kanban.md#ボードが読む場所-projects-root)）。

## メッセージのプロジェクトを選ぶ（`pj:`）

メッセージの先頭の `pj:<project>` は、`<project>` をセッションのプロジェクトにします。エージェントは、このターンと以後のターンで、プロジェクトの概要・タスクの要約・規則を受け取り、あなたが変えるまでそのプロジェクトで作業を続けます。

| 書く・押すもの         | 起きること                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pj:my-project`        | プロジェクトを選びます。                                                                                                                          |
| `pj:none`              | プロジェクトを外します。プロジェクトが無いと、taskflow はエージェントの文脈に何も足しません。                                                     |
| `pj:?`（**?** ボタン） | いまの作業に合うプロジェクトの一覧を taskflow に出させます。エージェントは候補の行 `- <project> — <label>: <reason>` を出します。何も変えません。 |
| ドロップダウン         | `_projects/index.md` のプロジェクトと、セッションのプロジェクトを並べます。選ぶと、入力欄の先頭にその `pj:` が入ります。**(none)** は外します。   |
| **+**                  | 新しいプロジェクト名を尋ね、ドロップダウンに足して選びます。ファイルは作りません。                                                                |

![入力欄の上のコンテキストの行: プロジェクトのドロップダウン（demo-app）、? と + のボタン、mode のドロップダウン、role のボタン。入力欄には、ドロップダウンが書いた `pj:demo-app` の接頭辞が入っている](../images/chat-context-row.png)

`pj:` が効くのは、メッセージの先頭から 500 文字以内に、ひとつの語として（`pj:` に続けて英数字・`_`・`-`）あるときだけです。通常の新規チャットはプロジェクト `(none)` で始まり、セッションを再開すると、そのセッションが持っていたプロジェクトが戻ります。ドロップダウンの細かい動き（タブを切り替えたときに何が残るか、消した prefix がどうなるか）は、[role-mode.md](role-mode.md#選択の寿命)と [chat.md](chat.md#セッション別の入力)にあります。

見えるもの: プロジェクトが設定されている間、エージェントは返答の先頭に `[pj:<project>]` を付けます。プロジェクトが設定されている間、エージェントは通常、答える前に短いヘルパー（`taskflow:project-router`。`Agent` tool のカードとして出ます）でターンを始めます（[プロジェクトが自動で選ばれる仕組み](#プロジェクトが自動で選ばれる仕組み)）。

メッセージの先頭 500 文字以内に `norouter` があると、taskflow はそのターンの文脈に何も足しません。

## 進捗を記録する（`/progress`）

`/progress <やりたいこと>` は、タスクの確認・着手・完了を言葉で行う方法です。メインのセッションで動き、プロジェクトが要ります（先に `pj:<project>` を書くか、ドロップダウンで選びます。なければ `no project; set with pj:<project> first` と答えます）。

| 打つもの                                            | 内容                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/progress check`                                   | タスクファイルと `progress.md` のずれ、古くなったタスク、承認待ちのタスクを探します。何も変えません。                                                  |
| `/progress audit`                                   | プロジェクトのタスクの読み取り専用の監査を出します。                                                                                                   |
| `/progress rebuild`（または `sync`）                | タスクファイルから `progress.md` の表を作り直します。                                                                                                  |
| `/progress start <task>`、「export のタスクに着手」 | タスクを `0_todo/` から `1_in_progress/` へ移します（`2_done/` からは、開き直します）。                                                                |
| `/progress approve <task>`                          | タスクを `1_in_progress/` から `2_done/` へ移します。**承認できるのはあなただけです**: エージェントが自分でタスクを `2_done/` へ移すことはありません。 |
| `/progress unstart <task>`                          | タスクを `0_todo/` に戻します。                                                                                                                        |

仕組み: 小さなヘルパー（`taskflow:progress-router`）があなたの言葉を読み、どの操作のどのタスクかを答えます。`start`・`approve`・`unstart` では、エージェントがそのあと計画（`action`、`targets`）を示し、`Execute <action> on N target(s)?` と尋ねます。`-y` を付けると、この質問を飛ばします。`check`・`audit`・`rebuild` は尋ねません。言葉が理解されなければ `cannot parse`、複数のタスクが当てはまれば `ambiguous` と一覧、どれも当てはまらなければ `no match` と答えます。どれも何も変えません。

`pj:` は、コマンドの前に（`pj:my-project /progress check`）も、コマンドの中に（`/progress check pj:my-project`。言葉から取り除かれます）も書けます。taskflow は、その行を `progress` skill に書き換えるので、そのターンで skill の手順が動きます。限界が 2 つあります: `/progress` のタスク名や `/pj-rules` の規則の文面の中に、素の言葉として書いた `pj:name` は、プロジェクトと読まれて、文から取り除かれます（残したいときは、バッククォートを直に付けて `` `pj:demo` `` にします）。違う 2 つのプロジェクトを書いた行は、書き換えません。エージェントが答えている最中にキューに入れたメッセージも、書き換えません。行が文字列のままモデルへ届いたときは、[トラブルシューティングの項目](troubleshooting.md#pj-の-prefix-の後の-skill-が文字列のままモデルへ届いた)を参照してください。

各タスクの進捗が行き着く先: エージェントは、タスクの `## Next Steps` を最新に保ち、そのタスクに取り組んだターンの終わりにログへ 1 行足します。ターンの終わりに、taskflow が、作業を記録するためにエージェントにもう 1 段階を求めることがあります（`taskflow:progress-capture` ヘルパー）。`Agent` のカードとして見えます。これらに設定は要りません。

## プロジェクトの規則（`/pj-rules`）

プロジェクトは `_projects/<project>/rules.md` を持てます。そのプロジェクトのために、エージェントが守る規則です（「`src/` を編集し、`dist/` を直接編集しない」など）。全体の規則ではなく、そのプロジェクトがセッションのプロジェクトのときに効きます。

- **エージェントに見えるもの**: プロジェクトに切り替えたときはファイル全体、以後は毎ターン、規則の見出しの短い一覧が思い出させる形で付きます。ファイルの frontmatter に `inject_every_turn: true` を書くと、毎ターンファイル全体を送ります。`max_lines`（既定 100）は収めたい大きさで、それより長いファイルには警告が出るだけです。
- **書式**: 短い frontmatter と、規則ごとに 1 つの `## ` 見出し、その下に規則の文。見出しの無い規則は、思い出させる一覧に出ません。
- **`/pj-rules show`** は、規則と、見出しと行の数を出します。何も変えません。
- **`/pj-rules <あなたの言葉>`** は、規則を足したり直したりします（「規則を足して: `dist/` を直接編集しない」）。エージェントは変更を diff で示し、`Apply this change to <project>'s rules.md?` と尋ね、あなたが yes と答えてから書きます。`-y` はありません。規則はそのプロジェクトの毎ターンに送られるので、いつも確認します。`rules.md` は、いつでも手で編集してもかまいません。
- **優先順位**: 同じ動作について規則と有効な [mode](role-mode.md) が食い違うときは mode が勝ちます。そのターンのあなたの言葉（「今回だけ」）は、いつもの規則に優先します。安全のための確認は規則ではなく、規則で弱めることはできません。

## プロジェクトが自動で選ばれる仕組み

taskflow は、あなたに代わってプロジェクトを選ぶことはありません。プロジェクトは、あなたが `pj:`（またはドロップダウン）で決めたものです。自動なのは、プロジェクトが決まったあと、エージェントが受ける助けです。**[router](glossary.md#router)** と呼ぶ 2 つの短いヘルパーエージェントが、子セッションの中で、1 回ずつ呼ばれてこれを行います。

- `taskflow:project-router` は、プロジェクトが設定されている間のターンの始めと、`pj:?` のときに呼ばれます。プロジェクトのファイルを読み、このターンがどのタスクのことか、古くなったものが無いかをメインのエージェントに伝えます。`pj:?` では、`_projects/index.md` のプロジェクトを意味で順位づけます。読むだけです。
- `taskflow:progress-router` は、`/progress` の行の言葉を、操作とその対象のタスクに直します（[進捗を記録する](#進捗を記録するprogress)）。読むだけです。

router は、タイムラインに `Agent` tool のカードとして見え、短いモデルの呼び出しを 1 回使います。モデルを選ぶには、設定パネルの **Taskflow router model** の行か、コマンドパレットの **`Pi: Select Router Model`** を使います。どちらも `pi.taskflow.routerProvider` と `pi.taskflow.routerModel` に書きます。router は、そのペア、自分のモデル（`sonnet`）、セッションのモデルの順に試します。解決できないモデルは飛ばされます（どれも解決できないときは、[Pi Taskflow の出力 channel](#出力-channelpi-taskflow) に警告が出ます）。tool を 1 つも呼ぶ前に失敗したモデル（使用量制限や認証情報が無いときなど）も飛ばされ、その provider は 10 分間（次のセッションの開始まで）は再び試されません。どのモデルも失敗したときは、それぞれを並べたエラーが返ります。

## subagent の子への project context

taskflow が有効なとき、プロンプトの先頭 500 文字以内に `pj:<project>` がある [subagent](subagent.md) の子は、その project の `index.md` と `rules.md` の本文を、画面に出ない context として受け取る（`_projects/<project>/` は、main session と同じやり方で子の作業ディレクトリから探す）。子には、依頼と rules が衝突したら rules に従い、衝突を結果で報告するよう伝える。ただし、プロンプトの中の mode の契約は、それが扱う行動について引き続き優先する。taskflow の project context のうち、それ以外（routing、progress の要約、session の state）は子に入らず、子が main session の project を変えることもない。project の task・progress・notes は main session が持つ。

- token を自動で付ける仕組みは無い。taskflow の guideline が main session のモデルに、子のプロンプトの先頭近くへ `pj:<今の project>` を入れるよう求める。入れるかどうかはモデル次第である。
- subagent の子のプロンプトは `Task: <task>`、handoff の context があれば handoff の後ろに `Task: <task>` が続く形なので、handoff モードでは token を handoff の先頭に置く。
- `pj:none`、`pj:?`、その 500 文字以内の `norouter`、500 文字より後ろの token では、何も入らない。`_projects/` の下に無いディレクトリを指す `pj:` では、代わりに 1 行の通知が入り、子は綴りの誤りを報告できる。
- 対象外: taskflow の `Agent` tool（`taskflow:<agent>`）が起こした子、agent 定義の `extensions:` に `@gigamori/pi-taskflow` を含まない子、そして Claude Code で Agent tool が起こした subagent（プロンプトを読む hook が無い）。fork する skill の子には、token が展開後の skill 本文の先頭 500 文字以内に入ったときだけ届く。
- Pi Studio では、subagent の子が project context を受け取るかも、その rules に従うかも、確認できていない。

## `Agent` ツールの期限

taskflow の `Agent` ツールの 1 回の呼び出しには、順に試すモデル候補を含めて呼び出し全体で 600 秒の期限がある。期限になると、実行中の子を止め、残りの候補は試さず、`failed on all candidates …` で失敗する。止めた候補は `stopped at the call deadline`、試さなかった候補は `skipped: not tried` と表示され、メッセージの末尾に期限が付く。この期限は Studio でも同じ。

## 出力 channel「Pi Taskflow」

Pi Studio は、taskflow の hook が何をしたかの記録を残します。**表示 → 出力** を開き、ドロップダウンから **Pi Taskflow** を選びます。channel はいつもあり、行が出るのは、taskflow が on で hook が動いたときだけです。1 行は、時刻、レベル（`info`・`warn`・`error`）、メッセージで、どのスクリプトが動いたか、何秒かかったか、終了コード、何を出力したか、時間切れや起動できなかった hook（たとえば `uv` が無いとき）、解決できなかった router のモデルが出ます。taskflow が何もしていないように見えるときは、まずここを見てください（[troubleshooting.md](troubleshooting.md#ログの場所)）。

## トラブルシューティング

### 複数のワークスペースフォルダ（multi-root）

- **bash は絶対パスが必要** — `bbb/foo.ts` のようなルート名指定はファイルツールでのみ機能する。シェルは primary ルートを基準にパスを解決する
- **同名のワークスペースルート**がある場合、解決は先頭一致の 1 つに固定される — 意図しないルートのファイルに解決されることがある
- **ワークスペースモード**（single / multi-root / no-folder）はセッション生成時にスナップショットされる。フォルダの開閉は新しいセッションでのみ反映される
- **primary ルートはセッション中に切替可能** — ステータスバーのパスをクリックするか **Pi: Switch Primary Root** を実行する。処理中のタブは処理が終わってから新しいルートへ移る。別の git リポジトリへ切り替える場合は確認ダイアログが出る。現リポジトリのチェックポイントは破棄されないが、切替中は復元できない

### 別のワークスペースフォルダで編集したタスクが progress に記録されない

仕様どおりの挙動である。taskflow が追跡する projects root はセッションごとに 1 つ — チャットセッションの primary workspace フォルダ直下の `_projects/` だけである。セカンダリフォルダ自身の `_projects/` ツリー配下の編集をタスクに紐付けないのは意図的で、primary ツリーの同名プロジェクトへ誤って書き込まないためである。`@log` は append-only であり、誤ったエントリは削除できない。拒否されたタスクファイル編集はディスク上に何の記録も残さない — スキップは拡張ログにのみ現れる（`bind-skip(foreign-root)`）。ただしセカンダリフォルダの `_projects/` ツリー配下に書かれた note や source ファイルは、セッション state の `touched_unbound` に絶対パスとして残る。セカンダリフォルダ配下であっても `_projects/` ツリーの外にある素の source ファイルは、この境界の対象**外**である。現行どおり紐付け対象から外れないので、`touched_unbound` に残るのに加えて、セッションの現在の active task の summary に現れうる。そのリポジトリを追跡させたい場合は、セッションの primary root にする（`Pi: Switch Primary Root`）か、そこでセッションを開始すること。

## 関連ページ

- [kanban.md](kanban.md) — プロジェクトとタスクを見せるボード
- [role-mode.md](role-mode.md) — プロジェクトのドロップダウンの隣で選ぶ `mode:` と `role:`
- [chat-screen.md](chat-screen.md#入力欄の上の行) — context row
- [subagent.md](subagent.md) — 子セッション。`pj:` でプロジェクトを渡せます
- [settings.md](settings.md) — すべての設定
