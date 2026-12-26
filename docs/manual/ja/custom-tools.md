# カスタムツール — 任意のスクリプト・実行バイナリを LLM ツールとして登録する

> English: [en/custom-tools.md](../en/custom-tools.md)

Pi Studio はチャットから **任意のユーザスクリプトや実行バイナリ** をツールとして呼び出せます。Python スクリプト（あるいは Bash / Node / Go バイナリなど）を書き、`tools.yaml` に登録し（ファイルを手で書くか、別リポジトリの `register-pi-tools` skill でスクリプトの YAML フロントマターからビルドします）、`pi.userDefinedTools.enabled` 設定を on にすれば、（`tools.yaml` を読むディスパッチャは Pi Studio に同梱されているので、インストールするものはありません）LLM は `tool_use` 経由でそのスクリプトを直接呼び出せます。

このドキュメントは、TypeScript ソースを変更せずに Pi Studio をユーザツールで拡張したい人向けです。Pi Studio 拡張本体に深く組み込みたい場合は [`tool-template.md`](../../dev/tool-template.md) を参照してください。

**最短の道。** `tools.yaml` を手で書き（[Step 3](#step-3--toolsyaml-をビルド)のオプション C）、`pi.userDefinedTools.enabled` を `true` にし（[Step 4](#step-4--機能を有効化)）、`/reload` を実行して、モデルにそのツールを使うよう頼みます（[Step 5](#step-5--使う)）。Step 1・2 とオプション A・B は、`tools.yaml` を `register-pi-tools` スキルで作るスクリプト向けです。

## 2 つの経路

| 経路                                             | 使う場面                                                                                                      | 工数 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---- |
| **カスタムツール（このドキュメント）**           | すでに持っているスクリプト／バイナリを呼び出したい。TypeScript ビルドや VSIX 再パッケージ不要。               | 軽   |
| [`tool-template.md`](../../dev/tool-template.md) | 進捗ストリーミング、カスタム UI レンダリング、`ExtensionContext` のフル活用、Pi Studio 内部との密結合が必要。 | 重   |

モデルから見ると、どの provider でも、どちらも同じ `request.tools[]` の形になります。違いはツールをパッケージするのが誰か：ディスパッチャ（カスタムツール）か Pi Studio の TypeScript バンドル（テンプレート）かです。

## アーキテクチャ

```
┌─────────────────────────────────────────────────────────────────┐
│  ローカルマシン                                                 │
│                                                                 │
│  ┌──────────────┐   ┌─────────────────┐   ┌──────────────────┐  │
│  │ ユーザ       │ → │ tools.yaml      │ → │ tools-yaml-      │  │
│  │ スクリプト   │   │ （一度ビルド）  │   │ dispatcher       │  │
│  │ + frontmatter│   └─────────────────┘   └────────┬─────────┘  │
│  └──────────────┘                                  │            │
│                              registerTool()        │            │
│                                                    ▼            │
│                                       ┌────────────────────┐    │
│                                       │ pi-studio セッション│    │
│                                       └────────┬───────────┘    │
└────────────────────────────────────────────────┼────────────────┘
                                                 │ tool_use
                                                 ▼
                                       ┌────────────────────┐
                                       │ model provider API │
                                       └────────────────────┘
```

各コンポーネント:

- **ユーザスクリプト** — シェルから spawn できるものなら何でも。例は Python ですが、Bash / Node / Go バイナリ等も同じです。
- **フロントマター** — スクリプト先頭の YAML ブロック。`name` / `description` / `args` の JSON Schema を宣言します。ビルド時に読まれ、ランタイムでスクリプト自身がパースする必要はありません。
- **`tools.yaml`** — [`register-pi-tools` skill がビルドするか、手で書く](#step-3--toolsyaml-をビルド)レジストリ。各スクリプト 1 エントリで `name` / `description` / `input_schema` / `command` を保持します。
- **`tools-yaml-dispatcher`** — 小さい pi 拡張（[`pi-extensions/tools-yaml-dispatcher/`](https://github.com/gigamori/pi-extensions/blob/main/packages/tools-yaml-dispatcher/README_ja.md) にあります）。**Pi Studio に同梱**され、`pi.userDefinedTools.enabled` 設定（デフォルト: off）でゲートされます。有効時、Pi Studio 起動時に `tools.yaml` を読み、有効なエントリごとに `pi.registerTool()` を 1 回呼びます。LLM がそのツール名で `tool_use` を出すと、ディスパッチャは `entry.command` を spawn し、LLM の JSON 引数を stdin に流し、stdout をツール結果として返します。
- **Pi Studio セッション** — 通常のチャットパネル。機能が有効で `tools.yaml` がロードされると、新しいツールが LLM のツール一覧に自動的に現れます。

## 前提条件

- Pi Studio がインストールされていること（この拡張）。ディスパッチャ自体は Pi Studio に同梱されており、`pi.userDefinedTools.enabled` 設定（デフォルト: off）でゲートされます — `pi` CLI も別途のインストール手順も不要です。
- スクリプトの実行系（Python なら `uv` 経由の `uv run`、Node、`go run` など）。
- `register-pi-tools` skill で `tools.yaml` をビルドする場合だけ: `uv` と、skill を置いているリポジトリ [gigamori/ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit) の clone（[Step 3](#step-3--toolsyaml-をビルド) 参照）。Pi Studio には skill も `_tool` ヘルパも含まれません。手で書く `tools.yaml` にはどちらも不要です。

## エンドツーエンドのセットアップ

### Step 1 — スクリプトを書く

スクリプトはどこに置いても構いません。例: `~/scripts/word_count.py`

```python
#!/usr/bin/env python3
import sys
from _tool import args  # register-pi-tools が提供

a = args()
text = a["text"]
print(len(text.split()))
```

`_tool` ヘルパは、[ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit) リポジトリのファイル `skills/register-pi-tools/scripts/_tool.py` です。Pi Studio には含まれないので、`from _tool import args` で見つかるよう、スクリプトと同じフォルダにコピーしてください。このヘルパが、stdin で届く JSON をフロントマターのスキーマに照合し、`dict` として渡してくれます。同じスキーマから `--help` も自動生成されます。argparse コードを書く必要はありません。

`_tool` もフロントマターも無しでも構いません。ディスパッチャはコマンドを起動し、引数を JSON で stdin に書くだけなので、stdin から JSON を読み stdout に答えを出すプログラムなら何でも動きます（下の[オプション C](#step-3--toolsyaml-をビルド)がレジストリを手で書く方法です）。

### Step 2 — フロントマターを付ける

シェバンの直後に YAML フロントマターブロックを追加します。これがツールの名前・説明・パラメータスキーマの **唯一の真実の源** になります。

```python
#!/usr/bin/env python3
# ---
# name: word_count
# description: 文字列の単語数（空白区切り）を数える。
# args:
#   type: object
#   required: [text]
#   properties:
#     text:
#       type: string
#       description: 単語数を数える対象テキスト。
# ---
import sys
from _tool import args

a = args()
text = a["text"]
print(len(text.split()))
```

制約:

- `name` は `^[a-zA-Z0-9_-]{1,64}$`（モデル API のツール名の規則）。アンダースコアとハイフンは可、空白・スラッシュ・ドットは不可。
- `description` は短い 1 行（〜60 文字）。`:` や `{}` を含む場合はダブルクォートで囲みます。
- `args` はそのまま JSON Schema。`type: object` + `properties` + `required` で書きます。引数なしのスクリプトでも空スキーマを宣言: `args: { type: object, properties: {} }`。

argparse → フロントマターの全マッピングは、ai-agent-toolkit リポジトリの [`register-pi-tools` skill](https://github.com/gigamori/ai-agent-toolkit/blob/main/skills/register-pi-tools/SKILL.md) とその[ユーザーガイド](https://github.com/gigamori/ai-agent-toolkit/blob/main/docs/skills/register-pi-tools/USER_GUIDE_ja.md)を参照してください。

### Step 3 — `tools.yaml` をビルド

3 通りです。オプション A・B の `register-pi-tools` skill は Pi Studio には含まれません。別リポジトリ [gigamori/ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit) のフォルダ `skills/register-pi-tools` にあります。リポジトリを 1 回 clone してください（`git clone https://github.com/gigamori/ai-agent-toolkit.git`）。以下で `<toolkit>` はその clone です。

**オプション A（推奨）: Pi Studio のチャットで `register-pi-tools` skill を使う**

フォルダ `<toolkit>/skills/register-pi-tools` を pi の user skills フォルダ `<agent dir>/skills/`（`PI_CODING_AGENT_DIR` で agent dir を移していなければ `~/.pi/agent/skills/`）にコピー（または symlink）します。リポジトリの README が他の agent の skill フォルダに対して示している、コピーか symlink の手順です。そのあとチャットを開き、こう依頼します:

> register-pi-tools skill を使って、`~/scripts/` 配下の Python スクリプトを `~/.pi/agent/tools.yaml` に登録して。

skill はディレクトリを走査し、各スクリプトのフロントマターを検証し、`--help` を実行して起動確認をし、AST 解析でサードパーティ依存を自動検出し、レジストリを書き出します。制約違反（無効な `name` 正規表現など）があればビルドを停止して直すよう促します。

**オプション B: ビルドスクリプトを直接実行**

```bash
uv run --with pyyaml python <toolkit>/skills/register-pi-tools/scripts/build_tools_yaml.py \
  --input-dir ~/scripts/ --output-path ~/.pi/agent/tools.yaml
```

出力例:

```
Wrote 5 tools to /home/user/.pi/agent/tools.yaml (skipped 0)
```

`~/.pi/agent/tools.yaml` を確認します。各エントリは次の形:

```yaml
- name: word_count
  description: 文字列の単語数（空白区切り）を数える。
  input_schema:
    type: object
    required: [text]
    properties:
      text:
        type: string
        description: 単語数を数える対象テキスト。
  command: uv run python /home/user/scripts/word_count.py
```

`command` フィールドは `uv run [--with <pkg> ...] python <abs_path>` として自動生成されます。別のランタイム（Node、Go バイナリ、依存版を固定した Python など）が必要なら、フロントマターの `command:` で上書きできます。

**オプション C: `tools.yaml` を手で書く。** ディスパッチャが要るのは YAML のリストだけで、ファイルの作り方は問いません。各エントリに `name` と `command` が要り、`description`、`input_schema`（JSON Schema。既定は空の object）、`enabled` は省略できます。ディスパッチャは `command` をシェルで起動し、引数を JSON で stdin に書くので、スクリプトに `_tool` ヘルパもフロントマターも要りません:

```yaml
- name: word_count
  description: 文字列の単語数（空白区切り）を数える。
  input_schema:
    type: object
    required: [text]
    properties:
      text: { type: string, description: 単語数を数える対象テキスト。 }
  command: python /home/user/scripts/word_count_stdin.py
```

`/home/user/scripts/word_count_stdin.py` は JSON を自分で読みます（`command` にはビルドと同じく絶対パスを使います）:

```python
import json, sys

text = json.load(sys.stdin)["text"]
print(len(text.split()))
```

レジストリは `~/.pi/agent/tools.yaml`（または `<workspace>/.pi/tools.yaml`、[後述](#toolsyaml-の解決順)）に保存します。skill のビルドは書き出し先のファイルを上書きするので、手で管理するファイルをビルドの出力先にしないでください。

### Step 4 — 機能を有効化

`tools-yaml-dispatcher` は **Pi Studio に同梱**されています — 別途の `pi install` は不要です。単一の設定 **`pi.userDefinedTools.enabled`**（デフォルト: off — 素の `pi` CLI には `tools.yaml` の仕組みが無く、これらを登録するとエージェントのツールセットが CLI と変わるため）でゲートされます。有効な間、Pi Studio はディスパッチャをロードし、解決された `tools.yaml` を読んで有効なエントリを登録します。

off の場合（または on か確認したい場合）:

- **設定** → `pi.userDefinedTools.enabled` を検索、または
- チャットパネルで **`/tools`** を実行 — 機能が無効なら、パネル上部に **Enable** ボタン付きの警告バナーが表示されます。

### Step 5 — 使う

`tools.yaml` が存在し機能が on になったら、チャットパネルで **`/reload`** を実行（またはウィンドウをリロード）してディスパッチャに再読込させます。

Pi Studio のチャットパネルを開いて、LLM に依頼:

> word_count で "hello world from Pi Studio" の単語数を数えて。

LLM は `word_count` で `tool_use` を発行し、ディスパッチャは `uv run python ~/scripts/word_count.py` を spawn し、`{"text":"hello world from pi-studio"}` を stdin に流し、結果（`4`）がチャットに表示されます。呼び出しは `word_count` という名前のツールカードとして表示されます。

## ツールの有効・無効を管理する

![Tools パネル（`/tools`）: tools.yaml のパス、ユーザ定義ツールが無効なときの Enable 警告、ツールごとのチェックボックス、Apply／Cancel](../images/custom-tools-panel.png)

`tools.yaml` を直接編集しなくても、Pi Studio の **Tools パネル** から個別ツールを有効・無効に切り替えられます。

### Tools パネルを開く

2 つの方法があります:

- **スラッシュコマンド**: チャット入力に `/tools` と入力して Enter。
- **VS Code コマンドパレット**: `Pi: Manage Tools` を実行。

どちらも、`pi.userDefinedTools.enabled` が off のときも常に使えます（そのときパネルには、この節の末尾の注に書いた警告が出ます）。

パネルには `tools.yaml` のエントリーごとにチェックボックスが表示されます。上部にファイルパスとスコープ（project / global）が表示されます。

### ツールを無効にする

チェックを外して **Apply** をクリックします。Pi Studio は `tools.yaml` の該当エントリに `enabled: false` を書き込み、セッションをリロードします。LLM にはそのツールが見えなくなります。

### ツールを再有効化する

チェックを入れて **Apply** をクリックします。Pi Studio は `enabled: false` フィールドを削除し（デフォルトは on：フィールド不在はツール有効を意味します）、リロードします。

### Apply はバッチ処理

チェックボックスの変更はすべて 1 回のクリックでまとめて確定されます。**Cancel** でペンディング変更を破棄できます。

### 手動編集

`tools.yaml` に直接 `enabled: false` を書くこともできます:

```yaml
- name: word_count
  description: Count whitespace-separated words in a string.
  input_schema: { type: object, properties: { text: { type: string } } }
  command: uv run python ~/scripts/word_count.py
  enabled: false
```

`enabled` が無いか `enabled: true` なら有効です。手動編集後は `/reload` を実行してください。

> **注意**: Tools パネルはユーザー定義ツール機能（`pi.userDefinedTools.enabled`）が on である必要があります。off の場合、パネル上部に **Enable** ボタン付きの警告バナーが表示されます。off でも yaml の読み取り・編集は可能ですが、機能を有効化するまでどのエントリも反映されません。

## ツールの更新

スクリプトのフロントマターを変えたり、新しいスクリプトを追加したら、`tools.yaml` を再生成します:

```bash
uv run --with pyyaml python <toolkit>/skills/register-pi-tools/scripts/build_tools_yaml.py \
  --input-dir ~/scripts/ --output-path ~/.pi/agent/tools.yaml
```

その後 **Pi Studio のチャットパネル内で** `/reload` を実行して、ディスパッチャに `tools.yaml` を再読み込みさせます。エディタの再起動は不要。（ディスパッチャはファイル監視をしません。`/reload` またはセッション再起動でのみ反映されます）。

スクリプト本体だけ変更（フロントマター変更なし）の場合、再ビルドは不要です。ディスパッチャは呼び出しごとにスクリプトを spawn し直します。

## tools.yaml の解決順

ディスパッチャは `tools.yaml` を以下の順で探し、最初にヒットしたものだけを使います:

1. `<workspace>/.pi/tools.yaml` — **project** スコープ（primary ワークスペースルート）
2. `<agentDir>/tools.yaml` — **global** スコープ（ユーザ。`agentDir` の既定は `~/.pi/agent` で `PI_CODING_AGENT_DIR` 設定時はそちらに従う）

Pi Studio ではプロジェクトローカルファイルは **session cwd（primary ワークスペースルート）** を基準に解決されます。これは file ツールや sandbox と同じアンカーで、Extension Host の `process.cwd()` ではありません。特定のリポジトリで作業中だけ存在させたいツールはプロジェクトローカル形式を使います。

### project スコープの tools.yaml

プロジェクトローカルの `<workspace>/.pi/tools.yaml` は **Project Trust**（`pi.projectTrust.requireExplicitTrust`、既定 on）で gate されます。未信頼 workspace ではロードされず（解決は user-global へフォールスルー）、`/tools` パネルにもそのエントリは出ません。`/trust` コマンド（または **Pi: Trust Workspace**）で信頼を付与すると、window 再起動なしで有効な全エントリが自動登録されます。決定は `~/.pi/agent/trust.json` に保存され `pi` CLI と共有されます。ゲートを off にすると project tools.yaml をどの workspace でもロードします。

ユーザグローバルの `<agentDir>/tools.yaml` は workspace の信頼状態に関わらず常に trusted・常にロードされます。

> セキュリティ注記: ユーザ定義ツールは任意のシェルコマンドを実行し、workspace sandbox の**対象外**です（[architecture.md](../../dev/architecture.md) の Security 参照）。project の `tools.yaml` は、workspace を信頼したときだけロードされ（[project スコープの tools.yaml](#project-スコープの-toolsyaml)）、global のものは常にロードされます。自分が管理するリポジトリのみを開いてください。

## 出力の扱い

- ディスパッチャはスクリプトの stdout をそのまま `tool_result.content` として返します。
- stdout が 50 KB または 2000 行を超えると末尾切り詰め（tail truncation）になります。完全な出力は `os.tmpdir()` に保存され、切り詰め結果にパスが含まれるので、LLM は標準の `read` ツールで読み取れます。
- 非ゼロ exit、spawn 失敗、abort（LLM のキャンセル）は LLM 視点で `isError: true` になります。stderr もエラーペイロードに含まれます。

## 制限事項

- スクリプト 1 本につきツール 1 個。複数ツールでヘルパコードを共有したい場合は、ヘルパを `_module.py` に切り出して各スクリプトから import します。
- スクリプトの環境変数は Pi Studio 拡張ホストから継承されます。別の `PATH` や `PYTHONPATH` が必要なら、フロントマターの `command:` で設定します（例: `command: env FOO=bar uv run python /abs/path/script.py`）。
- ディスパッチャは activation または `/reload` 時にしか `tools.yaml` を読みません。ファイル監視はしません。
- ツールの `name` は、モデル API により `^[a-zA-Z0-9_-]{1,64}$`。違反するとビルドが停止します。

## トラブルシューティング

| 症状                                                                             | 想定原因                                                | 対処                                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| ツールが LLM に渡らず、`/tools` パネルに **Enable** ボタン付きの警告バナーが出る | `pi.userDefinedTools.enabled` 設定が off                | 設定を有効化（設定 UI、または `/tools` パネルの **Enable** ボタン）してから `/reload` を実行 |
| Tool spawn が `command not found` で失敗                                         | `command:` が指すバイナリがディスパッチャの PATH に無い | 絶対パスを使う、または `command: env PATH=/extra:$PATH ...` で PATH を補う                   |
| Tool が `unknown field 'foo'` を返す                                             | LLM が `args` スキーマ外の引数を送った                  | スキーマに追加するか、description を厳密にして LLM の幻覚を抑える                            |
| ビルドが `name 'X' violates ^[a-zA-Z0-9_-]{1,64}$` で停止                        | フロントマター `name` に無効文字                        | ドット・空白を `_` または `-` に置換                                                         |

`Pi: Debug Info` では、ディスパッチャが読み込まれているかを確かめられません。`Loaded:` の行は拡張の個数で、そのあとに拡張ごとに 1 行（ソースパスとコマンド）が続き、名前は出ません。

## 関連ドキュメント

- [`tool-template.md`](../../dev/tool-template.md) — TypeScript 経路。`ExtensionContext` のフル活用、カスタムレンダリング、進捗ストリーミング込みでツールを Pi Studio 拡張本体に組み込む。
- [`pi-extensions/tools-yaml-dispatcher/README_ja.md`](https://github.com/gigamori/pi-extensions/blob/main/packages/tools-yaml-dispatcher/README_ja.md) — ディスパッチャの実装詳細、ライフサイクル、エラーハンドリング。
- ai-agent-toolkit リポジトリの [`register-pi-tools` ユーザーガイド](https://github.com/gigamori/ai-agent-toolkit/blob/main/docs/skills/register-pi-tools/USER_GUIDE_ja.md)と [`SKILL.md`](https://github.com/gigamori/ai-agent-toolkit/blob/main/skills/register-pi-tools/SKILL.md) — 各スクリプトの移行手順、argparse マッピング、依存自動検出。
- [`architecture.md`](../../dev/architecture.md) — Pi Studio 内部アーキテクチャ、ビルドシステム、SDK 統合パターン。
