# Todolist

> English: [en/todolist.md](../en/todolist.md)

Todolist は、エージェントが `todo_write` ツールで持つタスクリストです。タイムラインのチェックリストと、入力欄の下の 1 行の **Todolist** 行の 2 か所に出ます。エージェントが始める前に承認したい計画や、進み具合を追いたい長い作業に向いています。

## 有効にする

Todolist は**デフォルトでは無効**です。拡張は Pi Studio に同梱されているので、別にインストールする必要はありません。

1. **`pi.todolist.enabled`** を on にします。VS Code の設定（`todolist` で検索）か、設定パネル（`/settings`）の VS Code settings の節で変えます。
2. `/reload` を実行します。この設定は `/reload` の後に効き、開いているタブは作り直されます。

off の間は、`todo_write` ツールとその description は読み込まれず、チェックリストも Todolist 行も出ません。Todolist はメインセッションだけで動き、subagent や skill-fork の子セッションでは動きません。on にしたあとは、計画を 2 通りの方法で得られます。エージェントに頼む方法（承認する計画。[ユーザ指示の計画](#ユーザ指示の計画draft--ピッカー)）と、エージェントが自分で多段の作業を追跡する方法（[エージェント自律の追跡](#エージェント自律の追跡)）です。

## 動作の仕組み

LLM は全アイテム配列を指定して `todo_write` を呼び出す。各アイテムは 4-status 線形ライフサイクル: **draft → pending → in_progress → completed**。payload には `origin`（`"user_directed"` / `"agent_internal"`）も含まれ、新規アイテムの初期 status を決定する。

## ユーザ指示の計画（draft + ピッカー）

![ユーザ指示の計画を draft に保存したところ: タイムラインの Todolist のチェックリスト、Execute now／Refine／Save to file／Discard／Cancel の 5 行のアクションピッカー、その下のステップを展開した Todolist 行](../images/todolist-plan-picker.png)

`origin: "user_directed"`（ユーザが明示的に計画を依頼）の場合、新規アイテムは **draft** で始まる。draft が 1 件以上残っている間は他ツール呼び出しが block される。draft アイテムはピッカー（Refine または Discard）経由でのみ削除でき、既存の draft を含まない `todo_write` payload はエラーで拒否されて LLM に全件再送を促す。リストに draft が残ったままエージェントが実行を終えると、5 つの行を持つピッカーが表示される。下の 4 つのアクションと **Cancel** である。**Cancel** はピッカーを閉じるだけで何も変えない。リストは draft のままで、エージェントがリストに draft を残したまま次に実行を終えたときに、ピッカーがまた出る。

- **Execute now** — draft を一括で pending に遷移し "Execute the todolist. Start with: &lt;step1&gt;" を送信して再開
- **Refine** — テキスト入力を開き "Refine the todolist based on this feedback: &lt;input&gt;" を送信
- **Save to file** — OS ネイティブ保存ダイアログ（デフォルトは workspace ルート）を開き、markdown チェックリスト形式で保存
- **Discard** — 確認後リストを全消去し、LLM にアプローチ放棄を通知

## エージェント自律の追跡

`origin: "agent_internal"`（LLM が自発的に多段作業を追跡）の場合、新規アイテムは **pending** で始まり、ピッカー無しでそのまま実行が継続される。

## 表示と永続化

リストは 2 か所に出る。

- **タイムラインのチェックリスト。**`todo_write` を呼んだ assistant メッセージの位置に、`Todolist · <done>/<total>` を見出しにしたカードが描かれる。見出しには、draft が残る間は `· <n> draft`、`origin` を表す `· user-directed` か `· agent-internal`、呼び出しの実行中や失敗時は `· [streaming]` か `· [error]` が続く（空のリストは `Todolist (empty)`）。各アイテムは 1 行で、`◐` は draft（斜体）、`☐` は pending、`▶` は in_progress、`☑` は completed（取り消し線と薄い表示）、そのあとに番号とテキストが続く。`todo_write` を呼ぶたびに自分のチェックリストが描かれるので、タイムラインにはリストの履歴が残り、最新のカードが今の状態を表す。
- **入力欄の下の Todolist 行。**ステータスバーと Checkpoint バーの下にある 1 行（[チャットのステータスバー](chat-screen.md#チャットのステータスバー)）。進捗を `<mode> <done>/<total> [<origin>] ▸` で示す（たとえば `in_progress 2/5 [agent_internal] ▸`）。`<mode>` はリストにある中で最も優先度の高い status（draft、次に in_progress、次に pending、次に completed）で、`<origin>` は `user_directed`、`agent_internal`、`none` のいずれか。クリックすると手順が 1 行ずつ展開する（`✓ 1. text` は完了、`○ 2. text` は未完了）。リストが空の間は隠れる。アクションのピッカーが開いている間は、選ぶ前にリストを確かめられるよう、手順が自動で展開する。

セッション再開・fork 時は session history の最新の todolist イベントから自動復元される — 最新の `todo_write` の状態、ただしその後に Discard していれば空リストが復元される。
