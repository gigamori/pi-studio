# Git Checkpoint

> English: [en/checkpoint.md](../en/checkpoint.md)

Git Checkpoint は、セッション中の任意の時点で作業ツリーの状態をスナップショットし、復元できる機能です — エージェントによるファイル編集のセーフティネットになります。[チェックポイント](glossary.md#チェックポイント)は、作業しているフォルダの git リポジトリに Pi Studio が保存するファイルの写しで、復元すると、ファイルがチェックポイントのときの状態に戻ります。Pi Studio は、ターンの中でエージェントが最初にファイルを変える前に自分で 1 つ作り、あなたもいつでも作れます。

## 有効にする

Git Checkpoint は**デフォルトは無効**です: git オブジェクトと `refs/pi-checkpoints/*` をリポジトリに書き込む機能で、素の `pi` CLI は同等の書き込みを行わないため、オプトインにしてあります。

1. `pi.gitCheckpoint.enabled` を on にします（VS Code の設定、または設定パネル `/settings` の **VS Code settings** セクション）。
2. すでに開いているチャットでは `/reload` を実行します。自動 checkpoint を取る部分はセッションの拡張を読み込むときに登録されるので、それより前に始まったセッションは、`/reload` するまで自動 checkpoint を取りません。変更の後に始めたセッションに `/reload` は要りません。
3. チャットの下に **Checkpoint バー**が出ているか見ます（[下記](#checkpoint-バー)）。出ていれば、設定は on です。

この設定は、tool のカードの下の **📄 Show diff** ボタンも有効にします（[Show diff](#show-diff)）。off にすると、復元と diff のプレビューの両方が止まります。Git Checkpoint が動くのはメインのセッションだけで、[Restricted access](browser-access.md#restricted-access) のページでは動きません。

このあとのいくつかの節に [worktree](glossary.md#worktree)（同じリポジトリの、もう 1 つの作業フォルダ）が出てきます。ふつうのフォルダで作業しているなら、数えられるのは開いているフォルダで、worktree の部分は読み飛ばせます。

ワークスペースが git リポジトリでない場合、`git init` と空の初期コミットを提案する確認ダイアログが表示されます。

## チェックポイントの作成

- **手動**: [Checkpoint バー](#checkpoint-バー)の `◉ Checkpoint` ボタン、またはチャット入力欄の `/checkpoint [ラベル]`（ラベルは任意）。どちらも、最初に小さなダイアログでラベルを尋ねます（`Checkpoint label (optional, leave empty for unlabeled):`）。空のままでかまいません。

![手動チェックポイントの前に出るラベル入力ダイアログ](../images/checkpoint-label.png)

- **自動**: ターンごとに最大 1 個、ファイル変更系ツール（edit, write, 破壊的な `bash`／`powershell` コマンド）の最初の実行直前に自動作成されます。保持数は `pi.gitCheckpoint.autoLimit`（デフォルト 50。worktree ごとに数え、超過分は古い順に削除。[上限設定](#上限設定)を参照）で制御します。[Shell Review](security.md#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効) が on のとき、`bash` コマンドではレビューの最中に少し早く取ることがあります（[下記](#shell-review-とチェックポイント)）
- ファイルを追跡せず別のリポジトリを含むリポジトリ（[下記](#ファイルを追跡せず別のリポジトリを含むリポジトリ)）と、アクセス規則が Git Checkpoint に書き込みを許さない場所（[下記](#アクセス規則)）では、どちらも作成しません。

## Checkpoint バー

![Checkpoint バーの 2 つの状態: 新しいセッションでは `no checkpoints`（上）、手動 1 つと自動 2 つの後は `3 (manual 1 / auto 2)`（下）。どちらも左に `◉ Checkpoint` ボタン](../images/checkpoint-bar-states.png)

Checkpoint バーは、チャットのステータスバーの下に出る 1 行です。`pi.gitCheckpoint.enabled` が on の間だけ、[Restricted access](browser-access.md#restricted-access) のページ以外で出ます。2 つの部分があります。

- **◉ Checkpoint** ボタン（ツールチップ `Create a git checkpoint of the current working tree`）は、任意のラベルを尋ねてから、手動のチェックポイントを作ります（[チェックポイントの作成](#チェックポイントの作成)）。
- 右端には、**このセッション**のチェックポイントの数が出ます（workspace 全体ではありません）。セッションに 1 つも無ければ `no checkpoints`、あれば `N (manual M / auto A)` です。合計 N 件のうち、M 件があなたが作ったもの、A 件が Pi Studio が自分で作ったものです。たとえば `3 (manual 1 / auto 2)` です。パネルが狭いときは、数は末尾を省略記号にして縮み、ボタンは幅を保ちます。

バーは、チェックポイントをすばやく作り、機能が動いていることを確かめるためのものです。復元するときは、[セッションツリー](sessions.md#セッションツリーtree)の `◉` マーカーを使います（[復元](#復元)）。

## 復元

![session tree で `◉` マーカーを選ぶと Checkpoint actions メニュー（Restore、Delete、Show diff）が開く](../images/checkpoint-restore-picker.png)

チェックポイントに戻るには、セッションツリーを開き（`/tree`。[セッションツリー](sessions.md#セッションツリーtree)を参照）、`◉` マーカーをクリックします。マーカーに出るのは、そのセッション自身のチェックポイントと、同じ worktree で作られた他セッションのチェックポイントです。小さな数が付いたマーカー（`◉²`）は、その地点の複数のチェックポイントを表します。**Checkpoint actions** というメニューが開きます。このセッションのチェックポイントには、次の項目が出ます（チェックポイントの名前はラベル、ラベルが無ければ時刻です）。

- `Restore: <ラベルか時刻>` — 作業ツリーをチェックポイントの状態に戻します（詳細は下）。
- `Delete: <ラベルか時刻>` — チェックポイントを削除します。消えるのは保存したスナップショットだけで、あなたのファイルは消えません。手動のチェックポイントは、先に `Delete checkpoint "<label>"?` と確認します（**Delete** か **Cancel**）。自動のものは、確認なしですぐ削除します。
- `Show diff: <ラベルか時刻>` — 何が変わったかを表示します（[Show diff](#show-diff)）。
- 復元のあと、その直前に作ったチェックポイントに `Undo restore: snapshot at <時刻>` と `Delete: pre-restore snapshot (<時刻>)`（下）。

メニューに並ぶのは、セッションが作業している worktree のチェックポイントだけです。クリックしたチェックポイントがすべて、まだある別の worktree のものなら、代わりに `These checkpoints belong to another worktree (<path>).` と通知します（[worktree への結び付け](#git-worktree-に結び付けたセッション)が止まっているセッションでは `These checkpoints cannot be used: this session's worktree is not available.`）。

- Restore はファイル削除を含め、作業ツリーをチェックポイント時点の状態に戻します。戻すのはセッションのフォルダの作業ツリー全体で、このチャットの変更に限りません。同じ作業ツリーで他のタブ・ウィンドウ・エディタ・ツールが行った変更も戻ります。git が ignore するファイルはそのまま残り、branch とその commit は変わりません。セッションのフォルダがリポジトリの最上位より下にあるときは、追跡ファイルはリポジトリ全体で戻りますが、追跡されていないファイルを消すのはそのフォルダの下だけです。作業ツリーの中の、自分の `.git` を持つフォルダ（別のリポジトリ）は戻らず、一覧にも出ません。
- 何かを変える前に、復元は確認します。確認は `Restore <root> to checkpoint "<label>"?` で始まり、次を示します:
  - `Deleted: N · Changed: M · Created: K` と、そのパス（deleted、changed、created の順。先頭の 20 件まで、残りは `… and N more`）。deleted は復元で消えるもの、changed は上書きされるもの、created はチェックポイントから書き戻されるものです。
  - `Other chats in this window working here: n`。別のウィンドウ、Web ホスト、pi の CLI のチャットは数えません。
  - `You can undo it with "Undo restore" in this chat's checkpoint menu.`

  ![復元の確認: `Restore <フォルダ> to checkpoint "Before edit"?`、パスつきの `Deleted: 2 · Changed: 1 · Created: 1`、ここで作機中のほかのチャットの数、Restore と Cancel のボタン](../images/checkpoint-restore-confirm.png)

- **Restore** を選ぶと進みます。**Cancel**、Escape、答えずに閉じたときは何も変わりません。チェックポイントは作られず、何も消えません。`Checkpoint restore cancelled.` と通知します。
- 確認はチャットの確認のダイアログで、VS Code のモーダルダイアログではありません。そのセッションを表示するすべての面（ブラウザのページを含む）に出て、どの面も表示していないセッションでは、答えるまで待ちます（[chat.md](chat.md#見ていないタブからの質問)）。
- 変わるパスが無い復元は、確認せずに進みます。パスを一覧にできなかったときは、確認に `pi-studio could not list the paths this restore changes.` と出し、そのうえで確認します。
- Restore を選ぶと、そこで復元前の自動チェックポイントを作ります。確認を出している間に書かれた変更もこれに入り、これで復元を取り消せます。作れなかったときは、追跡されていないファイルがバックアップなしで消えると知らせる 2 つ目の確認が出ます。**Restore without backup** で進み、**Cancel** では `Checkpoint restore cancelled (no safety snapshot).` で止まります。
- 通知 `Checkpoint restored: N file(s) changed` とチャットの `Files changed: N (added A, modified M, deleted D)` の数は、復元で変わったパスの数で、復元の直前の作業ツリーから数えます。added は書き戻したもの、modified は上書きしたもの、deleted は消したものです。数えられなかったときは、通知は `Checkpoint restored (the changed paths could not be counted)`、チャットは `Files changed: unknown` になります。
- **Undo restore**: 復元前のチェックポイントのマーカーから `Undo restore: snapshot at <時刻>` を選べます。同じ確認が出て、`Undo the restore of <root>?` で始まり `This cannot be undone from the checkpoint menu.` で終わります。取り消しは安全用のチェックポイントを作らないので、その確認を出している間に書かれた変更は、バックアップなしで消えます（通知の数には入ります）。`Delete: pre-restore snapshot (<時刻>)` は確認なしでそのチェックポイントを削除し、Undo restore も出なくなります。
- 復元は fork とは独立です — 復元で新しいセッションブランチは作成されません
- 同じフォルダを使うタブについては [sessions.md](sessions.md#同じフォルダで動くタブ) を参照。

### Show diff

**Show diff** は、チェックポイントが何を変えたかを表示します。チェックポイントを、同じセッションの同じ worktree の次のチェックポイントと比べます。次のものがまだ無いときは、いまの作業ツリーと比べます。diff の題は `Checkpoint diff: <label> → next checkpoint` か `Checkpoint diff: <label> → working tree` です。`pi.gitCheckpoint.enabled` が on の間は使え、他セッションのチェックポイントでも使えます。呼び出し方は 3 つあります。

- **📄 Show diff** — ファイルを書く・編集する tool（`edit`・`write`・multi-edit と notebook-edit の tool）のカードの下に出るボタンで、チェックポイントを作ったターンに出ます。そのファイル 1 つの変更を表示します（ツールチップ `Show diff for <path>`）。変更が無ければ `No changes for <path>` と出ます。
- **Checkpoint actions** メニューの `Show diff: <ラベルか時刻>`。チェックポイントが変えたすべてのファイルを表示します。
- [セッションダッシュボード](sessions.md#セッションダッシュボード)で開いた行のツリーの `◉` マーカー。

VS Code では、ファイル 1 つの diff は diff エディタに、複数ファイルの diff はファイルを並べる 1 つの tab に開きます（[diff が開く場所](#diff-が開く場所)）。[Power access](browser-access.md) のページでは、card の中に text として表示します。見せるものが無いときは、通知が `No changes in this checkpoint` と言います。チェックポイントの保存した写しが無いときは `Checkpoint no longer available in this workspace.` です。

## 上限設定

自動と手動のチェックポイントは、リポジトリが膨らまないよう、それぞれ上限まで保持します。古いものから削除されます。

| 設定                           | デフォルト    | 説明                                                                 |
| ------------------------------ | ------------- | -------------------------------------------------------------------- |
| `pi.gitCheckpoint.enabled`     | `false`       | Git Checkpoint 機能を有効化                                          |
| `pi.gitCheckpoint.autoLimit`   | `50`          | auto 由来 checkpoint の上限（worktree ごと。超過分は古い順に削除）   |
| `pi.gitCheckpoint.manualLimit` | `"unlimited"` | manual 由来 checkpoint の上限（worktree ごと。超過分は古い順に削除） |

上限は 1 つの worktree の checkpoint を数えます。ある worktree で checkpoint を作っても、別の worktree の checkpoint は削除されません。

上限は数値か文字列 `"unlimited"` です。

- 数値は、その由来の checkpoint を新しい順にその数だけ残します。上限を超える checkpoint を作ると、古いものがすぐ削除されます。
- `"unlimited"` は、その由来の削除をしません。
- `0` は、その由来の checkpoint を 1 つも残しません: 取った直後に削除されるので、復元できるものがありません。
- 0 以上の数値でも `"unlimited"` でもない値は無視され、既定値（`autoLimit` は 50、`manualLimit` は `"unlimited"`）が使われます。

この 2 つの上限は、設定パネルでは読み取り専用の行として出る VS Code の設定です。VS Code の設定か `settings.json` で変えます。新しい値は、次にチェックポイントを作るときから使われ、`/reload` は要りません。設定の一覧は [settings.md](settings.md) を参照。

## どのシェルコマンドが自動チェックポイントを作るか

シェルコマンドがファイル変更系かどうかは、コマンド文字列をパターン一覧に照合して判定します。bash 形のパターン（`rm`・`mv`・`sudo`・`chmod`・`chown`・変更を伴う `git` サブコマンド（`reset`・`checkout`・`clean`・`stash`・`restore`・`rebase`・`revert`・`cherry-pick`・`merge`・`pull`・`fetch`・`am`）・`npm`／`pnpm`／`yarn`／`bun` の install 系と remove 系・`pip`／`uv`／`poetry` の install 系と remove 系・切り詰め `>` リダイレクト）は `bash` と `powershell` の**両方**に当てます。これらの綴りは PowerShell のコマンドラインでもそのまま通るためです。`powershell` コマンドにはさらに PowerShell 形のパターンが当たります: `Remove-Item`／`Move-Item`／`Rename-Item`／`Clear-Item`、`Set-Content`／`Clear-Content`／`Add-Content`、`Out-File`、`New-Item -Force`、短縮エイリアス（`ri`・`del`・`erase`・`rd`・`rmdir`・`mi`・`move`・`ren`・`rni`・`cpi`・`copy`・`sc`・`ac`）、`Set-ExecutionPolicy`、`Invoke-Expression`／`iex`、`-EncodedCommand`／`-ec`。

この一覧は [Permission Gate](security.md#permission-gatepipermissiongateenabledデフォルト-無効) のものより意図的に広く、例えば `-Recurse` を要求しません。両者は別の問いに答えているためです。こちらはスナップショットを取るかどうかの判定であり、失敗の形は「不要なチェックポイントが 1 個増える」ことであって「危険なコマンドが素通りする」ことではありません。

## Shell Review とチェックポイント

メインセッションの `bash` コマンドでは、[Shell Review](security.md#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)と自動チェックポイントが連携します。両方が on のとき、snapshot で戻せるコマンドについては、コマンドの直前に作業ツリーの snapshot を取ることを判定方式（LLM のレビューモデルまたは decider）に伝えます。未コミット変更のあるツリーでの `git reset --hard`・`git clean -fd`・`rm -rf src` は、確認を求めなくてよくなります。条件、判定方式へ渡す 1 文、取れなかったときのダイアログは、LLM 判定は [Git Checkpoint とレビュー](security-shell-review.md#git-checkpoint-とレビュー)、decider は [Git Checkpoint とレビュー](security-shell-review.md#git-checkpoint-とレビュー)にあります。

- **snapshot はそのターンの自動チェックポイントです。** snapshot を伝えたコマンドを判定方式が通したとき（レビューモデルが `ok` と判定した、または decider が何にもフラグを立てなかった）、Pi Studio はレビューの最中に、コマンドを許可する直前に、ダイアログなしでそれを取ります。ターンに 1 個の自動チェックポイントそのもので、マーカーも `pi.gitCheckpoint.autoLimit` への数え方もこれまでどおりです。その後の自動チェックポイントはこれを見つけて 2 個目を取らず、同じターンの 2 つ目のファイル変更系のコマンドも取りません。ブロックされたコマンドや拒否したコマンドでは snapshot を取らないので、上限を使いません。
- **git 自身の状態に触れるコマンドは対象外です（`git_internals`）。** `.git` のパスを指すコマンドや `git stash` を実行するコマンドには、snapshot の 1 文を付けません。チェックポイントは git ディレクトリに保存され、それ自身も stash も、git の object database にしか無いものも持たないため、戻せません。レビューは Git Checkpoint が無いときと同じになります。自動チェックポイントは変わらず、コマンドを許可すれば、その前に作業ツリーのファイルを持つチェックポイントを取ります。この判定はコマンドの文字列を読み、「git に触れる」側に寄せています。`.git` を指しうる glob や、オプションの値の中の `.git` も当たります。
- **設定はレビューのたびに読まれます。** レビューはコマンドごとに `pi.gitCheckpoint.enabled` を読みます。セッションの途中で on にすれば次のコマンドから、off にすればすぐに効きます。自動チェックポイントそのもの（許可したコマンドの後に動く部分）は、セッションの拡張を読み込むときに登録されるので、セッションの開始時か `/reload` の後に設定が on である必要があります。
- **レビューは git を初期化しません。** リポジトリでないフォルダや commit が無いフォルダでは、レビューは `Initialize git here?` を出さず、snapshot を判定方式に伝えません。コマンドを許可すれば、自動チェックポイントがこれまでどおり確認を出します。この確認を拒否した後も同じです。
- **対象外:** `powershell` コマンドと、subagent・skill-fork の子セッションのコマンド。これまでどおりレビューします。[自動チェックポイントを作るシェルコマンド](#どのシェルコマンドが自動チェックポイントを作るか)の一覧に当たらないコマンドには、照らし合わせる snapshot がありません。

snapshot が持つのはセッションのリポジトリの作業ツリーだけです。持たないものは[保存の仕組み](#保存の仕組み)と、判定方式へ渡す 1 文にあります。レビューが確認を求めないのは、レビューモデルがその 1 文を読んでコマンドをカバーされていると判断したからか、decider のスコアが閾値を下回ったからで、その 1 文はそれを助けるためのものです。どちらも規則ではありません: レビューモデルがそれでも `irreversible` と判定すれば、また decider の質問がそれでも閾値に達すれば、ダイアログは Git Checkpoint が無いときと同じです。

## クロスセッションのチェックポイント

同じ worktree で作られた他セッションのチェックポイントもピッカーに表示されます（**Open session "<name>" → <label>** アクションと **Show diff** アクション付きで、Restore と Delete はありません。"<name>" は checkpoint の元のセッションの名前で、名前が無いときは `(unnamed)`）。エディタタブから開いたメニューの **Open session** は、そのタブを元のセッションへ付け替えます（[エディタタブでチャットを開く](chat.md#エディタタブでチャットを開く)）。その worktree の孤立チェックポイント（削除済みセッション由来）は **Force delete: <label>** として一覧に出て（説明に `orphan` と出ます）、強制削除できます。

もう存在しない worktree のチェックポイントは、どのマーカーをクリックしても、ピッカーの別の **Worktree gone** グループに並びます。操作は `Delete (worktree gone): <ラベルか時刻>` だけで、自動では削除しません。そのチェックポイントが、その worktree で commit されなかった変更の唯一の写しである場合があるためです。クリックしたチェックポイントがすべて、まだある別の worktree のもので、worktree-gone グループが 1 件以上あるときは、ピッカーはそのグループだけを出し、`belongs to another worktree` の通知は出しません。

## 保存の仕組み

各チェックポイントは git plumbing コマンド（`git add -A` → `git write-tree` → `git commit-tree`）で作業ツリー全体を 1 commit として `refs/pi-checkpoints/<id>` に保存します。復元は、セッションのフォルダで `git clean -fd` を流し、次に `git checkout --no-overlay <ref> -- :/` でリポジトリ全体のファイルをチェックポイント時点に揃え（チェックポイント時点に存在しなかったファイルの削除を含みます）、最後に `git reset` を流します。ブランチや通常のコミット履歴には触れません。snapshot はリポジトリの git ディレクトリに保存される commit で、持つのはファイルです。git ディレクトリそのもの、stash、reflog、branch、入れ子の git リポジトリの中身、gitignore されたファイルは持ちません。

## git が保存できないパス（Windows）

作業ツリーに git が表現できないパス — 多くは `nul`・`con`・`aux` などの Windows 予約デバイス名 — が含まれていても、その 1 個のパスがチェックポイント全体を巻き込んで失敗させることはなくなりました。他のすべてのファイルからチェックポイントは作成され、スキップしたパスを列挙する警告が表示されます:

> Checkpoint: skipped 1 path(s) git cannot store (`nul`). Checkpoint created without them.

この警告は、同じスキップ集合についてセッション中 1 回だけ表示されます。スキップされたパスは単にチェックポイントに含まれないため、復元してもそれらが作成・削除されることはありません。

安全対策として、_通常の_（表現可能な）ファイルが何らかの別の理由で捕捉できなかった場合は、不完全なチェックポイントを黙って記録するのではなく、そのターンのチェックポイントを作成しません。

そのようなパスが存在する状態でチェックポイントの差分（diff）を開くと、差分が黙って不完全にならないよう同様の控えめな通知が表示されます:

> Diff: 1 path(s) git cannot store were omitted (`nul`).

`nul` などの表現できないパスが作業ツリーに残った状態でチェックポイントを復元すると、復元自体は正常に完了しますが、`git clean` がそのパスを削除できないため `Checkpoint restored: 1 file(s) changed, but git clean -fd failed — untracked files may remain.` のような警告が表示されます。これは想定内で、削除できないパスがそのまま残ったことを知らせているだけです（復元自体は成功しています）。

## git worktree に結び付けたセッション

[git worktree に結び付けた](sessions.md#セッションを-git-worktree-に結び付ける)セッションでは、checkpoint は結び付け先の worktree で作成・復元します。手動と自動の checkpoint（自動は、これから tool を実行するセッションの worktree で取ります）、復元前の安全用 checkpoint、復元（結び付け先の worktree 全体に及ぶ `git clean -fd` を含む）が対象です。結び付けていないセッションは、今までどおり開いたフォルダを使います。

checkpoint が持つのは結び付け先の worktree だけです。その外、つまり開いたフォルダや別のリポジトリで行った変更は checkpoint に入らず、復元しても元に戻りません。

結び付け先の worktree が使えなくなったとき（削除、移動、別のリポジトリへの置き換え）は、そのセッションは checkpoint を作らず、復元もしません。手動の checkpoint は警告 `Checkpoint not taken: this session's worktree <root> is not available.` を出し（自動は通知なしでスキップします）、復元は `Checkpoint not restored: this session's worktree <root> is not available.` で止まります。

Show diff は、checkpoint を取った worktree で動きます。開いたセッションの worktree と同じならそこで、違えば、checkpoint 自身の worktree がまだあるかぎりそこで動きます。結び付けが止まっているセッションでも、worktree が存在する checkpoint の diff は読めます。diff が比べる「次の checkpoint」は、同じセッションの同じ worktree の次の checkpoint です。

## diff が開く場所

Show diff が diff を開く場所は、チャットがどこにあるかで決まります。

- チャットがエディタの tab（[エディタタブでチャットを開く](chat.md#エディタタブでチャットを開く)）にあり、その tab がアクティブな editor のとき、1 ファイルの diff はチャットの右隣の editor group に開きます。チャットは見えたままで、キーボードの focus もチャットに残ります。
- チャットがサイドバーだけにあるとき、またはふつうの editor がアクティブなときは、1 ファイルの diff はアクティブな editor group に開き、キーボードの focus は元の場所に残ります。
- 複数ファイルの diff は、ファイルを並べた 1 つの tab です。VS Code はこの tab の開く位置を指定させないので、チャットの editor の tab がアクティブな editor のときは、Pi Studio が先にチャットの右隣の group を用意し（すでにあればそれを使い）、そこに diff を開きます。チャットは見えたままで、キーボードの focus はその diff に移ります。それ以外のときは、アクティブな group に開き、focus がそこに移ります。
- [セッションダッシュボード](sessions.md#セッションダッシュボード) から開く diff は、アクティブな editor group に開き、キーボードの focus を取ります。

## ファイルを追跡せず別のリポジトリを含むリポジトリ

リポジトリの唯一の commit がファイルを持たず、その作業ツリーに別の git リポジトリ（自分の `.git` を持つフォルダ。追跡されていなくても、index に add してあっても）があるときは、そこではチェックポイントを作らず、復元もしません。復元すると、中のリポジトリの周りのファイルは戻るのに、中のリポジトリは戻らないためです。そうしたリポジトリを含むチェックポイントも、同じ理由で、中のリポジトリが作業ツリーから無くなっていても復元しません。

- 手動のチェックポイント（`◉ Checkpoint` ボタンか `/checkpoint`）は、ラベルを聞いた後に警告 `Checkpoint not taken: <root> tracks no files and holds other repositories, so a checkpoint of it could not be restored. Bind this chat to the worktree you work in (/worktree) and take it there.` を出します。自動のチェックポイントは、同じ警告をセッションごとに 1 回だけ出して作りません。
- 復元は、確認も変更もする前に `Checkpoint not restored: <root> tracks no files and holds other repositories, so a restore would not return the repositories inside it. Bind this chat to the worktree you work in (/worktree) and restore there.` で止まります。
- チェックポイントのために Pi Studio が初期化したフォルダ（上記の `git init` と空の commit）も、別のリポジトリを含んでいれば、この形になります。
- そこでチェックポイントを使うには、作業するリポジトリの worktree に[セッションを結び付けます](sessions.md#セッションを-git-worktree-に結び付ける)。

## アクセス規則

Workspace Sandbox が on の時、ワークスペースフォルダの[アクセス規則](security.md#アクセス規則)は、そのフォルダを読むだけやアクセス不可にできます。その場合、Git Checkpoint は、セッションが作業する場所（結び付けた worktree、無ければ開いたフォルダ）に、規則が書き込みを許さない限り何も書きません:

- そこではチェックポイントを作りません。自動（通知なし）も、手動も、復元の前の安全のためのチェックポイントもです。Pi Studio はそこで git を初期化もしません（`Initialize git here?` を出しません）。
- 手動のチェックポイントは、先にラベルを聞いてから警告します。例: `Checkpoint not taken: the access rules do not let Git Checkpoint write in C:/work/proj, which is read-only: the rule ".": "read" in C:/work/proj/.pi/access-rules.yaml. To take checkpoints, bind this chat to a git worktree under the scratch directory C:/work/proj/tmp (/worktree <path>).` 規則が scratch ディレクトリを書いていなければ、最後の文は `The access rules name no scratch directory.` です。
- 復元は、確認も変更もする前に `Checkpoint not restored: the access rules do not let Git Checkpoint write in <folder>, which is read-only: <the rule>. Its diff can still be shown from the checkpoint menu.` で止まります。確認に答えた後にもう一度確かめるので、確認が出ている間に承認した規則でも止まり、バックアップなしの復元は勧めません。
- **Show diff** は使えます。
- [Shell Review](#shell-review-とチェックポイント) は、そこでは snapshot のことを判定方式に伝えません。開発者コンソールには `checkpoint outlook: none (not_writable)` と出ます。
- チェックポイントを使うには、scratch ディレクトリの下に git worktree を作り（`git worktree add <scratch>/<name>`）、`/worktree <path>` で[セッションを結び付けます](sessions.md#セッションを-git-worktree-に結び付ける)。チェックポイントはその worktree で作られます。

見るのはそのフォルダの水準だけで、中のパスの規則は見ません。フォルダが書ければ、チェックポイントは作業ツリー全体を持ち、中のアクセス不可のパスの中身も含み（git から読み出せます。例: `git show <ref>:<path>`）、復元は読むだけのパスも書き戻します。フォルダが大きなリポジトリの一部の時は、復元はそのリポジトリ全体の追跡ファイルを戻し（[復元](#復元)）、その中の、規則が読むだけにする別のワークスペースフォルダも書き換えます。チェックポイントの削除は止めません。ref を消すだけで、作業ツリーには触れないからです。

## トラブルシューティング

### 「tracks no files and holds other repositories」と出て、チェックポイントが作られない・復元が止まる

セッションが作業するリポジトリの commit が 1 つだけでファイルを持たず、その作業ツリーに別の git リポジトリ（自分の `.git` を持つフォルダ）があります。そこで復元すると、中のリポジトリの周りのファイルは戻るのに中のリポジトリは戻らないので、Pi Studio はそこではチェックポイントを作らず、復元もしません。チェックポイントのために Pi Studio が初期化したフォルダも、別のリポジトリを含んでいればこの形になります。`/worktree` で、作業するリポジトリの worktree にセッションを結び付けてください（[sessions.md](sessions.md#セッションを-git-worktree-に結び付ける)）。チェックポイントはそこで作成・復元します。詳しくは [checkpoint.md](#ファイルを追跡せず別のリポジトリを含むリポジトリ) を参照してください。

### 「Checkpoint not taken」「Checkpoint not restored」: アクセス規則が Git Checkpoint に書き込みを許さない

Workspace Sandbox が on で、[アクセス規則](security.md#アクセス規則)がセッションの作業するフォルダを読むだけかアクセス不可にしている時の仕様です。Git Checkpoint はそこではチェックポイントを作らず（自動のものは通知せずに飛ばします）、復元もしません。**Show diff** は使えます。チェックポイントを使うには、scratch ディレクトリの下に git worktree を作り（`git worktree add <scratch>/<name>`）、`/worktree <path>` でセッションを結び付けます。[checkpoint.md](#アクセス規則) を参照。

### 復元の後、メニューに「Undo restore」が無い

復元前のチェックポイントは自動のチェックポイントで、`pi.gitCheckpoint.autoLimit` に数えられます。削除したとき（`Delete: pre-restore snapshot` は確認を出しません）、同じ worktree の後の自動チェックポイントに押し出されて上限を超えたとき、上限が `0` のときはすぐに、無くなります。取り消しは自分の復元前のチェックポイントを作らないので、取り消しをメニューから取り消すことはできません。詳しくは [checkpoint.md](#復元) を参照してください。
