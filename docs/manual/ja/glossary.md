# 用語集

> English: [en/glossary.md](../en/glossary.md)

このマニュアルで使う言葉の短い定義を、話題ごとにまとめました。ページで初めて出てきた言葉は、ここへリンクしています。各項目の「詳しくは」から、その言葉を詳しく説明するページへ進めます。

## チャットとセッション

### セッション

エージェントとの 1 つの会話です。Pi Studio は会話をファイル（[JSONL](#jsonl)）に保存するので、閉じても後で続きを再開できます。詳しくは [sessions.md](sessions.md)。

### タブ

チャットパネルで開いているセッションです。タイムラインの上に並びます。名前を付けていないタブは `Session 1`、`Session 2` のように呼ばれます。詳しくは [chat-screen.md](chat-screen.md#タブ)。

### ターン

あなたのメッセージ 1 つと、それに対するエージェントの返答の全体です。返答の途中で使ったツールも含みます。**Copy turn** は 1 ターンをコピーし、mode や role は 1 ターンに効きます。詳しくは [chat.md](chat.md#会話内容のコピー)。

### セッションツリーと枝

メッセージを編集して送り直したり、フォークしたりしても、前の会話は上書きされません。その時点から新しい枝ができます。セッションツリーは 1 つのセッションの枝をすべて見せるもので、`/tree` で開きます。詳しくは [sessions.md](sessions.md#セッションコマンド)。

### フォーク

選んだメッセージまでの会話を写して、新しいセッションを始めることです。`/fork` か、メッセージの Fork ボタンで行います。詳しくは [sessions.md](sessions.md#セッションコマンド)。

### 圧縮

会話が[コンテキストウィンドウ](#コンテキストウィンドウ)に近づくと、古いメッセージを要約に置き換えて会話を続けられるようにします。これを compaction といいます。必要になれば自動で行われ、`/compact` で手動でもできます。詳しくは [sessions.md](sessions.md#compact-後のタイムライン表示)。

### 引き継ぎ

古い会話を写す代わりに、モデルがその会話から書いた要約の prompt から、新しいセッションを始めることです（`/handoff <goal>`）。詳しくは [sessions.md](sessions.md#新しいセッションへ引き継ぐhandoff)。

### 横からの質問

`/btw` で聞く、会話全体を見たうえで答えてもらう短い質問です。残すと選ばない限り、会話には入りません。詳しくは [sessions.md](sessions.md#横からの質問btw)。

### label

セッションツリーのエントリに付ける短い名前です（`/tree` で `Shift+L`）。`[label]` と表示され、**Labeled** の filter と検索で見つかります。詳しくは [sessions.md](sessions.md#セッションツリーtree)。

### steer と follow-up

エージェントが作業している間にメッセージを送る 2 つの方法です。steer は、エージェントの今の 1 ステップのあとに届きます。follow-up は、エージェントがしていることをすべて終えるまで待ってから届きます。詳しくは [chat.md](chat.md#ストリーミング中の入力送信steer--follow-up)。

### ツールカード

エージェントが使った[ツール](#ツール)ごとに、タイムラインに出る枠です。ツールの実行中はスピナーを表示し、終わると出力を表示します。詳しくは [chat-screen.md](chat-screen.md#タイムライン)。

### thinking ブロック

返答の先頭にある `Thinking...` の行です。クリックすると、モデルの推論の文章に開きます。`pi.hideThinkingBlock` を on にすると、このブロックを隠します。詳しくは [chat-screen.md](chat-screen.md#タイムライン)。

### 状態ドット

タブ名の前にある色つきの ● で、そのセッションが何をしているかを示します。オレンジはあなたを待っている、緑は実行中、灰は自動再開を待っている、赤はエラーで停止、です。詳しくは [chat-screen.md](chat-screen.md#セッションの状態ドット)。

### オーバーレイ

モデルセレクタ、確認、テキスト入力のように、Pi Studio がチャットの上に開く一覧やダイアログです。詳しくは [chat-screen.md](chat-screen.md#オーバーレイ)。

### スラッシュコマンド

`/new` や `/model` のように `/` で始まる入力です。`/` を打つとメニューが出ます。組み込みのコマンドのほかに、拡張・skill・prompt template が足すコマンドがあります。詳しくは [chat.md](chat.md#コマンドメニュー)。

### JSONL

1 行に 1 つの JSON を書くファイル形式です。セッションは JSONL ファイルとして保存され、`/import` で読み込めます。詳しくは [sessions.md](sessions.md#セッションをインポートする)。

## モデルと provider

### provider

モデルを提供するサービスやサーバです。たとえば Anthropic、OpenAI、自分の PC 上のモデルサーバがあります。モデルピッカーは、モデルを provider ごとにまとめて並べます。詳しくは [authentication.md](authentication.md)、[providers.md](providers.md)。

### API キーと OAuth

[provider](#provider) にサインインする 2 つの方法です。API キーは、貼り付けて使う秘密の文字列です。OAuth は、ブラウザでサインインする方法で、対応する provider では、すでに持っているサブスクリプションをそのまま使えます。詳しくは [authentication.md](authentication.md)。

### thinking level

モデルが返答の前に考える量の段階です: `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。モデルごとに、選べるのは対応している段階だけです。詳しくは [chat.md](chat.md#thinking-レベル)。

### コンテキストウィンドウ

モデルが一度に読み込める量です。会話・ファイル・ツールの結果をすべて合わせた量で、トークン（短い単語 1 つほどの小さな文字のかたまり）で数えます。チャットのステータスバーのメーターが、使っている割合を示します。詳しくは [chat-screen.md](chat-screen.md#チャットのステータスバー)。

### プロンプトキャッシュと cache warming

多くの provider は、会話の変わらない先頭部分を短い間キャッシュに残し、送り直す費用を下げます。cache warming は、そのキャッシュが切れないように決まった間隔で更新します。更新のたびに課金されるリクエストが 1 つ送られます。詳しくは [settings.md](settings.md#cache-warming)。

### pi の設定ファイル

`auth.json` は認証情報、`models.json` は provider とモデルの定義、`settings.json` は pi の設定です。[エージェントディレクトリ](#エージェントディレクトリ)に置かれ、pi のコマンドラインツールと共有されます。詳しくは [authentication.md](authentication.md#認証情報の保存先)、[providers.md](providers.md)、[settings.md](settings.md)。

## エージェントの機能

### エージェント

あなたの依頼に取り組む AI です。メッセージを読み、どの[ツール](#ツール)を呼ぶかを決め、答えます。詳しくは [chat.md](chat.md)。

### ツール

エージェントが呼び出せる機能です。ファイルを読む、ファイルを編集する、シェルコマンドを実行する、検索する、などがあります。拡張・MCP サーバ・自作のスクリプトが、さらに足せます。詳しくは [defaults-and-tools.md](defaults-and-tools.md#モデルが呼べるツール)、[custom-tools.md](custom-tools.md)、[mcp.md](mcp.md)。

### サブエージェントと子セッション

サブエージェントは、エージェントが仕事の一部を任せる助手です。専用の別のセッション（子セッション）で作業し、結果を返します。既定では off です。詳しくは [subagent.md](subagent.md)。

### skill

手順を書いた `SKILL.md` を持つフォルダです。`/<名前>` か `/skill:<名前>` で実行でき、仕事に合うときはエージェントが読み込むこともできます。 詳しくは [skills.md](skills.md)。

### prompt template

プロンプトの文章を収めた Markdown ファイルです。`/<名前>` を引数とともに入力すると、その文章に引数を当てはめたものが、あなたのメッセージとして送られます。 詳しくは [skills.md](skills.md#prompt-template)。

### frontmatter

Markdown ファイルの先頭にある、2 本の `---` の間のブロックです。skill・エージェント定義・規則・prompt template が、ファイルが何であり、いつ当てはまるかを示すのに使います。詳しくは [skills.md](skills.md#skill-とは)。

### 拡張

pi に機能を足すコードです。ツール・コマンド・画面などを足します。Pi Studio は、多くの機能を拡張として提供していて、機能ごとに `pi.*` 設定で on と off を切り替えます。詳しくは [defaults-and-tools.md](defaults-and-tools.md)、[settings.md](settings.md#extensions)。

### pi パッケージ

拡張・skill・prompt template・テーマをまとめたもので、npm や git からインストールします。詳しくは [packages.md](packages.md)。

### MCP

Model Context Protocol。外部のツールサーバを AI エージェントにつなぐための標準の規格です。既定では off です。詳しくは [mcp.md](mcp.md)。

### exposure

MCP サーバのツールをモデルへどう見せるかです。`direct`・`deferred`・`codemode`・`hidden`。詳しくは [mcp.md](mcp.md#このページの用語)。

### codemode

モデルが、ツールを 1 つずつ呼ぶ代わりに、複数のツールを呼ぶ短い JavaScript のプログラムを書いて実行します。既定では off です。詳しくは [codemode.md](codemode.md)。

### mode と role

mode は、次のターンでエージェントがどう進めるかを指定し、role は、エージェントが担う役割を指定します。メッセージの先頭に `mode:<name>`・`role:<value>` と書くか、入力欄の上の行で選びます。既定では off です。詳しくは [role-mode.md](role-mode.md)。

### AGENTS.md とコンテキストファイル

`AGENTS.md`（または `CLAUDE.md`）は、フォルダに置く、エージェントへの指示のファイルです。作業ディレクトリとその親フォルダのファイルが、エージェントへの指示として読み込まれます。 作業ディレクトリより下のフォルダにも、そのフォルダ用の `AGENTS.md` を置けます（nested `AGENTS.md`。既定では off）。詳しくは [context-files.md](context-files.md)。

### rules ディレクトリ

プロジェクトの `.pi/rules/` に置く、Markdown の規則ファイルです。frontmatter に `globs`・`paths`・`description` が無い規則は、いつもエージェントへの指示に加わります。それ以外は、当てはまるときに加わります。既定では off です。詳しくは [context-files.md](context-files.md#rules-directorypirules-と-clauderules)。

### 環境の事実

この機械についての短いメモを、Pi Studio がすべてのセッションの指示に加えるものです。どの bash を使うか、パスの書き方、時計の読み方などを伝えます。詳しくは [env-preamble.md](env-preamble.md)。

### システムプロンプト

モデルが、あなたのメッセージより前に受け取る、常に効く指示です。pi 自身の文、あなたの `AGENTS.md`、規則、環境の事実などが入ります。詳しくは [context-files.md](context-files.md)、[model-prompts.md](model-prompts.md)。

### todolist

エージェントが `todo_write` ツールで書く作業の一覧です。進み具合を表示し、実行の前に計画を確かめさせてくれます。既定では off です。詳しくは [todolist.md](todolist.md)。

### ナレッジベース

llm-wiki 拡張が作る、リンクで結ばれた Markdown ページの集まり（wiki）です。エージェントが調べて答えるのに使います。既定では off です。 詳しくは [llm-wiki.md](llm-wiki.md)。

## プロジェクトとファイル

### ワークスペース

VS Code で開いているフォルダ（複数のこともあります）です。エージェントはここで作業します。

### primary root

複数のフォルダを開いた窓で、セッションにとってエージェントの作業ディレクトリになるフォルダです。セッションの開始時に選びます。詳しくは [security.md](security.md#ワークスペースモードsingle--multi-root--no-folder)。

### エージェントディレクトリ

pi が設定・認証情報・セッションを置く場所です。環境変数 `PI_CODING_AGENT_DIR` が別の場所を指していなければ `~/.pi/agent` です。詳しくは [setup.md](setup.md)。

### taskflow とプロジェクト

taskflow は、フォルダの `_projects/` の下にあるファイルで、仕事をプロジェクトとタスクに分けて管理します。プロジェクトはその単位で、メッセージの先頭に `pj:<name>` と書くと、エージェントにそのプロジェクトの文脈が渡ります。既定では off です。詳しくは [taskflow.md](taskflow.md)と [kanban.md](kanban.md)。

### タスク

taskflow のプロジェクトの中の 1 つの仕事です。`_projects/<project>/tasks/` の下の Markdown ファイルで、入っているフォルダ（`0_todo`・`1_in_progress`・`2_done`）が状態です。各タスクは、取り組んだセッションのログを持ちます。詳しくは [taskflow.md](taskflow.md#最初のプロジェクトを用意する)。

### router

taskflow が子セッションの中で動かす、短いヘルパーエージェントです。1 つはターンが何のことかを調べ（`project-router`）、もう 1 つは `/progress` の行の言葉を読みます（`progress-router`）。詳しくは [taskflow.md](taskflow.md#プロジェクトが自動で選ばれる仕組み)。

### worktree

git worktree は、同じリポジトリの、専用のブランチを持つ別の作業フォルダです。セッションをそのフォルダに結び付けられます。詳しくは [sessions.md](sessions.md#セッションを-git-worktree-に結び付ける)。

### チェックポイント

作業ツリーの状態を git に保存したもので、後でそこへ戻れます。既定では off です。詳しくは [checkpoint.md](checkpoint.md)。

### VSIX

VS Code の拡張をまとめたパッケージのファイル形式（`.vsix`）です。詳しくは [getting-started.md](getting-started.md#インストール)。

### 拡張ホスト

VS Code が拡張を動かすプロセスです。Pi Studio と pi はこの中で動き、その記録は出力の `Extension Host` チャンネルに出ます。詳しくは [troubleshooting.md](troubleshooting.md#ログの場所)。

## 安全

ここに挙げる守りの多くは、あなたが on にするまで off です。例外は、それぞれの項目に書きました。詳しくは [security.md](security.md)。

### 守り（guard）

Project Trust や Workspace Sandbox のような、安全レイヤー 1 つのことです。守りはそれぞれ別のものを制限または検査するので、重ねて使います。どれかが別の守りの代わりになることはありません。詳しくは [security.md](security.md#概観-守りと既定値)。

### Project Trust

workspace の `.pi/` フォルダ（設定・拡張・skill・prompt など）を読み込んでよいかの判断です。`/trust` で workspace を信頼するまで、どれも読み込まれません。既定では on です。詳しくは [security.md](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)。

### Shell Guard

Windows で、Git Bash 以外の `bash.exe` を止める守りです。ほかの守りが Git Bash を前提に作られているためです。既定では on です。詳しくは [security.md](security.md#shell-guardpishellguardnongitbashデフォルト-blockwindows-のみ)。

### MSYS

Git Bash の土台になっているランタイムです。Windows のパスを独自の方法で書きます。たとえば `C:\work` を `/c/work` と書きます。Shell Guard は、これを土台にした `bash` だけを通します。詳しくは [security.md](security.md#shell-guardpishellguardnongitbashデフォルト-blockwindows-のみ)。

### Workspace Sandbox と許可パス

Workspace Sandbox は、エージェントのファイルツールを、workspace のフォルダと、あなたが許可したパス（許可パス）に限る守りです。既定では off です。詳しくは [security.md](security.md#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効)。

### アクセス規則

`.pi/access-rules.yaml` に書く、パスごとの規則です。アクセス不可・読み取り専用・書き込み可のどれかを決めます。規則の変更は、あなたが承認して初めて有効になります。詳しくは [security.md](security.md#アクセス規則)。

### Shell Review

シェルコマンドを実行する前に、すべて確かめる守りです。engine（`llm` か `decider`）がコマンドを判定し、ok・irreversible・undetermined のどれかの verdict を返します。危ないコマンドは、実行の前にあなたに尋ねます。既定では off です。詳しくは [security.md](security.md#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)。細部は [security-shell-review.md](security-shell-review.md) にあります。

### 判定方式（engine）と判定結果（verdict）

判定方式は、Shell Review でシェルコマンドを判定するものです。`llm`（chat モデル）か `decider`（decision model）です。判定結果は `llm` の答えで、`ok`・`irreversible`（元の状態へ戻せない）・`undetermined`（コマンドの文字列から、何が起きるか決まらない）のどれかです。詳しくは [security-shell-review.md](security-shell-review.md#二つの-engine-の比較)。

### decider と decision model

decision model は、あなたが起動するサーバで動く分類用のモデルで、決まった yes/no の質問に答えます。decider は、それを使う Shell Review の engine です。詳しくは [security-shell-review.md](security-shell-review.md#判定方式-decider-decision-model)。

### 効果の質問とパスの質問

decider は、コマンドについて決まった 8 つの、はい/いいえで答える質問をします。5 つはコマンドが何をするか（効果の質問）、3 つはどこに及ぶか（パスの質問）を尋ねます。詳しくは [security-shell-review.md](security-shell-review.md#decider-の判定の考え方)。

### コマンドパーサー

Pi Studio が、判定方式と並んで、`bash` コマンドの文字列を読むパーサーです。決まった位置のパスを照合し、結果を厳しくする方向にしか働きません。詳しくは [security-shell-review.md](security-shell-review.md#コマンドパーサーは-bash-コマンドも読みます)。

### Permission Gate

`rm -rf` や `sudo` のような危ないコマンドをエージェントが実行する前に、確認を出す守りです。既定では off です。詳しくは [security.md](security.md#permission-gatepipermissiongateenabledデフォルト-無効)。

### Protected Paths

`.env`・`.git/`・`node_modules/` への書き込みを止める守りです。既定では off です。詳しくは [security.md](security.md#protected-pathspiprotectedpathsenabledデフォルト-無効)。

### Shell Timeout

bash や PowerShell の 1 回の呼び出しが動ける時間の上限です。既定では off で、上限は `pi.shellTimeout.seconds` で決めます。詳しくは [security.md](security.md#shell-timeoutpishelltimeoutenabledデフォルト-無効)。

### fail closed

判定する仕組みが答えを出せないとき（たとえば判定役が答えないとき）に、許可ではなく、止める側に倒すことです。

## Browser Access

### Browser Access

VS Code のパネルの代わりに、Web ブラウザでチャットを使う機能の総称です。Power access と Restricted access の 2 つのモードがあります。詳しくは [browser-access.md](browser-access.md)。

### Power access

この PC の持ち主であるあなたが、VS Code の窓のチャットを、この PC や別の端末のブラウザから使う方式です。VS Code のチャットでできることができます。既定では off です。詳しくは [browser-access.md](browser-access.md#power-access-と-restricted-access)。

### Restricted access

チームのメンバーが、あなたの Caddy とサインインを通して、workspace のエージェントを、絞った権限で使う方式です。詳しくは [browser-access.md](browser-access.md#restricted-access)。

### Caddy

Browser Access の前に置いて、HTTPS とサインインを受け持つ Web サーバです。別の端末から Browser Access を使うときに必要です。詳しくは [browser-access.md](browser-access.md#caddy-を用意する)。

### origin

ブラウザがサーバに接続するときのアドレスで、スキーム・ホスト・ポートからなります。たとえば `https://host:port` です。詳しくは [browser-access.md](browser-access.md#別の端末から使う)。

### ワンタイム URL とアクセスキー

ワンタイム URL はブラウザを 1 回だけサインインさせ、1 回だけ、60 秒以内に限って使えます。アクセスキーは、Power access の URL の `#k=` より後ろにある秘密の部分です。チャットを丸ごと使わせてよい相手でなければ、どちらも渡さないでください。詳しくは [browser-access.md](browser-access.md#power-access-にブラウザをサインインさせる)。

### メンバー用の入口・front・front secret

メンバー用の入口は、チームのメンバーが使うアドレスです。front は、chat server の前に置く Caddy で、メンバーをサインインさせます。front secret は、Caddy がリクエストに付ける秘密の値で、chat server はこれを持つ、Caddy 経由のリクエストだけを受け付けます。詳しくは [browser-access.md](browser-access.md#メンバーの入口)。

### read roots・scratch ディレクトリ・書き込み可のパス・閉じたディレクトリ

Restricted access では、read roots はセッションが読める場所です。scratch ディレクトリはセッション専用の作業フォルダ、書き込み可のパスは、ほかにあなたが書き込みを許す場所です。閉じたディレクトリは、セッションが読むことも書くこともできない場所です。詳しくは [security-browser-access.md](security-browser-access.md#セッションが読める範囲)。

### リクエストの header

ブラウザや Caddy がリクエストに付ける、名前付きの行です。たとえば `X-Pi-User` です。Restricted access は、あなたの Caddy が付ける header から、メンバーが誰かを知ります。詳しくは [security-browser-access.md](security-browser-access.md#誰が入れるか)。

### リンクと hard link

リンク（symlink や junction）は、別の場所を指す名前です。hard link は、同じファイルのもう 1 つの名前です。リンクは許された場所の外へ通じることがあるので、Restricted access はパスを、実際にある場所でも検査します。詳しくは [security-browser-access.md](security-browser-access.md#セッションが読める範囲)。

### 書き手と閲覧者

Restricted access では、1 つのセッションに同時に書けるメンバーは 1 人で、それが書き手です。ほかにそのセッションを開いた人は閲覧者で、読むことしかできません。詳しくは [security-browser-access.md](security-browser-access.md#共有の履歴と書き手閲覧者フォーク)。

### 監査と hash のつながり

Restricted access は、メンバーの操作を、1 つの操作を 1 行にしたファイルに記録します。これが監査です。各行は前の行の指紋（hash）を持つので、あとから行を変えるとつながりが切れます。詳しくは [security-browser-access.md](security-browser-access.md#browser-access-restricted-access-の監査)。
