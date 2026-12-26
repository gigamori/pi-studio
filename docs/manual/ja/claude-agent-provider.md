# Claude Agent Provider（pi-claude-agent-sdk）

> English: [en/claude-agent-provider.md](../en/claude-agent-provider.md)

この provider を使うと、Claude のサブスクリプションか Anthropic の API キーを、Pi Studio のモデルとして使えます。内部では、pi のモデル呼び出しを **Claude Agent SDK**（`claude` プログラム）経由で送る custom **pi provider** を登録し、Claude を素の pi モデルとして駆動します。pi 自身の system prompt とツールを使い、SDK の Claude Code 挙動は無効で、ツールは pi が実行します。拡張は Pi Studio に同梱されるため、別途 `pi install` は不要です。既定では無効で、[前提](#前提)を満たしたうえで **`pi.claudeAgentSdk.enabled`** 設定で有効にします。SDK の JavaScript は拡張に含まれない。provider が有効な間、Pi Studio は SDK が無いときに npm registry から取得する（[Claude Agent SDK の取得](#claude-agent-sdk-の取得)）。

## 前提

provider を使う前に、次を済ませてください。最初の 2 つは Pi Studio の外で行います。

1. **`claude` バイナリを入れる。** VSIX には**同梱されません**（ライセンスとサイズのため）。自分でインストールします。
2. **サインインする。次のどちらか。** Claude Code ログイン（Pro または Max のサブスクリプション。この場合 `ANTHROPIC_API_KEY` は設定しません）、または環境の `ANTHROPIC_API_KEY`。
3. **provider を有効にする。** `pi.claudeAgentSdk.enabled` を `true` にして `/reload` を実行します（[設定](#設定)）。
4. **モデルを選ぶ。** `/model` を開き、`pi-claude-agent-sdk/…` のモデルを選びます（[モデル](#モデル)）。

この provider は、資格情報を読まず、保存せず、送りもしません。起動された `claude` が自分でサインインするので、すでに `claude` でログイン済みなら、そのログインがそのまま使われ、ここで追加の設定は要りません。Pi Studio が動いている環境は `claude` にそのまま渡されます。そのため、そこに `ANTHROPIC_API_KEY` が設定されていると、それが `claude` に届き、リクエストはサブスクリプションではなく API キーの利用として課金されます。Pro または Max のサブスクリプションを使うときは、未設定にしてください。このサインインは `/auth` とは別です。`/auth` でサインインしても、`claude` はサインインされません。

バイナリかサインインが欠けていると、モデルは表示されますが、メッセージの送信は失敗します。そのとき会話は、理由を示すエラーで終わります（下の画像は、バイナリが無いときの表示です）。Pi Studio は、`pi-claude-agent-sdk:` で始まり同じ理由を添えた警告も出します。出る場所は VS Code の通知で、ブラウザのページから送ったメッセージなら、そのページの通知です。これとは別に、Pi Studio がバックグラウンドで Claude のモデル一覧を取得できなかったとき（バイナリかサインインが欠けている、または要求がタイムアウトした）は、`pi-claude-agent-sdk: Failed to fetch Claude models` で始まる警告が出ます。原因を直してから、もう一度送ってください。

![PATH に `claude` が無いまま送ったメッセージ: タイムラインに「Claude native binary not found for win32-x64. Install Claude Code (so 'claude' is on PATH) or the @anthropic-ai/claude-agent-sdk platform package, or set CLAUDE_CODE_EXECUTABLE.」というエラーが出る](../images/claude-agent-missing-binary.png)

## モデル

![「claude」で絞ったモデルセレクター: PI-CLAUDE-AGENT-SDK のグループに `default`、`opus`、`fable`、`sonnet`、`haiku` が、コンテキストサイズと reasoning バッジ付きで並ぶ（出ている一覧は、この画像に使ったアカウントのもの）](../images/claude-agent-model-picker.png)

有効化すると `pi-claude-agent-sdk/*` モデルがモデルセレクタ（`/model`）に表示される。一覧は Claude
Agent SDK から取得するため固定ではなくアカウントに追従する。通常は `default` / `sonnet` / `haiku`
に加えて、プランが提供するモデルが並ぶ。

## thinking レベル

![Claude Agent モデル `opus` の thinking レベルピッカー: Minimal、Low、Medium、High、Extra High、Max が並び、Off は無い](../images/claude-agent-thinking-picker.png)

thinking レベルの picker（[chat.md](chat.md) 参照）はこの provider の全モデルで機能するが、選べる
レベルはモデルごとに異なる。provider が「選択中のモデルが実際に何をサポートするか」を SDK に問い
合わせて決めているため。

- `xhigh` と `max` は、その reasoning effort をサポートすると報告されたモデルにのみ表示される。
  非対応モデルは `high` までとなる。
- thinking を無効化できないモデル（現時点では Fable、Opus 5.5、Opus 5.6、Sonnet 5.5、Haiku 5.5。これらに解決
  されている間は `default`・`opus`・`sonnet`・`haiku` も含む）では `off` が非表示になる。選んでも何も起きない設定を
  黙って無効なまま残さず、レベルごと除外している。このようなモデルで最も浅い設定は `minimal`。
- reasoning effort の制御を持たないモデル（Haiku 4.5）でも全レベルが有効。レベルは effort ではなく
  thinking のトークン予算に変換される。

レベルを指定しない内部的な単発呼び出し（バックグラウンドの分類処理など）は thinking 無効で実行され、
高速に保たれる。ただし thinking を無効化できないモデル（上記）では、CLI がこの設定を adaptive thinking
に置き換えて独自の effort を補うため、この高速化は得られない。

`~/.claude/settings.json` にある Claude Code 自身の thinking 設定（`alwaysThinkingEnabled`,
`effortLevel`）は読み込まれない。この provider はデフォルトで Claude Code の設定から隔離されるため、
pi 側のレベルのみが入力となる。

## 設定

`pi.claudeAgentSdk.enabled`（既定 `off`）が provider を有効にします。VS Code 設定で `true` にし、`/reload` を実行します。有効にすると、モデルセレクタに `pi-claude-agent-sdk/*` のモデルが出ます。以下のほかの設定は、モデル呼び出しのたびに読まれ、`/reload` は要りません。

VS Code の設定画面で `pi.claudeAgentSdk.entrypoint` を検索する。`/settings` → **VS Code settings** →
**claudeAgentSdk** からも編集できる。`claude` に渡す `CLAUDE_CODE_ENTRYPOINT` を指定し、空欄・不正値は
既定値の `my-ps10` になる。ワークスペースの設定では上書きできず、保存先は VS Code のユーザー設定だけ。
以前 Pi の `~/.pi/agent/settings.json` に値を設定していた場合、Pi Studio で引き続き使うには VS Code 側にも設定する。
Pi CLI は `~/.pi/agent/extensions/claude-agent-sdk/config.json` の `entrypoint` を読み（ユーザーのファイルだけ。
ワークスペースのファイルの同じキーは無視される）、Pi Studio はそのファイルを書き換えない。`settings.json` の
旧 `claudeAgentSdkProvider` ブロックは Pi CLI も読まなくなった。変更は次のモデル・Web ツール呼び出しから効き、必要なら常駐プロセスを作り直す。
次回のモデル一覧取得にも使われるが、保存だけでは一覧を再取得しない。

下表の provider 設定は VS Code の設定で行う。モデル呼び出しのたびに読まれるので、変更は `/reload` なしで反映される。

| 設定                                | 既定値 | 効果                                                                                                                                |
| ----------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pi.claudeAgentSdk.residentSession` | `on`   | `on`: pi セッションごとに `claude` プロセスを 1 つ保ち、新しい分だけを送る。`off`: 呼び出しごとにプロセスを起動し、履歴全体を送る。 |
| `pi.claudeAgentSdk.promptCacheTtl`  | `auto` | prompt cache の TTL: `auto`（CLI が決める）、`1h`、`5m`。使われていない常駐プロセスを残す時間もこれで決まる。                       |
| `pi.claudeAgentSdk.settingSources`  | `[]`   | 読み込む Claude Code の設定ソース（`user` / `project` / `local`）。空なら完全に隔離される。machine スコープ。                       |
| `pi.claudeAgentSdk.strictMcpConfig` | `true` | `~/.claude.json` / `.mcp.json` の MCP サーバを無視し、pi のツールだけを提示する。machine スコープ。                                 |
| `pi.claudeAgentSdk.webTools`        | `auto` | Web ツール `claude_web_search` / `claude_web_fetch`：`auto`、`confirm`、`off`。machine スコープ。[Web ツール](#web-ツール)を参照。  |

- 表にある VS Code 設定は、CLI の `pi` が使う `settings.json`（`<agentDir>/settings.json`、
  `<cwd>/.pi/settings.json`）の対応するキーに優先する。VS Code の既定値も渡されるので、Pi Studio では
  それらのキーを `settings.json` だけで変更しても効かない。
- `settings.json` の `packages:` に `@gigamori/pi-claude-agent-sdk` があっても、Pi Studio は同梱の写し（これらの設定を読む）
  を使い、`packages:` の写しの provider 登録は無視する。
- `settingSources` と `strictMcpConfig` は Claude Code 設定からの隔離を緩めるため、machine スコープにしている。
  ワークスペースの `.vscode/settings.json` からは変更できない。
- 隔離が緩むのは信頼済みのワークスペースだけである（[security.md](security.md) の Project Trust を参照）。
  pi が信頼していないワークスペースと、pi のセッションに結び付かない呼び出しでは、provider が
  `settingSources` から `project` と `local` を外し、`strictMcpConfig` を有効にする。そのため `claude` は、その project の
  `.claude/` の設定と `.mcp.json` も、`~/.claude.json` の MCP サーバも読まない。`claude` はセッションの作業
  ディレクトリ（信頼を確かめたフォルダ）で動く。
- 環境変数 `PI_CLAUDE_AGENT_SDK_RESIDENT=off`（常駐を強制的に off にする）、`PI_CLAUDE_AGENT_SDK_RESIDENT_STATS`、
  `PI_CLAUDE_AGENT_SDK_FLAT_WAIT` は引き続き効く。
- 各値の詳しい挙動（wire 上の cache TTL、常駐セッションが flattened に戻る条件）は
  [パッケージの README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#configuration) を参照。

## Web ツール

`pi-claude-agent-sdk` パッケージは、選択中の Claude モデルに対して Claude Code 組み込みの WebSearch / WebFetch を実行する pi ツール `claude_web_search` / `claude_web_fetch` を提供する。呼び出しのたびに、別の `claude` クエリが 1 つ走る。ツールが返す内容とクエリの制限は[パッケージの README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#web-tools)を参照。

Pi Studio は、`pi.claudeAgentSdk.enabled` が on で、`pi-claude-agent-sdk/*` のモデルを選んでいるときに、これらを提示する。

- **チャットセッション**：provider が on のときに開いたタブには 2 つとも出る。provider を on にした時点ですでに読み込まれていたタブには、作り直されたときに出る。`/reload` は、変更の前に読み込まれた開いているタブをすべて作り直す（処理中のタブは処理が終わってから）。閉じて開き直すか、ウィンドウを再読み込みしても出る。別の provider のモデルを選ぶと隠れ、Claude のモデルに戻すと再び出る。ツール一覧は、メッセージを送る直前とターンの開始時に整えられる。
- **サブエージェント／skill-fork の子**：provider の拡張は既定ですべての子に読み込まれるので、Claude のモデルで動く子はツールを使える。`tools:` / `allowed-tools:` のリストを持つ子は、そのリストに `WebSearch` / `WebFetch`（または `claude_web_search` / `claude_web_fetch`）を書いたときだけ使える。`extensions:` のリストからパッケージを外した子は使えない。ただし、ツールのリストに `WebSearch` / `WebFetch` を書いていれば、パッケージが足し戻される。

提示するかどうかは `pi.claudeAgentSdk.webTools` で決まる。

| 値        | 効果                                                                                                                         |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `auto`    | 提示し、確認なしで実行する（既定値）。                                                                                       |
| `confirm` | 提示する。fetch のたびにチャットパネルで確認する。子にはダイアログがないので、子の fetch は拒否される。search は実行される。 |
| `off`     | チャットセッションでも子でも提示しない。                                                                                     |

- この設定はターンと呼び出しのたびに読まれるので、変更は `/reload` なしで反映される。
- machine スコープにしている。ワークスペースの `.vscode/settings.json` から、利用者の `off` / `confirm` を解除することはできない。ただし、ワークスペースがツールを有効にすること自体は防げない。`pi.claudeAgentSdk.enabled` と既定のモデルは window スコープなので、provider を on にして Claude のモデルを選ぶワークスペースでは、既定の `auto` のままツールが出る。これを防ぐには、ユーザ設定で `off` か `confirm` にする。
- CLI の `pi` が使う `settings.json` の `webTools` を置き換える。Pi Studio では `settings.json` にだけ書いた値は効かない。どの子がパッケージを読み込むかの判定にも効かない。
- ツールは別の `claude` プロセスからネットワークへ出る。Pi Studio のガードはこれを審査しない。[security.md](security.md#claude-の-web-ツールはネットワークに出る)を参照。

## Codemode

[Codemode](codemode.md) は pi の `codemode` ツールで、この provider の機能ではなく、ここで設定するものもない。

- **ツールは他のツールと同じ経路で Claude に届く。** provider は、pi がそのリクエストに宣言したツールを、`mcp__cc__<name>` という名前の in-process の MCP ツールとして Claude に提示する。`codemode` は `mcp__cc__codemode` として見える。呼び出しはこの provider のすべてのツールと同じく pi が実行し、script を実行するのは `claude` プロセスではない。
- **script が呼ぶツールは pi の中で動く。** モデルが直接呼ぶ場合と同じ pi のツール経路を通るので、ガードが効く（[security.md](security.md#codemodepicodemodeenabledデフォルト-無効)）。`claude` プロセスから見えるのは `codemode` の 1 回の呼び出しだけである。provider の[ツール結果の ledger](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#tool-result-ledger)は、入れ子の呼び出しを記録しない。
- **`codemode.mode: only` と Claude のツール一覧。** pi は他の `direct` ツールの宣言をすべてのリクエストから外すので、Claude に提示されるのは `mcp__cc__codemode` だけで、ほかの `direct` ツールは、`claude_web_search` と `claude_web_fetch` も含めて提示されない。script は active なツールなら引き続き呼べるので、この 2 つも呼べる。`on` なら宣言は残る。
- **ツール集合が変わると新しい `claude` セッションが始まる。** `pi.claudeAgentSdk.residentSession` が `on` のとき、provider は `claude` プロセスを延長する前にツール集合（各ツールの名前・説明・パラメータ）を比べる。`codemode.mode` を変えるとこの集合が変わる。`only` は他の宣言を外し、呼び出せるツールを列挙する `codemode` の説明も書き換えるからである。次の呼び出しでは、履歴全体を渡して新しいプロセスを始め、event log に `config:tools` と記録される（[パッケージの README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#extending-and-falling-back)）。

## Claude Agent SDK の取得

provider は、Anthropic の npm パッケージ `@anthropic-ai/claude-agent-sdk`（Claude Agent SDK）を通して Claude を駆動する。Pi Studio の VSIX には SDK の JavaScript が入っていない。`pi.claudeAgentSdk.enabled` が on の間、Pi Studio は自分がビルドされた版の SDK を、バックグラウンドで 1 回だけ取得し、拡張のグローバルストレージに置く。`claude` バイナリは別の話で、取得されることはない（[前提](#前提)）。

SDK は Anthropic の物で、Pi Studio には含まれない。Anthropic は SDK を自身の条件で提供しており（SDK の `LICENSE.md` は [Anthropic の法的な取り決め](https://code.claude.com/docs/en/legal-and-compliance)を指す）、その条件は Pi Studio の MIT license の外にある。Pi Studio で取得しても、手で置いても、これは変わらない。

| 項目         | 内容                                                                                                                                                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 通信先       | HTTPS で `registry.npmjs.org`、または `pi.claudeAgentSdk.registry` に設定した registry。要求は 1 回で、`<registry>/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-<version>.tgz`。あなたや workspace の情報は送らない。`User-Agent` は `pi-studio-claude-agent-sdk`。                             |
| 取得するもの | SDK の固定した 1 つの版の package tarball（版は Pi Studio のビルドごとに決まる）。約 2 MB。32 MiB を超えるものは拒否する。                                                                                                                                                                           |
| 検証         | 何かを書く前に、バイトを Pi Studio のビルドが固定した SHA-512 と照合する。合わなければ破棄する。そのあと Pi Studio 自身がアーカイブを展開し、リンク・package の外に出る path・1,000 entry、1 file 16 MiB、合計 64 MiB を超えるアーカイブを拒否し、完成してから所定の場所へ移す。                     |
| 置き場所     | 拡張のグローバルストレージ（`globalStorage/gigamori.pi-studio/`）の `claude-agent-sdk/<version>/`。新しい Pi Studio が別の版を必要とするときは、旧版の隣に取得し、旧版は次の起動で消す。複数の VS Code window は 1 つの写しを共有し、1 つが取得して他は待つ。                                        |
| 起きるとき   | provider が on で SDK が無いまま VS Code が起動したとき。前回の試行が失敗していたか、取得が止めてあったか、[取得の設定](#取得の設定)のどれかが変わっていた場合の **Pi: Reload Extensions & Settings** の後。モデル呼び出しが SDK が無いことに気づいたとき。失敗の通知の **Retry** を押したとき。     |
| 見えるもの   | 初回の取得は情報の通知で知らせる（確認は取らない）。版の更新はステータスバーのメッセージ。失敗は **Retry** と **Show Output** のついた警告。詳細は Output パネルの **Pi: Claude Agent SDK** チャンネルに出る。取得中に行ったモデル呼び出しはすぐ失敗し、その旨を伝える。取得が終わってから送り直す。 |

### 取得の設定

3 つとも machine スコープなので、workspace の `.vscode/settings.json` では変えられない。変更は、**Pi: Reload Extensions & Settings**（`/reload`）を実行したウィンドウで、その後に効く。3 つのどれかが変わっていれば、SDK を使っている間でも、`/reload` が SDK を探し直す。チャットのタブは作り直されない。ほかの VS Code ウィンドウは、そこで `/reload` するまで今の SDK を使う。

- 取得を止めていてこの機に SDK が無い間は、取得を on に戻したときと `pi.claudeAgentSdk.path` を設定したときに、次のモデル呼び出しでも探し直す。
- 試行が失敗した後は、モデル呼び出しでは探し直さない。`/reload` を実行するか、失敗の通知の **Retry** を押す。

| 設定                             | 既定値                       | 効果                                                                                                                                                                                                                                  |
| -------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pi.claudeAgentSdk.autoDownload` | `true`                       | `false`: 何も取得しない。provider は、モデル呼び出しにその旨のメッセージで答える。既にこの機にある SDK は使う。                                                                                                                       |
| `pi.claudeAgentSdk.path`         | `""`                         | 自分で置いた展開済み SDK の絶対パス（[下記](#sdk-を手で置く)）。設定すると他のすべてに優先し、何も取得しない。                                                                                                                        |
| `pi.claudeAgentSdk.registry`     | `https://registry.npmjs.org` | 取得先の npm registry。mirror や proxy registry 用。`https` のみ（`127.0.0.1`・`localhost`・`[::1]` に限り `http` も可）。ユーザー名・パスワード・query・fragment は不可。SHA-512 の照合は変わらず、registry は取得物を変えられない。 |

### 止める方法

- `pi.claudeAgentSdk.autoDownload` を `false` にする。
- または、VS Code を起動する前に環境変数 `PI_OFFLINE` を設定する。モデルカタログの扱いと同じく、どんな値でも（`0` でも）設定されていれば有効で、取得しない。
- または、`pi.claudeAgentSdk.enabled` を off のままにする。その間は SDK を探しも取得もしない。

取得を止め、この機に SDK も無い場合、`pi-claude-agent-sdk/*` のモデルは表示されるが、モデル呼び出しは、止めている設定の名前を挙げたメッセージで失敗する。

### SDK を手で置く

registry に届かず、mirror も無い環境で使う。Pi Studio のビルドと同じ版が必要で、失敗したときのエラーメッセージと **Pi: Claude Agent SDK** チャンネルが、その版を示す。

1. その版の package tarball を取る。たとえば、npm に届く機で `npm pack @anthropic-ai/claude-agent-sdk@<version>`。
2. `package.json` と `sdk.mjs` が 1 つの folder の直下に来るように展開する。tarball は中身を `package/` folder の下に持つので、その 1 段を外し、先に作った folder へ展開する: `tar -xzf anthropic-ai-claude-agent-sdk-<version>.tgz --strip-components=1 -C <folder>`。
3. `pi.claudeAgentSdk.path` に `<folder>` の絶対パスを設定し、**Pi: Reload Extensions & Settings** を実行する。

Pi Studio が確かめるのは、folder の `package.json` が SDK を名乗り必要な版であることと、`sdk.mjs` があることだけで、中身は検査しない。別の版の folder は、必要な版を示すメッセージで失敗し、代わりに取得することもしない。

### `claude` の版の確認

SDK が使える状態になると、Pi Studio はバックグラウンドで `claude --version` を 1 回実行し（shell を介さず、最長 5 秒。`.cmd` の shim は実行しない）、SDK がビルドされた Claude Code の版と比べる。`claude` のほうが古いと、古い CLI は最新のモデルを一覧に出さないことがあるため、版の組ごとに 1 回、情報の通知で知らせる。何も取得も更新もしない。Claude Code を入れた方法で更新する。版が読めないときは何も出さない。
