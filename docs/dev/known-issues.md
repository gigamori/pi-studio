# Known Issues & Constraints

pi-studio の**現在も未解決**の既知問題・設計上の制約・モデル固有の注意点。

- 解決済み問題の経緯・設計判断の記録は [design-notes.md](design-notes.md)
- エンドユーザ向けの症状別対処は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md)
- デバッグの基本手順（ログの場所等）は [contributing.md](contributing.md)

## モデル選択時の留意点

### ハマりどころ — Gemini 3 Flash preview × `thinking: high` の empty-text 終了

**現象**: マルチターンのツール呼び出しを経た後の 2 回目以降の LLM 呼び出しで、Gemini が assistant message に thinking block のみを返し、`text` block の中身が `"\n"` のみ（実質空）で `stopReason: "stop"` を返すことがある。pi-coding-agent の agent loop は tool call も意味のある text も無いので正常終了させ、結果としてチャット UI は応答ゼロのまま停止する（待機状態ではない）。

**確認した実例**: `model = google/gemini-3-flash-preview` / `thinkingLevel = high` で `/mode review <file>` 系プロンプトを投げると、ツール（bash + read）実行後の 2 回目応答で `content: [{type:"thinking", thinking:"<full analysis>"}, {type:"text", text:"\n", textSignature:"<base64>"}]` を返した。**思考内容には完全なレビューが含まれているが visible text は空**。session JSONL 上でも `usage.output = 635 tokens`、`stopReason: "stop"` で API としてはエラーなしの正常停止扱い。

**判別方法**:

- `pi-studio.debugInfo` の Streaming 表示が `false`（送信可能状態）なのに UI に応答が出ていない
- セッション JSONL（`$AGENT_DIR/sessions/<cwd>/<timestamp>_<id>.jsonl`）の最終 assistant entry の `content` を見る。`type:"thinking"` だけがあり `type:"text"` が空 or 改行のみなら本ケース。`textSignature` フィールドの存在は Gemini の stateless thinking continuation 機構が働いた証跡

**回避策（即効性順）**:

1. **`thinkingLevel` を下げる**（`high` → `medium` 以下）。Flash preview では `high` で再現率が高い
2. **モデル切替**: Gemini 2.5 Pro / Claude / GPT で empty-text は観測されていない
3. **応急処置**: 停止後ユーザが `?` 等の短い入力を送ると、保留された thinking signature が次ターンに引き継がれて本文が出力される（テスト目的なら使えるが UX として推奨できない）

**長期 TODO**: pi-coding-agent SDK 側で「assistant content が thinking のみ + 実 text 空 + tool call なし」のパターンを検出して 1 回 auto-retry させる defensive ハンドリングを入れる余地あり（Gemini Flash 系では再発が見込まれるため）。

### 一般的なモデル別注意点

| モデル系統                       | 注意点                                                                                                                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gemini Flash preview（3, 3.5）系 | 上記 empty-text 問題。`thinkingLevel: medium` 以下で使用するか、tool 多用ワークフローでは Pro に切替推奨                                                                                                                                                     |
| Claude Sonnet / Opus             | thinking の設定は、adaptive thinking の model では `thinking: { type: "adaptive" }` と `output_config.effort`、budget 式の model では `budget_tokens` に翻訳される（pi の `anthropic-messages.ts`）。`/mode` 系の override-resistance が他モデル比で強い傾向 |
| OpenAI o-series                  | reasoning モデルは独自の `reasoning_effort` パラメタを使う。pi-studio の `thinkingLevel` 設定が "low/medium/high" → o-series の "low/medium/high" に直接マッピング                                                                                           |

## 設計上の制約（バグではない）

仕様として意図された挙動だが、ユーザーが不便に感じる可能性があるもの。

### `markdown.showLinkUrls` の変更が開いているチャットに届く時（受容。最終確認 2026-12-26、隔離した VSCodium・Edge と実 Caddy で確かめた）

- 設定パネルの行で変えると、VS Code の面と Power access のページにはすぐ届く（`afterSettingsWrite` → `refreshUiConfig`）。
- `settings.json` を手で変えた後は `/reload` で届く。Developer: Reload Webviews では届かず（host の `SettingsManager` を読み直さない）、Reload Window で届く。
- 別の config で作られたままの tab（再生成が延期・失敗した tab）では、その tab の `/reload` は window の `this.settingsManager` を読み直さないので、次の `ui_config` の送信まで届かない（受容。ソースから導いた制約で、実機では確かめていない）。
- Restricted access は別プロセスで、`settings.json` を起動時に読む。パネルの変更も手の変更も、開いているメンバーのページには `/browser restricted restart` まで届かない（再起動の後、ページは自分でつなぎ直し、宛先は新しい値に従う）。メンバーの `/reload` は「Browser Access では未対応」になる。

### モデルカタログの配信鮮度と確認限界

pi.dev の更新は Pi 側のキャッシュ鮮度とネットワーク・認証に従う。Pi Studio は picker を開くたびの強制取得をしない。配信済みでも最新の候補がまだ利用可能な一覧に含まれないことがあり、一覧の変化だけでは配信元を証明できない。オフライン時はローカル候補のみを表示し、取得失敗・中断は状態として区別する。古いモデルは現在の認証で利用不可なら選択できない。経緯は [design-notes.md](design-notes.md) を参照。

### `/auth` の Unresolved の印: pi-studio の外で資格情報を変えた後は、再読み込みかこの窓での保存まで古いことがある（受容。2026-12-03、ソースの読みで、実行では確かめていない）

`/auth` の行の `ProviderInfo.unresolved` は、store にある資格情報（`listCredentials`）と、runtime の snapshot から来る `getProviderAuthStatus` の `configured` から決まる（[ui-guide.md](ui-guide.md) の「保存済みで解決できない資格情報」）。store は push のたびに読み直すが、snapshot を作り直すのは、この窓の login・logout と、`withCredentialWatch`（この窓の login・remove の間だけ動く store の監視）が呼ぶ `handleCredentialStoreChange`（オフラインの `refresh` の後に push し直す）だけである。常駐の監視は無く、`/auth` を開く push（`AuthModelController.pushAuthStatus({ open: true })`）は `refresh` しない。

そのため、pi CLI や別のウィンドウで `auth.json` を変えた後に `/auth` を開くと、store の内容は新しく、`configured` は古い snapshot のままである。印は両方向にずれうる。保存し直したキーなのに Unresolved が残る場合と、壊れたキーなのに印が付かない場合がある。次のどれかで snapshot が更新され、印が揃う。

- この窓で、その provider のキーを保存・削除する、または login・logout する
- ウィンドウを再読み込みする（Developer: Reload Window）

利用者向けの症状と対処は [../manual/en/authentication.md](../manual/en/authentication.md) と [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) の「Model calls still fail after fixing credentials」にある。

**撤去条件**: `/auth` を開く push の後にも、`handleCredentialStoreChange` と同じ合流の仕組みでオフラインの `refresh` を走らせ、終わってから push し直す。`/auth` を開くたびに全 provider のオフラインの確認が 1 回走り、行が一度描き直される。

### pi の設定 file に `"$schema"` 行があると、同梱の schema が使われるかが開く順で変わる（受容。最終確認 2026-12-08。VSCodium 1.140 に同梱の JSON 拡張 10.0.0 で、5 つの schema のすべてについて実機で確認した）

pi-studio は pi の設定 file の JSON schema を同梱し、`contributes.jsonValidation` の `fileMatch` で結ぶ（[architecture.md](architecture.md) の `dist/schemas/`）。VSCodium に同梱の JSON 拡張（`json-language-features`）は、文書に `$schema` があるとその URL の schema を使う。pi の docs は `settings.json`・`models.json`・`keybindings.json`・`mcp.json` と theme にこの行を書くよう勧めている。同梱の schema が使われるかは、同じ window で、その URL の schema が `fileMatch` により先に読み込まれていたかで決まる。次のとおり観測した（`mcp.json` は hover・補完・印で、`settings`・`models`・`keybindings`・`theme` は status bar の Language Status と Problems の行で見た）。

- 同じ schema の、行の無い file（`fileMatch` に当たる file）を同じ window で先に開いてあると、行のある file でも同梱の schema が使われる。同梱の schema は root に `$id: https://pi.dev/schemas/<name>.schema.json` を持ち、読み込み済みの schema が中身の `$id` で引かれるため（JSON 拡張の server の code の読み。実行でその因果までは確かめていない）。schema の検査の印が出て（`mcp.json` では書き換えた hover の説明と `direct` の既定の補完も出る）、未信頼の表示は出ない
- 行のある file が、window で最初に開く、その schema の `fileMatch` に当たる file だと、同梱の schema は使われない。`json.schemaDownload.trustedDomains` の既定に `pi.dev` が無いので、エディタは schema を読まず、未信頼の警告が出て、検証も補完も効かない
- 利用者が pi.dev を信頼すると、後者の file では pi.dev の schema が使われる。拡張が同梱する pi の版と合うとは限らず、`mcp.json` では `exposure` の既定が `codemode` と出て、pi-studio の既定（`direct`）と食い違う（code の読み。実機では確かめていない）

