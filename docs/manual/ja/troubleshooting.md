# トラブルシューティング

> English: [en/troubleshooting.md](../en/troubleshooting.md)

見えている症状を、下の表から探してください。1 つの機能の問題は、その機能のページの **トラブルシューティング** にあります。一覧は[機能のページにあるトラブルシューティング](#機能のページにあるトラブルシューティング)です。各項目の背後にある開発者向けの詳細は、[../../dev/known-issues.md](../../dev/known-issues.md) を参照してください。

| 見えている症状                                                                           | 見る場所                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi Studio がインストールできない、または VS Code が「互換性がない」と言う                | [インストールに失敗する](#インストールに失敗するまたは-vs-code-が-pi-studio-は互換性がないと言う)                                                                                                                                  |
| Pi のアイコンが出ない、または新しいフォルダで何も起きない                                | [Pi のアイコンが出ない](#インストールしても-pi-のアイコンが出ない)、[VS Code が信頼していないフォルダ](#vs-code-が信頼していないフォルダで-pi-studio-が何もしない)                                                                 |
| モデルの一覧が空                                                                         | [モデルの一覧が空](#モデルの一覧が空)                                                                                                                                                                                              |
| 送信すると `No API key found for …` で失敗する                                           | [送信すると「No API key found」で失敗する](#送信するとno-api-key-found-for-で失敗する)                                                                                                                                             |
| Windows でシェルコマンドが `No bash shell found` で失敗する                              | [No bash shell found](#windows-でシェルコマンドがno-bash-shell-foundで失敗する)                                                                                                                                                    |
| `pi-claude-agent-sdk/*` のモデルの呼び出しが失敗し、Claude Agent SDK に触れている        | [Claude Agent provider](#claude-agent-provider)                                                                                                                                                                                    |
| ブラウザでのサインインが終わらない、または認証情報を直した後も呼び出しが失敗する         | [OAuth ログインが完了しない](#oauth-ログインが完了しないブラウザから戻っても反応がない)、[モデル呼び出しが失敗し続ける](#認証情報を直してもモデル呼び出しが失敗し続ける)                                                           |
| ツールの実行後に答えが出ずに止まる、または実行がひとりでに終わる                         | [ツール実行後に応答が出ない](#ツール実行後に応答が出ないgemini-flash-preview--thinking-high)、[実行がひとりでに止まった](#実行がひとりでに止まり開発者コンソールに-tool-loop-guard-aborting-がある)                                |
| タブが待ったまま何も起きないように見える、またはエージェントの応答中にコマンドが断られる | [背景のタブが止まっている](#背景のタブが答えを待って止まっている)、[操作がブロックされる](#応答生成中に操作がブロックされる)、[Not sent](#拡張やサブエージェントの動作中に送るとnot-sent-a-response-this-chat-did-not-startになる) |
| Browser Access のページが開かない、またはメンバーが断られる                              | [Browser Access のトラブルシューティング](browser-access.md#トラブルシューティング)                                                                                                                                                |
| シェルコマンドがブロックされる、または確認を求められる                                   | [Shell Review のトラブルシューティング](security-shell-review.md#トラブルシューティング)、[アクセス規則と PowerShell](security.md#トラブルシューティング)                                                                          |
| checkpoint が取られない、または復元が止まる                                              | [Git Checkpoint のトラブルシューティング](checkpoint.md#トラブルシューティング)                                                                                                                                                    |
| 設定パネルに通知が出る、または JSON file が検査されない                                  | [設定のトラブルシューティング](settings.md#トラブルシューティング)                                                                                                                                                                 |

## ログの場所

**View → Output** を開き、ドロップダウンからチャンネルを選びます。表の後ろの 4 つは Pi Studio が起動時に自分で作るチャンネルで、オン・オフの設定はありません。

| チャンネル             | 出るもの                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Extension Host`       | VS Code が動かしている拡張のログ。Pi Studio の起動時のエラーもここに出ます                                                                                                                                                                    |
| `Pi Errors`            | 開いているタブが無いセッションのエラー。通知も出ます（同時に 1 枚まで）。**Show Log** を押すとこのチャンネルへ移ります                                                                                                                        |
| `Pi Taskflow`          | taskflow の hook が何をしたか（実行した script、かかった時間、終了コード、出力）。チャンネルは常に一覧に出ます。行が出るのは、taskflow が on で hook が動いている間です（[出力 channel「Pi Taskflow」](taskflow.md#出力-channelpi-taskflow)） |
| `Pi: Browser Access`   | Browser Access の状態と、Restricted access のプロセスの出力。**`Pi: Browser Access: Show Status`** が状態をここへ書いて開きます（[動作の確認](browser-access.md#動くことを確かめる)）                                                         |
| `Pi: Claude Agent SDK` | Claude Agent SDK の取得と `claude` の版の確認（[Claude Agent SDK の取得](claude-agent-provider.md#claude-agent-sdk-の取得)）                                                                                                                  |

ほかの場所:

- 拡張が出す行（`[tool-loop-guard] …`、`[shell-review] …`、`[model-prompts] …` など）は、ウィンドウの開発者コンソール（**Developer: Toggle Developer Tools**、Console タブ）に、先頭に `[Extension Host]` が付いて出ます。Output パネルの `Extension Host` チャンネルには書かれません。
- チャットパネル自身のログ: **Developer: Open Webview Developer Tools** でパネルのブラウザ DevTools を開きます。
- **`Pi: Debug Info`**（コマンドパレット）または `/debug`（チャット内）は、セッションを説明するテキストを開きます。VS Code では `Debug info` という名前の読み取り専用タブで開き、[Browser Access](browser-access.md) のページではページの中に出ます。設定はありません。テキストには、モデル、thinking level、読み込んだ拡張とそのエラー、Node.js とプラットフォームのバージョンが載ります。作業フォルダと agent ディレクトリのパスも載るので、共有する前に読んでください。

問題を報告するときは、Pi Studio のバージョン（Extensions ビュー）、VS Code のバージョン（**Help → About**）、OS、上のチャンネルのうち問題に関わる行、**Pi: Debug Info** のテキストを添えてください。あなたの名前が入ったパスは消してください。

## インストールと初回の起動

インストールから最初の答えまでの問題です。各手順で何が見えるはずかは、[getting-started.md](getting-started.md) にあります。

### インストールに失敗する、または VS Code が Pi Studio は互換性がないと言う

Pi Studio は VS Code 1.105 以降で動くと宣言しています。VS Code は、自分より新しい VS Code を要る拡張を受け付けません。古い VS Code を土台にしたエディタ（VSCodium など）も、同じ理由で断られます。**Help → About** でバージョンを確かめ、エディタを更新してから、もう一度インストールしてください。`code --install-extension …` が `code` を見つけられないと言うときは、`code` コマンドが `PATH` にありません。Extensions ビューから入れてください。`Pi Studio` で検索するか、`.vsix` ファイルなら **Install from VSIX…** を使います（[インストール](getting-started.md#インストール)）。

### インストールしても Pi のアイコンが出ない

**Developer: Reload Window** を実行してください。それでも出ないときは次を確かめます。

- Extensions ビューに **Pi Studio** が載っていて、有効になっていること。
- VS Code がそのフォルダを信頼していること（[次の項目](#vs-code-が信頼していないフォルダで-pi-studio-が何もしない)）。
- VS Code のバージョン（[インストールに失敗する](#インストールに失敗するまたは-vs-code-が-pi-studio-は互換性がないと言う)）。
- **View → Output** を開き、`Extension Host` を選んで、Pi Studio に関する行を読む（[ログの場所](#ログの場所)）。

その間も、`Ctrl+Alt+3` とステータスバーの **Pi** ボタンでチャットを開けます。

### VS Code が信頼していないフォルダで Pi Studio が何もしない

Pi Studio は、シェルコマンドを実行し拡張を読み込めるエージェントを動かすので、Restricted Mode には対応しないと宣言しています。VS Code で信頼していないフォルダでは、VS Code がこの拡張を止めたままにします。フォルダを信頼し（Workspace Trust のプロンプト、またはコマンドパレットの **Workspaces: Manage Workspace Trust**）、**Developer: Reload Window** を実行してください。これは VS Code の信頼です。Pi Studio が `/trust` で尋ねる [Project Trust](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効) とは別のものです。

### モデルの一覧が空

**現象**: モデルセレクタ（入力行のモデルボタン、または `/model`）にモデルが 1 つも出ず、見出しが `No selectable models · verify credentials` になる。設定パネルのモデルの行には `No models are available. Log in to a provider first (/auth).` と出る。

**原因**: provider のモデルは、その provider に使える認証情報があるときだけ一覧に出ます。一覧が空なのは、まだどの provider にも認証情報が無いか、一覧を読むのを妨げるものがあるためです。

**対処**（この順に）:

1. `/auth` を実行して行を見てください。使いたい provider が **Not set** になっていないこと。**Login** か **Set Key** を使います（[authentication.md](authentication.md)）。一覧は認証情報に自動で追従します。追従しないときは **Developer: Reload Window** を実行してください（[認証情報を直してもモデル呼び出しが失敗し続ける](#認証情報を直してもモデル呼び出しが失敗し続ける)）。
2. 自分の PC 上のサーバ（Ollama、LM Studio、vLLM、llama.cpp）は、キーが要らなくても、何らかの認証情報を持つまでモデルが出ません。`/providers` パネルで API Key 欄を空にして保存すると、placeholder が書き込まれます（[キーが要らない provider](providers.md#キーが不要な-providerローカルサーバ)）。
3. `models.json` が読めないと、セッションの開始時に `models.json error:` で始まる警告が出て、そのファイルのモデルが出なくなります。ファイルを直してください（[models.json が壊れたとき](providers.md#壊れた-modelsjson-からの復旧)）。

### 送信すると「No API key found for …」で失敗する

**現象**: 送信すると `Prompt failed: No API key found for <provider>.`（または `… for the selected model.`）と出る。

**原因**: 選んだモデルの provider に認証情報がありません。

**対処**: `/auth` を実行してその provider にサインインするか、サインイン済みの provider のモデルを選んでください。セッションのモデルが "unknown" と出ているときは、[セッションのモデルが "unknown" と出る](#セッションのモデルが-unknown-と出て送信すると-no-api-key-found-で失敗する)を参照してください。

### Windows でシェルコマンドが「No bash shell found」で失敗する

**現象**: Windows で、エージェントの `bash` 呼び出しや自分の `/bash` コマンドが、`No bash shell found. Options:` で始まり、探した場所を並べるメッセージで失敗する。

**原因**: `bash` ツールには bash が要ります。設定が無いとき、Pi Studio はまず Git for Windows の `bash.exe`（`%ProgramFiles%\Git\bin\bash.exe`、`%ProgramFiles(x86)%` の同じフォルダ、`PATH` 上の `git.exe` が属する Git for Windows）を探し、次に `PATH` 上のどの `bash.exe` でも探します。どれも見つかりませんでした。

**対処**: [Git for Windows](https://git-scm.com/download/win) をインストールするか、**`pi.shellPath`** に使いたい `bash.exe` を設定して（Settings エディタ、グループ **Pi Coding Agent**）、`/reload` を実行してください。`Pi: Setup` が Git Bash の有無を確かめます（[ツールの確認](setup.md#1-ツールの確認)）。見つかった bash が WSL のものだったときは、代わりに Shell Guard が断ります。[Shell Guard がコマンドを止めたとき](security.md#shell-guard-がコマンドを止めたとき)を参照してください。

## 認証・インストール

### 認証情報を直してもモデル呼び出しが失敗し続ける

**現象**: 認証情報の破損でモデル呼び出しが失敗（例: `Error: Connection error.`）した後、`auth.json`（または API キー）を修正しても失敗し続ける。

**原因**: 初期化済みセッションでは、メモリ上の ModelRegistry / AuthStorage が更新されない。

**対処**: **Developer: Reload Window** を実行する。

### OAuth ログインが完了しない（ブラウザから戻っても反応がない）

**症状**: プロバイダの同意画面を終えてもログインが待機し続け、「リダイレクト URL を貼り付ける」フォールバックでしか進めない。

**原因**: コールバックサーバーは `127.0.0.1` で待ち受けますが、プロバイダはブラウザを `localhost` に戻します。`localhost` が `::1` に解決される環境ではコールバックが届きません。

**対処**: `pi.oauth.callbackHost` に `::` を設定して両スタックで待ち受け、ログインをやり直します。user 設定（Remote ではリモート側の user 設定）に書いてください。この設定は machine-only なので、workspace の `.vscode/settings.json` の値は効きません。`::`（および `0.0.0.0`）はログイン中に限り LAN からもコールバックポートに到達可能になる点に注意してください。

**別の端末の Power access のページからの場合**: この症状は想定どおりで、`pi.oauth.callbackHost` は役に立ちません。プロバイダはその端末のブラウザを `localhost` に戻しますが、それはこの PC ではなく端末自身です。ブラウザが最後に表示したアドレス（またはコード）をダイアログに貼るか、プロバイダが対応していればデバイスコードを使ってください（[authentication.md](authentication.md#power-access-のページからサインインする)）。

### VSIX 再インストール後の動作がおかしい

`.vsix` の再インストール後は VS Code のリロード（**Developer: Reload Window**）が必要。

## モデル固有の問題

### ツール実行後に応答が出ない（Gemini Flash preview + thinking high）

**現象**: `google/gemini-3-flash-preview` と thinking レベル `high` の組み合わせで、エージェントがツールを実行した後、目に見える回答が出ないまま停止する。ストリーミング中ではなく、実質空のテキスト応答でターンが終了している（分析内容は非表示の thinking ブロック側に入っている）。

**対処**（即効性順）:

1. thinking レベルを `high` から `medium` 以下に下げる
2. 別のモデルに切り替える
3. 応急処置として `?` 等の短い入力を送る — 保留された thinking が次ターンに引き継がれて本文が出力される

### Claude Agent provider

Claude Agent SDK は初回の利用時に取得される。何をどこから取得し、どう検査するかは [claude-agent-provider.md](claude-agent-provider.md#claude-agent-sdk-の取得)にある。以下の手順では、Output パネルの **Pi: Claude Agent SDK** チャンネルを読む。

#### モデル呼び出しが「Pi Studio is downloading the Claude Agent SDK」で失敗する

**症状**: `pi-claude-agent-sdk/*` のモデルへ送ったメッセージがすぐ失敗し、Pi Studio が Claude Agent SDK を取得中だと言う。

**原因**: この機にまだ SDK が無い。取得（約 2 MB）はバックグラウンドで走り、モデル呼び出しはそれを待たない。別の VS Code window が取得している場合、この window はそれを最大で約 90 秒待つ。

**対処**: 取得が終わるのを待ってから、メッセージを送り直す。進み具合は **Pi: Claude Agent SDK** チャンネルに出る。

#### 警告が「Claude Agent SDK を取得できなかった」と言う

**症状**: Claude Agent SDK について、取得できなかった・Pi Studio が固定した SHA-512 と合わない・安全に展開できなかった・別の window が入れていて時間内に終わらなかった、のいずれかを告げる警告が出る。モデル呼び出しも同じ文と「Run "Pi: Reload Extensions & Settings" to try again.」で失敗する。

**原因**: registry に届かない、またはエラーが返った。`pi.claudeAgentSdk.registry` が使えない値（`https`、または `127.0.0.1`・`localhost`・`[::1]` の `http` でなければならない）。途中でバイト列が壊れた、または registry が別のものを返した（その場合 Pi Studio は破棄し、何も保存しない）。別の VS Code window が、この window の待つ時間より長くインストールを持っていた。

**対処**: 警告の **Retry** を押すか、**Pi: Reload Extensions & Settings** を実行する。**Show Output** で理由の出るチャンネルを開く。ネットワークが `registry.npmjs.org` を遮断しているなら、届く mirror を `pi.claudeAgentSdk.registry` に設定するか、SDK を手で置く（[claude-agent-provider.md](claude-agent-provider.md#sdk-を手で置く)）。既定の registry で SHA-512 の不一致が繰り返されるなら、同じ取得元から手でコピーせず、Output の行を残して報告する。

#### モデル呼び出しが「SDK が無く、取得も止めてある」と言う

**症状**: `pi-claude-agent-sdk/*` のモデルへ送ったメッセージが失敗し、`pi.claudeAgentSdk.autoDownload` が off、または `PI_OFFLINE` が設定されているので SDK を取得しない、と言う。

**原因**: 取得を意図して止めていて、この機にまだ SDK が無い。`PI_OFFLINE` は、`0` を含むどんな値でも有効になる。

**対処**: `pi.claudeAgentSdk.autoDownload` を on にして **Pi: Reload Extensions & Settings** を実行するか、VS Code を起動する環境から `PI_OFFLINE` を外して VS Code を再起動する。取得を止めたままにするなら、SDK を手で置いて `pi.claudeAgentSdk.path` を設定する（[claude-agent-provider.md](claude-agent-provider.md#sdk-を手で置く)）。

#### `pi.claudeAgentSdk.path` が失敗し、版を名指しする

**症状**: `pi.claudeAgentSdk.path` の folder が別の版・`package.json` か `sdk.mjs` が無い・絶対パスでない、と言い、この Pi Studio のビルドが必要とする版を示す警告（またはモデル呼び出しのエラー）が出る。

**原因**: folder が、Pi Studio の固定した版そのものを展開したものになっていない。この設定がある間は、その代わりに取得することもしない。

**対処**: メッセージの示す版を、`package.json` と `sdk.mjs` が folder の直下に来るように展開し直すか、設定を空にして Pi Studio に取得させる。そのあと **Pi: Reload Extensions & Settings** を実行する。

#### 通知が「Claude Code が SDK の想定より古い」と言う

**症状**: Claude Code（あなたの `claude`）が、Claude Agent SDK のビルドされた版より古く、新しいモデルが出ないことがある、と告げる情報の通知が出る。

**原因**: Pi Studio が `claude --version` を実行し、古い版を見つけた。モデルの一覧は `claude` バイナリから来るので、古いと最新のモデルが無いことがある。通知は版の組ごとに 1 回出る。

**対処**: Claude Code を入れた方法で更新する。Pi Studio は更新しない。版が読めないとき（`claude` が無い・`.cmd` の shim・5 秒以内に出力が無い）は何も出さず、理由は Output チャンネルに残る。

## チャットパネル

### 実行がひとりでに止まり、開発者コンソールに `[tool-loop-guard] aborting` がある

**症状**: Stop を押していないのに実行が終わり、チャットの最後に `Error: This operation was aborted` のようなエラー行が出ました。ウィンドウの開発者コンソール（**Developer: Toggle Developer Tools**、Console タブ。[ログの場所](#ログの場所)）に、`[Extension Host] [tool-loop-guard] aborting: "<ツール名>" was called 3 times in a row and does not exist in this session's tool set — retrying it further cannot succeed.` という行があります。サブエージェントが動いていたときは、その呼び出しが先頭行 `[subagent] outcome=error` で返っています。

**原因**: モデルが `<ツール名>` というツールを 3 回続けて呼び、そのセッションにその名前のツールが無かったため、[Tool Loop Guard](chat.md#tool-loop-guard) が実行を止めました。Pi Studio の不具合ではなく、切る設定もありません。

**対処**: コンソールの行にある名前を、そのセッションにあるツールと突き合わせ、モデルにそれを使わせた指示のほうを直します。サブエージェントや skill-fork の子では、`tools:` の一覧が、子の指示で使うよう言っているツールを含んでいないことが原因の 1 つです。そのツールを `tools:` に足すか、指示を直してください（[subagent.md](subagent.md)）。そのあと、もう一度メッセージを送ってください。

### 背景のタブが答えを待って止まっている

見ていないタブが質問（Permission Gate や Shell Review の確認、入力、選択の一覧）を出し、その実行が答えを待っています。質問は、サイドバーでそのタブに切り替えたときにだけ出ます。タブの名前の前にオレンジの ● が付き、タブ名を示す通知が 1 回出ています。エディタタブとブラウザのページにはタブ列が無いので、そこでは通知だけが知らせます。Power access のセッション一覧では、一覧を読み込み直したあと、一覧の ● で分かります。そのタブに切り替えて答えてください。同じ ● は、見ていたビューが別のセッションに切り替わって隠れた拡張の画面（`/btw` の回答など）でも出ます。そのタブに切り替えると、画面がまた表示されます（下の「タブを切り替えたら `/btw` の回答などの拡張の overlay が消えた」）。詳しくは [chat.md](chat.md#見ていないタブからの質問) を参照してください。

### 応答生成中に操作がブロックされる

エージェントが応答生成中（tool 実行中含む）はブランチ作成等の操作がブロックされ、`Cancel the current response or wait for it to finish.` バナーが表示される。応答をキャンセルするか完了を待ってから再試行する。

**セッションが前のメッセージをまだ処理している間も同様。** 応答が始まる前は、streaming になっていなくてもセッションが処理中のことがある（例: 自動 compaction の実行中や、[使用量制限の自動再開](usage-limit-resume.md)の準備中）。その間は、メッセージからの fork、別セッションへの切替・resume、**Pi: Session Tree** の picker や checkpoint からのセッションの切替が、`Cannot switch session while streaming is in progress.` / `Cannot fork while streaming is in progress.` などの警告で拒否される。trust の変更は保存され、ほかの開いているタブにはすぐ適用され、処理中のタブには処理が終わった後に自動で適用される（`Trust decision saved — a tab that is still busy applies it when its response finishes.`）。この状態でメッセージを編集して再送信すると、上のバナーの代わりに `⚠ Not sent: …` の notice が表示される（[chat.md](chat.md) 参照）。処理が終わるのを待ってから再試行する。

**`/reload` も同様にブロックされる。** `/reload`（**Pi: Reload Extensions & Settings**、または再読込ボタン）は、応答生成中および compaction 実行中は実行されず、`Wait for the current response to finish before reloading.` / `Wait for compaction to finish before reloading.` を通知で表示する。ターンの途中で reload すると、実行中の tool の足元で拡張ランタイムが破棄され、保留中の tool 呼び出しがエラーになって返るため。ターンの完了を待ってから reload する。pi CLI の `/reload` も従来から応答中は拒否される仕様で、それに揃えたもの。パッケージのインストール・削除・更新の後に出る modal の **Reload** も、同じ状態では実行されず、専用の警告 `The package change is not applied yet. When the response finishes, run /reload or "Pi: Reload Extensions & Settings".` を表示する（[packages.md](packages.md)）。

**拡張コマンド（`/btw` など）も同様にブロックされる。** 応答の生成中は、拡張が登録したコマンド（`/btw`、`/handoff`、`/kanban` など）は実行されない。Pi Studio は `⚠ /btw cannot run while a response is being generated. Re-run it after the response finishes.` というインラインの notice を、2 行目の `Input: <入力したテキスト>` とともに出し、コマンドをモデルに送らない。応答が終わるのを待ってから、コマンドを打ち直す。pi CLI は拡張コマンドを応答の生成中にも実行するため、CLI では `/btw` が応答の途中でも動くが、Pi Studio では動かない。組み込みコマンド（`/model`、`/compact` など）も同様にブロックされる。生成中に送った入力の種類ごとの扱いは [chat.md](chat.md) 参照。

### 拡張やサブエージェントの動作中に送ると「Not sent: a response this chat did not start」になる

拡張やサブエージェントがチャットの入力欄を通さずにセッションで応答を始めた場合、その応答が始まる前の準備中は、入力欄が通常の表示のままになることがあります。そのときに送ったメッセージは送信されません。チャットは `Not sent: a response this chat did not start …` を **Restore unsent message** つきで表示し、入力欄を Processing の表示に切り替えます。応答そのものは影響を受けず、そのまま続きます。応答が終わるのを待ってから送り直すか、**Restore unsent message** で本文を戻し、Send ボタンまたは Ctrl+Enter で steer または follow-up として queue に入れてください（[chat.md](chat.md) を参照）。チャットが処理中の表示になるのは、送ったメッセージを断った後だけなので、最初のメッセージは必ず断られます。使用量制限の自動再開は扱いが異なります。[使用量制限の自動再開](usage-limit-resume.md#トラブルシューティング)を参照してください。

### 選択範囲やファイルの追加が入力欄に何も入れない

Pi の chat をまだ一度も開いていないウィンドウでは、`Pi: Send Selection`（`Ctrl+Alt+L`。エディタのコンテキストメニューにもある）、`Pi: Add File`、`Pi: Add Current File`（エディタとエクスプローラーのコンテキストメニューにもある）が、入力欄に何も入れないことがあります。参照はその時点で開いている chat へ送られ、chat を開くのはその後になるためです。先に chat を開き（`Pi: Open`、`Ctrl+Alt+3`）、もう一度コマンドを実行してください。

### エクスプローラーからのドラッグ＆ドロップが効かない

VS Code にはサイドバー WebView がエクスプローラーからの D&D を受信する API がない（セキュリティ制約）。OS のファイルマネージャーからの D&D は動作する。

代替手段: 入力欄の `@` インライン補完、右クリック → **Pi: Add Current File**、コマンドパレット → **Pi: Add File**、`Ctrl+Alt+L` で選択範囲を送信。[chat.md](chat.md) 参照。

### 編集再送信で画像が引き継がれる

メッセージバブルの Edit & resend ボタン（✏）でテキストを編集して送信すると、元メッセージに添付されていた画像は自動的に引き継がれる（テキストのみ差し替え）。編集 UI 上で画像を個別に追加・削除する機能はない。

### `pj:`・`mode:`・`role:` の prefix の後の文章がコマンドとして動いた

prefix が前にあっても、コマンドになることは防げません。後の文が 1 行でコマンドで始まると、prefix がないときと同じようにそのコマンドとして動きます。続きを文章のつもりで書いていても、`pj:demo /bash ...` や `pj:demo /compact ...` は実行されます。`/fork` や `/tree` で戻した行も、Enter で同じように動きます。このような文章をモデルへ送るには、別の語で始めるか、prefix の後の文を 2 行以上にしてください。prefix の直後の改行は数えません。`pj:demo` の次の行に `/compact notes` を書いても `/compact` が実行されます。prefix が何を変えるかは[認識されないコマンド](chat.md#未知のコマンド)にあります。

### `pj:` の prefix の後の skill が文字列のままモデルへ届いた

skill、prompt、agent のコマンドは、prefix が選択にまだ含まれていない内容を持つと、文字列のままモデルへ送られます。たとえば、まだそのセッションの project になっていない project、`role:`、モードの一覧にない `mode:` です（[認識されないコマンド](chat.md#未知のコマンド)）。ただし `pj:<project> /progress <sub>` と `pj:<project> /pj-rules`、`pj:<project>` を引数に書いた同じコマンド（`/progress <sub> pj:<project>`、`/pj-rules <text> pj:<project>`）、およびそれぞれの `/skill:` 形式は、送信時に taskflow がスキルのコマンドへ書き換えるので実行されます（書き換えが起きない場合と、taskflow が読まない `pj:` は[ボードのピッカー](kanban.md#progress-ピッカー)を参照）。そのような prefix の後のそれ以外の skill、prompt、agent のコマンドは、文字列として送られます。先に project を選び、入力欄が prefix だけの状態で Enter を押してメッセージとして送ってから、コマンドを実行してください。prefix の後の複数行のコマンドも文字列になります。ただし `/progress` と `/pj-rules` は複数行でも taskflow の書き換えの対象です。

### タブを開いたり再読み込みしたりすると、モデルと thinking level が既定に戻った

window を再読み込みした後、**`Pi: Session Tree`** の一覧からセッションを開いたとき、Session Dashboard から fork したときに、選んでいたモデルと thinking level ではなく、既定のものがタブに出ることがある。原因は 2 つある。1 つ目は、そのセッションの今いる位置にメッセージが無い場合である。セッション tree で最初のメッセージの手前へ移動し、その後に何かが記録された状態がこれに当たる。再読み込みのときにアクティブなタブ、**`Pi: Session Tree`** の一覧から開いたセッション、Session Dashboard からの fork が該当する。2 つ目は、セッションに記録されたモデルが今は使えない場合である。provider を外した、認証が無い、などがある。モデルと thinking level を選び直す。別のタブへ切り替えて戻っても、前の選択は戻らない。

### セッションのモデルが "unknown" と出て、送信すると "No API key found" で失敗する

既定のモデルが、拡張が登録する provider のモデルだと、セッションがモデル "unknown" で始まり、メッセージを送ると `Prompt failed: No API key found for the selected model.` が出ることがあります。履歴の無い新しいセッションは、既定のモデルで始まります。次の場合は、まだ "unknown" で始まりえます。履歴のあるセッションを開き直したとき、既定のモデルを設定していないとき、すでに "unknown" と出ているセッションから新しいセッションや fork を作ったとき。入力欄のモデルセレクタを開くか `/model` を実行して、モデルを選び直してください。

### ファイルリンクが開かない、または別のファイルが開いた

- アシスタントの応答にある `C:\Users\me\.claude\CLAUDE.md` のような Windows のパスは、開かずに通知が出ます。Markdown の描画がインライン code の外で記号の前の `\` を消すため、パスはリンクになる前に壊れています。パスをインライン code の中に書くか、`/` 区切りで書くよう、エージェントに頼んでください。
- 意図と違うファイルが開いた。非 ASCII 文字、空白、`%VAR%` や `$VAR` を含むパス、または `=` などの文字の直後にあるパスは、末尾の部分だけがリンクになり、その部分が名前で探されます。開いたファイルはステータスバーに出ます。意図したファイルは、エクスプローラーなどから自分で開いてください。
- Windows では、`/a/b.ts` のように先頭が `/` と 1 文字のフォルダ名のリンクは、`/a/` をドライブ `a:` と読むため、ワークスペースの外にあるという通知が出ます。先頭の `/` を外した同じパス（`a/b.ts`）なら開きます。

[chat.md](chat.md#ファイルパスリンク) を参照してください。

### ツールのカードの下の行や、その「Show diff」ボタンが消えている

ツールが別のツールを自分で実行する場合（たとえば `codemode` の script）、呼ばれた call ごとに、実行中は画面上のそのツールのカードの下に行が出ます（[chat.md](chat.md) を参照）。保存されるセッションには、行そのものではなく、これらの call の上限つきの記録がツールの結果に残ります。セッションを開き直したり window をリロードしたりすると、終わったツールの行はこの記録から戻ります（チャットを表示していない間に走った call も含みます）。ただし **Show diff** ボタンは付かず、引数が大きかった call にはツール名だけが出ます。1 つのツールにつき 256 件を超える call は記録に残りません。まだ実行中のツールの行は、終わった時点で出ます。ツール自身のカードと結果には影響しません。入れ子の編集より前の状態に戻したいときは、セッション tree の `◉` マーカーから checkpoint を開いてください（[checkpoint.md](checkpoint.md) を参照）。

### ツールの結果の画像が多いセッションで、実行や再読み込みが重い

ツールの結果の画像データ（[chat.md](chat.md) を参照）は、1 回の run のあいだにチャットへ何度も送られ、セッションを開き直したり window をリロードしたりすると、保存されている履歴全体がもう一度送られます。既定では、pi はセッションが画像を保持する前に画像を縮めます（`images.autoResize`、[settings.md](settings.md) を参照。幅・高さとも 2000 px 以下、base64 で 4.5 MiB 以下）。そのため、画像を多く持つセッションや、`images.autoResize` を off にした run は、実行や再読み込みが重くなることがあります。`images.autoResize` を on にするか、新しいセッションで続けてください。[Browser Access](browser-access.md) で開いたページでは、送った分のうち 256 MiB を超える量が送り待ちのままになると、チャットのサーバが接続を閉じます。

### 生成中の overlay を閉じてもリクエストは中断されない

overlay 内で何かを生成中（例: `/handoff` の生成ローディング）に閉じても、裏で走っている LLM リクエストは中断されず最後まで走り、結果は破棄される。実害はトークンの浪費のみで、状態は壊れない。

### `/btw` の回答などの拡張の overlay が、ひとりでに閉じた

拡張が開いた overlay（`/btw` の回答、MCP サーバのサインインのメニューなど）は、それを表示している画面がなくなるか再読み込みされると、Close を押したときと同じく閉じます。ブラウザのページの再読み込みや閉じること、接続の切断、**`Pi: Browser Access: Stop Power Access in This Window`**、開いていたエディタタブの ×、**Developer: Reload Webviews** が該当します。表示していた内容は戻らず、同じセッションを表示するほかのページやタブへも移りません。コマンド（たとえば `/btw`）をもう一度実行して開き直してください。[chat.md](chat.md)、[browser-access.md](browser-access.md) も参照してください。

### タブを切り替えたら `/btw` の回答などの拡張の overlay が消えた

拡張が開いた overlay は、開いたセッションのものです。それを表示しているビューが別のセッションを表示するようになると（たとえば、サイドバーで別のタブを選んだとき、または別のビューが新しいセッションを始めてサイドバーが移ったとき）、overlay は閉じずに隠れます。拡張は待ち続け、そのセッションのタブにオレンジの ● が付きます（回答を作っている最中の `/btw` は緑ではなくオレンジになります）。そのセッションへ戻してください。サイドバーではそのタブを選び、エディタタブとブラウザのページではタブ名を示す 1 行の **Open** を押します。overlay は最新の内容で戻り、ボタンとキーも効きます。同じセッションを表示している別のビューには、overlay は自分では移りません。overlay を開いたビューで、そのセッションのタブを選んでください。[chat.md](chat.md#拡張の画面) も参照してください。

### Session Dashboard から要約すると、別のタブに session tree が開く

Session Dashboard からアクティブなセッションの分岐を要約すると、結果を表示する自前のチャットが無いため、最後に使ったチャットパネルに session tree が開く。そのパネルが別のセッションを表示している editor タブだと、そのタブ自身の tree ではなく、アクティブなセッションの tree が表示される。navigate せずに tree を閉じ、閲覧したいセッションのタブで tree（`/tree`）を開き直す。

### タブの名前の入力欄を開いたまま別のタブを押しても、そのタブに切り替わらない

タブ列でタブの名前を変えてから別のタブを押すと、新しい名前は保存されますが、押したタブはアクティブになりません。マウスのボタンを押している間にタブ列が描き直されるため、その押下はそのタブへのクリックとして数えられません。もう一度そのタブを押してください。

### Session Dashboard で名前やラベルを打った直後に、ボタンが何もしない

Session Dashboard で、ある行の名前の入力欄（Rename）かラベルの入力欄（Edit label）を開いたまま、別の行の Rename、Edit label、行の名前を押しても、何も起きないことがあります。マウスのボタンを押している間、または押した直後にダッシュボードが描き直されるため、その押下はボタンへのクリックとして数えられません。名前を変えずに名前の入力欄から抜けたときも同じです。もう一度そのボタンを押してください。

## 機能のページにあるトラブルシューティング

次のページには、それぞれ **トラブルシューティング** の見出しがあります。

| 機能                                                                 | 扱う内容                                                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [Git Checkpoint](checkpoint.md#トラブルシューティング)               | checkpoint が取られない、復元が止まる。メニューに **Undo restore** が無い                 |
| [Browser Access](browser-access.md#トラブルシューティング)           | ボタン、1 回限りの URL、Caddy、ブラウザのサインイン、Restricted access とメンバーのページ |
| [設定](settings.md#トラブルシューティング)                           | 読めない設定ファイル、使えないモデルの行、`"$schema"` の行がある JSON file                |
| [taskflow](taskflow.md#トラブルシューティング)                       | 複数のフォルダを持つ workspace、別のフォルダで編集したタスク                              |
| [カンバンボード](kanban.md#トラブルシューティング)                   | ボードに出ないプロジェクト、Claude Code と表示されるセッション                            |
| [Shell Review](security-shell-review.md#トラブルシューティング)      | 2 つの engine、decider、コマンドパーサー、`$VAR` のパス、審査の中の Git Checkpoint        |
| [セキュリティ](security.md#トラブルシューティング)                   | PowerShell、アクセス規則、git コマンド、CLI と食い違う trust、Web 上の画像                |
| [Subagent](subagent.md#トラブルシューティング)                       | PowerShell を実行する subagent、カタログに出ない agent                                    |
| [環境の事実](env-preamble.md#トラブルシューティング)                 | 効かない `<pi-studio-env>` ブロック                                                       |
| [使用量制限の自動再開](usage-limit-resume.md#トラブルシューティング) | 待機が始まらない制限、誤って始まった待機、動かない待機                                    |
| [llm-wiki](llm-wiki.md#トラブルシューティング)                       | 書き込み系コマンド、ビューア、検索                                                        |
| [MCP](mcp.md#トラブルシューティング)                                 | `failed` や `needs sign-in` の server、モデルが呼ばないツール                             |
| [Codemode](codemode.md#トラブルシューティング)                       | モデルが使わない `codemode` ツール、MCP ツールについての通知                              |
| [ユーザー定義ツール](custom-tools.md#トラブルシューティング)         | モデルに渡されないツール、起動に失敗するツール、schema が許さない引数                     |
