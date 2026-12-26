<p align="center"><img src="assets/icon.png" width="128" alt="Pi Studio"></p>

# pi-studio

[pi coding agent](https://github.com/earendil-works/pi) の VS Code 拡張機能 — pi SDK (`@earendil-works/pi-coding-agent`) を使って、子プロセスや RPC なしで pi coding agent を VS Code のサイドバーチャットパネルとして直接組み込む。

**なぜ pi-studio？** SDK 経由でエージェントをインプロセス実行するため、プロセス管理のレイテンシと複雑さが排除される。ストリーミング、ツール実行、セッション管理など pi エージェントのフル機能を、即時起動とシームレスなテーマ統合で VS Code 内にネイティブ提供する。

> English README: [README.md](README.md)

## 機能

各機能の詳細は[ユーザーマニュアル](docs/manual/ja/index.md)を参照。

- **チャットパネル** — サイドバー／エディタタブのチャット。ストリーミング表示、ツール実行の可視化、ファイル添付、`/` コマンド・`@` ファイルのインライン補完、会話内検索（`Ctrl+F`）、最初・最新のメッセージや自分が送った前後のメッセージへ移動するタイムラインのボタンとキー（`Ctrl+Home`／`Ctrl+End`／`Alt+↑`／`Alt+↓`）、エディタで開けるファイルパスと、ファイルを指す Markdown リンクのクリック可能リンク、文字で描く Mermaid の図、pi の Show link URLs が on のとき Markdown リンクの後ろに出るリンク先、セッションが実行中か、質問待ちか、自動再開待ちか、エラーで停止したかを示す状態ドット（タブ、Power access のセッション一覧、セッションダッシュボード）、テーマ同期（[docs/manual/ja/chat.md](docs/manual/ja/chat.md)）
- **モデルピッカー** — 保存済みの利用可能なモデルを先に表示し、pi のカタログに変化があれば開いている画面を非同期更新。オフライン・照会未確認を区別し、閉じた画面は再表示しない（[docs/manual/ja/chat.md](docs/manual/ja/chat.md)）
- **Steer / Follow-up** — エージェントのストリーミング中に入力をキュー（[docs/manual/ja/chat.md](docs/manual/ja/chat.md)）
- **タイムラインでの branch の切り替え** — 他の版を持つメッセージに `‹ n/m ›` を表示し、ボタンで隣の版の branch へセッションを移す。セッションが分岐点で終わるときは、タイムライン末尾の行でも同じ操作ができる（[docs/manual/ja/chat.md](docs/manual/ja/chat.md#タイムラインでの-branch-の切り替え)）
- **Browser Access（Power access）** — チャットのセッションを、この PC のブラウザか、Caddy や転送したポートを通して別の端末のブラウザに表示し、元の VS Code のタブと揃える。拡張が `127.0.0.1` だけで配信し、1 回限りの URL で開く。アカウントなし。`pi.browserAccess.power.enabled` を on にする。Power access の URL で 1 回サインインしたブラウザから、VS Code のチャットのタブやワークスペースのほかのセッションを開いたり、新しいチャットを始めたりでき、すべてのウィンドウに届く。Reset Power Access ですべてのブラウザをサインアウトさせられる。pi-studio が Caddy の設定を書き出し、同梱の skill `pi-studio-caddy` が、エージェントに Caddy の取得（承認の後）、起動、再読み込みをさせる（[docs/manual/ja/browser-access.md](docs/manual/ja/browser-access.md)）
- **Browser Access（Restricted access）** — チームのメンバーが、VS Code も Power access の鍵もなしに、あなたの Caddy とあなたが管理するサインインを通して、自分のブラウザからワークスペースのエージェントを使えるようにする。拡張が単一フォルダのウィンドウごとに起動するプロセス（`/browser restricted on`）が配信し、メンバーごとの共有履歴、scratch ディレクトリにだけ書ける sandbox 化したエージェントと Shell Review の判定、セッションごとの書き手 1 人と閲覧者、fork、メンバーがどんな種類でも送れるファイルのアップロードと、run ごとに作られたファイルのダウンロードリンク、hash のつながりを持つ監査があり、VS Code の履歴は共有したときだけ読み取り専用で見える。VS Code の制限モード（Restricted Mode）とは別のもの（[docs/manual/ja/browser-access.md](docs/manual/ja/browser-access.md#restricted-access)）
- **別プロセスの Web ホスト** — VS Code なしでループバック上のチャットを自分だけで使う。Browser Access とは別機能（[docs/manual/ja/web-host.md](docs/manual/ja/web-host.md)）
- **セッション管理** — `/new`・`/resume`・`/fork`・`/tree`・`/compact`・インポート／エクスポート、およびセッションダッシュボード（[docs/manual/ja/sessions.md](docs/manual/ja/sessions.md)）
- **Git Checkpoint** — セッション中の任意時点で作業ツリーをスナップショット・復元（[docs/manual/ja/checkpoint.md](docs/manual/ja/checkpoint.md)）
- **サブエージェント** — 隔離されたコンテキスト窓を持つエージェントへタスクを委譲。定義は Markdown ファイル（[docs/manual/ja/subagent.md](docs/manual/ja/subagent.md)）
- **Todolist** — draft／承認ピッカー付きの能動駆動 LLM タスクリスト（[docs/manual/ja/todolist.md](docs/manual/ja/todolist.md)）
- **エージェントからの質問** — エージェントが `ask_user` ツールで、tool call の位置のフォームで質問する。見出し・質問文の全文・説明付きの選択肢・単一／複数選択・Other 欄。`pi.askUser.enabled` でオン、taskflow 有効時も有効（[docs/manual/ja/chat.md](docs/manual/ja/chat.md#エージェントからの質問)）
- **xml-wf の判断** — ワークフローが判断待ちになったとき、質問や回答をモデルに返さずメインチャットで回答できる（[docs/manual/ja/chat.md](docs/manual/ja/chat.md#xml-wf-の判断)）
- **Role-mode** — `mode:` / `role:` スラグによるターン単位の framework＋mode＋role 注入（[docs/manual/ja/role-mode.md](docs/manual/ja/role-mode.md)）
- **カンバンボード** — taskflow プロジェクトの Trello 風タスクボード（[docs/manual/ja/kanban.md](docs/manual/ja/kanban.md)）
- **MCP サーバ** — pi の組み込み MCP 拡張で stdio・HTTP の MCP サーバへ接続し、その tool をモデルに渡す（[docs/manual/ja/mcp.md](docs/manual/ja/mcp.md)）
- **Codemode** — モデルが複数の tool を並列に呼び、出力を絞り込んでから返す script を書ける。`pi.codemode.enabled` で opt-in し、script が行う tool call はすべて同じ guard を通る（[docs/manual/ja/codemode.md](docs/manual/ja/codemode.md)）
- **使用量制限の自動再開** — 5 時間・週以上の使用量制限（zai、Claude Agent SDK provider、ChatGPT/Codex）で応答が終わったとき、解除まで idle のまま待ち、解除後に作業を続けさせる短いメッセージを送る。`pi.usageLimitResume.fiveHour` と `pi.usageLimitResume.weeklyOrLonger` で opt-in し、main セッションだけが対象で、pi-studio だけの機能（[docs/manual/ja/usage-limit-resume.md](docs/manual/ja/usage-limit-resume.md)）
- **環境の事実** — 子セッションを含むすべてのセッションに、この機械の情報（OS、bash のパス方言、時計の読み方、大文字小文字の区別）を伝える。既定で on、設定はなく、Workspace Sandbox に依存しない。文面の置き換えや停止は `AGENTS.md` の `<pi-studio-env>` ブロックで行い、そのブロックをスキル `pi-studio-env` が生成・追記・確認し、同じスキルが `AGENTS.md` 向けの規則の雛形（共有 checkout、build の成果物、git worktree、長時間の command、改行コード）も入れる。モデルが触れた CRLF のファイルは通知し、既存のファイルへの `write` はその改行コードを保つ（[docs/manual/ja/env-preamble.md](docs/manual/ja/env-preamble.md)）
- **モデル別のシステムプロンプト** — `~/.pi/agent/model-prompts/`（信頼したプロジェクトでは `.pi/model-prompts/` も）の Markdown ファイルの本文を、frontmatter の glob に一致するプロバイダ・モデルを選んでいる間だけシステムプロンプトに足す。子セッションにも入る（[docs/manual/ja/model-prompts.md](docs/manual/ja/model-prompts.md)）
- **llama.cpp provider** — pi の組み込み llama.cpp 拡張。llama.cpp の router サーバのモデルを thinking level と label 付きで並べ、`/llama` でモデルの load・unload・download。`settings.json` の `-builtin:llama.cpp` で外せる（[docs/manual/ja/providers.md](docs/manual/ja/providers.md)）
- **Providers パネル** — `models.json` の provider 定義（ローカル/自己ホスト endpoint・独自 provider）を JSON 手編集なしで追加・編集・削除（[docs/manual/ja/providers.md](docs/manual/ja/providers.md)）
- **設定パネル** — pi の `settings.json` の設定（shell command prefix・ネットワーク・プライバシー・既定 tool・model ごとの thinking レベル）と VS Code の `pi.*` 設定の大半を `/settings` から JSON 手編集なしで編集（[docs/manual/ja/settings.md](docs/manual/ja/settings.md)）
- **Claude Agent Provider** — Claude Agent SDK 経由で Claude を素の pi モデルとして駆動。チャットと子セッションで Web 検索／取得ツールも使える。SDK の JavaScript は VSIX に入っていない。provider が有効な間、Pi Studio は固定した 1 つの版（約 2 MB）を、npm registry（`registry.npmjs.org`）から 1 回だけ取得してグローバルストレージに置き、使う前に固定の SHA-512 と照合する。止めるには `pi.claudeAgentSdk.autoDownload` か環境変数 `PI_OFFLINE`、または SDK を手で置く（[docs/manual/ja/claude-agent-provider.md](docs/manual/ja/claude-agent-provider.md#claude-agent-sdk-の取得)）
- **カスタムツール** — 任意のスクリプト・バイナリを `tools.yaml` で LLM ツールとして登録（[docs/manual/ja/custom-tools.md](docs/manual/ja/custom-tools.md)）
- **パッケージ** — コマンドパレットから pi のパッケージをインストール・一覧・削除・更新。パッケージ名を示す確認つきで、install script を走らせないインストールも選べます（[docs/manual/ja/packages.md](docs/manual/ja/packages.md)）
- **ガイド付きセットアップ** — `Pi: Setup` が、ガードのレベル（Same as pi、Recommended、Strict）、便利な機能、Shell Review のモデル、子セッション用のモデル、Browser Access、`AGENTS.md` のルール、orchestrator skill を順に案内します。user 設定に書く前に diff を見せて確認を取り、何度でも実行し直せます（[docs/manual/ja/setup.md](docs/manual/ja/setup.md)）
- **安全レイヤー** — Project Trust、Workspace Sandbox（`.pi/access-rules.yaml` のパス別のアクセス規則を含む: アクセス不可・読むだけ・書けるを、ファイルツールとシェルコマンドに効かせ、変更はすべて利用者が承認する）、Permission Gate、Protected Paths、厳格な WebView CSP（[docs/manual/ja/security.md](docs/manual/ja/security.md)）

pi-studio 独自の設定は VS Code Settings UI の `pi.*` 名前空間にあり、pi の `settings.json` の設定は設定パネル（`/settings`）で編集する — [設定リファレンス](docs/manual/ja/settings.md)を参照。一部のスラッシュコマンドは pi-mono CLI と挙動が異なる — [docs/manual/ja/cli-differences.md](docs/manual/ja/cli-differences.md) を参照。

## インストール

pi-studio には VS Code 1.105 以降、または VSCodium など VS Code をもとにしたエディタが必要。

- **VS Code**: 拡張機能ビューで「Pi Studio」（publisher は `gigamori`）を検索してインストールする。または `code --install-extension gigamori.pi-studio`。
- **VSCodium など Open VSX を使うエディタ**: 拡張機能ビューで同じ名前を検索する。または `codium --install-extension gigamori.pi-studio`。

最初の版はプレリリースとして公開する。拡張を自分で build する手順は [docs/dev/contributing.md](docs/dev/contributing.md) を参照。

`Ctrl+Alt+3`（または Activity Bar の Pi アイコン）でチャットを開き、`/auth` で認証を設定する。詳しい手順は [docs/manual/ja/getting-started.md](docs/manual/ja/getting-started.md) を参照。

## Claude Agent SDK は第三者の部品

Claude Agent provider は Anthropic の Claude Agent SDK（`@anthropic-ai/claude-agent-sdk`）を使う。SDK は Anthropic の物で、この拡張の一部ではない。Pi Studio は SDK を同梱しない。provider が有効な間、Pi Studio は実行時に npm registry から SDK をあなたの機へ取得する。SDK は Anthropic の条件で提供され、この拡張の license の外にある。取得は設定 `pi.claudeAgentSdk.autoDownload` か環境変数 `PI_OFFLINE` で止められる。provider には、あなたの機に `claude` コマンド（Claude Code）がインストールされていることも必要で、Pi Studio はそれをインストールしない。詳細: [docs/manual/ja/claude-agent-provider.md](docs/manual/ja/claude-agent-provider.md#claude-agent-sdk-の取得)。

## データと通信

Pi Studio は publisher に何も送らない。telemetry や analytics は無く、publisher は Pi Studio からデータを受け取らない。あなたの機から出るものは、あなたが選んだサービスへ行く:

- **モデルの provider。** メッセージを送ると、プロンプト・添付・system prompt・ツールの定義・ツールの結果（ファイルの中身やコマンドの出力を含みうる）が、選んだモデルの provider、または自分で設定した endpoint へ送られる。その扱いは provider の条件と privacy policy が決める。ChatGPT でサインインすると、このインストールの固定の ID も OpenAI へ送られる（[authentication.md](docs/manual/ja/authentication.md)）。
- **モデルの一覧。** pi はモデルカタログをバックグラウンドでネットワークから更新する（`pi.dev` から。provider によってはその provider から）。環境変数 `PI_OFFLINE` で止まる。
- **Claude Agent SDK の取得。** `pi.claudeAgentSdk.enabled` が on の間だけ。Pi Studio が固定した版の SDK を npm registry へ 1 回要求する。あなたや workspace の情報は送らない。`pi.claudeAgentSdk.autoDownload` か `PI_OFFLINE` で止まる（[詳細](docs/manual/ja/claude-agent-provider.md#claude-agent-sdk-の取得)）。
- **ネットワークに出るツール。** Claude Agent provider の `claude_web_search` と `claude_web_fetch`、そしてモデルかあなたが実行するツール（シェルのコマンド、MCP サーバ、自作のツール）は、渡された宛先へ行く。
- **あなたが始めるもの。** `/share` は確認の後にセッションを Radius か secret の GitHub gist へ上げる。`Pi: Setup` は orchestrator skill を GitHub から取得できる。同梱の `pi-studio-caddy` skill は、あなたの承認があるときだけ Caddy を取得する。package のコマンドは npm か git からインストールする。models.dev の取り込み（既定は off）はそのカタログを取得する。
- **返答の中の画像。** `pi.browserChat.allowRemoteImages` が on（既定）の間、チャットの `https:` の画像は、表示するときにそのホストから読み込まれる。
- **Browser Access**（既定は off）は、あなたが入れたブラウザにチャットを出す。

匿名化はしない。データはそのまま送られる。Pi Studio はセッション・設定・取得した SDK を、あなたの機にだけ置く（pi の agent ディレクトリ。既定は `~/.pi/agent`。と VS Code の拡張のストレージ）。publisher はデータを受け取らないため、Pi Studio 独自の privacy policy は無い。使う provider やサービスの privacy policy が適用される。詳しくは [docs/manual/ja/security.md](docs/manual/ja/security.md)。

## ドキュメント

| 領域                   | 読者                                     | 入口                                                                   |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------- |
| ユーザーマニュアル     | エンドユーザ（英語 `en/`・日本語 `ja/`） | [docs/manual/ja/index.md](docs/manual/ja/index.md)                     |
| 開発者ドキュメント     | 開発者（人間／LLM。大部分は日本語）      | [docs/dev/index.md](docs/dev/index.md)                                 |
| トラブルシューティング | エンドユーザ                             | [docs/manual/ja/troubleshooting.md](docs/manual/ja/troubleshooting.md) |

## セキュリティ

pi-studio のデフォルトは素の `pi` CLI に合わせてあるため、CLI に無い安全レイヤーは **off** で出荷し opt-in とする: ファイルツールのアクセスをワークスペースに制限（Workspace Sandbox）、危険なシェルコマンド（`bash`／`powershell` の両方）の実行前確認（Permission Gate）、`.env` / `.git/` / `node_modules/` と pi の `settings.json` への書き込みブロック（Protected Paths）。例外は Project Trust で、CLI 側もゲートしているためデフォルト **on**（workspace の project-scope `.pi/` 資源は明示的な trust 決定（`/trust`）後にのみロード）。ユーザ定義ツールと MCP サーバは sandbox を有効にしてもその対象外のため、開くリポジトリ自体を信頼できるものに限ること。詳細: [docs/manual/ja/security.md](docs/manual/ja/security.md)、設計原則: [docs/dev/architecture.md](docs/dev/architecture.md#security-設計原則)。

## アーキテクチャ

pi-studio は pi SDK (`@earendil-works/pi-coding-agent`) を VS Code Extension Host にインプロセスで組み込む。WebView は `@gigamori/pi-web-ui` の Lit コンポーネントでチャット UI を描画し、型付きプロトコルによる `postMessage` で Extension Host と通信する。

```
Extension Host (Node.js, CJS)          WebView (Browser, IIFE)
┌──────────────────────────┐           ┌──────────────────────────┐
│ extension.ts             │           │ webview-entry.ts         │
│   └─ ChatPanelProvider   │◄─────────►│   ├─ AgentProxy          │
│       ├─ AgentSession    │ postMsg   │   ├─ AgentInterface      │
│       ├─ SessionManager  │           │   │   ├─ MessageList     │
│       ├─ ModelRegistry   │           │   │   ├─ MessageEditor   │
│       ├─ SettingsManager │           │   │   └─ StreamingMsg    │
│       ├─ AuthStorage     │           │   ├─ Command overlay     │
│       └─ ResourceLoader  │           │   └─ Auth settings panel │
└──────────────────────────┘           └──────────────────────────┘
```

詳細なアーキテクチャドキュメント（プロジェクト構造、ビルドシステム、SDK 統合パターン、既知の罠）は [docs/dev/architecture.md](docs/dev/architecture.md) を参照。

## 開発

開発の準備（前提条件、この repo の隣に置く checkout、build と test のコマンド）と貢献ルール（Git 運用、ドキュメント同期ルール）は [docs/dev/contributing.md](docs/dev/contributing.md)。開発者ドキュメントの入口は [docs/dev/index.md](docs/dev/index.md)。

## 依存関係

- `@earendil-works/pi-coding-agent` — SDK: AgentSession, SessionManager, ModelRegistry 等
- `@gigamori/pi-web-ui` — Lit Web コンポーネント: AgentInterface, MessageEditor, MessageList
- `@earendil-works/pi-agent-core` — Agent インターフェース型
- `@earendil-works/pi-ai` — Model 型、ストリーミング
- `lit` — Web コンポーネントフレームワーク
- `lovely-mermaid` — チャットの Mermaid の図を罫線の文字で描く（pi と同じ版）
- `rolldown` — バンドラ（CJS + IIFE 出力）

## ライセンス

MIT。[LICENSE](LICENSE) を参照。拡張が含む第三者 package の license の文は、インストールした拡張の `dist/THIRD-PARTY-NOTICES.txt` にある。
