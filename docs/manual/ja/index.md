# Pi Studio ユーザーマニュアル

> English: [en/index.md](../en/index.md)

Pi Studio は、VS Code のサイドバーのチャットパネルに AI コーディング[エージェント](glossary.md#エージェント)を置く拡張機能です。やりたいことを普通の言葉で伝えると、エージェントがプロジェクトのファイルを読んで検索し、編集し、コマンドを実行して、その各ステップをチャットに表示します。オープンソースのコーディングエージェント [pi](https://github.com/earendil-works/pi) を土台にしていて、認証・モデル・設定には pi 自身のファイルを使います。ここで設定したことは、pi のコマンドラインツールでもそのまま使えます。

エージェントは、プロジェクトのファイルを変え、コマンドを実行できます。安全のための機能の多くは、あなたが on にするまで off です。詳しくは [security.md](security.md) を参照してください。

このマニュアルは Pi Studio を使う人向けです。開発者向けドキュメントは [../../dev/](../../dev/index.md)、プロジェクト概要は [../../../README_ja.md](../../../README_ja.md) にあります。知らない言葉は[用語集](glossary.md)で調べられます。

## 最初に読む

1. [quickstart.md](quickstart.md) — エンジニアでない人向けの近道。準備、モデルとの対話、スキル、プロジェクトとモード、スマホからの利用、便利な機能。
2. [getting-started.md](getting-started.md) — 拡張のインストール、チャットを開く、サインイン、モデル選択、最初のメッセージ送信。
3. [authentication.md](authentication.md) — [provider](glossary.md#provider) へのサインインと [API キー](glossary.md#api-キーと-oauth)の入力。自分の PC のモデルを使うときは [providers.md](providers.md) を参照。
4. [chat.md](chat.md) — チャットパネルの日常の使い方。
5. [chat-screen.md](chat-screen.md) — チャット画面の各部分の名前、出る条件、動作。
6. [glossary.md](glossary.md) — このマニュアルで使う言葉の短い定義。

## Pi Studio でできること

「既定」の列は、Pi Studio をインストールしただけで、その機能が使えるかどうかを示します。off の機能には、on にする設定があります。設定名はそのページに書いてあります。

| できること                                                                                                                                                                                         | 既定                            | ページ                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| サイドバーかエディタのタブでエージェントと話す（[画面の各部分](chat-screen.md)）。ファイルの添付、`@` でファイル、`/` で[スラッシュコマンド](glossary.md#スラッシュコマンド)、`!` でシェルコマンド | on                              | [chat.md](chat.md)                                                                                                           |
| 会話を保存し、再開・[フォーク・枝分かれ](glossary.md#フォーク)、新しいセッションへの引き継ぎをする                                                                                                 | on                              | [sessions.md](sessions.md)                                                                                                   |
| git の[チェックポイント](glossary.md#チェックポイント)で、ファイルを前の状態に戻す                                                                                                                 | off                             | [checkpoint.md](checkpoint.md)                                                                                               |
| provider にサインインする、自分の PC のモデルサーバを使う                                                                                                                                          | on                              | [authentication.md](authentication.md)、[providers.md](providers.md)                                                         |
| Claude Agent SDK 経由で Claude を使う                                                                                                                                                              | off                             | [claude-agent-provider.md](claude-agent-provider.md)                                                                         |
| エージェントに計画をチェックリストで書かせ、始める前に確かめる                                                                                                                                     | off                             | [todolist.md](todolist.md)                                                                                                   |
| 仕事を[別のエージェント](glossary.md#サブエージェントと子セッション)に任せる                                                                                                                       | off                             | [subagent.md](subagent.md)                                                                                                   |
| 書いておいた手順を [skill](glossary.md#skill) として実行する、保存した定型文を 1 つのコマンドで送る                                                                                                | on                              | [skills.md](skills.md)                                                                                                       |
| 外部のツールサーバ（[MCP](glossary.md#mcp)）をつなぐ、モデルに複数のツールを 1 本のスクリプトで呼ばせる（[codemode](glossary.md#codemode)）                                                        | off                             | [mcp.md](mcp.md)、[codemode.md](codemode.md)                                                                                 |
| 自分のスクリプトを[ツール](glossary.md#ツール)として追加する                                                                                                                                       | off                             | [custom-tools.md](custom-tools.md)                                                                                           |
| [pi パッケージ](glossary.md#pi-パッケージ)（[拡張](glossary.md#拡張)・[skill](glossary.md#skill)・[prompt template](glossary.md#prompt-template)）をインストールする                               | on                              | [packages.md](packages.md)                                                                                                   |
| [プロジェクト](glossary.md#taskflow-とプロジェクト)とタスクを管理し、カンバンボードで見る、[ターン](glossary.md#ターン)ごとに [mode と role](glossary.md#mode-と-role) を選ぶ                      | off                             | [taskflow.md](taskflow.md)、[kanban.md](kanban.md)、[role-mode.md](role-mode.md)                                             |
| この機械の[事実](glossary.md#環境の事実)をエージェントに伝える、特定のモデルだけに追加の指示を与える                                                                                               | on ／ 自分でファイルを書く      | [env-preamble.md](env-preamble.md)、[model-prompts.md](model-prompts.md)                                                     |
| エージェントへの常時の指示をファイルで与える: [`AGENTS.md`](glossary.md#agentsmd-とコンテキストファイル)、フォルダごとの `AGENTS.md`、一部のファイルだけに効く規則                                 | `AGENTS.md` は on ／ ほかは off | [context-files.md](context-files.md)                                                                                         |
| 使用量の上限が解除された後、自動で続きを進める                                                                                                                                                     | off                             | [usage-limit-resume.md](usage-limit-resume.md)                                                                               |
| エージェントが答える前に調べる、ページの[ナレッジベース](glossary.md#ナレッジベース)を持つ                                                                                                         | off                             | [llm-wiki.md](llm-wiki.md)                                                                                                   |
| エージェントが触れる範囲を限り、危ないコマンドは先に確かめる                                                                                                                                       | おおむね off                    | [security.md](security.md), [security-shell-review.md](security-shell-review.md)、[setup.md](setup.md)                       |
| チャットを Web ブラウザで使う、チームのメンバーに使わせる                                                                                                                                          | off                             | [browser-access.md](browser-access.md)、[security-browser-access.md](security-browser-access.md)、[web-host.md](web-host.md) |

## やりたいこと

| やりたいこと                                                                                 | 読むページ                                                          |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Pi Studio を入れて、最初のメッセージを送る                                                   | [getting-started.md](getting-started.md)                            |
| Anthropic・OpenAI・GitHub Copilot・Google などの provider にサインインする、API キーを入れる | [authentication.md](authentication.md)                              |
| 自分の PC のモデル（Ollama・LM Studio・vLLM・llama.cpp）を使う                               | [providers.md](providers.md)                                        |
| モデルや、考える量を変える                                                                   | [chat.md](chat.md#モデルの選択)、[chat.md](chat.md#thinking-レベル) |
| ファイルを添付する、実行中の応答に指示を足す、結果をコピーする                               | [chat.md](chat.md)                                                  |
| チャット画面のボタン・行・数字が何かを知る                                                   | [chat-screen.md](chat-screen.md)                                    |
| 前の会話を続ける・分ける・片付ける                                                           | [sessions.md](sessions.md)                                          |
| エージェントが変えたものを元に戻す                                                           | [checkpoint.md](checkpoint.md)                                      |
| 先に計画を立てさせ、同意してから実行させる                                                   | [todolist.md](todolist.md)                                          |
| 仕事を別のエージェントに任せる                                                               | [subagent.md](subagent.md)                                          |
| エージェントが必ず守る指示（`AGENTS.md`、規則）を書く                                        | [context-files.md](context-files.md)                                |
| 自分の手順を skill にする、よく使う定型文を保存する                                          | [skills.md](skills.md)                                              |
| エージェントが触れる範囲を限る、危ないコマンドを止める                                       | [security.md](security.md)、[setup.md](setup.md)                    |
| シェルコマンドをどう判定させるか、どのモデルに判定させるかを選ぶ                             | [security-shell-review.md](security-shell-review.md)                |
| 外部のツール（MCP サーバ）をつなぐ                                                           | [mcp.md](mcp.md)                                                    |
| エージェントが検索できるナレッジベースを持つ                                                 | [llm-wiki.md](llm-wiki.md)                                          |
| プロジェクトとタスクを管理する                                                               | [taskflow.md](taskflow.md)、[kanban.md](kanban.md)                  |
| チャットをブラウザで使う、チームのメンバーに使わせる                                         | [browser-access.md](browser-access.md)                              |
| 入れたブラウザに何ができるか、メンバーのセッションが何を読み・書き・実行できるかを知る       | [security-browser-access.md](security-browser-access.md)            |
| 知らない言葉を調べる                                                                         | [glossary.md](glossary.md)                                          |
| 最初から何が動いているか、モデルがどのツールを呼べるかを知る                                 | [defaults-and-tools.md](defaults-and-tools.md)                      |
| 設定を変える                                                                                 | [settings.md](settings.md)                                          |
| うまく動かない                                                                               | [troubleshooting.md](troubleshooting.md)                            |

## ガイド

### チャットを使う

- [chat.md](chat.md) — メッセージの送信、実行中の応答への追加、ファイル添付、コマンド、コピーと検索、キーボードショートカット。
- [chat-screen.md](chat-screen.md) — チャット画面の各部分（タブ、タイムライン、ツールバー、ステータスバー、オーバーレイ）と、それぞれの表示内容と出る条件。
- [sessions.md](sessions.md) — [セッション](glossary.md#セッション)の開始・再開・フォーク・インポート・エクスポート・[compact](glossary.md#圧縮)、セッションダッシュボード。
- [checkpoint.md](checkpoint.md) — 作業ツリーの状態を保存し、復元する。
- [todolist.md](todolist.md) — エージェントのチェックリストと、実行前の計画の承認。

### モデルをつなぐ

- [authentication.md](authentication.md) — `/auth` パネル: バッジの意味、API キー、OAuth サインイン、認証情報の保存先。
- [providers.md](providers.md) — `/providers` パネル: モデルサーバを足す、[`models.json`](glossary.md#pi-の設定ファイル) を JSON の手編集なしで編集する、組み込みの llama.cpp provider。
- [claude-agent-provider.md](claude-agent-provider.md) — Claude Agent SDK 経由で Claude を使う。
- [model-prompts.md](model-prompts.md) — 指定した provider やモデルを選んでいる間だけ足す指示。

### エージェントにもっとさせる

- [subagent.md](subagent.md) — 別のセッションで動くサブエージェントに仕事を任せる。
- [mcp.md](mcp.md) — MCP サーバをつなぎ、そのツールをモデルに渡す。
- [codemode.md](codemode.md) — モデルにツールを呼ぶスクリプトを書かせる。
- [skills.md](skills.md) — skill と prompt template: 置き場所、実行のしかた、専用のセッションで動く skill。
- [custom-tools.md](custom-tools.md) — 手持ちのスクリプトやプログラムをツールとして登録する。
- [packages.md](packages.md) — pi パッケージのインストール・一覧・削除・更新。
- [context-files.md](context-files.md) — `AGENTS.md`、サブフォルダの `AGENTS.md`、rules directory。
- [env-preamble.md](env-preamble.md) — Pi Studio がモデルに伝えるこの機械の事実と、それを変える・止める方法。
- [llm-wiki.md](llm-wiki.md) — エージェントが検索する Markdown ページのナレッジベース。作る・尋ねる・見る。
- [taskflow.md](taskflow.md) — プロジェクトとタスクをファイルで管理し、取り組んでいるプロジェクトの文脈をエージェントに渡す。
- [kanban.md](kanban.md) — [taskflow](glossary.md#taskflow-とプロジェクト) プロジェクトのタスクボード。
- [role-mode.md](role-mode.md) — ターンごとの mode と role の選択。
- [usage-limit-resume.md](usage-limit-resume.md) — 使用量の上限が解除された後に、自動で再開する。

### 安全に使う

- [setup.md](setup.md) — `Pi: Setup`: ガードやそのほかの選択を順に設定する案内。書き込む前に diff を見せ、確認を取ります。
- [security.md](security.md) — [Project Trust](glossary.md#project-trust)、[Workspace Sandbox](glossary.md#workspace-sandbox-と許可パス)、[Permission Gate](glossary.md#permission-gate)、[Protected Paths](glossary.md#protected-paths) などの安全機能。
- [security-shell-review.md](security-shell-review.md) — [Shell Review](glossary.md#shell-review) の詳細: 2 つの判定方式の違いと共通点、使うモデル、限界。

### ブラウザで使う

- [browser-access.md](browser-access.md) — [Power access](glossary.md#power-access)（あなたがブラウザで使う）と [Restricted access](glossary.md#restricted-access)（チームのメンバーが、あなたの [Caddy](glossary.md#caddy) とサインインを通して使う）。
- [security-browser-access.md](security-browser-access.md) — Browser Access の安全: 鍵の仕組み、サインインしたブラウザにできること、[Restricted access](glossary.md#restricted-access) が制限するもの、その監査が記録するもの。
- [web-host.md](web-host.md) — 別プロセスの Web ホスト。VS Code なしでチャットをブラウザに表示します。

## リファレンス

- [settings.md](settings.md) — すべての `pi.*` 設定と設定パネル。
- [defaults-and-tools.md](defaults-and-tools.md) — 最初から動くものと、モデルが呼べるツール。
- [cli-differences.md](cli-differences.md) — pi CLI と Pi Studio のコマンド挙動の違い。
- [glossary.md](glossary.md) — このマニュアルで使う言葉。

## 困ったとき

- [troubleshooting.md](troubleshooting.md) — ログの場所と、うまく動かないときの対処。
