# パッケージ

> English: [en/packages.md](../en/packages.md)

pi のパッケージは、拡張・skill・プロンプトテンプレート・テーマをまとめたもので、pi は `settings.json` の `packages` 配列に書かれたものを読み込みます。Pi Studio には、pi CLI の `pi list`・`pi install`・`pi remove`・`pi update` に当たる 4 つのコマンドがコマンドパレットにあります。CLI と同じ `~/.pi/agent/settings.json` を読み書きするので、ここで入れたパッケージは CLI からも入っていて、その逆も同じです。

## コマンド

![`Pi: List Packages`: 設定済みパッケージとインストール先の一覧](../images/packages-list.png)

**`Pi: List Packages`** の各行はソースです。説明は `user` か `project`（読み込む範囲を絞ったエントリには `, filtered` が付きます）、2 行目はパッケージを入れたフォルダか `Not installed` です。

| コマンド                  | 内容                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **`Pi: List Packages`**   | 設定済みのパッケージを、スコープとインストール先のフォルダつきで一覧表示します                                          |
| **`Pi: Install Package`** | ソースを尋ね、（信頼された workspace では）入れる場所を尋ね、確認を取ってからインストールし、`settings.json` に加えます |
| **`Pi: Remove Package`**  | 対象を尋ね、確認を取ってから削除し、`settings.json` から外します                                                        |
| **`Pi: Update Packages`** | 1 つまたは全部を尋ね、確認を取ってから、新しい版を取得します                                                            |

パッケージをインストールするには:

