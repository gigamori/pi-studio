# 使用量制限の自動再開

> English: [en/usage-limit-resume.md](../en/usage-limit-resume.md)

provider の使用量制限に達して応答が終わったとき、Pi Studio は解除の時刻までセッションを idle のまま待ち、解除の後に、作業を続けさせる短いメッセージを自動で送れます。この機能がないと、解除に気付いて自分で「続けて」と打つ必要があります。対象は 3 つの provider（[対象のエラー](#対象のエラー)）で、既定では off です。動くのは Pi Studio の中だけで、pi CLI では動きません。**再開は、誰も見ていないところで Pi Studio が送る、課金されうる要求です**。有効にする前に[有効にする](#有効にする)を読んでください。

## 有効にする

VS Code の設定が 2 つあり（[settings.md](settings.md#extensions)）、これが決めます。どちらも既定は `false` です。再開は、誰も見ていないところで課金される要求を送るためです。

- `pi.usageLimitResume.fiveHour` — 5 時間の制限の後に再開します。
- `pi.usageLimitResume.weeklyOrLonger` — 週以上の制限の後に再開します。待機が数日になることがあります。

on にするには、設定エディタ（`Ctrl+,`）を開き、`pi.usageLimitResume` を検索して、チェックを入れます。**`Pi: Setup`** は、手順 4 のほかの便利な機能と一緒に `pi.usageLimitResume.fiveHour` を on にします（[setup.md](setup.md#4-便利な機能)）。`pi.usageLimitResume.weeklyOrLonger` は on にしません。この 2 つの設定は machine や application のスコープを持たないので、フォルダの `.vscode/settings.json` からも設定できます。知らないフォルダを使う前に、そのフォルダの設定を見てください。

どちらも判断のたびに読むので、変更は再読み込みなしで反映されます。待機中にその窓の設定を off にすると、次の確認で待機が取り消されます。セッションとともに復元した待機は、その設定が off ならすぐに取り消されます。対象は main のチャットセッションだけで、子セッション（subagent、skill-fork、taskflow）は待機しません。

on になっているかを確かめるには、`/usage-resume` を実行します。待機が無いときは、2 つの設定の状態が出ます。制限に当たったときに何が見えるかは[待機の流れ](#待機の流れ)にあります。

## 待機の流れ

1. 応答が対象のエラーで終わり（pi 自身の自動リトライの後）、その窓の設定が on だと、セッションは idle のまま待ちます。[拡張のステータス行](chat-screen.md#ステータスバーの下の行)に、たとえば `auto-resume 14:35 (claude 5h) · /usage-resume cancel` と出ます。時刻は再開を予定する時刻で、この PC のローカル時刻です。今日でなければ `M/D HH:MM` の形になります。系統は `zai`・`claude`・`codex` のどれかです。
2. 待機中もセッションは使えます。確認は 30 秒おきに行うので、再開は予定の時刻から最大 30 秒遅れて送られます。
3. 時刻になるとステータスは `auto-resume sending (…)` になり、Pi Studio が `[usage-limit-resume 1a2b3c4d] The previous request failed because the provider usage limit was reached. The limit has reset. Continue the task from where it stopped.` のようなメッセージを送ります。16 進 8 桁は毎回変わります。会話には通常の user メッセージとして出て、run の間ステータスは `auto-resume running (…)` になります。
4. 失敗した run で拡張が system prompt を強制していた場合（たとえば [role-mode.md](role-mode.md) の mode と role）、連鎖の最初のその system prompt が、再開の run のたびに付け直されます。

再開は、自分で打ったメッセージと同じ guard と、同じ拡張の入力処理を通ります。再開の run が確認を必要とすると、誰かが答えるまでダイアログで止まることがあります。

## `/usage-resume`

| コマンド                                | 動作                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usage-resume`、`/usage-resume status` | 状態を表示します。待機がないときは、2 つの設定の状態を表示します。                                                                                            |
| `/usage-resume cancel`                  | 待機を取り消します。再開の送信中も取り消せます。待機がなければ `No auto-resume is waiting.` と答えます。                                                      |
| `/usage-resume now`                     | 再開の時刻を今にし、次の確認（30 秒以内）で送ります。期限を過ぎた待機も送れます。再開の送信中・実行中は `The auto-resume is already being sent.` と答えます。 |

それ以外の引数では使い方を表示します。

## 待機が取り消される操作

取り消すとステータス行が消え、何も送りません。

- 自分で送ったメッセージ（再開の目印を持つメッセージは数えません）。
- シェルコマンド（`!`、`/bash`）。
- 再開ではない別の run が始まったとき。
- `/usage-resume cancel`。
- 待機中（期限切れを含む）だけ: モデルの選択や巡回（タブの切替では取り消しません）、エラーのエントリを含まないブランチへの、セッションツリーでの移動や、タイムラインの `‹ n/m ›`（[chat.md](chat.md#タイムラインでの-branch-の切り替え)）による切り替え、設定の off。
- 再開の run の間: run の停止、その自動リトライの取り消し。再開の run の間に打ったシェルコマンドは、その run が終わったときに効きます。

メッセージが出る瞬間に取り消した場合、その 1 回の再開は実行されることがあります。system prompt は付け直され、その後の新しい待機は作られません。

## 再開の準備の間

`auto-resume sending` から run が始まるまでの間、セッションは処理中として数えられます。

- 通常のメッセージと拡張のスラッシュコマンドは、`/usage-resume cancel` も含めて、`⚠ Not sent: this session is still processing the previous message …` で断られます。
- パネルはセッションを処理中として表示し、idle のセッションを要する操作（fork、セッションの切り替えや再開、ツリー）は、応答中と同じく断られます。[応答生成中に操作がブロックされる](troubleshooting.md#応答生成中に操作がブロックされる)を参照してください。
- シェルコマンドは断られず、待機を取り消します。run が始まれば、通常どおり停止できます。

前の run がまだ終わりきっていないために準備が後回しにされた、まれな場合は、セッションは処理中として数えられません。送ったメッセージと `/usage-resume cancel` は届き、待機を取り消します。そのとき `auto-resume sending` のステータスは、操作するか送信が終わるまで残ります。

## 再び制限に当たったとき

再開の run が、成功した応答を挟まずに再び対象のエラーで終わると、Pi Studio は次の順に判断します。

1. 新しいエラーの窓の設定が off: 待機を取り消します。
2. 続けて 4 回目の再ヒット: やめます。再開の送信は、1 つの制限あたり最大 4 回です。
3. 対象の形だが解除時刻を読めない: やめます。
4. 新しい解除時刻が 5 時間 10 分 / 32 日の上限以内で、2 分より先: その時刻の 2 分後まで待ちます。
5. 文言から読んだ Claude のエラーの時刻とタイムゾーンが前回と同じ: 翌日まで待たずに、後退して待ちます。（使用量制限の情報には時刻が無いので、この手順は当てはまりません。）
6. 解除時刻が上限より先: やめます。
7. それ以外: 後退して待ちます。5 分、15 分、30 分の順です。

そのため、制限が解除される前に `/usage-resume now` を使うと、再ヒットを 1 回数えてから、新しいエラーが示す解除時刻まで待ち直します。それだけで自動再開が止まることはありません。

やめるときは、`Auto-resume stopped: <理由>. Continue the task by sending a message.` という警告が出ます。理由は、自動で再開するたびに使用量制限に当たったこと、再開の後の使用量制限のエラーを読めなかったこと、再開のメッセージを送れなかったことのどれかです。ステータス行には `auto-resume stopped (limit | unparseable | send-failed)` が、次の操作（メッセージ、シェルコマンド、次の run、`/usage-resume`）まで残ります。

再開の run がそれ以外のエラー（たとえば zai の `1302`）で終わると、Pi Studio は黙って待機を閉じ、それ以上は送りません。エラーは会話に出ます。再開の run が成功し、その後の run が制限に当たったときは、新しい待機が始まります。

## 動けない間に時刻を過ぎたとき

VS Code を開いたまま PC がスリープして再開の時刻を過ぎた場合は、復帰後の最初の確認で送ります。どれだけ遅れていても同じです。再開の時刻にセッションが動いていなかった場合（VS Code を閉じていた、window を再読み込みした、サイドバーのタブがまだ読み込まれていなかったなど）は、自動では送りません。ステータスは `auto-resume overdue since <時刻> (…) · /usage-resume now | cancel` になり、再開を送らなかったことが通知されます。`/usage-resume now` を実行すると次の確認で送ります。自分でメッセージを送ると、待機は取り消されます。

## タブ、再読み込み、復元

- 待機は、`usage-limit-resume` という名前のエントリとしてセッションファイルに記録されます。背景のタブも待ち続け、時刻になれば再開します。
- エントリの `source` は、解除時刻の出どころです。使用量制限の情報なら `structured`、文言なら `message` です。この欄ができる前に書かれたエントリには、この欄がありません。
- セッションを読み込み直したとき（window の再読み込み、再起動）、時刻前の待機は、また待ち始めます。時刻を過ぎた待機は送らず、上のとおり、ステータスと通知で期限切れとして示します。fork で作った複製は無視します。
- VS Code が editor パネルとして復元したタブは、起動時に読み込まれるので、その待機もそのとき復元され、時刻どおり再開して、パネルに待機のステータス行が出ます。サイドバーの active でないタブは切り替えたときに読み込まれるので、切り替えるまで待機は動きません。
- `/reload` や、セッションの作り直しを伴う変更の後も、新しいランタイムで待機を復元します。
- 復元するときに設定が off の待機は、すぐに取り消されます。ステータスも通知も出さず、何も送りません。

## 待機中のセッションの ●

待機が保留中で期限切れでない間、そのセッションには、サイドバーのタブ列、[Browser Access](browser-access.md#ブラウザからチャットを始める) のセッション一覧、セッションダッシュボードで、灰色の ●（tooltip は「Waiting to resume automatically」）が出ます。● がどこに出て、どれが勝つかは [chat-screen.md](chat-screen.md#セッションの状態ドット) にあります。`auto-resume sending` になってからは、セッションは処理中として扱われ、● は緑（「Running」）です。待機が取り消されるか、新しい実行なしで止まると、灰の ● は消えます。直近の実行がエラーで終わっていて、そのあと window を再読み込みしていなければ、赤の ● に変わります。

期限切れの待機には灰の ● が出ません。自分では再開されないためです。まだ読み込まれていないサイドバーのタブにも ● は付きません。その待機が動いていないためです（上の「タブ、再読み込み、復元」を参照）。

## 対象のエラー

次の provider の、次の形の使用量制限のエラーだけが対象です。ほかのエラーは、最後の項の場合を除き、これまでどおりセッションがそこで止まります。

| provider                                                              | 対象のエラー                                                   | 窓                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------ |
| `zai`                                                                 | code `1308`                                                    | 5 時間                                     |
| `zai`                                                                 | code `1310`                                                    | 週以上                                     |
| `pi-claude-agent-sdk`（[Claude Agent SDK](claude-agent-provider.md)） | `You've hit your session limit · resets …`                     | 5 時間                                     |
| `pi-claude-agent-sdk`                                                 | `You've hit your weekly limit · resets …`                      | 週以上                                     |
| `openai-codex`（ChatGPT / Codex）                                     | `You have hit your ChatGPT usage limit … Try again in ~N min.` | N が 300 以下: 5 時間、N が 300 超: 週以上 |

- `pi-claude-agent-sdk` は、文言より先に、provider が失敗したメッセージに付ける使用量制限の情報を読みます。`status` が `rejected` の `claude_rate_limit` diagnostic にある `rateLimitType` と解除時刻 `resetsAt` です（契約は `@gigamori/pi-claude-agent-sdk` の README の「Rate-limit diagnostics」節）。この情報があって使えるときは、文言がどうであっても対象になります。`five_hour` は 5 時間の制限です。`seven_day`、`seven_day_opus`、`seven_day_sonnet`、`seven_day_overage_included` は週以上なので、Opus の制限のようなモデル単位の週の制限も対象です。`overage`（追加利用分）と、知らない種類は使いません。`errorCode`（たとえば `credits_required`）を持つ拒否は、使用量の窓ではなくクレジットの問題なので、この情報は使わず、文言で判断します。
- 使えない場合と、この情報が無い場合は、上の表の文言で判断します。`You've hit your 5-hour limit · resets …` は、`session limit` と同じく 5 時間の制限として扱います。
- 直接の `anthropic` provider は対象外です。
- 上の provider でも次は対象外です。使える使用量制限の情報が無く、文言の窓の名前が別（たとえば `Opus limit`）か ` · resets` を持たない Claude のエラー、Codex の WebSocket 形のエラー `Codex error: The usage limit has been reached`（解除時刻を含みません）、`1302` など zai のほかの code。
- 解除時刻: zai は、メッセージの `reset at YYYY-MM-DD HH:MM:SS` を UTC+08:00 として読みます。Claude は、使用量制限の情報を使うときはその `resetsAt`、そうでなければメッセージの時刻とタイムゾーンから、エラーの後で、そのタイムゾーンの時計がその時刻になる最初の瞬間を求めます（メッセージに日付があればその日付）。タイムゾーンを解決できないエラーは対象外です。Codex は、エラーの N 分後です。
- 再開は、解除時刻の 2 分後に送ります。エラーに気付いた時点で解除時刻をすでに過ぎていれば、その時点の 2 分後です。
- エラーの 5 分より前の解除時刻や、遠すぎる解除時刻（5 時間の制限は 5 時間 10 分より先、週以上の制限は 32 日より先）は無視され、何も待ちません。
- Codex の週の制限でも、解除が近く N が 300 以下なら 5 時間の制限に分類されるので、5 時間の設定に従います。
- provider の情報を文言より先に読むので、使用量制限でない失敗にその情報が付いていると、その失敗でも待機が始まりえます。たとえば、使用量制限でない HTTP 429 や、別の失敗の直前に受けた `rejected` の通知です。provider のサーバがこの形を返すかは確かめていません。その窓の設定が on のときだけで、メッセージの送信か `/usage-resume cancel` で待機は止まり、失うものはありません。[使用量制限でないエラーで待機が始まった](#使用量制限でないエラーで待機が始まった)を参照。

## 動く場所

- pi CLI では動きません。[cli-differences.md](cli-differences.md) を参照してください。
- 子セッションでは動きません。
- [Browser Access](browser-access.md)で表示したチャットは、同じセッションです。ページは `/bash` を断るので、ページからシェルコマンドで取り消すことはできません。
- [Restricted access](browser-access.md#restricted-access) では、設定にかかわらず動きません。再開は、メンバーが送っていないメッセージを送ることになるからです。使用量制限で返答が終わったときは、ページにそのエラーが出るので、メンバーは制限が解除された後にメッセージをもう一度送ります。`/usage-resume` もありません。
- 別プロセスの [Web ホスト](web-host.md)には、同じコードを通じて入っています。待機はページを開いている間（またはページが閉じた後の猶予の間）だけ生き、復元は `/resume` で開いたセッションに限られ、`/new` でメモリ上の待機は失われます。記録は残り、`/resume` で復元されます。Web ホストは `!`・`/bash`・`/tree`・`/export` を断ります。

## 限界

- 先に処理した別の拡張が入力やシェルコマンドを処理済みにすると、自動再開には届かないので、待機は取り消されません。
- 同じセッションを複数の window やプロセスで開くと、二重に再開することがあります。互いに調整しません。
- 再開の run は、失敗した run の system prompt を使い回します。待機中に system-prompt editor で行った変更や、再開のときに Rules Directory が足す規則は、再開の run に効きません。
- Claude Agent SDK provider では、失敗した応答が空の `ASSISTANT:` 見出しとして送られ、常駐の Claude セッションは会話の全文を送り直す方に切り替わるので、そのキャッシュは使われません。
- チャットの `/export`（JSONL と HTML）には、`usage-limit-resume` の記録がデータとして入ります。連鎖の最初の run で強制された system prompt の全文も含みます。会話の表示には出ません。セッションダッシュボードの Export には入りません。[sessions.md](sessions.md) を参照してください。
- provider の形ごとに、どこまで確かめたかは違います。通しで動かしたのは glm（zai）の形だけで、Codex の形と Claude Agent SDK の形は、おもにテストに頼っています（[known-issues.md](../../dev/known-issues.md#使用量制限の自動再開-確かめていない点最終確認-2026-11-07)）。お使いの provider がこのページの記述と違う動きをすると、待機が始まらないか、使用量制限でないエラーで待機が始まることがあります。`/usage-resume cancel` で止められます。

## トラブルシューティング

### 制限のエラーで自動再開が始まらない

対象は[対象のエラー](#対象のエラー)に挙げた形だけ: zai の code `1308` と `1310`、Claude Agent SDK provider の `session limit`、`5-hour limit`、`weekly limit`（または provider が付ける `rejected` の rate-limit 情報。`Opus limit` のようなモデル単位の週の制限も含む）、`Try again in ~N min` を含む ChatGPT (Codex) のメッセージ。Codex の WebSocket 形のエラー `Codex error: The usage limit has been reached` は解除時刻を含まないので対象外で、使える rate-limit 情報が無く、文言が `Opus limit` など別の窓の名前の Claude のエラーも対象外。その窓の設定（`pi.usageLimitResume.fiveHour` か `pi.usageLimitResume.weeklyOrLonger`）が on であることも確かめる。制限が解除された後は、自分でメッセージを送る。

### 使用量制限でないエラーで待機が始まった

Claude Agent SDK provider では、Pi Studio は文言より先に provider の `rejected` の rate-limit 情報を読む。使用量制限でない失敗にその情報が付いていると（たとえば使用量制限でない HTTP 429 や、別の失敗の直前に受けた `rejected` の通知）、その情報にある解除時刻までの待機がステータス行に出る。provider のサーバがこの形を返すかは確かめていない。その窓の設定が on のときだけ起きる。メッセージを送るか `/usage-resume cancel` を実行すれば待機は止まり、失うものはない。そのまま再開させて同じエラーが返ると、再ヒットが 3 回で止まる。

### サイドバーのタブの待機が、切り替えるまで動かない

待機はタブのセッションに属する。サイドバーの active でないタブは切り替えたときに初めて読み込まれるので、その待機は切り替えるまで再開しない。切り替えた時点で再開の時刻を過ぎていれば、待機は期限切れとして示され、自動では送られない。`/usage-resume now` を実行するか、メッセージを送る。VS Code が editor パネルとして復元するタブは、起動時に読み込まれる。

### 自動再開が始まるときに「Not sent: this session is still processing the previous message」になる

ステータス行が `auto-resume sending (…)` の間、セッションは処理中として数えられるので、通常のメッセージと拡張のスラッシュコマンドはこの notice で断られる。`/usage-resume cancel` も断られる。この窓は短く、再開の run が始まると終わる。始まった後は通常どおり停止できる。シェルコマンド（`!`、`/bash`）は断られず、待機を取り消す。
