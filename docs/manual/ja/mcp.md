# MCP サーバ

> English: [en/mcp.md](../en/mcp.md)

MCP サーバは、AI エージェントにツールを提供するプログラムです。たとえば「ライブラリのドキュメントを調べる」「データベースに問い合わせる」といったツールです。MCP（Model Context Protocol）は、1 つのエージェントが多くのこうしたサーバと話すための標準です。Pi Studio は stdio または streamable HTTP で MCP サーバへ接続し、各ツールを `mcp__<server>__<tool>` という名前（例: `mcp__context7__query-docs`）でモデルに渡します。pi の組み込み MCP 拡張を使うので、pi CLI と同じ `mcp.json` を読みます。既定は無効で、`pi.mcp.enabled` で有効にします。サーバへの接続はチャットのタブごとに持ちます。設定の変更は、使いたいタブで `/reload` すると反映されます。ほかの開いているタブは、そのタブで `/reload` するまで今の接続のままです。

## 始め方

何もない状態から、動くサーバまでの 5 つの手順です。例のサーバは context7（ドキュメントの検索）で、`npx` で起動するので、この機械に Node が入っている必要があります。

1. **有効にする。** VS Code 設定で `pi.mcp.enabled` を `true` にします（`/settings` の **VS Code settings** にも行があります）。既定は off です。
2. **サーバを `mcp.json` に書く。** `~/.pi/agent/mcp.json` を作り（`PI_CODING_AGENT_DIR` があれば、そのフォルダのファイルです）、次を書きます。

   ```json
   {
     "mcpServers": {
       "context7": {
         "command": "npx",
         "args": ["-y", "@upstash/context7-mcp@latest"]
       }
     }
   }
   ```

