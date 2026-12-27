# Browser Access の安全

> English: [en/security-browser-access.md](../en/security-browser-access.md)

このページは [Browser Access](browser-access.md) の安全を扱います。入れたブラウザに何ができるか、Pi Studio が何を断るか、何があなた次第かです。2 つのモードの設定のしかたは [browser-access.md](browser-access.md) にあり、このページでは繰り返しません。ほかの安全機能は [security.md](security.md) を見てください。

- **Power access** はあなた自身のためのものです。その URL を持つ人や、それでサインインしたブラウザは、この PC のエージェントを使えます。[Browser Access: Power access](#browser-access-power-access)を見てください。
- **Restricted access** はチームのメンバーのためのものです。メンバーに配信するプロセス（このページでいう*ホスト*）が、メンバーのセッションが読めるもの、書けるもの、実行できるものを制限します。[Browser Access: Restricted access](#browser-access-restricted-access)を見てください。
- **監査**は、Restricted access でのメンバーの操作を記録します。[Browser Access: Restricted access の監査](#browser-access-restricted-access-の監査)を見てください。

## Browser Access: Power access

Power access は [Browser Access](browser-access.md) のモードの 1 つで、VS Code のチャットのセッションを、この PC のブラウザや別の端末のブラウザに見せます。ページを使える人はエージェントにコマンドを実行させられるので、Power access は、あなたが許可したときだけ動き、鍵を持ってきたブラウザだけを受け入れます。この節は、その仕組みと、サインインしたブラウザにできることを説明します。有効にする方法と使い方は [browser-access.md](browser-access.md#有効にする)にあります。

### いつ動くか

- user 設定で `pi.browserAccess.power.enabled` を on にしたときだけ動きます。既定は off で、ワークスペースの `.vscode/settings.json` からは on にできません。設定を off にすると、チャットのサーバが止まり、ページが閉じます。リモートのウィンドウ（SSH、WSL、dev container）では使えません。
- チャットのサーバは、VS Code が拡張を動かすプロセス（拡張ホスト）の中で動きます。設定が on の間は VS Code の起動時に起動します。VS Code を閉じたときやウィンドウを再読み込みしたとき、**Pi: Browser Access: Stop Power Access in This Window** を実行したとき、設定を off にしたときに止まります。誰も見ていないサーバが残ることはありません。

### どこから届くか

- `127.0.0.1`（この PC）だけで待ち受けます。ポートは `pi.browserAccess.power.portRange` が決める範囲から取ります。別の場所の端末は、外からの接続と HTTPS を受け持つ Caddy か、自分で転送したポートを通して届きます。拡張自身がほかのアドレスで待ち受けることはありません。
- ほかのホスト名で来た要求は断ります（返答は 421）。これは DNS rebinding という手口、つまり開いた Web ページが、ブラウザにこの PC のサーバへ別の名前で話させる手口を止めます。受け付ける名前は、`127.0.0.1:<port>`、`localhost:<port>`、`pi.browserAccess.power.origins` にある origin のホストです。
- origin の一覧は user 設定だけから読まれ、すべてのプロファイルで共有されます。設定パネルでは読み取り専用なので、ワークスペースもページも origin を足せません。各項目は origin だけで書きます（`https://10.8.0.4`。パスと末尾の `/` は付けない）。ほかの形の項目は使われません。

### 鍵: 1 回限りの URL、アクセスキー、デバイス認証情報

Power access の鍵は 3 種類あります。寿命が短い順に並べます。

- **1 回限りの URL**は、VS Code からチャットをブラウザで開くたびに作られます。1 回だけ、60 秒の間だけ使えます。この時間は固定で、設定では変わらないので、使われるまで続く URL はありません。サーバは、使われていない URL を新しいものから 20 個までしか持ちません。URL を開くと、ページはアドレスの `#` より後ろで接続の鍵を受け取ります。この部分は、ブラウザがどのサーバにも送りません。ページは鍵を、そのブラウザのタブの保存領域に置きます。この領域は、このサーバのアドレスとポートだけのものです。すべてのウィンドウが 1 つの origin を共有する Caddy 経由では、ページは自分のウィンドウのパスから作った名前で鍵を置くので、ほかのウィンドウの鍵を取りません。ページがチャットとつなぐ常時接続には、鍵と、要求が来た経路の origin が要ります。ポートに直接来たなら `http://127.0.0.1:<port>` か `http://localhost:<port>`、Caddy 経由ならホスト名が合った origin そのものです。cookie は使いません。ブラウザは、cookie を同じ PC のほかのローカル Web サーバにも、ポートに関係なく送るからです。接続の鍵は、サーバが止まるか Power access を Reset するまで、サーバのメモリにあります。
- **アクセスキー**は、ブラウザをチャットの一覧にサインインさせる、ただ 1 つの鍵です（[Power access にブラウザをサインインさせる](browser-access.md#power-access-にブラウザをサインインさせる)）。ユーザーごとに 1 つで、すべての VS Code と VSCodium のウィンドウで同じです。`<agentDir>/open-in-browser/access-key` に置かれます（`agentDir` の既定は `~/.pi/agent` で、`PI_CODING_AGENT_DIR` に従います）。このファイルは macOS と Linux では自分のユーザーだけが読め、Windows ではユーザーのプロファイルの権限のままです。自分と同じユーザーで動くプログラムは読めます。隣のウィンドウの記録（`windows/<pid>.json`）に鍵は入りません。Power access の URL は、アクセスキーをアドレスの `#` より後ろに置きます。`?` より後ろには置きません（リバースプロキシのログと `Referer` ヘッダーに残るため）。cookie にも置きません。`#k=` の付いたアドレス自体は、ブラウザが開いたアドレスと同じく、ブラウザの履歴に残ります。**Reset Power Access** で、その中の鍵は使えなくなります。
- **デバイス認証情報**は、ブラウザがアクセスキーと 1 回だけ引き換えに受け取るものです。入口のページは鍵をアドレスではなくリクエストの本文で送り、アドレスバーから取り除きます。認証情報は、デバイスの ID と発行時刻にアクセスキーで署名したもので、どのサーバもデバイスの一覧を持ちません。発行から 30 日使え、発行から 1 日以上たって使うと発行し直されるので、ブラウザは 30 日間使わないままになるまでサインインしたままです。ブラウザはこれをローカルストレージ（origin ごとに 1 つ。Caddy 経由ならすべてのウィンドウで 1 つ、直接の形ならポートごと）に置き、API のリクエストのたびに送ります。API のリクエストはすべて `POST` で、ブラウザは必ず `Origin` を付けます。サーバは、リクエストが来た経路の origin そのものだけを受け付けます。ページを読むだけのリクエスト（`GET`）は、1 回限りの URL を使い切ることを除いて、何も変えません。

**Reset。** **Pi: Browser Access: Reset Power Access** は、確認の後にアクセスキーを作り直します。デバイス認証情報はアクセスキーで署名していて何も保存しないので、すべての認証情報、それまでにコピーした Power access の URL、すべての接続の鍵、使われていない 1 回限りの URL が一度に使えなくなります。各サーバはアクセスキーをリクエストのたびと 30 秒ごとに読みます。変わっていれば、使われていない 1 回限りの URL を捨て、新しい接続の鍵を作り、すべてのページを閉じます（「Power access was reset」）。実行したウィンドウはすぐに、ほかのウィンドウは 30 秒以内に反映します。Power access の URL やアクセスキーのファイルが漏れたとき、サインインしたブラウザをなくしたときは、実行してください。**Stop Power Access in This Window** は代わりになりません。1 つのウィンドウのサーバを止めるだけで、どのブラウザもサインアウトさせません。

### サインインしたブラウザにできること

設定が on の間、各ウィンドウのサーバは、そのウィンドウのセッション一覧（`/p/<ポート>/`）を配信します。VS Code で開いているチャットのタブとこのワークスペースのほかのセッションを一覧し、新しいチャットも開けるページです。ページ自体に秘密はなく、内容はデバイス認証情報で読み込みます。そのため、サインインしたブラウザは、認証情報が切れるか Power access を Reset するまで、次のことができます。

- このワークスペースのセッション（名前、最初のメッセージの冒頭と、`pi.taskflow.enabled` が on のときは taskflow が各セッションに記録したプロジェクト）を見て、どれも開き、新しいチャットも開けます。リンクはセッションを ID で開きます。拡張はその ID をこのワークスペースのセッションの一覧から引くので、ブラウザでほかのファイルは開けません。`/` の入口のページとセッション一覧のウィンドウ切替メニューは、Power access を出しているウィンドウを並べるので、サインインしたブラウザはそのどれにも届きます。
- ワークスペースのファイルを読めます。ファイルのリンクは、セッションのフォルダかワークスペースのフォルダのファイルを読み取り専用のカードで見せ、**📄 Show diff** は checkpoint が記録したファイルの変更を見せます。どちらもエージェントを通らず、書き込みを守る Protected Paths はこの読み取りを止めないので、ページはそのフォルダの `.env` などの秘密も表示できます。ファイルのリンクの名前に複数のファイルが当たると、ページは先頭のファイルを見せ、残りのファイルのパスを通知に並べます。セッションのフォルダがワークスペースのフォルダの外にあるときは、そのフォルダの中のパスも出ます。これは、ワークスペースのフォルダだけを一覧する `@` 補完には出ないものです。
- ページが見せている VS Code のチャットタブを、ページ上の確認の後に、閉じられます（**×** ボタン）。どのタブかは、ページが言うことではなく、要求が来た接続から拡張が決めます。ページにほかのタブを閉じさせるものではなく、別プロセスの Web ホストにはこの操作がありません。
- `/browser` を実行できます。Power access のページでは `/browser` が使えます。Browser Access の状態をページの中にテキストで見せ、その操作を実行します。チャットを開く、Power access の URL をコピーする、Power access を **reset**・**stop** する、Restricted access を **start**・**stop**・**restart** する、です（[browser-access.md](browser-access.md#ページで使えるもの)）。Reset は、確認が VS Code に出ます。Restricted access のページと別プロセスの Web ホストは `/browser` を断ります。
- provider にサインイン・サインアウトでき、pi の `auth.json` の API キーを保存・差し替え・削除できます（[authentication.md](authentication.md#power-access-のページからサインインする)）。この認証情報は、Restricted access のメンバーのモデル呼び出しにも使われます（[誰のサインインで、誰の費用か](browser-access.md#始める前に)）。
- `pi.mcp.enabled` が on なら、`/mcp` で MCP サーバにサインイン・サインアウトでき、その OAuth の認証情報を `<agentDir>/mcp-auth.json` に保存・削除できます（[mcp.md](mcp.md#power-access-のページからサインインする)）。
- VS Code のチャットより少ないことしかできません。VS Code のウィンドウが要るコマンドは、隠すだけでなく拡張が拒否します。チャットに入力するシェルコマンド（`!`、`!!`、`/bash`、`/bash!`）は常に拒否します。
- [アクセス規則](security.md#アクセス規則)の変更は承認できません。承認できるのは VS Code の通知と **Pi: Review Access Rules** だけです。
- コピー: ページが頼むコピー（`/copy`、コピーのボタン）は、この PC のクリップボードに書きません。ページはカードで本文を受け取り、カードの **Copy** ボタンが、ページが動く端末のクリップボードに書きます。

ガードは、ページが同じセッションを扱うので、VS Code と同じ `pi.*` の値で同じく働きます。既定では Permission Gate と Shell Review は無効です。

**ページは、ウィンドウ全体が使うものを変えられます。** VS Code と同じく、`/trust` でワークスペースを信頼し、`/settings` で `settings.json`（拡張の一覧、`npmCommand`、`shellCommandPrefix` を含む）を書き、`/tools` でユーザ定義ツールを有効にして、`/reload` できます。ワークスペースを信頼したり拡張を一覧に加えたりすると、bash tool のガードを通らないコード（プロジェクトの `.pi/` の拡張と MCP サーバ、または一覧に加えた拡張）が読み込まれます。そのため、ページを使える人は、Workspace Sandbox、Permission Gate、Shell Review を on にしていても、どれを on にしているか（Protected Paths を含む）によっては迂回できます。Power access の URL を持つ人や、それでサインインしたブラウザも同じです。URL は自分だけで持ち、チームのメンバーに渡さないでください（[browser-access.md の注意](browser-access.md#power-access-と-restricted-access)）。漏れたら **Pi: Browser Access: Reset Power Access** を実行してください。

設定パネルの **VS Code settings** のセクション（[settings.md](settings.md#vs-code-settings)）で、ページは VS Code の user 設定を書けます。ただし、だれがこの PC に届くかを決める Browser Access の設定（`pi.browserAccess.*`）と、ウィンドウとその機能を守る 16 個の設定は、ページからは変えられません: `pi.workspaceSandbox.enabled`、`pi.workspaceSandbox.shellReview`、`pi.workspaceSandbox.shellReviewProvider`、`pi.workspaceSandbox.shellReviewModel`、`pi.workspaceSandbox.shellReviewDeciderThreshold`、`pi.workspaceSandbox.allowedPaths`、`pi.oauth.callbackHost`、`pi.permissionGate.enabled`、`pi.protectedPaths.enabled`、`pi.projectTrust.requireExplicitTrust`、`pi.shellGuard.nonGitBash`、`pi.mcp.enabled`、`pi.mcp.enableInChildSessions`、`pi.codemode.enabled`、`pi.decisionModels.servers`、`pi.decisionModels.roles`。これらは [workspace の設定と守り](security.md#workspace-の設定と守り)の守りです。ページからの書き込みと reset は、行を隠すだけでなく拡張が拒否し、同じ書き込みでも VS Code からなら受け付けます。パネルが編集できるそのほかの `pi.*` 設定は、ページからも変えられます（experimental の設定と一覧は、誰にとっても読み取り専用です）。そのため次の設定も、ページを使える人の手の届くところにあり、Power access の URL を持つ人も同じです。

- `pi.claudeAgentSdk.strictMcpConfig`: off にすると、Claude Agent provider の裏で動く `claude` プロセスが、既定の `true` では無視される `~/.claude.json` と `.mcp.json` の MCP サーバを読みます。呼び出しのたびに読まれ、pi が信頼していない workspace では効果がありません。
- `pi.claudeAgentSdk.webTools`: machine スコープなので、workspace はあなたの `off` や `confirm` を解除できませんが、ページは `auto` に戻せます（[Claude の Web ツールはネットワークに出る](security.md#claude-の-web-ツールはネットワークに出る)）。
- `pi.shellPath`: 上の `shellCommandPrefix` の隣にあたります。`/reload`（ページも送れます）の後は、`bash` tool のコマンドを実行するプログラムを決め、Pi Studio は pi CLI が読む `settings.json` にも写すので、CLI の shell も変わります。
- `pi.browserChat.allowRemoteImages`: user 設定だけから読まれ、すべてのプロファイルで共有されるので、`false` にした後に workspace が画像を戻すことはできませんが、ページは `true` に戻せます。ページを使える人は、[WebView コンテンツセキュリティ](security.md#webview-コンテンツセキュリティ)に書いた受動ビーコンと、画像のアドレスを通したデータの持ち出しを、再び可能にできます。
- `pi.userDefinedTools.enabled`: 上のとおり、ページはユーザ定義ツールを有効にできます。
- `pi.workspaceSandbox.shellReviewEngine`: ページは判定方式を LLM 判定と decider の間で替えられ、それによってコマンドが受ける検査が変わります（[判定方式の選び方](security.md#判定方式の選び方piworkspacesandboxshellreviewengineデフォルト-llm)）。たとえば decider では、`powershell` のコマンドに決定的なパス検査がありません。decider の閾値と、decider が使う decision model は、ページから変えられない守りの設定です。

### Caddy、証明書、ネットワーク

- Caddy は `/` の入口のページを、`/.pi-studio` に Pi Studio のチャットのサーバの決まった文字列を返したポートにだけ渡します。範囲のポートでたまたま別のプログラムが待ち受けていても、そのプログラムは入口のページを返せず、アドレスからアクセスキーを読めません。ただし、範囲のポートを先に取り、同じ文字列を返すローカルのプログラム（共有の PC のほかのユーザーなど）は、返せてしまいます。共有の PC では、Caddy 経由で Power access の URL を使わないか、直接の経路だけを使ってください。
- Caddy 経由の `https` では、端末が Caddy のルート証明書を信頼することを前提にしています（[Caddy を用意する](browser-access.md#caddy-を用意する)の手順 4）。代わりにブラウザの証明書の警告を越えてもページは開きますが、そのとき端末は相手のサーバを確かめません。端末とこの PC の間（たとえば VPN の中）で通信を傍受できる人は、URL の鍵とチャットを読み、エージェントを使えます。
- 同梱の skill `pi-studio-caddy` は、そのための Caddy の用意をエージェントにさせます（[Caddy を用意する](browser-access.md#caddy-を用意する)の手順 3 に、何をし、何を決してしないかがあります）。これを通じて、エージェントは、あなたが承認した後にだけ Caddy をダウンロードし（リリースのチェックサムとの照合で分かるのは、ダウンロードが壊れていないことで、安全であることではありません）、あなたが選んだアドレスでネットワークに待ち受けるプログラムを起動することがあります。proxy origin に届き、鍵の付いた URL を持つ人が、この PC でエージェントを使えます。エージェントのコマンドには、Permission Gate、Shell Review、Workspace Sandbox の守りが、いつもどおり効きます。これらのコマンドをそれらがどう判定するかは、確かめていません。
- Pi Studio は Caddyfile を、Caddy のディレクトリ（`pi.browserAccess.caddyDir`）に `Caddyfile.generated` として書き、origin、ポートの範囲、Caddy のディレクトリが変わると書き直します。動いている Caddy は、読み直すために再起動する必要があります。このファイルは Restricted access の front secret を持つので、あなただけで持ってください（[誰が入れるか](#誰が入れるか)）。
- ページで入力するキーと、ページに貼るサインインのアドレスやコードは、ページの接続を流れます。別の端末からは `https` の origin を使ってください。`http://` の origin では、下のネットワーク（VPN など）が暗号化しないかぎり平文です。
- 使わなくなった SSH の転送や、この PC への VPN の経路は開いたままにしないでください。鍵の付いた URL でチャットのサーバに届く人は、エージェントを使えます。

### 限界

Power access は、自分と同じユーザーで動くプログラム（どのみち `~/.pi/agent` を読めます）や、ブラウザ拡張からは守りません。ほかに次の 2 つの限界があります。

- 1 回限りの URL は、ページが最初に開くタブを決めますが、ページが見られるタブは制限しません。接続の鍵はサーバ全体で 1 つなので、鍵を持つページは、タブの ID を知っていれば、VS Code で開いているどのチャットのタブも開けます。新しいブラウザのタブには鍵がないので、VS Code からもう一度開いてください。
- 1 回限りの URL は、拡張がブラウザを起動するときに渡されるので、そのプロセスの引数に載ることがあります。寿命の短さ（60 秒で固定）がこの危険を狭めます。

別リポジトリの Web ホスト（[`gigamori/pi-studio-web-host`](https://github.com/gigamori/pi-studio-web-host)、[web-host.md](web-host.md) を参照）は同じサーバの検査を使います。違うのは 1 回限りの URL で、Web ホストの URL には期限がありません。最初に開いたブラウザで 1 回だけ使え、それまでは有効なままです。別のブラウザで使うには、ホストをもう一度起動してください。上の 60 秒は Power access のものです。

## Browser Access: Restricted access

Restricted access は、チームのメンバーが、メンバーの入口を通して、ワークスペースのエージェントを使えるようにします（設定のしかたは [browser-access.md](browser-access.md#restricted-access)）。これは Browser Access のモードで、VS Code の Restricted Mode（Workspace Trust）でも Project Trust でもありません。メンバーは、エージェントにこの PC でコマンドを実行させられるので、ホスト（メンバーに配信するために Pi Studio が起動するプロセス）は、メンバーのセッションが何を読め、何を書け、何を実行できるかを制限し、メンバーの操作を記録します。メンバーのモデル呼び出しはすべて、あなたのアカウントで行われます（[誰のサインインで、誰の費用か](browser-access.md#始める前に)）。アクセスを渡す前に読んでください。別プロセスの [Web ホスト](web-host.md)には、このモードはありません。以下は、誰が入れるか、セッションが何を読めるか、どこに書けるか、シェルコマンドでホストが何を拒否するか、何を検査しないか、そのうちどれがあなた次第かを順に説明します。

### 誰が入れるか

- メンバーの入口を通ってだけです。チャットのサーバは `127.0.0.1` の `pi.browserAccess.restricted.portRange` のポートで待ち受け、そこへ直接来たリクエストは、Caddy のヘルスチェックが読む固定の識別文字列（`/.pi-studio`）を除いて拒否します。
- サーバがリクエストを受け付けるのは、次のすべてが成り立つときだけです。リクエストにはヘッダー（header）という名前付きの行が付き、一部はあなたの Caddy が付けます（[用語集](glossary.md#リクエストの-header)）。header が無い、重複している、形が正しくないときはリクエストを拒否し、通すために直すことはしません。`Host` header が `pi.browserAccess.restricted.origins` の origin であること（ページの常時接続（WebSocket）では `Origin` header も同じ origin）。`X-Pi-Front` が front secret と等しいこと。`X-Pi-User` が、英字、数字、`. _ @ + -` からなる 1 から 128 文字のメンバーの ID であること。`X-Pi-Workspaces` が `*` か、このワークスペースの ID を挙げていること。パスがこのサーバのポートとワークスペースの ID で始まること。`/` のワークスペースの一覧は例外で、このワークスペースが挙がっていなくても受け付け、挙がっているワークスペースだけを載せます。
- front secret は 256 ビットの乱数で、`<agentDir>/web-host/front-secret` に置かれます。あなたの Caddy が、メンバーの経路の転送にだけ付けるので、ブラウザには届きません。サーバは、応答、ページ、拡張の出力、監査のどれにも書きません。生成された Caddyfile にも入っているので、そのファイルはあなただけで持ってください。Pi Studio は macOS と Linux ではあなたのユーザーだけが読める形で書き（Windows ではユーザーのプロファイルの権限のまま）、**Create Caddyfile** は secret を隠した写しを見せます（[browser-access.md](browser-access.md#生成される-caddyfile)）。**Pi: Browser Access: Renew Front Secret** で作り直します。
- メンバーの ID とワークスペースは、ページの常時接続（WebSocket）を作るときに接続に結び付けられ、その接続では変わりません。ページがあとで自分について言うことは無視します。ページは `pi.browserAccess.restricted.reauthSeconds`（既定は 900 秒）ごとに閉じて、フロントにもう一度尋ねます。そのため、あなたが外したサインインが使えるのは、その時間とページが再接続する時間までで、Caddy を再起動すればすぐに終わります。すべての接続を一度に閉じるには `/browser restricted restart` か `/browser restricted off` です。
- フロントはあなたのものです。Caddy は、クライアントが送った `X-Pi-Front`、`X-Pi-User`、`X-Pi-Workspaces` を捨ててから、あなたのサインインのファイルを実行します。ファイルは、メンバーの ID とワークスペースを、サインインから設定し、クライアントが送ったものからは設定してはいけません。サインインのファイルが無い、空、またはどちらも設定しないときは、全員を断ります。Power access の URL とそのアクセスキーではここに入れず、メンバーに渡してもいけません（[Browser Access: Power access](#browser-access-power-access)）。
- ダウンロードは `<base>/files/<セッション ID>?path=<パス>` への要求です（`<base>` は `/p/<ポート>/w/<ワークスペース ID>`）。要求は、まず上のすべてを通らなければなりません。そのあと、ブラウザが「ほかのサイトが始めた要求だ」と伝えるとき（`same-origin` 以外の `Sec-Fetch-Site` header があるとき）は、サーバがホストに尋ねる前に 403 で断ります（監査の行は残りません）。ほかのサイトのリンクから、メンバーのブラウザにダウンロードを始めさせることを防ぐためです。形の合わないセッション ID と空の `path` は 404、ホストの判定の失敗は 500 で答えます。残りは[セッションが読める範囲](#セッションが読める範囲)にあります。

### Restricted access の設定

- プロセスは、拡張が見ているとおりの VS Code の user 設定と既定値を読みます。フォルダーの `.vscode/settings.json` は、設定の scope に関係なく読まれないので、プロジェクト側でメンバーに許すことを変えることはできず、1 つのワークスペースだけに変えた設定はここでは効きません。例外が 2 つあり、ワークスペースの設定だけから読まれます: `pi.browserAccess.restricted.auditDir` と `pi.browserAccess.restricted.shareVsCodeHistory` です。1 つのプロジェクトの値がほかに及ばないようにするためです。設定の変更は、動いているプロセスに届きます。
- 設定にかかわらず固定される値があります: sandbox・Shell Review・Protected Paths は有効、Project Trust は明示的な判断が必要、Git Bash 以外のシェルはブロック、Codemode・Git Checkpoint・kanban ボードは無効、Claude の web ツールは確認せず拒否します。llm-wiki は次の項目のとおりです。
- llm-wiki は、読み取り専用の形でだけ、user 設定で `pi.llmWiki.enabled` が on のときだけ読み込まれます。この形では、セッションのツールは `wiki_search` と `wiki_resolve_root` だけで、`wiki_init` と `wiki_write` はありません。`wiki:on` と `wiki:off` はセッションのメモリに保たれ、agent 定義は書かれません。あるのは読み取り専用の `wiki-query` skill だけで、プロンプトはありません。セッションが読める範囲の外の wiki のルートは拒否されます。子セッションにも同じ形が渡ります。この形は、Pi Studio に同梱の llm-wiki モジュールがこの形に対応していると宣言するので、同梱の llm-wiki はこの形で読み込まれます。宣言の無いモジュールは、読み取り専用の形を無視して書き込みのツールを登録する古い llm-wiki なので読み込まれず、Restricted access を起動するたびに、`Pi: Browser Access` の出力チャンネルと VS Code の警告で知らされます。Power access と VS Code のチャットでは、完全な llm-wiki が読み込まれます。
- MCP（`pi.mcp.enabled`、`pi.mcp.enableInChildSessions`）とユーザー定義ツール（`pi.userDefinedTools.enabled`）は、user 設定に従います。以下のファイルとシェルの規則が対象にするのはファイルツールと Bash です。MCP サーバーのツールやユーザー定義ツールは、それらを超える影響を持ちえます。
- Shell Review は `pi.workspaceSandbox.shellReviewEngine` の判定方式で判定します。LLM 判定（デフォルト）では、`pi.workspaceSandbox.shellReviewProvider` と `pi.workspaceSandbox.shellReviewModel` の両方が user 設定にないと、ホストは起動しません。そうでないと、メンバーが `/model` で選んだモデルがそのメンバー自身のコマンドを判定することになるためです。decider ではサーバが動いていてモデルが結び付いている必要があり、答えられない間はシェルコマンドがブロックされます。

### セッションが読める範囲

agent ディレクトリ全体は読めません。セッションが読めるのは次の場所で、system prompt の `Read roots:` に一覧が出ます。この中でも、アクセス規則と下の閉じたディレクトリは適用されます。

- ワークスペースのフォルダー。
- Pi Studio のインストールディレクトリ。
- `pi.workspaceSandbox.allowedPaths` のうち、閉じたディレクトリを除いたもの。閉じたディレクトリの中にある項目は外されます。閉じたディレクトリを含む項目は残りますが、閉じたディレクトリは閉じたままです。こうした重なりごとに、ホストは起動時に警告の行を出します。
- そのセッションに読み込まれた skill のディレクトリ。閉じたディレクトリと重なるものや、agent ディレクトリを含むものは外されます。
- そのセッション自身の scratch ディレクトリ。加えて、読み取り専用で、自分を起動した側のセッションの scratch ディレクトリと、自分が起動した子セッションの scratch ディレクトリ（2 階層まで）。
- 下の書き込み可能なパス。
- 子・孫セッションのセッションファイル（1 つずつ。読み取り専用）。

次の場所は、読み書きのどちらも閉じています: agent ディレクトリの `open-in-browser/`、Caddy のディレクトリ（`pi.browserAccess.caddyDir`。既定は agent ディレクトリの `caddy`）、共有の履歴（agent ディレクトリの `pi-studio-web/shared/sessions` と `pi-studio-web/shared/taskflow-state`）、VS Code がセッションを置くディレクトリ（agent ディレクトリの `sessions`、および `PI_CODING_AGENT_SESSION_DIR` を設定しているときはそのディレクトリ）。そのほか、各ワークスペースの `.pi/mcp.json`、ほかのセッションの scratch ディレクトリ、agent ディレクトリ全体も閉じています。ただし例外が 3 つあります。そのセッションに読み込まれた skill のディレクトリ、scratch のルート（scratch のルート自身の規則で決まります。そのセッション自身の scratch ディレクトリは書け、自分を起動した側のセッションと子セッションの scratch ディレクトリは読め、ほかのセッションのものはアクセスできません）、agent ディレクトリの中にある書き込み可能なパスです。子セッションのセッションファイルも読めたままです。このため、agent ディレクトリの `settings.json`、`models.json`（provider の `apiKey` を含むことがあります）、`mcp.json`、`web-search.json`、`claude-bridge.json`、`trust.json` などのファイルは、ファイルツールからも Bash からも拒否され、`<agent ディレクトリ>/skills/<読み込まれた skill>/SKILL.md` は読めます。

`pi.workspaceSandbox.allowedPaths` の項目のうち agent ディレクトリの中にあるものは、読む範囲から外されます。agent ディレクトリを含む項目は残りますが、agent ディレクトリは閉じたままです。起動時に、閉じたディレクトリのときと同じ警告の行をホストが出します: `<agent directory> is not readable by members although "pi.workspaceSandbox.allowedPaths" lists <entry>.`

リンク（symlink や junction。別の場所を指す名前です。[リンクと hard link](glossary.md#リンクと-hard-link)を見てください）を通る読み取りは、実際にある場所でも検査されます。ファイルツール（`read`、`grep`、`find`、`ls`）と、Bash コマンドが読み取りのアクセスを必要とするすべてのパス（Shell Review が読み取りとして報告したパス、コマンドパーサーが読む位置、ホストが検査する語。[シェルコマンド](#シェルコマンド)を参照）は、書かれたとおりのパスの検査を通ったあと、リンクによって別の場所に着く場合は、その実際の場所でもう一度検査されます。実際の場所は、読む範囲のどれかの中（ルートの綴りか、ルートの実際の場所で比べます）にあり、アクセス規則でも読めなければなりません。junction `<ワークスペース>/jn` が `<agent ディレクトリ>/open-in-browser` を指しているとき、`read <ワークスペース>/jn/access-key` と `cat <ワークスペース>/jn/access-key` は `Shared host: read access refused: "<path>" really lies at "<real path>", outside the allowed roots.` で拒否されます。途中にリンクが無いパスは書かれたとおりに判定し、まだ存在しないパスも書かれたとおりに判定します。「存在しない」以外の理由で実際の場所が分からないときは拒否されます。解決されるのは指定されたパスだけです。リンクを含むフォルダーを再帰的に読むコマンドは、この方法では検査されません（[検査しないもの](#検査しないもの)）。書き込みは、上のとおり実際の場所で検査されます。

メンバーのファイルのダウンロードは、メンバーが開いているセッションの `read` ツールと同じ検査で判定します。ファイルは読む範囲の中にあり、アクセス規則と上の閉じた場所を通り、リンクがパスを別の場所へ向けるときは、実際にある場所でもそれを通らなければなりません。`read` ツールに無い条件がダウンロードには 2 つあります。パスがフォルダーではなく通常ファイルであること、ファイルの hard link が 1 つであることです（別の名前のファイルが、セッションが読めない場所にあるかもしれないため）。相対パスはワークスペースのフォルダーから、次にセッション自身の scratch ディレクトリから取り、`~` はあなたのホームフォルダーから取ります。ホストが答えるのは、同じメンバーの接続が今表示しているセッションだけで、VS Code の履歴の閲覧には答えません。そのセッションを表示しているメンバーは、閲覧者も含めてダウンロードできます。サーバはファイルを開いて、ホストが判定したファイルそのものかを確かめ、監査の行を書いた後でだけ渡します。応答は常にダウンロードであり、ページではありません。種類を示さない添付として送り、ブラウザに、種類を推測しない、中のものを実行しない、写しを残さない、ページのアドレスを渡さないよう伝える header を付けます（`Content-Disposition: attachment`、`Content-Type: application/octet-stream`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'`、`Cache-Control: no-store`、`Cross-Origin-Resource-Policy: same-origin`、`Referrer-Policy: no-referrer`）。そのため、生成された HTML や SVG のファイルがメンバー用入口の origin のページとして開かれ、中の script がメンバーの接続を使うことはありません。保存したファイルをメンバーの端末がどう扱うか（たとえば Office ファイルのマクロ）は、この sandbox の外です。断るときは script の無い短いページで、セッションが読めないパスとメンバーが表示していないセッションは 403、ファイルが無いときや通常ファイルでないときは 404 を返します。

### セッションが書ける場所

- セッションが書けるのは、自分の scratch ディレクトリ `<scratch のルート>/<セッション ID>` と、書き込み可能なパスだけです。scratch のルートは `pi.browserAccess.restricted.scratchDir` で、空なら agent ディレクトリの `pi-studio-web/shared/scratch` です。指定する場合は絶対パスか `~` で始まるパスにします。書き込み可能なパスは `pi.browserAccess.restricted.writablePaths` で、相対パスは各ワークスペースのフォルダーから、絶対パスと `~` で始まるパスはそのまま解決されます。どちらも user 設定だけから読まれます。
- ファイルツール、Bash のパス検査、ホスト自身による書き込みコマンドの書き込み先の検査は、同じ一覧を使います。どの場所でも対象の実体の位置が検査され、別の hard link があるファイルへの書き込みは拒否されます。子セッションにも同じ書き込み可能なパスが渡ります。
- 書き込み可能なパスが、閉じたディレクトリ、ワークスペースの `.git/`・`.pi/`・`.vscode/`、scratch のルートのいずれかと重なるとき、または scratch のルートやワークスペースのフォルダーが閉じたディレクトリと重なるとき、ホストは起動しません。重なるとは、どちらかがもう一方を含むことです。
- メンバーがアップロードするファイルは、ホストが、送られたとおりに、セッション自身の scratch ディレクトリの `uploads/` に保存します。名前はファイル自身の名前からホストが作ります（最後の部分だけ、パスの区切り文字なし、Windows のデバイス名なし、200 バイトまで）。すべての書き込みと同じ検査を通します: セッションが scratch の中に置いたリンクや hard link で、書き込みをほかへ向けさせることはできず、すでにあるファイルを上書きすることもありません。

### シェルコマンド

- Shell Review の前に、ホストは次のものを拒否します: `cmd`・`powershell`・`pwsh`・`wsl`、`zsh`・`dash`・`ksh`・`ash` の `-c`、読み取り系のサブコマンドを含む Git、リンクの作成、作業ディレクトリを変えるシェルラッパーや内側のコマンドを特定できないラッパー、スクリプトや別のプログラムの起動・レジストリの変更を行う Windows のプログラム（`cscript`、`mshta`、`wmic`、`reg`、`setx`、`net` など）、UNC・デバイスのパス（`\\host\share`、`//host/share`。ネットワークのパスを開くと持ち主のアカウントで認証が行われるため）、`PATH` への代入、Pi Studio のインストールディレクトリのスクリプトの実行（同梱の進捗閲覧スクリプトの決まった 1 つの形を除く）、上の場所の外への書き込み。`touch`・`cp`・`mv`・`rm`・`tee` などのよく使う書き込み系のコマンドは、Shell Review に頼らずホスト自身が書き込み先を調べます。
- `bash` コマンドのどこか（引数、`=` の後のオプションの値、コマンド名）にそのまま書かれた、絶対パス、`..` で始まるパス、引用符の無い `~` で始まるパス（`~` か `~/...`）は、閉じた場所の中に当たるとき、またはそれを含むフォルダーに当たるとき、Shell Review が報告するかどうかに関わらずホストが検査します。この拒否に判定モデルは関わりません。閉じた場所とは、閉じたディレクトリ、agent ディレクトリ、scratch のルート（つまりほかのセッションの scratch ディレクトリ）、各ワークスペースのフォルダーの `.pi/mcp.json` です。`~` は、ホストが残す `HOME` と、あなたのアカウントのホームフォルダーの両方として読みます（2 つが違うとき）。当たるかどうかは、書かれたとおりのパス（大文字小文字、末尾のドットと空白は正規化）と、実際の場所（ジャンクション、シンボリックリンク、8.3 形式の短い名前を解決したもの）の両方で決めます。当たったパスは、書かれたとおりのパスがセッションの読める場所にあり、アクセス規則が読むことを許す場合を除き拒否されます。`cat C:/Users/<you>/.pi/agent/settings.json`、`cat ~/.pi/agent/settings.json`、`grep -r token ~/.pi`、`ls C:/Users/<you>`、`cat <scratch のルート>/<ほかのセッション ID>/x`、`ls <scratch のルート>/<ほかのセッション ID>`、`grep -r x <scratch のルート>`、`cat <ワークスペース>/.pi/mcp.json` は拒否され、ホームフォルダーの直下にあるワークスペースのフォルダーでの `ls ..` も拒否されます。セッションに読み込まれた skill のファイル、そのセッション自身の scratch ディレクトリと読める scratch ディレクトリ、閉じたディレクトリを含む `pi.workspaceSandbox.allowedPaths` の項目は拒否されません。ドライブのルート（`/`、`C:/`、`/c`）は、それを含むフォルダーとは数えません。`/` はパスでないことが多いためです（`tr / _`）。コマンドがそのパスを読むかどうかは見ないので、`echo ~` も拒否されます。ホストが追えないディレクトリの移動（`cd -`、`cd "$D"`、ループの中の `cd`）の後にある `..` で始まるパスは、そのフォルダー名が閉じた場所の末尾と一致しうるとき（`../agent/settings.json`）拒否されます。それ以外のそのような語（`/usr/bin/env`、`/dev/null`、`awk '/re/'`、`--prefix=/usr/local`、`~/notes.txt`）と、この方法では場所が分からないパス（[検査しないもの](#検査しないもの)）は Shell Review に任せます。
- コマンドのリテラルな相対パスの語はすべて（引数もコマンド名も。オプションなら `=` の後の値）、コマンドが動くフォルダー（リテラルな `cd` と `pushd` は追います）から解決して、同じようにホストが検査します。Shell Review が報告するかどうかは関係しません。`cat .pi/mcp.json` と `cd .pi && cat mcp.json` は拒否され、ほかのセッションの scratch ディレクトリに当たる `cat ../../<...>/scratch/<ほかのセッション ID>/x` も拒否されます。
- glob の語（引用符の無い `*`、`?`、`[`、`{`）は、それが固定されているフォルダーで検査します。これは、語の値のうち引用符の無い最初の glob 文字より前の部分を、最後の `/` か `\` の直後で切ったものです（引用符とバックスラッシュは bash が読むとおりに読みます）。`cat C:/Users/<you>/.pi/agent/open-in-b*/access-key`、`cat ~/.pi/agent/open-in-b*/access-key`、`cat <scratch のルート>/other-*/x` は拒否されます。前に何も固定されていない glob（`cat */mcp.json`、`cat *.json`）や、`$`、バッククォート、`~user` の後にある glob はホストが検査せず、Shell Review に任せます。
- ホストが追えないディレクトリの移動（`cd -`、`popd`、ループの中の `cd`）の後では、`..` で始まらない相対パスの語も、そのフォルダー名が閉じた場所の末尾と一致しうるときは拒否されます（`cd - && cat mcp.json`、`cd - && ls scratch`）。ほかの相対パスの語は Shell Review に渡ります。
- 普通のコマンドはこれまでどおり動きます: `ls /usr/bin`、`cat /dev/null`、`echo '*'`、`grep -r foo .`、`cat src/*.ts`、普通のワークスペースのファイル、`.pi/rules/` はこの検査では拒否されません。
- コマンドの形では判定しなくなりました。テキストで渡すコード（`python -c`・`node -e`・`bash -c`・`eval` など）、標準入力から読ませるプログラム、scratch のスクリプト、scratch のファイルを引数にすること、scratch を指す変数の代入は、すべて Shell Review に渡り、Shell Review が判定します。共有モードでは確認のダイアログは拒否と同じです。テキストで渡すコードが、Shell Review に irreversible または undetermined と判定されると拒否されます。
- そのセッション自身の scratch ディレクトリにあるスクリプトの単純な実行 1 回（単純なコマンド 1 つで、プログラム名だけで指定したインタープリターとスクリプト、またはスクリプトのパス自体。引数はリテラルで、展開・パイプ・演算子・代入・バックグラウンドを含まないもの）は、Shell Review が undetermined と判定したときは実行され、irreversible と判定したときは拒否されます。書き込み可能なパス・ワークスペースのフォルダー・skill のディレクトリにあるスクリプトにはこの例外が無く、undetermined と判定されても拒否されます。decider では、これらのコマンドに irreversibility の理由があれば拒否されます。
- `uv` でこの例外に当たるのは `uv run --no-project <自分の scratch>/job.py` の形だけです。スクリプトにリテラルの引数を渡せます。プロジェクトを同期し得る通常の `uv run` や、ほかの `uv` オプションを使う形は対象外です。パスの検査と審査は行います。ホストはスクリプト本体を検査しません。`--no-project` を付けても、本体で宣言した依存パッケージを `uv` がインストールすることがあります。
- メンバーがアップロードしたファイルは、セッション自身の scratch ディレクトリのファイルなので、この例外はバイナリを含めてそれらにも当たります: `<scratch>/uploads/tool.exe` をパスで直接実行するのも、scratch のファイルの単純な実行 1 回であり、Shell Review が undetermined と判定したときは確認なしで実行されます。ホストはパスとコマンドの形で判定し、ファイルが何であるかは見ませんし、アップロードされたファイルをスキャンもしません。メンバーにファイルをアップロードさせるかどうかは、あなたが決めます。
- 読み取り系と書き込み系のコマンドだけでできていて scratch ディレクトリの中にしか書かないコマンドは、Shell Review が確認を求める判定をしても実行されます。変えられるのはそのセッション自身の scratch のファイルだけだからです。

### 検査しないもの

ホストが読むのは、書かれたとおりのコマンドです。スクリプトの中のコードや、インタープリターに渡したテキストの中のコードは検査しません。Shell Review が見るのはコマンドとその引数で、スクリプトが何をするかではありません。Taskflow は文脈に加えるプロジェクトファイルを一つずつ検査し、同梱の進捗閲覧スクリプトはプロジェクトディレクトリと `progress.md` の両方を検査します。メンバーがアップロードしたファイルも検査しません。ホストは、送られたとおりに保存します。

閉じた場所（閉じたディレクトリ、agent ディレクトリ、scratch のルート、ワークスペースの `.pi/mcp.json`）へのパスでも、上のようにホストが検査しないものは、Shell Review が報告したときだけ拒否されます。ホストが検査しないのは次のものです。

- 変数（`$HOME/...`、`${HOME}/...`）やコマンド置換で書いたパス、`~<user>` や `~` の後に引用符を含む形（`~/.pi/"agent"/settings.json`）で書いたパス、変数への代入の中のパス（`F=~/.pi/agent/settings.json`）。
- glob 文字より前に何も固定されていない glob、または glob 文字より前に展開がある glob。
- ホストが追えないディレクトリの移動の後にある、その場所を含むフォルダーまで上る `..` か相対パス、またはそのフォルダーを指すパス（`cd - && grep -r token ../..`、`cd - && grep -r token .`）。
- ドライブのルート（`grep -r token /c`）。
- スクリプトの中やインタープリターに渡したテキストの中のパス（`node -e "...readFileSync('...')"`、`python -c`）。
- 閉じた場所を含む、セッションの読めるフォルダーを再帰的に読むコマンド。`grep -r token <ワークスペース>`、`grep -r token .`、`find <ワークスペース> -name mcp.json -exec cat {} +` は `.pi/mcp.json` に届きえます。`pi.workspaceSandbox.allowedPaths` にホームフォルダーがあるときの `grep -r token C:/Users/<you>` は agent ディレクトリのファイルに届きえます。固定されるフォルダーがそのような読めるフォルダーである glob（`cat .pi/*.json`、`cat <ワークスペース>/.pi/m*`）も同じです。フォルダー自体が読めるため、パスの検査では止められません。
- junction や symlink を含むフォルダーの再帰的な読み取り（中に閉じた場所へのリンクがある `grep -r x <ワークスペース>`）。実際の場所まで解決されるのは、指定されたパスだけです。
- 読む範囲の外にあって閉じた場所ではないパス（`cat /c/Windows/win.ini`）。Shell Review が報告したときだけ拒否されます。ホストが検査するのは閉じた場所だけです。パスのような語を含む普通のコマンドを動くままにするためです。

hard link が置かれていれば、それを通して指す先を読めます。メンバーはリンクを作れません（`ln`、`cmd /c mklink`、scratch の外への書き込みは拒否されます）が、あなたやリポジトリが置いた hard link は止められません。

OS による隔離ではありません。プロセスは持ち主の OS ユーザーで動きます。ワークスペースで読めるファイルは持ち主が管理します。インストールした拡張のツールや Shell Review が許したプログラムは、scratch の外に影響することがあります。読めるファイルやそれらのツールが持ち主の環境から隔離されている前提でアクセスを渡さないでください。

### 共有の履歴と書き手・閲覧者・フォーク

- メンバーのセッションは、専用の履歴（agent ディレクトリの `pi-studio-web/shared/sessions`）に置かれ、メンバーのセッションのどの経路からも閉じています。あなたが VS Code で作ったセッションは、その中にありません。
- 1 つのセッションに書けるメンバーは、同時に 1 人で、あとから開いた人は閲覧者です。閲覧者が送るもののうち、セッションを変えるもの、質問に答えるもの、モデルを変えるものは、ホストが拒否し、拒否は監査に残ります。これはページではなく、ホストの検査です。
- VS Code の履歴が共有されるのは、ワークスペースの設定で `pi.browserAccess.restricted.shareVsCodeHistory` が on の間だけです。メンバーが読むのは、ホストが agent ディレクトリの `web-host/history-snapshots/` に作るセッションファイルの写しで、表示が終わると消えます。誰もそこに書けません。設定を off にすると、表示が閉じます。そのフォークは、共有の履歴の通常のセッションです。
- フォークは、選んだメッセージまでのセッションを、フォークしたメンバーのセッションとして共有の履歴に写します。VS Code のセッションから作った写しは、あなたが消すまで `web-host/fork-snapshots/` に残ります。
- 子セッション（たとえばサブエージェント）は、自分を起動したセッションの scratch ディレクトリを読めます。そのセッションのフォークの元になったセッションの scratch ディレクトリは読めないので、親より読める範囲が狭いことがあります。
- セッションの scratch ディレクトリは、メンバー 1 人のものではなく、セッションのものです。そのセッションを開いた人は、書き手でも閲覧者でも、そこのファイルをダウンロードでき、ほかのメンバーがそのセッションへアップロードしたファイルも含みます（[セッションが読める範囲](#セッションが読める範囲)）。フォークは、元になったセッションの scratch ディレクトリを読めるので、そこからもダウンロードできます。

### ホストが守ることとあなた次第のこと

| 範囲                          | ホストが止めるもの                                                                                                                                                                                                                                                                                                               | あなた次第のもの                                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ファイルツール                | 読む範囲の外の読み取り（リンク経由も）、scratch と書き込み可能なパスの外への書き込み、アクセス規則、Protected Paths                                                                                                                                                                                                              | `pi.workspaceSandbox.allowedPaths` に挙げたもの、ワークスペースの `.pi/access-rules.yaml`                                                                                                                        |
| Bash                          | 固定の拒否、コマンドに書かれた閉じた場所へのパス（相対パスや、固定されるフォルダーのある glob も）、判定の結果                                                                                                                                                                                                                   | 判定に選ぶモデルと、`AGENTS.md` の実行についての記述。判定の結果はモデルの意見で、ホストが読まないものは[検査しないもの](#検査しないもの)にあります                                                              |
| 拡張、MCP、ユーザー定義ツール | Codemode と使用量制限の自動再開は off。MCP とユーザー定義ツールは、あなたの設定が on にしたときだけ on                                                                                                                                                                                                                           | インストールした拡張やツールがすること。これらは sandbox を通りません                                                                                                                                            |
| 子セッション                  | 親と同じ方針                                                                                                                                                                                                                                                                                                                     | あなたの delegation の設定                                                                                                                                                                                       |
| ファイルの送受信              | アップロードは、すべての書き込みと同じ検査を通して、セッション自身の scratch ディレクトリにだけ入る。ダウンロードは、メンバーが開いているセッションについて、そのセッションが読めるものだけを、hard link が 1 つの通常ファイルとして、ページとしては表示されないダウンロードで渡す。アップロードとダウンロードはすべて監査に残る | アップロードされたファイルをエージェントが実行したときの動き（[シェルコマンド](#シェルコマンド)）。scratch ディレクトリのファイルは、そのセッションを開く人全員に開かれている。消すものは無い                    |
| Taskflow と llm-wiki          | 書き込みのツールも、書き込むフックも無い                                                                                                                                                                                                                                                                                         | llm-wiki は読み取り専用の形だけで読み込まれ、`pi.llmWiki.enabled` が on のときだけです（[Restricted access の設定](#restricted-access-の設定)）                                                                  |
| 誰が入れるか                  | front secret、メンバーの ID とワークスペース、host と origin、パス（[誰が入れるか](#誰が入れるか)）                                                                                                                                                                                                                              | あなたのサインインのファイル、そこに誰がいるか、変更後の Caddy の再起動、sshd の `PermitOpen`、ファイアウォール、メンバーが信頼する証明書、Caddy の admin API を off に保つこと、ログレベルを DEBUG にしないこと |

Restricted access は OS の sandbox ではありません。[検査しないもの](#検査しないもの)を参照してください。

## Browser Access: Restricted access の監査

Restricted access のプロセスは、メンバーの操作を監査に記録します。各操作をメンバーとセッションまでたどれるようにするためです。Pi Studio に監査を表示する機能はありません。ファイルは自分の道具で読みます。

### 書く場所

- `pi.browserAccess.restricted.auditDir` が示すディレクトリです。この設定はワークスペースの値だけを読み、ユーザー設定の値は使いません。空なら agent ディレクトリの `web-host/audit/<ワークスペース ID>/` です。
- 値は絶対パスか `~` で始まるパスにします。相対パス、UNC パス（`\\host\share`、`//host/share`）、デバイスのパス（`\\?\`、`\\.\`）、Windows でドライブの無いパスは拒否され、Restricted access は起動しません。ワークスペース、scratch のルート、書き込み可能なパスの中にあるディレクトリと、それらを含むディレクトリも同じです。そこではメンバーが読めてしまうからです。
- このディレクトリは、[セッションが読める範囲](#セッションが読める範囲)のほかの閉じたディレクトリと同じく、メンバーのどの経路からも閉じています。メンバーのファイルツールとシェルのコマンドは、読むことも書くこともできません。
- ディレクトリは Restricted access の起動のときに 1 回だけ読みます。動作中に設定を変えても、次の起動まで変わらず、そのことが通知されます。
- 日ごとに 1 つのファイル `<YYYY-MM-DD>.jsonl`（ローカルの日付）に、1 行に 1 つの記録を、[JSONL](glossary.md#jsonl) の形（1 行に 1 つの JSON）で書きます。書くのはそのワークスペースの Restricted access のプロセスだけで、1 行ずつ追記します。
- 何も消しません。監査は fork の写しと同じく、管理者が消すまで残ります。

### 1 行に入るもの

どの行にも次の欄がこの順にあります。`time`（ローカルのオフセット付きの ISO 8601）、`seq`（ディレクトリの中の行の番号。1 から）、`workspace`（ワークスペース ID）、`run`（Restricted access のこの起動の ID）、`connection`（ホストがブラウザの接続ごとに付ける ID）、`user`（フロントが送ったメンバーの ID）、`origin`（接続が通ったメンバー用入口）、`session`、`op`、`result`（`ok`・`refused`・`failed`）、`reason`（コードか `null`）、`detail`（操作の ID・コード・数・パス）、`prev`（下）。当てはまらない欄は `null` です。`download` の行には `connection` がありません。ダウンロードはページの接続ではなく、独立した要求だからです（`user`、`origin`、`session` は入ります）。

操作（`op`）:

- `host_start`、`host_stop`（`reason`: `off`・`restart`・`exit`）、`host_end_unrecorded`。最後は、前の最後の行が `host_stop` でないときに、次の起動で `host_start` の前に書きます。プロセスが停止の行を書かずに終わったことを示します（Windows では、VS Code の窓のプロセスが異常終了すると子のプロセスも一緒に終わります）。
- `connection_open`、`connection_close`（`reason`: `closed`、停止で終わったときは `host_stop`）。
- `session_create`、`session_resume`。接続がセッションを表示し始めたとき。`detail.scratch` にそのセッションの scratch のディレクトリがあります。
- `session_fork`。新しいセッションで、`detail.sourceSession`、`detail.sourceEntry`（分岐点のエントリ）、`detail.sourceKind`（`shared` か `vscode`）、`detail.scratch` があります。`fork` はメンバーの要求で、fork を作る前に書きます。作れなかった fork には `result: failed` の `fork` の行が付きます。
- `history_view_start`、`history_view_end`（`reason`: `left`・`unshared`）。VS Code の履歴の閲覧です。
- `send`。`detail.mode` が `prompt`・`steer`・`follow_up`・`edit`（`detail.entry` に編集したエントリ）です。送ったメッセージそのものは `message_saved` が指します。セッションがユーザーの役割のメッセージを保存したときに書き、`detail.entry` にそのエントリ ID があります。送信と、それが作ったエントリは、そのセッションの中で順に続きます。
- `abort`、`answer`（エージェントの質問への回答）、`model`、`thinking`（決まったレベルのときは `detail.level`）、`compact`、`rename`、`new_session`、`resume`、`command`（スキル・プロンプト・拡張のコマンド）、`message`（そのほかのセッションを変えるメッセージ。プロトコルの種類付き）。
- `lock`。`detail.from` と `detail.to` が `free`・`held`（取得）・`grace`（書き手の接続が切れた）・`running`（書き手なしで実行が続く）です。`held` から `free` は解放、`grace` から `free` は猶予の期限です。
- 拒否: その操作が `result: refused` で、`reason` が `viewer`（閲覧者が書き手だけの操作を送った）か `not_served`（Restricted access が扱わない）です。
- `system_write`。ページが送っていない書き込みで、`detail.what` が次のどちらかです。`subagent_result` はバックグラウンドの実行の結果です。`browser_access_files` は、run が作った・変えたファイルの記録です（[browser-access.md](browser-access.md#ファイルのアップロードとダウンロード)）。`detail.entry` はセッションファイルの中のそのエントリの ID で、`scratch`・`descendant`・`writable`・`workspace` は、場所ごとの行の数です。ホストが分かるときは、`user` はその run を始めたメンバーです。
- `upload`。メンバーがメッセージと一緒に送ったファイル 1 つごとに、ホストが保存した後で書きます。`result: ok` のとき、`detail` に `path`（保存した絶対パス）、`size`、`sha256`（バイト列の）があります。`result: failed` のとき、`reason` は `invalid`（添付に中身がない）、`scratch`（セッションの scratch ディレクトリを作れない、または別の場所へ向けられている）、`outside_scratch`（scratch の中のリンクや hard link がファイルをそこの外へ向ける）、`names_taken`（番号を進めた名前がすべて使われている）、`write_failed`（ファイルシステムが断った）のいずれかで、`detail` には `path: null` と、読めたときは送られたものの `size` と `sha256` があります。
- `download`。メンバーがファイルを求めた要求です。`result: ok` のとき、`detail` に `path`（判定した絶対パス）と `size` があります。拒否は `result: refused` で、`detail.path`（パスを判定する前に断ったとき（`not_shown`、`history_view`、`no_read_policy`）は null）と `detail.size: null`、`reason` があります。`reason` は次のとおりです。`not_shown`（そのメンバーのどの接続もそのセッションを表示していない）、`history_view`（そのセッションが VS Code の履歴の閲覧）、`no_read_policy`（そのセッションの sandbox に判定に使う読み取りの方針がない）、`outside_read_roots`、`closed`（閉じたディレクトリ、ほかのセッションの scratch ディレクトリ、`.pi/mcp.json`）、`access_rules`、`linked`（リンクがパスをセッションが読めない場所へ向ける）、`hard_link`、`replaced`（サーバが開いたときに別のファイルがあった）、`not_found`、`not_a_file` です。`unopened`（サーバがファイルを開けなかった）は `result: failed` です。サーバがホストに尋ねずに自分で断る要求には、行が残りません。ほかのサイトの `Sec-Fetch-Site`、フロントの証明が無いこと、形の合わないセッション ID、空の `path`、ホストの判定の失敗です。

添付ファイルを保存できなかった送信は、監査では、`send` の行（どの送信とも同じように、送信を実行する前に書きます）に、`result: failed` とその理由を持つ `upload` の行が続く形で現れます。その送信の `message_saved` の行は無く、メッセージはモデルに届きません。ページは「Not sent: an attached file could not be saved. Send it again, or without that file.」を示します。監査は追記しかしないので、`send` の行は残ります。保存したファイルの `upload` の行を書けないときは、その送信で保存したファイルを消し、監査が記録できないほかの操作と同じように送信を断ります。

書かないもの: メッセージ・回答・名前の本文、コマンドの引数、モデルの ID、ファイルの中身、フロントの証明（front secret）、アクセス鍵。ファイルのパスは例外です。`upload` と `download` の行には絶対パスが入り、メンバーがファイルに付けた名前を含みます。ファイルが消えた後でも、何を持ち込み、何を持ち出したかをたどれるようにするためです。

### hash のつながり

行はつながっています。各行は前の行の指紋（`prev` のフィールド）を持つので、途中の行を書き換える、足す、消すと、つながりが切れます。`prev` は、前の行の SHA-256 の hash を小文字の 16 進で書いたものです。前の行を、ファイルのとおりのバイト列のまま、改行を除いて hash にします。日の最初の行は前の日の最後の行に続き、ディレクトリの最初の行は 64 個の 0 に続きます。確かめるには、日ごとのファイルを名前の順に読み、各行の `prev` を前の行の hash と、`seq` を前の行の番号に 1 を足したものと比べます。Git Bash や Linux のシェルでは、ファイルの 5 行目の hash は `sed -n 5p 2026-12-16.jsonl | tr -d '\n' | sha256sum` で得られます。

これで分かるのは、途中の行の書き換え・追加・削除です。最後のファイルの末尾を切り詰めたことは分かりません。あなたの OS ユーザーで動くプログラムが、ファイルとつながりをまとめて書き換えることも防げません。それに備えるなら、ファイルを定期的に別の場所へ写してください。

### 監査に書けないとき

- Restricted access は、ディレクトリを作り、最後の行を読み返し、起動の行を書けないと起動しません。
- 行を書けない間（容量が無い、権限が無い、最後の行が監査の行として完全でないファイル）は、その操作をせず、記録できないために操作できないことと、管理者に連絡してほしいことをメンバーに伝えます。新しい接続も受け付けません（ページにも同じ内容が出ます）。すでに実行中の応答は続きます。応答の中で呼ばれるツールは監査の対象外です。
- 書けなくなったときと書けるようになったときに通知が届き、Restricted access の状態に、今書けるかどうかが出ます。
- 操作のたびに書き直しを試み、書けるようになれば操作を受け付けます。書けなかった間に拒否した操作を後から書くことはありません。
- 行の途中までしか書けなかった（途中で容量が尽きた）ときは、ファイルが完全な行で終わらないので、その部分を管理者が取り除くまで書けないままです。

## 関連ページ

- [browser-access.md](browser-access.md): Browser Access を有効にする方法、使い方、Caddy と Restricted access の用意、確かめること。
- [security.md](security.md): そのほかの守り、[workspace の設定と守り](security.md#workspace-の設定と守り)、[アクセス規則](security.md#アクセス規則)。
- [web-host.md](web-host.md): 別プロセスの Web ホスト。Restricted access はありません。
- [settings.md](settings.md#browser-access): Browser Access のすべての設定。
- [トラブルシューティング](browser-access.md#トラブルシューティング): ページが開かないとき、メンバーが断られるとき。
