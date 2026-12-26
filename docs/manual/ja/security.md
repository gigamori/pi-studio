# セキュリティ・安全機能

> English: [en/security.md](../en/security.md)

Pi Studio には、AI エージェントが読めるもの・書けるもの・実行できるものを制限する、複数の安全レイヤーがあります。このページでは各レイヤーを利用者の視点で説明します: 何を守るのか、何は守らないのか、どの設定で制御するのか、何を聞かれるのか。シェルコマンドの検査である [Shell Review](security-shell-review.md) は長いので、別のページにしました。Browser Access の安全は、このページの後半に節があります。設定の一覧は [settings.md](settings.md)、用語は [glossary.md](glossary.md#安全) を参照してください。

**既定で on のレイヤーは 2 つです: Project Trust と、Shell Guard（Windows のみ）。** ほかのレイヤーは、あなたが on にするまで off です。初期状態の Pi Studio は、これらの機構を一切持たない素の `pi` CLI と同じ挙動になるようにしてあり、各レイヤーはオプトインです。Project Trust が既定で on なのは、CLI も project の資源をゲートしている（CLI の既定値は `ask`）ためです。Shell Guard が既定で on なのは、Workspace Sandbox と Shell Review の両方が頼る前提を守るためです（下記）。

**まず試すなら。** **`Pi: Setup`** を実行します。**Recommended** か **Strict** を選び、変更を diff で確かめて適用します（[setup.md](setup.md#3-ガードのレベル)）。3 つめのレベル **Same as pi** は、セットアップが on にするものをすべて元に戻します。各レベルが何を設定するかは、次の概観にあります。

## 概観: 守りと既定値

**守り**（guard）は、安全レイヤー 1 つのことです。守りはそれぞれ別のものを制限または検査するので、重ねて使います。どれかが別の守りの代わりになることはありません。

| 守り                                                                                                               | 何を守るか                                                                                              | 既定                                           | `Pi: Setup`                                                                           | 設定（Settings エディタでのグループ）                                                                             | 変更がいつ効くか                                                          |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [Project Trust](#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)                                   | workspace 自身の `.pi/` 資源（設定・拡張・skill・`tools.yaml`・`mcp.json` など）を読み込むこと          | on                                             | 変えません                                                                            | `pi.projectTrust.requireExplicitTrust`（Safety。machine）                                                         | `/reload` の後。信頼の判断は即時                                          |
| [Shell Guard](#shell-guardpishellguardnongitbashデフォルト-blockwindows-のみ)（Windows のみ）                      | シェルそのもの: Git Bash でない `bash` を拒否します。以下のレイヤーが Git Bash を前提にしているためです | on（`block`）                                  | 変えません                                                                            | `pi.shellGuard.nonGitBash`（Safety。machine）。シェルは `pi.shellPath`（Pi Coding Agent）                         | `/reload` の後                                                            |
| [Shell Timeout](#shell-timeoutpishelltimeoutenabledデフォルト-無効)                                                | `bash` と `powershell` の呼び出しの実行時間                                                             | off                                            | Recommended と Strict で on                                                           | `pi.shellTimeout.enabled` と `pi.shellTimeout.seconds`（Extensions）                                              | `/reload` の後                                                            |
| [Workspace Sandbox](#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効)                                    | ファイルツール: workspace のフォルダと、あなたが許可したパスに限ります                                  | off                                            | Recommended と Strict で on                                                           | `pi.workspaceSandbox.enabled` と `pi.workspaceSandbox.allowedPaths`（Safety。`allowedPaths` は machine スコープ） | `/reload` の後                                                            |
| [アクセス規則](#アクセス規則)                                                                                      | workspace の中のパス: パスごとに、アクセス不可・読むだけ・書き込み可                                    | 規則ファイルが無ければ規則なし。sandbox が要る | 変えません                                                                            | 各 workspace フォルダの `.pi/access-rules.yaml`（VS Code の設定は無し）                                           | 変更はあなたの承認を待ち、承認後、次のツール呼び出しから                  |
| [Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)                                          | シェルコマンド: 実行前に 1 つずつ判定し、危ういものはあなたに尋ねます                                   | off                                            | Strict だけ on                                                                        | `pi.workspaceSandbox.shellReview`、判定方式とモデル（Safety）。sandbox が要る                                     | `shellReview`: `/reload` の後。判定方式とレビューモデル: 次のコマンドから |
| [Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効)                                          | 危ないシェルコマンド（`rm -rf`・`sudo`・`chmod 777`）: 先に尋ねます                                     | off                                            | Recommended と Strict で on。sandbox と Shell Review が両方 on の間は、何も尋ねません | `pi.permissionGate.enabled`（Safety）                                                                             | `/reload` の後                                                            |
| [Protected Paths](#protected-pathspiprotectedpathsenabledデフォルト-無効)                                          | `.env`・`.git/`・`node_modules/` と pi 自身の `settings.json` への書き込み: ブロックします              | off                                            | Recommended と Strict で on                                                           | `pi.protectedPaths.enabled`（Safety）                                                                             | `/reload` の後                                                            |
| [Browser Access](security-browser-access.md#browser-access-power-access)（[browser-access.md](browser-access.md)） | ブラウザからチャットを使える人と、メンバーのセッションが読める・書ける・実行できること                  | off                                            | レベルには含みません（セットアップには Browser Access の専用のステップがあります）    | `pi.browserAccess.*`（Browser Access）                                                                            | [browser-access.md](browser-access.md#有効にする)                         |

表について 4 点あります:

- **Safety・Extensions など**は、VS Code の Settings エディタでのグループ名です（キーで検索するか、**Pi Coding Agent — Safety** を見ます）。設定パネル（`/settings`）にも同じ設定が出て、`Pi: Setup` はそれを書きます。
- **machine スコープ**は、あなたの user 設定だけが効くという意味です。workspace の `.vscode/settings.json` ではその設定を変えられないので、開いたリポジトリが守りを緩めることはできません。ほかの守りの設定は workspace が設定できます。[workspace の設定と守り](#workspace-の設定と守り)を参照してください。
- **`/reload` の後**は、すでに開いているセッションが、`/reload`（**Pi: Reload Extensions & Settings**）を実行するまで古い値のままという意味です。守りを on にしても、それまでは開いているセッションを守らず、`allowedPaths` を狭めても、それまでは狭まりません。この表の設定を変えたら、毎回 `/reload` を実行してください。
- **守りを off にする**には、同じ設定を `false` にします（と `/reload`）。Shell Guard は off にできません。変えられるのは、その対応だけです。

守りが判定するのは、エージェントがツールで行うことです。マシンを囲む境界ではありません。[サンドボックスの保証範囲 — 対象外のもの](#サンドボックスの保証範囲--対象外のもの)を参照してください。subagent や fork した skill には、それを起動したセッションと同じ守りが付きます（[subagent / skill-fork の子セッションでは常に有効](#subagent--skill-fork-の子セッションでは常に有効)）。

## 何を聞かれ、どう答えるか

守りは、許さないものに出会うと、次の 3 つのうちどれかをします: 確認なしでその呼び出しを**ブロック**する、あなたに**警告**する、**尋ねる**。この節は、尋ねるものをすべて並べます。エージェントがあなたの代わりに答えることはありません。

**チャットでの質問の見え方。** チャットパネルにカードが開きます。1 行目は `[<タブ名>]` に続けて題で、質問を出したセッションのタブの名前（[タブ](chat-screen.md#タブ)）が付くので、どのタブが尋ねているか分かります。その下に、コマンドや質問の文があります。カードのボタンは **Yes** と **No** の 2 つです。どのボタンにもフォーカスが無いので、Tab でボタンに移るまで、Enter では何も起きません。**Esc** で閉じるか、カードを閉じると、**No** と同じ扱いです。見ていないタブからの質問は、そのタブに切り替えるまで待ちます（[chat.md](chat.md#見ていないタブからの質問)）。

![Shell Review が `git reset --hard HEAD` に対して出すカード: タブ名に続くタイトル **Irreversible command detected**、コマンド、判定モデルの理由（`src/greet.ts` の未 commit の変更が消える）、**Yes** と **No** のボタン](../images/security-shell-review-dialog.png)

| 見えるもの                                                                                                                                                                                                                        | 出すもの                                                                                                                                                                                                    | 答えと、起きること                                                                                                                                                                                                                                                                                                        | 聞かれなくする・やり直す方法                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code の quick pick **Project trust: `<フォルダ>` (currently …)**。**Trust this workspace** と **Do not trust this workspace**（`pi.projectTrust.requireExplicitTrust` が off の間、題の終わりに `; gate disabled` が付きます） | `/trust`、**Pi: Trust Workspace**、または、未信頼の workspace が `.pi/` 資源を持つときに 1 回出る通知の **Trust workspace** ボタン。Browser Access のページでは、ページが見せているセッションの中で尋ねます | **Trust**: project の `.pi/` 資源が、開いているすべてのタブで即時に読み込まれます。**Do not trust**: 留保されたままです。**Esc**: 何も保存しません。どちらの選択も `~/.pi/agent/trust.json` に保存され、pi CLI と共有されます                                                                                             | `/trust` をもう一度実行して判断を変えます。新しい workspace で聞かれなくするには、`pi.projectTrust.requireExplicitTrust` を `false` にします: 判断が保存されていない workspace は聞かれずに信頼され、保存済みの「信頼しない」は残ります |
| アクセス規則ファイルについての VS Code の通知: **Show rules**・**Review**・**Approve**・**Open rules file**（ボタンはファイルの状態で決まります。[変更の承認](#変更の承認)を参照）                                                | Pi Studio。窓の最初のセッションが始まる時、`/reload` の時、**Pi: Review Access Rules** を実行した時                                                                                                         | **Review** は、承認済みの規則と今のファイルの diff を開き、承認するか尋ねます。**Approve** は、今のファイルをそのまま記録します。**Show rules** と **Open rules file** は、何かを見せるだけです。何もしなければ、承認済みの規則が効き続けます（壊れたファイルで承認済みが無ければ、フォルダ全体がアクセス不可になります） | **Pi: Review Access Rules** で、承認待ちを確かめます。規則を使うのをやめるには、ファイルを消して、その削除を承認します                                                                                                                  |
| チャットのカード。題は **Irreversible command detected**・**Command effect could not be determined**・**Command reaches paths the access rules restrict**（LLM 判定）、または **Shell review flagged this command**（decider）    | [Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)。危ういシェルコマンドのとき                                                                                                       | **Yes**: コマンドが実行されます。**No**・**Esc**・カードを閉じる: コマンドはブロックされ、エージェントには `Blocked by user` という結果が返ります。エージェントは別の方法を試すか、あなたに尋ねます                                                                                                                       | エージェントにもう一度そのコマンドを頼み、**Yes** と答えます。「常に許可」は無いので、毎回尋ねます。レビューをやめるには、`pi.workspaceSandbox.shellReview` を `false` にして `/reload` します                                          |
| チャットのカード **Dangerous command detected**                                                                                                                                                                                   | [Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効)。`rm -rf`・`sudo`・`chmod 777` などのコマンドのとき                                                                               | **Yes**: コマンドが実行されます。**No**・**Esc**・閉じる: `Blocked by user` でブロックされます                                                                                                                                                                                                                            | `pi.permissionGate.enabled` を `false` にして `/reload` します。Workspace Sandbox と Shell Review が両方 on の間、Permission Gate はまったく尋ねません                                                                                  |
| 同じ文面が、**Allow** ボタン 1 つの VS Code のダイアログで出る（VS Code が **Cancel** を足します）                                                                                                                                | 上の守りが、専用のチャットを持たないセッションで動いたとき: subagent や fork した skill、またはその作業を始めたブラウザのページ                                                                             | **Allow**: コマンドが実行されます。**Cancel**・**Esc**・閉じる: ブロックされます                                                                                                                                                                                                                                          | 上と同じです。[Restricted access](security-browser-access.md#browser-access-restricted-access) では、誰にも尋ねません: レビューがフラグを立てたコマンドはブロックされます                                                               |
| チャットのカード **Unknown workspace root**: `Mention(s) for unknown root(s): … Known roots: …. Send the message unchanged?`                                                                                                      | Workspace Sandbox。[multi-root workspace](#ワークスペースモードsingle--multi-root--no-folder)で `@name/…` と書いて、`name` が workspace のフォルダでないとき                                                | **Yes**: メッセージは書いたとおりに送られます。**No**: メッセージは捨てられるので、もう一度打ちます                                                                                                                                                                                                                       | workspace にあるフォルダの名前を書きます                                                                                                                                                                                                |
| primary root を切り替えるかを尋ねる VS Code のダイアログ。ボタンは **Switch**                                                                                                                                                     | **Pi: Switch Primary Root**。選んだフォルダが別の git リポジトリのとき                                                                                                                                      | **Switch**: 開いているすべてのタブで primary root が変わります。ダイアログを閉じれば、何も変わりません                                                                                                                                                                                                                    | もう一度コマンドを実行して戻します                                                                                                                                                                                                      |
| [`/share`](#セッションの共有share) のダイアログ（ボタン **Share**）と、[`vscode://` のリンク](#vscode-のリンクからセッションを開く)のダイアログ（ボタン **Open**）                                                                | `/share`、または `vscode://gigamori.pi-studio/open?session=…` のリンク                                                                                                                                      | ボタンを選ぶまで、何も送られず、何も開きません                                                                                                                                                                                                                                                                            | ダイアログを閉じて断ります                                                                                                                                                                                                              |
| Git Checkpoint の質問 `Initialize git here?`                                                                                                                                                                                      | git リポジトリでないフォルダでの、最初の自動チェックポイント                                                                                                                                                | [checkpoint.md](checkpoint.md) を参照                                                                                                                                                                                                                                                                                     | [checkpoint.md](checkpoint.md) を参照                                                                                                                                                                                                   |

**No と答えたとき。** ツール呼び出しは、`Blocked by user` を付けて、ブロックされたものとしてエージェントに返ります（アクセス規則の質問を断ったときは、`— the command reaches paths the access rules restrict: …` が付きます）。エージェントはたいていそのことを伝えて、別の方法を試します。断ったコマンドは記憶されません。エージェントがまた頼むことがあり、そのときもう一度答えます。コマンドを自分で実行するには、`/bash` で打ちます。エージェントのツールを見張る守りは、それを見ません（[Shell Guard と Permission Gate](#bash-で打つ-command)は別です）。

**何も尋ねない警告。** Shell Guard が `warn` のときは、セッションごとに通知が 1 回出ます。user 設定で on にした守りを、workspace の `.vscode/settings.json` が off にすると、窓の開始時と `/reload` の後に、**Open workspace settings** アクション付きの警告が出ます（[workspace の設定と守り](#workspace-の設定と守り)）。何もブロックしません。アクセス規則が効かないときにも、Pi Studio は警告します（[規則が効かない時の警告](#規則が効かない時の警告)）。

## Project Trust（`pi.projectTrust.requireExplicitTrust`、デフォルト: 有効）

![trust ピッカー: このワークスペースの判断を保存するか、project `.pi/` リソースを留保するかを選ぶ](../images/security-trust-picker.png)

要するに、信頼していない workspace は、自分の `.pi/` フォルダを Pi Studio に読み込ませることができません。既定で on です。off にするには、設定を `false` にします（machine スコープ。`/reload` の後に効きます）。

workspace の project-scope `.pi/` ディレクトリには、マシン上で実行されるコードが含まれ得ます — `settings.json`・`extensions`・`skills`（自動 fork・shell 注入する）・`prompts`・`themes`・npm `packages`・`tools.yaml`（コマンドを spawn）・エージェント定義（`.pi/agents/`。Markdown 本文が subagent/skill-fork 子セッションのシステムプロンプトになる）・モデル別のプロンプト（`.pi/model-prompts/`。Markdown 本文がシステムプロンプトに足される。[model-prompts.md](model-prompts.md) 参照）・rule（`.pi/rules/`。Markdown 本文がシステムプロンプトに足される。[settings.md](settings.md) の `pi.rulesDirectory.enabled` 参照）・`mcp.json`（MCP サーバを spawn）。ゲート有効（既定）では、未信頼 workspace を開いてもこれらは**一切**ロードされず、`/trust` コマンド（または **Pi: Trust Workspace** パレットコマンド）で trust を付与するまで待ちます。user/global の `~/.pi` 資源は常にロードされます。

- gate 対象は **project scope**（`<workspace>/.pi/`）のみで、**user/global** の `~/.pi/agent/` 資源は常時信頼・常時ロードされます。project ファイルが withhold されると解決は **global へフォールスルー**します（project XOR global）— そのため未信頼 workspace でも `/tools` パネルには global の `~/.pi/agent/tools.yaml` の内容が出ます（scope 表示 `global`）。MCP は信頼済み workspace では 2 つの file を読んでマージし、未信頼 workspace では global の `~/.pi/agent/mcp.json` のサーバだけを起動します。これは正常で、withhold されるのは project scope の項目だけです。
- 決定は `~/.pi/agent/trust.json` に保存され、**pi CLI と共有**されます — どちらのツールで信頼しても両方で信頼されます。trust は**祖先ディレクトリから継承**されます: 親ディレクトリを信頼すると、その配下に作成したものすべてが信頼されます。Windows ではこのファイルがフォルダの path を文字列として（drive 文字の大小も含めて）key にします。Pi Studio はフォルダを drive 文字の 2 つの綴り（`C:\proj` と `c:\proj`）で引き、2 つの綴りにそのフォルダの逆の判断があるときは未信頼とみなします。「信頼しない」の判断は、フォルダ名の大小が違う綴り（`C:\Proj`）で保存されていても効きます。信頼の判断が効くのは、フォルダ名の大小が一致するときだけです。pi CLI はバージョン 1.5.0 から、フォルダ名を含めて path の大小を区別せずに一致させます。[トラブルシューティング](#pi-cli-で信頼したフォルダが-pi-studio-では未信頼と出るwindows) を参照してください。
- Pi Studio は CLI のグローバル設定 `defaultProjectTrust` も `project_trust` 拡張イベントも読まないため、保存された判断が無い workspace は、CLI なら信頼する設定でも、ここでは未信頼のままです — [cli-differences.md](cli-differences.md#プロジェクトの信頼) を参照。
- trust の付与/取消は開いているすべてのタブに即時反映され（処理中のタブには処理が終わってから）、window 再起動は不要です。`subagent` ツールのエージェントカタログも同じ再読み込みで作り直されるため、あわせて反映されます。
- 未信頼 workspace が `.pi/` 資源を持つとき、Pi Studio は **Trust workspace** アクション付きの通知を一度表示するため、ゲートがサイレントになることはありません。`/trust` の質問は VS Code の quick pick です。Browser Access のページでは、代わりに、そのページが見せているセッションの中で尋ねます。
- `.claude/rules/` は gate の対象外です。`pi.rulesDirectory.supportClaudeRules` が on のとき、ここの rule は `CLAUDE.md` と同じく workspace の信頼に関係なく読まれるので、clone しただけの repository の `.claude/rules/` が `/trust` なしで system prompt に入ります。`.pi/rules/` は workspace を信頼しているときだけ読まれます。
- `subagent` ツールと skill-fork は、workspace が信頼されている場合のみ project-local のエージェント定義（`.pi/agents/`）を読み込みます。未信頼 workspace では有効スコープが `project`／`both` から `user` へ降格され、警告が結果の先頭に付きます — [subagent.md](subagent.md#スコープの既定値と-project-trust) を参照。
- Claude Agent provider も同じ判断に従います。未信頼 workspace では `pi.claudeAgentSdk.settingSources` から `project` と `local` を外し、`pi.claudeAgentSdk.strictMcpConfig` を有効にするため、`claude` はその project の `.claude/` の設定と `.mcp.json` も、`~/.claude.json` の MCP サーバも読みません — [claude-agent-provider.md](claude-agent-provider.md#設定) を参照。
- 設定を `false` にすると、判断が保存されていない workspace を自動的に信頼します。保存された判断は引き続き先に効きます: 「信頼しない」と保存した workspace（`/trust` でも pi CLI でも）は、`/trust` で信頼するまで未信頼のままで、同じ通知が出ます。この設定は machine スコープで、workspace の `.vscode/settings.json` では設定できないので、開いたリポジトリがゲートを外すことはできません。user 設定（Remote ではリモート側の user 設定）で設定してください。[workspace の設定と守り](#workspace-の設定と守り)を参照してください。
- Project Trust は、workspace の `.pi/` 資源についての pi 自身の判断です。VS Code の Workspace Trust とは別のものです。Pi Studio は制限モード（Restricted Mode）に対応しないと宣言しているため、VS Code で信頼していないフォルダでは動作しません。

## Shell Guard（`pi.shellGuard.nonGitBash`、デフォルト: `block`、Windows のみ）

Windows には `bash.exe` として PATH に登録され得るシェルが複数あります。Git Bash/MSYS2・WSL・Cygwin はいずれも、先頭 `/` を持つ絶対パスをそれぞれ異なる方法で解釈します。[Workspace Sandbox](#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効)と [Shell Review](security-shell-review.md) のパス検査は、MSYS 方言（Git Bash がパスを書く方法。たとえば `C:\work` を `/c/work` と書く）を前提に作り、測っています。別のシェルが解決されると、検査は誤った変換と比べることになります。そこで **Shell Guard** は、Pi Studio が解決したシェルが Git Bash/MSYS でないときに、`bash` コマンドの実行を拒否します。ほかの OS では何もしません。

このページの他のレイヤーと違い、Shell Guard には**有効/無効の切替設定がありません**。常に動き、設定できるのは、MSYS でないシェルへの対応だけです（`/reload` の後に効きます）:

- `block`（既定）: bash コマンドを拒否し、理由に本設定のキー名を含めます
- `warn`: bash コマンドは実行されますが、セッション中に初めて起きたときだけ 1 回通知します（毎回ではありません）

この設定は machine スコープなので、workspace の `.vscode/settings.json` で `block` から `warn` に緩めることはできません。

### Shell Guard がコマンドを止めたとき

エージェントの `bash` 呼び出しや、あなたの `/bash` コマンドが、次のような理由で拒否されて返ります: `Bash sandbox: the resolved shell (C:/Windows/System32/bash.exe) is WSL, not Git Bash/MSYS. Set "pi.shellGuard.nonGitBash" to "warn" to allow it anyway.` この理由の案内は、弱い方の逃げ道です。`warn` にすると、検査がパスを正しく読めないシェルで、すべてのコマンドが動きます。守りの意味を保ったまま抜ける方法は、Pi Studio が Git Bash を使うようにすることです:

1. [Git for Windows](https://git-scm.com/download/win) が入っていなければ、入れます。設定が無いとき Pi Studio は、まず Git for Windows の `bash.exe`（`%ProgramFiles%\Git\bin\bash.exe`、`%ProgramFiles(x86)%` の同じフォルダ、PATH の `git.exe` が属する Git for Windows）を探し、その後で PATH のどれかの `bash.exe`（WSL のランチャーであることが多い）を探します。
2. Git Bash が別の場所に入っているとき、またはまだ別のシェルが選ばれるときは、**`pi.shellPath`** をその `bash.exe` にします。例: `C:\Program Files\Git\bin\bash.exe`（Settings エディタで `pi.shellPath` を検索。グループは **Pi Coding Agent**）。
3. `/reload` を実行します。次の `bash` 呼び出しは、もう拒否されません。

**`pi.shellPath` は pi CLI と共有されます。** Pi Studio は、サービスを作るたび（起動時と、`/reload` が作り直すとき）に、この値を pi のグローバルな `settings.json`（既定は `~/.pi/agent/settings.json`）へ写します。pi CLI は同じファイルを読むので、`pi.shellPath` を設定すると、CLI もそのシェルを使うようになります。値が空のときは、CLI で設定した `shellPath` を消します。つまり、Pi Studio で設定を空にすると、CLI の設定も消えます。両方で使いたいシェルだけを設定してください。

`bash.exe` がまったく見つからないときは、`bash` ツール自身が、探した場所を並べたメッセージで失敗します。そのとき Shell Guard が判定するものはありません（[トラブルシューティング](troubleshooting.md#windows-でシェルコマンドがno-bash-shell-foundで失敗する)）。

### Shell Guard が Git Bash を見つける方法

MSYS/Git Bash の判定にはパスの見た目による推測を使いません（たとえば `...\PortableGit\...` へのインストールは `git`／`msys`／`mingw` のいずれのセグメントもパスに含みません）。代わりに、解決されたシェルの近傍（または、その `bin` フォルダの隣の `usr\bin`）に実際の MSYS2 ランタイムライブラリ（`msys-2.0.dll`）があるかを確認するため、非標準の設置場所でも正しく判定されます。確かめるのは実際に動くシェル、つまり `pi.shellPath` のシェル（空のときは pi が自分で解決するシェル）なので、Shell Guard が検査するシェルと実際に実行されるシェルは常に一致します。

**Shell Guard の対象は `bash` ツールと `/bash` だけです。** pi は `powershell` ツールも同梱していますが、これは意図的にこのガードの対象外です。ここでの判定は「pi が解決した `bash` バイナリが MSYS 系かどうか」がすべてであり、PowerShell に対応する概念が存在しません。条件を広げると、そのシェルを参照しないコマンドに対して意味の取れないブロック文言が出ることになります。PowerShell コマンドを実際に gate するのは、判定が可能な下記 2 レイヤー、[Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)と [Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効)です。加えて [Git Checkpoint](checkpoint.md) の自動スナップショットも powershell を対象にしますが、こちらは gate ではなく復旧性の担保です。

## Shell Timeout（`pi.shellTimeout.enabled`、デフォルト: 無効）

チャットセッションの `bash` と `powershell` の呼び出しすべてに、時間の上限を付けます。止まったままのコマンド（前面で起動したサーバ、入力を待つプログラム）が、セッションを延々と占有することがなくなります。

- **on/off。** `pi.shellTimeout.enabled`（Settings エディタ、グループ **Pi Coding Agent — Extensions**）を設定して `/reload` します。`Pi: Setup` は、**Recommended** と **Strict** で on にします。workspace もこれを設定できます。machine スコープの守りの設定ではありません。
- **上限。** `pi.shellTimeout.seconds`。既定は 600 で、0 より大きく 2147483 以下の数です。timeout を指定しない呼び出しには、この秒数が付きます。これより長い timeout を求める呼び出しは、この秒数に切り詰められます。短い timeout を求める呼び出しは、その値のままです。不正な値のときは警告を出し、`<agent dir>/extensions/shell-timeout/config.json`（既定は `~/.pi/agent/`）の `seconds`、そこに無ければ 600 を使います。変更は `/reload` で反映します。
- **見えるもの。** 時間が尽きると、シェルツールがコマンドを止め、結果にそのことが書かれます（`bash` ツールでは `Command timed out after <N> seconds`）。エージェントは、長いコマンドをバックグラウンドで動かして、その状況を確かめられます。
- **対象。** メインのチャットセッションの `bash` と `powershell` のツール呼び出しです。[codemode](codemode.md) のスクリプトがそれらのツールに代わって行う呼び出しも含みます。あなた自身が `/bash` で実行するコマンドは対象外です。
- **子セッション。** subagent・fork した skill・taskflow の `Agent` ツールは、この設定にかかわらず、常に独自の上限（600 秒、または上の `config.json` の `seconds`）で動きます。`pi.shellTimeout.seconds` はそれを変えません。

## Workspace Sandbox（`pi.workspaceSandbox.enabled`、デフォルト: 無効）

ファイルツール（read, write, edit, grep, find, ls）のアクセスを**許可パス**に制限します（このページでは、その一覧を*ホワイトリスト*とも呼びます）。`pi.workspaceSandbox.enabled`（Settings エディタ、グループ **Pi Coding Agent — Safety**）で on にして、`/reload` を実行します。`Pi: Setup` は **Recommended** と **Strict** で on にします。許可パスは次のとおりです:

- ワークスペースフォルダ（自動）
- エージェント設定ディレクトリ `~/.pi/agent/`（自動）
- Pi Studio 自身の拡張インストールディレクトリ（自動）— 同梱ホストツールを Pi Studio 自身のコマンドが実行するため
- ユーザー指定の追加パス（`pi.workspaceSandbox.allowedPaths`。machine スコープなので、workspace が自分の sandbox にパスを足すことはできません。`~` 展開に対応。Windows では `/c/work` のような Git Bash / WSL / Cygwin のドライブ形式でも書け、`C:\work` として扱います）

許可パスの外のパスへのファイルツール呼び出しはハードブロックされ、エージェントには `Path "<path>" is outside allowed workspace roots. To permit it, add the path to the "pi.workspaceSandbox.allowedPaths" setting.` が返ります。判定するのは、ファイルツールが開くファイルです。パスはファイルツール自身と同じ方法で解きます。`~` をホームディレクトリへ展開し、Windows では Git Bash / WSL / Cygwin のドライブ形式のパス（`/c/...`、`/mnt/c/...`、`/cygdrive/c/...`）をドライブ文字の形（`C:\...`）へ変換し、先頭の `@` は名前の一部として扱います。`write` は書かれたとおりのパスに作ります。`read`・`edit`・`ls`・`grep`・`find` は、存在する最初の綴り（まず書かれたとおり、次に Unicode の空白を通常の空白にした形などの別形）を開くので、その綴りを判定します。そのため `~/...`・`/x/...` でサンドボックスをすり抜けることはできず、`@/...` は作業ディレクトリの下の名前になり、ワークスペース内を指す `/c/...` 形式のパスもブロックされません。必要なパスがブロックされた場合は `pi.workspaceSandbox.allowedPaths` に追加してください（user 設定に書いて、`/reload`）。

![Workspace Sandbox に止められた、ワークスペース外のファイルの `read`: ツールカードが「Path … is outside allowed workspace roots. To permit it, add the path to the "pi.workspaceSandbox.allowedPaths" setting.」で終わり、エージェントは読めなかったと答える](../images/security-sandbox-blocked.png)

### ワークスペースモード（single / multi-root / no-folder）

サンドボックスはウィンドウで開いているフォルダ数に応じて動作を変えます。モードはセッション生成時にスナップショットされ、フォルダの開閉は新しいセッションでのみ反映されますが、primary ルートはセッション中に切り替えできます。

- **single**（フォルダ1つ）— そのフォルダが作業ディレクトリ。相対パスはそれを基準に解決します。
- **multi-root**（フォルダ2つ以上）— 唯一の暗黙的な作業ディレクトリは存在しません:
  - セッション開始時に **primary ルート**（セッションの物理 cwd / git アンカー）を選択します。picker を閉じた場合は先頭フォルダにフォールバックします。
  - ファイルは**ルート名**で指定します。先頭セグメントがワークスペースのルート名であるパス（例 `bbb/foo.ts`、チャット入力では `@bbb/foo.ts` とも書けます。空白を含むパスは `"bbb/my notes.md"` か `@"bbb/my notes.md"` の形で書けます。`@` の補完は `@` の無い形で挿入します）は、そのルートの絶対パスに書き換えられ、引用符は残ります。絶対パスはそのまま受理されます。先頭セグメントが既知のルート名でないパスは、primary ルートの作業ディレクトリ基準の相対解決にフォールバックし、通常の許可パス判定を受けます。先頭セグメントが既知のルート名でないときに問い返すのは `@` を付けた形（`@name/…`、`@"name/…"`）だけで、`@` の無い引用符付きの同じパスはそのまま送られます。
  - **Switch Primary Root（primary ルートの切替）** — ステータスバーのパスをクリックするか、コマンドパレットで **`Pi: Switch Primary Root`** を実行すると、セッション中に primary を切り替えられます。新しいルートは開いている全タブに一括適用され、各タブの会話は保持されます。処理中のタブは古いルートで処理を続け、処理が終わってから新しいルートへ移ります。それまでの間、そのタブの編集の自動チェックポイントは新しいルートのリポジトリで取られます。切替はセッション内のみ有効です。別の git リポジトリに属するフォルダへ切り替える場合は確認ダイアログが出ます。現リポジトリの git チェックポイントは破棄されませんが、切替中は復元できません。セッション自身のマーカーはセッションツリーに残り、そこから開いたピッカーは別の worktree のチェックポイントだと知らせます（[checkpoint.md](checkpoint.md#復元) を参照）。
  - ワークスペースから現在の primary フォルダを削除すると、セッションは自動的に先頭の残存フォルダへ再アンカーされます。
- **no-folder**（フォルダ未オープン）— ファイル・bash 操作はエージェント設定ディレクトリと明示的な許可パスに制限されます。

### アクセス規則

sandbox は、ワークスペースフォルダの中のパスを、読むだけにしたり、まったくアクセスできなくしたりもできます。各ワークスペースフォルダは規則ファイル `<folder>/.pi/access-rules.yaml` を持てます。規則ファイルの無いフォルダは、上のとおりどこでも読み書きできます。読むのはこの名前だけです。`access-rules.yml` か `access-rules.json` しか無いフォルダは、規則ファイルの無いフォルダと同じに扱います。規則はファイルツールと、[Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効) が on の間は `bash`・`powershell` のコマンドに効きます（decider では、`powershell` のコマンドには決定的な検査としてではなく、アクセス規則の質問を通してだけ効きます）。

#### 短い例から始める

1. **sandbox を on にします。** `pi.workspaceSandbox.enabled` を `true` にします。シェルコマンドにも規則を守らせるには、`pi.workspaceSandbox.shellReview` も `true` にします。そうしないと、規則はファイルツールにだけ効きます。
2. **規則ファイルを書きます。** workspace のフォルダに `.pi/access-rules.yaml` を作ります:

   ```yaml
   version: 1
   scratchDir: tmp
   rules:
     - path: .
       access: read
     - path: secrets
       access: none
   ```

   この例は、フォルダ全体を読むだけにし、`secrets` をまったくアクセスできなくし、`tmp` をエージェントの作業ファイル用に書けるようにします。

3. **Pi Studio に読ませます。** `/reload` を実行します。手順 1 の設定が反映され、ファイルが読まれます。初めて見る規則ファイルは、規則がエージェントにできることを狭めるだけなので、確認なしで適用されます。**Show rules** 付きの通知が、そのことを知らせます。
4. **効いていることを確かめます。** エージェントにそのフォルダのファイルを書くよう頼むと、呼び出しはブロックされ、理由に規則と scratch ディレクトリが出ます。エージェントは system prompt で規則を教わっているので、たいていは初めから `tmp` に書きます。
5. **規則をあとで変えます。** ファイルを編集します。次の確認で、**Review** と **Approve** 付きの警告が出ます。承認するまでは、以前に承認した規則が効き続けます（[変更の承認](#変更の承認)）。

この節の残りはリファレンスです: 規則ファイル、どの規則が効くか、変更の承認、エージェントが受けるもの、限界。

#### 規則ファイル

- `version`: `1` である必要があります。
- `rules`: `path` と `access` の key を持つ項目の一覧です。`path` はフォルダからの相対パスで、区切りは `/` です。`.` はフォルダ自身で、規則はそのパスの下のすべてに効きます。`access` は `none`（読めず、書けない）、`read`（読めるが、書けない）、`write`（読み書きできる）のどれかです。
- `scratchDir`（省略可）: エージェントが作業ファイルと一時ファイルを置くフォルダで、ワークスペースフォルダからの相対パスで書きます。そのパスに `write` の規則を置いたのと同じになり、モデルにはそこに書くよう伝えます。ワークスペースフォルダ自身にはできず、`.git` や `.pi` の中に置くことも、それらを含むこともできません。実際にどこにあるかも確かめるので、junction や symlink でそこへ動かすことはできません。
- 次の時は、ファイル全体が無効です: YAML として読めない（同じ key を 2 回書いた、ファイルに文書が 2 つ以上ある、も読めない扱いです）、ファイルが空かコメントしか無い（YAML では中身が無いと読まれます）、最上位が key と値の組でない、この 3 つ以外の key がある（または規則に `path` と `access` 以外の key がある）、`version` が 1 でない、`access` が上の 3 つのどれでもない、パスが空か絶対パス、パスが `..`、`~`、`$`、`%`、バックスラッシュ、glob の文字（`* ? [ ] { }`）、制御文字（改行やタブ）、ドットと空白だけのセグメントを含む。YAML が数・`true`・`false`・`null`・`~` と読む `path` は文字列ではないので、これも無効です。そのようなパスは引用符で囲みます。YAML では空白に続く `#` からコメントになるので、引用符で囲まない `path` の ` #` から後ろは、エラーにならずに捨てられます。` #` を含むパスは引用符で囲みます。`|` や `>` のブロックは文章の最後に改行が付くので、その書き方のパスは無効です。`|-` や `>-` で書くか、パスを 1 行に書きます。最初の誤りがファイルの中の場所にある時は、警告にその行と列が出ます。無効なファイルがどうなるかは[変更の承認](#変更の承認)にあります。
- Windows では、パスは大文字小文字に関係なく一致します。
- Pi Studio は、編集中のファイルを検査しません。schema の登録を読む YAML 拡張（たとえば Red Hat の YAML 拡張）のために、`.pi/access-rules.yaml` の schema を登録するので、そのような拡張は、誤った値に入力中に印を付けられます。誤りに印が付くかは、拡張、その版、エディタ、ワークスペースしだいで、確かめたのは 1 つの場合だけです（[test-constraints.md](../../dev/test-constraints.md#the-red-hat-yaml-extension-200-applies-the-yamlvalidation-schema-to-piaccess-rulesyaml-in-a-one-folder-workspace)）。拡張が印を付けない時は、誤りは Pi Studio がファイルを読む時に見つかり、誤りがファイルの中の場所にある時は、警告にその行と列が出ます。scratch ディレクトリが実際にどこにあるかは、Pi Studio がファイルを読む時にだけ確かめます。

#### どの規則が効くか

- パスを含む規則のうち、最も長いものが決めます。同じパスの規則が複数あれば、最も厳しいものが勝ちます。どの規則も含まないパスは書けます。
- パスは書かれたとおりに判定します。綴りは揃えます（`.` と `..`、Windows では大文字小文字、末尾のドットと空白、`:stream` の接尾辞）が、junction・symlink・8.3 形式の短い名前（`CONFID~1`）は解きません。link を通るパスには、link のある場所の規則が効き、指す先の規則は効きません（[サンドボックスの保証範囲 — 対象外のもの](#サンドボックスの保証範囲--対象外のもの)を参照）。[Restricted access](security-browser-access.md#browser-access-restricted-access) は、link を通る読み取りを実際にある場所でも検査します（[セッションが読める範囲](security-browser-access.md#セッションが読める範囲)）。Windows では、どれかのフォルダに規則がある間、ドットと空白だけのセグメントを含むパスはアクセスできません。
- multi-root では、各フォルダの規則はそのフォルダにだけ効きます。複数のフォルダに含まれるパス（フォルダの中に別のフォルダがある時）は、最も厳しい結果を採ります。どのフォルダにも含まれないパスには、どの規則も効かず、上の許可パスがこれまでどおり決めます。
- `none` は、同じ git リポジトリの他の worktree（`git worktree add` で作ったもの）の同じ場所にも効くので、そこでも中身には届きません。`read` は引き継ぎません。別の worktree はそれ自身の状態を持つからです。パスがどの worktree にあるか、その worktree がどのリポジトリのものかを Pi Studio が判別できない時は、そのパスはアクセスできません。
- 各フォルダの `.pi/access-rules.yaml` は、規則ファイルの無いフォルダでも、エージェントにとって読むだけです。ファイルツールはそれを write も edit もできません。`bash`・`powershell` のコマンドにこれが効くのは、どれかのフォルダに規則がある間だけです。

#### 変更の承認

Pi Studio は、初めて見る規則ファイルを尋ねずに適用し、記録します。規則はエージェントにできることを狭めるだけだからです。その後の変更は、すべて利用者の承認を待ちます。

| 規則ファイル                       | 効くもの                   | 表示                                                                       |
| ---------------------------------- | -------------------------- | -------------------------------------------------------------------------- |
| 無い。承認済みのものも無い         | 規則なし                   | なし                                                                       |
| 正しく、初めて見る                 | ファイルの内容             | **Show rules** の付いた通知                                                |
| 承認済みの規則と同じ               | 承認済みの規則             | なし                                                                       |
| 承認の後に変わった・消えた・壊れた | 承認済みの規則             | **Review** と **Approve** の付いた警告（壊れたファイルは **Review** だけ） |
| 壊れていて、承認済みのものが無い   | フォルダ全体がアクセス不可 | **Open rules file** の付いた警告                                           |

![承認の後に `.pi/access-rules.yaml` が変わったときに出る VS Code の警告: 承認するまで、承認済みの規則が有効のまま。**Review** と **Approve** のボタンが付く](../images/security-access-rules-approve.png)

- 空白、コメント、引用符、key の順、規則の順だけの違いは変更にしません。
- **Review** は、承認済みの規則と今のファイルの差分を開き、続けて承認するかを尋ねます。**Approve** は新しいファイル（または削除）を記録します。規則は次のツール呼び出しから、開いているセッションとその子セッションにも効きます。壊れたファイルは承認できないので、先に直します。見せた後でファイルがまた変わっていれば、承認は断られ、新しい状態が示されます。
- **Pi: Review Access Rules**（コマンドパレット）は、ファイルを確かめて、承認を待つものを、何も待っていなければ効いている規則を示します。待っているものは、[checkpoint の diff](checkpoint.md#diff-が開く場所)と同じ規則で開く diff に示します。チャットのエディタの tab がアクティブな editor ならチャットの隣、そうでなければアクティブな editor group に開き、キーボードの focus は元の場所に残ります。
- 承認できるのは、VS Code 自身の通知とこのコマンドだけです。チャット、スラッシュコマンド、ブラウザのページ（[Browser Access: Power access](security-browser-access.md#browser-access-power-access)）からは承認できず、別プロセスの Web ホストは承認できません（[web-host.md](web-host.md)）。
- Pi Studio がファイルを確かめるのは、窓の最初のセッションが始まる時、`/reload` の時、セッションを作り直す時（trust の変更の後、`/reload` が変わった設定を拾った時）、**Pi: Review Access Rules** を実行した時です。ファイルは監視しないので、編集に気づくのはこれらの次の時点です。
- 警告は、同じ内容について 1 回だけ出ます。窓を開き直しても繰り返しません。フォルダが落ち着いた後で同じ変更が戻れば、もう一度出ます。
- 承認済みの規則は、VS Code の拡張用の global storage に、フォルダごとに 1 つ（フォルダの実体のパスで）記録し、エージェントのツールはそこに届きません。どの窓も同じ記録を読みます。
- Project Trust は関係しません。規則ファイルは untrusted な workspace でも読むので、untrusted な workspace で制限が外れることはありません。

#### エージェントが受けるもの

- **ファイルツール。** `read`・`grep`・`find`・`ls` には read、`write`・`edit` には write が要ります。パスを省略した `grep`・`find`・`ls` は、セッションの作業フォルダで判定します。足りない呼び出しはブロックされ、理由には当たった規則、規則ファイル、scratch ディレクトリが出ます: `[access rules] write needs write access to "C:/work/proj/src/a.ts", which is read-only: the rule ".": "read" in C:/work/proj/.pi/access-rules.yaml. Write work files and temporary files under the scratch directory: C:/work/proj/tmp.` [git worktree に結び付けたセッション](#git-worktree-に結び付けたセッション)では、結び付けが振り替えた後のパスで判定します。
- **検索の結果。** `grep` と `find` は、アクセス不可のパスの下の行を結果から除き、`[Access rules: 2 lines under no-access paths removed]` のような注記で終わります。`ls` は絞りません。`ls` が見せるのはフォルダの中の名前で、アクセス不可のフォルダの中の `ls` はブロックされます。
- **system prompt。** どれかのフォルダに規則がある間、sandbox は `[Workspace Sandbox — access rules]` の節を足します。並べるのは、アクセス不可と読むだけのパス、その中の書けるパス、scratch ディレクトリ（作業ファイルと一時ファイルをそこに置くようという指示つき）で、規則ファイルが読むだけであること、全体が読むだけのフォルダでは作業ツリー・index・HEAD を変える git が止まることも書きます。scratch ディレクトリそのものの中の git も止まるので、git の書き込みは scratch の下の git worktree で行い、git 以外の書き込みは `cd <scratch> && …` でよい、と伝えます。規則が無ければ prompt は変わりません。
- **シェルコマンド**は Shell Review が確かめます。[Shell Review のアクセス規則](security-shell-review.md#shell-review-のアクセス規則)を参照。
- **Git Checkpoint** は、規則が書き込みを許さない場所では、チェックポイントを取らず、復元もしません（[checkpoint.md](checkpoint.md#アクセス規則)）。

#### 規則が効かない時の警告

窓の最初のセッションが始まる時と、セッションを作り直す時に、Pi Studio は次のそれぞれについて 1 回警告します（成り立たなくなった後でまた成り立てば、もう一度）:

- どれかのフォルダに規則があるのに `pi.workspaceSandbox.enabled` が off で、どの規則も効かない。
- sandbox は on だが `pi.workspaceSandbox.shellReview` が off で、規則はファイルツールにだけ効き、シェルコマンドには効かない。
- 規則がフォルダ全体を読むだけにし、`scratchDir` が無いので、エージェントにはそこで作業ファイルを書く場所が無い。

設定の変更を拾わない `/reload` は、規則ファイルを確かめますが、これらの警告は出しません。

#### sandbox の外で動くコードを足させない

エージェントから守るのは規則ファイルだけで、`.pi/` の他の部分は守りません。エージェントが workspace に skill を作るなどの作業を止めないためです。そのため、フォルダの一部だけが読むだけの時は、エージェントは次のファイルを書けます。初めの 4 つは sandbox の外で動くコードを足せ、最後の 1 つは sandbox を off にできます（その時は [workspace の設定と守り](#workspace-の設定と守り)の警告が出ます）:

- `.pi/tools.yaml`、`.pi/extensions/`、`.pi/mcp.json`、`.pi/settings.json`、`.vscode/settings.json`

塞ぐには、規則にこれらの `read` を足します:

```yaml
version: 1
scratchDir: tmp
rules:
  - path: secrets
    access: none
  - path: .pi/tools.yaml
    access: read
  - path: .pi/extensions
    access: read
  - path: .pi/mcp.json
    access: read
  - path: .pi/settings.json
    access: read
  - path: .vscode/settings.json
    access: read
```

全体が読むだけのフォルダ（`"."` が `read`）では、これらはすでに含まれます。

### Shell Review（`pi.workspaceSandbox.shellReview`、デフォルト: 無効）

Workspace Sandbox のオプション機能です。on にすると、すべてのシェルコマンド（`bash` ツールと `powershell` ツールの両方）を、実行の前に検査します。この節は、on にして、聞かれたら答えるために要ることを説明します。各判定方式がどう判定するか、2 つに共通すること、レビューモデル、限界は、[Shell Review の詳細](security-shell-review.md)にあります。

- **何をするか。** _判定方式_（engine）がコマンドを 1 つずつ判定し、_判定結果_（verdict）を返します: `ok`・`irreversible`・`undetermined`。`ok` のコマンドは、聞かれずに実行されます。危ういコマンドは、確認ダイアログで尋ねます（[何を聞かれ、どう答えるか](#何を聞かれどう答えるか)）。断るとブロックされます。許可パスの外のパスは、確認なしでブロックされます。判定方式が答えられないときは、コマンドをブロックします（_fail closed_: 検査が決められないときは、許さない側に倒します）。
- **2 つの判定方式。** `pi.workspaceSandbox.shellReviewEngine` で選びます（[判定方式の選び方](#判定方式の選び方piworkspacesandboxshellreviewengineデフォルト-llm)）:
  - **LLM 判定**（`llm`、デフォルト）。軽量な chat モデルが、コマンドが触るパスと、その効果を元に戻せるかを判定します。[判定方式 `llm`: LLM 判定](security-shell-review.md#判定方式-llm-llm-判定)を参照してください
  - **decider**（`decider`）。自分で起動するサーバ上の decision model が、コマンドについての決まった一式の、はい/いいえで答える質問にスコアで答え、スコアが閾値以上だとコマンドにフラグが立ちます。[判定方式 `decider`: decision model](security-shell-review.md#判定方式-decider-decision-model)を参照してください
- **on にする。** Workspace Sandbox が on である必要があります。`pi.workspaceSandbox.shellReview` を `true` にし（Settings エディタ、グループ **Pi Coding Agent — Safety**）、`/reload` を実行します。または `Pi: Setup` で **Strict** を選びます（レビューモデルも尋ねます）。`llm` では、判定させるモデルを選びます: **Pi: Select Shell Review Model**、または `/settings` の **Shell review model** の行です。空のままだと、セッション自身のモデルが判定します（[レビュー用モデルの指定](security-shell-review.md#レビュー用モデルの指定)）。
- **off にする。** `pi.workspaceSandbox.shellReview` を `false` にして `/reload` します。すると Permission Gate が、危ないコマンドをまた尋ねます（[Permission Gate との関係](#permission-gate-との関係)）。
- **見えるもの。** 危ういコマンドでは確認ダイアログが出ます。または、理由に原因が書かれた、ブロックされたツールの結果が返ります（`Shell sandbox: …`）。専用のチャットを持たないセッション（subagent や fork した skill）では、同じ文面が、**Allow** ボタン 1 つのダイアログで、VS Code か、その作業を始めたブラウザのページに出ます。Restricted access では誰にも尋ねず、フラグが立ったコマンドはブロックされます。

どちらの判定方式でも、コマンドパーサーが `bash` コマンドを読み、決まった位置（リダイレクトの先、`cd`、`source`、`git -C`）のパスを、ファイルツールと同じ許可パスと[アクセス規則](#アクセス規則)で照合します。この照合に通らないコマンドは、確認なしでブロックされます。Windows では、`bash` コマンドのパスは、Git Bash が変換するのと同じ方法で、先に変換されます（[Windows での MSYS 変換と Unicode の空白](security-shell-review.md#windows-での-msys-変換と-unicode-の空白)）。

#### 判定方式の選び方（`pi.workspaceSandbox.shellReviewEngine`、デフォルト: `llm`）

|                             | `llm`（デフォルト）                                                                                                                                                                   | `decider`                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 判定するもの                | chat のモデル: `pi.workspaceSandbox.shellReviewProvider` と `shellReviewModel`、またはセッションのモデル（[レビュー用モデルの指定](security-shell-review.md#レビュー用モデルの指定)） | 自分で起動する decision サーバ上の decision model。`pi.decisionModels.roles` で Shell Review に結び付けます（[decider サーバとモデル](security-shell-review.md#decider-サーバとモデル)） |
| 答えるもの                  | コマンドが触るパスと、ok・irreversible・undetermined のいずれかの判定結果                                                                                                             | 決まった一式の質問それぞれへの 0〜1 のスコア。パスは名指ししません                                                                                                                       |
| `powershell` コマンドのパス | 許可パスとアクセス規則で照合します（モデルが報告するパス）                                                                                                                            | 照合しません。decider のパスの質問だけが見ます                                                                                                                                           |
| コマンドの送り先            | レビューモデルの provider                                                                                                                                                             | decision サーバ                                                                                                                                                                          |
| 1 コマンドあたりの時間      | 推奨モデルで 1 秒未満                                                                                                                                                                 | 数秒。同時に届いたコマンドはサーバのキューで待ちます                                                                                                                                     |
| 測定に使ったもの            | 複数の chat モデル（[推奨モデル](security-shell-review.md#推奨モデル)）                                                                                                               | Pplx Decider Flash v1.3 Q6_K だけ（[decider の既知の限界](security-shell-review.md#decider-の既知の限界)）                                                                               |

- **コマンドごとに読みます。** 変更は `/reload` なしで、次のコマンドから効きます。
- **ほかの値はブロックします。** `llm`・`decider` 以外の値（手で書いたもの）では、レビューするすべてのコマンドをブロックし、理由は `Shell sandbox: pi.workspaceSandbox.shellReviewEngine is "<value>", which names no engine — set it to "llm" or "decider"` です。
- **workspace でも設定できます。** この設定は machine 限定でも守りの設定でもないので、workspace の `.vscode/settings.json` で判定方式を選べ、ブラウザのページでも変えられます（[workspace の設定と守り](#workspace-の設定と守り)）。どちらに替えてもレビューは止まりません。decision model を結び付けていない環境で decider に替わると、すべてのシェルコマンドがブロックされます。LLM 判定に替わると、自分のレビューモデルの設定（`pi.workspaceSandbox.shellReviewProvider` と `shellReviewModel`）を使います。この 2 つも machine 限定の守りの設定なので、workspace もブラウザのページも、レビューモデルを別のモデルに向けることはできません。各判定方式が緩まないために頼る設定は、machine 限定の守りの設定です: decider では閾値と `pi.decisionModels.servers`・`roles`、LLM 判定ではレビューモデルの 2 つの設定です。

#### shell command prefix は command と一緒にレビューされます

`bash` tool は、すべてのコマンドの先頭に `shellCommandPrefix`（[設定パネル](#設定パネルsettings)）を付けます。そのため、レビューは shell が実際に実行する文字列、つまり prefix、改行、コマンドの順に並べたものを判定します（[git worktree に結び付けたセッション](#git-worktree-に結び付けたセッション)では、worktree へ移る行が prefix とコマンドの間に入ります）。`powershell` のコマンドは prefix を使わない tool なので、prefix なしでレビューします。prefix は、そのセッションの `bash` tool が持っているもので、セッションを始めたとき、または `/reload` で最後に読み直したときの値です。settings が読めないときは、prefix なしでレビューします。どちらの判定方式でも同じです。次の 3 点が結果として起こります。

- **prefix の中の path も、コマンドの中の path と同じに照合されます。** pi 自身の docs は、shell の alias 用の prefix として、`shopt -s expand_aliases` に続けて `source ~/.bash_aliases` を勧めています。`~/.bash_aliases` は許可フォルダの外にあり、`source` の対象はコマンドパーサーがどちらの判定方式でも必ず照合する位置なので、path 検査はそのコマンドをブロックし、したがってすべての `bash` コマンドをブロックします。パス違反は確認なしでブロックされます。このような prefix を使い続けるには、そのファイルを `pi.workspaceSandbox.allowedPaths` に加えます。そうするとファイルツールもそのファイルを読み書きでき、shell は bash コマンドのたびにそのファイルを読み込むので、prefix 自体と同じ種類の露出になります。
- **同梱ツールの免除は当たりません**（[同梱ツール](security-shell-review.md#同梱ツール)）。その節を参照してください。
- **ブロックの理由と確認ダイアログに prefix が出ます。** prefix の後にコマンドが続き、複数行になります。

#### Permission Gate との関係

Shell Review を有効にすると、どちらの判定方式でも、後述の [Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効)（`pi.permissionGate.enabled`）の危険コマンド検出は自動的に無効になります。両者は同じ関心事（bash コマンドの危険性判定）を扱うため、常にどちらか一方だけが動きます。Shell Review が無効なとき（デフォルト）は Permission Gate が従来どおり動作します。

### システムプロンプトに入る allowed roots

Workspace Sandbox が有効な間、sandbox は上記の許可パスを、ワークスペースのモードに応じた文言とともに system prompt でモデルに見せます。モデルは、失敗して初めて読み書きできる範囲を知る必要がなくなります。

機械そのものの事実（bash のパス方言、現在時刻）は sandbox の機能ではありません。Pi Studio は、sandbox の on / off に関係なくすべてのセッションにそれらを渡し、置き換えたり止めたりもできます。[env-preamble.md](env-preamble.md) を参照してください。モデルが触れたファイルの改行コードを保つ機能も sandbox の機能ではなく、そのブロックで止めることもできません。[触れたファイルの改行](defaults-and-tools.md#触れたファイルの改行)を参照してください。

### サンドボックスの保証範囲 — 対象外のもの

Workspace Sandbox が介入するのは**ファイルツール**と、Shell Review 有効時の `bash`・`powershell` のみです。OS に到達する全経路の境界ではありません。特に次は sandbox の**対象外**です:

- **ユーザ定義ツール**（`tools.yaml`）— 任意のシェルコマンドを spawn します。[custom-tools.md](custom-tools.md) 参照
- **プロセスを直接 spawn する拡張**（例: skill-fork のシェル展開、llm-wiki の exec bridge、`pi.mcp.enabled` 有効時の `mcp.json` の MCP サーバ）

sandbox は LLM のファイルツールに対するガードであり、汎用の実行ジェイルではありません。

[アクセス規則](#アクセス規則)には、ほかに次の限界があります:

- **link と 8.3 形式の短い名前は解きません。** パスは書かれたとおりに判定するので、規則の無い場所（や scratch ディレクトリ）に、アクセス不可や読むだけの場所を指す junction や symlink があれば、エージェントはそこを通って読め、書けます。`CONFID~1` のような 8.3 形式の短い名前も同じです。link はシェルコマンドで作れます（`ln -s`、`mklink /J`、`New-Item -ItemType Junction`）。そのコマンドが制限パスを名前で書き、レビューモデルかパーサーがそれを報告すれば、そのパスは確かめられます: アクセス不可のパスならコマンドは止まり、読むだけのパスなら、レビューモデルが書き込みと数えた時だけ止まります。decider では、こうして確かめるのは `bash` コマンドでパーサーが読む位置のパスだけで、読むだけのパスは、その位置が書き込みを要る時に止まります。それ以外の位置と `powershell` のコマンドでは、decider のアクセス規則の質問だけが見ます。逆に、規則のある場所の中の link にはその規則が効くので、読むだけのフォルダの中の link を使ってその外へ書くことはできません。規則ファイルも link を通して書けますが、変更はやはり承認を待ちます。[Restricted access](security-browser-access.md#browser-access-restricted-access) では、link を通る読み取りは実際にある場所でも検査されます（[セッションが読める範囲](security-browser-access.md#セッションが読める範囲)）。
- **hard link は解きません。** 読むだけのファイルへの hard link を scratch ディレクトリに作ると、そこから書けます。
- **git。** `--git-dir=`・`--work-tree=`・`GIT_DIR`・`GIT_WORK_TREE` で別の checkout を指す git（例: scratch の worktree から読むだけのフォルダを指す）は、それが走るフォルダで判定し、残りは判定方式（レビューモデル、または decider のアクセス規則の質問）に任せます。`-o` の無い `git format-patch`、作る先のフォルダを書かない `git clone`、`git init` は、読むだけのフォルダでも、それが走るフォルダに書きます。一覧にある subcommand でも option で checkout を変えるもの（`branch -m`、`update-ref HEAD`、`config core.worktree`）は通ります。リポジトリの共有の object と ref は守りません: `git branch -D` と `git update-ref` は通り、git の object からアクセス不可のファイルを出す操作（`git show HEAD:<path>`）を止めるのは判定方式だけです: レビューモデルのダイアログか、decider のアクセス不可の質問です。`command git`・`env git`・`xargs git` と alias を通した git は、git と分かりません。
- **Git Checkpoint が見るのは作業フォルダだけです。** そのフォルダが書ければ、チェックポイントはアクセス不可の中身も含めて作業ツリー全体を持ち、復元（利用者の操作）は読むだけのパスも書き戻します（[checkpoint.md](checkpoint.md#アクセス規則)）。
- **Pi Studio 自身が読み書きするもの。** 規則が判定するのはエージェントのツール呼び出しです。Pi Studio が自分で読むファイル（`.pi/rules/`、`AGENTS.md`、taskflow のファイル）、`@` で添付したファイル、`/bash` や `!` で実行するコマンドは判定しません。
- **pi CLI は規則ファイルを読みません**（[cli-differences.md](cli-differences.md#アクセス規則)）。
- **シェルコマンドの判定は一部が判定方式の判断です。** [Shell Review のアクセス規則](security-shell-review.md#shell-review-のアクセス規則)のとおりで、Shell Review が on の時だけ効きます。

## ユーザ定義ツール（`pi.userDefinedTools.enabled`、デフォルト: 無効）

`tools.yaml` の各エントリは、書いたシェルコマンドを実行します。自分の agent フォルダーの `tools.yaml`（`~/.pi/agent/tools.yaml`）は、確認なしで常に読み込まれます。プロジェクトの `tools.yaml`（`<workspace>/.pi/tools.yaml`）は **Project Trust**（上記）に従い、信頼した workspace でだけ読み込まれます。信頼していない workspace では無視され、agent フォルダーのものが使われます。これらのツールは workspace sandbox の外で動くので、信頼するのは自分で管理するリポジトリだけにしてください。[custom-tools.md](custom-tools.md) を参照。

## MCP サーバ（`pi.mcp.enabled`、デフォルト: 無効）

MCP を有効にすると、Pi Studio は `mcp.json` のサーバを起動します（[mcp.md](mcp.md)）。ユーザグローバルの `~/.pi/agent/mcp.json` は常に読み、プロジェクトの `<workspace>/.pi/mcp.json` は信頼済み workspace でのみ読みます（上記の **Project Trust**）。サーバのコマンドは確認なしで起動され、workspace sandbox の対象外で動きます。

- **Pi Studio がプログラムとして起動するサーバ（stdio サーバ）の環境変数**: Pi Studio は短い変数の一覧とサーバに設定した `env` だけを渡し、Pi Studio 自身の環境変数をすべては渡しません（pi CLI はすべて渡します）。厳密な許可リストではありません: Windows では OS が、起動するすべてのプログラムに、ドメインや Windows フォルダに関する数個の変数を加えます。防御境界でもありません: サーバはあなたのユーザで動き、`~/.pi/agent/auth.json` を含むあなたの file を読めます。境界は、どのサーバを設定し、どの workspace を信頼するかです。
- **`!cmd` の値はコマンドを実行する**: `env` や `headers` の値が `!` で始まると、サーバに接続するたびに実行され、その出力に置き換わります。Windows では、設定済みの shell を起動できないとき既定の shell（cmd.exe）で実行します。`.pi/mcp.json` を読んでいない workspace は信頼しないでください。
- **credential**: OAuth のトークンは `~/.pi/agent/mcp-auth.json` に保存され、pi CLI と共有します。どちらでサインイン・サインアウトしても両方に効きます。
- **OAuth のサインインはブラウザを開く**: OAuth が要る HTTP サーバでは、Pi Studio はサーバの metadata が示す認可 URL を開きます。開くのは `http` と `https` の URL だけで、それ以外の scheme（たとえば `file:` や `vscode:`）は、警告を出して何も開きません。認可 URL は通知にも表示されるので、ブラウザを使わずにサインインを続けられます。
- **出力**: MCP tool がモデルに返す text と、MCP tool を呼ぶ別の tool が受け取るデータからは、端末の制御列（色の指定など）と制御文字を除きます。それでもサーバの出力は信頼できない内容で、モデルへの指示を含みえます。
- **子セッション**: `pi.mcp.enableInChildSessions` が on のとき、tool を宣言しない子は MCP の tool を受け取ります。既定（`pi.childSession.mcp.declaredChildren` = `exclude`）では、`tools:` / `allowed-tools:` / 空でない `disallowedTools:` を宣言した子に MCP を渡さないので、宣言した tool の一覧がその子の境界のままです。`include` はこの境界を緩めます: `tools:` を使える tool の一覧として使う agent や skill でも、一覧の外の MCP の direct tool を受け取りえます。この設定は machine-only で、workspace の設定では変えられません。
- **有効にできる人**: `pi.mcp.enabled` にはスコープの制限が無いので、workspace の `.vscode/settings.json` で MCP を on にでき、global の `~/.pi/agent/settings.json` に書いた `-builtin:mcp` の entry があっても on になります。同じ性質を持つ [Codemode](#codemodepicodemodeenabledデフォルト-無効) も参照してください。あなたの設定が off のまま workspace が on にしたときは、Pi Studio が警告します（[workspace の設定と守り](#workspace-の設定と守り)）。

## Codemode（`pi.codemode.enabled`、デフォルト: 無効）

codemode が on で有効なとき、モデルは tool を呼ぶ JavaScript の script を書けます（[codemode.md](codemode.md)）。script は、ファイルシステム・ネットワーク・Node.js の機能・タイマーの無い閉じた環境（sandbox）で動くので、sandbox の外に対して行うことは、すべて tool call か `models` global を通ります。

- **入れ子の call も guard を通る**: script が行う tool call は、ガードにとって通常の tool call です。on になっている guard は、モデルが同じ call をした場合と同じように判定します。Permission Gate・Protected Paths・Workspace Sandbox（Shell Review を含む）は on にしたとき、Shell Guard は Windows で常に有効です。確認ダイアログも通常どおり出て、guard が block した call は guard の理由つきで script の中で失敗します。モデルに直接は渡されていない tool（`exposure` が `codemode` や `deferred` の MCP tool）も script は呼べます。その call も同じ guard を通り、MCP の出力の除去も掛かります。常時 on の [Tool Loop Guard](chat.md#tool-loop-guard) もこれらの call を見ますが、反応するのは存在しない tool 名の呼び出しが繰り返されたときだけなので、失敗した script や、存在する tool のエラーでは作動しません。
- **`models` の呼び出しは tool call ではない**: `models` global は on で（Pi Studio にこれを切る設定は無い）、script は model のカタログを一覧し、チャットの model の provider に限らず、credential のあるすべての provider の classifier と画像の model を実行できます。これらは model provider へのリクエストで tool call ではないため、上の guard はどれもこれを見ません。`codemode` のカードの下にライブの行は出ませんが、script が終わると、カードの結果に model と cost つきで並びます。script は model を provider と id だけで指名し、endpoint や header は渡せないので、credential を別の場所へ送ることはできません。これらの呼び出しの cost はセッションの cost に加算され、画像の生成は数分かかり課金されることがあります。
- **子セッションには codemode を渡さない**ので、子の宣言した `tools:` の一覧を迂回する手段として script は使えません。
- **有効にできる人**: `pi.codemode.enabled` と `pi.mcp.enabled` には、machine スコープの設定（たとえば `pi.childSession.mcp.declaredChildren`）と違ってスコープの制限が無く、workspace の `.vscode/settings.json` で設定できます。Pi Studio の中では VS Code の設定が settings.json を上書きするので、どちらかを on にした workspace は、global の `~/.pi/agent/settings.json` に書いた `-builtin:codemode`・`-builtin:mcp`・`!builtin:*` の除外も取り消します。pi CLI はそれらの entry に今までどおり従います。あなたの設定が off のまま workspace がどちらかを on にしたときは、Pi Studio が警告します（[workspace の設定と守り](#workspace-の設定と守り)）。

## workspace の設定と守り

開いたリポジトリは `.vscode/settings.json` を持つことがあり、通常の VS Code 設定では、その値があなたの user 設定を上書きします。守りの設定では、これが 2 通りの意味を持ちます。

- **machine スコープの設定。** `pi.projectTrust.requireExplicitTrust`・`pi.shellGuard.nonGitBash`・`pi.workspaceSandbox.allowedPaths`・`pi.workspaceSandbox.shellReviewDeciderThreshold`・`pi.decisionModels.servers`・`pi.decisionModels.roles`・`pi.workspaceSandbox.shellReviewProvider`・`pi.workspaceSandbox.shellReviewModel`・`pi.oauth.callbackHost` は machine スコープなので、workspace の `.vscode/settings.json` では変更できません。user 設定（Remote ではリモート側の user 設定）で設定してください。workspace が Project Trust を外す、Shell Guard を緩める、自分の sandbox を広げる、何もフラグが立たなくなるまで decider の閾値を上げる、コマンドを別の decision サーバやモデルに送らせる、自分のシェルコマンドを判定するモデルを選ぶ、OAuth の callback サーバを LAN に開く、のいずれにも正当な理由はないので、workspace が正当にできることは失われません。sandbox に入れたいパスは user 設定に書くか、そのフォルダーを workspace に加えてください。レビューモデルや `pi.oauth.callbackHost` の値を workspace の `.vscode/settings.json` に書いていた場合、その値はもう効きません（machine スコープの設定について、VS Code は workspace の値を無視します）。user 設定へ移してください。
- **workspace が設定してよい設定。** `pi.workspaceSandbox.enabled`・`pi.workspaceSandbox.shellReview`・`pi.permissionGate.enabled`・`pi.protectedPaths.enabled`・`pi.mcp.enabled`・`pi.mcp.enableInChildSessions`・`pi.codemode.enabled` は通常のスコープのままです。リポジトリがこれらを配ることには正当な用途があるためです（たとえば貢献者向けの `pi.workspaceSandbox.enabled: true`）。workspace の値があなたの値に逆らうとき（あなたが on にした守りを off にする、あなたが off のまま MCP や codemode を on にする）、Pi Studio は、ウィンドウの起動時と `/reload` の後に、該当する設定の名前を挙げた警告を **Open workspace settings** の操作つきで出します。警告は、該当する設定の組が変わったときだけもう一度出ます。何も止めません。workspace の値は、workspace の設定から取り除くまで効きます。

![workspace の設定が自分の設定を上書きしていることを知らせる VS Code の警告: `pi.workspaceSandbox.enabled` はここでは off（自分の設定は on）。**Open workspace settings** のボタンが付く](../images/security-workspace-guard-warning.png)

この 16 個の設定は、設定パネルがブラウザのページに変えさせない設定にも入ります。ほかには Browser Access の設定があります（[Browser Access: Power access](security-browser-access.md#browser-access-power-access)）。`pi.workspaceSandbox.shellReviewEngine` はこれに入りません: workspace は警告なしに判定方式を選べます（[判定方式の選び方](#判定方式の選び方piworkspacesandboxshellreviewengineデフォルト-llm)）。

## パッケージ（`Pi: Install Package` などのパッケージコマンド）

pi のパッケージは、あなたが動かすと決めたコードです。その拡張は Pi Studio と同じ権限で Pi Studio に読み込まれ、npm や git のインストールでは、パッケージとその依存の install script も走ります。上のガード（Workspace Sandbox・Permission Gate・Protected Paths）は、モデルが行う tool call を審査するもので、拡張自身のコードの動作は制限しません。

- **インストール・削除・更新のたびに、先に確認を取ります。** VS Code 標準の modal に、パッケージの名前、ソース、スコープが出ます（[packages.md](packages.md)）。modal を閉じると、何もインストールされず、プロセスも起動しません。
- **Install without running scripts** は、そのインストール 1 回だけ npm の `--ignore-scripts` を付けます。インストール中に、パッケージとその依存の install script が走るのを防ぎます。パッケージを安全にするものではありません。読み込まれたあとは、その拡張が動きます。コードを先に読むつもりのパッケージに使ってください。
- **ソースは、何かを起動する前に検査します。** 受け付けるのは `npm:`・`git:`・`https://`・ローカルフォルダの形だけで、空白、`cmd.exe` のメタ文字（`&`、`|`、`<`、`>`、`^`、`"`、`%`）、`..` の segment、URL 中の認証情報、先頭の `-` を含むものは拒否します。プライベートレジストリの認証情報は npm の設定に残ります。Pi Studio は認証情報を尋ねず、保存もしません。
- **一覧にあって入っていないパッケージは、読み込み時（起動・リロード）に確認なしでインストールされます**（`PI_OFFLINE` が設定されている場合を除く）。これは `settings.json` にあるパッケージ全般に対する pi の挙動で、ファイルを編集して加えた場合や、`~/.pi/agent/settings.json` に書き込めるツールが加えた場合も同じです。Protected Paths は、on にすると agent の `write` と `edit` の tool からこのファイルを守りますが、既定では off で、このファイルを書く `bash` コマンドや pi CLI は見ません。Workspace Sandbox は `~/.pi/agent/` を許可します。
- **プロジェクトのパッケージには、信頼したワークスペースが要ります。** プロジェクトのスコープを出すのは、[Project Trust](#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)がそのワークスペースを信頼しているときだけです。信頼していないと、pi がプロジェクトのパッケージ置き場を拒否するためです。プロジェクトのパッケージはワークスペースの `.pi/settings.json` に書かれ、そのファイルが共有される（たとえばコミットされる）と、ワークスペースを信頼した人全員に対して、pi が確認なしでそのパッケージをインストールして読み込みます。インストールの modal はそのことを書きます。
- **パッケージは pi CLI と共有されます。** どちらも `~/.pi/agent/settings.json` を読み、`~/.pi/agent/` の下にインストールします。

## `/bash` で打つ command

`/bash <command>` と `/bash! <command>`（[chat.md](chat.md#shell-コマンドを実行する) を参照。入力欄では `! <command>` / `!! <command>` も同じもの）は**あなた**が打ったものを実行するので、tool call ではなく、agent の tool を見張る guard には見えません。**Workspace Sandbox**・**Protected Paths**・**Shell Review**・auto-checkpoint は掛かりません。掛かる確認は 2 つです。

- **Shell Guard**: Windows で、解決した shell が MSYS 系の bash でないとき、既定の `block` では command を実行しません（`warn` なら警告だけ）。agent の `bash` tool と同じ文言です。
- **Permission Gate**: `pi.permissionGate.enabled` が on のとき、危険な pattern（`rm -rf`・`sudo`・`chmod 777`）に当たる command は、先に gate と同じ文言で確認します。gate は、実行のときと同じように `shellCommandPrefix` を前に付けた command を判定します。そのため、pattern に当たる prefix があると `/bash` のたびに確認が出て、ダイアログにも prefix が出ます。prefix は、その時点のセッションの設定から読みます。gate が off なら、pi CLI の `!` と同じく、聞かずに実行します。

インストールした拡張は `/bash` のコマンドを引き取って自分で実行できます。その拡張が失敗したら、何も実行しません。`/bash` の出力はモデルが読む会話の一部になるので、`cat` したファイルはモデルに送られます。出力を context に入れたくないときは `/bash!` を使います。`shellCommandPrefix` は `bash` tool と同じく command の前に付きます。

## 設定パネル（`/settings`）

設定パネル（[settings.md](settings.md)）は pi の `settings.json` を編集するので、ファイルを手で編集するのに並ぶ、pi が実行するものを変えるもう 1 つの手段です。

- **書き込み先**: global の `~/.pi/agent/settings.json` だけです（pi CLI も読むファイル）。CLI が使うのと同じファイルのロックを使うので、両者が同時に書くことはありません。workspace の `.pi/settings.json` には書きません。信頼した workspace 自身の `.pi/settings.json` が値を上書きすることはあり（パネルはその行に印を付けます）、信頼していない workspace の project のファイルは読まれません（上の **Project Trust**）。
- **VS Code settings のセクション**（パネルの最後のセクション、[settings.md](settings.md#vs-code-settings)）は、VS Code の `pi.*` 設定を書き、書き先は VS Code の user 設定だけです。workspace の `.vscode/settings.json` や workspace フォルダーの設定には書きません。workspace の値があなたの値を上書きすることはあり（行にその旨が出ます）、machine-only の設定と、すべてのプロファイルで共有される設定は上書きされません。VS Code では、experimental でも一覧でもないすべての設定を、守りの設定も含めて編集できます（リモートのウィンドウでは、machine-only の設定も読み取り専用です）。ブラウザのページも、守りの 16 個の設定を除いて編集できます（[Browser Access: Power access](security-browser-access.md#browser-access-power-access)）。
- **`shellCommandPrefix`** は、`bash` tool が実行する各 command の先頭に付ける prefix です（`powershell` tool は使いません）。ここに書いたものは、すべての bash command の一部として実行されます。[Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効) と [Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)（shell command に対する Workspace Sandbox の path 検査を含みます）は、agent が書いた command に prefix を合わせて判定します。見るのは shell が実際に実行する文字列で、prefix、改行、command の順に並んだものです。agent の `bash` tool については、使う prefix はその tool が持っているものです。セッションを始めたとき、または `/reload` で最後に読み直したときの値なので、あとで行った編集は、次の `/reload` で tool とガードに一緒に届きます。その `/reload` の後に始まる subagent・skill-fork の子も新しい prefix を使い、実行中の子は始めたときの prefix のままです。どのタブの `/reload` でも、ほかの開いているタブの subagent の子は新しい prefix になりますが、そのタブ自身の `bash` tool は、そのタブで reload するまで前の prefix のままです。あなたが `/bash` で打つ command は、その時点のセッションの設定にある prefix で判定・実行するので、設定パネルで行った編集が次の `/reload` より前に届くことがあります。Permission Gate の pattern に当たる prefix や、許可フォルダの外の path を含む prefix は、そのためすべての bash command に影響します。どう影響するかは、この 2 つの節に書いてあります。この prefix は `settings.json` にしか無い設定で、Pi Studio には対応する VS Code の設定が無く、編集はパネルで行います。
- **`shellCommandPrefix` をほかに変えられる者**: global の `settings.json` を書き込める者は誰でも変えられます。信頼した workspace では、セッションの作業ディレクトリの `.pi/settings.json` も同じで、その値が global の値を上書きします。agent 自身の `write` と `edit` の tool は、この 2 つのファイルを書けます（Workspace Sandbox は `~/.pi/agent/` と workspace を許可しています）。[Protected Paths](#protected-pathspiprotectedpathsenabledデフォルト-無効) を on にすると、この 2 つの tool は止まります。ファイルを書く `bash` command（リダイレクトや pi CLI の呼び出し）は対象外で、ほかの command と同じように、ガードが中身から見つけられる範囲だけで判定されます。prefix は、信頼できる command だけを設定してください。
- **`images.blockImages`** は `settings.json` にしか無い設定です。on にすると、チャットの文脈として model に送る user のメッセージと tool result から、画像ブロックを外します。codemode の script などが行う画像 model への要求は対象外です。pi は旧 install/update 報告を送らなくなりました。旧 `enableInstallTelemetry` 設定と `PI_TELEMETRY` は attribution を制御せず、既存値の移行も行いません。Pi Studio に代わりのスイッチはありません。provider へのリクエストには Pi 既定の metadata が残ることがあります。provider または接続先に応じて、OpenRouter には `HTTP-Referer: https://pi.dev`・`X-OpenRouter-Title: pi`・`X-OpenRouter-Categories: cli-agent`、NVIDIA NIM には `X-BILLING-INVOKE-ORIGIN: Pi`、OpenCode には `x-opencode-client: pi` が付きます。OpenCode では、リクエストに session または routing ID がある場合、その ID を値とする `x-opencode-session` も付きます。要約には保存された chat ID ではなく新しい routing ID が使われることがあります。Pi 既定の `User-Agent` は client と version を示し、Node host では platform・Node の version・architecture も含みます。これらは既定値であり、すべての provider での送信を保証するものではありません。設定された request header が上書きすることもあります。
- **パネルでの編集は、agent の操作ではなく自分の設定の変更**です。そのため、以下のガード（Permission Gate・Protected Paths・Workspace Sandbox）は通りません。

## Permission Gate（`pi.permissionGate.enabled`、デフォルト: 無効）

`rm -rf`、`sudo`、`chmod 777` 等のパターンにマッチする危険なシェルコマンド（`bash` ツールと `powershell` ツールの両方）の実行前にユーザー確認を求めます。再帰的 `rm` はフラグの綴りに関わらず検出します（`-rf`、`-fr`、`-f -r`、`--recursive`、末尾の `-r`）。また任意のパイプライン／コマンド区切りのセグメント内も対象です。これは書かれたコマンドの文字列だけを見る大まかな判定であり、変数・`eval`・スクリプトの中までは追えず、引数の中の `rm` に似た語でも確認を求める場合があります（安全な側に倒れます）。見ていないタブのコマンドのときは、そのタブに切り替えるまで質問が待ちます。タブには印が付き、タブ名を示す通知が出ます（[chat.md](chat.md#見ていないタブからの質問)）。

**見えるもの。** コマンドが当たると、チャットに `[<タブ名>] Dangerous command detected` という題のカードが出て、コマンドが表示されます。**Yes** で実行し、**No** でブロックします。ブロックしたとき、エージェントには理由 `Blocked by user` が返ります（[何を聞かれ、どう答えるか](#何を聞かれどう答えるか)）。ガードが off のときは何も尋ねません。

![Permission Gate が `rm -rf tmp` に対して出すカード: タブ名に続くタイトル **Dangerous command detected**、コマンド、**Yes** と **No** のボタン](../images/security-permission-gate-dialog.png)

上記のパターンは両ツールで動きます（`rm` は `Remove-Item` の別名なので `rm -rf` は PowerShell でも正当な行であり、Windows 11 は実体の `sudo` を持ちます）。`powershell` コマンドにはさらに PowerShell 形の signal が追加で当たります。これらは `bash` には**適用されません**。

- **エイリアスを問わない再帰削除** — `Remove-Item`・`ri`・`rm`・`del`・`erase`・`rd`・`rmdir` に対し、`-Recurse` またはその一意な省略形（`-r` 〜 `-Recurs`）が同一 statement 内のどこかにある場合。`-Recurse:$true` は対象ですが、**`-Recurse:$false` は意図的に対象外**です。明示的に非再帰と書いたコマンドに確認を出しても、ダイアログを読まず押す習慣が付くだけだからです。
- **`Start-Process ... -Verb RunAs`**（特権昇格）と **`Set-ExecutionPolicy ... Bypass|Unrestricted`** — それぞれ `sudo`・`chmod 777` に対応するカテゴリです。
- **`-EncodedCommand`／`-enc`／`-ec`** と **`Invoke-Expression`／`iex`** — 読めない中身のコマンドは人に見せるべき典型例です。（`-EncodedCommand` の最短省略形である `-e` は、無関係な単一文字引数と衝突しすぎるため対象にしていません。）

**`-Force` は意図的に危険 signal に含めていません。** PowerShell の cmdlet では確認プロンプトの抑止と読み取り専用／隠しアイテムの許可を意味し、bash の `-f` とは異なるもので、可逆かどうかについて何も語らないためです。

**`shellCommandPrefix` は command と合わせて判定されます。** `bash` のコマンドでは、上のパターンを shell が実行する文字列に当てます。`settings.json` の `shellCommandPrefix`（[設定パネル](#設定パネルsettings)）、改行、コマンドの順です。そのため、prefix 自体がパターンに当たる場合（たとえば prefix が `sudo -v`）は、無害なコマンドにも確認が出ます。ダイアログには prefix とコマンドが並び、拒否するとコマンドはブロックされます。`powershell` のコマンドは、prefix を使わない tool なので、コマンドだけを判定します。prefix は、そのセッションの `bash` tool が持っているもので、セッションを始めたとき、または `/reload` で最後に読み直したときの値です。settings が読めないときは、prefix なしで判定します。

**前述の [Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)（`pi.workspaceSandbox.shellReview`）を有効にすると、この機能は自動的に無効になります。** 両者は同じ関心事を扱うため、常にどちらか一方だけが動きます。パターンマッチは「対象を列挙する」方式のため `git reset --hard` や `git push --force` のような破壊的操作を捉えられない一方、`rm -rf node_modules` のような復元可能な操作には確認を求めてしまいます。Shell Review はこれをコマンドの意味に基づく判定に置き換えるものです。

なお Shell Review が動作するには Workspace Sandbox 自体も有効である必要があります（Shell Review はそのサブ機能です）。Workspace Sandbox を無効にしている場合は Shell Review も動かないため、この Permission Gate が引き続き唯一の bash ゲートとして動作します。

## Protected Paths（`pi.protectedPaths.enabled`、デフォルト: 無効）

機密パス（`.env`、`.git/`、`node_modules/`）への write/edit 操作をハードブロックします。判定は大文字小文字を区別せず（`.ENV` や `.GIT\` もブロック）、パスのセグメント単位で照合します。そのため実際の `.env` 秘匿バリアント（`.env.local`、`.env.production`）はブロックする一方、テンプレートファイル（`.env.example`、`.env.sample`）や無関係な名前（`config.environment.ts`）はブロックしません。

**見えるもの。** 何も尋ねません。エージェントの `write` や `edit` の呼び出しが失敗し、エージェントには理由 `Path "<path>" is protected` が返ります。そのような書き込みを許すには、設定を off にします。変更は `/reload` の後に効きます。

判定の対象は、書かれたとおりのパスと、write/edit ツールが開きうる名前です（`file://` の URL は復号され、`~` は展開されます。`edit` は、書かれたとおりのファイルが無いときに試す綴り、たとえば Unicode の空白を通常の空白にした形も対象です）。どれか 1 つでも保護対象なら書き込みはブロックされます。先頭の `@` は名前の一部なので、`@.env` は `.env` とは別のファイルで、ブロックされません。Windows では、名前の各部分の末尾の空白とドットを落として照合するので、`.git` の後ろに no-break space が付いた名前の `edit` はブロックされます。`edit` が試す綴りの 1 つに `.git `（no-break space を通常の空白にした形）があり、照合はそれを `.git` と読むためです。これは必要以上に厳しい判定です。確かめた環境（Node v24.22.1・Windows）では、実物の `edit` はファイルが無いと報告し、`.git` を開きませんでした。ほかのシステムやほかのファイル API でこの名前が `.git` に届くかは、観測していません。同じ名前の `write` は別のファイルを作るので、ブロックされません。シンボリックリンクは解決しません。保護対象のディレクトリを指すリンクは検出されません。

pi の settings ファイルも 2 つ、名前ではなくパス全体の一致で保護します。global の `~/.pi/agent/settings.json` と、セッションの作業ディレクトリ（複数のフォルダを開いているときは primary ルート）の `.pi/settings.json` です。pi はこの 2 つをセッションの設定にマージするので、書き込みによって、すべての `bash` コマンドの前に実行される `shellCommandPrefix`（[設定パネル](#設定パネルsettings)）や、次の起動か再読み込みで読み込まれるパッケージを足せてしまいます。`.vscode/settings.json`、サブフォルダの `settings.json`、ほかの `.pi/settings.json`、`~/.pi/agent/` のほかのファイルはブロックしません。この 2 つのファイルも、上と同じ形で照合します。Windows では、同じファイルを開く綴り（大文字小文字の違い、末尾のドットや空白、`:stream` の接尾辞）もブロックします。リンク（[リンクと hard link](glossary.md#リンクと-hard-link)を見てください）と、`CONFID~1` のような古い形式の短い名前は解決しません。対象は `write` と `edit` の tool だけです。ファイルを書く `bash` コマンド、pi CLI、設定パネルは対象外で、このガードは既定で off です。on の間は、agent に pi の settings ファイルを更新させる使い方もブロックされます。編集はパネルか手で行ってください。

## git worktree に結び付けたセッション

[git worktree に結び付けた](sessions.md#セッションを-git-worktree-に結び付ける)セッションでは、tool の呼び出しを振り替えます。worktree で作業するエージェントが、主 checkout や同じリポジトリの別の worktree へ書き込むのを防ぐためです。設定はありません。振り替えと停止は、結び付けたセッションでだけ行います。ほかのセッションでも働くものが 2 つあります。main のセッションは、結び付けていてもいなくても、失敗した `bind_worktree` の後の呼び出しを止めます（下の「止めるもの」を参照）。また、どのセッションも、結び付けの有無によらず、子セッションも含めて、成功した `git worktree add` の結果に 1 行を足し、作った worktree でセッションを始めさせないようモデルに伝えます（[セッションを git worktree に結び付ける](sessions.md#セッションを-git-worktree-に結び付ける)）。呼び出しに書かれたものを振り替える仕組みで、境界ではありません。[振り替えが見ないもの](#振り替えが見ないもの)を参照してください。

振り替えるもの:

- **file tool**（`read`・`write`・`edit`・`grep`・`find`・`ls`）。相対パスは結び付け先から解き、パスを渡さない `grep`・`find`・`ls` は結び付け先を使います。同じリポジトリの別の checkout（主 checkout や別の worktree）の中の絶対パスは、結び付け先の同じ位置になります。読み取りも同じです。別のリポジトリ（checkout の中に入れ子になったリポジトリも）、どのリポジトリにも入らないパス、`.git` ディレクトリの中のパスは、そのままにします。
- **shell**（`bash` と `powershell`）。コマンドの前に、shell を結び付け先へ移す 1 行を付けます。`bash` は `cd -- '<worktree>' || exit 1`、`powershell` は `Set-Location -LiteralPath '<worktree>' -ErrorAction Stop` と、続けて .NET の現在のディレクトリの設定です。この行が失敗すると、コマンドは実行されません。コマンドの文字列の中にある、同じリポジトリの別の checkout のパスは、結び付け先のパスに置き換えます。Windows でのパスの書き方（`C:\…`・`C:/…`・`/c/…`）を扱います。そのようなパスに見える文字列は、`echo` や commit message の中でも置き換わります。
- 振り替えた呼び出しの結果は、振り替える前と後のパスを示す `[worktree]` の行で始まります。

止めるもの（呼び出しは失敗し、モデルに reason が返ります）:

- **結び付け先が無くなった場合**、または同じリポジトリの worktree の root でなくなった場合（削除、移動、別のリポジトリへの置き換わり）。すべての `bash`・`powershell` の呼び出しと、そのリポジトリの中を指す file tool のパスを止めます。それ以外の場所のパスは通ります。通知はセッションごとに 1 回出ます。
- **親の結び付けが分からない子セッション**。すべての `bash`・`powershell` の呼び出しと、git の作業ツリーの中を指す file tool のパスを止めます。
- **ほかの worktree の root そのものを対象にするコマンド**。`rm -rf <ほかの worktree>`、`git worktree remove <ほかの worktree>`、`npm --prefix <ほかの worktree>` など。結び付け先にはそれに当たる場所が無いので、振り替えません。例外は、`cd`・`pushd`・`chdir`・`Set-Location`・`sl`・`Push-Location` のオペランドと `git -C` の値で、これらは結び付け先へ振り替えて実行します。そのようなコマンドを実行するには、先に外します。エージェントは `bind_worktree` の path に `none` を渡して（main のセッションだけ）、ユーザは `/worktree none` で外せます。
- **振り替えの途中の予期しない失敗**は、その呼び出しを止めます。
- **効かなかった `bind_worktree` の後の呼び出し**。同じ assistant message でそれの後に並んだ呼び出しは、tool の種類を問わず止めます（file tool、shell、子セッションへの委譲、codemode と MCP の呼び出しを含みます）。reason は ``[worktree] This call was not run: a `bind_worktree` call earlier in the same message did not take effect, so the binding is unchanged (…). Read its result and decide again.`` です。次の message の呼び出しは止めません。ほかの止め方と違い、結び付けていない main のセッションでも働きます（[エージェントが結び付けを変えるとき](sessions.md#エージェントが結び付けを変えるとき)）。

main のセッションの reason は、`bind_worktree`（作業ディレクトリの下の worktree の root）で結び付けを直すか `bind_worktree` の path に `none` を渡して外すこと、ユーザなら `/worktree <path>` や `/worktree none` で同じことができることを、エージェントに案内します。子セッションの reason は、どちらの手段も書きません。子は結び付けを変えられないので、親のセッションに報告するよう言います。子が親の結び付けを判定できないときの reason は、ユーザに伝えるよう言います。結び付けが呼び出しを止めたときにユーザへ出す通知は、main でも子でも、`/worktree <path>` と `/worktree none` だけを案内します。

他の守りとの関係:

- [Shell Guard](#shell-guardpishellguardnongitbashデフォルト-blockwindows-のみ)・[Workspace Sandbox](#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効)・[Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効)・[Protected Paths](#protected-pathspiprotectedpathsenabledデフォルト-無効)より前に働くので、これらが見るのは、モデルが書いたものではなく、振り替えた後のパスやコマンドです。Permission Gate と Shell Review は、先頭に 1 行が付いた shell command を判定し、Shell Review の確認ダイアログにもその行が出ます。
- [Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)は、コマンドが結び付け先で動くものとして判定します。判定方式（レビューモデルまたは decider）には結び付け先が作業ディレクトリとして伝わり、相対パスは結び付け先から検査し、渡す git の状態に結び付け先も入ります。同梱ツールの免除（[LLM 判定の場合](security-shell-review.md#同梱ツール)、[decider の場合](security-shell-review.md#同梱ツール)）は、付けた 1 行を無視して判定します。
- 結び付け先が、セッションの作業ディレクトリが入っているリポジトリの worktree のときは、その作業ディレクトリの `.pi/settings.json` への `write`・`edit` は結び付け先の同じ位置に向くので、[Protected Paths](#protected-pathspiprotectedpathsenabledデフォルト-無効)は止めません。pi は結び付け先のそのファイルを読みません。
- `pi.rulesDirectory.enabled`（[settings.md](settings.md) を参照）が on のとき、結び付け先の中のパスは、主 checkout の同じパスとして `.pi/rules/` の rule（`pi.rulesDirectory.supportClaudeRules` が on なら `.claude/rules/` の rule も）の `globs` と照合します。
- `pi.nestedAgentsMd.enabled`（[settings.md](settings.md) を参照）が on のとき、結び付け先の中のパスは、作業ディレクトリより下のどのディレクトリが対象かを決めるときに、主 checkout の同じパスとして判定します。示すファイル（read の後の通知と、呼び出しを止めるときの reason）は、結び付け先の中のものです。file tool の相対パスは結び付け先を基準にします。shell command は、結び付けが先頭に付けた 1 行を含めて判定するので、その行が移るディレクトリも対象になります。
- 子セッション: `extensions:` 宣言に何を挙げても、明示の `extensions: []` でも、すべての子セッション（subagent・skill-fork・taskflow の Agent・`/btw`）に入ります。子は親の worktree で動き、`bind_worktree` tool を持たないので、結び付けを変えられません。
- `/bash` と `!` で打つ command には効きません。

### 振り替えが見ないもの

書き換えは呼び出しの文字列に対して行うので、そこに書かれていないものは振り替わりません。

- `../` でたどる参照、shell の変数・glob・環境変数で組み立てたパス、`cd` してからの作業ディレクトリ基準の相対パス、バックスラッシュを重ねて書いたパス（`C:\\a\\b`）。
- PowerShell の `Start-Job` の中は、結び付け先へ移りません。`shellCommandPrefix` の末尾がバックスラッシュのときは、付けた行が prefix に連結されて効かず、shell は作業ディレクトリで動きます。
- user-defined tools と MCP の tool の引数は書き換えません。
- 自分で入れた拡張と、pi に同梱の拡張（`builtin:`）は Pi Studio 自身の拡張より先にロードされるので、それらが tool call に対して行う検査は、振り替える前の、モデルが書いたものを見ます。それらが止めた呼び出しは、振り替えも再実行もしません。
- `cd <ほかの checkout> && rm -rf .` と `git -C <ほかの checkout> clean -fd` は結び付け先に向き、その中身を消します。名前に `;` などの shell の区切り記号を含むディレクトリ（`<ほかの worktree>;x`）は、worktree の root そのものと読み違えます。

振り替えをすり抜けた書き込みを守るのは、Shell Review です。

## subagent / skill-fork の子セッションでは常に有効

subagent の agent definition や skill-fork の `SKILL.md` は、`extensions:` 宣言で子セッションにロードする拡張を絞り込めます。Shell Guard・Workspace Sandbox・Permission Gate・Protected Paths はこの絞り込みの対象外です — host 側で有効にしているもの（Shell Guard は常に有効）は、宣言の内容（明示的な `extensions: []` を含む）に関わらず、すべての子セッションで有効なままになります。これらを agent 単位で無効化する方法はなく、変更するには対応する host 設定を変更するしかありません。

[アクセス規則](#アクセス規則)は Workspace Sandbox のものなので、すべての子セッションに main と同じに効きます: ファイルツールの判定、`grep`・`find` の絞り込み、system prompt の節、Shell Review が on ならシェルコマンドの判定。子はツール呼び出しのたびに承認済みの規則を読むので、承認した変更は、動いている子にも次の呼び出しから効きます。Git Checkpoint はこれまでどおり main セッションだけで動きます。

自分でインストールした拡張も継承されます。agent の `extensions:` 宣言で絞り込まない限り、subagent や skill-fork の子セッションは、あなたのセッションと同じ第三者拡張（settings の `packages` のパッケージ、ローカル拡張）をロードします。そのため、それらのコードとツールはすべての子セッションで動きます。untrusted な workspace では、プロジェクトの `.pi/settings.json` のパッケージは継承されません。特定の子から外したいときは、その子に持たせたい拡張を `extensions:` 宣言に列挙してください（[subagent.md](subagent.md) 参照）。

これは `powershell` にとって見た目以上に重要です。自分のセッションでは `powershell` ツールは既定で active ではありませんが、**`tools:` を宣言しない子セッションは既定セットではなく呼べる全 tool を継承します** — つまり subagent や skill-fork の子セッションは、どこの設定も変えずに PowerShell コマンドを実行できます。上記のガードを powershell へ広げたのはこのためです。特定の子セッションから外したい場合は、その agent の `tools:` 宣言で使用可能な tool を列挙してください（[subagent.md](subagent.md) 参照）。

## Claude の Web ツールはネットワークに出る

Claude Agent provider（`pi.claudeAgentSdk.enabled`）が on で、`pi.claudeAgentSdk.webTools` が既定の `auto` のとき、`pi-claude-agent-sdk/*` のモデルで動くセッションと子は `claude_web_search` / `claude_web_fetch` を持つ（[claude-agent-provider.md](claude-agent-provider.md#web-ツール)）。呼び出しのたびに別の `claude` クエリが走り、Web を検索するか、モデルが選んだ URL を取得する。

- 上のガードはどれもこのツールを審査しない。Permission Gate は `bash` / `powershell` を、Shell Guard は `bash` を、Workspace Sandbox はファイル系ツールとシェルを、Protected Paths は `write` / `edit` を見る。通信するのは `claude` プロセスで、これらのガードが見る pi のツールではない。
- 取得したページは信頼できない内容で、会話に戻ってくる。ページにはモデル宛ての指示が含まれうる。
- `confirm` にすると、チャットセッションでは fetch のたびに確認が出る。子にはダイアログがないので、子の fetch は拒否される。`off` にすると、チャットセッションからも子からもツールが消える。
- この設定は machine スコープなので、ワークスペースから利用者の `off` / `confirm` を解除することはできない。ただし、既定の `auto` のままなら、ワークスペースがツールを有効にできる。`pi.claudeAgentSdk.enabled` と既定のモデルは window スコープなので、`.vscode/settings.json` で provider を on にして Claude のモデルを選べるためである。開くワークスペースにこの経路でネットワークへ出てほしくないなら、ユーザ設定で `off` か `confirm` にする。

## Claude Agent SDK の取得（`pi.claudeAgentSdk.autoDownload`、デフォルト: 有効）

Claude Agent provider が有効（`pi.claudeAgentSdk.enabled`）のとき、Pi Studio は Claude Agent SDK の JavaScript が無ければ初回に npm registry から取得し、あとで extension host に読み込む（[claude-agent-provider.md](claude-agent-provider.md#claude-agent-sdk-の取得)）。実行時に取得するコードなので、何を検査し、何を検査しないかを書く。

- **通信先と送るもの。** HTTPS で `registry.npmjs.org`（または `pi.claudeAgentSdk.registry` の registry）。SDK の tarball を 1 回要求する。アカウント・token・workspace の内容・file は送らない。`claude` バイナリは取得しない。
- **検査するもの。** バイト列は Pi Studio のビルドに固定された SHA-512 と一致しなければならない。一致しなければ破棄し、何も書かない。registry は `https`（`127.0.0.1`・`localhost`・`[::1]` に限り `http`）でなければならず、平文の `http` への redirect（registry 自身が上の local address の場合を除く）と 32 MiB を超えるものは拒否する。アーカイブは Pi Studio 自身が展開する。受け付けるのは package の中の通常 file と folder だけで、リンク・package の外に出る path・Windows の予約名・大きさの上限を超えるアーカイブは拒否する。一時 folder に書き、完成してから所定の場所へ移す。
- **検査しないもの。** SHA-512 が示すのは、バイト列がビルドの固定したものと同じことで、コードが無害であることではない。SDK は、Pi Studio が同梱するコードと同じく、拡張自身の権限で extension host の中で動く。`pi.claudeAgentSdk.path` に指した folder はそのまま使う。`package.json` から名前と版を読むだけで、中身は検査しない。
- **誰が変えられるか。** `autoDownload`・`path`・`registry` は machine スコープなので、workspace の `.vscode/settings.json` は取得先を変えることも、取得を再び on にすることもできない。ただし `pi.claudeAgentSdk.enabled` は window スコープなので、workspace が provider を on にすることはできる。その場合に始まるのは、あなた自身の設定の registry からの、固定した版の取得であり、workspace が選んだものではない。
- **止めるには。** `pi.claudeAgentSdk.autoDownload` を `false` にするか、環境変数 `PI_OFFLINE` を設定する（モデルカタログと同じく、どんな値でもよい）。どちらも、既にこの機にある SDK の利用は止めない。`pi.claudeAgentSdk.enabled` が off の間は、どちらも要らない。

## models.dev から provider を取り込む（`pi.experimental.modelsDevImport`、既定: off）

設定を on にすると、`/providers` パネルで models.dev のカタログから provider を `models.json` へ写せます（[providers.md](providers.md#modelsdev-から-provider-を取り込む実験的機能)）。カタログは第三者のデータで、リクエストの送り先を決めます。provider に書かれる `baseUrl` は models.dev が挙げるアドレスです。

- Pi Studio が `https://models.dev/experimental/v2.0/api.json` を取得するのは、取り込みの一覧を開いたときと **Update** を押したときだけです。カタログは取り込みの画面を開いている間だけメモリにあります。
- 書かれるのは、`https` のアドレスと、このマシン上の `http`（`127.0.0.1`・`[::1]`・`localhost`）だけです。それ以外、とくに `${…}` が未解決で残ったアドレスは落とされます。
- 確認するまで何も書かれません。確認にはリクエストの送り先をすべて並べ、新しいものを先頭に出します。更新でも、加わるアドレスと外れるアドレスをもう一度並べます。この provider のために保存したキー（`/auth`、またはパネルの `$NAME`）はそれらのアドレスへ送られるので、確認する前に一覧を読んでください。アドレスが本当にその provider のものかは確かめません。
- 取り込みは API キーを書きません。カタログがどのキーや環境変数を送るかを選ぶことはできません。更新では、エントリにある `apiKey` をそのまま残します。
- ページが送るのは上流の id と確認への答えだけです。エントリは host が組み立てるので、確認した内容がそのまま書かれます。
- この設定は machine スコープなので、ワークスペースからは on にできません。Browser Access で開いたページからは使えません。

**`openai-codex` へのモデルの追加**（[providers.md](providers.md#openai-codex-にモデルを追加する)）は、アドレスを書きません。ChatGPT のサインインがどこへ送られるかを、カタログは選べません。`api`・`baseUrl`・キーは書かず、モデルは組み込みの Codex の API と送り先に解決されます。書く前に、host がそのエントリを一時の pi runtime にかけ、選んだ id がすべてその API と送り先に解決されるときだけ書くので、`openai-codex` のエントリにすでに別の場所を指す `baseUrl` があれば、書き込みは止まります。書かれる context window とモデルの一覧はカタログが決め、Codex がそれを受け付けるかは確かめません。ページが送るのは選んだ id だけで、エントリは host が組み立て、host 自身が作る候補に無い id は拒否します。

## セッションの共有（`/share`）

`/share` は、セッションの現在の branch を Radius（`radius.pi.dev`）か GitHub の secret gist に upload する（[sessions.md](sessions.md)）。PC の外に出るのは branch 全体で、すべての prompt と返答、tool の呼び出しとその結果（tool が読んだファイルの中身、コマンドの出力）、system prompt と tool の定義。そのどれかに現れたキーやトークンも出る。

![`/share` のダイアログ: 「Share this session as a secret GitHub gist?」、アップロードされるものと送られるもの、**Share** と **Cancel** のボタン](../images/security-share-dialog.png)

- `/share` のたびに、送り先と内容を示すダイアログが先に出る。**Share** を選ばない限り、何も書かず、送らない。pi CLI は尋ねずに upload する。
- `sessionShareDestination` が `auto` のときは、Radius に login していれば Radius が送り先になる。ダイアログには実際に使う送り先が出る。Radius への upload が失敗しても gist ではやり直さない。
- secret gist は GitHub の一覧には出ないが、URL を知る人は誰でも開ける。Radius の artifact は organization の公開範囲で upload される。
- Browser Access のページから実行すると、ダイアログはページに出て、upload にはこの PC の Radius の login か GitHub CLI を使う。

## `vscode://` のリンクからセッションを開く

`vscode://gigamori.pi-studio/open?session=<id>` の形のリンクは、このワークスペースの Pi セッションをチャットで開きます（[kanban.md](kanban.md)）。この PC のどのプログラムやブラウザのページもこの形のリンクを起動できるので、Pi Studio は先に、セッションを名前（無ければ最初のメッセージの冒頭）で示して `Open` を尋ねるダイアログを出します。`Open` を選ぶまで何も開きません。このワークスペースのセッション一覧にない id は、警告を出して何も開きません。kanban ボード自身のセッションリンクは尋ねません。これには設定がなく、リンクの処理はいつも使えます。ダイアログは VS Code 自身のもので、題は `Open Pi session "<名前>"?`、本文は「A link from outside VS Code asked to open this session in the chat panel.」で、ボタンは **Open** の 1 つです。

## Browser Access

Browser Access は、チャットをブラウザで使えるようにします。あなた自身のための Power access と、チームのメンバーのための Restricted access があります。ページはエージェントにコマンドを実行させられるので、Pi Studio は鍵を持ってきたブラウザだけを入れ、メンバーのセッションにできることを制限します。サインインしたブラウザにできること、鍵の仕組み、Restricted access が制限するもの、その監査が記録するものは [security-browser-access.md](security-browser-access.md) にあります: [Power access](security-browser-access.md#browser-access-power-access)、[Restricted access](security-browser-access.md#browser-access-restricted-access)、[Restricted access の監査](security-browser-access.md#browser-access-restricted-access-の監査)。設定のしかたは [browser-access.md](browser-access.md) にあります。

## WebView コンテンツセキュリティ

Pi Studio の VS Code 内のすべての画面（チャットパネル、セッションダッシュボード、kanban ボード。VS Code ではこれを WebView と呼びます）は、厳格な Content Security Policy の下で動きます。これは、ページが何を読み込み、何を実行してよいかを決めるブラウザの規則です。スクリプトは、その描画のためだけに作られたコードがあるときだけ実行され、明示的に許可されていないものはすべてブロックされます。チャットは、応答の中の HTML をページの要素にしません。タグは文字として表示され、画像の説明（alt テキスト）から画像に何かを足すこともできません。kanban ボードは、攻撃者が影響を及ぼし得るプロジェクトの Markdown を表示するので、その Markdown は表示の直前に、危険なマークアップを取り除くライブラリ DOMPurify でも整えます。DOMPurify の読み込みに失敗した場合は、何も表示しません。インラインの `<script>`、イベントハンドラの属性、`javascript:` のアドレスは取り除かれ、画像は、ワークスペースの中のファイル、`data:` のラスター画像、`https:` の取得元に限られます（`https:` の取得元は `pi.browserChat.allowRemoteImages` が on の間だけで、既定は on です）。

`pi.browserChat.allowRemoteImages` が on の間（既定）は、制約が 1 つ残ります。外部の `https:` 画像は表示するときにそのホストへリクエストが飛ぶので、画像のホストは「その文書や返信が開かれたこと」を検知できます（受動ビーコン）。script を実行できない kanban ボードでは、それ以上のことはできません。チャットでは、プロンプトインジェクション（モデルをだまして、従ってはいけない指示に従わせる文章）の下で書かれた返信が、見えているデータをそのような画像のアドレスに入れられ、画像が表示されるとブラウザがクリックなしで送ります。両方を塞ぐには、user 設定で `pi.browserChat.allowRemoteImages` を `false` にします（user 設定だけから読まれ、すべてのプロファイルで共有されるので、workspace の `.vscode/settings.json` では戻せませんが、[Power access](security-browser-access.md#browser-access-power-access)のページは戻せます）。すると `https:` アドレスの画像は、チャットパネル・Power access のページ・別プロセスの Web ホスト（[web-host.md](web-host.md)）のページ・kanban ボードで読み込まれません。Web ホストはこの設定を `--vscode-settings` で渡したファイルから読みます。[トラブルシューティング](#返信や文書の中の-web-上の画像が読み込まれる) と [../../dev/known-issues.md](../../dev/known-issues.md) を参照。

セキュリティアーキテクチャの設計原則（開発者向け）は [../../dev/architecture.md](../../dev/architecture.md) を参照。

## トラブルシューティング

### PowerShell コマンドがブロックされた／確認を求められた

想定どおりの動作。pi は `bash` と並んで `powershell` ツールを同梱しており、シェル系ガードが両方を判定する。[Shell Review](#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効) が LLM 判定で有効なら、許可ルート外のパスを触る `powershell` コマンドは `bash` と同じようにブロックされる（decider では `powershell` コマンドに決定的なパス検査が無く、そのようなパスを止めるのは decider がフラグを立てたときだけ。[Shell Review での PowerShell コマンド](security-shell-review.md#shell-review-での-powershell-コマンド)を参照）。代わりに [Permission Gate](#permission-gatepipermissiongateenabledデフォルト-無効) が有効な場合は、PowerShell 形の危険 signal（`Remove-Item -Recurse`・`Start-Process -Verb RunAs`・`Set-ExecutionPolicy Bypass`・`-EncodedCommand`・`Invoke-Expression`）が確認ダイアログを出す。許可するつもりのパスなら `pi.workspaceSandbox.allowedPaths` を広げること。

### ツール呼び出しやシェルコマンドが `[access rules]` でブロックされる

Workspace Sandbox が on で、ワークスペースフォルダに `.pi/access-rules.yaml` がある時の仕様です（[アクセス規則](#アクセス規則)）。理由には、パス、呼び出しに要ったアクセス、決めた規則とその規則ファイル、scratch ディレクトリが出ます。

- エージェントがそこで作業すべきなら、規則ファイルの規則を変え、その変更を承認します（[変更の承認](#変更の承認)）。
- 作業ファイルと一時ファイルは、scratch ディレクトリの下に書かせます。規則に無ければ `scratchDir` を足します。
- `cd tmp; echo x > out` のようなシェルコマンドは、始めのフォルダが読むだけならブロックされます。`cd` が失敗すると `echo` はそこでも走るからで、理由にもそう出ます。2 つを `&&` でつなぎます（`cd tmp && echo x > out`）。
- `it is an access rules file, which only the user changes`: エージェントが規則ファイルを書こうとしました。自分で編集してください。その変更は承認を待ちます。
- `a path whose target cannot be told is no-access`: Windows でパスにドットと空白だけのセグメントがあるか、パスがどの git worktree にあるかを Pi Studio が判別できませんでした。

### git のコマンドが「changes the work tree, index or HEAD of the checkout」でブロックされる

Shell Review が on で、[アクセス規則](security-shell-review.md#shell-review-のアクセス規則)が checkout 全体（またはその中のワークスペースフォルダ）を読むだけにしている時の仕様です。理由のとおり、そのようなコマンドは scratch ディレクトリの下の git worktree で実行します: `git worktree add <scratch>/<name>` の後、`cd <scratch>/<name> && git …`。または `/worktree <path>` でその worktree にセッションを結び付けます。scratch ディレクトリ自体は読むだけの checkout の一部なので、system prompt がそのような作業に `cd <scratch> && …` も挙げていますが、`cd <scratch> && git commit` もブロックされます。

### 「Command reaches paths the access rules restrict」のダイアログが出る

[アクセス規則](security-shell-review.md#shell-review-のアクセス規則)があり Shell Review が on の時の仕様です。コマンドが、並んだパスに名前を書かずに及ぶとレビューモデルが答えました。たとえば再帰の操作、formatter、`git checkout` で、どう及ぶかは理由にあります。それでよければ許可し、拒否するとブロックします。レビューモデルの判定は確率的です。

### アクセス規則が変わった・消えた・壊れたという警告が出る

Pi Studio が規則を承認した後で、ワークスペースフォルダの規則ファイルが編集・削除されたか、壊れた時の仕様です。承認するまでは承認済みの規則が効き続けます。**Review** で差分を見てから **Approve** を選ぶか、**Pi: Review Access Rules** を実行します。壊れたファイルは承認できないので、直してから `/reload` かそのコマンドを実行します。同じ内容の警告は、窓を開き直しても繰り返しません。閉じた変更は **Pi: Review Access Rules** で見ます。[変更の承認](#変更の承認) を参照。

### フォルダ全体をアクセス不可として扱うという警告が出る

フォルダの規則ファイルが使えず、戻れる承認済みの規則も無い時です。ファイルが壊れている（警告に理由が出ます）か、`scratchDir` がフォルダの外や `.git`・`.pi` の中にあります。直すまで、エージェントはそのフォルダで何も読み書きできません（何でも読み書きできる状態にはしません）。ファイルを直して、`/reload` か **Pi: Review Access Rules** を実行すると、直したファイルは初めて見るものとして適用されます。承認済みの規則そのものが使えなくなった時（例: 承認した `scratchDir` が link によってフォルダの外へ通じるようになった）も、**Review** つきで同じことが示され、正しいファイルを承認すると解けます。

### アクセス規則が効いていない、またはファイルツールにだけ効くという警告が出る

ワークスペースフォルダに規則があるのに、設定がそれを効かせていません（[規則が効かない時の警告](#規則が効かない時の警告)）: `pi.workspaceSandbox.enabled` が off（どの規則も効かない）、または `pi.workspaceSandbox.shellReview` が off（シェルコマンドは確かめない）です。もう 1 つの警告は、規則がフォルダを読むだけにして scratch ディレクトリを書いていないことを告げます。そのフォルダの規則ファイルに `scratchDir` を足してください。

### pi CLI で信頼したフォルダが Pi Studio では未信頼と出る（Windows）

pi CLI と Pi Studio は信頼の記録 `~/.pi/agent/trust.json` を共有し、この file はフォルダを文字列としての path で key にする。Windows では drive 文字の大小もその文字列の一部で、`C:\proj` と `c:\proj` は 2 つの項目になりうる。Pi Studio はフォルダを drive 文字の 2 つの綴りで引くので、CLI がどちらの綴りで保存した判断も Pi Studio に効く。「信頼しない」の判断は、フォルダ名の大小が違う綴り（`C:\Proj`）で保存されていても効く。そのため CLI で信頼しないとしたフォルダは、`pi.projectTrust.requireExplicitTrust` をオフにしていても Pi Studio で未信頼になる。同じフォルダの 2 つの綴りに逆の判断があれば、Pi Studio は未信頼とみなす。フォルダ自体に保存した判断は、綴りに関係なく、親フォルダに保存した判断に勝つ。`/trust` は Pi Studio が使う綴り（選択画面のタイトルの path）に判断を保存し、同じフォルダのほかの綴りの項目をすべて消す。フォルダ名の大小だけが違う綴り（`C:\Proj`）の項目も消す。

次の場合は、Pi Studio で未信頼と出ることがまだある:

- CLI がフォルダ名の大小の違う綴り（`C:\Proj` と `C:\proj`）で信頼を保存した。信頼の判断について Pi Studio が一致させるのは drive 文字だけ。pi CLI は 1.5.0 からフォルダ名の大小も一致させる。
- Pi Studio で **Do not trust this workspace** を選んだあと、drive 文字を逆の大小で書く shell から起動した 1.5.0 より前の pi CLI で **Trust parent folder** を選んだ。その CLI は自分の綴りのフォルダの項目しか消さないので、Pi Studio の「信頼しない」が残り、信頼された親に勝つ。1.5.0 からの CLI はすべての綴りの項目を消す。

どちらの場合も、Pi Studio で `/trust` を実行して **Trust this workspace** を選ぶ（通知の **Trust workspace** アクションでもよい）。

1.5.0 より前の pi CLI は自分が引く綴りしか読まない。そのため Pi Studio で信頼したフォルダは、drive 文字を逆の大小で書く shell から起動したその CLI では判断が見つからず、CLI がもう一度確認する。1.5.0 からの CLI は、path の大小に関係なく保存された判断を見つける。同じフォルダの 2 つの綴りに逆の判断があると、その CLI は file の中で先にある方に従い、Pi Studio は未信頼とみなす。[Project Trust](#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効) を参照。

### 返信や文書の中の Web 上の画像が読み込まれる

Pi Studio は既定で、チャットと kanban ボードに `https:` アドレスの画像の読み込みを許しているので、返信や markdown ファイルが別のサイトの画像を表示できる。画像を表示した時点でそのサイトにリクエストが飛ぶので、そのサイトは返信や文書が閲覧されたことを知れる。チャットでは、プロンプトインジェクションの下で書かれた返信が、見えているデータをそのような画像のアドレスに入れることもでき、ブラウザはクリックなしでそれを送る。

止めるには、user 設定で `pi.browserChat.allowRemoteImages` を `false` にする。user 設定だけから読まれ、すべてのプロファイルで共有されるので、workspace の `.vscode/settings.json` では変えられない。すると `https:` アドレスの画像は読み込まれない。拡張が自分で配る画像と `data:` 画像は表示される。

設定パネルはこの設定に「Applies from the next operation.」と出すが、変更はすべてに一度には届かない。開いているチャット表示（サイドバーとチャットエディタ）はウィンドウを再読み込みするまで、開いているブラウザのページは再読み込みするまで、kanban ボードは次の refresh まで、古い値のままである。off にしたら、ウィンドウを再読み込みする。変更がそれぞれの表示にいつ届くかは [settings.md](settings.md#safety) のこの設定の行に、リスクは [WebView コンテンツセキュリティ](#webview-コンテンツセキュリティ) に書いてある。
