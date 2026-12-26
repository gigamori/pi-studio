# クイックスタート

> English: [en/quickstart.md](../en/quickstart.md)

Pi Studio は、オープンソースの AI エージェントハーネス [pi](https://github.com/earendil-works/pi)（Pi Coding Agent）を VS Code に組み込んだ拡張機能です。CLI の代わりに、チャットの画面でエージェントに仕事を任せられます。

エージェントは、ワークスペースのファイルを読み書きし、コマンドを実行し、MCP サーバーや自作のツールを呼び出して作業を進めます。決まった作業の手順は、スキルとして書いておけます。Pi Studio は、これにプロジェクトとタスクの管理、モードの指定、安全機能、スマホなどのブラウザからの利用を加えます。ログイン・モデル・設定は pi と共通で、pi の CLI でもそのまま使えます。

このページの流れ:

1. **準備** — インストール、ログイン、セットアップ
2. **モデルと対話をする** — 質問、ファイルの修正、スキル
3. **プロジェクトとモード** — 毎日の仕事で使う
4. **スマホなどのブラウザから使う**
5. **便利な機能** — 会話の分岐や引き継ぎ

詳しい手順は [getting-started.md](getting-started.md)、言葉の意味は[用語集](glossary.md)にあります。

## 準備（最初の 1 回）

必要なもの:

- VS Code 1.105 以降（VSCodium などでも使えます）
- AI のサブスクリプション（Anthropic、GitHub Copilot、ChatGPT、Google AI Ultra など）か API キーかローカルモデル（[providers.md](providers.md)）
- ワークスペース（作業するフォルダ）。VS Code で開いておきます（**File** > **Open Folder…**）

### 1. インストール

拡張機能ビュー（`Ctrl+Shift+X`）で `Pi Studio` を検索し、**Install** を押します。左端のバーに **Pi** のアイコンが出ます。

### 2. チャットを開く

**Pi** のアイコンをクリックします（`Ctrl+Alt+3` でも開きます）。`Type a message...` と書かれた枠が入力欄です。

![開いたばかりの空のチャット。いちばん下に入力欄がある](../images/getting-started-first-open.png)

### 3. ログイン

1. 入力欄に `/auth` と打ち、`Enter` を押します。
2. 使うサービスの行で、**Login**（ブラウザでログイン）か **Set Key**（API キーを貼り付け）を押します。
3. 行の表示が **Not set** から **OAuth** か **API Key** に変われば、ログイン済みです。

![`/auth` の一覧。サービスごとに、状態とボタンが並ぶ](../images/auth-panel.png)

### 4. モデルを選ぶ

`/model` と打ち、`Enter` を押します。一覧からモデルを選び、`Enter` で決めます。

![モデルの一覧。サービスごとにまとまっている](../images/chat-model-picker.png)

一覧が空なら、ログインができていません。[手順 3](#3-ログイン) に戻ります。

### 5. セットアップ

**`Pi: Setup`** は、セキュリティの設定、便利機能の設定、必要なツールの確認を、質問に答えながらまとめて行うコマンドです。**Apply** を押すまで、設定は変わりません。

コマンドパレット（`Ctrl+Shift+P`）で `Pi: Setup` を実行し、次のように答えます。

| 聞かれること                                 | 内容                                                           | 答え                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 足りないツールの一覧（出たときだけ）         | 必要なツールの確認                                             | `uv` と Git Bash（Windows）を入れ、VS Code を再起動してやり直す。`node` だけなら **Continue without** |
| `Install or update the orchestrator skill?`  | 長い作業を手順ごとに進めるスキルのインストール                 | **Cancel**（今は不要）                                                                                |
| `Pi setup (1/2): guards`                     | セキュリティの設定（AI が触れる範囲、危ないコマンドの確認）    | **Recommended**                                                                                       |
| `Pi setup (2/2): convenience features`       | 便利機能の設定（プロジェクト管理、モード、変更の取り消しなど） | **Enable convenience features**                                                                       |
| Browser Access                               | スマホなどから使うための設定                                   | **Leave as is**（あとで設定）                                                                         |
| `Apply these changes to your user settings?` | 変わる設定の確認                                               | 確かめて **Apply**                                                                                    |
| `AGENTS.md` のルールの一覧                   | AI 向けのルールファイルへの追記                                | `Esc`                                                                                                 |
| Web 検索パッケージの紹介                     | 拡張の紹介（何もインストールしない）                           | 閉じる                                                                                                |

![guards の質問。Same as pi、Recommended、Strict の 3 つ](../images/setup-guard-level.png)

![確認の画面。変わる設定の一覧と、Apply・Cancel のボタン](../images/setup-confirm.png)

リロードの後、入力欄の上にプロジェクトとモードの行が、チャットの下に **◉ Checkpoint** のバーが出ます。`Pi: Setup` は何度でもやり直せます。

**注意:** **Enable convenience features** は自動再開も on にします。5 時間の使用量制限が解けると、Pi Studio が自動でメッセージを送り、料金がかかることがあります。off にする方法は [setup.md](setup.md#4-便利な機能) にあります。

## モデルと対話をする

### 質問する

入力欄に書いて、`Enter` で送ります（改行は `Shift+Enter`、止めるのは `Esc`）。

```text
このフォルダが何のためのものか、かんたんに説明してください。
```

![送った質問と、AI が読んだファイルのカード、その下の答え](../images/getting-started-first-message.png)

AI がファイルを読むとカードが出て、そのあとに答えが出ます。

### ファイルを直してもらう

`@` に続けてファイル名の一部を打ち、候補から選びます（📎 ボタンからも選べます）。続けて頼みたいことを書いて送ります。

![`@app` と打つと、候補の `src/app.ts` が出る](../images/chat-at-completion.png)

```text
@notes.txt の誤字を直して、読みやすくしてください。直した箇所も教えてください。
```

- AI はファイルを直接書き換えます。最初は、変わっても困らないファイルで試してください。変更は元に戻せます（[安全について](#安全について)）。
- 初回に `Initialize git here?` と聞かれたら、**Set up git checkpoint** を選びます。変更前の状態を保存するための準備です。
- 答えの中のファイル名をクリックすると、そのファイルが開きます。
- 元のファイルを残すには、「結果を `notes-revised.txt` に保存して」と頼みます。

### 会話を続ける・新しく始める

- 新しい会話を始める: タブの右端の **+**
- 前の会話に戻る: `/resume`

### スキルを使う

スキルは、決まった作業の手順を書いておくファイルです。同じ作業を、毎回同じやり方で AI に頼めます。

1. スキルの名前のフォルダを作り、その中に `SKILL.md` を置きます。置き場所は 2 つです。
   - `~/.pi/agent/skills/<名前>/SKILL.md` — どのワークスペースでも使えます
   - `<ワークスペース>/.pi/skills/<名前>/SKILL.md` — そのワークスペースだけで使えます。`/trust` でワークスペースを信頼したときだけ読まれます
2. `SKILL.md` の最初に、名前（`name`）と、何をするか・いつ使うか（`description`）を書き、その下に手順を書きます。

   ```markdown
   ---
   name: minutes
   description: 会議のメモから議事録を作る。「議事録にして」と頼まれたときに使う
   ---

   1. メモを読み、決まったこと・宿題・次回の予定に分ける。
   2. 宿題には担当者と期限を書く。
   3. 「決定事項」「宿題」「次回」の見出しで議事録にまとめる。
   ```

3. `/reload` を実行します。

使うときは、`/minutes` のように `/` に続けて名前を打ちます（`/` のメニューからも選べます）。名前の後ろに書いたことも一緒に渡ります（例: `/minutes @memo.txt`）。頼んだ内容が `description` に合えば、AI が自分でスキルを使うこともあります。

詳しくは [skills.md](skills.md) にあります。

## プロジェクトとモード

セットアップの後、入力欄の上に 1 行が出ます。左から、プロジェクト、**?**、**+**、モード、ロールです。

![入力欄の上の行。プロジェクト（demo-app）とモード（plan）を選んだ状態](../images/chat-context-row.png)

### プロジェクトとタスク

複数のタスクをプロジェクトとして管理する機能です（taskflow）。AI は、プロジェクトの進み具合を踏まえて答えます。

1. **+** を押して、プロジェクトに名前を付けます（英数字と `_`、`-`。例: `my-project`）。入力欄の先頭に `pj:my-project` が入ります。
2. 続けて頼みたいことを書いて送ります。

   ```text
   pj:my-project このフォルダの資料を整理したいです。やることをタスクにしてください。
   ```

3. 初回は、プロジェクトのファイルを作ってよいか聞かれます。承認すると、記録がワークスペース直下の `_projects/` に作られます。

そのあとの使い方:

| したいこと             | 操作                                                         |
| ---------------------- | ------------------------------------------------------------ |
| 別の日に続きをする     | 新しい会話でプロジェクトを選んでから書く                     |
| タスクの状況を確かめる | `/progress check`                                            |
| タスクを始める         | `/progress start <タスク名>`                                 |
| タスクを完了にする     | `/progress approve <タスク名>`（完了にできるのはあなただけ） |
| ボードで全体を見る     | `/kanban`                                                    |

![カンバンボード。TODO、In Progress、Done の列にタスクのカードが並ぶ](../images/kanban-board.png)

詳しくは [taskflow.md](taskflow.md) と [kanban.md](kanban.md) にあります。

### モード

モードは、AI に何をしてほしいか、何を返してほしいかを指定するものです。AI は、質問と作業の依頼を取り違えることがあり、「〜できる？」と聞いただけでファイルを書き換えてしまう場合もあります。モードを選ぶと、質問には回答を、計画を頼めば計画書を返すようになります。

同じ文を、モードなしと `mode:ask` で送った例です。モードなしではファイルが書き換えられ、`mode:ask` では答えだけが返りました。

![モードなしで「Can greet() end with a period instead of an exclamation mark?」と送った例。AI がファイルを読んで編集し、「Updated greet() in src/greet.ts to end with a period.」と答える](../images/role-mode-no-mode.png)

![同じ文に `mode:ask` を付けて送った例。AI はファイルを読むだけで、`[Mode: ask]` に続けて変え方を答え、変更するなら execute に切り替えるよう勧める](../images/role-mode-ask.png)

行のモードから選んで送ります。モードは送った 1 通にだけ効き、送ると `(none)` に戻ります。

| モード       | 返すもの                                     |
| ------------ | -------------------------------------------- |
| `ask`        | 質問への短い回答（推測はしない）             |
| `discuss`    | 意見と結論（前提を問い返し、選択肢を比べる） |
| `explain`    | 例をつけた説明                               |
| `brainstorm` | アイデアの一覧                               |
| `plan`       | 計画書（対象のファイルは変えない）           |
| `execute`    | 決めた計画どおりの成果物と、完了の報告       |
| `review-doc` | 文書への指摘と評価（直しはしない）           |

まず `plan` で何をどう変えるかを確かめ、よければ `execute` で実行する、という使い方がおすすめです。

全 15 種類のモードとロールは [role-mode.md](role-mode.md) にあります。

## スマホなどのブラウザから使う

Power access を使うと、PC の VS Code と同じチャットを、スマホなどのブラウザで開けます。自分専用の機能です。

必要なこと:

- スマホから PC にネットワークで届くこと（VPN など）
- PC の VS Code を開いたままにすること

1. **`Pi: Setup` をもう一度実行する** — 答えは前回と同じで、Browser Access だけ **Turn on Power access (this profile)** を選びます。

   ![Browser Access の質問。4 つの選択肢が並ぶ](../images/setup-browser-access.png)
   - `Pi setup: Power access origins` では、スマホから開くアドレス（`https://<PC のアドレス>:8443`）にチェックを入れます。VPN があれば、VPN のアドレスを選びます。VPN 以外のアドレスには、同じネットワークの誰でも届きます。
   - 次の一覧（Restricted access）は、何も選ばずに確定します。

2. **Caddy を用意する** — リロードの後、新しい会話の入力欄に `/skill:pi-studio-caddy` が入っています。`Enter` で送ります。AI が Caddy を用意します。ダウンロードや起動の前に確認があります。
3. **証明書をスマホに入れる** — コマンドパレットで **`Pi: Browser Access: Reveal Caddy Root Certificate`** を実行し、表示された `root.crt` をスマホに入れて信頼します（iOS では、プロファイルとして入れ、証明書の信頼設定で完全な信頼を on にします）。入れないと、ブラウザに証明書の警告が出ます。同じフォルダの `root.key` と `intermediate.key` は、誰にも渡しません。
4. **スマホでログインする** — VS Code の入力欄の下にあるリンクのアイコン（**Copy Power Access URL**）を押し、コピーされた URL をスマホのブラウザで 1 回開きます。ウィンドウを選び、**New chat** か開いている会話を選びます。

   ![入力欄の下のボタン。右端の 2 つが Browser Access（地球）と Copy Power Access URL（リンク）](../images/browser-access-toolbar-button.png)

   ![ブラウザに出る会話の一覧。いちばん上に New chat がある](../images/browser-access-session-list.png)

**Power access の URL は他人に渡さないでください。** この URL があれば、PC の AI を誰でも使えます。漏れたときや、スマホをなくしたときは、**`Pi: Browser Access: Reset Power Access`** を実行します。

詳しくは [browser-access.md](browser-access.md) と [security-browser-access.md](security-browser-access.md) にあります。

## 安全について

- **AI が触れる範囲** — **Recommended** では、AI のファイル操作は、ワークスペースと許可した場所に限られます。`rm -rf` のような危ないコマンドは、実行前に **Yes** か **No** かを聞かれます。PC 全体を守る仕組みではありません（[security.md](security.md)）。
- **元に戻す** — `/tree` と打ち、`◉` をクリックして `Restore` を選びます。ワークスペースのファイルが、その時点の状態に戻ります（[checkpoint.md](checkpoint.md#復元)）。
- **データの送り先** — メッセージ、添付ファイル、AI が読んだファイルの中身は、選んだモデルのサービスに送られます。Pi Studio の発行元には送られません（[データと通信](../../../README_ja.md#データと通信)）。

## 便利な機能

会話を分けたり、引き継いだりする機能です。

![自分のメッセージにマウスを置くと、右に ✏（Edit & resend）、⎇（Fork from here）、📋（Copy turn）のボタンが出る](../images/chat-message-actions.png)

- **送り直す（ブランチ）** — 自分のメッセージの ✏ を押し、直して送ります。前のやり取りも残り、メッセージの横の `‹ 1/2 ›` で切り替えられます。
- **会話を分ける（fork）** — メッセージの ⎇ を押すと（`/fork` でも）、そのメッセージより前までの会話で、新しい会話が始まります。元の会話はそのまま残ります。
- **横から質問する（btw）** — `/btw <質問>` は、今の会話を踏まえて答えますが、質問と答えは会話に残りません。読むだけで、ファイルは変えません。
- **新しい会話に引き継ぐ（handoff）** — 会話が長くなったら、`/handoff <次にやること>` と打ちます。AI が引き継ぎの文を書き、新しい会話の入力欄に入れるので、確かめてから送ります。元の会話は `/resume` で開けます。
- **会話を短くする（compact）** — `/compact` で、古い部分を要約に置き換えます。会話はそのまま続けられます。

詳しくは [sessions.md](sessions.md) と [chat.md](chat.md#タイムラインでの-branch-の切り替え) にあります。

## うまくいかないとき

| 症状                                                  | 対処                                                                                                                                                       |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi のアイコンが出ない                                 | コマンドパレットで `Developer: Reload Window` を実行する                                                                                                   |
| 開いたばかりのワークスペースで Pi Studio が何もしない | ワークスペースを VS Code で信頼してから `Developer: Reload Window`（[詳細](troubleshooting.md#vs-code-が信頼していないフォルダで-pi-studio-が何もしない)） |
| モデルの一覧が空                                      | ログインできていません。[手順 3](#3-ログイン) に戻る                                                                                                       |
| `No API key found for …` と出る                       | そのモデルのサービスに `/auth` でログインする                                                                                                              |
| `No bash shell found` と出る（Windows）               | Git for Windows をインストールする（[詳細](troubleshooting.md#windows-でシェルコマンドがno-bash-shell-foundで失敗する)）                                   |
| プロジェクトとモードの行が出ない                      | `Pi: Setup` で **Enable convenience features** を選ぶ                                                                                                      |
| プロジェクトを選んでも、AI が状況を知らない           | `uv` を入れて VS Code を再起動する。ログは **View → Output** の **Pi Taskflow**（[詳細](taskflow.md#出力-channelpi-taskflow)）                             |
| 作ったスキルが出ない                                  | `/reload` を実行する。ワークスペースの `.pi/skills/` に置いたときは、`/trust` でワークスペースを信頼する                                                   |
| スマホのブラウザに証明書の警告が出る                  | `root.crt` をスマホに入れて信頼する（[スマホなどのブラウザから使う](#スマホなどのブラウザから使う)の手順 3）                                               |

ほかの問題は [troubleshooting.md](troubleshooting.md) を見てください。

## 次に読む

- [getting-started.md](getting-started.md) — 最初の手順の詳しい説明
- [setup.md](setup.md) — `Pi: Setup` の質問と、答えで変わること
- [chat.md](chat.md) — チャットの使い方。PDF・Word・Excel・PowerPoint は、Windows のエクスプローラーや Mac の Finder から入力欄にドロップすると読ませられます（[ファイル添付](chat.md#ファイル添付)）
- [skills.md](skills.md) — スキルの書き方と置き場所
- [sessions.md](sessions.md) — 会話の管理
- [security.md](security.md) — 安全機能
- [glossary.md](glossary.md) — 用語集