3. **再読み込みする。** 使うタブで **Pi: Reload Extensions & Settings**（`/reload`）を実行します。サーバはバックグラウンドで起動します。
4. **マネージャで確かめる。** `/mcp` と入力します。マネージャが各サーバを状態つきで並べます: `starting`、`connecting…`、`connected · <N> tools`、`needs sign-in`、`failed: <理由>`、`disabled`。`connected` になるまで待ちます。`failed` なら[トラブルシューティング](#トラブルシューティング)を見てください。
5. **使う。** サーバが答えられることをモデルに頼みます。例: 「context7 で Next.js のルーティングの設定方法を調べて」。モデルが `mcp__context7__…` というツールを呼び、会話にツールカードとして出ます。

stdio サーバのコマンドは、サーバが起動した時点で、**確認なしに**あなたの機械で実行されます。信頼できるサーバだけを書いてください（[security.md](security.md)を参照）。

### このページの用語

- **stdio サーバと HTTP サーバ**: stdio サーバは Pi Studio が起動するプログラム（`command`、`args`）です。HTTP サーバはどこかで動いていて、`url` で接続するものです。
- **ユーザーレベルとプロジェクトレベル**: サーバは `<agentDir>/mcp.json`（全ワークスペース）と、信頼された workspace の `<workspace>/.pi/mcp.json`（そのプロジェクトだけ）から読まれます。`agentDir` は pi の設定のフォルダで、既定は `~/.pi/agent` です。
- **exposure**: サーバのツールをモデルへどう見せるか。`direct`: モデルに宣言し、すぐ呼べる。`deferred`: モデルが `tool_search` で見つけるまで出さない。`codemode`: 宣言せず、[codemode](codemode.md) ツールのスクリプトが呼ぶ。`hidden`: 登録するが届かない。Pi Studio は `exposure` の無いサーバを `direct` として読みます。
- **マネージャ**: サーバを並べ、状態を変える `/mcp` の画面です（[マネージャ](#マネージャ)）。
- **`tool_search`**: モデルがまだ渡されていないツールを探す、pi のツールです（[tool_search](#tool_search)）。

## 設定

サーバは `<agentDir>/mcp.json`（ユーザ）と、信頼済みの workspace では `<workspace>/.pi/mcp.json`（プロジェクト）から読む。`agentDir` の既定は `~/.pi/agent` で、`PI_CODING_AGENT_DIR` 設定時はそちらに従う。2 つの file は両方読んでマージする: `command`・`url`・`type` を持つプロジェクトの entry は同名のユーザの entry を置き換え、それらを持たない entry はユーザの entry の `enabled`・`exposure`・`toolExposure` だけを上書きする。未信頼の workspace ではプロジェクトの file を読まない（[security.md](security.md) を参照）。

```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp@latest"]
    },
    "docs": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" }
    }
  }
}
```

- stdio サーバ: `command`・`args`・`env`・`cwd`。HTTP サーバ: `url`・`headers`・`oauth`。共通: `enabled`（`false` で entry を残したまま接続しない）・`timeout`（要求ごとの秒数）・`exposure`・`toolExposure`・`description`。
- `exposure`: `direct` はサーバの tool をモデルに宣言する。`deferred` は、モデルが `tool_search` で探して読み込むまでモデルの tool 一覧に出さない。Pi Studio は `tool_search` を読み込み、main セッションで `deferred` を使うサーバがあれば自動で有効にする（[tool_search](#tool_search) を参照）。`codemode` は tool をモデルに宣言せず、pi の `codemode` tool の script から呼ぶ。Pi Studio は `pi.codemode.enabled` が on のときにその tool を読み込む（[codemode.md](codemode.md) を参照）。この設定が off の間は、`tool_search` が有効で読み込んだ場合を除いて呼べない。`hidden` は登録するが呼べない。**Pi Studio は `exposure` の無いサーバを `direct` として扱い、pi CLI は `codemode` として扱う。** 同じ `mcp.json` でも 2 つの host で tool の見え方が分かれる。
- 引数名を provider に拒まれる `direct` の tool（引数名に英数字・`_`・`.`・`-` 以外を含むもの。たとえば `$vectorSearch`）は、宣言すると毎回の request が失敗するので宣言されません。pi はその tool を `codemode` に移し、`codemode` tool の script からだけ呼べます。`pi.codemode.enabled` が off のときと子セッションでは呼べません。Pi Studio は `exposure` の無いサーバを `direct` として読むので、そのサーバにも当たります。通知「MCP servers need attention」に、その tool の名前が出ます。`pi.codemode.enabled` が off の間は、続けて Pi Studio の通知が出て、その設定を on にして `/reload` を実行すれば codemode から呼べることを伝えます。持ち主の設定にかかわらず `pi.codemode.enabled` を off に固定する Restricted access のホストと、`pi.codemode.enabled` が on のときには出ません。子セッションには別のメッセージが出て、開発者コンソールに書かれます（[子セッション](#子セッション)を参照）。Pi Studio が codemode を自動で on にすることはありません。
- `toolExposure` は tool 単位の exposure（完全一致の名前か `*` の pattern）。例: `"exposure": "hidden", "toolExposure": { "search": "direct" }` でサーバの 1 tool だけをモデルに渡す。
- 旧 `@gigamori/pi-mcp` 拡張の key（`disabled`・`directTools`・`requestTimeoutMs`）は無視される。`"disabled": true` だけを持つサーバは、MCP を有効にすると接続する。代わりに `"enabled": false` を書く。
- `env` と `headers` の値は `${VAR}` を展開する。`!` で始まる値はコマンドとして実行され、その出力に置き換わる（`!cmd`）。サーバに接続するたびに実行される。Windows では、設定済みの shell を起動できないとき既定の shell（cmd.exe）で実行する。
- `mcp.json` を開くと、エディタが未知の key や誤った値に下線を引き、補完も出す（[pi の JSON file の editor 検査](settings.md#pi-の-json-file-の-editor-検査) を参照）。サーバが `exposure` を書いていないときの値は、エディタに Pi Studio の既定である `direct` と表示される。pi の docs が勧める `"$schema"` の行があると、file を開く順によっては、エディタは Pi Studio が同梱する schema ではなく、その行が指す schema を使う。この検査を残すには、その行を書かない。

## 動作

- サーバはセッション開始時にバックグラウンドで接続する。最初のプロンプトは `direct` の tool を持つサーバを最大 10 秒待つ。tool は接続後に現れる。
- チャットのタブは、それぞれ自分でサーバに接続する。接続するのはそのタブのセッションを読み込んだとき（新しいタブ、または復元したタブに切り替えたとき）で、タブを閉じたときか、ウィンドウの最後のチャットビューを閉じたときに切断する。読み込んだタブが複数あると、stdio サーバはタブごとに 1 つずつ動く。
- 引数なしの `/mcp` はマネージャを開く（[マネージャ](#マネージャ) を参照）。`/mcp login <server>`・`/mcp logout <server>`・`/mcp reconnect <server>` はマネージャを使わず 1 つのサーバに対して動く。OAuth のサインインはブラウザを開き（認可 URL が `http` か `https` のときだけ。ほかの scheme は開かず、警告を出す）、認可 URL を通知に表示し、ブラウザのリダイレクト先の URL を入力ダイアログで尋ねる（ブラウザが別のマシンで動いているときは、その URL を貼り付ける）。Power access のページから始めたサインインでは、この PC のブラウザは開かない（[Power access のページからサインインする](#power-access-のページからサインインする)）。OAuth の credential は `<agentDir>/mcp-auth.json` に保存され、pi CLI と同じ file を使う。サーバのログは `<agentDir>/mcp.log` に書かれる。
- resource を持つサーバがあると、tool `list_mcp_resources`・`list_mcp_resource_templates`・`read_mcp_resource` が加わる。
- tool がモデルに返す text からは ANSI のエスケープ列と制御文字を除く（TAB・LF・CR は残す）。MCP の tool を呼ぶ別の tool が text の代わりに受け取る `structuredContent` の文字列と object の key からも除く。20 KB を超える text は中央を省いてモデルに渡し、全文は一時 file に保存する。保存した file は除去の対象外。緩和策であり防御境界ではない。
- stdio サーバには、短い環境変数の一覧と設定の `env` だけを渡す: Windows は `APPDATA`・`HOMEDRIVE`・`HOMEPATH`・`LOCALAPPDATA`・`PATH`・`PROCESSOR_ARCHITECTURE`・`SYSTEMDRIVE`・`SYSTEMROOT`・`TEMP`・`USERNAME`・`USERPROFILE`・`PROGRAMFILES`、それ以外は `HOME`・`LOGNAME`・`PATH`・`SHELL`・`TERM`・`USER`。Windows では OS が `LOGONSERVER`・`USERDOMAIN`・`WINDIR` も子プロセスに渡す。pi CLI は環境変数をすべて渡すので、CLI で動くサーバが Pi Studio では変数不足で動かないことがある。その変数をサーバの `env` に足す。
- mcp.json のコマンドは**確認なしで spawn される**。[security.md](security.md) を参照。
- Pi Studio の中では、main セッションが MCP を読み込むかどうかを `pi.mcp.enabled` だけが決め、settings.json を両方向に上書きする: on なら settings.json の `extensions` に `-builtin:mcp`（または MCP を外す `!builtin:*` のような pattern）があっても MCP を読み込み、off なら settings.json に何があっても読み込まない。**settings.json の `-builtin:mcp` は、Pi Studio では MCP を止めなくなった。** 止めたいときは `pi.mcp.enabled` を off にする。pi CLI は settings.json だけを読むので、CLI ではこの entry が今までどおり MCP を止める。Pi Studio はこのために settings.json へ何も書かない。子セッションは `extensions` の list ではなく、`pi.mcp.enabled` と `pi.mcp.enableInChildSessions` に従う。設定パネルでは **VS Code settings** のセクションに値が出て、そこで編集できる。ブラウザのページでは、この行は読み取り専用（[settings.md](settings.md#vs-code-settings) を参照）。
- チャット画面に MCP のパネルは無く、tool ごとのトークン見積もりも無い。tool 単位の exposure は `mcp.json`（`toolExposure`）で設定する。マネージャの tool 一覧は表示のみ。

## マネージャ

![サーバを管理する `/mcp` のオーバーレイ: コマンドと設定ファイルのパス、状態、操作の一覧（Tools、Reconnect、Exposure、Disable、Disable in this project）](../images/mcp-manager.png)

引数なしの `/mcp` は、pi のサーバマネージャを overlay で開く。各サーバの状態・exposure・定義場所を一覧し、サインインが必要なサーバと失敗したサーバが先頭に並ぶ。矢印キーで移動して Enter で選択するか、項目をクリックして 1 回で選択する。Esc（または、文字を選択していないときの Ctrl+C）で戻る（サーバ一覧では閉じる）。サーバの状態に応じて次の項目が出る:

- **Tools**: サーバが提供する tool の一覧（表示のみ）。exposure がサーバの値と違う tool は、その tool の値を括弧つきで示す。
- **Reconnect**、**Sign in**（OAuth のサインインが必要なサーバ）、**Sign out**（保存した credential を削除する）。
- **Exposure**: `codemode`・`deferred`・`direct`。`hidden` は `mcp.json` でだけ設定できる。
- **Disable** と **Enable**。信頼済みの workspace にあるユーザレベルのサーバには、**Disable in this project** と **Enable in this project** も出る。

既定の sidebar のような狭いチャット画面では、各項目の説明と枠線が折り返さずに収まるよう、マネージャは小さい font（最小 9px）で描かれる。通常の大きさにするには、画面を広げる。説明がマネージャの幅より長いときは、切れないようにマネージャを広げて描く。それでも画面より広いときは、card を横にスクロールして続きを読む。

exposure と有効・無効の変更は、`/reload` なしで、操作したタブにすぐ反映され、そのサーバを定義している `mcp.json`（「in this project」を選んだ場合はプロジェクトの `mcp.json`）に保存される。ほかの開いているタブの接続はそのまま変わらず、保存された変更はそのタブでの `/reload` で反映される。**Enable** はサーバにすぐ接続する。stdio サーバのコマンドは確認なしで実行される（[security.md](security.md) を参照）。

**exposure `codemode`。** サーバで `codemode` を選ぶと、そのサーバを定義している `mcp.json` に `"exposure": "codemode"` を書くので、選択は `/reload` や再起動の後も残る。（pi 自身の manager は、`codemode` が pi の既定なのでキーを消す。Pi Studio は `exposure` の無いサーバを `direct` として読むため、値を書く。）サーバの tool はモデルに宣言されず、`codemode` tool の script が呼ぶ（[codemode.md](codemode.md) を参照）。これが働くのは `pi.codemode.enabled` が on の間で、off の間は tool は登録されるだけで、`tool_search` が有効なら `tool_search` だけがモデルのために読み込める。

サインイン画面で URL を copy する手段が無いときは、[トラブルシューティング](#トラブルシューティング)を参照してください。

## Power access のページからサインインする

[Power access](browser-access.md) のページから始めたサインインでは、この PC のブラウザは開きません。いま使っている端末で、ページからサインインのページを開きます。

- **`/mcp login <server>`** は、戻り先の URL を待つダイアログを出します。ダイアログにはサインインの URL と、**Open**・**Copy URL** も出ます。別の端末からはこちらを使ってください。貼り付け先が普通の入力欄です。ダイアログはそのセッションを表示するすべての画面に出て、VS Code で **Open** を押すと、この PC のブラウザが開きます。
- **マネージャ**（`/mcp` の後に **Sign in**）は、画面にサインインの URL をリンクとして出します。

承認すると、ブラウザはこの PC のアドレス（`http://127.0.0.1:…/callback?…`）へ移ります。この PC のブラウザなら、サインインはそのまま完了します。別の端末ではそのアドレスは開けません。ブラウザのアドレス欄からコピーして、サインインの入力欄に貼り、Enter を押します。貼ったアドレスは認可コードを含んでページの接続を流れるので、別の端末からは `https` の origin を使ってください（[security-browser-access.md](security-browser-access.md#caddy証明書ネットワーク)）。

サインインが待つのは 5 分で、過ぎると、ダイアログやサインイン画面が開いたままでも失敗します。`/mcp login` は通知で知らせます。マネージャは通知を出さず、サーバのメニューにエラーを表示します。もう一度実行してください。

**再読み込みと接続の切断。** `/mcp login` が答えを待っている間にページを再読み込みするか接続が切れると、ほかにチャットの画面（VS Code のチャットのパネル、ほかのページ）が開いていなければ、サインインは取り消されます。「Sign-in cancelled.」の通知は、ページではなく VS Code に出ます。もう一度実行してください。ほかの画面が開いている間はサインインは待ち続け、ダイアログはそのセッションを表示する画面に出し直されます。再読み込みしたページには結果の通知が出ません。サーバが接続できたかは `/mcp` で確かめてください。マネージャのサインイン画面は、ページを再読み込みすると閉じます。`/mcp` を開き直して **Sign in** を選んでください。

8192 文字を超えるサインインの URL はリンクにならず、PC でも開きません。その旨の警告が出ます。

## tool_search

`tool_search` は、モデルにまだ渡していない tool を探すための pi の tool。`deferred` と `codemode` の exposure を持つ tool を名前・説明・サーバ名で検索し、一致した tool を次の呼び出しからモデルに宣言する。Pi Studio は main セッションに登録するが、既定では無効にしておく:

- `deferred` を使う有効なサーバ（`exposure` でも `toolExposure` でもよい）があると、自動で有効になる。モデルは `tool_search` を呼び、読み込んだ tool を呼ぶ。
- main セッションで既定で有効にするには、設定パネル（`/settings`）の [**Default tools**](settings.md#default-tools) に `+tool_search` を足すか、global の `~/.pi/agent/settings.json` の `defaultTools` に手で足す。pi CLI もそのファイルを読むが、[記録された tool の復元方法は異なる](cli-differences.md#開き直したセッションの-tool)。`tool_search` が有効なら `codemode` のサーバの tool も読み込めるので、`pi.codemode.enabled` が off の間もモデルはそれらを呼べる。
- 設定パネル（`/settings`）の **tool_search (built-in)** の toggle は、settings.json の `extensions` に `-builtin:tool-search`（off）または `+builtin:tool-search`（on）を書く。`pi config` が書くのと同じ entry で、手で書いてもよい。off にすると `tool_search` が外れ、`deferred` と `codemode` のサーバの tool には届かなくなる。global の `~/.pi/agent/settings.json` に書くと pi CLI にも効く。この list の `!builtin:tool-search` の entry でも外れる。global の list の `!` の entry が決める、または決めうるときは、パネルがその行に印を付ける。toggle を切り替えると、exact の `!builtin:tool-search` の entry を消して `+` か `-` の entry を書く。この entry は `!` の pattern より優先される。VS Code の設定は無い。

## 子セッション

`pi.mcp.enableInChildSessions`（既定: off）で子セッション（subagent・skill-fork・taskflow）にも MCP を渡す。子は最初のプロンプトでサーバを起動する（`direct` のサーバを最大 10 秒待つ）。services bundle を共有する子は 1 組のサーバプロセスを共有する。そのプロセスは、その子のうち最後の 1 つが終わってから 60 秒後に閉じる（中断した子も終わった子に数える）。その間に始まる子は同じプロセスを使い、後から始まる子はサーバを起動し直す（`direct` のサーバを最大 10 秒待つ）。子が run を始める前に失敗した場合は、サーバが残りうる。

既定では、agent 定義や skill が tool を宣言した子（`tools:` / `allowed-tools:`、または空でない `disallowedTools:`）には MCP を渡さない: その子のためにサーバを起動せず、MCP tool の呼び出しも block する。tool を宣言しない子には渡す。`pi.childSession.mcp.declaredChildren` を `include` にすると制限しなくなる: tool を宣言した子も MCP を起動し、宣言した一覧は MCP の direct tool を制限しない（子が何を受け取るかは同じ services bundle の中の順序に依る。あてにしない）。`tools:` に MCP の tool の名前を書く使い方は、どちらの値でも保証しない。どちらの設定も `/reload` の後に生成する子から反映する。

子セッションには `tool_search`（と `codemode`）が無いので、`deferred` や `codemode` のサーバの tool は子に登録されるが宣言されず、子は呼べない。子に使わせたい tool は `direct` にする。pi が `codemode` に移した `direct` の tool（引数名を provider に拒まれるもの。上の `exposure` を参照）も、子は呼べない。子がそのような tool を持つサーバを使うと、Pi Studio はその子ごとに 1 回、次の行をウィンドウの開発者コンソール（**Developer: Toggle Developer Tools**、Console タブ。先頭に `[Extension Host]` が付く。[ログの場所](troubleshooting.md#ログの場所)を参照）に書く: `[pi-studio] MCP tools whose parameter names providers reject are only reachable from codemode. Child sessions have no codemode, so this child cannot call them.` 別の子が起動したサーバに後から加わった子にも出る。MCP を渡されない子（上を参照）には出ない。この行は子のモデルには見えず、子の通知にも出ない。`pi.codemode.enabled` を on にしても子は助からない。Restricted access のメンバーの子は Restricted access のプロセスで動き、そのプロセスの標準エラーにこの行が書かれる。Pi Studio はそのプロセスの出力を **Pi: Browser Access** の出力チャンネルに写す。

## トラブルシューティング

- **`/mcp` でサーバが `failed: …` と出る。** コロンの後ろの理由を読みます。サーバのログは `<agentDir>/mcp.log` にあります。stdio サーバが受け取る環境変数は、短い一覧と設定した `env` だけです。pi CLI で動くサーバが、ここでは変数が足りずに失敗することがあります。その変数をサーバの `env` に足してください（[動作](#動作)）。
- **サーバが `needs sign-in` と出る。** `/mcp` を開き、サーバを選んで **Sign in** を選ぶか、`/mcp login <server>` を実行します。
- **`mcp.json` を変えても効かない。** 使うタブで `/reload` を実行します。各タブは、再読み込みするまで自分の接続を保ちます。
- **サーバは `connected` なのに、モデルがそのツールを呼ばない。** `/mcp` で exposure を確かめます。`codemode` のサーバのツールは `codemode` ツールからだけ呼ばれ、それには `pi.codemode.enabled` が要ります（[codemode.md](codemode.md#トラブルシューティング)）。`deferred` のサーバのツールは、モデルが `tool_search` で読み込みます。
- **`settings.json` の `-builtin:mcp` で MCP が止まらない。** Pi Studio では `pi.mcp.enabled` だけが決めます（[動作](#動作)）。その設定を off にしてください。
- **サブエージェントがサーバのツールを呼べない。** 子が MCP を得られるのは `pi.mcp.enableInChildSessions` のときだけで、`tools:` を宣言した子は既定で得られません（[子セッション](#子セッション)）。
- **サインイン画面で URL を copy できない。** 既知の制約: この画面には copy のキーがありません。hint は "to copy" と出ますがキー名が空で、Ctrl+X は何も起こしません。文字を選択していないとき、Ctrl+C は copy ではなく、Esc と同じサインインの cancel になります（overlay の中の文字を選択しているときは、選択範囲の copy になります）。URL は overlay の幅で強制的に折り返されるため、マウスで範囲選択して copy してもきれいな URL になりません。影響があるのは URL を copy する必要があるとき（ブラウザが開かなかったときなど）だけです。`/mcp login <server>` は URL を通知に表示し、Power access のページからは、ダイアログにも **Copy URL** と一緒に表示します。
