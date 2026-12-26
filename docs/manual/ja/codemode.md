# Codemode

> English: [en/codemode.md](../en/codemode.md)

Codemode は pi の `codemode` ツールです。モデルは tool を 1 つずつ呼ぶ代わりに、複数の tool を呼ぶ短い JavaScript の script を書き、並列に実行し、大きな結果を絞り込んで、必要な出力だけを返せます。Pi Studio は pi の組み込み拡張からこの tool を読み込むので、pi CLI と同じ動きをします。既定は無効です。このページでは、有効にする手順と何が変わるかを説明します。安全に関する注意は [security.md](security.md#codemodepicodemodeenabledデフォルト-無効) にあります。

## 有効にする

必要なのは 2 つです。Pi Studio がこの tool を読み込むことと、セッションでこの tool が有効になっていることです。

1. VS Code の設定 `pi.codemode.enabled` を `true` にし（既定は `false`）、**Pi: Reload Extensions & Settings**（`/reload`）を実行します。Pi Studio の中では、main セッションが codemode を読み込むかどうかをこの設定だけが決め、`settings.json` を上書きします。on なら `extensions` の list に `-builtin:codemode`（または codemode を外す `!builtin:*` のような pattern）があっても読み込み、off なら `settings.json` に何があっても読み込みません。pi CLI は `settings.json` だけを読むので影響を受けず、Pi Studio もこのために `settings.json` へ何も書きません。設定パネルでは **VS Code settings** のセクションに値が出て、そこで編集できます。ブラウザのページでは、この行は読み取り専用です（[settings.md](settings.md#vs-code-settings) を参照）。
2. tool を有効にします。tool は inactive で登録されるので、次のどちらかが成り立つまでモデルには見えません:
   - 設定パネル（`/settings`）の [**Default tools**](settings.md#default-tools) に `+codemode` を足すと、tool を読み込み済みの main セッションではもう一度 `/reload` しなくてもすぐに有効になります。代わりに `settings.json` の `defaultTools` に手で足した場合は、そのセッションで `/reload` を実行してください。pi CLI と共有するファイルにすでにある `+codemode` の entry は、`pi.codemode.enabled` を on にして拡張を読み込むと、Pi Studio でも有効にできます。
   - `pi.mcp.enabled` が on で、有効な MCP サーバに `"exposure": "codemode"` がある（[mcp.md](mcp.md)）、または接続したサーバに、引数名を provider に拒まれる `direct` の tool があり、pi がそれを `codemode` に移した（[mcp.md](mcp.md)）。Pi Studio は `exposure` の無いサーバを `direct` として読むので、`exposure` を書いていないサーバの tool でも当たります。このとき pi が codemode を自動で有効にします。ただし `mcp.json` の最上位に `"autoEnableCodemode": false` があれば有効にしません。Pi Studio は `exposure` の無いサーバを `direct` として読むので、`mcp.json` に値を書くか、値を保存する `/mcp` の manager で選んでください。

子セッション（subagent・skill-fork・taskflow）には、これらの設定に関わらず codemode を渡しません。

## 有効かどうかの見分け方

2 つのことが揃う必要があります。Pi Studio がツールを読み込んでいること、セッションでそのツールが有効（active）なことです。次の確認で、どちらが欠けているかが分かります。

1. **設定。** `/settings` の **VS Code settings** で `pi.codemode.enabled` の行が on で、切り替えたあとに `/reload` を実行している。off なら、ツールは読み込まれません。
2. **読み込み。** `/settings` の **Default tools** に `+codemode` を足します。行に警告が出なければ、ツールは読み込まれています。警告 `No loaded tool is named "codemode"; it is kept as written.` が出たら読み込まれていません。手順 1 に戻ってください。
3. **active。** `+codemode` が **Default tools** にあれば active です（手順 2 の同じ項目です）。MCP サーバが理由になる場合もあります（[有効にする](#有効にする)を参照）。ツールを読み込み済みの開いているセッションは、**Default tools** の変更を、もう一度 `/reload` しなくても受け取ります。
4. **動かして見る。** ツールの名前を挙げて、小さな tool 呼び出しが何回も要る仕事を頼みます。

   > codemode ツールを使って、1 つの script で `package.json` と `README.md` を読み、それぞれ何行あるか教えて。

   codemode が有効なら、会話に `codemode` という名前のカードが出て、モデルが書いた script が見えます。script が呼んだ tool は、カードの下に 1 行ずつ出ます（ここでは `read` の行が 2 つ）。答えはその後です。ツールが active でなければ `codemode` のカードは出ません。モデルには呼ぶツールがないので、ほかのツールで 1 回ずつファイルを読みます。

   ![会話に出た `codemode` のカード: モデルが書いた script、その出力（`package.json: 6 lines`、`README.md: 3 lines`）、script が呼んだ tool ごとの行（`read` が 2 行）、その下に答え](../images/codemode-card.png)

## 何が変わるか

- モデルに、JavaScript のソースを入力に取る `codemode` ツールが渡ります。script は file system・ネットワーク・Node API・タイマーの無い QuickJS の sandbox で動き、外へは `tools.<name>(args)` と `models` だけで届きます。モデルに返るのは script の出力だけです。
- script は、セッションが呼べる tool をすべて呼べます。モデルに宣言されていない `codemode` や `deferred` の exposure の MCP tool も含みます。それらの call も、直接の call と同じように guard を通ります（[security.md](security.md#codemodepicodemodeenabledデフォルト-無効)）。
- `models` global を使うと、script はチャットの model の provider に限らず、credential のあるすべての provider の classifier や画像の model も実行できます。その cost はセッションに加算されます。Pi Studio はこれを on のままにしています。
- `tools.decision_model({ role })` は、用途がどの decision model に結び付いているかを script に返します（[settings.md](settings.md#decision-models)）: `{ kind: "bound", provider, id, measuredMatch }`、使えるモデルが結び付いていなければ `{ kind: "unavailable", cause, detail }` です。script はそのモデルを `models.classify({ provider, id }, { state, questions })` で実行できます。この tool は script からだけ呼べ、Shell Review の decider と同じ `pi.decisionModels.*` の設定を読みます。
- script が `image()` で出力した画像は、`codemode` のカードにテキストの下の画像として出ます（[chat.md](chat.md)）。カードのテキストには、画像を保存したファイルのパスが書かれます。画像はセッションが保持している結果から描くので、セッションを開き直したり window をリロードしたりしても残ります。
- `models` の call の cost は、assistant の返信ではなく tool の結果に記録されます。`/session` は、それを **Total** と、cost の一覧の `Tools/summaries` の行に数えます（[sessions.md](sessions.md)）。assistant の返信の下の usage の行は、その返信自身の usage だけを出すので、これは含みません。
- script の実行中は、呼ばれた tool ごとに `codemode` のカードの下に行が出ます。カード自身は call を並べません。行には、起動中の MCP サーバを待っている call、始まる前に失敗した call、`models` の call（cost つき）も出ます。失敗した call は、理由が行の下に出ます。`models` の call の cost の合計はカードには繰り返されません（上の `/session` を参照）。セッションを開き直したり window をリロードしたりしても、行は保存されたセッションから戻ります。ただし **Show diff** ボタンは付きません（[chat.md](chat.md)）。制限: script の実行中にそのセッションを表示し始めた表示面（そのタブに切り替えた、window を開いた、リロードした）には、それまでに呼ばれた call の行（MCP サーバを待っている call を含む）が、script が次の call を始めるか終えるまで、または script が終わるまで出ません。
- llm-wiki と `only`: `codemode.mode` を `only` にすると、他の tool の宣言（`bash` を含む）はモデルの tool 一覧から外れます。llm-wiki は `bash` を呼べるセッションにだけ `[wiki-active]` を注入するので、`pi.llmWiki.enabled` が on のとき main セッションには何も注入されず、wiki が有効であることを前提とする llm-wiki のコマンド（`/wiki-file` など）は「`[wiki-active]` が無い」と言って止まります（[トラブルシューティング](llm-wiki.md#トラブルシューティング) を参照）。`codemode.mode` を `on` にすると `bash` は宣言されたままで、llm-wiki に影響しません。

## 設定

- `pi.codemode.enabled`（VS Code の設定）: 上で説明したとおりです。
- `codemode.mode`（`on` か `only`）と `codemode.inlineBudget`（system prompt の `codemode` section が tool の宣言に使ってよい推定 token 数）は、pi の `codemode` ツールが読む `settings.json` の key で、設定パネルで編集できます（[settings.md](settings.md#codemode)）。変更は、すでに開いているセッションにも次の request から効きます。`only` にすると、その時点から他の tool の宣言が外れます。

## トラブルシューティング

- モデルが `codemode` を使わない: 拡張を読み込んでいるか、tool が有効かを確認してください（**有効にする**を参照）。`pi.codemode.enabled` を変えたか、`+codemode` を手で足した場合は `/reload` を実行してください。
- 通知「MCP tools are only reachable from the codemode or tool_search tool, but neither is active; they cannot be called.」は、有効な MCP サーバの `exposure` が `codemode` なのに（または、接続したサーバの `direct` の tool が、引数名を provider に拒まれて pi に `codemode` へ移されたのに）`codemode` も `tool_search` も有効でないことを表します。多くは `pi.codemode.enabled` が off か、`mcp.json` に `"autoEnableCodemode": false` があるときです。後者で codemode が読み込まれているときは、通知は「…but neither is active (autoEnableCodemode is false); they cannot be called.」になります。
- `pi.codemode.enabled` が off のとき、引数名のせいで pi に `codemode` へ移された tool については、「MCP servers need attention」の通知のあとに、Pi Studio の通知（「pi.codemode.enabled is off, so the MCP tools that only codemode can reach…」）も出ます。直し方は同じで、`pi.codemode.enabled` を on にして `/reload` を実行します。`pi.codemode.enabled` がすでに on のときには出ません。持ち主の設定にかかわらず `pi.codemode.enabled` を off に固定する Restricted access のホストでも出ません。子セッションには `codemode` が無く、設定を on にしても助からないので、代わりに開発者コンソールに 1 行が出ます（[MCP](mcp.md#子セッション) を参照）。
- `pi.codemode.enabled` が off のとき、**Default tools** の `+codemode` は書いたとおり残り、パネルが「その名前の tool は読み込まれていない」と警告します。
