# 既定で動くものと、モデルが呼べるツール

> English: [en/defaults-and-tools.md](../en/defaults-and-tools.md)

このページは 2 つの問いに答えます。Pi Studio を入れてすぐに何が動くか、モデルがどのツールを呼べるか、です。off の機能には、それを on にする設定があります。VS Code 設定（または `/settings` の **VS Code settings**）で on にし、**Pi: Reload Extensions & Settings**（`/reload`）を実行します。ほかに要る操作があれば、各機能のページに書いてあります。

## 最初から動くもの

設定がまったくないものと、既定が on の設定があります。

**常に on で、切る方法がないもの**

| 何か                                    | 内容                                                                                                                                                                                                                         | ページ                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Shell Guard                             | Windows で、Git Bash ではない `bash` を止めます。`pi.shellGuard.nonGitBash` は `block` か `warn` を選ぶ設定で、ガードを切るものではありません                                                                                | [security.md](security.md#shell-guardpishellguardnongitbashデフォルト-blockwindows-のみ) |
| Worktree binding                        | セッションが git worktree で作業できるようにします。`bind_worktree` ツールと `/worktree`。Restricted access にはありません                                                                                                   | [sessions.md](sessions.md#セッションを-git-worktree-に結び付ける)                        |
| 環境の事実                              | すべてのセッションで、この機械のことをモデルに伝えます                                                                                                                                                                       | [env-preamble.md](env-preamble.md)                                                       |
| モデル別のシステムプロンプト            | 1 つのモデルだけに、あなたの文を足します。`model-prompts/` にファイルを置くまで何もしません                                                                                                                                  | [model-prompts.md](model-prompts.md)                                                     |
| 改行コード                              | モデルが触れたファイルの改行コードを保ちます                                                                                                                                                                                 | [触れたファイルの改行](#触れたファイルの改行)                                            |
| Tool Loop Guard                         | 同じ存在しないツールを 3 回続けて呼ぶ実行を止めます                                                                                                                                                                          | [chat.md](chat.md#tool-loop-guard)                                                       |
| Decision models                         | codemode の script に `decision_model` ツールを提供します。decision サーバは `models.json`（classifier の entry）か、非推奨の `pi.decisionModels.servers` で宣言します。どちらにも無ければ、サーバの provider は登録しません | [settings.md](settings.md#decision-models)                                               |
| xml-wf の判断                           | 保留中の xml-wf の判断を、あなたに見せます（`xmlwf_present_decision` ツール）                                                                                                                                                | [chat.md](chat.md#xml-wf-の判断)                                                         |
| 組み込みの `llama.cpp` と `tool-search` | `/llama` が llama.cpp サーバを管理します。`tool_search` は読み込まれ、必要になるまでツールは inactive です                                                                                                                   | [providers.md](providers.md#組み込みの-llamacpp-provider)、[mcp.md](mcp.md#tool_search)  |

**既定で on の設定**

| 設定                                   | 内容                                                                                                                         | ページ                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `pi.projectTrust.requireExplicitTrust` | workspace の `.pi/` のリソースは、その workspace を信頼してから読み込まれます                                                | [security.md](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効) |
| `pi.handoff.enabled`                   | `/handoff` コマンド                                                                                                          | [sessions.md](sessions.md#新しいセッションへ引き継ぐhandoff)                              |
| `pi.enableSkillCommands`               | skill がスラッシュメニューに並びます（どちらでも skill は入力して実行できます）                                              | [skills.md](skills.md#skill-を実行する)                                                   |
| `pi.browserChat.allowRemoteImages`     | `https:` の画像がチャットに表示されます。ブラウザのページでも同じです                                                        | [security.md](security.md#webview-コンテンツセキュリティ)                                 |
| `pi.claudeAgentSdk.strictMcpConfig`    | Claude Agent provider は、`~/.claude.json` と `.mcp.json` の MCP サーバを無視します。provider が on のときだけ意味があります | [claude-agent-provider.md](claude-agent-provider.md#設定)                                 |
| `pi.claudeAgentSdk.autoDownload`       | Claude Agent SDK が無いとき、Pi Studio が npm registry から取得します。provider が on のときだけ意味があります               | [claude-agent-provider.md](claude-agent-provider.md#claude-agent-sdk-の取得)              |

prompt cache の cache warming にも既定があります。[settings.md](settings.md#cache-warming)を参照してください。

## 有効にするまで動かないもの

| 機能                                                              | 設定                                                                                                                       | ページ                                                                                                   |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| サブエージェントと `/@agent`                                      | `pi.subagent.enabled`                                                                                                      | [subagent.md](subagent.md#有効にする)                                                                    |
| 自分のセッションで動く skill                                      | `pi.skillFork.enabled`                                                                                                     | [skills.md](skills.md#別のセッションで動く-skillcontext-fork)                                            |
| MCP サーバ、子セッションの MCP                                    | `pi.mcp.enabled`、`pi.mcp.enableInChildSessions`                                                                           | [mcp.md](mcp.md#始め方)                                                                                  |
| Codemode                                                          | `pi.codemode.enabled`                                                                                                      | [codemode.md](codemode.md#有効にする)                                                                    |
| `tools.yaml` の自作ツール                                         | `pi.userDefinedTools.enabled`                                                                                              | [custom-tools.md](custom-tools.md)                                                                       |
| Claude Agent SDK 経由の Claude                                    | `pi.claudeAgentSdk.enabled`                                                                                                | [claude-agent-provider.md](claude-agent-provider.md#前提)                                                |
| Rules directory、nested `AGENTS.md`                               | `pi.rulesDirectory.enabled`（と `pi.rulesDirectory.supportClaudeRules`）、`pi.nestedAgentsMd.enabled`                      | [context-files.md](context-files.md)                                                                     |
| ナレッジベース                                                    | `pi.llmWiki.enabled`（`uv` が要ります）                                                                                    | [llm-wiki.md](llm-wiki.md#有効にする)                                                                    |
| Todolist                                                          | `pi.todolist.enabled`                                                                                                      | [todolist.md](todolist.md#有効にする)                                                                    |
| あなたへの質問（`ask_user`）                                      | `pi.askUser.enabled`（`pi.taskflow.enabled` でも on になります）                                                           | [chat.md](chat.md#エージェントからの質問)                                                                |
| プロジェクトとタスク、タスクボード                                | `pi.taskflow.enabled`、`pi.taskflow.kanban.enabled`                                                                        | [taskflow.md](taskflow.md)、[kanban.md](kanban.md)                                                       |
| mode と role                                                      | `pi.roleMode.enabled`                                                                                                      | [role-mode.md](role-mode.md)                                                                             |
| git チェックポイント                                              | `pi.gitCheckpoint.enabled`                                                                                                 | [checkpoint.md](checkpoint.md)                                                                           |
| `/btw` の横からの質問、`/remove`                                  | `pi.btw.enabled`、`pi.remove.enabled`                                                                                      | [sessions.md](sessions.md)                                                                               |
| シェルコマンドの時間制限                                          | `pi.shellTimeout.enabled`                                                                                                  | [security.md](security.md)                                                                               |
| Workspace Sandbox、Shell Review、Permission Gate、Protected Paths | `pi.workspaceSandbox.enabled`、`pi.workspaceSandbox.shellReview`、`pi.permissionGate.enabled`、`pi.protectedPaths.enabled` | [security.md](security.md)                                                                               |
| 使用量の上限の後に続ける                                          | `pi.usageLimitResume.fiveHour`、`pi.usageLimitResume.weeklyOrLonger`                                                       | [usage-limit-resume.md](usage-limit-resume.md)                                                           |
| ブラウザでの Power access                                         | `pi.browserAccess.power.enabled`                                                                                           | [browser-access.md](browser-access.md)                                                                   |
| system prompt editor などの実験機能                               | `pi.experimental.systemPromptEditor`、`pi.experimental.stripAvailableTools`、`pi.experimental.modelsDevImport`             | [model-prompts.md](model-prompts.md#system-prompt-editor実験的)、[settings.md](settings.md#experimental) |

## モデルが呼べるツール

ツールとは、モデルが呼べるもの（ファイルを読む、コマンドを実行する、検索する）です。どのツールがあるかは、何を on にしたかで決まります。モデルには active なツールが見え、あなたは、その呼び出しを会話のツールカードとして見ます。

| ツール                                  | 内容                                                                           | あるとき                                                                                                    | ページ                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `read`、`bash`、`edit`、`write`         | ファイルを読む、シェルコマンドを実行する、ファイルを変更する、ファイルを作る   | 常に。メインセッションの既定のツール                                                                        | [settings.md](settings.md#default-tools)                                                                |
| `powershell`、`grep`、`find`、`ls`      | PowerShell のコマンド、テキスト検索、ファイル検索、フォルダの一覧              | 使えますが、**Default tools** に足すまで inactive です。`tools:` を宣言しないサブエージェントは継承します   | [settings.md](settings.md#default-tools)、[subagent.md](subagent.md#frontmatter-によるツール拡張の制御) |
| `tool_search`                           | モデルがまだ渡されていないツールを探す                                         | 読み込み済み。**Default tools** が名指しするか、MCP サーバが `deferred` を使うと active                     | [mcp.md](mcp.md#tool_search)                                                                            |
| `codemode`                              | 複数のツールを呼ぶ短い JavaScript を実行する                                   | `pi.codemode.enabled` で、かつ active（[有効かどうかの見分け方](codemode.md#有効かどうかの見分け方)）       | [codemode.md](codemode.md)                                                                              |
| `mcp__<server>__<tool>`                 | MCP サーバのツール（`list_mcp_resources` などもあります）                      | `pi.mcp.enabled` で、`mcp.json` にサーバがある                                                              | [mcp.md](mcp.md#動作)                                                                                   |
| `subagent`                              | タスクをサブエージェントに渡す                                                 | `pi.subagent.enabled`                                                                                       | [subagent.md](subagent.md#使い方)                                                                       |
| `delegation_contract`                   | 委譲の設定を報告する（オーケストレーター向け）                                 | 常に、メインセッションに                                                                                    | [subagent.md](subagent.md#委譲契約の観測)                                                               |
| `todo_write`                            | todolist を保つ                                                                | `pi.todolist.enabled`                                                                                       | [todolist.md](todolist.md)                                                                              |
| `ask_user`                              | あなたにフォームで質問する                                                     | `pi.askUser.enabled` または `pi.taskflow.enabled`                                                           | [chat.md](chat.md#エージェントからの質問)                                                               |
| `bind_worktree`                         | あなたの確認のあとで、セッションを git worktree に結び付ける                   | 常に、メインセッションに。Restricted access にはありません                                                  | [sessions.md](sessions.md#セッションを-git-worktree-に結び付ける)                                       |
| `xmlwf_present_decision`                | 保留中の xml-wf の判断をあなたに見せる                                         | 常に、メインセッションに                                                                                    | [chat.md](chat.md#xml-wf-の判断)                                                                        |
| `decision_model`                        | ある用途にどの decision model が結び付いているかを codemode の script に伝える | 常に。呼べるのは codemode の script だけ                                                                    | [codemode.md](codemode.md#何が変わるか)                                                                 |
| `Agent`                                 | taskflow のエージェント（`taskflow:<name>`）を子セッションで起こす             | `pi.taskflow.enabled`                                                                                       | [taskflow.md](taskflow.md)                                                                              |
| `wiki_init`、`wiki_write`               | wiki を作る、ページを書く                                                      | `pi.llmWiki.enabled`（Restricted access にはありません）                                                    | [llm-wiki.md](llm-wiki.md)                                                                              |
| `wiki_search`、`wiki_resolve_root`      | wiki を検索する、ルートを探す                                                  | `pi.llmWiki.enabled`（Restricted access の読み取り専用の形）                                                | [llm-wiki.md](llm-wiki.md#restricted-access-では)                                                       |
| `caddy_root_certificate`                | Caddy のルート証明書をファイルマネージャで示す                                 | Browser Access に Caddy の設定があるときだけ                                                                | [browser-access.md](browser-access.md#caddy-を用意する)                                                 |
| 自作のツール                            | `tools.yaml` のエントリ                                                        | `pi.userDefinedTools.enabled`                                                                               | [custom-tools.md](custom-tools.md)                                                                      |
| `claude_web_search`、`claude_web_fetch` | Claude 経由の Web 検索と取得                                                   | `pi.claudeAgentSdk.enabled`、`pi-claude-agent-sdk/*` のモデル、`pi.claudeAgentSdk.webTools` が `off` でない | [claude-agent-provider.md](claude-agent-provider.md#web-ツール)                                         |

ツールの変更がどう効いているかは、`/settings` の **Default tools** で見られます。読み込まれていないツールを名指しすると警告が出ます。ツールが動くところは、ターンのツールカードで見ます。`/tools` コマンドは、`tools.yaml` のツール専用です。

## 触れたファイルの改行

CRLF のファイルを LF の改行で書くと、1 行の変更が、ファイル全体の差分になります。Pi Studio は、ファイル自身のバイトからこれを防ぎます。git には尋ねないので、`core.autocrlf` や `.gitattributes` には左右されません。設定はなく、空の `<pi-studio-env>` ブロックでも止まりません。[Workspace Sandbox](security.md#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効) にも依存しません。ただし、sandbox などの guard が止めた呼び出しは、この機能に届きません。

**モデルに伝えるとき。** 改行がすべて CRLF か、CRLF と LF の混在のファイルを `read`・`edit`・`write` で触れて、その呼び出しが成功したあと、tool result の後に短いメッセージがモデルに渡ります。チャットには表示されません。メッセージはファイルを示し、`crlf` か `mixed` かを述べ、そのファイルの改行コードを保つよう求めます。`write` は、すでにあったファイルだけが対象です。ファイルのパスは、作業ディレクトリの中なら作業ディレクトリからの相対パス、外なら絶対パスで示すので、作業ディレクトリの外のファイルも対象です。

**伝えないとき。** LF のファイル、新しいファイル、改行のないファイル、単独の CR があるファイル、UTF-16 のファイル、NUL バイトのあるファイル、4 MiB を超えるファイルには、メッセージを出しません。

**繰り返さないこと。** 同じファイルは、メッセージがモデルの文脈に残っている間は 1 回だけ伝えます。メッセージが文脈から消えたとき、また、ファイルの改行の種類が変わったとき（例: CRLF から混在、混在から CRLF）は、もう一度伝えます。git worktree に結び付けたセッションでは、パスを書き換えた先のファイルで判定します（[sessions.md](sessions.md#セッションを-git-worktree-に結び付ける)）。

**`write` がすること。** 既存のファイルへの `write` が実行される前に、Pi Studio は、モデルが渡した `content` を、そのファイルの改行コードに変換します。CRLF のファイルなら CRLF に、LF のファイルなら LF にします。両方が混在するファイルでは、行の多くが使う改行コードを全体に使い、同数のときは渡されたままにします。改行のないファイル、単独の CR、UTF-16、NUL バイト、4 MiB を超えるサイズのファイルは、渡されたままを書きます。BOM と文字コードは変えません。新しいファイルも渡されたままを書きます。その結果、`write` でファイルの改行コードを意図して変えることはできません。変えるときはコマンド（`bash` か `powershell`）で行います。`edit` は変換の必要がありません。行ごとの改行コードを自分で保つためです。

**対象にしないもの。**

- モデルが実行するコマンド（`bash`、`powershell`）は、渡されたものをそのまま書きます。たとえば、Git Bash の `sed -i` は、`-b` なしだと CRLF を LF にします。[規則の雛形](context-files.md#agentsmd-向けの規則の雛形) `line-endings`が、これをモデルに伝えます。
- メッセージが届くのは、そのファイルに触れた assistant メッセージが終わったあとです。`read` と同じ assistant メッセージの中のコマンドには、まだ見えません。
- チャットは、`write` を、変換する前の、モデルが渡した引数で表示します。ファイルには変換後の文面が入ります。

**子セッション。** subagent、skill-fork、taskflow の Agent、`/btw` のセッションにも、同じ変換と同じメッセージが入ります。エージェントやスキルの `extensions:` の一覧で外すことはできません。

**ほかのエージェントやエディタ。** それらにはこのメッセージが届きません。誰が書いても改行コードを保ちたいときは、リポジトリの `.gitattributes` で宣言します。たとえば `* text=auto` や `*.ps1 text eol=crlf` です。

## 関連ページ

- [settings.md](settings.md): すべての設定。既定値と、いつ効くかも載っています
- [security.md](security.md): ガード。多くは既定で off です
- [cli-differences.md](cli-differences.md): pi CLI との違い