1. コマンドパレットで **`Pi: Install Package`** を実行します。
2. ソースを入力します。例: `npm:@scope/pkg@1.2.3`（[パッケージのソース](#パッケージのソース)）。
3. 信頼された workspace では、**User** か **Project** を選びます（[スコープ](#スコープ)）。
4. modal を読み、**Install** を選びます（[確認](#確認)）。
5. 結果の modal が出たら **Reload** を選びます。パッケージはこの再読み込みで読み込まれます。

インストール・削除・更新の進行は通知に出ます。インストールか削除が終わったとき、または更新で 1 件以上のパッケージが変わったときは、modal が結果を示して止まり、**Reload** を選べます。押すと **`Pi: Reload Extensions & Settings`** を実行します。パッケージが読み込まれるのはこのリロードです。**Cancel** を押すか modal を閉じると何もリロードしないので、あとで **`Pi: Reload Extensions & Settings`** を自分で実行できます。勝手にリロードされることはありません。パッケージの操作は同時に 1 つだけ動きます。**Reload** のない通知は動いている操作に数えないので、通知を開いたままでも次のパッケージのコマンドを始められます。

**Reload** を押した時点でアクティブなセッションが応答中か compaction 中のときは、何もリロードしません。代わりに警告が出ます: `The package change is not applied yet. When the response finishes, run /reload or "Pi: Reload Extensions & Settings".`（compaction 中は `response` が `compaction` になります）。終わってからリロードを実行してください。

### 更新の結果

**`Pi: Update Packages`** は、pi CLI の `pi update` と同じく、更新で何が変わったかを知らせます。

| 結果                       | 表示                                                                        | ボタン                 |
| -------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| 1 件以上変わった           | modal: `Updated N packages.` とリロードの勧め。変わった内容は detail に出る | **Reload**, **Cancel** |
| 変わらなかったが警告が出た | 通知: `No packages were updated, see the warnings.`                         | **Details**            |
| 変わらなかった             | 通知: `Packages are already up to date.`。リロードは勧めない                | なし                   |

1 つのパッケージを更新したときは、メッセージにその名前が入ります（`"name" is already up to date.`）。modal の detail には、変わったパッケージ（`npm:foo 1.2.0 -> 1.3.0`）と警告（たとえば npm のレジストリが古いバージョンのままだと返した場合）が並ぶので、読んでからリロードするか決められます。変わらなかったが警告が出たときは、**Details** が警告を `Package update details` という名前の読み取り専用のドキュメントで開きます。変わっていないので、リロードは勧めません。ドキュメントはプレビューの tab で開き、フォーカスは元の場所に残ります。次のプレビューの tab に置き換わり、閉じても何も尋ねません。残したいときは tab をダブルクリックします。起動時にインストールに失敗したパッケージは、ここでは知らせません。

## パッケージのソース

**`Pi: Install Package`** が受け付ける形は 4 つです。

| 形                                | 例                                           | 備考                                                                                        |
| --------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `npm:<name>[@version]`            | `npm:@scope/pkg@1.2.3`                       | 版は完全一致か tag を使います。`^1.0.0` のような範囲は拒否します                            |
| `git:<host>/<owner>/<repo>[@ref]` | `git:github.com/user/repo@v1`                | pi のパッケージ用フォルダに clone します                                                    |
| `https://<host>/<path>`           | `https://github.com/user/repo`               | git のソースと同じく clone します。URL に認証情報を入れたものは拒否します                   |
| ローカルのフォルダ                | `./my-package`、`~/pkgs/mine`、`C:/work/pkg` | `./`・`/`・`~/`・ドライブ文字で始めます。パスに空白を含められます。コピーもビルドもしません |

ネットワーク共有のパス（`\\server\share`）も拒否します。ソースには、制御文字、`&`、`|`、`<`、`>`、`^`、`"`、`%`、`..` の segment を含められず、先頭を `-` にもできません。空白も含められませんが、ローカルのフォルダのパスだけは例外で、`C:/Program Files/my-package` のような半角の空白を含められます（no-break space など、半角の空白以外の空白は拒否します）。文字列は npm・git・ファイルシステムに渡され、Windows では npm が `cmd.exe` 経由で動くので、この形の外のものは、そのまま渡さずに拒否します。ローカルのフォルダは、存在を確かめて `settings.json` に載せるだけで、そのパスを npm や git には渡さないので、パスの空白は安全です。

ローカルのフォルダはコピーもビルドもされず、**`Pi: Remove Package`** は `settings.json` から外すだけで、フォルダはそのまま残します。**`Pi: Update Packages`** はローカルのフォルダについて何も取得せず、npm や git のプロセスも起動しません。`settings.json` には、そのパッケージを載せている設定ファイルのあるフォルダからの相対パスが入ります（pi CLI も同じ形で保存します）。例は `../../work/my-package` で、コマンドは保存されたとおりに一覧へ出します。

## スコープ

ソースを入力すると、続けてスコープのピッカーが出て、**User**（全プロジェクト）か **Project**（このワークスペースのみ）を選びます。パッケージは、**ユーザー**のパッケージ（`~/.pi/agent/settings.json`、全プロジェクト向け）か、**プロジェクト**のパッケージ（ワークスペースの `.pi/settings.json`、このワークスペース向け）のどちらかです。コマンドがプロジェクトのスコープを出すのは、ワークスペースを信頼しているときだけです（[security.md](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)）。信頼していないと、pi がプロジェクトのパッケージ置き場に触れないためです。信頼していないワークスペースでは、**`Pi: Install Package`** は場所を尋ねずユーザー向けにインストールし、**`Pi: Remove Package`** と **`Pi: Update Packages`** はユーザーのパッケージだけを並べます。信頼済みのプロジェクトが必要な CLI の `--local` と同じです。

信頼しているワークスペースでは、**`Pi: Install Package`** がソースのあとに **User** か **Project** かを尋ねます。プロジェクトのパッケージは `.pi/settings.json` に記録されます。このファイルはバージョン管理に入れていることが多く、ワークスペースを信頼した人には pi がそのパッケージをインストールして読み込みます。確認の modal はそのことを書きます。

## 確認

![`npm:pi-web-search` のインストール確認modal: パッケージ・ソース・スコープと、Install／Install without running scripts (--ignore-scripts)／Cancel ボタン](../images/packages-confirm.png)

インストールは、パッケージを取得してサードパーティのコードを動かす操作です。パッケージの拡張はあなたのマシンへの完全なアクセス権で動き、npm や git のインストールではパッケージの install script も走ります。そのため、インストール・削除・更新のたびに、VS Code 標準の modal で先に確認を取ります。modal にはパッケージの名前、ソース、スコープが出ます。

インストールの modal には 2 つのボタンがあります。

- **Install** は、pi CLI と同じやり方でインストールします。
- **Install without running scripts (--ignore-scripts)** は、そのインストール 1 回だけ npm の `--ignore-scripts` を付けてインストールします。パッケージとその依存の install script は走りません。この選択は設定に何も書かないので、次のインストールでもう一度尋ねます。sandbox ではありません。読み込まれたあとのパッケージの拡張は、Pi Studio の中で動きます。

更新の modal には **Update** と **Update without running scripts (--ignore-scripts)** があります。ローカルのフォルダは取得もビルドもしないので、そのインストールの modal には **Install** だけがあります。modal を閉じると何も起きません。

**Install without running scripts** が出るのは、`npmCommand` が素の npm（未設定、`npm`、または npm の `npm-cli.js` を動かす `node`）のときだけです。pnpm・bun・その他のランチャーでは、フラグの置き場所を確かめていないので、この選択肢は出さず、modal がその理由を書きます。

## 宣言されているのに入っていないパッケージ

`settings.json` に書かれた npm や git のパッケージが入っていない場合（または npm のパッケージで、入っている版が書かれた版と合わなくなった場合）、環境変数 `PI_OFFLINE` が設定されていなければ、Pi Studio が読み込むとき（起動時とリロード時）に、pi が自分でインストールします。この経路は pi のもので、ダイアログは出ません。上のコマンドはこれを変えません。ファイルを編集する場合も、これらのコマンドを使う場合も、`settings.json` に入れるのは信頼できるパッケージだけにしてください。

## プライベートレジストリと認証情報

コマンドは、あなたの npm 設定（`.npmrc`、環境変数）をそのまま使います。Pi Studio は認証情報を尋ねず、保存もしません。npm をラッパー経由で動かすには、[設定パネル](settings.md)で `npmCommand` を設定してください。Windows では `npmCommand` を `["node", "<npm の bin/npm-cli.js のパス>"]` にすると、`cmd.exe` を通さずに npm を動かせます。

## 更新された package の changelog

拡張を読み込む package が更新されたとき、pi CLI が次の起動で出すのと同じように、Pi Studio は何が新しくなったかを知らせます。skill・prompt template・theme だけの package は changelog を出しません。

- **確認する時機。** window の最初の session が message 0 件で始まったとき 1 回だけです。message のある保存済み session を開いた window は、何も出さず何も記録しません。通知は、次に空の session で始まったときまで待ちます。
- **比べるもの。** package の `package.json` の `version` と、その package で最後に出した版（`~/.pi/agent/settings.json` の `extensionChangelogVersions` の entry）です。初めて見た package は記録だけして何も出しません。git の package は、`version` が上がったときだけ changelog を出します。
- **どの file か。** package の folder の `CHANGELOG.md`、または `package.json` の `pi.changelogPath` が指す file です（空文字で無効）。file は package の folder の中の通常 file で、外へ出る path（たとえば symbolic link 経由）は無視します。entry は file の `## [x.y.z]` の節です。
- **見えるもの。** VS Code の通知 `Extension updates: <name> v<version>` と **Show** ボタンです。**Show** で、使っている chat の面の card に新しい entry を、新しい版を先頭にして開きます。Esc、**Close**、外側の click で閉じます。通知は VS Code のものだけで、Power access のページと [web host](web-host.md) には出ません。
- **1 行にする。** [設定パネル](settings.md)の **Collapse extension update notices**（`collapseChangelog`）を on にすると、通知は package ごとに `Updated <name> to v<version>.` の 1 行になり、ボタンは出ません。
- **pi CLI と共有。** 最後に出した版は、CLI も読む global の `settings.json` にあるので、どちらかが出したものは、もう一方では出ません。Pi Studio は pi 自身の「What's New」を出しません。pi の CHANGELOG は `/changelog` で、頼んだときに出します（[sessions.md](sessions.md)）。

## 関連

- [security.md](security.md) — パッケージにできることと、確認が守るもの・守らないもの
- [settings.md](settings.md) — `npmCommand` の行
- [cli-differences.md](cli-differences.md) — Pi Studio が置き換える pi-mono のコマンド
