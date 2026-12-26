# セットアップ

> English: [en/setup.md](../en/setup.md)

コマンドパレットの **`Pi: Setup`** は、Pi Studio が選ぶまで off や未設定のままにしている項目を、順に案内して設定するコマンドです。質問を 1 つずつ出し、変更する内容を見せ、確認してから書き込みます。選び直したいときは、何度でも実行し直せます。

何を尋ねるかと、このページでの言葉の意味です。

- **ガード**: 安全のための層、[Workspace Sandbox](glossary.md#workspace-sandbox-と許可パス)、[Shell Review](glossary.md#shell-review)（シェルコマンドを実行する前に、モデルが 1 つずつ判定します）、[Protected Paths](glossary.md#protected-paths)、[Permission Gate](glossary.md#permission-gate)、[Shell Timeout](glossary.md#shell-timeout) です。手順 3 が、**ガードのレベル**という 1 つの選択でまとめて設定します。それぞれの働きは [security.md](security.md) にあります。
- **便利な機能**: [サブエージェント](glossary.md#サブエージェントと子セッション)、[taskflow](taskflow.md)、[role mode](role-mode.md) などを on にする 14 個の設定です（手順 4）。
- **子セッション**は、サブエージェントが働くセッションです。**orchestrator skill** は、to-do リストを持つ文書を読み、各手順を専用の子セッションで実行する [skill](glossary.md#skill) です。手順 6 が、子セッション用のモデルを選びます。
- **Browser Access** は、チャットをブラウザに表示します（あなた自身のための [Power access](glossary.md#power-access) と、チームのメンバーのための [Restricted access](glossary.md#restricted-access)）。**origin** は、端末が開くアドレスで、たとえば `https://10.8.0.4:8443` です。それに答える Web サーバが [Caddy](glossary.md#caddy) です。手順 7 が origin を設定します。
- **`AGENTS.md` のルール**: このマシンについての事実をエージェントに知らせるために、[`AGENTS.md`](glossary.md#agentsmd-とコンテキストファイル) に入れる文章です（手順 9）。

書き込めるもの:

- **user 設定**（VS Code の User スコープ）。フォルダの `.vscode/settings.json` には書きません。値は設定エディタと user の `settings.json` に出ます。
- **`AGENTS.md`**（agent ディレクトリのグローバルなものか、最初のワークスペースフォルダのもの）と、`<agent ディレクトリ>/skills/orchestrator` の **orchestrator skill**。どちらも、それぞれの確認を通してから書きます。agent ディレクトリは、`PI_CODING_AGENT_DIR` が別の場所を指していなければ `~/.pi/agent/` です。

プログラムのインストールや起動はしません。質問を Esc で閉じても、それだけで何かが書き込まれることはありません。[取り消し](#取り消し)を見てください。

## これは必要か

最初は要りません。Pi Studio はこれなしでも動きます。`Pi: Setup` が on にする機能は既定で off で、どれも設定エディタで 1 つずつ on にもできます（[settings.md](settings.md)）。これらの選択をまとめて行い、書き込む前に変更の内容を見たいときに、`Pi: Setup` を実行します。

| したいこと                                              | すること                                                                                                                                                                                           |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| まず Pi Studio を試す                                   | 実行しません。下の行のどれかをしたくなったら戻ってきます。                                                                                                                                         |
| 安全のための層を on にする                              | 実行して、[手順 3](#3-ガードのレベル)でレベルを選びます。先に [security.md](security.md) を読んでください。                                                                                        |
| サブエージェント、taskflow などのエージェント機能を使う | 実行して、[手順 4](#4-便利な機能)で便利な機能に yes と答えます。または、使いたいものだけを [settings.md](settings.md) で on にします。                                                             |
| Browser Access だけ使う                                 | 実行しません。[browser-access.md](browser-access.md#有効にする)に従います。セットアップは最初にガードのレベルを聞き、レベルは手で入れたガードの設定を上書きします（[手順 3](#3-ガードのレベル)）。 |

手順へ飛ぶことはできませんが、多くの質問は断れます。手順 2 を断ると orchestrator skill を飛ばし、手順 7 で **Leave as is** を選べば何も変わらず、手順 9 の `AGENTS.md` の一覧で Esc を押せばその手順を飛ばします。手順 3 と 4 は必ず何かを決めます。ガードのレベルは絶対で、手順 4 は 14 個の設定を on にするか、削除するかのどちらかです。

## 手順

| 手順                                                   | 聞かれる条件                                                                                  | 変えうるもの                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------ |
| [1. ツールの確認](#1-ツールの確認)                     | 常に                                                                                          | なし                                       |
| [2. orchestrator skill](#2-orchestrator-skill)         | 常に                                                                                          | agent ディレクトリの `skills/orchestrator` |
| [3. ガードのレベル](#3-ガードのレベル)                 | 常に                                                                                          | ガードの設定                               |
| [4. 便利な機能](#4-便利な機能)                         | ガードのレベルが **Same as pi** でないとき                                                    | 14 個の設定                                |
| [5. Shell Review のモデル](#5-shell-review-のモデル)   | **Strict** のときだけ                                                                         | 2 個の設定                                 |
| [6. 子セッション用のモデル](#6-子セッション用のモデル) | orchestrator skill が置かれていて、レベルが **Same as pi** でなく、便利な機能を on にしたとき | 9 個の設定                                 |
| [7. Browser Access](#7-browser-access)                 | 常に                                                                                          | 1〜3 個の設定                              |
| [8. 確認と設定の書き込み](#8-確認と設定の書き込み)     | 変わる設定があるとき                                                                          | 手順 3〜7 で選んだ設定を書く               |
| [9. AGENTS.md のルール](#9-agentsmd-のルール)          | 常に                                                                                          | `AGENTS.md`                                |
| [10. リロード](#10-リロード)                           | 何かを書き込んだとき                                                                          | なし                                       |
| [11. Web 検索の紹介](#11-web-検索の紹介)               | 取り消さなかったとき                                                                          | なし                                       |

手順 3〜7 は選択を集めるだけです。手順 8 で **Apply** を押すまで、設定は何も変わりません。

## 1. ツールの確認

`uv`、`node`、Windows では Git Bash（**Shell** 設定で解決される、Pi Studio が使う bash）が `PATH` にあるかを調べます。調べるだけで、何も起動せず、何もインストールしません。足りないものがあると、そのツールと入手先を並べたダイアログが出て、**Check again**、**Continue without**、Cancel を選べます。何も足りなければ、ダイアログは出ません。

- `uv` は Python の部分を動かします。taskflow は hook を `uv` 経由で動かし、[llm-wiki](llm-wiki.md) も `uv` を使います。`uv` が無いまま手順 4 で taskflow を on にすると、確認の画面に、`uv` を入れるまで taskflow は動かないという警告が付きます。
- `node`: Pi Studio 自身は、`PATH` に `node` が無くても動きます。VS Code に同梱の Node.js の上で動くためです（[getting-started.md](getting-started.md)）。ここで `node` が見つからなくても、Pi Studio は止まりません。`npm:` で始まる source の package を入れるときには必要で、それは `npm` を実行し、`npm` は `PATH` の Node.js を必要とするためです（[packages.md](packages.md)）。
- Git Bash（Windows のみ）は、`bash` ツールが使う bash です。

入れたばかりのツールは、この VS Code を再起動するまで見えないことがあります。Cancel（または Esc）でセットアップを終わります。

## 2. orchestrator skill

orchestrator skill は、todo リストを持つ文書を読み、各手順を独立した subagent のターンとして 1 つずつ実行する skill です。セットアップは、[`gigamori/ai-agent-toolkit`](https://github.com/gigamori/ai-agent-toolkit) リポジトリ（ブランチ `main`）の `skills/orchestrator` ディレクトリからダウンロードできます。

1. ダイアログが、skill が入っているかを知らせ、**Check GitHub** を求めます。押すと、サインインせずに GitHub へ接続し、最新の commit とファイルの一覧を調べます。Cancel なら、この手順を飛ばします。
2. 2 つ目のダイアログが、これから行うことを示します。初めてのインストールなら、ファイルの数とサイズ、commit、置き場所です。更新なら、追加・変更・削除されるファイル、**手で変えたファイル（その変更は失われます）**、あなたが足したファイル（削除されます）です。**Continue** でダウンロードして置きます。

ファイルはまず一時ディレクトリに書き、GitHub が示したサイズで全部届いたときだけ、古いディレクトリと入れ替えます。置いたディレクトリの `.pi-studio-orchestrator.json` に、commit と各ファイルのハッシュが残ります。次の実行では、これで手で変えたファイルが分かり、最新の commit と同じなら「すでに一致している」と知らせます。

`skills/orchestrator` が、リンク（シンボリックリンクかジャンクション）、git checkout（`.git` がある）、ファイルのどれかのときは、メッセージを出して、そのままにします。この記録が無いディレクトリは、セットアップが置いたものではないとダイアログが伝えたうえで、確認してから置き換えます。`skills` 自体がリンクのときは、リンク先にファイルを書き、ダイアログがそれを伝えます。GitHub に届かないときは、この手順だけが失敗を報告し、ほかの手順は続きます。skill は、最後の[リロード](#10-リロード)で読み込まれます。

## 3. ガードのレベル

最初の質問（「Pi setup (1/2): guards」）は、[安全の層](security.md)を 1 つの選択でまとめて設定します。

| レベル          | user 設定への影響                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Same as pi**  | このセットアップが書く設定を、ガードも便利な機能もすべて削除し、既定（off）に戻します。便利な機能の質問は飛ばします。審査モデルの設定と、子セッション用モデルの設定はそのままです。                    |
| **Recommended** | `pi.workspaceSandbox.enabled`、`pi.protectedPaths.enabled`、`pi.permissionGate.enabled`、`pi.shellTimeout.enabled` を on にし、`pi.workspaceSandbox.shellReview` を削除します（Shell Review は off）。 |
| **Strict**      | **Recommended** の 4 つに、`pi.workspaceSandbox.shellReview` を足します。手順 5 で、シェルコマンドを審査するモデルを選びます。                                                                         |

![セットアップの最初の質問「Pi setup (1/2): guards」: Same as pi、Recommended、Strict の 3 つが、1 行の説明つきで並ぶ](../images/setup-guard-level.png)

各層の働きは [Workspace Sandbox](security.md#workspace-sandboxpiworkspacesandboxenabledデフォルト-無効)、[Shell Review](security.md#shell-reviewpiworkspacesandboxshellreviewデフォルト-無効)、[Permission Gate](security.md#permission-gatepipermissiongateenabledデフォルト-無効)、[Protected Paths](security.md#protected-pathspiprotectedpathsenabledデフォルト-無効) を見てください。

**Shell Timeout（`pi.shellTimeout.enabled`）** は **Recommended** の 4 つ目の設定です。チャットの `bash` と PowerShell の呼び出しすべてに、`pi.shellTimeout.seconds`（既定 600 秒）の時間制限を付けます。制限を指定しない呼び出しにはこの値が付き、それより長い指定は、この値まで切り詰められ、制限を過ぎたコマンドはツールが止めます。もっと長くかかるコマンドは、バックグラウンドで動かして、後で確かめる必要があります。子セッションには、この設定にかかわらず、専用の 600 秒の制限があります。`/reload` の後に効きます（[settings.md](settings.md#extensions)）。対象と、見えるものは [Shell Timeout](security.md#shell-timeoutpishelltimeoutenabledデフォルト-無効) にあります。

**レベルは絶対です。** レベルが値を決める設定は上書きし、決めない設定は user 設定から削除して既定に戻します。手で入れた値も同じで、既定と同じ値も削除します。変わる設定は、確認の画面にすべて並びます。

ワークスペースの設定が user の値を上書きすることがあります。確認の画面では、その行に `a workspace setting overrides this value; in effect now: …` と付きます。スコープが machine か application の設定は、ワークスペースの値を無視します。

## 4. 便利な機能

2 つ目の質問（「Pi setup (2/2): convenience features」）は、次の 14 個の設定をまとめて on にするか、user 設定から削除するかを聞きます。

| 設定                                                                       | 有効になるもの                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `pi.subagent.enabled`、`pi.subagent.nested`、`pi.subagent.depthLimit`（2） | [Subagent](subagent.md)、入れ子の subagent、入れ子の深さ 2                |
| `pi.skillFork.enabled`                                                     | `context: fork` を付けた skill（隔離したセッションで動く）                |
| `pi.subagent.explicitModels`（`"registry"`）                               | 呼び出しごとの[モデル指定の経路](subagent.md#呼び出しごとのモデル指定)    |
| `pi.taskflow.enabled`、`pi.taskflow.kanban.enabled`                        | [taskflow](taskflow.md)と[カンバンボード](kanban.md)                      |
| `pi.roleMode.enabled`                                                      | [Role mode](role-mode.md)                                                 |
| `pi.btw.enabled`、`pi.remove.enabled`                                      | コマンド `/btw` と `/remove`                                              |
| `pi.usageLimitResume.fiveHour`                                             | 5 時間の利用上限の後の[自動再開](usage-limit-resume.md)                   |
| `pi.gitCheckpoint.enabled`                                                 | [Git Checkpoint](checkpoint.md)                                           |
| `pi.askUser.enabled`                                                       | エージェントの `ask_user` ツール                                          |
| `pi.nestedAgentsMd.enabled`                                                | セッションの作業ディレクトリより下の `AGENTS.md` をエージェントに知らせる |

深さ 2 は既定なので、セットアップは、あなたの値が違うときだけ書きます。有効にしない場合、これらの設定は user 設定から削除され、自分で on にしていたものも既定に戻ります。

**自動再開は、誰も見ていない間にお金を使うことがあります。** `pi.usageLimitResume.fiveHour` は、5 時間の使用量制限が解けた後に、タスクを続けるためのメッセージを Pi Studio が自動で送るようにします。このメッセージは、あなたが送ったのではない、プロバイダへの課金されうるリクエストです。確認の画面は、これを警告しません。セットアップは `pi.usageLimitResume.weeklyOrLonger` は on にしません。自動再開を off のままにするには、ほかの便利な機能を [settings.md](settings.md) で 1 つずつ on にするか、セットアップの後で `pi.usageLimitResume.fiveHour` のチェックを外します。対象のプロバイダとエラーは [usage-limit-resume.md](usage-limit-resume.md) にあります。

有効にするときは、確認の画面に 2 つの注意が付きます。`pi.skillFork.enabled` で動かす skill は、信頼の確認なしで子セッションでシェルコマンドを実行できます。`"registry"` では、モデルが子のために利用可能な任意のモデルを指名でき、高価なモデルが知らないうちに選ばれることがあります。

## 5. Shell Review のモデル

**Strict** では、Shell Review がシェルコマンドを実行する前に、毎回モデルに尋ねます。選択肢は次のとおりです。

- **Keep the current review model**: `pi.workspaceSandbox.shellReviewProvider` と `shellReviewModel` の両方が設定されているときだけ出ます。
- **`google / gemini-3.5-flash`（Recommended）**: あなたの認証で使えるときだけ出ます。Shell Review で測ったモデルです（[推奨モデル](security-shell-review.md#推奨モデル)）。
- **Choose a model**: 認証で使える任意のモデルを選びます。
- **Use the session's model**: 2 つの設定を削除します。セッションのモデルでの審査は測っていません。

確認の画面には、選んだモデルが書かれ、推奨以外を選んだときは、測ったのは推奨の組だけだという注意が付きます。使えるモデルが 1 つも無いときは、`/auth` でのサインインを案内し、何も変えずに終わります。

この手順が聞かれるのは **Strict** のときだけです。[Restricted access](browser-access.md#restricted-access) も、レベルにかかわらず、この 2 つの設定を必要とします。**Recommended** では、起動する前に `pi.workspaceSandbox.shellReviewProvider` と `pi.workspaceSandbox.shellReviewModel` を自分で設定してください。

## 6. 子セッション用のモデル

orchestrator skill は、各手順を 3 つのレベル（`basic`、`pro`、`ultra`）のどれかの子セッションに渡し、レベルごとにモデルが要ります。そのため、この質問は、orchestrator skill が置かれていて、ガードのレベルが **Same as pi** でなく、便利な機能を on にしたときだけ出ます。9 個の `pi.childSession.model.*` を設定します（[タスク難度モデルの設定](subagent.md#タスク難度モデルの設定)）。

- **Keep the current models**: 3 つのレベルすべてに provider と model があるときに出ます。thinking を設定していなければ、既定の `inherit` と見なします。
- **One model for all three levels**: モデルを 1 つ選びます。thinking は basic が `low`、pro が `medium`、ultra が `high` です。そのモデルがその段階を持たないときは、持つ段階のうち最も近いものにします（同じ近さなら低い方）。段階を 1 つも挙げないモデルなら `inherit` です。
- **Choose each level**: basic、pro、ultra の順に、モデルと thinking を選びます。

使えるモデルが 1 つも無いときは、`/auth` でのサインインを案内し、何も変えずに終わります。

## 7. Browser Access

この手順は、[Browser Access](browser-access.md#有効にする)を設定します。設定ごとに効く範囲が違うので、質問は分かれています。Power access のスイッチ `pi.browserAccess.power.enabled` は、セットアップを実行しているプロファイルのものです。2 つの origin のリストは、すべての VS Code プロファイルで共有されます。`pi.browserAccess.power.origins` は Power access の入口（管理者の入口）、`pi.browserAccess.restricted.origins` は Restricted access の入口（メンバーの入口）です。

この手順が書くのはこの 3 つの設定だけで、実際に効いている値を示します。

最初の質問は、今の状態を示し、4 つの選択肢を出します。

- **Leave as is**: 何も変えず、これ以上質問しません。
- **Turn on Power access (this profile)**: `pi.browserAccess.power.enabled` を `true` にし、続けて origin を聞きます。
- **Turn off Power access (this profile)**: `false` にします。origin は聞かず、そのままです。
- **Change the origins only**: スイッチはそのままで、origin を聞きます。

![セットアップの Browser Access の質問: Leave as is（今の設定を示す）、Turn on Power access (this profile)、Turn off Power access (this profile)、Change the origins only の 4 つ](../images/setup-browser-access.png)

origin は、Power access、Restricted access の順に、2 つのリストで聞きます。各リストは、チェックボックスつきの選択リストです。

- 今あるの origin にはチェックが入っています。残すならそのまま、外すならチェックを外します。
- 候補の origin はチェックが外れています。追加するならチェックを入れます。候補は、この PC のネットワークインターフェースの IPv4 アドレス（ループバックを除く）ごとの `https://<アドレス>:<ポート>` と、`https://localhost:<ポート>` です。ポートは、Power access が 8443、Restricted access が 8444 です。2 つの入口は別のポートを使う必要があるためです。
- **Type another origin** は、origin の形（scheme、ホスト、既定でないときだけポート）を検査する入力欄を開きます。

![セットアップの Power access の origin のリスト。絞り込み欄に `localhost` と入力した状態: 候補の `https://localhost:8443` と、すでにリストにある `https://localhost:9443`（`listed now` と表示）の両方にチェックが入っている。絞り込まないと、リストにはこの PC のアドレスも並ぶ](../images/setup-browser-origins.png)

origin は 1 件ずつ追加・削除され、ほかは残ります。1 つのリストに、VPN 上の端末向けの `https://10.8.0.4:8443` のような VPN アドレスと、SSH のポートフォワード越しにこの PC に届くブラウザ向けの `https://localhost:8443` を、同時に入れられます。変更しないままリストを確定すると、そのまま残ります。どの質問でも Esc を押すとセットアップを中止します（[取り消し](#取り消し)）。

origin のリストを書く前に、新しいリストをポート範囲（`pi.browserAccess.power.portRange` と `pi.browserAccess.restricted.portRange`）と合わせて検査します。2 つの入口が同じポートを使わないこと、2 つの範囲が重ならないこと、origin のポートが範囲の中に入らないことが条件です。衝突があれば、どちらの origin のリストも書きません（スイッチは、on か off を選んでいれば書きます）。確認の画面に理由が出ます。

確認の画面には、該当するときに次の注意も付きます。

- Power access の origin に届き、Power access の URL を持つ人は、この PC でエージェントを使えます。URL は自分だけで持ってください（[browser-access.md](browser-access.md#power-access-と-restricted-access)）。
- メンバーは、Caddy のディレクトリにある認証ファイル `restricted-auth.caddy` を通して、メンバーの入口にサインインします。このファイルは管理者が書きます。誰かを通すようになるまで、メンバーの入口は全員を断ります。セットアップが書くのは Restricted access の origin だけです。起動はそのあと、ワークスペースのウィンドウで `/browser restricted on` を実行して行います。その前に、サインインのファイルを書き、既定のエンジンではシェルコマンドを判定するモデル（user 設定の `pi.workspaceSandbox.shellReviewProvider` と `pi.workspaceSandbox.shellReviewModel`）を設定しておきます: [browser-access.md](browser-access.md#restricted-access)。
- 2 つの origin のリストは、全プロファイルに効きます。プロファイル自身の `settings.json` にどちらかの値があると、そのプロファイルではその値が残り、セットアップはそこから消せません。新しい値をそのプロファイルと共有するには、そのプロファイルの値を手で消してください。
- VPN に見えない名前のインターフェースのアドレスには、そのネットワークの誰でも届きます。
- Caddy のディレクトリが絶対パスでないと、直すまで Caddyfile は書かれません。

セットアップは Caddy を取ってきたり動かしたりしません。リロードの後、どちらかのリストに origin があれば、新しいチャットを開き、入力欄に `/skill:pi-studio-caddy` を入れます（送信はしません）。あなたが送ると、skill が Caddy を取得・起動する前に承認を求めます（[Caddy を用意する](browser-access.md#caddy-を用意する)）。生成された Caddyfile が変わったら Caddy の再起動が必要で、skill が行います。このウィンドウがまだ Caddyfile を作っていないときは、Caddy の skill は出ないことと、作られるようになったらチャットで `/skill:pi-studio-caddy` を実行することを案内するメッセージが出ます。

## 8. 確認と設定の書き込み

確認の前に、「Pi setup: user settings (now ↔ after)」という diff エディタが開きます。変わるキーだけを、user 設定の今の姿と書いた後の姿で比べます。設定していないキーは、その側に出ません。続いて、「Apply these changes to your user settings?」というダイアログが、設定ごとに 1 行ずつ並べます。

- `pi.<key>: <今> -> <後>`。削除する設定には `(user setting removed; the default applies)` が付きます。
- すでに一致している設定は `Already set: N setting(s)`。
- 選択に応じた注意（上の各手順を参照）。

![セットアップの確認: 変わるキーが右側に並ぶ diff エディタ「Pi setup: user settings (now ↔ after)」と、設定ごとに 1 行を並べた「Apply these changes to your user settings?」のダイアログ（Apply と Cancel）](../images/setup-confirm.png)

**Apply** で、設定を 1 つずつ user 設定に書きます。書き込みが失敗すると、そこで止まり、いくつ書いたかを知らせます。もう一度実行すれば、残りを書きます。変わる設定が無いときは、「Your user settings already match this choice.」と知らせるだけです。

## 9. AGENTS.md のルール

複数選択の一覧に、**環境ブロック**（`env`）と、`pi-studio-env` skill の 5 つのルールの雛形（`shared-checkout`、`build-output`、`worktree`、`long-runs`、`line-endings`）が出ます。[環境の事実](env-preamble.md)を見てください。何も選ばなければこの手順を飛ばし、選ばなかったものには触れません。続けて書き込み先を選びます。**Global**（agent ディレクトリの `AGENTS.md`。ほかの VS Code プロファイルや、これを読むほかのツールにも見えます）か、**Project**（最初のワークスペースフォルダの `AGENTS.md`。フォルダを開いているときだけ出ます）です。

1 件ずつ書きます。それぞれ、diff エディタがファイルの今と書いた後を見せ、ダイアログが **Add** を求めます。環境ブロックは、今この PC で Pi Studio が観測した事実から作ります。Project を選ぶと、ダイアログに、ブロックはこの PC の事実を含み、通常はバージョン管理されるファイルに入る、という警告が付きます。

- すでに同じブロックがあれば、何もしません（「already there」）。
- 雛形や今観測した事実と違うブロックがあると、「Keep it?」で **Keep**、**Replace**、Cancel を聞きます。**Keep** が最初のボタンで、Esc や Cancel でも残します。**Replace** は、手で入れた変更を消します。
- 安全に書けないファイル、たとえば閉じていない `<pi-studio-env>` ブロックがあるファイルは、理由を示して拒否し、次の項目へ進みます。
- 書く直前にもう一度計画し、見せたものと同じ結果のときだけ書きます。違えば、そこで止めて、セットアップをやり直すよう伝えます。

一覧で Esc を押すと、この手順を飛ばします。すでに適用した設定は残ります。

## 10. リロード

何かを書き込んだとき（設定、`AGENTS.md`、orchestrator skill）、セットアップは **`Pi: Reload Extensions & Settings`** と同じリロードを 1 回行い、「Applied … and reloaded.」と知らせます。リロードが失敗したときは、そう伝え、そのコマンドを自分で実行するよう案内します。

## 11. Web 検索の紹介

最後に、pi.dev に載っている第三者のパッケージ `pi-web-search` を紹介するダイアログが出て、そのページを開くボタンがあります。紹介であって推奨ではなく、セットアップは何もインストールしません。ダイアログには注意が並びます。Pi Studio はこのパッケージを管理せず、中身も確認していないこと。拡張は Pi Studio と同じ権限で動き、ガードは拡張自身のコードを制限しないこと。検索語と読んだページは外部のサービスに送られること。Web ページに仕込まれた指示がモデルに届くことがあるので、ガードを **Recommended** 以上にすること。インストールするなら、バージョンを固定し、「Install without running scripts」を選ぶことです。

## 取り消し

- ツールの確認での Esc や Cancel は、セットアップを終わります。
- 手順 3〜7 での Esc や、確認の画面での **Cancel** は、設定を何も書かずに終わります。手順 2 で確認した orchestrator skill は残るので、**Pi: Reload Extensions & Settings** で読み込んでください。
- 手順 2 を断ると、orchestrator skill だけを飛ばします。
- `AGENTS.md` の一覧での Esc は、その手順を飛ばします。ダイアログを断ると、その 1 件を飛ばします。

## もう一度実行する

同じ選択でもう一度実行しても、何も変わりません。確認は「Your user settings already match this choice.」で飛ばされ、orchestrator skill は最新の commit と一致していると知らせ、`AGENTS.md` の項目は「already there」になります。

## 関連ページ

- [security.md](security.md): 各ガードの働きと、覆わない範囲。
- [settings.md](settings.md): すべての `pi.*` 設定。
- [browser-access.md](browser-access.md): ブラウザのチャットと Caddy。
- [env-preamble.md](env-preamble.md): 環境ブロックとルールの雛形。
- [subagent.md](subagent.md): subagent と、子セッション用モデルのレベル。