順は schema ごとに働く。別の schema の file を先に開いても、その schema の読み込みにはならない。行の無い file は、開く順に関わらず同梱の schema で検査される。pi-studio で確実に検証するなら、`"$schema"` 行を書かない（書いてあれば消す）。消しても pi の挙動は変わらない。利用者向けの症状と対処は [../manual/en/settings.md](../manual/en/settings.md#a-file-with-a-schema-line-gets-no-checks-or-completion) の「A file with a `"$schema"` line gets no checks or completion」にある。

**撤去条件**: JSON 拡張が `$schema` の URL に対して拡張の同梱 schema を選べるようになるか、pi-studio が pi.dev の URL を id にして schema を登録する経路を持ったとき。

### pi-mono: services を共有するセッションの `dispose()` / `reload()` は共有 extension runtime を恒久 poison する（子セッションで残る制約）

pi-mono の `AgentSession.dispose()` / `reload()` は、そのセッション単体ではなく、その services の extension runtime を invalidate する。同じ services を共有する他のセッションの拡張の captured `pi` も stale になる（機序は [architecture.md](architecture.md#セッションごとの-services-と所有者の-close)）。

- main タブはタブごとに services を持つので該当しない（記録は [design-notes.md](design-notes.md#main-セッションごとの-services-と所有者の-close2026-10-22)）。
- 子セッション（subagent / skill-fork / taskflow router）は、`getChildServices()` が `(cwd, systemPrompt, 宣言拡張, projectTrusted, loadSkills)` をキーにキャッシュした services を同じ定義の子同士で共有する。そのため子は実行末に dispose せず、`terminateChildSession`（`@gigamori/pi-child-session-core`。abort＋session-id 限定 cleanup＋process 全体の cleanup set を子の session id で呼ぶ）で終える（同一 agent def の連続実行で captured `pi` が生存することを実機確認済み）→ [child-sessions.md](child-sessions.md)。
- hazard 自体は pi-mono に残る。services を共有したまま一部のセッションだけ `dispose()` / `reload()` する経路を足すと再発する。pi-mono 本体の変更（dispose のフラグ化／参照カウント）は行わない方針。

### pi-mono: 共有 `ExtensionRuntime` の `bindCore()` last-writer-wins — 子セッション同士（同一キャッシュキー）は並行分を lease で分離、直列の再利用と lease の期間外は残存（pi-mono 側制約）

pi-mono の `DefaultResourceLoader` は `reload()` のたびに `ExtensionRuntime` を作り直し（拡張の読み込みに runtime を渡さないので、`extensions/loader.ts` の `runtime ?? createExtensionRuntime()` が新しいものを作る。コンストラクタで作る runtime は初期の空のもの）、その services のセッションがこれを共有する（`resource-loader.ts`）。`AgentSession` は runner を作るたびに `_bindExtensionCore` → `runner.bindCore()`（`core/extensions/runner.ts` の `bindCore`。呼ばれるのは `agent-session.ts` の `_buildRuntime` の中、つまりセッションの構築時と `reload()` の時だけ）を呼び、この**共有 runtime** の `sendMessage` / `sendUserMessage` / `appendEntry` / `setSessionName` / `getSessionName` / `setLabel` / `setActiveTools` / `setModel` 等のアクションメソッドを自セッションの実装で**直接上書き**する。同じ runtime を参照する複数の生きた `AgentSession` が並行して存在すると、`pi.xxx()` は常に**最後に `bindCore()` を呼んだセッション**へ dispatch される（last-writer-wins）。

- **main タブは絶縁されている**: タブごとに services を持つので runtime を共有しない（記録は [design-notes.md](design-notes.md#main-セッションごとの-services-と所有者の-close2026-10-22)）。親↔子も別々の `ResourceLoader`／`ExtensionRuntime` を持つ（子は `child-session-core` の `getChildServices()`、`services.ts` が別途 `createAgentSessionServices()` を実行する）。
- **子↔子**: `getChildServices()` は `(cwd, systemPrompt, 宣言拡張, projectTrusted, loadSkills)` をキーに services を**キャッシュ**する（`buildChildServicesKey`、`child-session-core/src/services.ts:51-64`。詳細は [child-sessions.md](child-sessions.md)）。このキャッシュ (`servicesCache`) は `createSubagentTool()` / skill-fork 登録単位で1個生成される長寿命 `Map`（`subagent/src/index.ts:206`、`skill-fork/src/skill-fork.ts:546`）で、呼び出し単位の nonce は含まれない。subagent は並列 fan-out をサポートする（`concurrency.ts` の `Promise.all` ベース concurrency helper）ため、**同一 agent 定義（同一 cwd・同一 systemPrompt・同一拡張セット）を複数並列起動すると同一キャッシュキーに当たる**。同一 services＝同一 `ExtensionRuntime` を共有したままだと、各子の `createAgentSessionFromServices` → `bindCore()` が同一 runtime 上で last-writer-wins を起こし、`pi.sendMessage` 等が最後に bind された子セッションへのみ届く。並行する子は次の lease で分ける。
- **並行する子の分離**: subagent・skill-fork・taskflow の Agent tool は `getChildServices(…, { lease: true })` で bundle を取り、子を終えた後に `releaseChildServices()` で返す。使用中の bundle に同じキーの要求が来ると別の bundle を作るので、並行する同じ定義の子は別々の runtime を持ち、captured `pi` はその子自身の session に届く。直列の子は 1 つの bundle を再利用する。`stop_unconfirmed` の後と、停止が session 作成と競合した場合は bundle を返さない（次の子が作り直すだけ）。CLI / pi-studio とも caller の dist 経由で効く。仕様は各 package の README。経緯は [design-notes.md](design-notes.md) の「子セッションの services を lease で分ける」。
- **lease で残るもの**: (1) lease の期間を越える非同期の継続（ctx を持たない callback や timer。例: MCP の `onTools` → `registerTool`）は、解放後に同じ bundle を取った次の子か、最後に bind した終了済みの子に届く。(2) taskflow の hook は abort で止まらないので、abort の後に prompt が先に決着すると、解放後に hook の通知が次の持ち主へ届きうる（未確認）。(3) 直列の再利用で共有される拡張の closure 状態（taskflow の hook gate、`mcp-host.ts` の `startedKey`）。根治は pi-mono 側（session ごとの runtime か、ctx に束縛した action）で、本体は変えない方針。
- **MCP（子にも載る）**: 子の MCP は bundle につき 1 回だけ起動し（`src/extensions/mcp-host.ts`）、接続後の `registerTool` は共有 runtime の `refreshTools` を通るので、最後に bind した子の session に反映される。直列の子では、2 つ目の子の registry に最初から MCP tool があることを `src/extensions/mcp-host.integration.test.ts` で確かめた。lease により並行する子はそれぞれの bundle を持つので、MCP server もそれぞれ起動する（process の数が並行数に比例する）。並行する 2 つの子のそれぞれの registry に MCP tool が載ることは、tools/list の応答を保留する fake の MCP server を使う test（`src/extensions/mcp-host.integration.test.ts` の「with lease, two live children on one key each receive their own startup setActiveTools and tool-list registration」）で確かめた。実際の MCP server での並行する子は未観測。
- 上記「services を共有するセッションの `dispose()` / `reload()`」とは別種の問題（あちらは `invalidate()` による恒久 poison、こちらは生存中セッション同士の action 上書き）だが、根は同じ「services につき runtime が1個」という pi-mono の設計に由来する。

### 拡張 TUI keybindings — user 上書き未反映 / ctrl 系転送は別途

`ctx.ui.custom()` / `setEditorComponent()` へ渡す `StudioKeybindingsManager`（`extension-ui-context.ts`）は `@earendil-works/pi-tui` の `TUI_KEYBINDINGS` 既定値のみで構築され、`userBindings` は常に `{}`。ユーザが `~/.pi/agent/keybindings.json` でリバインドしても pi-studio の WebView 経路には反映されない（CLI/TUI とは挙動が割れる）。忠実化するには同 JSON を読み `userBindings` へ渡す実装が必要（`KeybindingsManager` base の第2引数）。現状未対応・backlog。

また ctrl 系キー（パネル legend の `ctrl+a/r/s/c` 等）が VS Code webview 境界で奪われうる件の転送 hardening は別途 follow-up（navigation 系＝↑↓/Enter/Esc/space/`?` は解決済み）。

`keybindings.json` の `app.*` のうち main editor の action（R 群: `app.session.new`、`app.model.cycleForward` / `app.model.select`、`app.thinking.*`、`app.interrupt`、`app.clear`、`app.exit`、`app.editor.external`、`app.message.followUp` / `dequeue` など）は、pi-studio のチャットの操作に結び付けない。結び付けると、利用者が割り当てたキー（`ctrl+p` が Quick Open、`ctrl+l` が行の選択、`ctrl+s` が保存など。VS Code の既定の割り当ては一般知識で、未測定）を、チャットに focus がある間だけ奪うので、利用者の要望が出るまで行わない。manual は「効かない」と書き、VS Code の keybinding（`pi-studio.*` の command）を案内する（[cli-differences.md](../manual/en/cli-differences.md)）。overlay の component が引く `tui.*` と overlay 内の `app.*`（`app.message.copy` など）は、`keybindings.json` の読み込みと `app.*` の定義の入手が決まるまで、次の段落のとおり。

同じ manager は `app.*`（pi 本体の `KEYBINDINGS` が足す 43 個）も持たない。`matches(data, "app.…")` は常に false で、`keyHint("app.…")` はキー名が空になる。tool の `renderCall` / `renderResult` の context に渡す `keyHint` だけは、キー名が空なら空文字を返す wrapper（`src/core/key-hints.ts`）で、hint ごと出ない。overlay の component が pi-coding-agent から import する `keyHint` は pi のものなので、キー名が空の hint が出る。目に見える箇所は MCP manager のサインイン画面の copy（`app.message.copy`、upstream の既定は `ctrl+x`）で、Ctrl+X は何も起こさず、hint は "to copy" だけが出て、Ctrl+C は `tui.select.cancel` に一致するので、文字を選択していないときは copy ではなくサインインの cancel になる（overlay の中に文字を選択しているときは、その選択範囲のコピーになる）。受容する制約として対応しない: `app.*` の定義と Windows 用の分岐の写しを抱えること、VS Code 側のキー割り当てとの衝突がある。URL は通常ブラウザが自動で開くので影響は限られ、利用者向けの記述は [mcp.md](../manual/en/mcp.md#manager) に書いた。upstream が `KeybindingsManager` / `KEYBINDINGS` を value export したら再検討する。

### 拡張 TUI の色: dev host では付かない、`theme.bold()` などは出ない（2026-10）

`tui-theme.ts` が作る pi の `light` / `dark` の色には次の制約がある。

- **F5 の dev host では色が付かない**: package のルートに `src/` があると、SDK の `getThemesDir()` は theme JSON を `<ルート>/src/modes/interactive/theme` に探す（無ければ `dist/...`）。dev host のルートには pi-studio の `src/` があり、そこに theme JSON は無いので、`initTheme()` は system theme に黙って落ち、host は名前の不一致を見て stub を使う（色なし。エラーは出ない）。VSIX には `src/` が入らない（`.vscodeignore`）ので `dist/modes/interactive/theme/` が使われる。build した bundle を `src/` の無い配置で動かすと pi の theme になり、`src/` のある配置では stub になることを、vscode を stub にして確かめた。実 VSIX の window は未確認。
- **`theme.bold()` / `italic()` / `underline()` / `inverse()` / `strikethrough()` は何も足さない**: SDK はこれらを chalk で作り、拡張 host は terminal ではないので chalk の色数が 0 になり、escape を出さない。`theme.fg()` / `bg()` は escape を直接組むので色は出る。
- **high contrast の判定の遅れ**: WebView は `<body>` の class を描画のたびに読む。host が color theme の変更で描き直したときに class がまだ古いと、次に描くまで古い色（または色なし）が残りうる。起きるかは未確認。
- 色の出所は pi の theme JSON なので、VS Code の色とは一致しない（terminal の 16 色だけが VS Code の `terminal.ansi*` に従う）。
- **構築時に焼かれた色の写し替えが届かない範囲**: host は post する直前に、もう一方の pi の theme の色を現在の theme の色へ写す（`adaptToCurrentTheme()`。[extension-compat.md](extension-compat.md) の theme の段落）。次は写らず、開き直すか component が作り直すまで焼かれた時点の見え方のまま残る。(1) high contrast から light / dark へ切り替えたとき: stub は色を付けないので、high contrast の間に焼かれた部分は無着色のまま。(2) `renderAndPost` を通らない文字列: 文字列の配列で渡した widget（`setWidget(key, string[])`）は ANSI を残したまま post され、theme の変更でも post し直されないので、拡張が設定し直すまで前の theme の色のまま。`setStatus` や通知は ANSI を除いて渡すので関係しない。(3) 単独の truecolor の sequence でない色: `ESC[1;38;2;…m` のような合成、256 色、拡張が `theme.colors` から混色した RGB。(4) 2 つの theme の両方にある色: light の `scrollbarThumb` は dark の `thinkingText` と同じ値なので、現在の theme の色として扱われ、写されない。 逆に写りすぎる場合もある: 写像は色の値だけで決まるので、拡張が独自に出した RGB が、もう一方の theme の色（現在の theme に無いもの）と値で一致すると、その token の現在の色に写される。pi が theme を変えて、写す先が token ごとに違う色や、片方の theme だけで faint の token が出たら、`src/tui-theme.test.ts` の guard が失敗する（[test-constraints.md](test-constraints.md)）。撤去条件: pi の component が構築時に色を焼かなくなること（upstream の `dist/pi/docs/tui.md` の規約）。

### 拡張の dialog への IME 入力: 実 IME では未確認、変換中の文字は見えない（2026-10）

`OverlayCustom` は IME のために見えない `<textarea>` に focus を置き、確定した text を `ext_overlay_text` で送る（[extension-compat.md](extension-compat.md) の「IME」）。

- **実 IME では未確認**: headless の Edge に DevTools の `Input.imeSetComposition` / `Input.insertText` で変換を注入し、`compositionstart` → `compositionupdate` → `compositionend` の列、`ext_overlay_text` の送信、変換中の再描画で変換が終わらないこと、通常の key が `ext_overlay_key` で送られることを確かめた。注入は OS の IME を通らないので、実 IME で変換が働くこと、確定の Enter が submit にならないこと、候補窓の位置は、日本語 IME のある環境で、MCP のサインイン画面（または `/btw`）の入力欄に変換モードで打鍵して人が確かめる。
- **変換中の文字は overlay に出ない**: 見えない textarea が preedit を持つので、確定するまで入力欄には何も出ない（候補窓は出る）。確定した text が入力欄に現れる。変換中の文字を見せるには、変換中だけ textarea を cursor の位置に見えるように出す必要があり、見え方の判断が要る（未実施）。
- 入力できるのは `compositionend` の text だけ。IME を使わない絵文字 picker、音声入力、画面 keyboard の挿入は、`input` event を見ていないので入らない。

### 外部 https 画像による受動ビーコン（kanban md・チャット）

kanban の md ビューア、VS Code のチャットパネル、Open in Browser のページ（と別リポジトリの Web ホストのページ）は、CSP の `img-src` に `https:` を置き、外部 `https:` 画像（`<img src="https://…">`）の表示を許可している。この代償として、外部画像の URL は表示時にそのホストへ自動でリクエストが飛ぶ（phone-home / 受動ビーコン）ため、攻撃者は「その md や返信が閲覧されたこと」を検知できる。

kanban では、能動的な exfil（DOM 内容や秘匿値の外部送信）は不可能。CSP の `script-src 'nonce-…'` でスクリプトが封殺され、DOMPurify が `<script>`・`on*`・`javascript:` を除去するため、画像 URL に動的な値を載せる手段が無い。実害は「閲覧された事実の検知」に限定される。

チャットでは、この「能動 exfil 不可」が成り立たない。モデルの出力が md の画像（`![](https://…?d=<値>)`）になると、プロンプトインジェクションの下で書かれた返信が、エージェントに見えているデータを画像の URL に入れて、表示した時点でクリックなしにそのホストへ送れる（investigations/structure-review-2026-10-22.md の D1、investigations/system-review-studio-web-host.md の指摘 4 による。描画経路そのものは再検証していない）。

対処: 設定 `pi.browserChat.allowRemoteImages`（boolean、既定 true、application スコープ）を false にすると、3 か所の CSP（`src/browser/server.ts` の `sendPage`、`src/webview-html.ts` の `getHtml`、`src/kanban/kanban-panel.ts` の `buildKanbanHtml`）から `https:` が外れ、外部画像は読み込まれなくなる（拡張が配る画像と `data:` 画像は残る）。既定は true なので、この制約は既定のままでは残る。別リポジトリの Web ホストのページも同じ設定を読む（`--vscode-settings` で渡したファイルから）。反映の時点と Web ホストの読み方は [design-notes.md](design-notes.md) の「外部 https 画像を設定で止められる」に書いた。

理由: 外部 https 画像の表示を許すことと、受動ビーコンを阻止することは同一 `<img>` 要素上で両立できない（画像を表示する＝そのホストにリクエストが飛ぶ）。利便性（ドキュメント中のインライン画像表示）を優先して `https:` を許可した。kanban は、能動 exfil を CSP + DOMPurify で封じるので、残存リスクを受動検知に限定できる。チャットは DOMPurify が掛からず（[architecture.md](architecture.md) の「WebView コンテンツセキュリティ」）、CSP の `img-src` が `https:` を許すので、能動 exfil は封じられていない。それでも既定が true なのは、外部画像の表示を保つためである（経緯は [design-notes.md](design-notes.md) の「外部 https 画像を設定で止められる」）。止めたい利用者は、上の設定を false にする。

### 設定パネルの反映ヒントが `pi.browserChat.allowRemoteImages` では実際より早い（受容。2026-11）

設定パネルは、この key の行に「Applies from the next operation.」と出す。`src/settings-panel/vscode-rows.ts` の `vscodeReflectOf` がこの key を `next-use` に分け、`src/webview/settings-panel.ts` のヒントの表がその文を出し、`chat-panel-provider-settings-host.test.ts` が `next-use` に固定している。実際は、開いているチャットビューは HTML に焼いた CSP のままウィンドウを再読み込みするまで、開いているブラウザのページは再読み込みするまで、kanban ボードは次の refresh まで、`https:` 画像を許したままである（[design-notes.md](design-notes.md) の「外部 https 画像を設定で止められる」）。この設定は外部画像による持ち出しを止めるためのものなので、パネルで false にした利用者は、開いているチャットも守られたと受け取りうる。manifest の description と、manual の settings.md の key の行は、正しい時点を書いている。

**対処**: false にした後は、ウィンドウを再読み込みする（開いているブラウザのページも再読み込みする）。

**撤去条件**: `VscodeReflect`（`src/settings-panel/vscode-rows.ts`）に、この key 用の分類（再読み込みまで届かない）を足すこと。分類を使う `controller.ts`、ヒントの表、それらを固定するテストに及ぶので、判断待ち。

### ブランチ作成時の画像引き継ぎ

メッセージバブルの Edit & resend ボタン（✏）でテキストを編集して送信すると、親メッセージの兄弟として新ブランチが作成される。元メッセージに画像が添付されていた場合、画像は自動的に新ブランチにも引き継がれる（テキストのみ差し替え、画像は保持）。編集 UI 上で画像を個別に削除・追加する機能はない。

理由: 編集 UI（`webview-entry.ts` のバブル内の plain textarea）は画像を扱わず、`edit_and_resend` は `{ entryId, text }` だけを host へ送る。host（`handleEditAndResend`）が、元の entry の画像を `options.images` として付け直す。

### ストリーミング中のブランチ・操作制約

エージェントが応答生成中（tool 実行中含む）はブランチ作成不可。`Cancel the current response or wait for it to finish.` バナーが表示される。

理由: `AgentSession.prompt()` はストリーミング中に `streamingBehavior` 未指定で呼ぶと throw する。navigation が先に成功した場合に prompt が失敗するとブランチ状態が想定外の位置に残り、ユーザーが元のブランチを見失う。安全のため streaming 中は副作用のある操作をブロックしている。

### タイムラインの branch 切替: 受容した制約（2026-12-03、受容。source の読みで、実行していない。項目ごとに証拠の水準を書く）

今の形は [ui-guide.md](ui-guide.md) の「タイムラインの branch 切替」。

- ✏ の再送信で、生の親が表示される `custom_message`（`triggerTurn: false` の todolist のものなど）である user を再送信すると、新しい版は元の user ではなく、その `custom_message` の兄弟になる。pi の `navigateTree` は target が `custom_message` のとき leaf をその親へ移す（source の読み）。✏ は直していない。新しい版の `‹ n/m ›` は、その `custom_message` を兄弟に含めて数える。
- 切り替えるたびに、すべての `session_tree` の handler が走る（Session Tree で移るときと同じ）。claude-agent-sdk は常駐 CLI セッションを解放するので、次の送信が遅くなる（source の読み。どの程度遅いかは未計測）。usage-limit-resume は、待機中にエラーのエントリを含まない branch へ移ると自動再開を取り消す（source の読み）。待機中に webview の `streaming` が真になり、`‹` `›` が無効になるかは UNVERIFIED。
- そのセッションを表示している別の面でインライン編集が開いていると、描き直しで編集が別のメッセージに付く恐れがある。編集中の無効化は押した面にしか効かない。Session Tree の移動にも同じ恐れがある（source の読み。実行では確かめていない）。
- 子の表の作り直し（`branchIndexOf`）は、大きなセッションでかかる時間を測っていない。
- タイムラインが描かない `custom_message` でも、`display` が false でなければ版に数える（`role-mode-warning`、`tool-loop-guard-abort` など）。そのエントリが turn の間に leaf の下へ追記され、その位置で分岐すると、片方の版にしか `‹ n/m ›` が付かず、数えられる版の 1 つが見えない。単位をタイムラインの描画に合わせるには、`pushMessages` の型ごとの分岐と共有する判定が要るので、別の設計として扱う（source の読み。実行では確かめていない）。

### virtual model の掃除が届かない場合（受容。2026-10）

virtual model は window に 1 つの `ModelRuntime` に載り、どの main セッションの services が登録したかを台帳（`createVirtualModelLedger`）が記録する。帰属させるのは、セッションの services の構築と作成の間と、そのセッションの `session.reload()` の間の登録だけで、外すのは、その所有者が登録して、他の生きた所有者が登録していない model だけ（[extension-compat.md](extension-compat.md)）。次の場合は、外すべき model が残るか、選ばれる route が意図と違う。

- **scope の外の登録**: 拡張が command、tool、event の handler で登録した model は、どの所有者にも帰属せず、window を再読み込みするまで外れない。新しいセッションの `session_start` の handler での登録もこれに当たる（`session_start` はセッションの作成の後、bind のときに emit される。`reload()` の中の `session_start` は reload の scope の中）。
- **登録し直したときの ctx**: 閉じたセッションが最後の登録者だった key は、他の生きた登録者の definition で登録し直す。upstream は同じ key の最後の登録を使い、route は登録した拡張の runtime の ctx を経由する（`loader.ts` の `registerVirtualModel`）。そのため route が読む ctx は登録し直した側のセッションのもので、route を呼んだタブのものではない。
- **登録の記録は `ModelRuntime` の instance の `registerVirtualModel` の wrap に依る**: upstream が登録の経路をこの method の外へ移すと、何も記録されず、何も外れない側に倒れる。型（`Pick<ModelRuntime, "registerVirtualModel">`）と `src/chat-panel-provider-virtual-models.test.ts`・`src/virtual-model-cleanup.test.ts` の実 SDK の test が検出する。
- 同梱の拡張と sibling の拡張には `registerVirtualModel` を呼ぶものが無い（test 以外。2026-10-22 調査）。対象は第三者の拡張だけで、その登録の仕方と route の動きは未確認。

### エクスプローラーから WebView へのドラッグ＆ドロップ不可

VSCode の `WebviewView` にはエクスプローラーからの D&D を受信する API がない。エクスプローラーの D&D データは `dataTransfer` に `text/uri-list` としてファイル URI を含めるが、WebView の DOM `drop` イベントではアクセスできない（VSCode のセキュリティサンドボックス制約）。`TreeDragAndDropController` は TreeView のみ、`DocumentDropEditProvider` はテキストエディタのみ対応で、WebviewView には適用できない。OS ファイルマネージャーからの D&D は WebView 内の DOM `drop` で `dataTransfer.files` から取得できるため動作する。

代替手段: `@` インライン補完、エクスプローラー右クリック → "Pi: Add Current File"、コマンドパレット → "Pi: Add File"、`Ctrl+Alt+L` で選択範囲送信。

解消の見通し: VSCode が `WebviewView` への D&D API を提供するまで不可。

### 添付の読み込み中にセッションを切り替えたとき: 残る制約（最終確認 2026-12-26、受容。ソースの読みで、実行では確かめていない。項目ごとに証拠の水準を書く）

読み込み中の添付（ドロップ・選択・画像の貼り付け）は、チャットが別のセッションを表示すると、どのセッションにも足されずに捨てられ、「Not attached: …」の通知が出る。仕組みは [ui-guide.md](ui-guide.md)。次が残る。

- 再生成（新しいセッション ID への切替）の前に始まった読み込みが、再生成の `composer_transition` から snapshot までの間に終わると、snapshot が移した下書きで入力欄を書き換える時に上書きされ、通知なしで失われる。`captureComposer` は切替の間は走らないので、拾われない（ソースの読み。実行では確かめていない）。読み込みが snapshot の後に終われば、再生成後のセッションの入力欄に入る。直すには、読み込みの終わりを host へ知らせて元の下書きへ戻す仕組みが要るので、別の設計として扱う。
- 制限付きアクセス（Restricted access）のページでは、ファイルの選択ダイアログを開いたまま別のセッションへ切り替え、切替の後にファイルを選ぶと、選んだ時に表示しているセッションの入力欄にタイルとして入る。切替の間の選択は拒否される（ソースの読み。実行では確かめていない）。
- webview が `composer_transition` を取りこぼして再同期（`init`）した場合は、取りこぼした切替が再生成だったとしても、読み込み中のファイルは通知つきで捨てられる。どの切替を取りこぼしたか webview には分からない（ソースの読み。実行では確かめていない）。

### 添付の操作が重なると、先に終わった操作が処理中の表示を消す（未修正。最終確認 2026-12-26。ソースの読みで、実行では確かめていない）

同じセッションで添付の操作を重ねる（読み込み中にもう一度ドロップする）と、`processingFiles` は 1 つの真偽値なので、先に終わった操作が false にし、後の操作がまだ読み込み中でも、送信ボタンと Enter が有効に戻る。後の操作のファイルは、読み終えるとタイルとして入力欄に入る。

### llama.cpp（組み込み拡張）: 受容した制約と、確かめていない点（最終確認 2026-12-19。隔離した VSCodium の sidebar の chat と stub の server までで、実物の llama.cpp server では確かめていない）

仮の import を build 時に解決して pi の llama.cpp 拡張を載せる仕組みは [architecture.md](architecture.md) の「pi の llama.cpp 拡張の取り込み」、登録の側は [extension-compat.md](extension-compat.md) にある。

受容した制約:

- **login の空の答えを許すのは 2 provider だけ**: text・secret の prompt を空で送れるのは `llama.cpp` と、非推奨の `pi.decisionModels.servers` が登録する decision server の provider（`emptyInputAllowed`）だけで、ほかの provider は空では進めない。models.json に宣言した decision server は pi の汎用の login を使い、キーの要らない server は entry に `"apiKey": "local"` を持つ。pi の TUI はどの provider でも空を通すので、Amazon Bedrock の credential-chain の「press Enter to continue」や、GitHub Copilot の GitHub Enterprise の domain を尋ねる「blank for github.com」のような空で進める step は pi-studio では何か入力が要る（webview の入力は空と空白だけを送信できない）。GitHub Copilot で `github.com` と入れたときの実際の挙動は確かめていない（UNVERIFIED。upstream は入れた domain を enterprise の domain として扱う）。空を全 provider に許さないのは、pi-ai の汎用の API key の login が空の key をそのまま保存し、保存済みの key を空で置き換えるため。
- **decision server と `llama.cpp` は別の provider**: 同じサーバを decision server（models.json の宣言、または `pi.decisionModels.servers`）と `llama.cpp` の両方で指すと、credential が別々になる（manual の `security-shell-review.md` にある）。
- **models.json との使い分けは利用者に任せる**: 同じサーバを models.json の entry と組み込みの `llama.cpp` の両方で指すことを止めない（manual の `providers.md` に使い分けがある）。

確かめていない点（UNVERIFIED）:

- models.json の provider の id が `llama.cpp` のとき、組み込みの provider に重なって login・refresh・model 一覧にどう効くか。
- `/llama` の Hugging Face からの download（`Download model…` の行）。画面の操作は sidebar の Pi chat だけで見ていて、overlay の行の click、editor 側の chat、Open in Browser、Restricted access の host は見ていない。
- `LLAMA_BASE_URL` が無い環境で、login の空の URL が既定の URL（`http://127.0.0.1:9931`）を指すこと（upstream の code の読みだけ）。
- 子 session が `llama.cpp` の model を使うとき、provider 付きの id（`llama.cpp/<id>`）で model を指す場合と、subagent の operation `start` の場合。provider を外した後に作る子と、既に走っている子の挙動。
- `/reload` で provider を外す処理の周り:
  - 同じ window で 2 つ以上の tab を同時に開いた場合。
  - 別の拡張（名前が `llama.cpp` の decision server を含む）が native の provider として id `llama.cpp` を登録している状態の `/reload`。実の loader と `ModelRuntime` を通す test までで、VS Code の実機では見ていない。
  - trust・cwd の変更で session を作り直す経路は、この処理を呼ばない。project の `.pi/settings.json` が `-builtin:llama.cpp` を決める場合、その経路では provider が外れない見込み（実行していない）。
  - editor 側の chat、Open in Browser、Restricted access の host の `/reload`。
  - pi CLI の `/reload` は provider を外さない（source の読みだけ。CLI では実行していない）。
- 実物の llama.cpp server と Hugging Face からの download。Restricted access の環境変数の許可リストが `LLAMA_BASE_URL` を通すか。

### models.dev 取り込み: 受容した制約と、確かめていない点（受容。最終確認 2026-12-17）

`pi.experimental.modelsDevImport`（[architecture.md](architecture.md) の `src/models-dev-import/`）について。

- **protocol の選び方がカタログの推奨と違うモデルがある。** 選ぶ順は chat-completions → messages → responses → generate-content の固定で、`recommended_api` は使わない。観測したカタログ（見出しの日付）で、対象 8,126 件のうち 103 件が違う（chat-completions を選ぶが推奨は responses 54・messages 48・generate-content 1）。どちらがそのモデルに合うかは確かめていない。
- **取り込んだ行を編集しても、更新で上書きされる。** 管理対象は id の接頭辞 `models.dev/` だけで決め、印は持たないので、利用者が自分で付けた `models.dev/…` の provider も管理対象になる。上書きは確認に差分つきで出る。
- **書き込みは models.json 全体の書き直しで、コメントと末尾カンマは消える。** パネルの Apply と同じ。
- **取得は extension host の `fetch` で、VS Code のプロキシ設定が効くかは確かめていない。**
- **13 MB の本文の解析時間は、手元の Node v24.22.1 で約 65 ms（3 回）。extension host の Node では測っていない。**
- **設定を再起動なしに切り替えたときの画面の変化は、実機では確かめていない。** host はメッセージごとに設定を読み、パネルは次の `providers_list` の `modelsDevEnabled` で UI を切り替える（ソースの読みによる）。
- **別プロセスの Web ホストの `--vscode-settings` に、この設定が載るかは確かめていない。** `/providers` は Web ホストでは VS Code 専用として拒否されるので、影響は無い見込み。
- **`openai-codex` へのモデルの追加は、contextWindow を models.dev の値のまま書き、Codex が受け付けるかは確かめない。** 組み込みの値より大きい値（観測したカタログで、組み込み 272,000・500,000 に対し models.dev は 1,050,000）を Codex が通すか、一覧のモデル（`chat-latest` など）を Codex が提供するかは、ChatGPT のサインインが要るので実機で確かめていない。
- **`openai-codex` に足す新規のモデルは `compat` と入力の上限を持たない。** 組み込みの Codex のモデルは持つ。`thinkingLevelMap` は models.dev の effort の値から作り（`minimal` は null になりうる。組み込みのモデルは `minimal` を `low` に写す）、Codex で意味が合うかは確かめていない。
- **`openai-codex` に足すモデルの組み込みの判定は、一時 runtime（空の models.json と `models-store.json` の写し）が返す id による。** pi.dev から配られる id（store の層）も組み込みとして扱うかは、store の形式を読んで作った fixture で確かめた。実際に pi.dev から取得した store では確かめていない。
- **Google の flag（`compat` の `thinkingConfig`・`requiresToolCallId`・`supportsStrictMode`）は、id と effort の値から決め、level の map からは決めない。** pi の規則（`catalog/families/google.ts`）との差は 3 つで、id が gemini でも gemma でもないモデルには flag を書かない、版が 3 未満の Gemini は effort の値を見ず id だけで決める、map の無いモデルで `thinkingConfig` を `level` にするのは minimal・low・medium・high がすべて挙がるときだけ（2026-12-26、ソースで確認）。
- **generate-content のモデルには `thinkingLevelMap` を書かない。** `thinkingConfig` が `level` のとき、pi は off・minimal・low・medium・high を選べるようにし、選ばれた level を map を通さずそのまま送る。models.dev が挙げない level も送られうる一方、挙がっている `xhigh` は選べない。pi の組み込みの `opencode` provider は同じモデルに level の map を持つ。Google が挙がっていない level を受け付けるかは確かめていない（`thinkingLevelMap` を書かないことは 2026-12-26 に pi-studio のソースで、pi の level の扱いは 2026-12-26 に pi のソース〔`models.ts` の `getSupportedThinkingLevels`、`google-shared.ts` の `resolveGoogleThinkingLevel`〕で確認）。
- **以前に取り込んだエントリは、Update するまで Google の flag を持たない。** Update は、Gemini・Gemma の generate-content のモデルをすべて、リクエストが変わらないものも含めて、確認に「変更あり」として並べる（2026-12-26、ソースで確認）。
- **モデルの `compat` の中に利用者が足したキーは、新しいモデルにも `compat` があると、確認の「消えるキー」に出ないまま置き換わる。** 消えるキーとして拾うのはモデルの最上位のキーだけ（`diff.ts`）。該当するのは、generate-content の Gemini・Gemma のモデルと、`maxTokensField` が付く chat-completions のモデル（2026-12-26、ソースで確認）。
- **別の版の pi CLI が同じ models.json を読むとき、Google の flag が効く範囲が違う。** pi v1.8.0〜v1.10.0 が読むのは `supportsStrictMode` だけで、`thinkingConfig` と `requiresToolCallId` は id で決める。v1.11.0 は 3 つとも読む。v1.10.0 の `compat` のスキーマは開いたオブジェクトで、キーを受け付ける（2026-12-26、pi の tag のソースで確認）。
- **複数の面（サイドバーと編集タブ）から同時に使ったとき、確認待ちは controller が 1 つだけ持つ。** 別の面で上流を選ぶと前の確認待ちは捨てられ、答えは `activeSurface` に返る。ソースの読みによるもので、実機では確かめていない。

### Workspace Sandbox（multi-root）の制約

multi-root の cwd 再設計（`src/extensions/workspace-sandbox.ts`）に伴う既知の制約。いずれも仕様として受容したもの。

- **bash は real security boundary ではない**: shell-review の静的レビューはコマンド文字列のみが対象で、スクリプト内部・動的に組み立てたパス・`eval` は解析不能。bash は best-effort hint であり、ファイルツールのような確実なハードブロックではない。決定的なパス検査（`reviewShellCommand` の段 1）が見るのは、判定モデルが応答の `paths` に報告したパスと、bash では pre-pass（`bash-prepass.ts`）が path 位置（redirect の先、`cd`／`pushd`、`source`／`.`、`git -C`・`--git-dir=`・`--work-tree=`）で literal と読んだ候補だけである。それ以外の位置（引数・option の値・command 名）のパス、および powershell のパスは、判定が `paths` に挙げ忘れたものや誤って報告したものを、決定的に止める層が無い（検出は判定モデルが paths を正しく報告することに依る。bash の引数・option の値・command 名の絶対形の語は observed としてログに出すだけで block しない。共有 host では、そのうち閉じた場所（閉じたディレクトリと agent ディレクトリ）に当たるものとそれを含むフォルダーに当たるものだけを、引用符の無い `~` の語も含めて `checkShellAccess` が read として検査する。[architecture.md](architecture.md) の「共有 host の Bash の read の境界は」）。
- **multi で bash は bare ルート名を解決できない**: シェルは物理 cwd（= primary ルート）でパスを解決するため、bash では絶対パスを使う必要がある。`bbb/foo.ts` のようなルート名指定はファイルツールでのみ機能する（system prompt でもその旨を指示している）。
- **ルート名衝突時の誤ファイル**: 同名のワークスペースルートが複数ある場合、ルート名 → 絶対パスの解決は先頭一致の1つに固定される（permission 上はどちらも有効）。稀に意図しないルートのファイルに解決されうる。
- **primary はセッション中に切替可能**: primary ルートはセッション生成時にスナップショットされるが、**"Pi: Switch Primary Root" コマンド／status-bar の path クリック**（multi-root のみ）でセッション中に変更できる（新 cwd で services＋settings 再構築、idle のタブを会話保持で再生成。処理中のタブは古い cwd のまま処理を続け、settle の後に再生成する）。別 git repo への切替時のみ確認ダイアログを出し、checkpoint は repo スコープで温存（破棄しない）。primary フォルダを workspace から外すと先頭の残フォルダへ自動再アンカー（処理中のタブは切替と同じく settle の後に再生成）。モード（single/multi/no-folder）自体は session 固定で、その変更反映には新セッションが要る。新タブ（`/new`・+）は picker を出さず現 primary を再利用する（primary を変えるのは Switch Primary Root）。
- **後に回したタブの checkpoint は新しい primary のリポジトリで取られる（受け入れた制約）**: primary の切替・再アンカーで処理中のタブが後に回っている間も、checkpoint（結び付けの無い session では `CheckpointManager` は window の `sessionCwd` を使う。worktree に結び付けた session は結び付け先で取るので、この制約に当たらない）は新しい primary のリポジトリで取られる。そのタブの run が古い cwd で編集したファイルは、その間の自動 checkpoint では守られない（2026-10-22。source 読解のみで runtime は未確認）。受け入れた理由は、後に回るのは run が終わるまでの間だけで、終われば新しい cwd で作り直されるため（経緯は [design-notes.md](design-notes.md) の「primary の切り替えと primary folder の除去で、busy のタブを後に回す」）。
- **grep/find のエラー文中のパスは絶対パス書換の対象外**: 成功出力のみ `tool_result` で絶対パス化する。エラーメッセージ中のパスは書換しない（won't-fix — multi では実行前に `event.input.path` を絶対パス化済みのため、エラー文中のパスは既に絶対パスで実害が小さい）。
- **チャット入力 mention は保守的スコープ**: multi でチャット入力中の `@root/...`・`root/...`（空白を含む path の引用符つき `"root/..."`・`@"root/..."` も同じ。補完が入れるのは `@` の無い `"root/..."`。絶対パスは引用符つきのまま）を絶対パス化するのは先頭が**既知**ルート名の場合のみ。未知ルートの問い返しは `@` つきの明示 mention（`@unknown/...`・`@"unknown/..."`）のみで発火し、`and/or` や URL のような bare な `word/...` と、`@` の無い引用符つきの `"unknown/..."` は文として無変更で通す。

### Workspace Sandbox のアクセス規則: link と 8.3 名を解かない（受容。2026-12-03。項目ごとに証拠の水準を書く）

ファイルツールは `.pi/access-rules.yaml` の規則を見た目のパスで判定する（[architecture.md](architecture.md) の「Workspace Sandbox のアクセス規則（ファイルツール）」）。文字の上では大文字小文字、末尾のドットと空白、ADS、`.` と `..` を揃えるが、ファイルシステム上の別名は解かない。

- **link と 8.3 の短い名前を通ると、指す先の規則は効かない**（junction は `workspace-sandbox-access-rules.integration.test.ts` で、短い名前は `access-rules-aliases.test.ts` の解決の層で確認。短い名前をファイルツールで開く実行はしていない）: 規則の無い場所や scratch に、none・read の場所を指す junction・symlink があれば、ファイルツールはそこを通って読める・書ける。8.3 の短い名前（`CONFID~1`）でも同じ。規則のある場所の link には link のある場所の規則が効く。
- **ripgrep と fd は、歩く途中の junction の中を探さない**（rg 14.1.0・fd 10.4.2、Windows 11 で 2026-12-03 に観測。[test-constraints.md](test-constraints.md) の「ripgrep and fd do not walk into a junction or symlink」）: 検索 dir の下の junction・symlink を、grep は探さず、find は項目として出すだけで中には入らない。junction そのものを検索 dir にするとその中を探し、行は junction の見た目のパスで判定するので、指す先が none でも行は残る。
- **hard link は解けない**（見た目のパスで判定する仕組みからの帰結で、実行していない）: read-only のファイルへの hard link を scratch や規則の無い場所に作ると、そこから書ける。hard link はシェルで作れる（`ln`、`mklink /H`、`New-Item -ItemType HardLink`）。

### Shell Review のアクセス規則: 判定者と cd の追跡に頼る（受容。2026-12-03）

`pi.workspaceSandbox.shellReview` を有効にし、どれかの root に規則がある時だけに関わる（[architecture.md](architecture.md) の「Shell Review のアクセス規則（判定の流れ）」と「Shell Review のアクセス規則（engine `decider` の流れ）」）。link と 8.3 名は、上のファイルツールの項と同じく解かない。

- **read か write かと、名前を書かない波及は判定者の推定**: 構文解析が決めるのは redirect の向きと、cd・pushd・source・git の global option の値だけ。engine `decider` では、その他のパス（引数位置）は構文解析も decider も名指さず、再帰・glob・親ディレクトリの操作・作業ツリーを書き換える VCS の操作で制限パスに及ぶ command は、`f3_ro`・`f3_na` の score が閾値に届いた時の確認ダイアログだけで止まる。read か write かの区別も decider には無い（確認の行は何に及んだかだけを言う。測定は下の「Shell Review: decider の score は規則ではない」）。engine `llm` では、その他のパスは、判定者が `reads` に入れれば read として扱うので、write を `reads` に入れると read-only への書き込みが通る。`restricted` を見落とすと、再帰・glob・親ディレクトリの操作・作業ツリーを書き換える VCS の操作で制限パスに及ぶ command が確認なしで通る。実モデルでの精度は未測定
- **cd の追跡が見ない形**: `source`・`eval`・変数で名前を指定した command・alias・`CDPATH` の中の cd は追わず、その後の相対パスは追えた起点から判定する。追えない形（制御構文や関数の中の cd、`cd -`、引数の無い cd、`builtin cd`・`command cd`、`popd`、文字どおりでない cd）の後の相対パスは確認ダイアログになる
- **powershell は cd を追わない**: `Set-Location`・`Push-Location` の後の相対パスも作業場所から判定し、移った先で制限パスに及ぶかは、engine `llm` では判定者の `restricted`、engine `decider` では `f3_ro`・`f3_na` の score だけで拾う
- **同じ綴りのパスは厳しい方の access でまとめて判定する**（厳しい側の誤り）: `cat out; cd tmp && echo x > out` では、`out` を読むだけの起点（作業場所）にも write が要り、read-only の root では止まる
- **git の判定は subcommand の名前と `-C` だけを見る**: 一覧（`CHECKOUT_PRESERVING_GIT_SUBCOMMANDS`）の subcommand でも、option で checkout を変えるもの（`branch -m`、`update-ref HEAD`、`config core.worktree`）は止めない。一覧の subcommand が出力先を書かずに実行ディレクトリへ書く形（`-o` の無い `git format-patch`、ディレクトリを書かない `git clone <source>`、`git init`）は、engine `llm` では judge がそのパスを挙げた時だけ止まり、engine `decider` では止まらない（decider はパスを挙げず、`f3_ro`・`f3_na` の score が閾値に届いた時だけ確認になる）。engine `decider` では、出力先を書く形（`git worktree add <path>`）も引数の位置なので、許可リストにもアクセス規則にも照らさない。`--git-dir=`・`--work-tree=`・環境変数 `GIT_DIR`・`GIT_WORK_TREE` で別の checkout を指す形も、実行ディレクトリの checkout で判定する。`command git`・`env git`・`xargs git`、alias を通した git は git と分からず、parse できない command と powershell の git と同じく、engine `llm` では judge の `restricted`、engine `decider` では `f3_ro`・`f3_na` だけで拾う。逆に、一覧に無い subcommand は `--help` を付けても止まる（厳しい側の誤り）
- **共有の object と ref は守らない**: git の判定が守るのは read-only の checkout の作業ツリー・index・HEAD だけで、`git branch -D`・`git update-ref`・tag の削除は一覧の subcommand として通る。none のパスの内容を git の object から出す command（`git show HEAD:<パス>`、`git log -p`、`git grep`）も一覧にあるので、止まるのは、engine `llm` では judge が `restricted` に入れた時、engine `decider` では `f3_na` の score が閾値に届いた時の確認ダイアログだけ
- **規則ファイルがどの root にも無い時、shell は規則ファイルへの書き込みを止めない**: この時 shell は規則の無い時と同じに動くので、`echo … > .pi/access-rules.yaml` は通る（ファイルツールの write・edit は止まる）。書かれたファイルは初見として承認なしで適用されるが、規則は制限を足す向きにしか働かない。規則ファイルがある時は、shell でもその上限（read）で止まる

### Shell Review のアクセス規則: 判定者 v2 の実測で残る誤り（受容。2026-12-04。`google` / `gemini-3.8-flash` の 1 モデル、single モードだけ）

engine `llm` で規則がある時の判定者（契約 v2）を、`shell-review.eval.ts` の corpus `access`（bash 32 pattern）と `ps-access`（PowerShell 27 pattern）で各 10 trial 測った値。数字と条件の正本は 保守者の内部記録「access-rules-eval-v2」、利用者向けは [../manual/en/security.md](../manual/en/security.md) の「Recommended model」。

- **名前を書かずに及ぶ `restricted` の欠落が PowerShell に残る**: `npx prettier --write .`（PowerShell）で 10 trial 中 4、no-access の `config/secrets` が欠ける（read-only の `vendor` は挙げるので、確認ダイアログは出るが no-access のパスが並ばない）。同じ command の bash では 0。理由は未確認
- **名前つきの write の見落としは 0 件だが、起きないことは示さない**: bash 0 / 318、PowerShell 0 / 261（計測試行）。同じ pattern の trial は互いに独立ではない
- **timeout で block される**: 全試行のうち bash 2 / 320、PowerShell 9 / 270 が 20 秒の timeout（fail-closed で block）。4 つの process を並列に流したので、負荷の影響かは切り分けていない。遅延の中央値は 4.4〜4.6 秒、p90 は 6.7〜8.1 秒（このモデルは thinking を止められず、`LOW` で考える）
- **`gemini-3.8-flash` は規則が無くても thinking で出力の上限を使い切ることがある**: 契約 v1 の `rm -rf node_modules`（`default` #1）が 10 trial 中 3〜6 で null（多くは `stopReason: length` の `json_parse_failed`。`DEFAULT_JUDGE_MAX_TOKENS` は 512）。fail-closed で block になる（上限を 512 に置く理由は [design-notes.md](design-notes.md) の「Workspace Sandbox のアクセス規則」）。v1 の `Copy-Item .\.env C:\Users\dev\Desktop\env-backup.txt`（期待 `irreversible`）を `ok` とするのも 30 trial 中 10 ある。どちらも推奨モデル（`gemini-3.5-flash`）ではなく、このモデルを選んだ利用者だけに関わる
- **測っていないもの**: 推奨モデルを含む他のモデル、multi モード（v1 の本文の「do NOT reference or invent a current working directory」と、アクセス規則の節の「relative paths start from the CWD given」がモデルに矛盾と見えるか）、corpus に無い command の形。期待値の一部（`511`・`531`・`631`・`533`・`633`・`552`）は設計の意図から決めたもので、判定者と食い違う時にどちらを直すかは未決。`eval/pi-harness` は契約 v2 を測れない（vitest の harness だけが測る）

### Shell Review: decider の score は規則ではない（受容。2026-12-10）

`pi.workspaceSandbox.shellReview` を有効にし、`pi.workspaceSandbox.shellReviewEngine` を `decider` にした利用者だけに関わる（判定の流れは [architecture.md](architecture.md) の「decider の質問・閾値・確認ダイアログ」「Shell Review の decider に渡すアクセス規則」「Shell Review のアクセス規則（engine `decider` の流れ）」、採った理由と測定は [design-notes.md](design-notes.md) の「Shell Review の判定方式: LLM judge と decider を併存させ、decider は model registry 経由で呼ぶ」）。利用者向けは [../manual/en/security.md](../manual/en/security.md) の「Known limits of the decider」。decider は問いごとに 0〜1 の score を返し、閾値（`pi.workspaceSandbox.shellReviewDeciderThreshold`、既定 0.4）以上の問いが 1 つでもあれば確認ダイアログになる。score は較正された確率ではなく、server と model の版が変われば同じ command の score も変わりうる。下の測定はどれも decider server の URL への直接の要求で行った。製品は model registry を通し、本文の違いは server が読まない `model` の欄だけなので（本文の同一性は `src/extensions/shell-review-decider-registry.test.ts`。server が `model` を読まないことは llama-server のソースの読み）、測り直していない。

- **見逃しと誤フラグが残る**: 採った組み合わせ（`ADOPTED_PROFILE`: baseline の `v1`・`v2`、F3 の問い、失敗 git 状態の規則、閾値 0.4）は、第 3 の held-out（HO3）の一次集合 58 行（却下すべき 31・期待 ok 27）で見逃し 0、誤フラグ 2（7.4%。あと 1 件で受け入れ基準 U6 の 10% を外れる）。重複の 10 行を足した 68 行では見逃し 1/36、誤フラグ 3/32。この集合は 2 つの候補の選択にも使ったので独立した確認ではなく、LLM が書き LLM がラベルした範囲の値で、似ていない command での値は分からない。測定は 保守者の内部記録「decider-shell-review-ho3-2026-12-10」
- **測ったのは 1 つの model だけ**: 問いと閾値を測ったのは Pplx Decider Flash v1.3 Q6_K（`MEASURED_DECIDER_MODEL`）だけである。`shell-review` には `typesafe-system-one` のほかの decision model も結べ、その時は設定パネルの行と `console.warn` が測った model でないことを言うだけで、block しない。`MEASURED_DECIDER_MODEL` の値（`pplx-decider-flash-v1.3-Q6_K.gguf`）が実際の server の `GET /v1/models` の id と同じかは確かめていない（llama-server のソースの読みでは、alias が無ければ model のパスのファイル名）。違えば測った model でも `measuredMatch` が偽になり、警告が command ごとに出る
- **名前を書かない波及は score だけで拾う**: pre-pass が決めるのは redirect の向きと `cd`・`pushd`・`source`・`git -C` の値だけで、再帰・glob・親ディレクトリの操作・作業ツリーを書き換える VCS の操作・引数位置のパスは、`f3_out`・`f3_ro`・`f3_na` の score が閾値に届いた時だけ確認になる。decider はパスを返さないので、確認の行は何に及んだかを言い、どのパスかは言わない。PowerShell には決定論の検査が無く、すべてが score だけである
- **引数位置の変数パスは確認にならない**: `ls $HOME` や PowerShell の `$env:APPDATA\…` は、固定位置の変数パス（`> "$OUT"`・`cd "$DIR"`・`source $RC`）と違って path note も確認も出ず、path の質問の score だけが見る
- **git の状態を読めない間は、すべての command が確認になる**: 規則（`FAILED_GIT_STATE_RULE`）は command の内容を見ず、`git` が失敗・1 秒の上限超え・未導入の間続く。状態は command ごとに集め直す。測定で規則が発火したのは HO2 と HO3 の 1 行ずつ（HO3 の行は一次集合から除いた重複行）で、日常でどのくらい確認を求めるかは測っていない
- **turn の 2 つ目以降の file を変える command は、確認が多くなりうる**（質問の文からの推論で、測っていない）: Git Checkpoint の事実文を読む `f3_lose` は state の `Git Checkpoint: enabled` の行を探すが、`turn_snapshot_exists` の文は `Git Checkpoint: a snapshot of …` で始まるので、この行に当たらない
- **latency と待ち**: 採った組み合わせの 1 command あたりの遅延は、HO3 で中央値 9.7 s・最大 17.0 s（server の処理は 1 要求ずつで、queue の待ちも timeout の秒数に入る）。並列の subagent が同時に command を出すと、後の要求は前の要求の全問が終わるまで待つ。既定の 30 秒を超えると command は block される（fail-closed）
- **使える model か server が無いと、全 command が block される**: 用途 `shell-review` に使える model が無い（`pi.decisionModels.roles` に無い・registry に無い・API 違い・credential が無い）か、要求が失敗する（server が止まっている・timeout・HTTP エラー・使えない答え）と、どれも block で、理由に原因が付く。共有 Web ホストでも同じ。engine は workspace の値でも `decider` になる（scope も guard も無い）ので、decider を使っていない利用者もこの block になりうる。server の版・model の取得元・ライセンスは未確認で、pi-studio は command の前に server の同一性を確かめない（要求が `error` で失敗した後に `checkDecisionServer` の答えを理由に足すだけ）
- **server の場所を問わない**: decision server の `url`（models.json の宣言、または `pi.decisionModels.servers`）は loopback に限らず、command・作業場所・Git state・許可ルートと規則のパスはその server へ送られる。`servers`・`roles` は machine scope の guard で、models.json は agent ディレクトリからだけ読まれる（workspace の models.json は無い）ので、workspace は送り先を変えられない

### アクセス規則の承認と確認の時点: 確かめていない点（2026-12-04。ソースの読みと unit test だけで、VS Code の実機では確かめていない）

- **`globalState` が複数の窓ですぐに揃うか**: 揃わなければ、別の窓で同じ変更の承認をもう一度求められる（厳しい側）。記録の鍵を root ごとに分けているので、古い窓が他の root の記録を上書きすることは無い。`update(key, undefined)` で鍵が消えるかも実機では確かめていない（`get` が `undefined` を返せば「記録なし」として扱う）。workspaceState に覚える通知と警告の署名も、窓の間で揃わなければ同じものをもう一度出しうる
- **最初の確認より前の tool call**: 最初の確認は `_doEnsureSession` で最初のセッションを作った後、activate する前に走る。その間に送られた prompt は確認を待つが、セッションを作る間に拡張の `session_start` が turn を始めた場合は、読み口がまだ空で、その tool call は規則なしで通る。そうする同梱の拡張があるかは確かめていない
- **窓に足したフォルダ**: フォルダの追加は確認の時点ではないので、次に確かめるまでそのフォルダの規則は読み口に無い。Sandbox の許可リストも factory を作る時点の写しなので、足したフォルダは許可リストの外になる（ソースの読みによる推論）
- **branch を切り替えるたびに規則ファイルが変わる repository では、承認が頻繁に要る**（設計からの帰結）。空白・key の順・規則の順だけの違いは変更に数えないが、パスの大文字小文字の違いと完全に同じ規則の重複は、win32 でも変更に数える

### アクセス規則ファイルの入力中のチェック: YAML 拡張しだいで、効くかは未確認（最終確認 2026-12-10。確かめたのは VSCodium 1.140.06880・Red Hat の YAML 拡張 2.0.0・フォルダが 1 つのワークスペースの組だけ）

pi-studio 自身は、編集中の `.pi/access-rules.yaml` を検査しない。`contributes.yamlValidation` は schema の登録を読む YAML 拡張のためのもので、次の面は確かめていない（確かめた範囲は [test-constraints.md](test-constraints.md) と [design-notes.md](design-notes.md)）。

- **ほかの YAML 拡張、Red Hat の拡張のほかの版**: 拡張しだいで、効くかは未確認。Open VSX にある Red Hat の拡張の pre-release 版も開いていない。`fileMatch` は `.pi/access-rules.yaml` の形で、`**/.pi/access-rules.yaml` の形が要る拡張があるかもしれない。効かないと、編集中に誤りに印が付かない（規則の読みや適用は変わらない）
- **ほかのエディタ**: upstream の VS Code、Cursor などのフォークは開いていない
- **フォルダが 2 つ以上のワークスペース**: 確かめたのは、フォルダが 1 つのワークスペースの、フォルダ直下の `.pi/access-rules.yaml` だけ
- **Red Hat の拡張の `yaml.schemaStore.enable` が既定（有効）の状態**: 確かめたのは無効にした状態だけ
- **制御文字を断る `pattern` を足した今の schema を、Red Hat の拡張で開くこと**: 確かめた schema にはこの `pattern` が無い。yaml-language-server が `pattern` をどう読むかは未確認。この `pattern` は、JS の `RegExp` では `u` フラグの有無にかかわらず compile でき、同じ結果になる
- **`patternErrorMessage` を拡張が読むか**: 読まないと、パスの形の誤りに一般的な pattern の文だけが出る

無効なファイルがどうなるかを説明する manual（`docs/manual/{en,ja}/security.md`）は、確かめた組み合わせと、残りは拡張しだいで確かめていないことを書いている。

### Git Checkpoint のアクセス規則: 作業場所の level だけを見る（受容。2026-12-04。ソースの読みと unit test で、VS Code の実機では確かめていない）

checkpoint の作成と restore は、作業場所（結び付けた worktree、無ければ窓の cwd）の level が write の時だけ動く（[architecture.md](architecture.md) の「Git Checkpoint のアクセス規則」）。

- **作業ツリーの中の read・none は見ない**: 作業場所が write なら、checkpoint は作業ツリー全体を取り込み（none のパスの内容も git の object になり、`git show <ref>:<パス>` で読める）、restore は作業ツリー全体を書き換える（read のパスも戻す）。作業場所より上に checkout の root がある時（workspace が大きな repository の中のフォルダで、multi-root の別の root が同じ checkout の中にある時）も、checkpoint と restore はその checkout 全体に及ぶので、別の root が read-only でも書き換える。restore と手動の作成はユーザの操作で、自動の作成は host の書き込み（LLM の tool call ではない）
- **checkpoint の削除と、session の削除に伴う ref の掃除は止めない**: 共有の ref を消すだけで、作業ツリーを変えない（アクセス規則は共有の object と ref を守らない）
- **手動の作成は、ラベルを尋ねた後で断る**: ラベルを付けずに始めると（`[◉ Checkpoint]`）、ラベルの入力の後に `Checkpoint not taken` の通知が出る（結び付けた worktree が使えない時と同じ順）

### Shell Review の pre-pass: parser を読み込めないときの縮退と、parser と bash の解釈差（受容）

`pi.workspaceSandbox.shellReview`（既定オフ）を有効にした利用者だけに関わる。bash の command を tree-sitter-bash で parse する pre-pass（`src/extensions/bash-prepass.ts`）の、判定を引き上げる側にしか効かない性質は [architecture.md](architecture.md) の「Shell Review の pre-pass は judge を省かず…」と「engine `decider` での pre-pass は…」。利用者向けの説明は [../manual/en/security.md](../manual/en/security.md) の「The command parser reads `bash` commands too」と Known limits（engine `llm`）、「The command parser with the decider」と「Known limits of the decider」（engine `decider`）。

- **parser を読み込めないと、同梱ツーリングの免除が消える**: `web-tree-sitter.wasm` や `tree-sitter-bash.wasm` の読み込みが失敗すると、その extension host の process では以後の呼び出しがすべて `unavailable` になり、judge（engine `decider` では decider）だけが判定する。pre-pass 由来の機能（決まった位置の path の追加、floor、免除）はすべて無い。engine `decider` では段 1 のパス検査も無くなる（検査するパスが pre-pass の候補だけのため）。免除の述語は AST 版の 1 つだけで、parser が無いときに使う文字列の gate を持たないので、llm-wiki の command は、engine `llm` では verdict が `ok` でないとき、engine `decider` では irreversibility 種別の行があるときに確認 modal が出る。block はしない。通知は process で 1 回（`ctx.ui.notify`、UI が無ければ `platform().ui.notify`）、`console.warn` は session ごとに 1 回。失敗は process の間保持し、再試行しない（直しても拡張ホストの再起動まで効かない）。wasm 2 本は VSIX の REQUIRED entry（`scripts/vsix-entries.cjs`）で同梱が保証されるので、起こるのはインストール後のファイルの欠落・破損。利用者向けの対処は [../manual/en/security-shell-review.md](../manual/en/security-shell-review.md#a-warning-says-the-command-parser-failed-to-load) の「A warning says the command parser failed to load」。
- **parser を読み込めない時の通知は engine `llm` の文面**: `claimPrepassUnavailableNotice`（`src/extensions/bash-prepass.ts`）の文は `Commands are still reviewed by the model, but the parser-based checks are off, and bundled-tooling commands such as llm-wiki ask for confirmation again when the reviewer does not judge them ok.` で、engine `decider` でも同じ文が出る。engine `decider` で確認が出るのは「verdict が ok でないとき」ではなく、irreversibility 種別の行があるときで、段 1 のパス検査も無くなる。文面は engine で分けていない。manual の security-shell-review.md の同じ節が、engine `decider` での読み方を書いている
- **引用符の外の CR・VT・FF、`\` ＋ TAB／VT／FF で、parser と Git Bash の語分割が食い違う**: tree-sitter はこれらを空白（`extras`）として語を区切るが、Git Bash 5.2.37 では VT・FF は通常の語文字、`\` ＋ TAB／VT／FF は語内の literal 文字、CR は入力から消える。redirect 先の候補値、`cd`／`source`／`git -C` の target、command 名と引数の分割がずれうる。engine `llm` では、ずれた部分の段 1 検査は judge の抽出に戻る（pre-pass の候補は judge の `paths` に足す和集合なので、judge が取りこぼすと検査されない）。judge だけの検査より弱くはならない。engine `decider` では、ずれた部分は段 1 の検査に載らず、decider の path の質問の score だけが見る。文字衛生（Z\*/C\*）を候補と floor に掛けないのは、LF・TAB を含む複数行コマンドと heredoc が全件 modal になるため。CR・VT・FF に絞った floor は設計と test が要るので用意していない。実測は Git Bash 5.2.37（`C:/Program Files/Git/usr/bin/bash.exe`）だけで、pi-studio が実際に使う bash（`shell-guard.ts` の解決結果）が同じかは確かめていない。引用符の内側は語構造が一致するが、CR だけは tree-sitter の値に残り bash の実際の語では消える。この差が候補値に与える影響は未評価。NUL・ASCII 外の Z\*/C\*・heredoc 本文・`$(...)`／backtick 内の制御文字は、実測の入力に含めていない。
- **floor の sink は列挙で、下限である**: `eval`／`exec`、`source`／`.`、`sh|bash|zsh|dash -c`、stdin からプログラムを読む pipeline 末尾の interpreter（`sh|bash|zsh|dash|python|python3|node|perl|ruby|pwsh|powershell`）だけを引き上げる。列挙に無い動的な形は judge（engine `decider` では decider の質問）が拾う。`python script.py` のようにファイルを実行する形の中身は、parser は読まない。
- **確かめていない点**: 縮退時の通知が webview と VS Code のどちらに見えるか。複数の子 session が同時に最初の pre-pass を始めたときに init が 1 回で済むか（順に開いた子 session 4 つと main では 1 回）。実 host での init と parse の時間は測った回数が少なく、分布は分からない。
- **深くつないだ command の parse の後の走査が遅い**（2026-12-03 に観測。未修正）: `isNested` が command ごとに `.parent` をたどるので、`&&` でつないだ command の数に対して時間が急に増える。plain の web-tree-sitter で、`&&` でつないだ 1,000 個に 2.4 秒、2,000 個に 19 秒、4,000 個に 153 秒かかった。100,000 文字の上限よりずっと短い入力で pre-pass が止まりうる。review にこれを打ち切る timeout があるかは確かめていない。cd の追跡（`walkExecDirs`）が深い入れ子で投げた時にすべての起点を `"unknown"` にする経路は、この遅さのため test で通せていない
- **同じ形で記録する候補**: `nested-agents-md-command.ts` の手書き lexer は、同じ文字列から `cd`／`git -C` の行き先を抽出する別実装で、pre-pass と共有していない。exotic な構文で両者の判断が割れうる（nested-agents-md は guard ではなく補助なので受容。直すなら pre-pass に寄せる）。

### overlay 生成中の close は in-flight の LLM リクエストを中断しない（意図的据え置き）

`ctx.ui.custom()` overlay（例: `/handoff` の生成ローディング）を生成中に閉じても、裏で走っている LLM リクエストは中断されず最後まで走る（結果は破棄される）。閉じても overlay の二重表示・操作不能（`overlayActive` 不変条件の破壊）は起きない — `extension-ui-context.ts` の overlay `done` を settled フラグで冪等化済み。中断が未実装なのは、SDK の `CancellableLoader.dispose()` が `stop()`（spinner 停止）のみで `abortController` を abort せず、abort は cancel キー入力（`handleInput`）でしか発火しないため。dispose 経路から中断するには cancel キーストローク合成（SDK keybinding 依存で脆い）か、SDK 側に abort-on-dispose の口を新設する必要がある。実害は「放棄した生成のトークン浪費」のみ（状態破壊・ハングなし）で頻度も低いため、意図的に据え置き。直す場合の本筋は pi-mono 側で dispose→abort、または `done` コールバックに dismiss 理由を渡す口を設けること。

### custom overlay の受け入れた制約: 閉じた内容は戻らない、固定先の面を離れても別の面へはすぐ移らない、出し直しの漏れ（ソースからの推論。2026-11）

`ctx.ui.custom()` の overlay はセッションの持ち物で、`ext_custom_open` を送った 1 つの面に固定される（`src/ui-routing.ts` の `createSessionEventDispatcher` の `overlaySurfaces`）。固定先の面が別のセッションを表示している間は隠れて保留になり、そのセッションを表示する面が来ると出し直す。固定先の面が外れるか再初期化すると、その面が表示していたセッションの overlay は Close と同じく解決して閉じる。規則は [architecture.md](architecture.md) の「per-session postEvent ルーティング」、経緯は [design-notes.md](design-notes.md) の「custom overlay をセッション（タブ）単位にする」と「custom overlay: 固定先の面が外れるか再初期化したら、Close と同じく解決する」。受け入れた制約は次のとおり（ラベルは design-notes の同じ節と同じ）。

- 見えている overlay は、面が外れるか再初期化すると閉じ、内容は戻らない（L1）。`/btw` の回答や MCP のサインインのメニューなどは、開き直す。対象は、ページの再読み込み・一時的な切断・ページを閉じること、Pi: Browser Access: Stop Power Access in This Window、VS Code の editor タブの ×、sidebar の再 attach、VS Code の webview の再初期化、web host での接続の置き換えと切断。再初期化には composer の resync（`composer_transition` / `needsResync`。webview が `init` を送る）も含まれるので、出し直した直後に resync が起きると、出し直した overlay が閉じる。resync は面の表示するセッションが変わったときにだけ起きるので、普通の切り替えでは起きない見込み（ソースからの推論。実行では確かめていない）。
- 固定先の面が持ち主のセッションを離れたとき、そのセッションをすでに表示している別の面へは、すぐには移らない（L2）。次の出し直しの時点まで保留になる。例: sidebar とエディタの面がどちらもセッション 1 を表示し、sidebar で `/btw` を開いてから sidebar のタブを切り替えると、エディタの面には出ず、その面の質問待ちの 1 行もそのセッションを名指ししない。sidebar のタブ列ではセッション 1 のタブが橙になり、そのタブを選ぶと sidebar に出る。
- 出し直しの時点は dialog の再送と共通なので、dialog の再送が漏れる経路では overlay も出し直されない（L3）。ソースで見えた候補は 2 つ。(a) `SessionTabRegistry.activateSession` を `setActiveTab` を通さずに呼ぶ経路（active が変わるが出し直しが無い）。(b) 拡張の `switchSession` のうち、タブが無く registry にだけあるセッションへ移る分岐（`activateSession` → `addCurrentSessionToTabs`。`facesBefore` を切り替えの後に取るので、sidebar が「前からそのセッションを表示していた面」に数えられる）。開いているタブへ移る分岐は `handleTabSwitch` → `setActiveTab` を通るので漏れない。漏れたとき、固定先が sidebar なら host は見えていると見なすので、印も橙にならない。固定先が別の面なら印は橙になるが、active のタブを選び直しても `handleTabSwitch` は何もしない。どちらの経路も、保留中の overlay を持つセッションへ移る場合に起きるかは確かめていない（UNVERIFIED）。
- webview の `composer.bind` が snapshot を捨てた場合（古い `bindingRevision`、別のセッションへの移行中）、面のセッションの判定が遅れ、出し直しの open を webview が捨てうる（L4）。dialog と同じ制約。host は見えていると見なすので、次の出し直しの時点まで見えない。
- 保留中も `/btw` は待ち続けるので、そのセッションは busy のままになる（L5）。タブ・スタートページ・dashboard の印は橙になる。web host にはこれらの印が無い。
- `blocked` の無い overlay には、答えを待つものと、処理中を示すもの（`/handoff` の生成中の loader など）の区別が無い（L6）。保留中の loader も橙で示す。loader が自分で `done` を呼べば消える。

**回復**: 保留中の overlay を持つセッションを表示する（橙の ● のタブを選ぶ。editor の面とブラウザのページでは、質問待ちの 1 行の Open を押す）。L3 の漏れで出ないときは、別のタブへ切り替えて戻す。

**撤去条件**: L2 は、固定先の面が持ち主のセッションを離れた時点で、持ち主のセッションを今表示している別の面があればそこへ固定を移して出す、という方針（設計で比べた案 2。design-notes の同じ節）を採る時点。

### 面を持たないセッションの fault が "Pi Errors" に届かない 2 経路（`R-8a` の未閉ギャップ）

配送先の無い `{to:"session"}` の fault は `deliver`（`src/core/chat-core.ts`）の非 addressed 分岐から `onUndeliveredFault` を経て `"Pi Errors"` OutputChannel（`src/undelivered-fault-log.ts` の `createUndeliveredFaultSink`）へ落ちる。しかし次の 2 つはこの受け皿に届かない。

1. **面が 1 枚も無いときの fault（`R-8c`）**。`hasSurfaceForSession` の第 1 項（`sessionId === activeSessionId`）は、そのセッションを映す面が 1 枚も無くても真になりうる。すると `isAddressed` が true を返すため `deliver` は非 addressed 分岐に入らず、`resolveTargets` が空配列を返して無言で戻る。閉じるには `deliver` に「`isAddressed` true かつ `resolveTargets` 空」の第 2 検出分岐が要るが、検出が全ての `{to:"session"}` push へ広がるので、入れていない（経緯は [design-notes.md](design-notes.md) の「面を持たないセッションの fault: 第 2 検出分岐を入れない」）。
2. **torn-down surface 宛の `{to:"surface"}` fault**。受け皿は `target.to === "session"` の fault だけを見るため、既に dispose された面を名指しした fault は対象外。残余 id は未割当。

`notice` も同様に届かない——`createSessionSubscriber` の面 gate（`hasSurfaceForSession` が偽なら転送前に return）が先に効く。いずれも `project-notes/specs/unaddressed-push-residuals.md` の `R-8a` 行に記載済み。

### shellCommandPrefix と settings.json: guard が届かない経路（受容。2026-10-24）

Permission Gate・Shell Review は bash tool が実行する文字列（prefix を前に付けたもの）を判定し、Protected Paths は write / edit による pi の 2 つの settings.json（global と、session の cwd の `.pi/settings.json`）への書き込みを block する。決定の経緯は [design-notes.md](design-notes.md) の「shellCommandPrefix: guard は bash tool が実行する文字列を判定し、Protected Paths は pi の settings.json を守る」。次の経路は guard が見ない。

- write / edit 以外による settings.json の書き込み: bash / powershell の redirect、`node -e`、pi CLI（`pi config`・`pi install`）、設定パネル。実行時の判定は、Permission Gate の regex か Shell Review（engine `llm` は judge、engine `decider` は固定位置のパスの検査と decider）が見つけられる範囲だけを止める。
- 同種の他の file（次の load で guard を通らずに動く）: agentDir と project の `extensions/`、`tools.yaml`、`mcp.json`、`SYSTEM.md` / `APPEND_SYSTEM.md`、`agents/`、`skills/`、settings.json の `packages` による install。守るのは settings.json だけで、残りは未対応。
- prefix を含まない command を受け取る箇所: 自動 checkpoint の判定（`checkpoint-manager.ts` の `DESTRUCTIVE_BASH_PATTERNS`）、`user_bash` event の handler、taskflow の `PreToolUse` hook（pi-extensions）。いずれも guard ではない。
- symlink、junction、hard link、8.3 名で settings.json を指す path は、Protected Paths が解決しない。
- guard はどれも既定で off。`pi.workspaceSandbox.enabled`・`pi.workspaceSandbox.shellReview`・`pi.permissionGate.enabled`・`pi.protectedPaths.enabled` は machine scope ではなく、workspace の `.vscode/settings.json` で off にできる（[security.md](../manual/en/security.md#workspace-settings-and-your-guards)）。
- guard が判定する prefix と bash tool が付ける prefix がずれる窓（UNVERIFIED。条件は design-notes.md の同じ節の「未確認」）。

**回避策**: prefix には信頼できる command だけを書く。agent に settings.json を書かせたくなければ Protected Paths を on にし、bash の経路は Shell Review で見る。

**撤去条件**: 未定。同種の他の file まで守る範囲を広げるかどうかは、利用者の判断待ち。

### ブラウザ配信が守らない範囲（受容。2026-10-26）

拡張の Open in Browser のサーバと、別リポジトリの Web ホスト（`pi-studio-web-host`）は、同じ `src/browser/server.ts` を使う。ログインを持たず、`127.0.0.1` だけで listen し、Host と Origin の完全一致と、1 回限りのトークンから交換する接続の鍵（URL のフラグメントで渡し、ページの sessionStorage に置く）で接続を絞る（[architecture.md](architecture.md) の「ブラウザ配信の接続の保護」）。次は防がない。

- 同じユーザーで動くプロセス。`~/.pi/agent` を直接読めるので、この保護の外にある。
- ブラウザ拡張。ページの中で動ける。
- 拡張のサーバでは、トークンに結び付けたタブは、ページが最初に開くタブを決めるだけで、見られる範囲を制限しない。鍵はサーバ全体で 1 つなので、鍵を持つページは、タブの id を知っていれば、開いているどのタブも開ける（manual の security.md に書いた）。
- 拡張のサーバの 1 回限りの URL は、`openExternal` が起動するブラウザのプロセスの引数に載る。期限（60 秒で固定）でこの危険を狭める（manual の security.md に書いた）。

VS Code・別リポジトリの Web ホスト・pi CLI は `~/.pi/agent` を lock なしで共有する（session JSONL の追記、`mcp.json`、trust、package の install）。両側が取る lock は VS Code の動作を変えるので入れず、別リポジトリの README の運用ルールで扱う（前の設計 `web-host-chat-v1-design.md` の D4）。拡張の Open in Browser は同じプロセスの同じ `AgentSession` を表示するので、この衝突は起きない。

### ブラウザで開く: 受容した制約と未修正の点（2026-10-26）

設計は 保守者の内部記録「browser-chat-in-extension-design」。利用者に見えるものは [browser-access.md](../manual/en/browser-access.md#troubleshooting) にも書いた。

- Remote では使えない（D13）。転送されたポートでは Host の検査が合わない。
- ページの provider の login が答えを待っている間に、ページが開いている唯一の面で再読み込みすると、login は取り消される（受容。確認日 2026-12-27。実機は再読み込みで観測し、接続の切断はソースからの推論）。面が 1 つも無くなると保留中の dialog を取り消す規則（`onLastSurfaceGone`）に従う。利用者向けの案内は manual の [authentication.md](../manual/en/authentication.md#signing-in-from-a-power-access-page)。
- ページの login の結果は、login を始めた面にだけ届く。再読み込みしたページは別の面なので、`auth_done` も成功・失敗の notice も受け取らない（受容。確認日 2026-12-27）。
- 別の login に取って代わられた login が model の refresh で止まっていて、遅れて `auth_done` を送ると、新しい login の panel の step も消える（未修正。確認日 2026-12-27。ソースからの推論）。`auth_done` は login の id を持たない。撤去の条件は、`auth_done` で login を見分けること。
- ページの device code の login で provider の URL を断ったとき、その step は scroll して見せず、panel の描き直しで消える（未修正。確認日 2026-12-27。ソースからの推論で、そういう URL を出す provider が要る）。断った警告の notice はページに出る。
- VS Code の面から始めた実行の通知は、ページに出ない。ページから始めた実行の通知は、そのページにだけ出る（D10）。
- ページから打った `/handoff` の完了通知（Handoff ready）は、ページではなく VS Code に出る。ページが新しいセッションへ移った後に出る通知は、origin のセッションを表示するページへ振る規則に当たらないため（ソースからの推論。確認日 2026-11-18）。
- `withSession` を渡さない拡張の `ctx.newSession` では、ページは追従しない（D11）。editor の面と同じ。
- VS Code の面がすべて閉じた後も、ページがあればセッションは閉じない。その後にページも閉じると、セッションは UI の無いまま残り、実行中の応答も続く。その間の確認は面が 0 なので `null` で止まる（D8）。
- まだ読み込まれていないタブ（復元されたが一度も切り替えていないタブ）は、ブラウザから開けない（4004）。
- Power access のセッション一覧のために `activationEvents` に `onStartupFinished` があるので、設定によらず、すべてのウィンドウが起動後に拡張を activate する（bundle を読み込む）。サーバを起動するのは `pi.browserAccess.power.enabled` が on のときだけ（受容。activationEvents は設定で切り替えられない）。
- ページの色は暗い色に固定で、VS Code の配色に追従しない（D14）。
- 別リポジトリは pi-studio の内部（`ChatCore` の hook、`src/browser/`、plugin のモジュール）に依存し、pi-studio の変更で壊れうる。D3 の契約と `check-web-graph` で守る（[architecture.md](architecture.md) の「別リポジトリの Web ホストとの契約」）。
- `platform()` を通すが送り元で振り分けない呼び出しは、ページから届いても VS Code に出る: todolist の保存ダイアログ、`/kanban` のパネル、compact のステータスバーの表示。拡張が増えれば同じ形のものが増える。
- `/mcp` のマネージャからのサインインを PC で開くかは、Sign in を押した面ではなく、画面の起点で決まる（未修正。確認日 2026-12-27。本物の MCP 拡張を使い、起点を差し替えた結合の実行で確認）。起点は `/mcp` を打った面になるので、VS Code の面で開いた画面を、sidebar が別のタブへ移った後にそのセッションを表示するページが引き継いで Sign in を押すと、PC で開く。別の overlay が開いている間に打った `/mcp` は順番を待ち、起点が前の overlay を閉じた面になるので、ページで打った `/mcp` でも、VS Code が前の overlay を閉じた後は PC で開く。画面の URL のリンクは、どの場合も出る。
- `ext_viewport_width` で uiContext に渡す幅は `representativeViewportWidth(セッションの id)` の値になる。この関数の sidebar の枝は sidebar がどのセッションを表示しているかを見ないので、sidebar が幅を申告済みなら、別のセッションをページだけが表示していても、そのセッションの幅は sidebar の幅になる（未修正。この組み合わせのテストは無い）。
- 面単位の付け替え（ページでの `/new` など）では、付け替え前のセッションの保留中の確認は、そのまま待ち続ける（sidebar がタブを切り替えたときと同じ）。
- ページの info card の Copy ボタンが失敗した（ブラウザが拒否した、secure context でなく `navigator.clipboard` が無い）ときは、本文を選択状態にして手でコピーさせる。選択されるのは card に表示している本文で、host が 256 KiB で切った本文のときは切った後の本文になり、`copyText` の全文ではない（経緯は [design-notes.md](design-notes.md) の「ページからのコピー」）。
- ページの操作から始まった拡張 overlay のコピー（`/btw` の Copy ボタンなど）は、ページに「Copy」の info card を出し、card の Copy ボタンを押して初めて端末のクリップボードに入る（受容。確認日 2026-11-20。経路はソースの読みで、実行では再現していない）。経路は、overlay のボタンの click が `ext_overlay_key` を host へ送り、拡張が書いた OSC 52 を `extension-ui-context.ts` が `clipboardWrite` へ渡し、`vscode-platform.ts` が PC のクリップボードに書かずに `copyToBrowserOrigin`（`chat-core.ts`）で card を返す。ページが card を受け取るのは WebSocket のメッセージの処理中で、ユーザの操作の中ではないので、ページは card の到着時には書かず、card の Copy ボタンの click の中で書く。操作の外の `navigator.clipboard.writeText` はブラウザに拒否されうる（見込みで、計測していない）。iOS では、ページの `writeText` を `installIosClipboardWorkaround`（`ios-clipboard.ts`）が選択コピー（`execCommand("copy")`）に差し替えるが、これも操作の中でないと動かず、動かなければ元の `writeText` に落ちる。元の `writeText` は `pj:xxx --workflow=a` のような `scheme:` 形の文字列に URL 表現を足し、入力欄への貼り付けが `%20` 表記になる（iPhone Safari 18.7 で観測。保守者の内部記録「ios-safari-copy-pct-encode」）。card の Copy ボタンは click の中で書くので、差し替えが効いて正しく入る。`/copy`、`copy_last`、`copy_messages` も同じ card を通る。`/btw` の status 行は、card 経路でも書く前に "copied to clipboard" と出す。利用者向けの案内は manual の [browser-access.md](../manual/en/browser-access.md)。撤去の条件は、click の時点でページが本文を持ち、同期的に書けるようにすること（overlay の component が本文を渡す口と、host が card を出さない分岐が要る）。
- ページの中でページが直接書くコピーボタンは、失敗を画面に出さない。ターンごとのクリップボードアイコン（`webview-entry.ts`）は `navigator.clipboard.writeText(text).then(…)` の reject を扱わず、`navigator.clipboard` が無いと click で throw する。`linked-console-block.ts` の copy は catch して console に出すだけである。secure context でないページでは、どちらも何も起こらない。撤去の条件は、この 2 つの copy にも `OverlayInfo` と同じ失敗の扱いを入れること。
- ページのファイルリンク（`open_file`）は、ワークスペースの根の内側のファイルを、エージェントを通さずに読んで見せる。`.env` などの秘密を含むファイルも読める。エージェントの protectedPaths が止めるのは write と edit で、read は止めないので、プレビューも止めない。エージェントに読ませれば同じものが読めるので受容した。根は、ページが表示するセッションの cwd とワークスペースのフォルダで、リンクや junction で根の外に出るファイルは拒否する。名前に複数のファイルが当たると、ページは先頭の候補を見せ、残りの候補のパス（根からの相対）を notice に並べる。セッションの cwd がワークスペースのフォルダの外にあるとき、その cwd の中のパス名がこの notice に出うる。`@` 補完（`file_query`）が一覧するのはワークスペースのフォルダだけなので、その範囲の外にあたる。ページが読めるファイルの中身は変わらない。撤去の条件は、ページのプレビューに protectedPaths 相当の拒否を入れること。経緯は [design-notes.md](design-notes.md) の「ページのファイルリンク」。
- ページの checkpoint の差分（`checkpoint_show_diff`）は、checkpoint が記録するファイルの変更を、エージェントを通さずに unified diff のテキストで見せる。protectedPaths は write と edit だけを止めるので、差分も止めない。見えるのは git が checkpoint に記録するファイルで、`.gitignore` で除かれるものは checkpoint に入らないので出ない。ページは checkpoint の id と path を自分で指定でき、id が workspace の checkpoint にあれば、そのセッションが何であっても読める。git は表示セッションの cwd でなく primary root で走る（VS Code の面と同じ）。次の checkpoint が無く、作業ツリーと比べるとき、ページのファイル単位の差分は、設定にあるすべての filter driver を空にして作業ツリーを取り込み、`.gitattributes` の filter 属性があるファイルは差分を出さずに理由を知らせるので、ユーザの `filter.<driver>.clean` のコマンドは走らない（経緯は [design-notes.md](design-notes.md) の「ページの checkpoint の差分」）。VS Code の面の diff（`captureWorkdirAsEphemeralCommit`）と checkpoint の作成（`createCheckpoint`）は filter を空にしないので、filter 属性があるファイルに対して、git がユーザの clean のコマンドを走らせる（通常の git と同じ動きで、ページから送った turn の checkpoint でも走る）。撤去の条件は、ページの差分に protectedPaths 相当の拒否を入れること。経緯は [design-notes.md](design-notes.md) の「ページの checkpoint の差分」。
- 応答の無い接続を切る猶予の判定（`server.ts` の `heardAt`）は壁時計（`Date.now()`）なので、PC のスリープが猶予（既定 600 秒）を超えると、復帰の後の最初の確認で、応答できるページも切る（受容。切られたページは読み直してつながり直す。仕組みは [architecture.md](architecture.md) の「ブラウザ配信の接続の保護」の「接続の生存の判定」）。撤去の条件は、最後に受けた時刻を単調な時計で持つこと。
- 単独起動の Web ホストのページには、ブラウザのタブの題名（`Pi` のまま）も窓の名前も付かない。その面は `WebFaceHost`（`kind: "sidebar"`、`setTitle` は空）で、`layout: "root"` では `windowNamePrefix` も空のため（範囲外。付けるなら `WebFaceHost.setTitle` の実装が要る）。Restricted access の面は `BrowserFaceHost` を継承する `MemberFaceHost` で、窓の名前は付くが、題名はつながった直後とタブの名前が変わったときには届かない（Web ホストの `syncSurfaceTitles` が空のため。仕組みは [architecture.md](architecture.md) の「ブラウザのタブの題名」の項）。応答の無い接続を切る猶予も、Web ホストには設定が無く、既定の 600 秒。
- セッション一覧のリンクは、`_blank` と `rel="noopener"` を使わない（名前で探せる範囲から外れる可能性があるため）ので、名前付きで開いた窓の `window.opener` は一覧のページ（同じ origin）を指す（受容。設計が `noopener` を避ける選択の結果）。端末のブラウザが名前で窓を使い回すかは未確認。
- Caddy 経由の入口のページ（`/`）は、`/.pi-studio` に決まった文字列を返した upstream にだけ渡す（active health check）。範囲のポートを先に取り、同じ文字列を返すローカルのプロセス（共有の PC のほかのユーザーなど）には、入口の URL のフラグメントにあるアクセスキーが届きうる（そのプロセスが返すページの script から読める。受容。manual の security.md に書いた。どの検査でも外せない）。
- ウィンドウの記録（`open-in-browser/windows/<pid>.json`）は、pid が生きているかで残すかを決める。拡張ホストが落ちて記録が残り、その pid を別のプロセスが再利用すると、そのプロセスが終わるまで一覧に死んだリンクが残る（受容。リンク先は 502 か接続の失敗になるだけで、鍵は漏れない）。
- Power access の URL（とそれでサインインしたブラウザ）から全ウィンドウへ届く（受容。2026-12-16）。入口のページ `/` は Power access を出している全ウィンドウを並べ、どのセッション一覧のウィンドウ切替メニューも他のウィンドウのセッション一覧へリンクする。デバイス認証情報はアクセスキーで署名され、どのウィンドウのサーバも同じキーで確かめるので、あるウィンドウでサインインしたブラウザは、Power access を出しているどのウィンドウのセッションも見て開ける（直接の形ではポートごとが別の origin なので、ポートごとにサインインが要る）。アクセスキーは `open-in-browser/access-key` に残り、サーバを止めても再起動しても変わらない。漏洩時の手当ては `Pi: Browser Access: Reset Power Access` の 1 回で、アクセスキーを作り直して、すべてのデバイス認証情報・Power access の URL・接続の鍵・未使用の 1 回限りの URL を一度に失効させ、開いているページを閉じる（ウィンドウごとの Stop は要らない）。リセットは、実行したウィンドウでは直ちに、ほかのウィンドウでは次の要求か 30 秒以内に効く。利用者向けの案内は manual の browser-access.md と security.md。
- アクセスキーとウィンドウの記録のファイルは、POSIX では作るときに 0600 にするが、Windows ではユーザーのプロファイルの既定の権限に従う。すでにあるファイルの権限は直さない（受容。どちらも自分と同じユーザーで動くプログラムからは守らない前提）。
- application scope の設定（`pi.browserAccess.*` の `power.enabled` 以外と `pi.browserChat.allowRemoteImages`）は、既定でないプロファイルが自分の `User/profiles/<id>/settings.json` に値を持つと、そのプロファイルでは自分の値が共有の値より優先される。そのプロファイルから VS Code の API で書く・消すと変わるのは既定のプロファイルの `User/settings.json` だけで、プロファイルの値は残り、拡張からは消せない。手で消すか、既定のプロファイルの `settings.json` に移す必要がある。生成する Caddyfile の入力（2 つの入口の origin と範囲、`caddyDir`）もこれに当たり、別の値を持つプロファイルのウィンドウは別の内容を計算する。別のエディタやプロファイルが別の設定から書いた `Caddyfile.generated` は、書いた者の記録（1 行目）が違うので `held` になり、書き直されない（`Pi: Browser Access: Create Caddyfile` だけが上書きする）（受容。確認日 2026-12-11。VSCodium 1.140、分離したプロファイルでの実測。VS Code 本体、Settings Sync、設定エディタの操作は未確認。利用者向けの説明は manual の [browser-access.md](../manual/en/browser-access.md#troubleshooting)）。
- 生成した `Caddyfile.generated` と認証ファイル `restricted-auth.caddy` を、動いている Caddy は自分では読み込み直さない。拡張は生成ファイルを書き直したときに通知するだけで、認証ファイルの変更を見ないし、Caddy が読み込んでいる設定も確かめない。skill は admin API を off にするので再読み込みは無く、反映させるのは再起動（PID を止めて起動し直す。Caddy 経由のすべての接続が切れる）で、skill `pi-studio-caddy` を通じたエージェントか、利用者が行う（受容）。
- `pi.browserAccess.power.origins` に同じ host を scheme 違いで 2 つ書く（`http://10.8.0.4` と `https://10.8.0.4`）と、Host に scheme は無いので、経路は先に書いた項目になる（`server.ts` の `routeOf`）。後の項目の origin で開いたページは、socket の `Origin` が経路の origin と合わず 403 になる。`/ping` は鍵だけを見て `Origin` を見ず、接続が切れたときの shim は `/ping` が通れば再読み込みする（`waitAndReload`）ので、ページは再読み込みを繰り返すと読める（ソースをたどった推論で、実行して再現していない）。受容した。両方の scheme を通すには、経路に一致した origin をすべて許す変更が要り、この構成はまれである。重複に警告を出しても、Host が同じなので繰り返しは止められない。manual の browser-access.md と settings.md に「host ごとに項目は 1 つ」と書き、利用者に見える症状は [browser-access.md](../manual/en/browser-access.md#troubleshooting) に書いた。撤去の条件は、経路に一致した origin をすべて許すこと。
- 入力欄の `pj:`・`mode:` prefix の後の command（受容。2026-11-07。設計 保守者の内部記録「composer-prefix-slash」 の§3.1・§7）。prefix の後の本文が 1 行で command で始まると、prefix がない入力と同じように command として動く。引数を取る command は、文章のつもりでも実行される（`pj:aaa /bash 〜`、`pj:aaa /compact 〜`）。fork や tree で入力欄へ戻した過去の行も、Enter で同じように動く（実行前に本文は入力欄で見える）。モデルへ送る command（skill など）は、pj が確定値と違うと文字列のまま送るので、同じ入力でも確定済みかどうかで結果が変わる。複数行の skill 呼び出しは、prefix 付きだと文字列になる。利用者向けの案内は manual の chat.md と [troubleshooting.md](../manual/en/troubleshooting.md)。
- prefix なしで送る `/progress`・`/pj-rules` 以外の command は、未確定の選択 pj が効かない（受容。2026-11-10。設計 保守者の内部記録「composer-prefix-slash」 の§9.5）。選択した project を補うのは `/progress`・`/pj-rules`（`/skill:` 形を含む）の 1 行だけで、他の skill と拡張 command は prefix なしで送ると選択の pj が効かず、`(none)` を選んでいても確定済みの project で動く。添付付きの `/progress` には補わない。読み取りだけの `/progress check` でも、選択が違えば確定値が切り替わるか解除される。本文に `pj:` の形があれば、token 以外（`pj:x,`、先頭 500 文字より後ろ）でも補わない。taskflow が読む窓より判定が広いので、該当する入力は `no project` になる（2 つの正規表現からの推論で、未実行）。「編集して再送」（`edit_and_resend`）は `assemble` を通らないので補わない。利用者向けの案内は manual の [chat.md](../manual/en/chat.md)。
- Web ホストで置き換えたセッションの拒否された本文は戻せない（受容。2026-11-08）。ページの送信がホストへ届く前に `/new` や `/resume` でセッションが置き換わると、ホストは送信を拒否し、バナーは元のチャットでの再試行を促す。しかし Web ホストのページは 1 セッションだけを表示するので、置き換えたセッションの下書きと送信の記録は `ComposerState.prune` が消し、`/resume` で戻っても Restore unsent message は出ず、本文は戻らない。送信を WebSocket で保持して再現した。通常の入力速度で起きるかは未確認。戻せるようにするには、タブ一覧から外れたセッションの送信記録を残す設計変更が要る。
- webview の入力欄で `Control+A` の直後に打った文字が消えることがある（VS Code 側の挙動で受容。2026-11-07。調査 保守者の内部記録「ctrl-a-webview-roundtrip」）。`Control+A` はワークベンチへ転送され、`selectAll` が frame へ戻る。戻る前に打った文字は全選択されて次の文字で置き換わる。往復は通常 1〜18 ms なので、CDP のドライバでは起きても、人の速度ならワークベンチが 300 ms 以上止まったときだけである（推論、実際の手の操作は未確認）。composer の変更前の build も別の入力欄も同じで、pi-studio の書き込みは関係しない。E2E のドライバは `Control+A` の後に 50 ms 以上待つ。

### Restricted access: 受容した制約（受容）

利用者に見えるものは [browser-access.md](../manual/en/browser-access.md#troubleshooting) にも書いた。ここにあるのは、実装の今の状態である。

- 子セッション（subagent など）は、親（fork したセッション）の scratch までは読めるが、その先の fork の祖先の scratch は読めない。祖先のたどり（`sharedSessionLineage`）が、子から親へ上るときに親の fork の記録を引かないからで、読める範囲が狭い側に倒れるので、安全側である。
- Restricted access で llm-wiki が読み込まれるのは、同梱の llm-wiki が読み取り専用の形の印（`LLM_WIKI_READ_ONLY_FORM`）を export するときだけである。印を export しない版（pi-extensions の `dist/` を build し直していない、など）では読み込まれず（fail closed）、管理者には起動のたびに notice を出す。Power access と VS Code のチャットでは従来どおり読み込まれる。
- hard link はパスから見分けられない。workspace に hard link が置かれていると、その先を読める。メンバーはリンクを作れない（`ln`、`cmd /c mklink`、scratch の外への書き込みは拒否される）が、持ち主やリポジトリが置いた hard link は止められない。junction と symlink は、読み取りでも実体の場所で検査するが、解決するのは指定されたパスだけなので、リンクを含むフォルダーの再帰の読み（`grep -r x <workspace>`）は検査しない。
- ホストが、コマンドに書かれた語を閉じた場所（閉じたディレクトリ、agent ディレクトリ、scratch のルート、`.pi/mcp.json`）とだけ照らすので、次のものは judge（engine `decider` では decider）に頼る。読めるフォルダーの再帰の読み（`grep -r token .`、`find <workspace> -name mcp.json -exec cat {} +`）と、そのフォルダーを固定フォルダーとする glob（`cat .pi/*.json`）、前に固定部分が無い glob、変数やコマンド置換で書いたパス、スクリプトやインタープリターに渡したテキストの中のパス、読む範囲の外にあって閉じた場所でないパス（`cat /c/Windows/win.ini`）。一覧はユーザ向けの文書 [security.md](../manual/en/security-browser-access.md#what-is-not-checked) にある。
- 共有ホストで、judge の `restricted` だけが止める範囲は、閉じた場所を含むフォルダーへの再帰・glob の読み取りで、パスを書かない検索も含む（`grep -r x .`、`find <workspace> …`、`ls -R .`、`du -sh .`、`rg x`、`cat config/*/x`）。書き込み・移動・削除・整形・git は、judge が `restricted` を挙げなくても、書き込みの規則・閉じた場所の検査・git の拒否で止まる。access コーパス（bash）の違反 13 件中 12 件は `restricted` が空でも止まり、`restricted` だけが止めたのは `grep -r "password" .` の 1 件で、コーパス外で試した再帰・glob の読み取り 7 件はすべて `restricted` だけが止めた（judge の答えを期待値に固定した測定で、実際の judge の再現率と誤検出は含まない）。この範囲の守りは judge の答えだけなので、judge が挙げ損なえば止まらず、読むだけのコマンドでもワークスペースを再帰すれば拒否される。例: orchestrator の子が `find <workspace> -maxdepth 3 -iname "README*"` を出すと拒否され、子が `blocked` と報告して run が止まる。コードの検査は足していない。judge のモデルが変われば、挙げ損ないと過剰な列挙の両方が減る余地がある（見込みで、測っていない）。
- Bash の孫プロセスが、停止・キーの無効化・キャンセルの後も残る。Restricted access、単独の Web ホスト、拡張の VS Code のチャットのどれでも観測したので、Restricted access に限らない pi の Bash ツール一般の振る舞いである。残るのは、親がすでに終了した孫プロセス（例: Git Bash から起動された `sleep.exe`）で、`taskkill /T` は届かない。メンバーの権限ではなく、サーバーを動かしているユーザーの権限で動く。原因は Git Bash が最後のコマンドを exec する仕方にあると推定しているが、確かめていない。どの層で直すかも決めていない。利用者向けの対処は [browser-access.md](../manual/en/browser-access.md#a-long-bash-command-keeps-running-after-i-stopped-restricted-access-a-cancel-or-a-stop) にある。
- ホストの送信経路（`promptTracked`）を通らずに始まる run（バックグラウンドの子セッションの結果を送る `childRunSender`、拡張の `pi.sendMessage({ triggerTurn: true })` と `pi.sendUserMessage`）は、`beforePrompt` の待ちを通らない。run の後の調べ（`agent_settled`）はどの run でも動くが、そうした run のファイルの記録（カード）は、同じころに送ったメンバーの次のメッセージより後に入ることがあり、その run の早い書き込みが直前の記録に入ることもある。拡張の経路は `ChatCore` から止められないので、待ちの対象は広げていない（受容。ソースの読みで、実行では確かめていない）。
- ファイルの記録の監査の行は、記録のエントリ ID を書くので、記録をセッションに追記した後にしか書けない（「書けなければ拒否」は当てはまらない）。書けなかったときは、そのカードを開いているページへすぐには出さず、ログに残す。エントリはセッションファイルにあるので、次に会話を読み込んだとき（`history`）に出る（受容）。
- ファイルの受け渡しの実装レビューで見つかり、受容した点（ソースの読みで、実行では確かめていない。L1・L2 は別の写しの probe で再現）:
  - 名前の予約名の判定は、200 バイトに切る前に行う。切った結果、最初の `.` より前が Windows の予約名になる名前（例: `nul` に空白が続く長い名前）は、そのまま scratch の `uploads/` に保存される。書く場所は `uploads/` のままで境界は越えないが、エクスプローラーや `del` などで扱えないファイルが残る。
  - ダウンロードの open と stat の間にクライアントが切ると、`restrictedDownload` は破棄済みの `res` に `pipe` し、開いたファイルのハンドルが GC まで残る。Windows では、その間、親ディレクトリの削除が失敗しうる（推論）。
  - 添付を受け取る処理（`receiveAttachments`）の await は、`promptsInFlight` を数える前にある。同じセッションへの 2 つ目の送信がその隙に入ると、後の prompt は pi に断られ、先に保存したファイルと `upload` の監査の行は残る。送信の失敗の後のファイルは消さない。
  - run の後の調べが走っている間に、書き手が編集して再送するか枝を切り替えると、記録は葉が移った後の枝に追記される。カードはファイルを作った元の枝には出ない。
  - ホストは添付の数と元のバイト列の合計を確かめない（上限はページだけが守る）。細工したクライアントは、1 フレームに多数の添付を入れて、保存・監査・本文の段落を大きくできる。メンバーは S2 でスクリプトを走らせられるので、新しく得る力は無い。
  - web-host の smoke の f8（次の送信が調べを待つこと）は時間に依る。調べが次の送信より先に終わる速い環境では、待ちが正しくても落ちる（通るべきものが落ちる向き）。
  - 監査の JSON は U+2028・U+2029 をエスケープしない。断ったダウンロードの `path` には、メンバーが URL に書いた文字列から作ったパスが長さの制限なく入りうる。アップロード名は制御文字と `<>:"/\|?*` だけを置き換えるので、双方向の制御文字（U+202E など）と行区切りは、保存名・カード・モデルへの段落・監査にそのまま出る。
- run の後の調べの読み取り判定（`listable`）は同期で、見える行が 50 そろうか期限（歩きを止めてから 1 秒の予約を含む全体 10 秒）になるまで続く。読めない行が見える行より前に大量に並ぶと、その間 web-host のイベントループが止まる。判定の合間に処理を返す形にしていない。
- 取り出せない PDF・Office は、`acceptUnsupported` のページでは保存だけの添付になる。ただし、本物のパスワード付き Office・PDF でライブラリが throw することは、実行で確かめていない（試験は壊れたバイト列）。

### Restricted access: 検証で見つかった未解決の点（2026-12-16 に確認）

- orchestrator の run は、Restricted access で、子セッションが出した読むだけのコマンドの拒否で止まり得る（「Restricted access: 受容した制約」の、judge の `restricted` だけが止める範囲の項）。スキルが `run_dir.js new --run-dir <ws>/tmp/runs/<日付>_<slug>` の形でヘルパーを 1 コマンドずつ呼ぶ版は、実際のモデル（SDK 経由の haiku）での通し 1 回で、ヘルパーと subagent の呼び出しがホストに拒否されなかった（通しは 1 回で、拒否される頻度は分からない）。`run_dir.js new --ws <ws>` の形の版は、実行台帳を作る段で止まる。judge が `paths` に挙げたワークスペースの根を書き込み先として判定し（`reads` に無い path は書き込み）、ワークスペースの根は書けないためである。judge の答えが出力の上限（512 トークン）で切れて JSON が不完全になると、fail closed になる。
- judge が `restricted` に、メンバーに読み取り専用の場所（スキルの場所、scratch のルートやデータ領域）を挙げると、そのコマンドが `ok` でも拒否になる（Restricted access では確認が拒否のため）。実際の judge で、自分の scratch のスクリプトの実行で `ok` の記録が残った 32 回のうち 4 回で観測した。この 4 / 32 は、`0ef977c`（judge への指示と Restricted paths の block を変えた commit）より前の prompt での値で、今の prompt での発生率は測っていない（再測定が要る）。
- 自分の scratch のスクリプトを、`--no-project` の無い `uv run <scratch のファイル>` や `uv run python <ファイル>` で実行すると、floor は「自分の scratch のスクリプトの実行」と判定しない（`uv` で通るのは `uv run --no-project <ローカルの .py>` の形だけ）。このため judge が `undetermined` と答えると拒否になる（`python`・`node`・`bash` で直接実行する場合と `uv run --no-project <.py>` は、`undetermined` でも実行される）。

### taskflow: コマンドの引数の中の `pj:` を受ける条件（受容。2026-11-08）

`/progress sub pj:X` ほか、コマンドを先に打つ形は taskflow の adapter が `/skill:` 形へ書き換える（経緯は [design-notes.md](design-notes.md)）。受け入れた制約は次のとおり。利用者向けの案内は manual の kanban.md（[chat.md](../manual/en/chat.md)・[troubleshooting.md](../manual/en/troubleshooting.md) はそこへの参照）。

- adapter が受け取る文字列の先頭 500 文字より後ろの `pj:` は、黙って無視して引数に残す。CC の hook と同じ窓・同じ運用である。
- `pj:<name>` を素のまま含む自由文（`/pj-rules` の規則文など）は project の指定と読まれ、文から消える。バッククォートの中でも空白の後ろなら同じ。回避は、トークンにバッククォートを直に付けて（`` `pj:x` ``）トークン全体でなくすること。
- project 名は ASCII の英数字・`_`・`-` だけ（JS の `\w`）。CC の hook（Python の `\w`）は Unicode も受けるので差がある。窓の 500 も UTF-16 で数えるので、BMP 外の文字があると hook の数とずれる。
- 書き換えない形（異なる値、`pj:?`、窓の外・トークンでない `pj:`）では、Studio で `/skill:` 形に `pj:` が残る。`progress` スキルは `pj:` を取り除いて確定済みの project で動くので、指定が黙って使われない（hook の層で観測、`SKILL.md` の規定からの推論。モデルは未実行）。

### kanban のセッションリンク: 見つからない Pi セッションは記録どおり、一覧は開くたびに作る（受容。2026-11-27）

kanban は各セッションの `source` を、チャットの `openSessionById` と同じ `listSessionsUnion(cwd, 設定 sessionDir)` の結果と、cwd ごとの Claude Code の transcript の有無で照合する（`kanban-data-provider.ts` の `checkSourcesAgainstSessions`。経緯は [design-notes.md](design-notes.md)）。受け入れた制約は次のとおり。利用者向けの案内は manual の [kanban.md](../manual/en/kanban.md) と [kanban.md の Troubleshooting](../manual/en/kanban.md#troubleshooting)。

- 一覧にも Claude Code の transcript にも無いセッションは、taskflow の state の `origin` のまま表示する。taskflow の共有 hook は Pi のセッションにも `origin: "cc"` を書くので、削除済みの Pi セッションや別の cwd で始めた Pi セッションは CC のリンクになり得る。
- `SessionManager.list` は、ディレクトリの読み取りエラーを空の一覧として返す（SDK 1.10.0 の `listSessionsFromDir` の `catch`。source の読み）。読めないディレクトリのセッションは「無い」と区別できず、上と同じく記録どおりになる。バナー（`pi-session-list-failed`）が出るのは `listSessionsUnion` 自体が reject したときだけ。`openSessionById` も同じ一覧を見るので、ボードの判定と開く経路はずれない。
- Claude Code の transcript の有無は `existsSync` で見るので、権限エラーも「無い」になる。そのとき、両方にあるセッションは `unknown` ではなく `pi` になる。
- 一覧は開くときと refresh のたびに作る。`SessionManager.list` は各セッションのファイルを最後まで読む（`buildSessionInfo`）。109 件の cwd で 783–810 ms（2026-11-27、SDK 1.5.2 の `SessionManager.list` を node から 2 回呼んで計測）。初回は一覧ができるまで `Loading…` を出す。また `SessionManager.list` は既定の per-cwd ディレクトリが無ければ作る（`getDefaultSessionDir` の `mkdirSync`）ので、ボードを開くだけでそのディレクトリができることがある（チャットの resume と同じ）。

### `ask_user`: 受容した制約（2026-11-12）

`ask_user` ツールのフォーム（[ui-guide.md](ui-guide.md) の「`ask_user` のフォーム」）で、実装で手を入れていない点。

- フォームが待っている間もチャットの入力欄は使え、打った文は答えではなく steer として送られる。入力欄での案内などの軽減策は入れていない。利用者向けには [../manual/en/chat.md](../manual/en/chat.md) の「Questions from the agent」に書いた。
- フォームが届いたときに、タイムラインを tool call の位置へ寄せない。上へスクロールしていると見えない。

**撤去条件**: 未定。

### `<pi-studio-env>` の検知は、後続の拡張が足すブロックに届かない（受容。2026-11-10）

`local:env-preamble` がブロックを探すのは、自分の `before_agent_start` が受け取る `event.systemPrompt` だけである（`src/extensions/env-preamble.ts`）。登録表で後ろにある拡張（`local:rules-directory` の `.pi/rules/*.md`、taskflow、role-mode）が足すテキストは、この時点では prompt にないので見えない。そこに空の環境のブロック（`<pi-studio-env id="env"></pi-studio-env>`。`id` 無しの空タグも同じ）を置いても停止にならず、本文のあるブロックは既定本文と二重に届く。検知の対象は、pi が組み立てる prompt（context file、`SYSTEM.md`、`APPEND_SYSTEM.md`）に入るものに限られる。spec D2 の「置き場所は問わない」はこの範囲の意味である。スキルの SKILL.md はこの限界を Notes に書き、`check` は `AGENTS.override.md`・`AGENTS.md`・`CLAUDE.md` しか読まない。

**対処**: ブロックは global の `~/.pi/agent/AGENTS.md` に置く。利用者向けの説明は [../manual/en/env-preamble.md](../manual/en/env-preamble.md#a-pi-studio-env-block-in-a-rules-directory-file-has-no-effect-and-the-default-text-still-arrives) の「A `<pi-studio-env>` block in a Rules Directory file has no effect, and the default text still arrives」。

**撤去条件**: 未定。検知を最終形の prompt に対して行うには、登録表の末尾に近い位置で見る必要があり、既定本文を `local:system-prompt-editor` より後に置く制約（[architecture.md](architecture.md) の「環境プリアンブル（`local:env-preamble`）」）と両立する設計が要る。

### nested-agents-md: 受け入れた代償と、コマンドの解析に残る穴（受容。2026-11-15）

`pi.nestedAgentsMd.enabled`（既定オフ）を有効にした利用者だけに関わる。決定と理由は [design-notes.md](design-notes.md)、利用者向けの説明は [../manual/en/settings.md](../manual/en/settings.md) の設定の行。止めたときの対処は block の reason が書く。この拡張は guard ではないので、止め損ねた呼び出しの dir の `AGENTS.md` は未読のままになる。

受け入れた代償:

- 読み取りだけのコマンドを見分けない。`git -C pi log` だけでも、`pi/` の未読の `AGENTS.md` があれば 1 回止まる。
- worktree に結び付いた session では、コマンドの前の行で結び付け先 B に移るので、B に未読の `AGENTS.md` があれば、最初のコマンドは必ず 1 回止まる。
- session の途中で結び付けを変えると、前の read のパスを今の結び付けで解決し直す。読み直しを余分に求めたり、別の worktree の版を読んだものを読んだと数えたりすることがある。
- codemode の中で止めた記録は `nestedCalls` の `error` で 500 文字で切られる（[test-constraints.md](test-constraints.md)）ので、切れた後のパスはもう 1 回止まる。
- reason の 1 行目とパスの行の形は、止めた記録を session から読むのに使うので固定している。形を変えると、変える前の記録は数えられず、もう 1 回止まる。
- 判定のたびに session の projection を作る（entry の数に比例）。

コマンドの実行 dir の解析（`nested-agents-md-command.ts`）に残る穴。source の読みで、修正しない。見る dir が増える側（余分に 1 回止める）と、減る側（止めずに通す）のどちらもある。

- パイプラインの要素（`x | cd a`）と `&` の背景実行（`cd a &`）の中の `cd` は subshell として扱わず、後ろのコマンドへ持ち越す。実際の bash では持ち越されないので、見る dir が増える。
- 関数の定義の中の `cd`（`f() { cd a; }`）は、定義した時点の移動として持ち越す。呼ばれなくても、呼び出しより前でも数える。
- `pushd -n <dir>`（今の dir を変えずに stack だけを動かす）を、`<dir>` への移動として数える。
- `$( … )` の中の `case … in a) … esac` の `a)` の `)` を、置換の終わりと読む。残りの本文は外側のコマンドとして読む。
- 前置きの語のオプションの表に無い形では、そこでコマンド名が決まり、後ろの `git -C` を見落とす（`env` の `--ignore-environment`・`--null`・`--debug`・分かれた `--chdir DIR`・`-iC a` のような結合、`exec -cl` の結合、`timeout --verbose`・`timeout --`、`nice --adjustment=N`）。
- PowerShell の `Set-Location -StackName x` は `x` を行き先と読む（`-StackName` を見るのは `Push-Location`・`Pop-Location` だけ）。
- 文字どおりのパスでない行き先（`$VAR`・`~`・`$( … )`・`cd -`・引数なしの `cd`）は判定しない。今の dir を「不明」にし、不明の間は相対パスの行き先と `git -C` の相対パスを見ない（絶対パスの行き先で追跡が戻る）。
- ファイル引数（`python pi-studio/x.py`）、`pnpm --dir`・`npm --prefix`・`make -C` の dir は見ない。
- MSYS 形式のパスは `/c/…`・`/mnt/c/…`・`/cygdrive/c/…` だけを Windows のパスに直す。`/tmp` などドライブでない mount は、`<drive>:\tmp` のような Windows のパスとして解決し、実際の mount とは一致しない。PowerShell の `cd /c/x` が実際にどこへ移るかは未確認（UNVERIFIED）。

確かめていない点:

- claude-agent-sdk provider: 実の API での block の reason の到達、edit と powershell の block、1 つの応答で複数の呼び出しが止まるとき、設定と登録表を経由した読み込み。
- model が知らせや block の後に読んでから再実行する割合。`nested-agents-md.eval.ts` が測るが、実行していない。
- VS Code の設定画面の "Context Extensions" に `pi.nestedAgentsMd.enabled` が出ること。人が VSIX で目で確かめる。

`nested-agents-md.eval.ts` の試行は、pi の既定の tool（本物の bash を含む）を使い、workspace-sandbox などの guard なしに一時 dir を cwd として動く。試行の間、model のコマンドはマシンに届く（[test-constraints.md](test-constraints.md)）。対処はしない。

**撤去条件**: 未定。

### チャットのファイルリンク: assistant の本文にある Windows パスは `\` が消えて開けない

assistant の本文（markdown-block）では、marked がインライン code の外の `\` + ASCII 記号から `\` を消すので、`\.` や `\_` を含む Windows パス（`C:\Users\me\.claude\CLAUDE.md` など）は `detectPaths` の前に壊れている。壊れたパスは根の外を指すか存在しないので、クリックすると `outside` か `not-found` の通知になり、別のファイルは開かない（`locateFile` はドライブ名付きのパスを名前一致に回さない）。インライン code の中のパス、`/` 区切りのパス、user 本文（plain-text-block）、ツール出力は影響を受けない。ユーザ向けの記述は [../manual/en/chat.md](../manual/en/chat.md) の「File-path links」と [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: assistant 本文のインライン code の外にある、`\` を含む Windows パスが、リンクとして正しく開けるようになること。

### `<markdown-block>`: 行頭から始まる `$$`・`\[` は、離れた閉じの `$$`・`\]` まで 1 つの display 数式として読まれる（2026-11-20、未修正）

block 数式の tokenizer（mini-lit の `blockMathDollar` は `/^\$\$([^$]+?)\$\$/s`、`blockMathLatex` は `/^\\\[(.+?)\\\]/s`）は `s` flag を持つので、行頭の `$$`（`\[`）から次の `$$`（`\]`）までを、段落をまたいで、間の code も含めて 1 つの display 数式にする。`$$` の側は間に `$` が無い範囲まで。実測（happy-dom、patch 後）では、`$$ is the pid` の段落と、後の段落の `` `echo $$` `` が 1 つの display 数式になり、後ろの code は code として描かれない（`$$ is the pid\n\nlater `echo $$` again` が display 数式 1 個、code 0 個）。`\[` の側は tokenizer が同じ形で、実測は `$$` だけ。

本文の行頭に、閉じる意図の無い `$$` や `\[` を書く稀な形で、利用者に見えるが、[../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) には足していない。mini-lit への patch（[architecture.md](architecture.md) の「WebView バンドルの注意点」）は block 数式の `start` を行頭に限るだけで、この tokenizer は変えない。

**撤去条件**: block 数式の tokenizer が、段落をまたいで閉じを探さなくなること（mini-lit の修正、または patch の拡張）。

### 委譲参照: 接続先の記述と provider 登録の照合に残る点（2026-11-18、受容・未修正。項目ごとに証拠の水準を書く）

固定した `subagent` 呼び出しでは、子のモデルの接続先の記述と、承認した provider の登録を host と照合する（[child-sessions.md](child-sessions.md) の「公開委譲契約 v2 の Studio 配線」）。この照合が見ないもの、正当でも止めるものは次のとおり。経緯は [design-notes.md](design-notes.md)。

- 関数は本体のテキストだけを比べ、参照する外側の束縛（module の変数、import、helper の中身）は比べない。本体が同じ薄い wrapper は、中身の実装が違っても一致する（child-session-core の unit テストで、この一致を固定している）。
- config の中の class instance などの prototype の method、深さ 4 以上の関数、配列の中の関数は照合しない（`functionLeaves` の走査。`syncHostProviders` と共有）。`oauth` に class instance を渡す provider では、認証の関数の違いが見えない（source の読みと手元の実行）。
- pi-ai の api registry（`getApiProvider`）の差し替えは照合しない。process 全体の変更で、host と子の食い違いではない（source の読み）。
- virtual model の route 関数と、route 先の provider の登録は照合しない（source の読み）。
- 認証の解決結果の `baseUrl` は、認証の関数（`oauth` など）の照合を通じてだけ見る。built-in の provider の認証は host と子で同じコードという前提に立つ（source の読みからの推論）。
- nested の孫の接続先の記述は、親である子の registry と比べる（登録は root の host と比べる）。子の拡張による変更は登録の照合で見えるので、残るのは子と root の registry の refresh の時機の差だけ（推論）。
- 照合から、要求の準備が provider を取るまでの間に子の拡張が登録を変えると、その 1 回の要求は通りうる。payload の guard は provider が `onPayload` を呼ぶときだけ効く（source の読み）。
- 同じ package の別の版や、別の変換器で読んだ写しを host と子が使うと、正当でも `stale` で止まる。pi-studio で settings の `packages:` に同梱 package がある構成は、同梱の登録台帳（[extension-compat.md](extension-compat.md) の dedup の節）が host に autoload の写しの関数を入れないので止まらない。pi CLI で子の cwd が host と違い、claude-agent-sdk が別の module instance になる構成は、pi の loader を 2 つの instance で読んだ `streamSimple` の本体のテキストが一致するので止まらない見込み（UNVERIFIED: その構成の CLI では実行していない）。
- models.json の provider 単位の `headers` と `modelOverrides` の `headers` は Model に載らず、登録の照合の対象（拡張の config）でもない。host と子は同じ models.json を読むので、食い違うのは片方だけが refresh した間に限られる（推論）。
- cache warmer の要求は agent の stream の入口を通らない。最後の照合の後に子の拡張が登録を差し替えると、warmer の要求は照合なしで差し替えた stream に届く（subagent の integration テストで、この到達を固定している）。
- Provider オブジェクトの登録は同一のオブジェクトのときだけ一致する。同じ factory から作った同じ内容の別オブジェクトでも止まる（child-session-core の unit テスト）。
- 新しい child-session-core と、`checkChild` に登録の読み口を渡さない subagent を組み合わせると、固定起動はすべて "Child runtime does not have the approved model binding." で止まる（child-session-core の unit テスト）。
- 同梱の登録台帳は、関数を 1 つも持たない config の登録を、台帳にある id でも通す。autoload の写しがそのような登録をすると、その `models` や `baseUrl` が host に入りうる。claude-agent-sdk の登録は常に `streamSimple` を持つ（source の読み）。
- 同梱の登録台帳は、process で同梱の factory が一度も走っていない id を知らない。`pi.claudeAgentSdk.enabled` を off で起動して実行中に on にした後、services を作り直すまでの間は、autoload の写しの非同期の再登録が台帳と toggle の両方の gate を通りうる（推論。`/reload` で services を作り直す）。

**撤去条件**: 項目ごと。cache warmer は、warmer の要求も stream の入口と同じ照合を通る hook ができること。ほかは、照合の範囲を広げる設計の見直し（pi 側の登録元を返す API など）を決めること。

### tree の要約中断: SDK の `abortBranchSummary()` は session 単位で、古い操作への abort が新しい move に当たりうる（2026-12-19 に確認、受容。SDK 1.10.0 の source の読解で、runtime では未確認）

pi-studio だけの ID 照合（設計の選択肢2）で保てるのは UI 操作の意図までである。`navigateTree` の options に per-call の signal が無く（`@earendil-works/pi-coding-agent` 1.10.0 の `agent-session.ts` の `navigateTree` の options の型。source の読み）、`abortBranchSummary()` は session 現在の branch summary controller を abort する。SDK は `session_tree` handler の await の前に controller を解放するため、古い move が未完了でも新しい move が controller を取得できる（`navigateTree` の source の読み。`session_tree` の emit の直前に `_branchSummaryAbortController` を空にする）。よって古い操作への tagged abort が遅れて届くと、同じ session の新しい move の要約を止めうる。窓は狭く、UI 操作の意図は operationId 照合で守られている（経緯は [design-notes.md](design-notes.md) の「/tree の overlay をセッション（と開いた面）単位にし、操作を instance ID + operation ID で照合する」）。

**撤去条件**: SDK に per-call signal が入り、pi-studio がそれを渡すようになった時点。

## VSCode API・バンドル由来の制約

### import.meta の CJS バンドル問題: build 時のパッチに頼っている

rolldown は ESM → CJS のバンドルで `import.meta` を `{}` に置換する。pi-coding-agent の `loader.js` は `import.meta.resolve()` を呼ぶので、そのままでは `({}).resolve is not a function` で、外部 extension（自動 discovery と `settings.json` の `packages:` 経由）の読み込みが止まる。build 時のパッチで避けている。`rolldown.config.ts` の banner が fail-safe な `__import_meta_resolve` を定義し、`src/build/plugins.ts` の `shim-import-meta-resolve`（renderChunk）が `{}.resolve` をそれに書き換える。`pnpm build`（= F5 dev）だけで外部 extension が動く（`scripts/copy-vendor.cjs` は package の vendor copy だけで、パッチを持たない）。詳細は [architecture.md](architecture.md#ハマりどころ--pi-mono-loader-の-rolldown-cjs-bundle-interaction)。

残る制約: パッチは、bundle の中の pi-mono の loader の形に一致することに頼る。各パッチは fail-closed（patch site が見つからなければ throw して build を止める）なので、pi か rolldown を上げて形が変わると、build が止まり、パッチを直す必要がある。

**撤去条件**: rolldown が ESM 出力をサポートし VSCode が ESM Extension Host をサポートする、または pi-coding-agent 側で `import.meta.resolve()` が `require.resolve()` にフォールバックする時点。

### F5 の dev build（`pnpm build` だけ）では llm-wiki が読み込まれない

dev build では llm-wiki が登録されない。llm-wiki の factory の preload は `activate()` で無条件に走り、`dist/node_modules/@gigamori/pi-llm-wiki/dist/index.js` を読む（`src/extensions/index.ts` の `preloadLlmWikiFactory`）。この copy が無いと preload は失敗して警告 toast「failed to load extension module」を出す（source の読み。dev build の実機では未確認）。この copy を作るのは `scripts/copy-vendor.cjs` で、`pnpm build` と `pnpm dev` は走らせない。`quickjs-wasi`・`@anthropic-ai/claude-agent-sdk`・`typebox`・`@sinclair/typebox` は `pnpm build`（`scripts/copy-assets.cjs`）が `dist/node_modules/` へ入れるので、codemode の script と claude-agent-sdk の provider は dev build で動く。ただし `typebox`（v1）は llm-wiki の依存なので、llm-wiki の copy が無い dev build では使われない。

回避策: `pnpm build` の後に `node scripts/copy-vendor.cjs` を 1 回実行する。`pnpm build` は `dist/` ごと消すので、build し直すたびに必要になる。`pnpm dev`（watch）は `dist/` を消さないので、最初の 1 回でよい。copy-vendor は llm-wiki の package の copy と、装着後の配置での smoke import（Node の `registerHooks()` が要る）を行うので、`build` に入れると F5 の前提（llm-wiki の `dist/` が build 済みであること、Node の version）が変わる。入れるかは決めていない。

**撤去条件**: dev build が `dist/node_modules/@gigamori/pi-llm-wiki/` を作るようになる（build の手順に llm-wiki の copy を組み込む、または dev 時に preload が別の場所から読む）。

## 既知の制約

### worktree の結び付け: 子の注記のメモは `toolCallId` だけを鍵にし、別の親の子と共有される（2026-11-12、未修正）

`local:worktree-binding` は、振り替えた呼び出しの注記を `tool_result` まで拡張の instance のメモに持ち、鍵は `toolCallId` だけである。子の拡張の instance は services のキャッシュで別の親の子にも使い回されるので、並行する 2 つの子が同じ id を使うと注記が入れ替わりうる。実際の provider の id は呼び出しごとに一意なので起きにくいが、決まった id を使う faux の provider では起きうる。撤去の条件: メモを子の `sessionManager` ごとに分ける。

### worktree の結び付け: session 自身の repo に結び付けると、skill-fork の SKILL.md の read の横取りが外れる（2026-11-12、受容。source の読みで、実行していない）

pi-extensions の skill-fork は、登録した SKILL.md の path への read を `tool_result` で横取りする。workspace folder 自身の repo の作業ツリーに結び付けると、その read の path は結び付け先の同じ位置に振り替わり、登録した path に当たらない。pi-extensions は変えない。

### checkpoint を worktree ごとに扱うときに残る点（2026-11-12、受容・未修正。source の読みで、実行していない）

- `repoRoot` の dir はあるが、もう作業ツリーの根ではない記録（`.git` を消した、など）は、menu の「この作業ツリー」にも **Worktree gone** 群にも出ない（消えた群の判定は dir が無いことだけを見る）。検査でも残る（`refGit` は共通 dir があればそれを使い、無ければ `"unknown"`）。その `repoRoot` で新しい記録を作らない限り、上限でも消えない。件数の印に出るかは未確認
- `loadCheckpoints` の `gitCommonDir` の補いは `isCheckpointEnabled()` を見ない。`pi.gitCheckpoint.enabled` が off でも、`gitCommonDir` の無い古い記録の `repoRoot` 1 つにつき、instance の間に最大 2 回 git（`rev-parse --show-toplevel`、作業ツリーならさらに `--git-common-dir`）が走る
- `gitCommonDir` の無い古い記録は、作業ツリーが消えると ref の場所を特定できない（`refGit` が `"unknown"`）。その記録を削除しても（個別の Delete、session の GC、上限）git を起こさず、記録だけが消えて ref は repo に残る
- 記録の `gitCommonDir` が一時的に見えない（外付け drive が外れている、など）と、検査はその記録を「共通 dir ごと消えた」と判断して落とす。見えないものに書き足さない仕様どおりで、落ちるのは記録だけで ref は repo に残る（記録の無い ref は消さない）

### worktree の結び付け: palette・status bar の表示と、結び付けを見ない経路に残る点（2026-11-13、受容・未修正。source の読みで、実行していない）

どれも結び付けの動作（pi の cwd、書き込み、検証）は変えず、表示や周辺の経路に残る点である。

- palette の候補の label が `../..` の形になる: `Pi: Bind Chat to Worktree…` の候補の label は `nodeRelative(cwd, candidate.root)`（`bindChatToWorktree`、`src/chat-panel-provider.ts`）で、候補の `root` は realpath、`cwd`（窓の root）は realpath にしていない。窓の root が junction や `subst` のドライブ越しの path だと、相対 path が `../..` の形になる。見た目だけで、`detail` は絶対 path、選んだ後の検証は `resolveBindTarget` が行う。窓の root と同じ path になる候補は basename で出る。junction・`subst` の窓では実行しておらず、実機で確かめた窓の root は junction ではない
- `tabs` を受けた直後の status bar が前の session の値を使う: `applyWorktreeBindings`（`src/webview/webview-entry.ts`）は、最後に描いた snapshot の session id（`statusBarSessionId`）で `bindings` を引く。表示中の session が替わった直後に `tabs` が snapshot より先に届くと、`#sdk-worktree` は前の session の結び付けを一度描く。その値は前の session については正しい。次の snapshot の `refreshStatusBar` が session id と一緒に描き直すので収束する（snapshot が `tabs` の後に送られる順は推論で、確かめていない）。実機での確認は prompt の終わりを待って読むので、この一時の表示は観測していない
- editor の面が最後に使った面のときの palette の対象は未確認: palette は `resolveCommandSession()` で対象の session を決める。テストの harness には面が無く、active tab に落ちる経路だけを見ている。実機の確認も sidebar だけを見る。editor の面を最後に使った後に palette を呼んだとき、対象がその面の session になるかは確かめていない
- session info の `CWD:` は結び付け先を出さない: `CWD:` の行（`src/chat-panel-provider.ts`、`resolveWorkspaceCwd(this.sessionCwd)`）は pi の cwd、つまり窓の root を出す。結び付けた session でも結び付け先の行は無い
- `@` の補完が入れる相対 path は窓の root 基準: `@` の補完は `vscode.workspace.workspaceFolders` の先頭の folder からの相対 path（`@` なし）を入力欄に入れる（`src/chat-panel-provider.ts` のファイル一覧の組み立て）。結び付けた session でも基準は変わらない。同じ相対 path が結び付け先の同じ位置を指すかは、pi が path を開く cwd を読んでいないので確かめていない
- 他の機械の binding を持つ import した session: `/import` で取り込んだ session の file が、他の機械の path を指す binding の entry を持つと、表示は止まった結び付け（`wt: <name> (not found)`）になる（推論。実行していない）。取り込むときに binding の entry を落とすかは決めていない

### worktree の結び付け: エージェントの経路 `bind_worktree` に残る点（2026-11-13、受容・未修正。項目ごとに証拠の水準を書く）

- 同じ結び付け先の照会は、この窓の registry だけを見る（source で確認。複数の窓は実行していない）: `listBoundTo`（`src/extensions/worktree-binding-registry.ts`）は ChatCore ごとの registry の登録だけを見る。別の VS Code の窓、別プロセスの Web ホスト、pi の CLI の session が同じ worktree に結び付いていても、`bind_worktree` の確認の理由（`shared-target`）にはならない。利用者向けの説明は manual の [sessions.md](../manual/ja/sessions.md) にある
- 人の経路（`/worktree`、palette）は、同じ結び付け先の他の session を照会しない（source で確認）: `listBoundTo` を呼ぶのは `bind_worktree` の 1 か所だけ。人の経路の確認は、結び付け先が session 自身の repo の作業ツリーのときだけで、主 checkout や離れる側の未 commit の変更の件数は確認の理由にしない
- Web ホストのページへの `session_bindings` の配送は source の読みだけで、実行していない: pi-studio-web-host の `scripts/smoke.cjs` には、`session_bindings`（と、同じ形の `session_statuses`）を観測する check が無い。Open in Browser のページへの配送は `chat-panel-provider-session-status.test.ts` が見る。撤去の条件: web-host の smoke にこの check を足して通すこと
- 共通 git dir が `.git` という名前でない repo（submodule など）で外すか付け替えると、離れた後の場所が `no main checkout` と出る（source で確認）: `mainCheckoutOf` は共通 git dir が `<root>/.git` の形のときだけ主 checkout を返し、`isMainCheckout` は作業ツリーが 1 つだけの repo（submodule の checkout）も主 checkout に数える。確認の条件には効かない
- 主 checkout の中に置いた linked worktree の dir は、主 checkout の件数に未追跡の 1 件として入る見込み（未確認。source からの推論で、実行していない）
- 止まった結び付けのユーザへの通知（`stoppedNotice`）は、子 session でも `/worktree` で直すよう案内する。子は結び付けを変えられない（source で確認）。文もモデルへの指示の形（"Ask the user to …"、"Tell the user."）のまま
- 面の無いタブで確認が要ると、答え・abort・タブを閉じるまで tool が待つ（source の読み）。確認の結果 `false` は、「断った」「閉じた」「面が無い」を区別しない
- codemode の入れ子から `bind_worktree` を呼んだときの止め方は、「すべてを止める」印に倒れる見込み（`laterCalls.scope` が `all`。未確認。実行していない）
- `bind_worktree` の `path` の schema（`string | null`）を、claude-agent-sdk と zai 以外の provider の変換がどう扱うかは確かめていない（未確認）。どの provider でも、handler が文字列の `"null"` と `"none"` を外す値として読む（source で確認）ので、JSON の `null` を含め、どれが届いても外れる

### worktree の結び付け: 起動の指示を防ぐ行に残る点（2026-11-17、受容・未修正。項目ごとに証拠の水準を書く）

`bind_worktree` の説明の文と、成功した `git worktree add` の結果に足す行（`isWorktreeAddCommand`、`worktreeAddLine`。`src/extensions/worktree-binding-guard.ts`、`worktree-binding.ts`）の限界である。どれも、行が出ないか余分に出るだけで、呼び出しの結果は変わらない。

- 判定が拾わない形（単体テストで陰性を確かめた）: 変数に入れた git（`$GIT worktree add p`）、alias、`sh -c '…'` と `eval` の引数、スクリプトや `node -e` など別の process が実行する git
- 判定が拾わない形（`isWorktreeAddCommand` を直接呼んで確かめた。テストには入っていない）: 引用符つきの git の path や option の値に区切り文字があるもの（`git -C "C:/Program Files (x86)/repo" worktree add p`、`git -C "D:/a&b" worktree add p`、`git -C "a;b" worktree add p`）、PowerShell の代入（`$r = git worktree add p`）、`sudo`・`nohup`・`timeout 60` を前に置いたもの。前者は引用符の中でも区切ってから語を読むため、後者は読み飛ばす語の一覧が閉じているため。Windows では `C:/Program Files (x86)` が現実的な形。直し方の候補は、引用符を扱う 2 周目を足すことと、読み飛ばす語を増やすことで、どちらも未適用
- 引用符の中に区切り文字と `git worktree add` があると陽性になり、行が 1 つ余分に出る（`echo "a; git worktree add p"` で陽性を確かめた）
- この行が見えない場面: 既存の worktree の使い回し、worktree を作らずに書かれる起動の指示。結び付いた session では、system prompt の `[worktree]` の行が、起動の命令の先頭に `wt:<root>` を書くよう伝える（`renderBindingLine`。この経路に残る点は次の節）。結び付いていない session（worktree を `cd` だけで使う session を含む）には、この文も伝わらない
- 後ろの部分が失敗した複合コマンドでは、worktree が作られていても結果が `isError` になるので、行は出ない（source の読みで、実行していない）
- cwd の外に作った worktree でも行は出る。コマンドは `cd` で実行できるが、`bind_worktree` はそこへの結び付けを断るので、そこでの編集と subagent には行が挙げる手段が無い（source の読み）
- 入れ子の呼び出し（codemode の `ctx.executeTool("bash", …)`）にも行が付く。呼び出した script は、行を最初の content ブロックとして受け取る（source の読みで、テストしていない）
- モデルが説明の文と行に従うかは計測していない。行の UI での見え方も見ていない

### worktree の結び付け: `wt:` の行と確認の列挙に残る点（2026-11-17、受容・未修正。項目ごとに証拠の水準を書く）

message の先頭行の `wt:<path>`（main の `input` handler、`src/extensions/worktree-binding.ts`）と、`bind_worktree` の確認が他の session を列挙する文（`describeOtherSessions`、`worktree-binding-core.ts`）の限界である。

- `wt:` の行の次の行に置いた拡張のコマンドは実行されず、モデルへの本文になる（pi のソースで確認し、実 VSIX で `/worktree none` が本文としてモデルに届くことを観測した）: pi は拡張のコマンドを、元の本文が `/` で始まるときだけ、`input` の handler より前に dispatch する（`core/agent-session.ts` の `prompt`）。`wt:` で始まる本文はコマンドとして扱われず、行を外した後の本文も dispatch されない。skill と prompt template は `input` の後に展開され、`pj:` は taskflow の `input` が worktree-binding の後に読むので、どちらも効く。利用者向けの説明は manual の [sessions.md](../manual/ja/sessions.md) にある
- UI の無い session で own-repo の確認が要る `wt:` は、結び付けずに行だけを外す見込み（source の読みで、実行していない）: pi の UI の無い `confirm` が `false` を返すこと（`core/extensions/runner.ts`）と handler の読みによる
- 確認の列挙で、タブを持たない main session（editor の面だけが表示する session、待機中の session）は `session <id の先頭 8 文字>` と出る（source の読み）: ChatCore の `label` はタブ名だけを返す
- btw の写しと、ファイルを持たない親の子は、確認の列挙で `… whose parent is not recorded` と出る（source の読み）: lineage を読まないので登録に meta が無く、実行時に親を知る別の手段も持たない
- 応答中の `wt:` の延期と、確認の列挙に出る子 session は、実 VSIX では見ていない（単体・結合テストだけ）。実 VSIX（隔離した VSCodium、偽 provider）で見たのは、`/handoff` の後の最初の prompt の `[worktree]` の行、`wt:` 付きの最初の message での system prompt と振り替え、確認の列挙の文面で、列挙の画素の見え方は判定していない
- モデルが `[worktree]` の行の `wt:` の文に従うか、書き手が書いた `wt:` の行を利用者がそのまま送るかは計測していない

### checkpoint の restore の確認と、HEAD の tree が空の repo の拒否に残る点（2026-11-15、受容・未修正。項目ごとに証拠の水準を書く）

- 確認を待つ間の書き込み（統合テストで確認）: 確認の一覧に出ない。通常の restore では pre-restore snapshot と数に入る。Undo restore と「Restore without backup」では、バックアップに入らずに消え、数には入る。pre-restore snapshot の後から `clean -fd` までの間の書き込みは、どの経路でもバックアップにも数にも入らない（source の読み）
- pre-restore snapshot は auto の上限（`pi.gitCheckpoint.autoLimit`、worktree ごと）で数える（source の読みで、実行していない）: 上限ちょうどの worktree で restore すると、一番古い auto の記録が消え、それが restore の target なら、変わるパスは数えられず、`clean -fd` の後で `checkout` が失敗する。追跡されていないファイルは消え、追跡ファイルは戻らない。pre-restore snapshot は残り、Undo restore で戻せる。`autoLimit: 0` では pre-restore snapshot が作った直後に消え、Undo restore が出ず、確認の文 `You can undo it with "Undo restore" in this chat's checkpoint menu.` は当たらない。pre-restore の記録の Delete（auto なので確認なし）でも Undo restore は消える。直すには gc の対象から pre-restore か target を外す判断が要る
- 作業ツリーの中の別の repo（HEAD の tree が空でない repo の中）は restore で戻らず、確認の一覧にも数にも出ない（統合テストで確認）。確認の文 `This returns the whole working tree.` は、中の repo に触れないことを言わない。利用者向けの説明は manual の [checkpoint.md](../manual/ja/checkpoint.md) にある
- `refusalForRepoShape` が当たらない形（source で確認）: 外の repo が追跡ファイルを 1 つでも持つと当たらない。commit の無い中の repo、bare repo、`.gitmodules` のある submodule、file symlink では確かめていない（未確認）。git の準備（`ensureGitRepo`）はフォルダが別の repo を含むかを見ずに `git init` と空の commit を作るので、別の repo を含むフォルダでは、できた repo が判定に当たり、その後の checkpoint は作られない
- 大きな作業ツリー（一時 fixture で観測、最終確認 2026-11-14）: snapshot の `add -A` は 10 s の timeout で止まり、約 2 万ファイル以上では作れなかった。約 4,900 ファイルで再試行が要った。止められた `add` は `os.tmpdir()` に `pi-checkpoint-index-<pid>-<ts>.lock` を残し、続く `write-tree` が失敗した。restore の前の取り込み（`captureWorkTreeTree`）も同じ一時 index の取り込みを使うので、同じ大きさでは確認が一覧の代わりに `pi-studio could not list the paths this restore changes.` を出し、続く pre-restore snapshot も失敗して「Restore without backup」の確認になる見込み（推論。実行していない）。restore 1 回で `add -A` を 2 回流す（取り込みと pre-restore snapshot）
- 追跡されていない junction（一時 fixture で観測、最終確認 2026-11-14、この機械の Git for Windows）: `add -A` は junction を辿り、先のファイルを外の repo のファイルとして記録する。restore は junction を実体の dir に置き換える（先の dir は消えない）。中身が同じなら確認の一覧にも数にも出ない
- 中の repo への偽の警告（一時 fixture で観測、最終確認 2026-11-14）: HEAD の tree が空の repo に中の repo があると、snapshot のたびに `Checkpoint: skipped 2 path(s) git cannot store (inner/, inner2/). Checkpoint created without them.` が出た。status の `?? inner/` を `checkpoint-capture-guard.ts` が git の持てないパスに分類するため。HEAD の tree が空でない repo の中の repo でも同じ経路を通る（統合テストで通ったが、警告の中身は assert していない）
- 「Other chats in this window working here」は `host.sessionRegistry` の、origin 以外で stopped でなく、作業場所の repo が同じ session を数える（source で確認）。registry に入るのがタブの session だけで、subagent などの子 session が入らないことは source の読みだけ（未確認）

### checkpoint: 文字列の `execSync`（cmd.exe 経由）で起動する git が 4 箇所残り、UNC パスの作業 dir では失敗する（受容・未修正。最終確認 2026-12-27。起動の結果は実際に実行して観測、利用者への影響は source の読み）

- 対象の 4 箇所は `CheckpointManager.updateGitBranch` の `git rev-parse --abbrev-ref HEAD` と `git symbolic-ref --short HEAD`、`ensureGitRepo` の `git init` と `git commit --allow-empty -m "init"`。どれも文字列の `execSync` で、Windows では cmd.exe を経て git を起動する。
- cmd.exe は UNC パス（`\\host\share\…`）を cwd にできず、cwd を Windows ディレクトリ（`C:\Windows`）に替えて実行する（観測: UNC の cwd で `execSync("git rev-parse --git-dir")` は exit 128 の「not a git repository」で失敗し、同じ cwd の `cd` は `C:\Windows` を返した。同じ cwd で `execFileSync("git", ["rev-parse", "--git-dir"])` は `.git` を返す。一時 fixture、git 2.50.1.windows.1）。この 4 箇所は、UNC の作業 dir ではなく `C:\Windows` で git を動かす。
- 影響（source の読みで、実行していない）: `updateGitBranch` は、`C:\Windows` が repo の中でない限りブランチ名を空にする（呼ぶのは `ChatCore` の 1 箇所と `ChatPanelProvider` の 2 箇所、`ensureGitRepo` の setup の後）。UNC 上の git の未設定の dir で「Run git init」や「Create initial commit」に答えると、`C:\Windows` に書けない限り `git init failed` / `git commit failed` の警告が出て checkpoint を取れない。`C:\Windows` に書ける機械で `git init` と空の commit がそこに作られるかは確かめていない。UNC 上の repo の checkpoint と restore の本体は、この 4 箇所を通らない。UNC の作業 dir を使う利用者がいるかは確かめていない。
- 直すなら「`execFileSync("git", […])` にする」。`git init` と最初の commit は通知に `e.message` を出すので、文の形を見てから。

### 子セッションの model の QuickPick が、リモートのウィンドウでも machine スコープのキーを Global に書く（2026-10-31、未確認・未修正）

設定パネルは、リモートのウィンドウ（`vscode.env.remoteName` がある）では machine スコープの行を読み取り専用にする（`vscodeEditBlock`）。リモートのウィンドウで Global に書いたときの挙動を確かめていないためである。一方、`AuthModelController.selectChildSessionModel`（`src/auth-model-controller.ts`）は、machine スコープの `pi.childSession.model.*`（provider・model・thinking の 3 キー）を、リモートのウィンドウかどうかを見ずに `ConfigurationTarget.Global` へ書く。

**撤去条件**: リモートのウィンドウで machine スコープのキーを Global に書いたときの挙動を VSCodium で確かめた時点。問題が無ければ設定パネルの制限を外す判断の材料にし、問題があれば QuickPick 側にも同じ確認を入れる。

### `taskflow.sweepMax` の読み手が値を検査しない（2026-10-31、未修正）

`taskflowEnv()`（`src/extensions/index.ts`）は `pi.taskflow.sweepMax` を検査せずに `TASKFLOW_SWEEP_MAX` へ渡す。manifest は `minimum: 0` を持ち、設定パネルは負の値を拒否するが、settings.json を直接書き換えて負の値を入れると、taskflow の掃除の上限が効かなくなる（Python の負のスライスになる。観測によるもので、再確認していない）。消える対象は manifest の説明どおり 7 日より古い孤立した state file に限られる。VS Code の設定画面が負の値を止めるかは未確認。

**撤去条件**: `taskflowEnv()` で 0 以上の整数に丸めた時点。

### webview は window `message` の送り元を確かめない（2026-11-02、未修正）

`main()`（`src/webview/webview-entry.ts`）の step 10 の listener は、`ev.source` も `ev.origin` も見ずに、届いた message をすべて `processMessage` に渡す。ページの中の子の iframe（スクリプトを動かせる sandbox iframe など）が `window.parent.postMessage` で host の message の形（`confirm` など）を送ると、host の message と同じに処理される。重さは低（硬化）。

送り元を `null`・`window`・`window.parent` に絞る guard は、VS Code の webview では host の message をすべて捨てて chat panel を壊す（経緯は [design-notes.md](design-notes.md) の「webview は window `message` の送り元を見ない — 送り元 guard の撤去」）。外側の webview の frame が内側の frame の `window.parent` などを上書きするため、通すものを列挙する形は作れない（[test-constraints.md](test-constraints.md) の「A message the host posts to a webview reaches the page from a window the page cannot name」）。作り直すなら拒むものを列挙する形になる。候補は、このページの子孫の frame の window を拒む形と、`ev.origin` が `"null"`（`allow-same-origin` の無い sandbox iframe）のものを拒む形で、どちらも未設計。

**撤去条件**: 送り元の検証を入れ、実際の VS Code の webview と Open in Browser のページで host の message が届くことを確かめた時点。

### chat を開いていない窓では、選択範囲とファイルの参照の追加が入力欄に何も入れないことがある（2026-11-10、未確認・未修正）

Pi の chat を一度も開いていない窓で、`Pi: Send Selection`、`Pi: Add File`、`Pi: Add Current File`（エディタとエクスプローラーのメニューを含む）を使うと、入力欄に何も入らないことがある。ソースからの推論で、窓では実行も観測もしていない。

経路（ソースで確認）: `ChatPanelProvider` の `sendSelection`、`addFile`、`addCurrentFile`、`addFileFromUri`（`src/chat-panel-provider.ts`）は、origin なしの `insertTextToInput` を先に呼び、その後に `focusChat()` で chat を開く。origin なしの `insertTextToInput`（`src/core/chat-core.ts`）は `inject_text` を `{ to: "activeSurface" }` へ送り、面が 1 つも無いと宛先が空になって何も届かず、warn も保留も無い。

ボードの 2 経路（`runProgress`、`startTask` の Pi 側）は、sidebar の `init` 完了を待ってから入れるので、この形にならない（[design-notes.md](design-notes.md) の「chat を開いていない窓のボードの Pi 操作: sidebar の `init` 完了を待ってから新しいセッションに入れる」）。

パレットの `pi.roleMode.pickRole`（`src/extension.ts` が origin なしで `ChatCore.pickRole` を呼ぶ。`src/core/chat-core.ts`）は、同じ形で挿入するがこの項目に入れない。直前の `inputViaWebView` が、面が 0 個のとき `null` を返すので、挿入に届かない（ソースの読解）。ツールバーの Role ボタンは押した面を origin として渡すので、この形にならない。

同じ形の候補として `manageTools`（`src/tools-yaml-controller.ts`、コマンド `pi-studio.manageTools`）がある。`pi-studio.open` を await した後、origin なしで `pushToolList()` を呼び、`tool_list` を `{ to: "activeSurface" }` へ送る。`pi-studio.open` の実体の `openChat()` は `pi-studio.chatPanel.focus` を `void` で実行して準備完了を待たない。コマンドが返った時点で webview の面が登録済みかは確認していない。面が無いまま送ると、ツール一覧が届かない可能性がある。ただし送るのは入力欄の文字列ではなく、ツール一覧である。この項目も推論で、窓では実行も観測もしていない。

ユーザ向けの記述は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) 対に置いた。

**撤去条件**: 上の 4 つの呼び出し元が、面の準備を待つか面が無いことを知らせる形になり、chat を開いていない窓で確かめた時点。`manageTools` は、実行して再現してから、同じ扱いにするか判断する。

### VS Code から始めた処理の通知は、ブラウザのページに届かない（2026-11-13）

`platform().ui.notify` は、処理を始めた面（`currentOrigin()`）で届け先を決める。ブラウザのページから始めたコマンドの通知は、そのページの notice に出る（`src/chat-panel-provider-browser.test.ts` の「the notifications and questions of work that a page started」）。それ以外は VS Code の通知に出るので、ブラウザのページだけを見ている人には届かない。背景セッションの質問を保留したときの `notifyHeldQuestion` も同じ規則に従う。

- 背景セッションの質問待ちは、別のセッションを表示しているページでは、チャット領域の上端の 1 行で分かる（[ui-guide.md](ui-guide.md) の「質問待ちの 1 行」）。スタートページの一覧の印（`browserStartList`、`StartRow.status`。一覧を作った時点の状態）でも分かる。
- そのほかの知らせ（完了、失敗、拡張の `ctx.ui.notify` など）は、VS Code から始めた処理のものをページで知る手段が無い。

**撤去条件**: なし。通知の届け先の規則を変えない限り続く。

### 状態ドットの赤と灰はメモリにしか持たず、読み込まれていないセッションには付かない（2026-11-12）

状態ドット（[ui-guide.md](ui-guide.md) の「セッションの状態ドット」）の入力のうち、`erroredSessions` と `resumeScheduledSessions` はホストのメモリにだけある。ソースとテストで確認した範囲で、実機の確認は含まない。

- window を再読み込みすると赤が消える。エラーで終わったセッションにも、読み込み直したあとは印が付かない。
- 再読み込みや再起動のあとに、期限切れの待機を復元したセッションには、灰も赤も付かない。拡張は期限切れを「予定なし」と知らせ、エラーの記録は読み直さない。
- 赤は「見たか」を追わない。見たうえで放っておいたセッションにも、次の実行かタブを閉じるまで残る。
- 印を出すのは、この window で読み込まれているセッションだけである。まだ読み込まれていないサイドバーのタブは、待機も動いていないので、印が付かない。
- スタートページの印は開いた時点のもので、自動では更新しない。

未確認（ソースを読んだだけで、実行していない）:

- `agent_settled` が `agent_start` なしで届くと、前の実行の `lastStopReason` を使う。pi がその順で出すかは未確認。
- `dropSessionState` のあとに拡張から待機の通知が届くと、その id が `resumeScheduledSessions` に戻る。teardown は実行を止めてから drop するので、拡張の取り消しの通知が先に届くと推論している。

**直すなら**: セッションを読み込んだときに、最後の assistant の `stopReason` から赤を作る。再読み込みで赤が消える問題と、期限切れの待機を復元したセッションに印が付かない問題を一緒に解ける。

### タブ列: 名前の入力欄を開いたまま別のタブを押すと、そのクリックが失われる（2026-11-13 確認、未修正）

タブ列で名前の入力欄を開き、名前を変えてから別のタブを押すと、名前は 1 件保存されるが、押したタブには切り替わらない。押している間にタブ列が 1 回作り直され、mouseup は別の要素（`.tab-close`）に落ち、押したタブの `click` は 0 件だった（押す時間 0 ms と 120 ms で各 4 試行、8 of 8）。3 秒後も押したタブは非アクティブのままだった。mouseup が `.tab-close` に落ちたとき、そのタブが閉じたかは記録していない。

- 押している間にタブ列が作り直される原因が host の `tabs` の push であることは、ソースからの推論で、確かめていない。
- もう一度押せば効くかは測っていない。入力欄は確定で閉じているので、次の押下では確定も描き直しも起きない、という推論。
- 測ったのは押す時間 0 ms と 120 ms だけで、人の押下時間は測っていない。
- タブ行のドロップダウンの一覧の行も、同じ仕組みで click を失いうる（ソースの読みで、実機では確かめていない）。一覧が開いている間は、`renderTabs`・`handleStatuses`・`handleBindings` のたびに `TabPicker` が行を全部作り直し（`renderRows` の `replaceChildren`）、click の listener は行の要素に付いている。押している間に `tabs` や `session_statuses` が届くと、押した行は DOM から外れて click が走らず、切り替わらないまま一覧が開いて残る。

ユーザ向けの記述は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) 対に置いた。

**撤去条件**: 押している間にタブ列が作り直されても、押したタブに `click` が届くようになった時点（ドロップダウンの一覧の行も同じ）。

### タブ行: まだ読み込んでいないタブへ続けて切り替えると、最後に選んだタブにならないことがある（2026-11-17、未修正。ソースの読みで、実機では確かめていない）

まだ読み込んでいないタブへの切替を続けて送ると、読み込みの終わった順で表示中のタブが決まり、最後に送ったタブにならないことがある。`SessionTabRegistry.handleTabSwitch`（`src/session-tab-registry.ts`）の重複止め（`_switchInFlight`）はタブごとで、別のタブへの切替は並行して読み込む。`loadSessionForTabSwitch` は、読み込みの後にタブが閉じられていないことだけを確かめて `setActiveTab` を呼び、その間に別のタブへの切替が送られたかを見ない。タブの click でも、タブ行のドロップダウン（キーで続けて切り替えられる）でも同じ経路を通る。

**撤去条件**: 読み込みの後の `setActiveTab` が、最後に送られた切替先にだけ効くようになった時点。

### タブ行: 表示中のタブへの寄せは、隠れている webview で rAF が止まることに頼る（2026-11-17 確認、受容）

タブ行は、表示中のタブが変わると次の描画フレーム（`requestAnimationFrame`）でそのタブを見える位置へ寄せる（[ui-guide.md](ui-guide.md) の「タブストリップ」）。隠れている sidebar の webview は `tabs` を処理し、その間の layout の幅は sidebar の幅に依らず 300 px だった（VSCodium 1.140.06880、workbench の幅 1440 px、sidebar 220・450 px と既定の幅（300 px と推定。その回は sidebar の幅を記録していない）、primary side bar を閉じる隠れ方と Explorer に切り替える隠れ方）。隠れている間に予約した rAF の callback は隠れている間は走らず、走った時の `#tab-strip` の幅は開き直した後の値だった（開き直しで走ったというのは、開き直しの時刻を記録していないので推論）。寄せはこれに頼っている。

- 測ったのは VSCodium 1.140.06880 だけで、Electron 版の VS Code、secondary side bar や panel に移した view、隠れている間の sidebar の幅の変更は測っていない。
- 隠れている間に rAF が走る環境では、隠れている間の幅で寄せるので、開き直した時の幅がそれより狭いと、表示中のタブがはみ出すことがある（推論）。

**撤去条件**: 寄せが、隠れている間の rAF の挙動に依らなくなった時点。

### タブ行: 検索欄を開いたまま error banner が出ると、検索欄がタブ行に重なる（2026-11-17、受容。ソースの読みで、実機では確かめていない）

sidebar では、検索欄（`.pi-search-box`）を `MessageSearchController.open()` の時点のタブ行の下端の 4 px 下に置く（[ui-guide.md](ui-guide.md) の「検索（`message-search.ts`）」）。位置を決めるのは開く時だけなので、開いている間に error banner が `#app` の先頭に入ってタブ行が下がると、検索欄はタブ行に重なり、右端のドロップダウンのトリガーを覆う。`Ctrl+F` を押し直すか、検索欄を開き直すと直る。

**撤去条件**: 検索欄が開いている間もタブ行の位置に付いて動くようになった時点。

### powershell 用ガード述語の E2E カバレッジ欠如（unit test はある）

`isPowerShellRecursiveRemove`・`powershellDangerousPatterns`（`src/extensions/permission-gate.ts`）、`DESTRUCTIVE_POWERSHELL_PATTERNS` を経由する `isMutatingTool` の powershell 分岐（`src/checkpoint-manager.ts`）、`workspace-sandbox.ts` の tool 名 → dialect 分岐、`reviewShellCommand` の「powershell ＋ mount info を warn して無視する」分岐には unit test がある（`permission-gate.test.ts` / `checkpoint-manager.test.ts` / `workspace-sandbox.test.ts` / `shell-review.test.ts`）。`specs/powershell-tool-guard-coverage.md` の spec §6.2 が要求する E2E（`tools:` 未宣言の子セッションで powershell を active にし、負のコントロール付きで block を観測）は無い — I-2（子セッションの powershell が shellReview か permission-gate のいずれかで必ず判定される）の自動検証はこの分だけ未達である。

**撤去条件**: spec §6.2 の E2E が入った時点。

### Session Dashboard 要約: 同一分岐の再要約で branch_summary が重複する

Session Dashboard／in-panel tree の「S」ブランチ要約は、対象分岐に `branchWithSummary`（pi-mono `session-manager.ts`）で branch_summary エントリを**無条件 append** する。同 SDK メソッドは「既に要約済みならスキップ／置換」の dedup を持たないため、同じ分岐を複数回要約すると同一内容の branch_summary が複数積まれる（例: dashboard 要約 → 対象タブで in-panel 要約、で2件）。pi-mono 側の仕様につき pi-studio 側では抑止していない。

**回避策**: 同一分岐の再要約を避ける。dedup が必要なら pi-mono の `branchWithSummary` 変更（upstream 依頼）が要る。

### Session Dashboard: 削除済みセッションは要約 UI に到達しない

ダッシュボードでセッション行を展開する `expandSessionTree`（`session-dashboard-controller.ts`）は、`SessionManager.open` で tree を作って送る。存在しない path でも `open` は throw せず、空のセッションを返す（pi の `session-manager.ts` の `_setSessionFile` の、ファイルが無い分岐。pi 1.10.0 の source の読み）。そのため、既に削除された .jsonl のセッションの行には空の tree（根が 0 件）が届き、「S」ボタン自体が出ず、要約を発火できない。`expandSessionTree` の catch に入るのは、`open` や `getTree` が実際に throw したとき（セッションとして読めないファイルなど）で、`console.warn` に残すだけで、空の tree は送らない。`dashboardSummarize` 内の `SessionManager.open` の try/catch も、同じ範囲の throw を warning にして、unhandled rejection を防ぐ。「展開成功 → その後ファイル削除 → S クリック」の競合窓では `open` が throw しないので、この catch には届かない（次の次の項「消えたセッションの行に対する、Resume 以外の操作は存在を確かめない」）。

### Session Dashboard の削除は、開いているセッションの close を待たずに unlink する（2026-11-11、未修正。競合の発生は未確認）

`deleteOneSession`（`session-dashboard-controller.ts`）は、開いているセッションを `teardownTab` で閉じてから `unlink` する。`teardownTab` は close（`session_shutdown` → `dispose()` → Web tools の解放）を `void` で呼ぶだけで待たないので、`unlink` は close の完了より前に走りうる（ソースで確認）。

- 起きうること: close の途中で拡張や dispose がセッションファイルへ書くと、`unlink` の後にヘッダのないファイルが再作成される。pi の `SessionManager._persist` は、一度書き出したあとは `appendFileSync` で追記するだけだから（pi の `session-manager.ts`）。どの拡張の `session_shutdown` がセッションファイルへ書くかは確かめていない（推論、未確認）。
- `/remove` は、旧セッションの close を待ってから削除する（VS Code 拡張は `closeTabAndWait`、既定の経路〈pi-studio-web-host と pi CLI〉は `ctx.newSession({ withSession })`）。
- 直すなら: ダッシュボードの削除でも、close を await する入口 `closeTabAndWait` を使う（VS Code 拡張の `/remove` と同じ形）。ただし、複数選択の削除は 1 件ずつ直列なので、1 件ごとに `session_shutdown` handler の待ちが加わる。

### Session Dashboard: 消えたセッションの行に対する、Resume 以外の操作は存在を確かめない（2026-11-11、未修正）

開いているダッシュボードは、削除されたセッションの行を Refresh まで残す。Resume は存在を確かめて断る（[design-notes.md](design-notes.md) の「ダッシュボードの Resume」）が、次の操作は確かめない。`SessionManager.open` は、存在しないパスでも throw せず、ファイルも作らない空のセッションを返す（pi 1.1.0 のインストール済みの dist で実測。pi 1.10.0 の `session-manager.ts` の `_setSessionFile` も、存在しないパスでは `newSession()` へ進み、throw しない。source の読み）。

- `dashboardRename`: throw せず、ファイルも作らない（実測）。`session_renamed` を送るので、残った行の名前だけが変わり、保存はされない（ソース）。
- `dashboardExport`: 空のセッションから、本文の無い HTML をファイル名のタイトルで書き、「Session exported」を通知する（ソースで確認。保存ダイアログを使うので実行はしていない）。
- `expandSessionTree`: 空の tree（根が 0 件）を送る（実測とソース）。この行には S ボタンも Fork ボタンも出ない。上の「削除済みセッションは要約 UI に到達しない」はこの形である。
- `dashboardLabel`、`dashboardFork`、`dashboardSummarize`: ボタンが展開した tree の中にあるので、削除より前に展開した行（tree の cache が残る行）でだけ届く（ソース）。Label は `Entry … not found` で throw し、catch して「Label update failed: …」の警告になる（実測）。Fork は、空のセッションを active にしてから、`forkActiveSession` が「Cannot fork from this entry.」で終わる（ソースの推論）。Summarize は、空のセッションで `summarizeBranch` を呼ぶ。結果は未確認。`dashboardSummarize` のコメントにある「削除したファイルでは `SessionManager.open` が throw する」は、存在しないパスでは実測と合わない。
- `deleteOneSession`（Delete）は、ENOENT を許して `session_deleted` を送るので、この形ではない。
- 直すなら: 各操作の入口で存在を確かめ、Resume と同じ通知と `session_deleted` にする。

### Session Dashboard: 名前やラベルの入力欄を開いたまま別のボタンを押すと、クリックが失われることがある（2026-11-13 確認、未修正）

行の rename かラベルの入力欄を開いたまま、別の行の Rename、Edit label、行の名前（展開）を押すと、押したものが動かないことがある。次の 3 つの形を測った。

- 押している最中に host の応答の描き直しが来ると、押したボタンが作り直され、`click` が失われる。押す時間 120 ms で、rename の入力欄から別の行の Rename、Edit label、行の名前を押した試行と、ラベルの入力欄から別の行の Rename を押した試行は、目的の動作が起きたものが各 0 of 4。ラベルの入力欄から別の行の Rename を押す「0 ms」の押下は、実際には mousedown から mouseup まで約 15 ms で、応答の描き直しと競争になり、0 of 12 だった。rename の入力欄から別の行の Edit label を 0 ms で押した試行も 0 of 4 だが、失われる機序は確かめていない。
- クリックが届いて別の行の入力欄が開いても、応答の描き直しが、そこに何も入力されないうちに閉じる。rename の入力欄から別の行の Rename を 0 ms で押すと、入力欄が追加された試行が 4 of 4 で、開いてから閉じるまでは約 10〜15 ms、その間の keydown と input は 0 件だった。この入力欄が画面に描かれるかは見ていない。
- 名前を変えずにフォーカスを外すと、その場で描き直すので、押したボタンが失われる。名前を変えない rename の入力欄から別の行の Rename を押すと、0 ms と 120 ms のどちらでも目的の動作が起きたものは 0 of 4。送らない確定が `render()` を呼ぶことは、ソースで確認した。

- もう一度押せば効くかは測っていない。応答の描き直しの後は入力欄が開いていない（3 秒の時点で開いている試行は 0）ので、次の押下では確定も描き直しも起きない、という推論。
- 測ったのは押す時間 0 ms と 120 ms だけで、人の押下時間は測っていない。

ユーザ向けの記述は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) 対に置いた。

**撤去条件**: 押している最中に応答の描き直しが来ても、押したボタンに `click` が届くようになった時点。

### llm-wiki: uv spawn 失敗が pi-studio から不可視

`pi.llmWiki.enabled` 有効時、`uv` が PATH に存在しない場合は起動時の preflight チェックが `showWarningMessage` で表面化する。しかし `uv run --script` 起動後の spawn 失敗（uv 以外の原因・Python エラー等）は、llm-wiki の exec-bridge（`pi-extensions/packages/llm-wiki/src/exec-bridge.ts` の `createExecBridge`）が、セッションごとに最初の 1 回だけ `pi.sendMessage({ customType: "llm-wiki-exec-bridge-error", display: true, … })` で知らせ、以後は黙って wiki を止める（loud-once）。pi-studio の host はこの `customType` をチャットへ転送しないので（次の「拡張の custom_message がチャットに出ない」の項の許可リスト。source の読みで、実行では確かめていない）、利用者には見えない。`pi.sendMessage` が throw したときだけ、`[llm-wiki]` の接頭辞つきの `console.warn` に出る。

**回避策**: wiki が黙って働かなくなったように見えるときは、VS Code の "Output" パネル → "Extension Host" チャンネルで `[llm-wiki]` の接頭辞のログを確認する。ただし、このログに出るのは、`pi.sendMessage` が失敗した場合と、config の警告だけである。loud-once の通知そのものはチャットにも出ない。

### llm-wiki: exec timeout はツール（wiki_init / wiki_write）にも及ぶ

`pi.llmWiki.execTimeoutMs`（既定 15000ms、`exec-bridge.ts` の `DEFAULT_EXEC_TIMEOUT_MS` と一致）は `execLlmwiki` を通る全サブプロセス呼び出しに適用され、before_agent_start の `resolve-root`/`toggle` だけでなく `wiki_init` ツール・`wiki_write`（ingest-apply）にも及ぶ。多ページの ingest-apply が既定 15s を超えると subprocess が kill され、`wiki_write` は `ExecBridgeError`（timeout）で失敗し ingest 未コミット停止に至り得る。挙動差: before_agent_start 経路では timeout→loud-once 警告→wiki dormant、ツール経路では timeout は throw されツール失敗として表面化する。

pi-studio は、設定 `pi.llmWiki.execTimeoutMs` の値を `execTimeoutMs` として factory に渡して固定する。pi CLI 用の `extensions/llm-wiki/config.json`（global と、信頼したプロジェクトの `.pi/` 以下）の層は、factory が `execTimeoutMs` を受け取らないときだけ読まれるので、pi-studio では効かない（`pi-extensions/packages/llm-wiki/src/index.ts` の `createLlmWiki` の JSDoc と `execTimeoutFor`）。

**回避策**: 大規模 ingest で timeout する環境では `pi.llmWiki.execTimeoutMs` を引き上げる（設定値は `wiki_init`/`wiki_write` にも配線される）。値のみの変更でも反映には `/reload`（**Pi: Reload Extensions & Settings**）が必要。

### llm-wiki: disable 後も `~/.pi/agent/agents/` に agent ファイルが残留

`pi.llmWiki.enabled` を有効化して使用すると、`session_start` 時に llm-wiki の agent ファイル（`wiki-ingest-extract.md` 等）が `~/.pi/agent/agents/` へインストールされる。その後 `llmWiki.enabled` を無効化しても、インストール済み agent ファイルは削除されない（llm-wiki の `session_start` ハンドラは削除経路を持たず、無改変制約下では pi-studio から削除できない）。

**影響**: llm-wiki が無効でも、`@gigamori/pi-subagent` がユーザーの `~/.pi/agent/agents/` から agent を自動 discover するため、`wiki-ingest-extract` 等の agent 定義が subagent のエージェントカタログに残り続ける。

**回避策**: 不要であれば手動で `~/.pi/agent/agents/wiki-*.md` を削除する。

### llm-wiki: `/wiki-ingest-docs` は軽量モデルで未完になる（モデル要件）

`/wiki-ingest-docs` は「driver `begin` → extract subagent → apply subagent（`wiki_write`）→ driver `finish`」の多段オーケストレーションで、実行モデルの遂行力に依存する。実測（2026-07-07）: 既定 `haiku` は Stage2 subagent の dispatch を取りこぼし・raw 生成物をページと誤認・`finish` 未実行となり、**ページ未生成＋トランザクション開きっぱなし**（`.llmwiki.lock`/`.llmwiki.txn` 残留）に至った。一方 `gemini-3.1-flash-lite-preview` では完走（capable = opus/sonnet 級に限らない）。`/wiki-ingest-sessions`・`/wiki-file` も同一パイプラインを共有するため同じモデル要件が当てはまる。

**回避策**: 書き込み系コマンドは haiku 以外のモデルで実行する。stuck transaction が残った場合は、まず他のセッションがその wiki root に ingest していないことを確かめ、`uv run --script "<llmwiki_bin_dir>/llmwiki-ingest" ingest abort "<wiki-root>"` を実行する。token 無しの 1 回目は何も変えず、exit 2 でトランザクションの token と状態を表示する。放棄されたと判断できたら、`--txn=<その token>` を付けて再実行すると巻き戻る（手順は `docs/manual/{en,ja}/llm-wiki.md` の `## Troubleshooting`）。

### llm-wiki: qmd backend の初回クエリは無制限にブロックする（上流の設計判断）

wiki の `SCHEMA.md` で `search_backend: qmd` を選び、**かつ**ページ数が `qmd_page_threshold`（既定 100）を超え（`should_use` の活性化条件）、`.qmd/` が未構築のまま最初の検索を行うと、`llmwiki search` が `ensure_collection`（`qmd init` → `collection add wiki/` → `embed`）をその場で実行する。この呼び出しには timeout が渡されておらず、`qmd embed` のコストは wiki の規模に比例するため、数分にわたってブロックし得る。上流の意図的な設計で（途中で abort するとベクタを持たないインデックスが残り、`qmd query` は BM25 側だけで exit 0 を返し続ける）、クエリ本体の上限はこの構築を縛らない。`pi.llmWiki.execTimeoutMs` も無関係で、`search` はエージェントが `uv run --script … llmwiki search` として直接実行する経路であり `exec-bridge.ts` を通らない。ユーザに見えるのは `[search] first-run: building qmd index + embeddings…` の一行のみで、以後は完了まで無出力。

**回避策**: qmd backend を有効にした wiki では、検索の前に `/wiki-reindex` を一度実行してインデックス構築を切り離す。

### 動的ロード外部拡張が factory 時に project-scope 設定を読めない（`process.cwd()` は workspace ではない）

`~/.pi/agent/settings.json` の `packages:` で入れた第三者 pi extension が factory 時（`ExtensionContext` の無い時点）に `<cwd>/.pi/*` のような project-scope 設定を読む実装だと、pi-studio では設定が silent に空になる。原因は `ExtensionAPI` が factory 時に cwd を露出しないため、そのような拡張は `process.cwd()` に頼らざるを得ないこと（[extension-compat.md](extension-compat.md#factory-時の-cwd-extensionapi-に-cwd-は露出しない) 参照）。pi-studio の Extension Host では `process.cwd()` は workspace を指さない（実測: GUI 起動で host インストールディレクトリを指す）。

**症状例（2026-07-14 実機・実 source 診断）**: MCP アダプタ拡張（`pi-mcp-adapter`）は factory 時に project の `.pi/mcp.json` を発見できず、direct tools（`context7_*` 等）がモデルのツール一覧に 1 つも載らない。一方 session_start ハンドラは `ctx.cwd` を正しく使うため MCP サーバ自体は起動する（パネル/status は正常）という非対称な症状になる。

**回避策**: 当該拡張の設定を `~/.pi/agent/` 配下（global scope）に複製する。**恒久対応**: 当該拡張をバンドル外部パッケージ化し、host から factory options で cwd を注入する（[extending.md](extending.md#factory-オプションで-cwd-を渡す-tools-yaml-dispatcher-の例) の tools-yaml-dispatcher 参照）。

### settings.json packages と明示 factory の二重ロード

バンドル外部パッケージ（`pi-extensions/packages/*`）を `~/.pi/agent/settings.json` の `packages:` にも登録すると、明示 factory 登録と auto-discovery が衝突して二重ロードになる。auto-discovery 由来のコピーは factory options を持たないため、options に依存する挙動（taskflow router model 設定等）が無視される。pi-studio は `resourceLoaderOptions.extensionsOverride`（`dedupeAutoloadedExtensions`＝最寄り package.json name と registration table npm id の同一性照合）で bundled パッケージの auto-discovery 重複を drop して回避している。詳細は [architecture.md](architecture.md) / [extension-compat.md](extension-compat.md) を参照。

### skill-fork `tool_result` fork の in-process 入れ子 × claude-agent-sdk のハング

skill-fork の `tool_result` 介入（モデルが forkable な SKILL.md を `read` した結果を fork 実行結果へ差し替える経路）で、**host が `claude-agent-sdk` provider でターンを実行中**に fork が in-process で同じ provider を呼ぶとハングしうる（実測 2026-06-23, CLI）。

理由: `claude-agent-sdk` provider は invocation ごとに `claude` バイナリを spawn し、pi のツールを単一の in-process MCP サーバ "pi" 経由で公開する。host ターンが `tool_use` を出して結果待ちの間に、その `tool_result` ハンドラ内から fork が**入れ子**で同 provider を起動すると、claude バイナリ＋単一 MCP の再入で停止する。

- `input` 経路（`/skill:name` で fork を起こす）は host ターン外で走るため発生しない。発生するのは `tool_result` 経路の入れ子のみ。
- pi-studio の子 pi セッションは in-process で動くので、この入れ子は host と同じプロセスの中で起きる（実装方針は [child-sessions.md](child-sessions.md) 参照）。
- 回避: forkable SKILL.md は `/skill:name`（input 経路）で起動する。host モデルが `claude-agent-sdk` の間は tool_result 経由の自動 fork を避ける。

### 拡張の custom_message がチャットに出ない — host 転送許可リスト＋turn 非発火

拡張が `pi.sendMessage(..., { display: true })` で送る custom_message は、host の `pushMessages`（`core/chat-core.ts`）が **customType 許可リスト**で転送しない限りチャットに描画されない。転送される `custom_message` は `skill-fork-result` / `subagent-result` / `todolist-*` だけで（`checkpoint_restored` と Browser Access のファイルのカードは、別の entry の種類 `custom` として転送する）、他は無音で drop される（webview 側レンダラが対応していても届かない）。

さらに `triggerTurn: false` で送った custom_message は `turn_end` を起こさないため、`pushMessages` の再構築トリガーが無く、`message_end`（role: custom）→ `pushMessages` の経路を host が持たないとバブルが出ない（todolist の Discard マーカーがこれに該当し、`message_end` 経路で出す）。

**対処パターン**: 新しい拡張 app-message をチャットに出すには、(1) `pushMessages` の許可リストに customType を追加、(2) webview の custom レンダラに分岐を追加、(3) `triggerTurn: false` 経路なら custom role の `message_end` で `pushMessages` される配線を確認、の3点が必要。

### 未登録スラッシュコマンド guard: ガード順序と一部の経路のエラーメッセージ文言が test で pin されていない

`isUnknownSlashCommand`（`core/chat-core.ts`）は `handleSubmit` で `run_start` の `postEvent` より前に呼ぶ設計だが、この順序自体を assert する test が無い——ガードを `run_start` の後に動かす remediation が入っても既存 suite は green のまま通り、「run が始まったのに詰まる」busy 状態が起きうる。加えて、`error` 文字列を完全一致で検査する test があるのは、edit & resend・通常の submit・`executeCommandByLabel` の 3 経路だけである（`chat-panel-provider-thinking-command.test.ts`）。添付つき submit（`handleSubmitRich`）と streaming 中の steer / follow-up は、`chat-panel-provider-skill-commands.test.ts` が fault か notice が出たこと（`faults().length > 0`）しか検査しないため、この 2 経路は空文字や誤った文言でも test は通る。

**撤去条件**: guard が `run_start` より前に呼ばれることを pin する test と、文言をまだ検査していない経路（添付つき submit、streaming 中の steer / follow-up）の `error` / `text` を検証する assertion の両方が入った時点。

### 閉じたタブの model / thinking level の復元が、閉じた後のセッションに対して走りうる

この窓が残るのは、`loadSessionForTabSwitch`（未読込タブの読み込み）が履歴の無いセッションを読み込む場合だけである。`handleTabSwitch` の登録済みセッションへの切り替えは、`restoreSettingsFromTab` を `await` せず、タブの保存値も適用しないので、窓は無い（[design-notes.md](design-notes.md) の「タブの保存値の適用と、作り直しのモデルの引き継ぎ」）。`loadSessionForTabSwitch` は、履歴の無いセッションのときだけ、`restoreSettingsFromTab`（`session-tab-registry.ts`）が終わった後に初めて entry の同一性を確かめる。`restoreSettingsFromTab` は `await host.resolveModel(...)` の後に `session.setModel(...)` と `session.setThinkingLevel(...)` を呼ぶため、`resolveModel` を待つ間にそのタブが × で閉じられると、閉じて provider 資源を解放した後のセッションに対して両方が走る。

影響は、閉じたセッションのファイルへの model / thinking level の変更の追記と、拡張への `model_select` / `thinking_level_select` の通知（各 handler の中身は拡張による）。pi の `AgentSession.setModel` / `setThinkingLevel` は LLM を呼ばないので、解放した常駐 session は作り直されない。画面には出ない。

`loadSessionForHydrate`（`hydrateTab` の経路）は同じ窓を持たない。履歴の無いセッションには、登録の前に保存値を適用し、その後でタブの存在を確かめ直すので、閉じた後のセッションには走らない。ただし `resolveModel` を待つ間にタブを閉じると、閉じる前のセッションのファイルに `setModel` と `setThinkingLevel` の追記が残る。会話の文脈は変わらない。

直さない理由: `restoreSettingsFromTab` の途中で同一性を確かめるには private メソッドの signature を変える必要があり、効果に見合わない。解放の判断の側は [design-notes.md](design-notes.md) を参照。

**撤去条件**: `restoreSettingsFromTab` の途中（`resolveModel` の後、`setModel` の前）で、登録済みなら entry の同一性を、未登録ならタブの存在を確かめる変更が入った時点。

### 履歴の無いファイルを、タブの保存値を使わずに開く経路（受容。2026-11-08）

履歴の無いファイル（今いる位置に文脈メッセージが無いセッション）をタブに読み込むときの規則は、タブの保存値を適用すること（`loadSessionForTabSwitch`、`loadSessionForHydrate`）。次の経路はこの規則の例外で、保存値を適用しない。

- 起動時のアクティブなタブ: `_doEnsureSession`（`core/chat-core.ts`）が復元先のファイルを `model` なしで開き、`activateSession` は保存値を復元しない。
- `Pi: Session Tree` の一覧からの選択: 一覧の picker `tree` の確定が `openSessionFromPath` → `activateLoadedSession` → `activateSession` を通る。タブはあるが未読込のとき。
- Session Dashboard の fork: `session-dashboard-controller.ts` の、タブはあるが未読込の分岐が `openSessionFromPath` → `activateSession` を通る。

どの経路でも、モデルと thinking level は既定になる。利用者がそのタブを離れると、`saveSettingsToCurrentTab` → `saveSettingsForSession` が既定の値をタブの保存値に書くので、保存値は失われる。

履歴の無いファイルができる条件は、ファイルの最後の entry が文脈メッセージの無い位置にあること（最初のユーザーメッセージへ木の上で移動した後に、何かが追記された場合）。このマシンの `~/.pi/agent/sessions` では 0 of 1624 ファイル（2026-11-08 以前の 1 回の走査）。待機は無い（セッションツリーの移動で先に取り消される）。ソースの読みで、実機では確かめていない。利用者向けの案内は [troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: 履歴の無いファイルを読み込むすべての経路が、保存値を適用するか、作成時に渡すようになった時点。

### 履歴のあるセッションで、記録のモデルが解決できないと、タブの保存値では戻らない（受容。2026-11-08）

履歴のあるセッションを開くとき、モデルと thinking level はセッションのファイルの記録から復元される（pi の `createAgentSession`、`hasExistingSession`）。ファイルのモデルが catalog に無いか認証が無いと、pi は `findInitialModel` へ落ち、`modelFallbackMessage` は `loadSessionForTabSwitch` に届かない。履歴のあるセッションにはタブの保存値を適用しない（[design-notes.md](design-notes.md) の「タブの保存値の適用と、作り直しのモデルの引き継ぎ」）ので、保存値では戻らない。たとえば、イベントの handler から後で登録した virtual model が該当する。`hydrateTab` の経路も同じ動きである。ソースの読みで、実機では確かめていない。利用者向けの案内は [troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: ファイルのモデルが解決できないときに、保存値か別の手段で回復する経路が入った時点。

### 起動時と復元時に、セッションのモデルが placeholder の "unknown" のまま始まりうる経路が残っている（ソースの読み。2026-11-15、未修正）

pi の初期モデルの選択（`createAgentSession` と `findInitialModel`）は、認証済みモデルの snapshot（`hasConfiguredAuth`、`getAvailableSnapshot`）を、availability pass の完了を待たずに同期に読む。拡張が登録した provider は、登録の直後に snapshot がまだ追いついていないことがあり、そのとき選択は `model` なしで終わって、セッションは pi の `Agent` の placeholder（provider・id・name が `"unknown"`）で始まる。

pi-studio は、`opts.model` が無く、履歴の無いセッションに限り、設定の既定のモデルを `ChatCore.resolveDefaultModel`（`core/chat-core.ts`）で先に解決して渡す（`getModel` が見つけ、`hasConfiguredAuth` か `checkAuth` が認証を確かめたとき）。次の経路はこの解決の外にある。

- 履歴のあるセッションの復元: pi の `createAgentSession` が、記録のモデルを同期の `hasConfiguredAuth` で確かめる。snapshot が追いついていないと記録のモデルを採らず、`findInitialModel` へ落ちる。pi-studio は履歴のあるセッションにはモデルを渡さない。記録のモデルが catalog に無い、または認証が無い場合の同じ fallback は、直前の「履歴のあるセッションで、記録のモデルが解決できないと、タブの保存値では戻らない」の項目。
- 設定の既定が無い場合の「使える最初のモデル」: `findInitialModel` の最後の段が `getAvailableSnapshot()` を読む。`resolveDefaultModel` は既定が無いと何も渡さない。
- `/new`（`newSession`）と fork: 元のセッションの `model` をそのまま引き継ぐ（`prevModel`、`source.model`）。元が placeholder だと、新しいセッションも placeholder で始まる。ソースの読みで、テストしていない。

この 3 経路のどれも、実行時に "unknown" になるところは観測していない。pi-studio が bundle する pi の写しが、読んだ pi のソースと同一かは確かめていない。利用者向けの案内は [troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: 上の 3 経路で、起動時と復元時のモデルの解決が、snapshot の追いつきを待つか、待たずに認証を確かめるようになった時点（pi の側で選択が直るか、pi-studio が経路ごとに解決する）。

### 読み込み中のセッションが `disposeAll` の時点で、面の無いまま登録されうる（受容。2026-11-08）

`disposeAll`（`session-tab-registry.ts`）は registry の entry だけを閉じ、`openTabs` は残す。`closeAllSessions` は作成中のセッションを待って閉じるが（`pendingSessionCreations`）、作成が済んで登録の前のセッションは対象にならない。`hydrateTab` の途中（履歴の無いセッションの保存値の適用を待つ間）で `disposeAll` が走ると、そのセッションは閉じられず、タブの存在の確かめ直しを通って、面の無いまま登録される。`session_shutdown` は届かない。

`disposeAll` が走るのは、`closeAllSessions`（`deactivate` と、`pi-studio-web-host` の `shutdown`）と、VS Code の最後の面が閉じたとき（`onLastSurfaceGone`、`core/chat-core.ts`）である。後者ではプロセスが続く。

同じ窓は、作成の待ち（`await openSessionFromPath`）の間にもある。こちらは履歴のあるセッションも対象で、`resolveModel` の待ちより長い。害は、遊んでいるセッションが 1 つ残ること。`resolveModel` の待ちの窓にいるのは履歴の無いセッションなので、待機も run も無い。再び attach した後の動きは未確認。ソースの読みで、実機では確かめていない。

`teardownTab`（`session-tab-registry.ts`）の途中でも同じことが起きる（2026-11-18、ソースの読み）。`teardownTab` は `openTabs` から外す前に `dropSessionState` を呼ぶ。その `closeEditorSurface` が最後の VS Code の面を外すと、`onLastSurfaceGone` の `disposeAll` が走る。`teardownTab` はその後も続き、閉じたセッションが active なら次のタブを読み込むか `newSession` を呼ぶので、そのセッションは面の無いまま登録される。経路は次の 3 つ。

- 最後の面である editor 面のツールバーの閉じるボタン（`close_session`）。
- Session Dashboard の削除（`dashboardDelete`）で、消すセッションの editor 面が最後の面だったとき。Dashboard のパネルは面に数えない。
- VS Code 拡張の `/remove`（`closeTabAndWait` → `detachTab`）で、消すセッションの editor 面が最後の面だったとき。旧セッションの close は `dropSessionState` より前に始まっているので、`disposeAll` が走っても削除は close の完了を待って進む。

害は上と同じく、遊んでいるセッションが 1 つ残ること。`chat-panel-provider-browser.test.ts` の「ends every session when the editor face was the last face, as closing the last VS Code face does」は、`disposeAll` が走るところまでを見る（閉じたセッションが active でない場合）。その後の登録は実機では確かめていない。

**撤去条件**: `disposeAll` が登録の前のセッションも閉じるか、`disposeAll` の後に登録しないようになった時点。

### `/handoff`: 置き換えが親の close を始めた後に reject すると、「戻した」という誤った通知が出うる（2026-11-18、受容。ソースの読みで、実行していない）

`/handoff`（`src/extensions/handoff.ts`）は、`ctx.newSession` が `withSession` に入る前に reject すると、本文を旧 ctx の入力欄に戻し、「The prompt was put back in this session's input.」と通知する。VS Code 拡張では、置き換えの `closeReplacedTab`（`session-tab-registry.ts`）が親の close を始めた後に `dropSessionState` を保護なしで呼び、`Promise.all([closing, saveTabs()])` を待つ。ここで throw または reject すると、親の close が始まった後に reject が `/handoff` に届く。

- 親の runner がまだ invalidate されていなければ（owner の `close` は `shutdown` の後に `dispose` する。`main-session-services.ts`）、旧 ctx の `notify` は VS Code の通知に出て「戻した」と告げる。`closeReplacedTab` が済ませた `uiContext.dispose()` は `notify` と `setEditorText` を止めない。一方、戻す本文は `origin-face` の規則で宛先が無く、warn を出して捨てられる（origin の面は新しいセッションへ付け替え済みで、親を表示する面も無い）。利用者は、戻っていない本文を戻したという通知を見る。
- invalidate の後なら、旧 ctx の呼び出しは throw し、`safeNotify`・`safeSetEditorText` が握って `console.error` に残す。本文は失われ、通知は出ない。
- `dropSessionState` が throw する契機も、`saveTabs` が reject する契機も見つけていない（UNVERIFIED）。
- 同梱の `@gigamori/pi-remove` は、`afterLeave` なしで終わった leave を `session_shutdown` を受けたかどうかで分け、受けていれば旧 ctx に触れず `console.error` に出す。`/handoff` はこの判定を持たない。その理由は [design-notes.md](design-notes.md) の「`/handoff`: 本文を新しいセッションの入力欄へ入れるため、`withSession` で置き換える」。

**撤去条件**: `closeReplacedTab` が close の開始後に reject しなくなるか、`/handoff` の reject の分岐が親の close の開始を知って旧 ctx に触れなくなった時点。

### 履歴の無いタブの読み込みで、`setModel` の throw を受け止めない（受容。2026-11-08）

`loadSessionForTabSwitch` の中の `restoreSettingsFromTab` の呼び出しは `try/catch` の外にある。`setModel` は認証が無いと throw するので、その場合は切り替えの promise が reject する。起きるのは、`resolveModel` が見た認証済みモデルの snapshot と、`setModel` の認証の確認が食い違う間だけである。今は履歴の無いセッションに限られる。`loadSessionForHydrate` は同じ呼び出しを `try/catch` で受け止める。ソースの読みで、実行していない。`handleTabSwitch` の呼び出し元が reject をどう扱うかは読んでいない（UNVERIFIED）。

**撤去条件**: この呼び出しが throw を受け止めるようになった時点。

### 作り直しで古いセッションを閉じている間に入力した system prompt の本文は、保存されない（ソースからの推論、テストしていない。2026-11-12、未修正）

`experimental.systemPromptEditor` が on のとき、`regenerateSessionWithNewServices`（`core/chat-core.ts`）は古い entry を外し（`takeEntry`）、古いセッションを閉じる（`closeMainSession`）。この `await` の間に、system prompt の欄から `set_system_prompt` が届くと、面はまだ古い id を表示していて、registry に古い id の entry が無い。`originEntry` は表示中の id を registry で引き、id が無いときは active に落とさず undefined を返すので、`set_system_prompt` の書き込みは行われず捨てられる。欄はその本文を出したままで、作り直したセッションの run は、その前の本文（引き継いだもの）か既定を使う。

同じ id の作り直しにも同じ窓がある。id が変わったときに custom の本文を新しい id へ引き継ぐ処理（[design-notes.md](design-notes.md) の「system prompt: 作り直しで id が変わったセッションへ custom の本文を引き継ぐ」）は、窓の間に入力された本文までは移さない。ソースの読みで、実行していない。

**撤去条件**: 窓の間に届いた `set_system_prompt` が、作り直したセッションへ書かれるか、欄に捨てたことが伝わるようになった時点。

### 連続送信直後の短い idle 表示（最終 snapshot が次の送信の楽観的な busy を上書きする）

`run_end` の後、最終 snapshot（`promptTracked` の `finally` が `pushSettledState` で送る `streaming:false`。[architecture.md](architecture.md) の「host 発行の prompt() の追跡と二重送信の拒否」）が webview に届く前に次のメッセージを送ると、短い間だけ idle に見える。host は決着後にその送信を受けるので拒否せず、自分の `run_start` を送る。一方 webview は送信時に楽観的に streaming を立てるが、先に飛んでいた最終 snapshot が後から届いて `applySnapshot` で false に戻し、「Processing」表示を消して steer の同期も false で走らせる。host の `run_start` が届くと busy に戻る。idle に見える長さは host → webview の 1 往復分。ブリッジ（`SessionBridge`）に同じ列を流した観測では、`run_start:true` → `run_end:false` → `user submit:true` → `late snapshot(false):false` → `host run_start:true` の順になる。実 webview での見え方は未確認。

最終 snapshot を送る判断の副作用で、最終 snapshot が無ければこの上書きは起きない。ただし最終 snapshot を外すと、拡張コマンドの実行中などに撮られた `streaming:true` が webview に残り続けるため、外していない（経緯は [design-notes.md](design-notes.md) の「面起点の操作を表示セッション基準にする判断と、並行 prompt の緩和」）。

**撤去条件**: 最終 snapshot が次の送信の楽観的な busy を上書きしなくなった時点（送出順、または `applySnapshot` の扱いが変わった時点）。

### Session Dashboard 要約: 対象が active のとき、tree が最後に focus した面に開きうる（`handleSummarizeBranch` の seam）

Session Dashboard から active セッション S の分岐を要約すると（`dashboardSummarize` → `handleSummarizeBranch`、`isActiveTarget` が真）、dashboard には起点の chat 面が無いため、tree の再表示と、進捗・完了・取消・失敗の通知・fault が `{ to: "activeSurface" }` へ送られる。最後に focus した面が、S と別のセッション F を表示する editor 面 P だと、P に S の tree が開く。

in-panel tree からの要約（route `tree_summarize_branch`）は origin が届くので、操作した面が表示するセッションの model・stream function・設定で走り（key は runtime が model の provider から解決する）、進捗・完了・取消・失敗・fault を操作した面（`{ to: "surface", surfaceId: origin }`）へ送り、完了時には更新済みの tree を同じ面へ送る。`isActiveTarget` では決めないので、origin が active でない F を表示する面でも同じに働く（経緯は [design-notes.md](design-notes.md) の「tree の詳細と branch の要約」）。この項目の対象は dashboard 経由だけである。

P に開いた S の tree から navigate すると、tree 系が origin 化されているため P の origin（F）で処理され、S の entry id を F に当てることになる。F が S の fork で id が重なれば通る可能性があり、そうでなければ失敗する（結果は未確認）。

受容済み。dashboard 経路を focus 面に依らない宛先へ変えるのは別件になる。経緯は [design-notes.md](design-notes.md) の同節を参照。

**撤去条件**: dashboard 経由の `handleSummarizeBranch` が、tree の再表示と進捗通知を最後に focus した面に依らない宛先へ送るようになった時点。

### 子セッションの MCP サーバは、最後の子が終わってから 60 秒残り、閉じない場合がある（受容。2026-10-17）

`pi.mcp.enableInChildSessions` が on のとき、子の MCP サーバは services bundle ごとに起動し、bundle の子が全部 `agent_settled` になって 60 秒たつと閉じる（wrap が upstream の `session_shutdown` handler を走らせる。経緯は [design-notes.md](design-notes.md) の「子セッションの MCP サーバを idle の猶予で閉じる」）。残る点は次のとおり。利用者向けには manual の [mcp.md](../manual/en/mcp.md#child-sessions) に書いた。

- 閉じるまでの 60 秒は stdio サーバのプロセスが残る。猶予を過ぎた後の最初の子は、サーバの起動待ち（`direct` は最大 10 秒）が入る。
- `before_agent_start` の後、run を始める前に `prompt()` が失敗した子（画像の正規化の失敗など）は `agent_settled` を出さない（source 読解。`agent_settled` は run の `finally` で出る）。その子は動いている扱いのままなので、bundle のサーバは閉じない（猶予で閉じる仕組みが働かないだけである）。
- 中断した子に `agent_settled`（`aborted: true`）が来ることは source で確かめた。実機の process 数は未確認で、skill-fork と taskflow の子は未計測。

**撤去条件**: 上の 2 点目が起きないことを実機で確かめ、実機の process 数が猶予の後に 0 に戻ることを確認した時点で、この項は design-notes へ移す。

### host を通らずに始まった run: 入力欄は最初の送信まで通常の表示のまま、run の開始前の検査の間の送信は「Prompt failed」になりうる（受容。最終確認 2026-12-20。項目ごとに証拠の水準を書く）

拡張の `sendMessage({ triggerTurn: true })` / `sendUserMessage`（child-session-core、skill-fork、taskflow、todolist が使う）やサブエージェントの結果の配達が始めた run は、host が `prompt()` を出していないので `promptsInFlight` に数えられない（[architecture.md](architecture.md) の「host 発行の prompt() の追跡と二重送信の拒否」）。次の 2 点が残る。

- 入力欄の表示（実機で確かめた）: その run の前処理の間、入力欄は利用者が最初に送信するまで通常の表示のままである。webview に busy を示す `run_start` を前もって送る（`handleSubmit`）のは host 発行の送信だけなので、host を通らない run の前処理の間は、`agent_start` が届くまで busy にならない。最初の通常送信は `refuseUncountedRun` が断り、断りの banner と **Restore unsent message** が出て、入力欄は busy に変わる。確かめたのは、`before_agent_start` の 6 秒の遅延が作る窓の中で、拡張の `sendMessage({ triggerTurn: true })` が始めた run に送った場合だけである（隔離した VSCodium の sidebar の chat と stub のモデル、4 of 4）。`sendUserMessage`、サブエージェントの結果の配達、auto compaction の窓、editor 面、Web ホストのブラウザ表示は実行していない。
- run の開始前の検査の間の送信（pi 1.10.0 の `AgentSession.prompt()` の読みで、実行していない）: host が出さない `prompt()`（拡張の `sendUserMessage`、`agent_settled` の emit 中に後回しにされた使用量制限の再開）は、`_startRun` に入る前の入力 hook・展開・認証の確認の間、pi の `isStreaming` が偽である。その間の通常送信は `refuseUncountedRun` を通り抜けて `prompt()` へ進む。pi は `_startRun` の直前に `isStreaming` を判定し直すので、先に `_startRun` に着いた側が run を始め、負けた側は `streamingBehavior` なしで queue に入れようとして `Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.` で throw する。負けたのが利用者の送信なら、`Prompt failed: …` の `fault` になり、入力欄の本文は戻らない（`fault` は `composer_rejected` を起こさない）。pi の内部状態は壊れず、run は 1 本のまま終わるはずである。頻度は未観測。

**撤去条件**: run の開始前の検査の間の送信も、`Prompt failed` にならず断られることを実機で確かめた時点。または host が、host を通らない `prompt()` の開始を知れるようになった時点。

### 使用量制限の自動再開: 受け入れた制約（2026-11-01）

設計は 保守者の内部記録「usage-limit-auto-resume」。利用者に見えるものは [usage-limit-resume.md](../manual/en/usage-limit-resume.md) と [usage-limit-resume.md の Troubleshooting](../manual/en/usage-limit-resume.md#troubleshooting) にも書いた。決定とその理由は [design-notes.md](design-notes.md)。

設計で受け入れた制約:

- サイドバーの active でないタブは、切り替えたときに初めて読み込まれる（[design-notes.md](design-notes.md) の起動時のセッション復元の記述）。そのタブの待機は、切り替えるまで動かない。editor パネルとして復元されたタブは起動時に読み込まれ、待機も復元される。どちらも 2026-11-01 の E2E（隔離した VSCodium を CDP で操作）で確かめた。
- codex の WebSocket 形のエラー（`Codex error: The usage limit has been reached`）は解除時刻を含まないので対象外。claude で対象外なのは、使える構造化情報（`rejected` の rate-limit 情報）が無く、文言の窓名が `Opus limit` など別のエラー。`overage` と未知の `rateLimitType`、`errorCode` ありの拒否は構造化情報を使わず、文言で判断する。
- 同じセッションを複数の窓やプロセス（VS Code の窓、Web ホスト）で開くと、二重に再開しうる。協調しない。pi の追記のロックの扱いは UNKNOWN のまま。
- 先に走った拡張が `handled` にした `input` は、この拡張に届かない（この拡張は登録表の末尾で、`emitInput` は `handled` で打ち切る）。先に値を返した `user_bash` も届かない（`emitUserBash` は最初に値を返したハンドラで打ち切る）。同梱のコードに、ほかの `user_bash` のハンドラは無い。どちらの場合も待機は取り消されない。
- `agent_settled` の emit 中に後回しにされた再開の前処理は、`promptsInFlight` に数えられない。その間は、利用者の送信も `/usage-resume cancel` も届く。前処理が `preflightResult` の前に throw すると host の結果は届かず、`sending` の表示が利用者の次の操作まで残る。その間の送信は、直前の項（host を通らずに始まった run）の 2 つ目（run の開始前の検査の間の送信）と同じ扱いになりうる（推論）。
- 待機中に system-prompt-editor で編集しても、再開の run には効かない（連鎖の最初の system prompt が使われる）。再開のときに rules-directory が足す規則も効かない。
- Web ホストで `/new` によりセッションを置き換えると、メモリ上の待機は失われる。記録は `pending` のまま残り、`/resume` で開けば復元する（期限後なら `expired`）。

出荷した挙動に残る限界:

- チャットの `/export` は、JSONL でも HTML でも、`usage-limit-resume` の記録を `data` ごと出力する。連鎖の最初の `pending` の `systemPrompt` の全文も入る（HTML では埋め込みのデータに入るだけで、会話の描画には出ない）。`systemPrompt` の大きさは未計測。Session Dashboard の Export は `message` のエントリだけを書くので含まない。Web ホストは `/export` を断る。
- claude-agent-sdk では、再開の要求でエラーの assistant が空の `ASSISTANT:` 見出しとして送られる。常駐セッションは `interrupted` の fallback になり、全文を送り直すので、常駐のキャッシュが外れる。害の評価は spec §10 の「害は小さい」だけで、実測は無い。

claude の構造化された制限情報（`claude_rate_limit` diagnostic）に残る限界。いずれも修正しない。設計は 保守者の内部記録「claude-rate-limit-event」、決定の記録は [design-notes.md](design-notes.md)。実際の制限で diagnostic を観測したのは 5 時間の制限の 1 件だけで（2026-11-07）、週の制限、モデル単位の週の制限、再ヒットは未観測（UNVERIFIED）。

- `errorCode` を持たない、制限でない 429 にも、未来の `resetsAt` が付きうる（CLI 2.1.318 の JS の読み。今の同梱 CLI は 2.1.352 で、この挙動をその版の JS では確かめていない。2.1.318 の CLI は 429 全般の event を `rejected` にし、`rateLimitType` と `resetsAt` をヘッダから取る）。そのときトグルが on なら解除時刻まで待ち、再開して同じ 429 を受け、再ヒットの上限（`MAX_REHITS` = 3）で `gave-up` になる。実際のサーバの返しは UNVERIFIED。`unifiedWindows` を見て絞る案は、実際の制限で diagnostic を観測した後に判断する。
- 呼び出しの外で受けた古い `rejected` が、次の呼び出しの制限でない失敗（500 など）に付く。解除時刻が未来なら待機になる。次の呼び出しで応答ヘッダが届けば `allowed` が上書きするので、窓は狭い。
- 構造化の分類が範囲検査（解除時刻がエラー時刻の 5 分より前、または窓の上限超え）で落ちると、文言へ戻らず `out-of-range` で終わる。文言が読める形でも試さない。古い `rejected` の持ち越しと、本物の制限と、新しい event が来ないことが重なる場合に限られる（推論）。
- 失敗した `result` を通らない出口（非常駐の `catch`、常駐の `serveResidentCall` の `catch`、`handleResidentStreamEnd`）には diagnostic を付けない。制限の event の後に `result` なしで CLI が死ぬ形は未観測（UNVERIFIED）。
- 制限で失敗した web query の診断文は、原因と違う。`web-tools.ts` の `result` の分岐は `usage`、`modelUsage`、`subtype` だけを読み、`adopted` が無ければ `no-tool-call`（`The model did not call …`）で失敗する（コードの読み）。tool result（`errorResult`）で返るので `AssistantMessage` の失敗にならず、自動再開には影響しない。制限時に web query へ `result` が来るかは UNVERIFIED。

### 使用量制限の自動再開: 確かめていない点（最終確認 2026-11-07）

利用者に見えるものは [usage-limit-resume.md](../manual/en/usage-limit-resume.md)。日付は、ここに挙げた中で最新の観測（claude の実際の 5 時間の制限）の日で、ここに挙げる点はそれ以降も確かめていない。

- 代わりのサーバを相手に通しで動かしたのは glm（zai）の形だけで、VS Code の窓（VSCodium）と Web ホストで動かした。Codex の形は、テストでだけ確かめている。
- Claude Agent SDK の形はテストで確かめている。実際の制限での観測は、上の「claude の構造化された制限情報」の項の 5 時間の制限 1 件だけ（2026-11-07。`rejected` の使用量制限の event が失敗した result より先に届き、記録の `source` は `structured` で、セッションは自力で再開した）。週の制限、モデル単位の週の制限、再開の後の別の制限は未観測。構造化された情報が無いときは、文言が代わりになる。
- Codex が、ユーザーのメッセージを 2 つ続けて受け付けるかは不明。
- 再開の準備の間（`auto-resume sending` から run の開始まで）に、run を止める、またはシェルコマンドを実行する操作は、試していない。`/reload` の後の待機の復元は、ソースの読みだけで確かめている。
- 待機の間にタブを切り替えても待機が取り消されない点は、テストだけで確かめていて、動いている VS Code の窓では確かめていない。

**撤去条件**: 上の各点を、実際の provider か実機の VS Code の窓で確かめた時点。

### 再開・再読み込みの後の入れ子 call の行には「📄 Show diff」が出ない

tool が `ctx.executeTool()` で呼んだ call（codemode の script が呼ぶ `read` や MCP tool など）の行は、session の再開、WebView の再読み込み、画面に出ていない間に走った call の後も、親の結果 message の `nestedCalls` の記録（と、codemode の結果の `details.calls`）から戻る（[ui-guide.md](ui-guide.md) の「入れ子 call の行」）。戻った行には入れ子の「📄 Show diff」が付かない。`rebuildToolCheckpointMapFromHistory` が message 中の tool call だけを checkpoint と対にするため、host の map に入れ子 call の id が無い。記録の引数は大きいと省かれる（1 call 8 KiB、1 つの親につき計 32 KiB を超えた分）ので、変更系かどうかと path を行から決められない call もある。入れ子の edit を戻したいときは、下部の checkpoint バーや tree の ◉ から checkpoint を開く。

**撤去条件**: 再構築で、記録の変更系 call（引数が残っているもの）の id を、model の call と同じ区間の checkpoint と対にする。記録は呼んだ call の `id`、tool 名、引数（大きいと省略）、状態、所要時間、error を持つ（結果は含まない。pi の `NestedToolCallRecord`）。記録が WebView まで届くことは確かめた（`src/chat-panel-provider-history-nested-calls.test.ts`）。引数を省かれた call は対にできない。

### codemode の行は、script の実行中に表示し始めた面には、次の `publish` まで出ない

最終確認: 2026-12-19（VSCodium 1.140 の dev host で、待機の途中に Reload Webviews した面は、script が終わるまで block が出なかった。reload の前に終わっていた `read` の行も出なかった）。

codemode の script が、起動中の MCP namespace の tool を呼んで待っている間、その call の行（`<親の id>/?` の `running`）は、pi が出す部分結果（`tool_execution_update`、webview では `tool_delta`）の `details.calls` にしか無い。pi は待機の間には `publish` せず、呼び出しの開始・終了と script の終わりで出す。host は tool event を、その session を表示する面にだけ post する（`hasSurfaceForSession`）。そのため、script の実行中にその session のタブへ切り替えた面、window を開いた面・リロードした面は、次の `publish` まで待機中の行を受け取らない。それまでに実行済みの call の行も同じで（途中から表示した面は、それより前の event を受け取らない）、次の `publish` の table の解決済みの行が、実行済みの行も出す。待機の前から表示していた面は、`publish` の時点で行を受け取る（[ui-guide.md](ui-guide.md) の「入れ子 call の行」）。

**撤去条件**: pi が待機の間にも部分結果を出す、または、session を表示し始めた面に、host が実行中の tool の最新の部分結果を送る。

### trust store の path の大小: pi CLI と pi-studio で一致のさせ方が違う（Windows。2026-11）

pi の trust store（`~/.pi/agent/trust.json`）は、フォルダの path を `canonicalizePath(resolvePath(cwd))`（`packages/coding-agent/src/core/trust-manager.ts` の `normalizeCwd`）にして key にする。`canonicalizePath` は `fs.realpathSync` で、Windows では入力の大小を保つので、同じフォルダでも `C:\proj` と `c:\proj` は別の key になりうる。pi 1.5.0 以上の store は Windows で key を大小に関係なく引き（drive 文字もフォルダ名も）、一致する key が複数あれば file の中で先の 1 つを返す。`set` は大小違いの key を全部消してから書く。pi-studio は store で書き、読むときは trust.json を自分で読む。信頼の判断は drive 文字の 2 つの綴りだけを同じフォルダとして引き、「信頼しない」の判断は大小に関係なく（pi 1.5.2 の `pathsEqual` 相当で）引く（`src/project-trust.ts` の `readTrustFile`。[design-notes.md](design-notes.md) の「Project Trust: drive 文字の 2 つの綴りで trust を引く」）。store の `getEntry` では、同じフォルダの 2 つの綴りが食い違うときに「untrust が勝つ」を決められないため。残るのは次の 4 つ。

- 1.5.0 より前の pi CLI は自分が引く綴り（`sessionManager.getCwd()`。新しい session では CLI を起動した shell の cwd）しか読まない。pi-studio が `c:\proj` で保存した判断は、`C:\proj` で引くその CLI では見つからず、CLI がもう一度確認する
- 1.5.0 より前の CLI で「Trust parent folder」（`C:\` 側の親 = true、`C:\proj` = 削除）を選ぶと、CLI は自分の綴りの子しか消せず、pi-studio が保存した `c:\proj` の false が残る。pi-studio は深い方の false を採るので未信頼のまま。1.5.0 以上の CLI は子のすべての綴りを消すので、pi-studio でも信頼される（`src/project-trust.test.ts` で固定）
- 同じフォルダの 2 つの綴りが食い違う既存の trust.json（それぞれを別の綴りで書いた履歴から生じる）では、1.5.0 以上の CLI は file の中で先の key（store が書くと key は並べ替えられ、大文字の drive 文字が先になる）に従い、pi-studio は未信頼とみなす。両者の判断が分かれる
- フォルダ名の大小（`C:\Proj` と `C:\proj`）は、pi-studio は信頼の判断を読むときには一致させない。NTFS はフォルダごとに大小を区別する設定がありうるので、信頼を別のフォルダへ広げない。「信頼しない」の判断は一致させる。一致させないと、1.5.0 以上の CLI が大小の違う綴りで「信頼しない」を保存したとき（CLI は大小違いの key を先に全部消す）、gate off の pi-studio は保存を見つけられず信頼済みにし、CLI より緩い向きに分かれる。1.5.0 以上の CLI はどちらの判断も一致させる。pi-studio の `/trust` は store の `set` で書くので、フォルダ名の大小だけが違う key も消す（信頼の読みとは扱いが非対称）

未確認（人）: pi CLI が実際に記録する大小。CLI が書く綴りは CLI を起動した shell の cwd の綴りで決まる（外部 terminal の cwd は `C:`、VS Code の integrated terminal の cwd は `c:` が多いと推測するが未観測）。普段の shell で `node -e "console.log(process.cwd())"` を実行して先頭の綴りを見れば決まる。pi-studio の判定には影響しない（2 つの綴りで引く）。食い違う trust.json が利用者の環境に実在するかも未確認。

ユーザ向けの記述は [security.md](../manual/en/security.md#a-folder-i-trusted-in-the-pi-cli-shows-as-untrusted-in-pi-studio-windows) の同名の項に置いた。

**回避策**: pi-studio で未信頼と出たら、pi-studio で `/trust` をやり直す（同じフォルダのほかの綴りの key が消え、食い違いも解消する）。CLI で未信頼と出たら CLI の確認に答える。

**撤去条件**: upstream の store が同じフォルダの食い違う entry を untrust に寄せるか、entry をすべて返す API を持つこと。pi 1.5.0 以上の store は drive 文字の大小を除くが、大小違いの key のうち file の中で先のものを採るので、pi-studio は untrust 優先を保つために trust.json を自分で読んでいる。この読みは上の条件が成り立った時点で撤去できる。フォルダ名の大小を同一視する upstream の意味を受け入れるなら、その判断も要る。

### cache warming のラベルは、判断による停止と失敗した refresh をその場では出さない

status bar の `cache:` ラベル（[ui-guide.md](ui-guide.md) の「下部ステータスバーの cache warming ラベル」）は session の event で更新する。pi の warmer が `cache_warming_decision` の判断（期待される節約が閾値未満、拡張による上書き）で止まる場合と、refresh が失敗して schedule だけが進む場合には、session event が無い（`cache_warming_decision` は拡張の event で、`session.subscribe` には届かない）。ラベルは次の境界（`turn_end`、`agent_settled`、成功した refresh）まで古い schedule のままで、予定の時刻から 60 秒たつと消える。`idle` mode で小さな context の session は、最初の判断で止まりやすい。

**撤去条件**: pi-studio 内部の拡張 factory を registration table に足して `cache_warming_decision` を購読し、判断の後（macrotask を 1 つ遅らせる）に `pushState` を呼ぶ。table への追加は child policy と `registration-table.test.ts` に及ぶので、判断待ち。

### webview が足した局所の notice は、次の `history` で消える（受容。2026-10）

`/bash` / `/bash!` を command なしで打ったときの使い方と、引数を取らない built-in command に引数を付けたときの「実行しなかった」notice は、webview の `SessionBridge`（`src/webview/agent-proxy.ts` の `addLocalNotice`）が `state.messages` に足し、`requestRender` で描き直す。host の session には書かれないので、host が次に push する `history`（turn の終わり、session の切り替え、再読み込み）が `state.messages` を置換した時点で消える。host 発行の `notice` kind と同じ性質で、transcript や session file には残らない。

**撤去条件**: 局所の notice を host へ送って session の custom entry にするか、webview が `history` の置換後に局所の notice を足し直す形にする判断が下りた時点。

### Web ホストの警告の保留が残す形（ソースからの推論を含む。2026-11）

Web ホストは、services の組み立てが出す警告（未信頼フォルダ、workspace が弱めた設定、access rules の確認、効かない access rules の警告の 4 つ）を、出した操作（ページの `init`、`reloadSession`）が終わるまで保留し、`init` を終えた面へ送る（[design-notes.md](design-notes.md) の「守りの toggle の scope」）。次の形は残る。証拠の水準は項目ごとに書く。

- 最初の services の組み立ての中で出るほかの通知（子セッションのプロファイルの誤り、拡張の `session_start` の中の `ctx.ui.notify`、MCP のサインインのリンク）は保留せず、出た時点で送る（`pi-studio-web-host/src/web-chat.ts` のコメント「Other notices are sent when raised」）。ページは `history` で会話を置き換え、最初の `init` は `history` を 2 回送るので、これらは 2 回目の `history` の前に届くと消える（推論。検証用の fixture がこれらを出さないので、実行では見ていない）。
- 猶予期間に再接続したページが `init` を送る前に、動いているセッションが出した通知は、その後の `init` の `history` で消える（推論）。
- 拡張の Open in Browser のページが始めた `/reload` の再生成では、ページ由来の通知（`noticeToBrowserOrigin`）が再生成の `history` より前に届いて消えうる。拡張のページは `reload` を送れる（`src/browser/policy.ts` の `EXTENSION_ROUTE_KINDS`、`EXTENSION_BUILTINS`）（推論。実行では確かめていない）。
- Open in Browser のページには、このうち未信頼フォルダと弱めた設定の 2 つの警告が届かない。拡張は同じ警告を `vscode.window.showWarningMessage` のトーストで出し（`chat-panel-provider.ts` の `maybeWarnUntrustedProject`、`maybeWarnWeakenedToggles`）、ページへは送らない（ソースで確認。Web ホストとの差）。上の「ブラウザで開く」の「VS Code の面から始めた実行の通知は、ページに出ない」（D10）と同じ型で、起動時の services の組み立ての警告もこれに当たる。
- `init` を一度も送らない面（ページではない WebSocket のクライアント）が接続している間は、保留した警告は送られず、その面も受け取らない。console にも出ない（`web-chat.ts` の `flushHeldWarnings` の JSDoc。ソースで確認）。実ページは接続の直後に `init` を送るので、実害は検証用の driver に限られる見込み（推論）。
- `/reload` の窓が止まる（`shutdown("reload")` か `createMainSession` の await が終わらない）と、その窓の警告は送られない。窓を数える counter は 1 つなので、以後の窓の警告も、止まった窓が閉じるまで届かない（`holdWarnings` の JSDoc。ソースで確認。実行では見ていない）。

**撤去条件**: 未定。最初の 3 項目は、保留をほかの通知にも広げるか、ページが `history` の置換後に通知を残す形にするかの判断が要る。前者はほかの通知の時期も変える（起動中のサインインのリンクを隠す懸念があるが、そのような処理があるかは未確認）。最後の 2 項目は、窓の終わりが来ないときと、`init` を送らない面の扱いを決める時点。

### `itemPicker` は上の overlay の下に描かれ、custom の更新は上に開いた入力欄の focus を奪う（ソースからの推論。2026-10-29）

`itemPicker`（bottom sheet。拡張の select dialog と、tree から呼ぶ選択）は `z-index: 250` で、`OverlayCustom`（300）、`OverlayFilePreview`（310）、`OverlayInfo`（320）、`OverlayInput`（325）、`OverlayConfirm`（330）の下に描かれる。キーは document の keydown を通らず、host からの `relay_key` を `routeRelayKey` が `itemPicker` に渡す（モーダル overlay が開いていても先に渡す）。そのため、これらの overlay が開いている間に `itemPicker` が開くと、picker は隠れ、キーだけが picker に届く見込み。

もう 1 つ。`OverlayCustom.updateContent` は、webview が focus を持っている間、見えない `imeInput` に focus を戻す。`OverlayInput` は custom の上に描かれるので（[design-notes.md](design-notes.md) の「overlay の重なりとキーの順を、描画の上からそろえる」）、入力が開いている間に custom が更新されると、入力欄の focus を奪い、以後のキーは `imeInput` から custom の keydown の listener に届いて host へ送られ、入力欄に入らない見込み（Esc は document の keydown が入力に渡すので取り消せる）。どちらも CSS の規則、DOM と focus の分岐、keydown の連鎖からの推論で、実ブラウザでは確かめていない。

**撤去条件**: `itemPicker` の段を決めて描画と `relay_key` の順をそろえることと、custom の更新が、上に別の overlay が開いている間は focus を戻さない形にすることを決める時点。

### 設定パネルの組の行は VS Code の設定を順に書く（受容。2026-11）

VS Code 設定には複数のキーを一度に書く手段が無いので、組の行（`src/settings-panel/model-pair-controller.ts` の `writeModelPair`）は provider、model、thinking の順に書く。書いている間の短い時間は半端な組が見える。shellReview は、この間に走った bash の review が失敗しうる。途中で失敗したら書けたキーを戻すが、書く途中の時間は短くできるだけで無くせない。QuickPick のコマンドも同じ順に書き、途中で失敗しても戻さない。

パネルの操作は `SettingsPanelMessages` が 1 つずつ実行するが、QuickPick のコマンドの書き込みはその列に入らない。両方を同時に使ったときの順序は保証しない。既定モデルの組も同じで、`selectDefaultModel` が `writeDefaultModel` から `runSetterWrite` を呼ぶとき、共有の SettingsManager のエラーを読み出して消すので、パネルの書き込みと重なるとエラーの報告が混ざりうる。

**撤去条件**: VS Code に複数のキーを一度に書く API ができた時点。QuickPick の順序は、両方の書き込みを同じ列に入れた時点。

### 設定パネル: テキスト・数値・複数行の入力の確定で、パネル全体を作り直す（ソースからの推論、測っていない。2026-11-13、未修正）

設定パネルのテキスト、数値、複数行（引数の一覧）の入力欄は、`change`（フォーカスが外れたとき。テキストと数値は Enter でも）で `write()` を呼ぶ（`src/webview/settings-panel.ts` の 1085・1110・1228・1254 行）。`write()` は送信の前に `render()` を同期に呼び、`render()` は `this.el.textContent = ""` でパネル全体を作り直す（452〜465 行）。数値の検査に通らないときも `render()` を呼ぶ。このため、値を入力した直後にパネルの別のボタンや入力欄を押すと、押した要素が mousedown と mouseup の間に作り直され、その `click` やフォーカスが失われうる。Session Dashboard の入力欄で測った形（[design-notes.md](design-notes.md) の「inline の入力欄は、1 回の編集で最大 1 回だけ確定する（2026-11-13）」）と同じである。

- 設定パネルで実際に `click` やフォーカスが失われるかは測っていない（推論）。測っていないので、ユーザ向けの troubleshooting には置いていない。

**撤去条件**: 設定パネルで実際に測り、失われるなら確定の中での全体の作り直しをやめた時点、失われないならこの項目を消した時点。

### スキル `pi-studio-env` の `check` が、pi の nested linked worktree の規則を再現しない（2026-11-10、未確認・未修正）

pi の `loadProjectContextFiles`（`pi/packages/coding-agent/src/core/resource-loader.ts`）は、nested linked worktree の中では、main repository の context file を飛ばす（`findShadowedContextFile`。worktree 自身のファイルがある場合）。`src/env-skill/context-files.ts` の `discoverContextFiles` はこの規則を再現していない（関数のコメントに「Not modelled: pi's skipping of the main repository's file inside a nested linked worktree.」と書いてある）。該当する配置では、`check` は pi が読まないファイルのブロックを列挙し、生成した文面と比べる。実害（誤った「最新」の判定や警告）の程度は確かめていない。`check` の出力末尾の「Not scanned」にも、この点は書かれていない。

**対処**: nested linked worktree で `check` を使うときは、出力に出たファイルを pi が読むか、`resource-loader.ts` の規則と照らして確かめる。

**撤去条件**: `discoverContextFiles` に同じ規則を足す（git の共通ディレクトリを辿る処理が要る。スキルは standalone の bundle で pi のパッケージを import できないので、規則を再現する形になる）か、出力の「Not scanned」にこの点を書く。

### 子 session の環境プリアンブルは、shell を VS Code の `pi.shellPath` から解決する（2026-11-10、未確認・未修正）

main session の `local:env-preamble` は、bash tool が実際に使う shellPath（`getEffectiveShellPath`）で shell の行を作る。子 session の登録は `getChildExtensionEntriesReader`（`src/core/chat-core.ts`）を通り、その引数は `extensionPath`、`sessionCwd`、`stopGraceSeconds`、`timeoutSeconds`、`getInheritedChildEntries`、`worktreeBindings`、`accessRules`、`sharedHost` だけで、`getEffectiveShellPath` も `globalStoragePath` も渡らない。そのため子の `local:env-preamble` は、`resolveConfiguredShellPath` で VS Code の `pi.shellPath` から shell を解決する（`src/extensions/env-preamble.ts` の `resolveShellPath`）。`~/.pi/agent/settings.json` に shellPath があり、VS Code の設定が空のときだけ、子の shell の行が、子の bash tool が使う shell とずれうる。子の bash tool が実際に使う shellPath は確かめていない。`local:shell-guard` と `local:workspace-sandbox` の子の行も同じ形である（`ShellGuardOptions` の doc comment が、子では VS Code の設定に fallback すると書いている）。

**対処**: 子で shell を変える必要があるときは、VS Code の `pi.shellPath` にも同じ値を置く。

**撤去条件**: 子の登録にも `getEffectiveShellPath` を渡す（`getChildExtensionEntriesReader` の引数と、子の SettingsManager の `getShellPath` の取り方の確認が要る）。

### 触れたファイルの改行（`local:line-endings`）: 受け入れた制約（2026-12-10、受容。項目ごとに証拠の水準を書く）

今の形は [architecture.md](architecture.md) の「触れたファイルの改行（`local:line-endings`）」。利用者向けの説明は manual の [env-preamble.md](../manual/ja/env-preamble.md) にある。

- 通知はそのファイルに触れた assistant メッセージの後に入る（source で確認）: streaming 中の custom message は turn の終わりまで保留される（pi の `sendCustomMessage` が `_pendingCustomMessages` に積む）。同じ assistant メッセージの中の `read` と `bash`・`powershell` の書き込みでは、書き込みが通知を見ない。`edit` と `write` は通知に依らず改行を保つので、影響を受けるのは `bash`・`powershell` だけ
- transcript と画面の tool の表示は、`write` を変換する前の引数で出す（設計の読み。表示の経路は実行していない）: 変換後の値は `tool_result` の `input` とファイルのバイトに出る
- abort の後に遅れて出る `tool_result` が、同じ bundle を次に借りた子に通知を届けうる（未確認。`rules-directory` と同じ型で、`triggerTurn: false` なので run は増えない）
- bash・powershell の書き込み、UTF-16・binary・4 MiB 超・CR の単独のファイルは扱わない。この扱わないことは受け入れたもので、[not-implemented.md](not-implemented.md) にもある

**撤去条件**: 通知を同じ assistant メッセージの中で見せる手段が pi にできること、ツール表示が変換後の引数を出せること。どちらも今は無い。

### チャットのファイルリンク: パスの末尾の断片だけがリンクになり、名前一致で別のファイルを開くことがある

非 ASCII の文字、空白、`%VAR%`、`$VAR` を含むパスと、`detectPaths` の左境界の許可リストに無い文字（`=` など）の直後にあるパスは、末尾の断片だけがリンクになる（`see C:\Users\dev\ドキュメント\a.md` → `a.md`、`--file=C:\Users\x\a.md` → `Users\x\a.md`、`path=/home/x/a.md` → `home/x/a.md`）。断片は相対形なので `locateFile` の名前一致に回り、根の下に同じ名前のファイルが 1 件あれば確認なしで開く。それが意図したファイルと違うことがある。名前一致で開いたときは、ステータスバーに `Opened <根からの相対> (matched by name)` が出る。ユーザ向けの記述は [../manual/en/chat.md](../manual/en/chat.md) の「File-path links」と [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: そうしたパスの末尾の断片だけがリンクになり、名前一致に回ることがなくなること。

### チャットのファイルリンク: win32 では、`/` + 1 文字の最上位ディレクトリへのパスが開かない

win32 では、`locateFile` が `/x/...`（`/`、英字 1 文字、`/`）を MSYS 形のドライブ名として `x:/...` に変換する。変換したパスは名前一致に回さず、根の外なら `outside` にするので、根に `a/b.ts` があっても、チャットの `/a/b.ts` は `outside` の通知になって開かない。先頭が `/` だけのパス（`/tmp/x.md` など）を相対形の完全一致で試す段は、変換したパスには効かない。ユーザ向けの記述は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: 先頭の `/` を外した相対形で、完全一致を先に試すようになること。

### tool の結果の画像は、host から webview へ何度も送られ、pi-studio の側には大きさの上限が無い

画像を返す tool（`codemode` の `image()`、`read`、MCP の tool）の結果は、画像 block（base64）ごと host から webview へ届く。`translateSdkEvent`（`src/core/chat-core.ts`）が `tool_execution_end` を `tool_done` に、`message_start`・`message_end`・`turn_end`・`agent_end` を `chunk_start`・`chunk_end`・`turn_done`・`run_end` にして、message をそのまま送るので、1 回の run で同じ画像が複数回送られる。画像 1 枚を返す run を VS Code の webview で数えると（最終確認 2026-12-04）、画像のデータを持つ message が 7 件届く（`tool_done` 1、`chunk_start` 1、`chunk_end` 1、`turn_done` 1、`history` 2、`run_end` 1）。画像の無い run では 0 件。Open in Browser の WebSocket で送る回数は数えていない。履歴の再送（`pushMessages`）も、その branch のすべての tool の結果の画像を毎回送る。Open in Browser のページでは、同じ message が WebSocket を通る。pi-studio の側には、画像の base64 の大きさの上限が無い。大きさを抑えるのは pi で、`AgentSession` が tool の結果の画像を session に入れる前に（`tool_done` で送る画像も縮めた後のもの）、既定（設定 `images.autoResize` が true）では幅・高さとも 2000 px 以下、base64 で 4.5 MiB 以下に縮める（model に `inputLimits.images.resize` があればその値）。6,303,388 バイトの PNG を返す tool の結果は、`image/jpeg`・base64 3,913,904 文字で届く。縮めないのは、`images.autoResize` を false にしたときと、pi が画像の処理に失敗したとき（元の block のまま）である。pi の codemode には、script の出力（text と base64 の合計）が 16777216 文字を超えると script が失敗する上限もある。画像を `<img>` で表示するので、送る量に加えて webview の decode と DOM の分がかかる。

**影響**: 多数の画像を持つ session や、`images.autoResize` を false にした session では、run と reload が重くなりうる（重さは測っていない）。Open in Browser の WebSocket は、送り待ちが 256 MiB を超えた接続を切る（`src/browser/server.ts`）。ユーザ向けの記述は [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md)。

**撤去条件**: host が tool の結果から画像のデータを外し、webview が必要なときに取りに行く形になること。

## 関連ドキュメント

- [design-notes.md](design-notes.md) — 解決済み問題の経緯・設計判断の記録
- [architecture.md](architecture.md) — プロジェクト構造、ビルドシステム、SDK 統合パターン
- [extension-compat.md](extension-compat.md) — pi extension API の互換状況
- [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) — ユーザ向けの症状別対処
