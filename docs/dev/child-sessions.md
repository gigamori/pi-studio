# 子 pi セッション（サブセッション起動）

skill-fork の `context: fork` や taskflow の project / progress router のように、pi-studio の拡張が親と隔離した一時セッション（「子 pi セッション」）で LLM を回す仕組みと、その前提となる動的 provider の bridge、taskflow router のモデル解決をまとめる。

## 動的 API provider のバンドル pi-ai への bridge

pi-studio は起動時（runtime 生成直後）に、ModelRegistry へ登録された動的 API provider をこのバンドルの pi-ai registry へ複製する（`provider-bridge.ts` の `bridgeDynamicProviders`、`core/chat-core.ts` から呼ぶ）。

背景: `pi-ai` の `apiProviderRegistry` は module-local（`Symbol.for` 共有なし）。**静的にバンドルされた拡張**が import する pi-ai インスタンスと、ランタイムローダ（jiti / virtualModules）経由で読まれる ModelRegistry が `registerApiProvider` する pi-ai インスタンスは**別物**。このため `pi.registerProvider()` で登録された provider（例: `claude-agent-sdk` モデル）は、バンドル拡張の `complete()` / `stream()` から解決できず `No API provider registered for api: <api>` を throw する。

対処: ModelRuntime の公開列挙 API（`getRegisteredProviderIds()` + `getRegisteredProviderConfig(id)`。config が `api` / `streamSimple` を保持）を読み、**バンドル pi-ai 側に未登録の api のみ** `registerApiProvider` で複製（idempotent）。これにより、バンドル拡張がグローバルな `complete()` / `stream()` で呼ぶ LLM 呼び出しが、config 登録の provider の model（`claude-agent-sdk` 含む）でも解決できる。

`/handoff` と `/btw` は、この bridge に依らない。`/handoff`（`src/extensions/handoff.ts`）は `ctx.modelRegistry.complete()` を呼び、provider の解決と認証を `ModelRuntime` が request ごとに行う。このため、native 登録の provider（`pi.registerProvider()` に Provider オブジェクトを渡したもの。bridge は config 登録の provider だけを複製するので、対象外）の model でも動く見込みで（unit テストと source の読解による。実 provider では未確認）、key の無い provider の model を事前に断ることもしない。provider の解決や認証の失敗は、throw ではなく `stopReason: "error"` の応答で返る。S の要約も、同じ `ModelRuntime` を `session.agent.streamFunction` 経由で通る。bridge は残している（同梱のコードがグローバルな `complete()` / `stream()` を呼ぶ場合のため）。子セッションでの bridge の役割は確かめていない。`/btw` は、`syncHostProviders` で provider を同期した使い捨ての子セッションで動く（pi-extensions の `packages/btw/README.md`）。同梱される btw の `dist` がこの実装を含むことは、installed VSIX では未確認。

列挙 API を解決できない場合（pi 側 rename の検知）は silent にせず `console.warn`（`[provider-bridge]` prefix）を出し、あわせて session（再）構築単位で一度だけ警告トースト（`vscode.window.showWarningMessage`）を表示する（`warnBridgeGapOnce` / `resetBridgeWarn`、reset は `_doEnsureSession` の bridge 呼出直前、および `reloadSession` の `session.reload()` 直後）。map は実在するが entry の `api` / `streamSimple` が drift した場合は無音 skip（検知は `provider-bridge.test.ts` の smoke テストのみ）。

`/reload`（`reloadSession`、`core/chat-core.ts`）は SDK `session.reload()` を呼ぶ。これが内部で呼ぶ `resetApiProviders()` により、reload 後にバンドル側（graph1）の pi-ai registry から bridged entry が**失われることがある**（bridge の idempotent-skip 判定である `getApiProvider` が false に戻る）。これは **intermittent**（stale-ctx 依存）で、失うのは reload の session_start 再 emit による claude-agent-sdk 自身の再登録が stale ctx で skip された場合と推定される。`ensureSession` は既存 session がある間は early return してこの bridge を再実行しないため、失われたまま放置すると、グローバルな `complete()` / `stream()` を呼ぶ同梱のコードが「No API provider registered for api: <api>」で失敗しうる（module-graph-residual-gaps の G1/G2）。対処: `reloadSession` は `session.reload()` の直後に `resetBridgeWarn()` + `bridgeDynamicProviders(this.modelRuntime)` を再実行する（`_doEnsureSession` と同型・**冪等な safety-net**：失っていれば再登録し、失っていなければ no-op）。reset 直後に entry が失われていれば idempotent-skip に阻まれず、runtime 登録の新しい `streamSimple` closure がそのまま複製されるため G2（stale closure）も同時に解消する。確かめ方の経緯は [design-notes.md](design-notes.md) の「provider bridge: 公開列挙 API への移行と `/reload` 後の再 bridge」。

### なぜ pi-ai インスタンスが分かれるか（moduleCache 機構）

bridge / 再登録が必要になる根本は、host と拡張 / 子で `pi-ai` の module インスタンスが分かれ、api-provider registry（`streamSimple` を保持）が共有されないことにある。4 点で整理する。

1. pi の拡張ローダ(jiti 経由=CLI / 非バンドル時)は jiti の `moduleCache` を `false` で評価する([loader.ts:637](../../../pi/packages/coding-agent/src/core/extensions/loader.ts#L637)。`moduleCache` の既定は `true`、定義は [jiti types.d.ts:127](../../../pi/node_modules/jiti/lib/types.d.ts#L127))。このため拡張が import する `pi-ai` は host とは別インスタンスになる。
2. `pi-ai` の api-provider registry は module-local な plain `Map` で、`Symbol.for` / globalThis 等の cross-realm 共有を持たない（[compat.ts:104](../../../pi/packages/ai/src/compat.ts#L104)）。よって module インスタンスごとに別の Map になる。
3. 結果として Map#1(host が `registerApiProvider` で埋める)と Map#2(拡張 / 子が引く)が分離し、Map#2 未登録の api を invoke すると [compat.ts:250](../../../pi/packages/ai/src/compat.ts#L250) が `No API provider registered for api: <api>` を throw する。
4. 例外として、埋め込み module を使う実行（Bun / Node SEA の compiled binary、同梱の Node distribution。`usesEmbeddedModules`）では `moduleCache:false` でも `virtualModules` でバンドル済みパッケージを供給する（[loader.ts:632](../../../pi/packages/coding-agent/src/core/extensions/loader.ts#L632)。この経路の共有挙動は未検証)。

## 子 pi セッションの実装方針 — in-process（道2）、child process spawn は不採用

拡張が親と隔離した一時セッション（"子 pi セッション"）を必要とする場合（例: skill-fork の `context: fork`、taskflow の project/progress router）、**in-process 隔離 AgentSession（道2）** で実装する。子 pi セッションの起動に `child_process.spawn("pi", …)` は使わない。選定理由は [design-notes.md](design-notes.md) の「子 pi セッションに in-process を選ぶ」にある。

### 方式の概要

道2 の共通実装は **`@gigamori/pi-child-session-core`**（`pi-extensions/packages/child-session-core`）に一本化されており、subagent / skill-fork / taskflow router はその薄いアダプタになっている。low-level の `createAgentSessionServices` + `createAgentSessionFromServices`（`@earendil-works/pi-coding-agent`）で**子セッション自身の ModelRegistry** を持たせて起こす。subagent / skill-fork は core の run scope で `session.prompt(task)` の決着と停止確認を扱う（未確認なら grace で待機を切り上げる）。taskflow router はこの run scope を使わない。

- **services 構築**(core `getChildServices`): `noExtensions` / `noPromptTemplates` / `noThemes` と、既定の `noSkills` で子の自力 discovery を止め、skill は呼び出しごとの `loadSkills: true` を渡した子(subagent の子だけ)が親と同じ discovery で読み、**宣言で選択された拡張だけ**を `additionalExtensionPaths` / `extensionFactories` で限定ロードする。agent / router の spec は `appendSystemPrompt` で渡す。services は `(cwd, systemPrompt, 宣言拡張, projectTrusted, loadSkills)` でキャッシュ（`buildChildServicesKey`）。subagent・skill-fork・taskflow の Agent tool は `lease: true` で取り、子を終えた後に `releaseChildServices()` で返す。使用中の bundle に同じキーの要求が来ると別の bundle を作るので、並行する子は別々の extension runtime を持ち、直列の子は 1 つの bundle を再利用する([known-issues.md](known-issues.md) の `bindCore()` last-writer-wins)。
- **拡張の選択**(core `selectExtensions`): 宣言(agent def / fork SKILL.md の `extensions:`)×環境既定セットで決まる。pi-studio では registration table の include 行に、親が読む第三者拡張(settings `packages` と top-level の local 拡張)を足したもの(`getChildExtensionEntriesReader` → `childExtensionsProvider`、`defaultAll: true`=親 parity。宣言は絞り込みのみ)。第三者拡張は、services を作るたびと plain な `/reload` のたびに `resolveInheritedChildEntries`(`core/chat-core.ts`)が、メインと同じ trust 判定済みの `SettingsManager` で `buildInheritedExtensionEntries`(core)を呼んで解決し、`inheritedChildEntries` に置く。registration table はこれを `getInheritedChildEntries` で受け取り、subagent tool と skill-fork は子を作るたびに読み直す(`childExtensionsProvider`)。開いているセッションは作成時の subagent tool を持ち続ける(pi の `AgentSession` は `customTools` を作成時にしか受け取らない)ので、固定の配列で渡すと plain な `/reload` で足した拡張が開いているセッションの子に届かない。table のどの行とも id が重なるものは捨てる(`excluded-self` の subagent、`excluded-config` の mcp、同梱 package の重複を子に入れない)。top-level の拡張の id は、その entry を package の `package.json` が `pi.extensions` で宣言していれば package 名で、単一 file や宣言の無い entry は `local:<名前>`(core `buildInheritedExtensionEntries`)。そのため `extensions/subagent/` に置いた同梱 package のコピーも table の行と重なって捨てられ、`local:dist` として子に入ることはない(`src/extensions/inherited-child-entries.integration.test.ts`)。例外が 1 つある: table の `local:system-prompt-editor` は package 名(`@gigamori/pi-system-prompt-editor`)と一致しないので、`extensions/system-prompt-editor/` に置いたコピーは package 名の id になり、table に当たらず捨てられないで子に渡る(実物の core と table で実測)。untrusted な workspace では project 設定の package は解決されない。親が読む第三者拡張も子の catalog に含めるのは、親の model が第三者拡張の virtual model のとき、子がそれを解決できるようにするため。CLI も継承する: 親が settings から読む `packages`(project のものは trust 済みのときだけ)と top-level の local 拡張を、親の trust で `buildCliChildExtensionCatalog`(core)が解決し、`defaultAll: true` で渡す。subagent 自身・mcp・todolist・btw・claude-agent-sdk(`CLI_CHILD_DECLARED_ONLY_IDS`)は catalog entry に `declaredOnly` を付けて既定セットから外し、`extensions:` で名指ししたときだけ読む(claude-agent-sdk は pi-studio では既定で子に渡す点が異なる。下記「claude-agent-sdk 行」)。tools の WebSearch / WebFetch で SDK を自動で足す処理は、SDK が `declaredOnly` の catalog では、省略された宣言を「既定セット+SDK」にする。`-e` の拡張は settings に無いので継承されず、`-ne` で起動した親でも子は settings のセットを受け取る(拡張に渡る `ExtensionAPI`・`ExtensionContext` に、読み込まれた拡張の一覧や `-ne` を知る手段が無い。pi 1.10.0 の `core/extensions/types.ts` で確認)。spawner 自身の package は常に自己除外(recursion guard)。不明 id は結果テキストに warning として出す(silent drop なし)。**例外**: catalog entry が `mandatory: true`(決定18、下記)を持つ場合、宣言による絞り込み(明示の `extensions: []` を含む)を突き抜けて union される(詳細は下記「決定18」節)。
- **tools**（core `buildToolClampAllowlist` / `resolveDeclaredDenylist` → `applyToolClamp`）: `resolved = (tools ?? 子 registry の全 tool) − disallowedTools`。宣言なし＝全 tool 継承（builtin 8 種＋ロード済み拡張 tool。ただし exposure が `codemode`・`deferred`・`hidden` の tool は継承しない。子には codemode も `tool_search` も無く呼べないため。denylist だけの宣言も同じ基底を使い、明示した allowlist の名前は exposure に関わらず有効）、`[]`＝tool ゼロ。clamp が宣言を解決した子（allowlist〔空を含む〕、または空でない denylist）は記録され、`isToolDeclaredChild(sessionManager)` で読める（下記「MCP と tool を宣言した子」）。宣言の**エントリ解釈**は決定19・決定20（下記）で CC 互換になっており、`tools:` / `allowed-tools:` の生文字列は `buildToolClampAllowlist`、`disallowedTools:` / `disallowed-tools:` の生文字列は `resolveDeclaredDenylist` を、それぞれ clamp に渡す前に必ず通す。
- **model**（core `resolveModelCascade`）: 宣言 model → agent model → `ctx.model` を解決レベルで cascade。各宣言は**単一値ではなく順序付き fallback list**（YAML 配列 or カンマ区切り文字列。単一値は長さ 1 のリストと同義）で、リスト内の各候補も alias（`opus` 等）→ exact → prefix 最新の順で解決レベル cascade する（present だが解決不能な候補は即 fallback せず次候補へ）。prefix 比較では bracket variant（`[1m]` 等）の数字を無視し、同点は短い id（base）が勝つ。空リスト（`model: []`）は宣言なしと同義（`tools:`/`extensions:` の decision 17「空＝ゼロ」とは異なる——model は許可集合ではないため次段へ fall through）。宣言リストが非空で全滅した場合は `ctx.model` へ fallback しつつ fail-visible warning を出す（consumer の warnings 面、後述）。subagentのLLM-facing `effort`はこのcascadeより前に、hostが設定したmodel＋thinkingの原子的candidate列をchild registryへ記載順に解決する。provider指定candidateはそのprovider外へfall throughしない。明示effortが全滅した場合はagent／parent modelへ降格せずerror、effort省略時にparent modelもなければchild session defaultを使い`child-default`として記録する。

  skill-fork も同じ execution profile を consumer として受け取る（SKILL.md / agent def の frontmatter `effort:`）。ただし解決失敗時の扱いは subagent と非対称で、skill-fork は fail-closed にせず warn して `ctx.model` へ降格する。pi-studio 側の配線: 9 キーの読取と検証は `src/child-session-profiles.ts` の `readChildSessionExecutionProfiles()` 一箇所で、`ChatCore.resolveChildSessionProfiles()`（`src/core/chat-core.ts`）が**唯一の解決点かつ唯一の通知点**。そこから subagent tool の `executionProfiles` と、`ExtensionRegistrationDeps.executionProfiles` 経由で `skillForkOptions()` の両方へ流れる。consumer ごとに parse すると同じ設定ミスが 2 回通知されるため、parse を共有し、通知はエラー集合が変化したときだけ出す。解決は `pi.subagent.enabled` に依存しない（キーが `pi.childSession.*` であり skill-fork は自身のトグルで動くため）。`scripts/check-config-reads.cjs` の check C が、キー読取が `child-session-profiles.ts` の helper 経由であること、および通知点が 1 つであることを検査する。

- **`delegation_contract` が返す設定**: observe と resolve の `settings`・`explicitModels`・`constraints` は、今の `subagent` ツールを作ったときの値（`ChatCore.buildSubagentTool` が 1 回読む `DelegationInputs`）。保存しただけで `/reload` していない設定は、起動と同じく、まだ効いていないものとして返す。

- **永続化**: 親セッションにファイルがあれば、子は `dirname(親ファイル)/subagents/` へ永続化し lineage を残す（後述「セッション系譜の永続化」）。in-memory 親は in-memory 子。

### delegation_contract（観測用の tool）

読み取り専用の `delegation_contract` tool は、`pi.subagent.enabled` に関わらずメインセッションごとに登録される（`ChatCore.createSessionFromServices` が `createDelegationContractTool` を渡す）。子は起こさず、実行も有効にしない。利用者向けの要約は [subagent.md](../manual/en/subagent.md#delegation-contract-observation)。

- **native route**: observe は route を `available` か `unavailable`（理由つき）で返し、有効な子のモデル設定、制約（`constraints`）、revision を添える。`unavailable` になるのは、`pi.subagent.enabled` が off、子のモデル設定が不正、実行中のセッションに呼べる `subagent` tool が無い、のいずれかで、reason がどれかを示す。許可の状態は公開せず、CLI の route も載せない。拡張に `tool_call` handler があるか（taskflow のものなど）、拡張のロードに失敗したかは答えを変えない。拒否は呼び出しの境界で呼び出しごとに決まり、その呼び出しの結果として返る。
- **skill**: `subagent` tool が起こす子は、メインと同じ discovery で skill を読み、契約は `constraints.skills: "enabled"` と報告する。skill-fork、taskflow の `Agent` tool、`/btw` の子は skill を読まない。
- **resolve**: 子も拡張も起こさない。route が `available` の間、その resolution reference を `subagent.expectedResolution`（parallel・chain では各項目）に渡せる。`unavailable` の間は同じ reason で `blocked` を返す。launch の時点で、今の設定と実行中のセッションの tool の有無を読み直す。reference は不透明な値で、`/reload`・ウィンドウの再読み込み・再起動・セッションをまたいで有効。
- **`stale` になる条件**: 承認したモデルが使えなくなった、承認した thinking の水準を支えなくなった、今の設定が許さなくなった、のいずれか。thinking の水準を固定した binding を設定が許すかは `pi.subagent.explicitModels` で決まる。
  - 設定あり: モデルが使えて水準を支える間は有効で、かつ channel がモデルを覆う（`"registry"` は使える全モデル、配列は列挙したモデル）か、ある effort 水準の設定モデルがそのモデルに解決される。`pi.childSession.model.<level>Thinking` の値を変えても、channel がモデルを覆うまま effort 水準のモデルを入れ替えても `stale` にならない。channel を外したとき（同じモデルと thinking を名指す effort 水準が残る場合を除く）、または配列も effort 水準もモデルを覆わなくなったときに `stale` になる。
  - 空（既定）: effort 水準の設定モデルと thinking が承認したものである間だけ有効。
  - 親の thinking の水準を引き継ぐ binding は、子の最初の model request の前に親の水準が変わっても `stale` になる。
- **`request.thinking`**: resolve は、`model` か `effort` に並べて任意の `request.thinking`（`off`・`minimal`・`low`・`medium`・`high`・`xhigh`・`max`）を受け取る。LLM が渡してよいのは、利用者が名指しした水準と、従っている指示（skill の execution profile など）がモデルや effort と組にした水準だけで、自分で水準を選ばない。受け付けるのは `pi.subagent.explicitModels` が設定されている間だけで、channel が空なら `blocked`。子の水準は effort 水準の設定値や親の水準ではなく、その値に固定される。モデルが水準を支えなければ `unavailable` で、別の水準には変えない。`subagent` tool 自体に `thinking` 引数は無い。この形で解決した reference は単独で渡す（同じ呼び出しに `model` や `effort` を足すと `stale`）。observe の `requestFields` が、その build が受け付ける request の項目を並べる。`thinking` が無い build は `request.thinking` を受け付けない。保存した thinking では解決できても `request.thinking` では解決できない effort は、保存した設定を直すのではなく override を変えるか外すよう、エラーが求める。
- **固定した子**: 承認した provider の登録（stream の実装と接続設定）を、子にロードされた拡張が置き換えると、子は `stale` で止まる。承認したモデルの価格・context window・出力上限などが実行中に変わっても止まらない。V2 の list の認可は、host の snapshot にある literal の id と provider を使い、使えない catalog の項目には reference を出さない。固定しない呼び出しは model-spec による解決のままで、V2 の exact-identity の認可の保証は付かない。固定した呼び出しは既存の provider-payload hook を実行し、metadata の変更を含む payload の変更を送信前に拒否する。未対応の payload の形は、飛ばさず block する。この guard は provider が before-send の payload callback を守ることを前提とし、リモートでの実行の証明ではない。provider が報告する `responseModel` は名目上のメッセージのモデルと別に保持し、不一致を確かめる。
- API、evidence の項目、virtual model の制限、headless での可用性は、[subagent の README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#published-delegation-v2-contract) が定める。

### childPolicy の判断基準（子へ流すか / 子 gate を付けるか）

pi-studio の registration table（[`extensions/index.ts`](../../src/extensions/index.ts)）各ローは `childPolicy` で子セッションへの伝播を決める。既定は親 parity（`include`）。gate するのは以下の理由がある場合に限る:

- **trust は gate の理由にならない**: 子は親と同一 cwd・同一 workspace＝同一 trust ドメイン。統一 Project Trust ゲート（`pi.projectTrust.requireExplicitTrust`。未信頼-by-default）の判定は親子で同一（子も親と同じ `getProjectTrust(cwd)` を見る）ため、子で新たな trust 面は増えない。
- **`excluded-config`（toggle で子 gate）**: 起動時に常駐プロセスを起こし、かつ tool clamp で無効化できない拡張。正典＝MCP: pi の組み込み MCP 拡張は mcp.json の server プロセスを起動して常駐させる（子では wrap が最初の `before_agent_start` で起動し、同じ services bundle の子はプロセスを共有する。lease により並行する子は別の bundle なので、それぞれが起動する）。tool clamp は tool 一覧を絞るがプロセスは上がった後で、clamp より後に登録された tool も絞れないので、ロード自体を止める extension 単位 gate（`mcp.enableInChildSessions`）が要る。tool を宣言した子の扱いは別の設定（下記「MCP と tool を宣言した子」）。
- **`include`（parity）で足りる例**: tools-yaml-dispatcher はロード時が `pi.registerTool` のみで spawn なし、tool invocation 時にのみ短命シェルを 1 つ spawn する。よって子への露出は dou2 tool clamp（agent def / fork の `tools:`／`disallowedTools:`）の tool 粒度で 0 コスト制御でき、extension 単位 gate は不要。
- **claude-agent-sdk 行（`include`）**: 子でも Web ツール（`claude_web_search` / `claude_web_fetch`）を使えるように、`pi.claudeAgentSdk.enabled` が on なら全部の子に既定で入る（CLI の `declaredOnly` とは意図して違う。宣言のない `general-purpose` でも使えるようにするため）。child 用の factory は `receivePrepareOnEvents: true` で作り、main 用の `webToolsPrepareHandle` は渡さない（渡すと子の controller が main の handle を bind し直す）。prepare / attach / gate / release は child-session-core の `createChildSessionWithWebTools` が子の services の event bus で行う。子の SDK 拡張が登録する provider は、そのあと `syncHostProviders` が host の config で登録し直す（`ModelRuntime.registerProvider` は再登録を merge し、throw しない）。ただし `streamSimple` など子の登録にもある関数の field は子のものを残す（下記「bridged / 動的 provider（claude-agent-sdk 等）を子セッションで使う」節の `syncHostProviders` の段落）。tools の WebSearch / WebFetch で SDK を足す処理（D9）の mode は、`childExtensionsProvider` が返す `readWebToolsMode`（VS Code の `pi.claudeAgentSdk.webTools`）で読む。main 側の仕組みは `src/web-tools-host.ts`。Web ツール以外の handler も子で動く：Claude モデルの子では `tool_execution_end` が tool-watch の custom entry を子のセッションファイルに書き、tool-watch の prompt note がその子の request に付く。`session_tree` / `session_compact` / `session_shutdown` は子の resident session を閉じ、`before_agent_start` は resident の base prompt を記録する。
- **rules-directory 行（`include`）**: 子にも main と同じ factory（`createRulesDirectoryExtension({ toolTrigger: true, supportClaudeRules })`）が入る。tool 契機の handler は captured `pi.sendMessage` で rule 本文を送る（同じ runtime を共有する子の間では、送信が最後に bind した子の session に届く。[known-issues.md](known-issues.md) の `bindCore()` last-writer-wins）。子を作る 3 つの経路（subagent・skill-fork・taskflow の Agent tool）がそれぞれ bundle を lease で取り、handler は同期で子の run の中（lease の期間内）に発火するので、送信はその子自身の session に届く（`src/extensions/rules-directory.integration.test.ts` の並行する子 2 つの test。lease なしの control では最後に bind した子に届く）。残る懸念: abort で prompt が決着した後にも実行中の tool の `tool_result` が出るなら、解放後に同じ bundle を取った次の子へ rule が届きうる（`triggerTurn: false` なので run は増えない。未確認）。
- **line-endings 行（`include`、`childMandatory: true`）**: 子にも main と同じ factory（`createLineEndingsExtension()`）が入る。`extensions:` を宣言した子と `/btw` の side session にも入る（`childMandatory`。`/btw` は mandatory の行だけを読む）。`tool_call` の handler は子自身の `ctx.cwd` を基準に、子の `write` の `content` を書き換える。通知は read・edit・write の `tool_result` の後に captured `pi.sendMessage(…, { triggerTurn: false })` で送り、rules-directory の tool 契機と同じ経路で同じ懸念が当てはまる。子を作る 3 つの経路（subagent・skill-fork・taskflow の Agent tool）がそれぞれ bundle を lease で取るので、並行する子の送信はその子自身の session に届く（`src/extensions/line-endings.integration.test.ts` の並行する子 2 つの test。lease なしの control では最後に bind した子に届く）。このテストが見るのは `getChildServices`（lease あり）で作った子で、subagent・skill-fork・taskflow の Agent tool をそれぞれ走らせたものではない（同じ lease の経路からの推論）。残る懸念: abort で prompt が決着した後にも実行中の tool の `tool_result` が出るなら、解放後に同じ bundle を取った次の子へ通知が届きうる（`triggerTurn: false` なので run は増えない。未確認）。同じ services を同時に走る複数の session が共有する host では、この factory を使えない。
- **nested-agents-md 行（`include`、`childMandatory` なし）**: 子にも main と同じ factory（`createNestedAgentsMdExtension({ worktreeBindings })`）が入る。子では子自身の cwd（`ctx.cwd`）を基準に「cwd より下」を決める。`childMandatory` を付けないのは、安全機構ではなく既定オフの補助だから。`extensions:` を宣言した subagent・skill-fork の子では、宣言で外せる（決定18 の突き抜けの対象にしない）。taskflow の Agent tool は、子の拡張を宣言で絞らずに host の include 行の factory をすべて渡す（`pi-extensions/packages/taskflow/src/agent-tool.ts` の `config.childExtensionFactories`、pi-studio の `includeEntries`）ので、トグルが on なら常に入る。`/btw` の side session は mandatory の行しか読まない（`pi-extensions/packages/btw/src/side-session.ts`）ので入らない。
  - 知らせ（read の `tool_result` の後に captured `pi.sendMessage(…, { triggerTurn: false })` で送る）は、rules-directory の tool 契機と同じ経路で、同じ懸念が当てはまる。lease で並行する子の bundle は別々なので、送信はその子自身の session に届く。この拡張には、rules-directory の `rules-directory.integration.test.ts` にある並行する子 2 つの送信先の test に当たるものが無い。残る懸念も同じで、abort で prompt が決着した後にも実行中の tool の `tool_result` が出るなら、解放後に同じ bundle を取った次の子へ知らせが届きうる（`triggerTurn: false` なので run は増えない。未確認）。
  - 止める経路（`tool_call` の block）は `pi.sendMessage` を使わない。止めた記録は block の結果を読む子自身の session の projection から導くので、この懸念の外にある。
- **`excluded-host-bound`**: host callback / UI を要し main 専用（kanban / auto-checkpoint 等）。
- **`excluded-self`**: subagent の recursion guard。

将来 tools.yaml が eager なロード時副作用（登録時に常駐プロセスを起こす等）を得たら、MCP と対称に `excluded-config` 化＋`EXTENSION_TOGGLE_KEYS` 追加を行う（subagent tool は services 再構築と `/reload` の両方で作り直されるため、Host の再起動は要らない）。

### MCP と tool を宣言した子（`pi.childSession.mcp.declaredChildren`）

子の MCP は registration row `@gigamori/pi-mcp` の child factory（`src/extensions/mcp-host.ts` の `createStudioMcpExtension({ context: "child", declaredChildren })`）から来る。subagent・skill-fork・taskflow の 3 経路とも、この同じ factory を table の include 行として受け取る。

- **起動**: 子は `bindExtensions` を呼ばないので `session_start` が来ない。wrap は自分の `before_agent_start` handler を pi の MCP 拡張より先に登録し、子の最初の `before_agent_start` で MCP 拡張の `session_start` handler を 1 回だけ呼ぶ。key は `ctx.cwd` と `ctx.isProjectTrusted()`。services bundle の子は 1 つの extension runtime を共有するので、起動は bundle ごとに 1 回で、2 つ目以降の子は登録済みの MCP tool を使う。並行する子は lease で別の bundle を持つので、子ごとに起動する。
- **宣言の記録**: `applyToolClamp`（`@gigamori/pi-child-session-core`）は、宣言を解決した子の `session.sessionManager` を `globalThis` の `Symbol.for("@gigamori/pi-child-session-core:tool-declared-children")` に置いた WeakSet に記録する（core の copy が複数あっても同じ記録を見る）。pi は同じ `sessionManager` を extension の `ctx.sessionManager` として渡す（実 `AgentSession` での同一性は `mcp-host.integration.test.ts` が確認）。記録は設定の値に依らず常に書かれる。core は設定を読まない。
- **`exclude`（既定）**: 記録された子では、wrap が起動を見送り（key は立てないので、後から来る宣言の無い子は起動できる）、子ごとに 1 回 `console.warn` を出す。さらに `tool_call` handler が、記録された子の `mcp__` で始まる tool と resource tool 3 つの呼び出しを block する。block が要る理由: bundle の cache key は cwd・systemPrompt・extension ids・trust で、宣言を含まない。skill-fork の `agent:` の無い skill は systemPrompt が空なので、宣言の違う skill が 1 つの bundle を共有する（並行する fork は lease で別の bundle になるが、直列の fork は共有する）。宣言の無い子が先に MCP を起動した bundle に denylist だけの子が来ると、その clamp は registry 全体を基底にするので MCP tool が active になる。block はこの呼び出しを止める（tool 自体は model の一覧に残る）。allowlist の子では clamp が MCP tool を外す。
- **`include`**: 記録を読まず、block も登録しない。宣言した子でも MCP を起動し、MCP tool は clamp の後に登録されるので宣言に関わらず active になる。ただし MCP が既に登録された bundle に来た allowlist の子では clamp が MCP tool を外す（bundle 内の順序に依る。manual では「あてにしない」と書く）。
- **値の経路と反映**: row の `buildFactory("child")` が `config.get<string>("childSession.mcp.declaredChildren") ?? "exclude"` を 1 回読み、`"include"` 以外は `exclude` として factory の closure に焼く。key は `EXTENSION_TOGGLE_KEYS` にあるので、`/reload` が変化を見て table を作り直し、その後に作る子から新しい値が効く。実行中の子と、`/reload` で破棄されない services bundle は古い値のまま。key は `scope: machine`（workspace の設定で子の tool 境界を緩められないように）。
- **効かないもの**: settings.json の `-builtin:mcp` は子に効かない（子の loader は `noExtensions: true` で settings の `extensions` を読まない）。main の builtin entry にも効かない。`pi.mcp.enabled` が settings.json を上書きするためで（[extension-compat.md](extension-compat.md) の「upstream の built-in 拡張」）、子の MCP を決めるのは `pi.mcp.enabled`・`pi.mcp.enableInChildSessions`・`pi.childSession.mcp.declaredChildren` である。`tools:` に `mcp__<server>__<tool>` を書いても、clamp の時点で registry に無いので unresolved として落ちる。
- **降格した tool の通知**: 引数名を provider に拒まれる `direct` の tool は upstream が `codemode` に下げ、子には codemode が無いので呼べない。wrap は子の `session_start`・`mcp_servers_change` の handler に渡す context の `ui.notify` を包み、upstream の降格の報告（level が `warning`、message が `DEMOTED_TOOLS_LINE` を含み、`codemodeLoaded()` が偽）を見分けて、`warn`（既定は `console.warn`）へ `DEMOTED_TOOLS_CHILD_NOTICE` を子ごとに 1 回出す。子の `ui` には upstream の報告をそのまま渡し、子の model には見せない。子は `ctx.sessionManager` で数え（`declaredChildren` の警告の `warned` とは別の集合）、`exclude` で skip される子と、`codemodeHeldOff`（main の型にしか無い）は関係しない。services bundle の子は起動を共有し、upstream の報告は起動 1 回につき起動した子の ctx を通る 1 度だけなので、wrap は報告を見たとき（報告の ctx の子と `running` の子）と、同じ起動のうちに後から `before_agent_start` を迎えた子に、まだ出していなければ出す。server が閉じる（`session_shutdown`、idle close）か別の key で起動し直すと、「この起動で報告があった」を消す。Restricted access の member の子は web-host の process で動き、`warn` の出先はその process の標準エラーで、拡張側の `RestrictedAccess` が出力の行を `Pi: Browser Access` の output channel へ写す。
- **後始末**: 子には `session_shutdown` が来ない（`terminateChildSession` は dispose しない）ので、bundle の破棄（skill-fork・taskflow は親の `session_start`、subagent は tool の作り直し）は MCP の接続を閉じない。代わりに wrap（`src/extensions/mcp-host.ts`）が bundle の動いている子を `before_agent_start` から `agent_settled` まで数え、全部が settled になって `CHILD_MCP_IDLE_CLOSE_MS`（60 秒。設定にはしていない）たつと upstream の `session_shutdown` handler を走らせて閉じる。次の子は起動し直す。経緯と残る点は [design-notes.md](design-notes.md) の「子セッションの MCP サーバを idle の猶予で閉じる」と [known-issues.md](known-issues.md) を参照。

### 決定18: host-mandated（`childMandatory`）— 宣言を突き抜けて子に必ず入れる

`extensions:` の絞り込み意味論（宣言済み = 既定セットの subset）には、子への安全機構の伝播という穴がある。`local:workspace-sandbox` / `local:permission-gate` / `local:protected-paths` はいずれも `id` が `local:` 形式で `childPolicy: "include"`（親 parity で既定オン）だが、子側の `extensions:` を明示宣言する agent def / fork SKILL.md はこれらを書き足すことがまず無いため、宣言のある子からは**黙って落ちる**（例: llm-wiki の ingest agent def は `extensions: "@gigamori/pi-llm-wiki"` を宣言しており、この子は workspace sandbox を失う）。

対処（propagation design §3.10（保守者の内部記録「dou2-extension-tool-propagation-design」）・決定18）: `ExtensionRegistration.childMandatory: true` を安全機構に付与する。付いているのは workspace-sandbox・permission-gate・protected-paths・`local:shell-guard`・`local:env-preamble`・`local:model-prompts`・`local:worktree-binding`・`local:line-endings` の 8 行。`local:env-preamble` は安全機構ではなく、環境の事実を子にも届けるための行である。`local:line-endings` も安全機構ではなく、子の `write` がファイルの改行を壊さないようにする行である。`local:model-prompts` も安全機構ではなく、子のモデルに一致するモデル別システムプロンプトを子にも届けるための行である。`local:worktree-binding` は、主 checkout を守る安全機構であると同時に、親の worktree の結び付けを子に届ける行でもある（[子への worktree の結び付けの引き継ぎ](#子への-worktree-の結び付けの引き継ぎ)）。`childEntries` 収集ループ（`extensions/index.ts`）はこのフラグを catalog entry の `mandatory` へ転写し、core `selectExtensions` が宣言の内容に関わらず union する——**明示の `extensions: []` も含めて上書きする**（`extensions: []` はどんな catalog でも hermetic な子を作れる保証ではない）。

- 優先順位は **excluded > mandatory > declared**。`excludedIds`（recursion guard）は mandatory より強い
- gate は各安全機構自身の有効化トグル（`pi.workspaceSandbox.enabled` 等）であって、`childMandatory` 自身に別の gate ロジックは無い。トグル off で `buildFactory("child")` が `undefined` を返す行は `childEntries` 収集ループの `if (!factory) continue` ガードで一切積まれない（`mandatory` の転写はこのガードを通過した後の push 呼び出し内）ため、mandatory はそもそも転写対象を持たず、ティア落ち・無効化された安全機構が子にだけ強制復活することはない。ただし `local:shell-guard`・`local:env-preamble`・`local:model-prompts`・`local:worktree-binding`・`local:line-endings` にはトグルが無く、`buildFactory` が常に factory を返す（`src/extensions/index.ts`）ので、子にも常に入る（`local:worktree-binding` は、結び付けの無い子では振り替えも止めもしない。成功した `git worktree add` の結果に足す子向けの行だけは、結び付けの有無によらず子にも出す）。`local:env-preamble` を子で止める手段は、ユーザが置いた空の環境のブロック `<pi-studio-env id="env"></pi-studio-env>`（`id` 無しの空タグも同じ）だけで、子も context file を読むので親と同じブロックが届く
- CLI の catalog は settings `packages`（npm name）由来で `local:` id が存在せず、`childMandatory` を付与する対象自体が無い。CLI の子では mandatory による union は起きない

「declaration present = a SUBSET of the catalog」（決定5・§3.1）は host-mandated entry がある限り厳密には成り立たない——決定18 はこの1点のみの例外として明示的に規定されている。

### 子への worktree の結び付けの引き継ぎ

`local:worktree-binding`（全体は [architecture.md](architecture.md) の「session の worktree 結び付け」）は、子にも必ず入り、子を親の結び付けで動かす。子は結び付けを変えられない。

- subagent・skill-fork・taskflow の Agent の子は、自分の session ファイルがあるときだけ自分の `session-lineage` を読み、`parentSessionId` で読み出し口（`WorktreeBindingRegistry`）から親の状態を引く。親が読み出し口に無いとき、または読み出し口が無いときは「親が分からない」として止まる
- ファイルを持たない子（btw の写しと、ファイルを持たない親の子）は lineage を読まず、写しの最後の `pi-studio-worktree` entry を使う（無ければ結び付け無し）。btw の写しには親自身の lineage（`/handoff` が書いた `kind: "handoff"` など）が入りうるため。本物の子の lineage はファイルを持つ session にしか書かれない（`child-session-core` の `lineage.js`）
- 子の結び付けは、最初の `before_agent_start` か `tool_call` で読み、子の `sessionManager` を鍵に `WeakMap` に持つ。子には `session_start` が出ない。拡張の instance は services のキャッシュで別の親の子にも使い回されるので、instance には持たない。状態（結び付け先の有無）は毎回確かめ直す
- 子は event のたびに自分の id で読み出し口に登録する（孫が引くため。`registerChild`）。登録には、読んだ lineage から取った meta が付く: `parentId` は `parentSessionId`、`childKind` は lineage の `kind` が `subagent` か `skill-fork` のときだけ。lineage を読まない子（btw の写しと、ファイルを持たない親の子）の登録は meta を持たず、`bind_worktree` の確認では「親の記録が無い子」（`a child session whose parent is not recorded`）として列挙される。`kind` がそれ以外の子は `parentId` だけを持ち、`a child session of …` と出る。子には `session_shutdown` が出ないので、登録は `terminateChildSession` が呼ぶ process 全体の掃除の集合で消える。登録に失敗しても、その呼び出しは子自身の状態で判定する
- subagent の子の deps（`getChildExtensionEntriesReader` の `Pick`）に `worktreeBindings` が入っている。skill-fork と taskflow の Agent の子は main の表の deps 全体で作るので、読み出し口に届く
- 子には tool `bind_worktree` を登録しない（`createWorktreeBindingExtension` の `!isChild`）。子の reason は `audience: "child"` で、`bind_worktree` も `/worktree` も書かず、親の session に報告するよう言う。子も `listBoundTo` の列挙に載る（子は自分の id で `registerChild` するため）。子の tool の一覧に `bind_worktree` が無いことを見るテストは、許可リスト（`tools:`）に `bind_worktree` を足した子で見る。pi は許可リストに無い tool を子に出さないので、許可リストを足していない子では「無い」が登録の有無の証拠にならない（[test-constraints.md](test-constraints.md)）

### 子へのアクセス規則の読み口

`local:workspace-sandbox` は、main と子のどちらの factory にも、host の `ChatCore` が持つ `AccessRulesService` の読み口 `effectiveRoots`（`ExtensionRegistrationDeps.accessRules`）を渡す。読み口は関数のまま渡し、呼ぶたびにその時点で承認済みの規則を返すので、services のキャッシュで使い回される子の拡張も、承認の後は次の呼び出しから新しい規則を読む。子の Sandbox も main と同じに、ファイルツールの呼び出しをこの規則で判定し、`grep`・`find` の結果から no-access の行を除く（[architecture.md](architecture.md) の「Workspace Sandbox のアクセス規則（ファイルツール）」）。Shell Review が有効なら、bash と powershell の command も呼び出しごとにこの規則で判定する（同じく「Shell Review のアクセス規則（判定の流れ）」）。`before_agent_start` も子で走るので、規則があれば子の system prompt にも access rules の節が入る（同じく「Workspace Sandbox のアクセス規則（モデルへの提示と警告）」）。Git Checkpoint の場所の問い合わせ（`CheckpointHost.placeAccess`）は main だけのもので、子には渡らない（checkpoint の bridge が main だけなのと同じ）。

- subagent の子の deps（`getChildExtensionEntriesReader` の `Pick`）に `accessRules` が入っている（`buildSubagentTool`）。skill-fork・taskflow の Agent・btw の子は main の表の deps 全体で作るので、同じ読み口が届く
- Sandbox の行は `childMandatory` なので、`extensions:` を宣言した子からも外れない。`pi.workspaceSandbox.enabled` が off のときは行ごと入らないので、読み口も届かない

### 共有モード（Restricted access）の子の読み書きの範囲

別プロセスの Web ホストの共有モード（Restricted access）では、Workspace Sandbox の共有用規則を子セッションも引き継ぐ。子は自分のセッション ID で読み書きの範囲を作り直す（`sharedViewOf`、`src/extensions/workspace-sandbox.ts`。呼び出しごとに、そのセッションの記録から計算する）。

- 書ける場所は親と同じ規則で、子自身の scratch（`<scratch のルート>/<子のセッション ID>`）と、親と同じ書き込み可能なパス（`pi.browserAccess.restricted.writablePaths`）だけである。`sharedWritePlaces(policy, sessionId)` が作る一覧を、ファイルツール、Shell Review、floor が共有する
- 読める場所は、親と同じ `buildSharedReadRoots` と `sharedAccessRoots` が作る。子は自分の `session-lineage` entry をたどって（深さに上限がある）祖先の scratch を読み取りとして読める。ただし fork したセッションが親の子は、親（fork したセッション）の scratch までは読めるが、その先の fork の祖先の scratch は読めない。fork の祖先は、そのセッション自身の fork の記録（`browser-access-fork`）からだけ作る（`sharedForkParents`）ので、子の祖先のたどりは親の記録を引かない。読める範囲が狭い側に倒れる
- 親は、自分の結果にある子の記録（`childSessionId`、`childSessionPath`）をとおして、子と孫の scratch を読み取りとして読める。子と孫のセッションファイルも 1 ファイルずつ読み取りで読める。開くのは、共有のセッションディレクトリの中のセッションファイルだけ（`sharedSessionLineage`）
- run の後のファイルの調べ（Restricted access のカード。[architecture.md](architecture.md) の「Restricted access のファイルの受け渡し」）は、該当のセッションだけではなく、そのセッションのエントリに子の記録がある子と孫の scratch ディレクトリも歩く。歩く対象は `sharedSessionLineage(policy, entries).descendants`（親の結果にある `childSessionId`・`childSessionPath` を、共有のセッションディレクトリの中のファイルだけ、孫までたどる）の scratch で、`browserAccessFilePlaces` が `descendant` の場所として渡す。子自身は調べない。子は自分の scratch に書き、ファイルは親の run が settled したときの調べで拾われる。バックグラウンドの子の結果が親の run の後に届いたときも、scratch 系の場所は前回の snapshot との差で拾う。カードの行は「Scratch folder of a subagent」として出る。ダウンロードの判定はこの一覧を使わず、セッションの読み取りの根を使う（上の読める場所に子と孫の scratch が入っている）
- llm-wiki が読み込まれているとき（読み込む条件は [architecture.md](architecture.md) の「Restricted access の子プロセス」）、子セッションも同じ読み取り専用の形（`wiki_search`・`wiki_resolve_root` だけ）を受け取る。子には書く llm-wiki のツールが渡らない

### 決定19: tool 宣言の CC 互換解釈（specifier 先頭名化）

Claude Code の tool 宣言は `Bash(git:*)` / `Read` / `Edit(src/**)` の形で、名前＋引数 specifier を持つ。この宣言は CC 互換に解釈する（propagation design §3.11（保守者の内部記録「dou2-extension-tool-propagation-design」）・決定19。経緯は [design-notes.md](design-notes.md) の「子セッションの宣言と trust（propagation design の決定18〜21）」）。

- **区切り** — `tools:` / `allowed-tools:`（および `disallowedTools:` / `disallowed-tools:`）の文字列値はカンマと**括弧の外の空白**の両方で分割する。CC の `Bash(uv run python *) Bash(mv *) Read Write Edit` が 5 エントリになる。`extensions:` と `model:` には適用しない（npm 名・model id は specifier を持たず、空白分割は害になる）
- **正規化** — builtin 名と alias（`Read` → `read`、`glob` → `find`、`PowerShell` → `powershell`）は lowercase で照合する。拡張が登録した tool 名は子 registry と**記述どおり**に照合する（`Wiki_Write` は `wiki_write` に一致しない）。alias が常に勝つため、builtin alias と同名の拡張 tool（文字どおり `glob` という名）は frontmatter から到達できない
- **specifier** — 先頭名に落として許可する（`Bash(git:*)` → `bash`）。文法（`:` / `*`）は解釈しない。specifier 文字列は宣言側に raw で保持され、`resolveDeclaredTools` が分離して返すため、将来の実施層は再パース不要
- **警告** — 先頭名化で許可が宣言より広くなった場合、`permission WIDENED: …` を fail-visible 警告チャネルに出す。ただし **clamp を生き延びた名前だけ**が対象（registry に無くて落ちた名前は既存の `unresolved tool names` 警告の担当）
- **Web tool と等価物なしの扱い** — `WebFetch` / `WebSearch` は `claude_web_fetch` / `claude_web_search` に写して子 registry で解決し、登録が無ければ未解決として落とす。`NotebookEdit` は等価物が無く、未解決のまま落とす
- **builtin 名の集合は 8 種** — `read` / `bash` / `powershell` / `edit` / `write` / `grep` / `find` / `ls`。正本は `pi-extensions/packages/child-session-core/src/tool-names.ts` の `PI_BUILTIN_TOOL_NAMES` と `TOOL_NAME_ALIASES` で、upstream の `ToolName` union（`pi/packages/coding-agent/src/core/tools/index.ts`）に揃える。`powershell` を足さないと、CC 記法 `PowerShell` を明示宣言した子が custom name 扱いで落ちる（宣言と実 registry が乖離する）
- **`tools:` 省略の帰結（security）** — 全 tool 継承には `powershell` も含まれる。pi 側の既定 active set（`["read","bash","edit","write"]`）には無いため、**子セッションは設定変更なしに powershell を active に持つ**。この経路を封じ込めるのはガード側の責務で、`specs/powershell-tool-guard-coverage.md` の I-2（workspace-sandbox の shellReview tier、または排他の permission-gate tier で必ず判定される）が受け持つ。shell-guard は対象外（I-3。判断が「bash バイナリが MSYS 系か」であり PowerShell に対応物が無い）

specifier を実施しない判断と検証の経緯は [design-notes.md](design-notes.md) の「子セッションの宣言と trust（propagation design の決定18〜21）」を参照。安全性の実体はコマンド危険性判定（shellReview 側）に置く。

### 決定20: `disallowedTools:` の正規化

決定19 の分割規則は allow / deny の両方に適用し、正規化（lowercase・alias）も deny 側に掛ける（propagation design §3.12（保守者の内部記録「dou2-extension-tool-propagation-design」）・決定20）。denylist は子 registry と**記述どおり一致**する必要があり、正規化しないと CC からコピーした `disallowedTools: Read` は `unresolved: ["Read"]` で落ちて **read が子に残る**——拒否したつもりのツールが有効なままになる。

- **正規化する** — builtin 名と alias は `tools:` と同じ規則で lowercase 照合する（`Read` の拒否が `read` に効く）。拡張が登録した tool 名は記述どおりに照合する
- **specifier は解決しない** — `disallowed-tools: Bash(git:*)`（意図: git だけ拒否）を先頭名化すると bash 全体の拒否になり、宣言より**広く拒否**する意味論変更になるため。specifier 付きエントリは clamp へ渡す denylist から除外し、`denial NOT applied: '<raw>' — … use '<bare>'` という専用警告で報告する。発火は **bare 名が clamp 後の active tool に居る場合のみ**（allow 側の `permission WIDENED` と同じ誤報ゲート）で、既存の `unresolved tool names` 警告との二重出力はしない
- **名前欠落エントリ**（`(x)` 等）は raw のまま denylist に残し、既存の `unresolved tool names` 警告に載せる（allow 側と同型）
- **alias shadowing の向きは allow 側と逆** — builtin alias と同名の拡張 tool（文字どおり `Read` 等）を宣言した場合、custom `Read` の拒否は効かない（allow 側は到達不能、deny 側は拒否が効かない）

#### 子セッションの注入と tool セットの整合（tool-loop-guard / llm-wiki）

子へ `include` で流れる拡張は、子の tool clamp（agent def の `tools:`）で**縮小された tool セット**の下で動く。注入内容が子の実 tool セットと矛盾すると、モデルは存在しない tool を呼び続けて無限リトライに陥りうる（踏んだ事例は [design-notes.md](design-notes.md) の「llm-wiki × 子セッション: bash の無い子への注入で無限リトライ」）。二段で防ぐ:

- **llm-wiki 側（構造要因の除去）**: `before_agent_start` が active tool セット（`event.systemPromptOptions.selectedTools`）に `bash` が無いセッションを検出し、`[wiki-active]` 注入そのものを丸ごと抑止する（resolve-root / toggle の subprocess も走らせない）。host が `bash` の宣言をモデルから隠している場合（`event.systemPromptOptions.hiddenTools` に `bash` がある場合）も同じく抑止する。`hiddenTools` に値を足すのは tool の `prepareLoadout` hook だけで、pi・pi-extensions・pi-studio の source でこの hook を実装するのは pi の codemode tool だけである。子セッションには codemode が渡らない（子の services は `noExtensions: true`、pi-studio の子の登録表に built-in の entry も無い）ので、子ではこの条件は成り立たない（第三者の拡張が `prepareLoadout` を持てば別）。main セッションでは、`pi.codemode.enabled` が on で codemode が active、かつ `codemode.mode` が `only` のとき、codemode が `direct` の tool（`bash` を含む）の宣言を隠すので成り立つ（main の条件は source の読みで、実行では通して確かめていない）。agent 名ではなく **capability（bash 有無）** をキーにするので、ingest subagent に限らず bash-less な子全般に効く。`wiki_write` / `wiki_init` tool は `pi.registerTool` 登録で注入と独立に残るため、Stage2 apply の write 経路は注入の抑止の影響を受けない。
- **tool-loop-guard 側（横断的安全網）**: `@gigamori/pi-tool-loop-guard`（`childPolicy: "include"`、常時オン）が `tool_execution_end` を監視し、registry 不在の決定論的失敗（`Tool <name> not found` の厳密一致、または codemode 有効中の script 専用 tool の direct call の `Tool <name> is not available as a direct tool call:` の前方一致）が同一 tool 名で 3 回連続したら `ctx.abort()` する。実在 tool 自身の実行時エラー（bash コマンド失敗等）は対象外＝false-positive ゼロ。event の観測と abort に加え、`console.warn` と custom message（`pi.sendMessage`、`customType: "tool-loop-guard-abort"`）を出すが、OS プロセス起動は持たないため実行境界レビュー規約の対象外。`childMandatory` ではないので、`extensions:` を宣言した子（`extensions: []` を含む）には入らない（`selectExtensions` は宣言された id と mandatory だけを選ぶ）。宣言に `@gigamori/pi-tool-loop-guard` を書けば入る。

### 決定21: 子セッションへの project-trust 貫通

subagent/skill-fork が自分の子（孫）セッションを own-services（道2）で生成するとき、`ChildServicesOptions.projectTrusted` で親の trust 決定を子 services の生成に貫通させる（cache key にも trust を含む）。これが無いと、その子の `settingsManager` は options なしで作られ `projectTrusted ?? true` になり、`nested: true` 環境では host が untrusted でも孫セッションの `ctx.isProjectTrusted()` が常に true を返して、agentScope trust gate（dou2-extension-tool-propagation-design.md §3.13（保守者の内部記録「dou2-extension-tool-propagation-design」）・決定21、pi-extensions `19b1f97`）が nested 経路でだけ素通りする。

pi-studio では、top-level `settingsManager`（`SettingsManager.create(cwd)`）に `projectTrusted` を注入する Gate D（[Security 設計原則](architecture.md#security-設計原則)）があるので、貫通元の親 trust は実値で、決定21の子セッションへの貫通が効く。

### bridged / 動的 provider（claude-agent-sdk 等）を子セッションで使う

`pi.registerProvider()` で登録された bridged provider は、pi 1.10.0 では host の `ModelRuntime` が持つ(config 形式は extension provider、Provider オブジェクト形式は native provider)。子の agent loop は子自身の `ModelRuntime` で `model.provider` を引いて stream するので(`sdk.ts` の `streamFn` → `modelRuntime.streamSimple`)、子の runtime がその provider id を知らなければ invocation は `Unknown provider` で失敗する。pi-ai の api-registry(`getApiProvider`)は、provider が自前の stream も base の対応 api も持たないときだけ引かれる最後の fall-through(`provider-composer.ts`)で、pi 本体は config 形式の独自 api を registry に載せない(pi-studio は `bridgeDynamicProviders` でバンドル側の registry に複製する)。バンドル拡張の `complete()` / `stream()` が registry を引く経路は別で、そちらは上記の「動的 API provider のバンドル pi-ai への bridge」節の対象。

- own-services 子（道2）は pi-studio でも追加対応が必要: `createAgentSessionServices` は**子自身の ModelRegistry** を作る。host 起動時の `bridgeDynamicProviders` は host registry とバンドル pi-ai を populate するが、子の fresh registry には及ばない。よって bridged モデルは子の `getAvailable()` に載らず（解決不可）、子の runtime が provider を知らないので invocation も失敗する。→ 下記の子 registry への再登録（`syncHostProviders` 相当）が **pi-studio でも load-bearing（no-op ではない）**。
- CLI（jiti で拡張ごとに pi-ai が別インスタンス・host bridge 無し）も同様に、子セッション生成時に host の登録済み provider config を子へ **idempotent 再登録**する（下記 helper）。

再登録の実装は `@gigamori/pi-child-session-core` の `syncHostProviders` 一箇所で、host ModelRegistry の公開列挙 API（`getRegisteredProviderIds` / `getRegisteredProviderConfig`）で読み、子 services の `modelRuntime.registerProvider` に登録する。列挙 API を解決できない場合は silent return せず warn-once の `console.warn`（consumer 別 prefix: `[taskflow]` / `[subagent]` / `[skill-fork]`）を出す（UI 通知なし）。pi 1.0.2 では、拡張が Provider オブジェクトで登録した provider（`pi.registerProvider(provider)`）は `getRegisteredProviderIds` に載るが config を持たない（`getRegisteredProviderConfig` は `undefined`）。そのため `getRegisteredNativeProvider` で読み戻し、子の `modelRuntime.registerNativeProvider` に登録する。host にこの lookup が無い場合は、config 形式だけを同期する。config 形式で、子が同じ id を既に登録している場合（子の runtime の `getRegisteredProviderConfig` で読む）は、host の config から関数を持つ field（`streamSimple`、`refreshModels`、`oauth` のような関数の object）のうち子の config にもあるものを除いて登録する。`registerProvider` は省いた field の前の値を残すので、子の module instance の関数が残り、それ以外の値は host のものが上に乗る（pi-extensions `b0f27af`。host の `streamSimple` で上書きすると、claude-agent-sdk の子の 1 回目の呼出しが host の instance、以後が子の instance で動き、resident session が 2 つ開く）。固定起動の `subagent` では、この残した関数を host の関数と照合する（下の「公開委譲契約 v2 の Studio 配線」）。登録のあと、同期した provider に認証が設定済みでないものがあれば、子の runtime の availability を `refresh({ allowNetwork: false })` で 1 回待つ（`syncHostProviders` は Promise を返す）。Provider オブジェクトは登録直後に認証の snapshot へ載らず、virtual model の route 先がその provider だと、子の最初の request が `has no credentials` で失敗するため。refresh が失敗しても、snapshot は登録直後のままで続行する。

子がその model を stream できるかの判定は、core の `explainUnrunnableModel` / `isModelRunnable`（`runnable.ts`）一箇所で、subagent の警告（once-per-session）と explicit model の palette、skill-fork の警告が共有する。順に、子の runtime がその provider を知っているか、その model が子の runtime に登録済みの virtual model か（request ごとに物理 model へ route されるので、virtual model 自身の api は stream されない。route 先は事前に確認できない。`getModel` が返し、`getPhysicalModel` が返さない model）、extension の `streamSimple` と `api` が `model.api` と一致するか、native provider がその api の model を持つか、最後に pi-ai の api-registry（呼び出し側の pi-ai インスタンスの `getApiProvider`）。認証の項は含めない。登録直後は認証の snapshot が未反映で、native provider を誤って「未設定」と判定するため（実測（保守者の内部記録「runtime-auth-snapshot-lag」））。

### per-turn コスト

毎回 `createAgentSessionServices` を作るとディスク I/O(models.json / auth.json + resource loader)が嵩む。services を `(cwd, systemPrompt, 宣言拡張, projectTrusted, loadSkills)` で **session キャッシュ**する（`buildChildServicesKey`）。provider 同期は、subagent と taskflow では bundle を作るときだけ(`getChildServices`)、skill-fork では fork ごとに行う。拡張の cache（btw・skill-fork・taskflow、pi CLI の subagent）は child-session-core の `ChildServicesCache`（`services-cache.ts`、`Map` の派生）で、session_start で `clear()` する。外れる bundle は退役として扱い（lease 中は退役のまま持ち、lease が外れたら runtime を `dispose()` し、`dispose()` が返す promise（credential の書き込みの完了）だけを持つ）、`getChildServices` は `ChildServicesCache` に `lease: true` を必須とする。退役の登録簿は `globalThis[Symbol.for("@gigamori/pi-child-session-core:retired-services:v1")]` に 1 つ。`session_shutdown` で cache を閉じて全 bundle を退役させ（`stopChildRunsOnShutdown` の `servicesCache` option。run manager を持たない btw は `retireChildServicesOnShutdown`）、reason が `quit` のときは、子の run の停止と並べて、credential の書き込みの完了を待つ（待ちごとに最大 2 秒、見切りは promise 単位。`new`・`resume`・`fork`・`reload` では待たない）。pi-studio の subagent tool は、開いている session が `/reload` の後も作成時のインスタンスを持ち続けるので、provider が 1 つの `ChildServicesCache`(`subagentServicesCache`)を全インスタンスに渡し、`buildSubagentTool`(plain `/reload`、toggle・trust・cwd 変更、起動)で `clear()` して空にする。この cache は閉じない(`close()` を呼ばない)。subagent は bundle を `lease: true` で取る。外れるのは `set` で同じ key の別の bundle に置き換えたとき(使用中の bundle の代わりに `getChildServices` が作ったもの)、`delete`(subagent の `stop_unconfirmed`)、`clear`(`buildSubagentTool`)の 3 通りで、外れた bundle は拡張の cache と同じ登録簿に退役する。child-session-core の `isChildServicesHeld` で lease が付いている(子が実行中)間は bundle を退役のまま持ち、runtime に `dispose()` を呼ばない(呼ぶとその子の次の認証の解決が失敗する)。lease が外れた bundle は、見直し(sweep)のたびに runtime を `dispose()` する(以後は認証の解決も refresh も始められない)。sweep は登録簿の全体に効くので、pi-studio の cache の操作でも lease の外れた拡張の bundle が `dispose()` され、拡張の cache の操作でも lease の外れた pi-studio の subagent の bundle が `dispose()` される。sweep は cache の `set`・`delete`・`clear`、`childServicesCredentialWaits()` の呼び出し、拡張の drain、拡張の `session_shutdown`(reason を問わず、cache を閉じる時と子の停止のあと。drain は `quit` の時だけ)で走る。終了時は `closeAllSessions` が、main session の runtime と、`childServicesCredentialWaits()` が返すもの(開いた cache(`subagentServicesCache` と拡張の cache)の bundle と lease 付きの退役 bundle の runtime の `settleCredentialWrites()`、`dispose()` した runtime の書き込み)を待つ。拡張(btw・skill-fork・taskflow)の `session_shutdown` handler が reason `quit` で行う drain(タブを閉じる時と window close)も、pi-studio の subagent の退役 bundle を待つ。drain が見切った promise は、`closeAllSessions` の待ちからも除かれる。`stop_unconfirmed` の子の lease は外れないので、その bundle は退役のまま残る。`set`・`delete`・`clear` は throw しない(subagent が子を始める・終える処理の中で呼ばれるため)。

> **重要（dispose 禁止）**: `session.dispose()` は `ExtensionRunner.invalidate` → `runtime.invalidate` を通じて、**その services 世代の共有 extension runtime を恒久 stale 化**する（機序は [architecture.md](architecture.md) の「セッションごとの services と所有者の close」）。main セッションは自分専用の services を持つので閉じるときに dispose するが、拡張がロードされた services をキャッシュして再利用する子セッションでは、実行末に dispose すると同一キー 2 回目以降の子で拡張の captured `pi` が全 API throw になる。このため道2 の子は実行末に dispose を呼ばず、`terminateChildSession`（core）＝ abort ＋ 公開 abort\* 群 ＋ session-id 限定の `cleanupSessionResources` ＋ process 全体の cleanup set（`globalThis[Symbol.for("@gigamori/pi-child-session-core:session-cleanups")]`）の各 callback を子の session id で呼ぶ、で終了する。後の 2 つは id が無いときは呼ばない。この set は pi-ai の module instance をまたいで 1 つで、claude-agent-sdk は拡張のロード時にここへ resident session を閉じる cleanup を登録する（core が使う pi-ai と SDK が使う pi-ai が別 instance でも、子の resident session と `claude.exe` が子の終了で閉じる。CLI の subagent の子で観測、pi-studio では未確認。pi-extensions `fd90fd4`）。→ [既知の制約](#既知の制約)

### ハマりどころ（必須対応）

1. **recursion guard** — 子セッションが spawner 自身を再ロードすると再帰する（fresh load は depth 0 初期化のため depthLimit も迂回される）。settings/project の自力 discovery は `noExtensions:true` で止め、拡張は宣言選択の限定ロードのみとし、spawner 自身の package id は catalog 選択で常に自己除外する（core `selectExtensions` の `excludedIds`）。
2. **provider 解決 ≠ 実行** — モデルは `ctx.modelRegistry` で解決できても、子の runtime がその provider を知らなければ invocation は `Unknown provider` で失敗する。子の runtime への再登録（`syncHostProviders`）が、pi-studio でも CLI でも要る（上記）。
3. **system prompt** — agent / router の spec は `appendSystemPrompt`（resource loader）で渡す。spec ごとに別 services になるよう services キャッシュのキーに含める。
4. **停止要求** — subagent / skill-fork は単純な `ctx.signal` → `session.abort()` の橋渡しをしない。core の `createChildRunScope` に signal と、subagent のみ top-level `timeout`、検証済みの `stopGraceSeconds` を渡す。停止要求時は queue と compaction と agent を中断し、後続の `agent_start` / `compaction_start` でも再中断する。taskflow の停止はこの経路の対象外。
5. **停止確認 / エラー** — `session.prompt()` の決着と登録済み子孫を確認する。失敗・期限・キャンセルを単なる `"(no output)"` に丸めず、subagent は条件付きの `[subagent] outcome=…` 先頭行、skill-fork は read 経路のタグ属性または `/skill:` の非完了先頭行で報告する。
6. **終了処理** — `session.dispose()` は共有 runtime を poison するため呼ばない。scope が停止確認後の `terminateChildSession`・記録を担当し、未決着時は遅延決着も別に記録する。子ごとの購読は consumer が解除する。

### 公開委譲契約 v2 の Studio 配線

`ChatCore` は `DelegationContract`（child-session-core）を持ち、すべての main セッションの
`createSessionFromServices` で `createDelegationContractTool`（subagent）を custom tool として登録する。
`pi.subagent.enabled` が off でも観測ツールは存在する。実行ツールにも同じ `DelegationContract` を渡す。
契約の API・解決規則・証拠フィールドは [subagent README](../../../pi-extensions/packages/subagent/README.md#published-delegation-v2-contract) が正典。

`src/delegation-policy.ts` は platform 経由で、呼出し時の設定・制約・effort 別の設定状態を読む。
`ChatCore` は呼出し元の session id で registry を引き、その session の callable tool に `subagent` があるかだけを渡す。
公開するのは native 経路の `available | unavailable` と理由文字列だけで、権限状態と CLI route は公開しない。
`unavailable` の理由は、`pi.subagent.enabled` が off、子セッションのプロファイルが不正、session に callable な
`subagent` が無い、session が registry に無く確認できない（fail-closed）、の 4 つを区別する。
拒否は呼出し境界（`tool_call` ハンドラや tool の差し替え）で呼出しごとに決まるので、ハンドラの有無や
拡張ロードエラーは結果に影響しない（権限の状態を公開しない経緯は [design-notes.md](design-notes.md) の「公開委譲契約 v2: 権限の状態を公開しない」）。
`unavailable` は v2 の解決（`blocked`、理由をそのまま返す）と固定起動を止めるが、固定しない呼び出しは止めない。
Studio は管理された CLI サブプロセスの固定起動経路を持たず、bash から起動できるかを委譲経路に読み替えない。

解決参照は承認した binding（provider・model id・thinking の方針と level・granularity）を決定的に符号化した不透明な値で、
判定に参照以外の記録を使わない。reload・再起動・session をまたいで有効で、session・cwd・trust・agent・policy revision は判定に使わない。
`check` は次の順に判定し、それぞれ別の理由文で `stale` を返す。

- R1: 参照が形式外。
- R2: モデルが親 registry に無い、または利用可能でない。
- R3: 仮想モデルかどうかが参照の granularity と違う。
- R4: モデルが承認した thinking level に対応しない。
- R5: host-inherited の binding で、子の最初の model request の前に、親の現在の thinking level が参照の level と違う。
- R6: 今の policy が同じ binding を許さない。
- R7: 選択引数（`model`・`effort`）が、同じ binding を許さない。両方を渡した場合も R7。

R6 と R7 は、resolve と同じ `resolveCore` を、承認したモデル 1 件だけが見える catalog で、explicit 要求と effort の候補 1 件ずつに
対して呼び、参照と同じ binding が出るかで判定する。選択規則は resolve と共有し、catalog へのモデルの追加や並べ替えでは結果が変わらない。
explicit の経路は thinking を親から継承するので、fixed の binding は許されない。最初の model request の後は、host-inherited の
binding も承認した level に置き換えて評価するので、親の thinking の変化では R6 にならない。
既存セッションに残る古い実行ツールも、固定起動では現在の policy から nested/depth/stop-grace を読み、
承認済み provider/model/thinking を子へ直接渡す。モデル名を再解決して別候補を選ばない。
v2 の list 認可は利用可能な host snapshot 内の ID/provider に完全一致させ、許可項目自体を prefix/alias 展開しない。
catalog にあっても利用不可なら `unavailable` で、参照は発行しない。非固定経路の model-spec 解決にはこの認可を当てない。
子の services 構築前、子セッション生成前、prompt 前、およびモデル選択フック後の stream entry で検証する。
モデル／thinking の変更や clamp 後の tool 拡大は、最初の model stream を呼ぶ前に拒否する。
さらに既存の native `onPayload` を合成し、非同期の `before_provider_request` が戻った後にも承認を再検証する。
固定呼び出しではメタデータを含む payload 変更を `stale`、snapshot 非対応の形状を `blocked` として送信前に拒否する。
provider 固有の符号化を維持し、データを所有コピーへ分離する。`AbortSignal` は live handle として identity を保持する。
フックを省略して通す経路は作らず、子の終了後はこのガードも seal する。任意の provider コードの transport を隔離する保証ではない。
子のモデルは、接続先の記述（`delegationEndpoint`）を直前の `check` が返した現在の親 registry の値と照合し、実際に使う agent snapshot も検証し、
通知 callback に渡す証拠はコピーにする。接続先の記述は Model のうち id・provider・api・baseUrl・headers・compat・type・reasoning・thinkingLevelMap と、
分類表（child-session-core の `DELEGATION_MODEL_FIELDS`。pi の `Model` の全項目に対する `satisfies` で網羅を型検査する）に無い実行時の項目のハッシュで、
name・cost・contextWindow・maxTokens・input・inputLimits・promptCache・samplingParams・samplingParamsByThinkingLevel・rank・label は含めない。
これらが親か子で変わっても子は止まらず、含める項目が変わると次の照合で `stale` になる。
あわせて、承認した provider の登録を、root の host の registry と子の `modelRuntime` のその時点の現在値どうしで照合する（`compareProviderRegistrations`）。
nested の孫も、登録は `SubagentOptions.rootProviderRegistrations` で引き継いだ root の host と、接続先の記述は親である子の registry と比べる。
登録は、種類（config・Provider オブジェクト・無し）が同じで、Provider オブジェクトなら同一のオブジェクト、config なら次の 3 つがそろうときだけ一致する。
関数のパスの集合（`functionLeaves(config, 3)`。`syncHostProviders` と同じ走査）が等しい。同じパスの関数が同一か、
`Function.prototype.toString` の結果が等しく `[native code]` を含まない。`name`・`apiKey`・`authHeader`・`models` と関数を除く設定値と、
`models` のうち承認したモデルの項目の接続先の項目が等しい。
不一致は `stale`（"The child runtime's provider registration differs from the host's for the approved provider."）、
host か子が `getRegisteredProviderConfig` と `getRegisteredNativeProvider` のどちらかを持たないと `blocked`
（"This runtime cannot compare provider registrations for the approved model."）。
ただし起動時の照合では、子の runtime が `getRegisteredProviderConfig` を持たず、承認したモデルが拡張の独自の api のとき、
実行可否の判定（child-session-core の `isModelRunnable`）が先に `stale`（"Child runtime does not have the approved model binding."）にする。
この 2 つの照合は、子の services 取得の後で session 生成の前、agent の stream の入口ごと、payload hook の後に行う（child-session-core の `verifyChild`。
判定の順は binding、接続先の記述、登録）。`checkChild` はその真偽で、登録の読み口を渡さない呼び出しは false になる。
cache warmer の要求、照合から要求の準備までの窓、関数が参照する外側の束縛など、照合しないものは [known-issues.md](known-issues.md) の
「委譲参照: 接続先の記述と provider 登録の照合に残る点」にある。
pi-studio では、settings の `packages:` に同梱 package があっても、同梱の登録台帳が autoload の写しの provider 登録を host に入れないので、
host と子は同梱の写しの関数で一致する（[extension-compat.md](extension-compat.md) の dedup の節）。
承認済み agent が起動前に削除されても `ready` を残さず `stale` にする（権限撤回時は `blocked` を優先）。
応答の `responseModel` があれば名目上の `model` より優先して不一致を判定し、両方と出所を証拠に保持する。
harness-requested thinking と native `providerThinkingLevel` は区別し、異なる名前体系を単純な文字列比較に使わない。
承認不一致による停止要求には `cause=delegation` を使い、停止未確認の `stop_unconfirmed` を
通常の error で上書きしない。`prompt_entered` は run scope の `onPromptStart` callback で、
停止前チェックを通った実際の prompt 呼出し直前に記録する。

`startState` は session 生成と prompt・SDK stream の開始を区別する。stream 開始は wire 到達の証拠ではない。
仮想モデルの識別は現在の pi の `pi-virtual` API marker に依存する（ExtensionContext の ModelRegistry は
物理モデル lookup を公開しない）。SDK の marker を変える更新時はこの互換点を再確認する。
VS Code に依存する import は増やさず、同じ ChatCore を取り込む別リポジトリの Web ホストにも適用する。

### 停止制御と Studio からの注入

共通実装は `@gigamori/pi-child-session-core` の `run-control.ts`。subagent と skill-fork は各呼び出しで `createChildRunScope` を作り、services 構築を `beforeStart` で停止要求と競わせ、子の `session.prompt()` を scope の `run` に任せる。停止要求は期限または親 signal で記録され、`agent_start` と `compaction_start` の後続イベントでも再中断する。終了判定は prompt の決着だけでなく、`globalThis[Symbol.for("@gigamori/pi-child-session-core/run-registry")]` に登録された子孫の未決着も見る。scope は通常決着で `completed` / `error`、停止要求後の確認で `stopped`、確認できない場合 `stop_unconfirmed`（prompt 前は `not_started`）を返す。遅延決着は別記録に残し、未確認の services-cache キーは consumer が削除する。

Studio の `pi.childSession.stopGraceSeconds` は machine-only で、`src/child-session-profiles.ts` が profile と独立に section `"pi"` の相対キーを検証する。未指定なら core の既定 30 秒、非正値・非有限・非数値なら値ごとに一度 `ChatCore` が警告して 30 秒に戻す。有効値への復帰で通知抑制をリセットする。`ChatCore.buildSubagentTool` の `SubagentOptions.stopGraceSeconds` と、`buildMainExtensionFactories` → `ExtensionRegistrationDeps.stopGraceSeconds` → `skillForkOptions` の `SkillForkOptions.stopGraceSeconds` に同じ値を渡す。subagent child の extension catalog に含まれる skill-fork にも渡す。`pi.subagent.enabled` が off でも skill-fork 経路は独立して解決する。`EXTENSION_TOGGLE_KEYS` の差分で `/reload` 時に factory と tool を再構築し、実行中の子に値を遡及しない。

Studio の `pi.childSession.timeoutSeconds` は machine-only で、委譲 1 回の期限かつ `subagent` の `timeout` の上限。`src/child-session-profiles.ts` の `readChildSessionTimeoutSeconds` が section `"pi"` の相対キーを検証し、未指定なら core の既定 3300 秒（`DEFAULT_CHILD_TIMEOUT_SECONDS`）、0 以下・非有限・2147483 超・非数値なら値ごとに一度 `ChatCore` が警告して 3300 秒に戻す。同じ値を `ChatCore.buildSubagentTool` の `SubagentOptions.timeoutSeconds`、`buildMainExtensionFactories` → `ExtensionRegistrationDeps.timeoutSeconds` → `skillForkOptions` の `SkillForkOptions.timeoutSeconds`、`src/delegation-policy.ts` の `maxTimeoutSeconds` と `defaultTimeoutSeconds` に渡す。`EXTENSION_TOGGLE_KEYS` の差分で `/reload` 時に反映し、実行中の子には遡及しない。

background の run（`subagent` の `operation` 省略時の既定 `start`）の配線は `ChatCore` が持つ。`buildSubagentTool` は `childRunManagerFor(timeoutSeconds, stopGraceSeconds)` の `ChildRunManager` を `SubagentOptions.childRuns` に、`{ pi, customType: "subagent-result" }` を `resultDelivery` に渡す。manager はウィンドウに 1 つ（run は親 session id の下に並ぶ）で、同じ limits なら tool の作り直し（新しいタブ・`/reload`・トグル）をまたいで保つので、走っている run の `runId` は引けたまま。limits が変わると新しい manager を作り、古い manager は、それを持つ tool（開いている session は作成時の tool を持ち続ける）のために残す。manager は `childRunManagers` に全部記録する。`routed` は `start` を包んで `deliver.pi` を `childRunSender(parentKey)` に差し替える。完了した結果は、親 session id が指す main session に `sendCustomMessage(…, { triggerTurn: true, deliverAs: "followUp" })` で届く（`sessionTabRegistry.sessionRegistry` で引く）。`resultDelivery.pi` の `UNROUTED_RESULT_DELIVERY` は「配信がある」ことを tool の説明に出すだけで、tool が起こした run では使われない。

親 session の終了では、`childRunsShutdownExtension` が main の `extensionFactories` に常に加わり（トグルではない。`pi.subagent.enabled` を切った後でも、走っている run は親と一緒に止める）、`session_shutdown`（タブを閉じる・`/new`・`/reload`・resume・fork・終了）で、その session id の run を全 manager で `stopAll(parentKey, { parentShutdown: true })` する。親 id が読めないときは警告だけで、ほかのタブの run は止めない（その run は期限で止まる）。`closeAllSessions` は `disposeAll` の後に全 manager を `stopAll` する。配信される `subagent-result` の custom message は、`chat-core.ts` の履歴の射影（`custom_message` の分岐）と `webview/renderers.ts` の「Subagent result」カードで表示する（射影に分岐が無いと、モデルには届くがチャットには出ない）。

子セッションの `bash`・PowerShell の期限は、child-session-core の `getChildServices` が、呼び出し側の factory の後ろに `createShellTimeoutExtension({ enabled: true })` を常に加えて付ける。秒数は shell-timeout の `<agentDir>/extensions/shell-timeout/config.json` の `seconds`（なければ 600）で、`pi.shellTimeout.*` は子に効かない。登録表の `@gigamori/pi-shell-timeout` 行は main 専用で、子のカタログには載せない。

subagent の top-level `timeout` は single / parallel / chain 全体の期限で、item-level は拒否。有効な期限指定・停止要求・`execute()` 内のエラー・未決着子孫があれば `[subagent] outcome=…` を先頭に置き、`timeout` を渡さずに成功した呼び出しではこの行を置かない（outcome 行を決めるのは `timeout` を渡したかどうかで、期限そのものは常にある）。範囲外の top-level `timeout` は tool schema 違反として pi の引数検証（`validateToolArguments`）が `execute()` 前に拒否するため、outcome 行の無い汎用検証エラーになる。item-level の `timeout` は schema に無いので `execute()` に届き、`outcome=error` で拒否される。skill-fork の read 差替えは非完了時に結果タグへ outcome / cause / run を付け、`/skill:` の非完了時は `[skill-fork] outcome=…` を先頭に置く。ただし `/skill:` input handler はキャンセル不可。Studio の `/subagent` は CLI の直接ハンドラではなく、ツール呼び出しを促す prompt に書き換える。

`stopped` は初回 prompt と登録済み子孫の決着確認であり、既存のファイル変更・外部送信・切り離した OS 子孫・拡張の背景処理を取り消す意味ではない。非協調的な provider / extension では `stop_unconfirmed` になり得る。grace は全呼び出しの厳密な wall-clock 上限ではない。consumer 実装は [subagent.ts](../../../pi-extensions/packages/subagent/src/subagent.ts) と [skill-fork.ts](../../../pi-extensions/packages/skill-fork/src/skill-fork.ts) を参照。taskflow の停止はこの経路の対象外。

親への結果配送は core の `deliverForkResult` / `deliverCommandResult` が担当し、送信失敗時も fail-visible に降格する。

### 子の usage を親 session に記録する

子の消費は、その子を起動した session の `usage` entry として model ごとに 1 件記録され、`/session` の Total と model 別の行に数えられる（[ui-guide.md](ui-guide.md) の `/session`）。`kind` と `note` は子の種類で決まる。

| 子                       | `kind`       | `note`          | 記録する場所                                                                              |
| ------------------------ | ------------ | --------------- | ----------------------------------------------------------------------------------------- |
| subagent                 | `subagent`   | agent 名        | 子の run の終わり（`subagent.ts`）。parallel と chain は子ごと                            |
| skill-fork               | `skill-fork` | skill 名        | `executeForkSession` の `finally`（`skill-fork.ts`）。`/skill:` と `read` の 2 経路で共通 |
| taskflow の `Agent` tool | `agent-tool` | `subagent_type` | 試行ごとの `finally`（`agent-tool.ts`）                                                   |
| `/btw`                   | `btw`        | なし            | `btw.ts` の handler（下の btw の項）                                                      |

- **集計**: child-session-core の `aggregateChildUsage(entries, seedLength)`（`src/usage.ts`、純関数）。子の SessionManager の entry のうち、最初の prompt の前に控えた `seedLength` より後だけを provider/model ごとに足す（inherit で写した親の message は数えない）。assistant message は `provider` と `responseModel ?? model`、`usage` entry はその entry の provider/model（入れ子の孫の分）。model の付かない compaction・branch_summary・toolResult の usage は、集計範囲の最後の assistant message の provider/model に寄せる（その message が無ければ記録しない）。合計 0 の組は記録しない。
- **記録の単位**: 子の run ごと（subagent の parallel と chain は子ごと、`Agent` は試行ごと）に、run の終わりに 1 回。成功・失敗・中止・timeout のどれでも記録する。run が始まる前に止まった（`seedLength` を控えていない）子は記録しない。集計と書き込みの例外は `console.warn` などに出すだけで、run の結果に影響しない。
- **共通の記録関数**: child-session-core の `recordChildUsage(sessionManager, seedLength, sink, { kind, note?, warn })`（`src/usage.ts`）が、集計して 1 組ずつ `sink` に渡す。集計の例外と `sink` の例外は `warn` に渡すだけで投げない。`note` が `undefined` のときは record に `note` の key を作らない。skill-fork と taskflow の `Agent` が使う。subagent は同名の私的な関数（`subagent.ts` の `recordChildUsage`）を持ち、この関数は使わない。btw は `runSideSession` の中で `aggregateChildUsage` を呼び、記録は `btw.ts` で 1 組ずつ行うので、この関数を使わない。
- **subagent の届け先**: `SubagentOptions.usageSink(record, { parentKey })`（`types.ts`）。foreground は tool の呼び出しの中で呼ぶ。background は結果の follow-up と同じ判定（`deliver.isLive`＝親の session id が start 時と同じ）が真のときだけ呼ぶ。`resultDelivery` を渡さない host の background の run は記録しない。
- **subagent の Studio**: `ChatCore.buildSubagentTool` が `usageSink` を渡し、`ChatCore.appendChildUsage` が `sessionTabRegistry.sessionRegistry` から `parentKey` の `AgentSession` を引いて、その `sessionManager.appendUsage` に直接書く。upstream の `AgentSession` に usage を書く公開 method は無いので `entry_appended` は出ない。webview に送る state は cost を持たないので `pushState` もしない。引けない（親の tab が閉じている）ときは `console.warn` だけで書かない。
- **subagent の CLI**: `subagent/src/index.ts` が `pi.appendUsage` を渡す。
- **skill-fork・taskflow の `Agent`・btw の書き口**: factory が受け取る `pi.appendUsage(record)`。upstream はこれを `AgentSession` を作るときに結び付けるので（`agent-session.ts` の `appendUsage`）、その `pi` を持つ session の SessionManager に書いて `entry_appended` を出す。skill-fork と taskflow は子の session にも読み込まれるので、子の中で起動した skill-fork・`Agent` の分は、その子自身の `usage` entry になり、外側の集計に入って一番上の session まで届く。session の入れ替えの後の `pi`（stale）は `appendUsage` で throw する。その record は失われ、warn だけが出る（skill-fork は `console.warn("[skill-fork] …")`、taskflow は `config.log("warn", "Agent tool: …")`、btw は `console.warn("[btw] …")`）。
- **skill-fork**: `seedLength` は `scope.run` の直前に控える。記録は `finally` で 1 回行い、`/skill:` の `deliverForkResult` と `read` の `tool_result` handler が値を返す前に終わる。usage entry は、`/skill:` では `skill-fork-result` の custom message の前、`read` では toolResult の前に入る。
- **taskflow の `Agent`**: `seedLength` は marker の entry の後、`scope.run` の前に控える。試行ごとの `finally` で記録するので、次の候補へ移る失敗、throw で終わる失敗、成功のどれも記録する。usage entry は toolResult の前に入る。tool の戻り値は変えない。
- **btw**: `runSideSession` は `BtwRunResult.usage`（`ChildUsageRecord[]`）を返す。in-memory の SessionManager（親の branch の写し）を作った直後の entry 数より後だけを集計するので、写した親の message は数えない。`runSideSession` 自身は親に何も書かない。`btw.ts` が runner に渡す `runSideSession` の promise を控え、overlay が返した action ごとに `pi.appendUsage({ kind: "btw", provider, model, usage })` を 1 組ずつ呼ぶ（`note` は付けない。1 組が throw しても warn して次へ進む）。
  - dismiss（host の Close を含む）と、答えの無い `a`・message の無い `f`: run が終わったときに `.then` で記録する。handler は待たない。
  - `a`: `appendBtwTurn` の前に記録する。usage entry は、追記する user message と assistant message の祖先になる。追記する assistant message の usage は 0 のまま。
  - `f`: `forkBtwTurn` が fork の file を書いた後、`performForkSwitch` の前に記録する（`forkBtwTurn` が throw したときも、fork の file ができなかったときも記録する）。fork の file は記録より前に書かれるので、fork 先に usage entry は写らず、fork 先は写した run の message の usage で数える。元の session と fork 先の Total の両方に入り、それぞれの中では 1 回。
  - overlay を出せない host（RPC）: run が始まらないので記録しない。
- **kind を見る読み手**: `entry_appended` の `usage` を読む処理（`chat-core.ts` の history の notice と push、`transcript-notices.ts` の `collectCacheMisses`）は `kind === "cache_warm"` で絞るので、上の kind の entry には反応しない。数え方が変わるのは、kind を見ない `usage-breakdown.ts` の `aggregateUsageByModel` と upstream の合計（`getSessionStats`・`usage-totals.ts`・CLI の footer）。
- **tree**: usage entry は pi-studio の tree に `.` の `[usage]` の行で出る（`session-tree-format.ts` の `default`、`session-dashboard/tree-renderer.ts` の `typeInfo`）。CLI の tree の一覧は usage entry を表示しない。usage entry は書かれると leaf になるので、btw の dismiss の後は tree の現在位置の印（●）がその `. [usage]` の行にあり、次の message はその下に続く。
- **数えないもの**: 入力欄の下の数字（pi-web-ui の `AgentInterface.renderStats`）は `state.messages` の assistant message の usage だけを足すので、子の分も cache warming・compaction の分も入らない。subagent の `details.usage` と tool 結果の描画は、この記録と独立。claude-agent-sdk の `claude_web_search`・`claude_web_fetch` が起動する query の消費は記録しない（結果の `details.usage` は pi の cost 表示に足さない）。HTML export の stats も usage entry を数えない。
- **記録されない run**: 親の tab を閉じた後、または `/new`・`/reload` の後に終わった subagent の background の run は記録されず、その session の Total から抜ける。skill-fork・`Agent`・btw は、session の入れ替えの後に記録しようとして stale な `pi` に拒まれ、同じく Total から抜ける。`stop_unconfirmed` で終わった子が、記録した後に使う分は数えない。

### 子 pi セッションは in-process で動かす

in-process を選んだ理由と CLI での比較測定は [design-notes.md](design-notes.md) の「子 pi セッションに in-process を選ぶ」にある。skill-fork `tool_result` の入れ子の制約は [known-issues.md](known-issues.md) を参照。

### 既知の制約

- 公開列挙 API（`getRegisteredProviderIds` / `getRegisteredProviderConfig`）に依存（上記）。pi 側がこれらを rename すると typeof guard が warn-once の `console.warn` で可視化する（taskflow router / subagent / skill-fork。pi-studio の host bridge は加えて session-once の警告トースト）が、個別 provider の再登録失敗（空 catch）と config 形状の drift は silent。
- services キャッシュは次の `/reload` まで stale を許容（mid-session の `/login` / 設定変更 / disk model 変更は反映しない。bridged provider の追加は、skill-fork は fork ごとの provider 同期で拾い、subagent と taskflow は次に bundle を作るまで拾わない）。pi-studio の subagent のキャッシュは window で 1 つなので、どのタブの `/reload` でも全タブの subagent 子が作り直しになる。
- **`session.dispose()` は services 世代の共有 extension runtime を恒久 poison する**（機序は [architecture.md](architecture.md)。main セッションは services をセッションごとに持つので該当しない）。このため道2 の子は実行末に dispose を呼ばず `terminateChildSession` で終了する（上記「重要（dispose 禁止）」）。なお毒が回るのは **captured `pi`（ExtensionAPI）経由の呼出だけ**で、handler に渡る `ctx` はセッション毎に新規束縛のため以後のイベントでは健全（ただしセッション差し替え時に**実行中**だった handler の `ctx` は `ctx.ui` 含め全滅する）。拡張作者向け規範＝「handler / tool execute / 非同期継続では captured `pi` を使わず `ctx` に閉じる。使う場合は try/catch＋fallback 必須」（子セッションに入る同梱拡張はこの規範に準拠済み）。
- skill-fork `tool_result` 経路の入れ子 × claude-agent-sdk のハング（[known-issues.md](known-issues.md)）。

### 実績

| パッケージ                | 実装                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@gigamori/pi-skill-fork` | 道2（child-session-core 経由）。fork SKILL.md / agent def の宣言（`allowed-tools`/`disallowed-tools`/`extensions`、SKILL.md が per-field 優先）で子の tool/拡張を決定。provider 同期は fork 毎                                                                                                                                                                            |
| `@gigamori/pi-taskflow`   | `Agent` tool（`taskflow:<name>`）の子を道2（child-session-core 経由、lineage は subagent と同形）で起こす。agents/\*.md の宣言（`tools`/`disallowedTools`/`model`）で子の tool と model を決め、host の `agentModel` を model の最優先にする。子の拡張は host の `childExtensionFactories`（taskflow 自身は child-ledger 行だけ）。provider 同期は services build 時 1 回 |
| `@gigamori/pi-subagent`   | 道2（child-session-core 経由）。agent def の宣言（`tools`/`disallowedTools`/`extensions`）で子の tool/拡張を決定。provider 同期は services build 時 1 回。再帰は nested/depthLimit＋自己除外で制御                                                                                                                                                                        |

## セッション系譜の永続化（lineage）

子 pi セッション（subagent / skill-fork）と `/handoff` の新セッションを、ログ解析で親子束ね（bundle）できるよう、統一 `sessionLineage` 形で系譜を記録する。目的は inspect-pi-log（`~/.claude/skills/inspect-pi-log`）の DuckDB view 群が fork / subagent / skill-fork / handoff の各エッジを復元できること。

### 子の永続化先と /resume 不可視

- subagent / skill-fork は子を `SessionManager.inMemory()` ではなく `SessionManager.create(cwd, join(dirname(親ファイル), "subagents"))` で起こし、直後に `newSession({ parentSession: 親ファイルパス })` を呼ぶ。子ファイルは `header.parentSession` に親パスを持つ。
- セッション列挙（`findMostRecentSession` / list / listAll）は各 project dir 直下の `.jsonl` のみを非再帰に走査するため、`subagents/` 配下の子は `/resume` 一覧に出ない。
- 永続化は遅延書込（最初の assistant メッセージで flush）。子が出力を出さなければファイルは生成されない（親は非汚染のまま）。永続化しても道2 の隔離特性（own services / recursion guard / provider 再登録）は同じで、違うのは sessionManager が in-memory か persistent かだけ。

### 統一 lineage スキーマ

**正本＝子セッション側の `session-lineage` custom entry**。subagent / skill-fork / handoff の 3 種とも、子（新）セッションの生成直後（実行前）に子の SessionManager へ 1 件書く。結果配送の成否と独立に系譜が残る:

```json
{
  "type": "custom",
  "customType": "session-lineage",
  "data": {
    "kind": "subagent | skill-fork | handoff",
    "parentSessionId": "<uuid>",
    "parentSessionPath": "<絶対パス>",
    "parentLeafId": "<生成時点の親 leaf entry id>",
    "goal": "<subagent: task 文字列（200 字切詰）| skill-fork: /skill:<name> <args> | handoff: goal 引数>"
  }
}
```

親側にも冗長な人間可読ポインタを残す（親→子、details 内、`SingleResult` / `skill-fork-result` details）:

```json
"sessionLineage": { "kind": "subagent | skill-fork", "childSessionId": "<uuid>", "childSessionPath": "<絶対パス>" }
```

subagent の `SingleResult` は埋め込みトランスクリプト（`messages`）を持たず、代わりに `sessionLineage` を持つ。フル transcript は子セッションファイルにある。inspect-pi-log の `pi_link` は子側 entry / 親側 details / `header.parentSession`（既定 kind `fork`）の 3 ソースを優先度付きで統合する。

btw の子の entry は親の active branch の写しなので、親自身の lineage（`/handoff` が書いたものなど）を含みうる。lineage を読む側は、ファイルを持たない子の写しの中の lineage を子自身の lineage と読まない（読み手の例: `local:worktree-binding`。[子への worktree の結び付けの引き継ぎ](#子への-worktree-の結び付けの引き継ぎ)）。

### /handoff の lineage entry（handoff.ts）

`/handoff` は `ctx.newSession({ parentSession, setup, withSession })` で新セッションを作る際、`setup` コールバック（**子**の `SessionManager` を受け取る）内で `appendCustomEntry("session-lineage", { kind:"handoff", ... })` を 1 件書く。旧 ctx は `withSession` に入った時点で使えなくなる（親の close で getter が throw する）ため、書込は必ず `setup` コールバック（＝子 manager）で行い、新セッションの入力欄への本文と通知は `withSession` が受ける ctx で行う。親アンカー（`parentSessionId` / `parentLeafId`）は newSession 前に `ctx.sessionManager.getSessionId()` / `.getLeafId()` で捕捉する。ユーザが編集後に未送信で放置すると header + lineage entry のみの子が生成され得る（遅延書込のため未送信なら未生成）。

## taskflow router のモデルとモード

子 pi セッションで回る taskflow router agent が、どのモデルで動くかを規定する。

### router-model の解決順

taskflow の router agent（project-router / progress-router）は main model が `Agent` tool で起こす子 session で動き、host session model とは独立に router の model を解決する（host が低速・コールドスタートの provider でも per-turn コストを抑えるため）。解決順（`agent-tool.ts` の `buildModelSpecs` → `buildCandidates`。候補ごとに `resolveModelSpec` と `resolveInheritedModel` を通す）:

1. pi-studio 設定 `pi.taskflow.routerProvider` / `pi.taskflow.routerModel`（`createTaskflowExtension({ agentModel })` 経由。`agentModel(subagentType)` は `taskflow:project-router` / `taskflow:progress-router` にだけ答え、provider と model の両方が非空のときだけ組を返す）
2. agent の frontmatter の `model:`（router agent はどちらも `sonnet`）
3. どれも解決しなければ `ctx.model`（host session model）。宣言された model が解決しなかったことを、呼出ごとに warn として log に出す（pi-studio では出力チャネル「Pi Taskflow」）

実体解決は `agent-tool.ts` の `buildCandidates`。spec を順に `resolveModelSpec` へ通し（provider 指定時は `modelRegistry.find(provider, model)` を先行 → alias → exact id → prefix 最新）、解決したものをすべて候補にし、最後に `ctx.model` を足す。同じ `provider/id` は 1 つにまとめる。宣言された model が 1 つも解決しなかったときの warn は `anySpecResolved` で決まる。attempt ごとに子 session を 1 つ作り（services の lease は呼出全体で 1 つ）、最後の assistant メッセージが `stopReason === "error"` か `session.prompt` が throw（`promptThrew`）し、tool の呼び出し・結果が無く（`ranTool`）、abort でもなければ次の候補へ進む。失敗した provider は `providerCooldowns`（`registerAgentTool` ごとの Map、全 agent 共有）に 10 分間記録され、後続の呼出では候補から外れる。利用者から見える規則の正典は taskflow パッケージの README（`Agent` の項）。設定は設定パネルの組の行（`taskflowRouter`。`src/settings-panel/model-pair-controller.ts` の `writeModelPair`。`findSettingsModel` で今の認証で使えるモデルだけを保存する）か、`Pi: Select Router Model` コマンド（`selectRouterModel()`、`selectDefaultModel()` 複製で `getAvailable()` の認証済みのみ提示）が provider+model を Global 設定へ保存する。bundled default は空。

### router の方式は切り替えない

router の方式を切り替える設定もコマンドも無い。`@gigamori/pi-taskflow` は CC plugin の忠実移植で、project-router は main model の `Agent` tool 呼び出しとして走るため、対応する概念が無い（外した設定とコマンドは [design-notes.md](design-notes.md) の「taskflow router の方式の切替を外す」）。

per-turn の routing は毎回モデル往復になる。router model の解決順は上節のとおりで、`agentModel` が答えなければ agent の frontmatter `model:`、それも無ければ親の `ctx.model` に落ちる。

## 関連: 拡張の二重ロード（dedup）

taskflow router が `settings.json` の `packages:` 由来 auto-discovery コピー（factory options 無し）で毎ターン 2 回走り、`ctx.model` で routing する症状は、バンドル拡張の二重ロード対策（`dedupeAutoloadedExtensions`）が防ぐ。仕組みの正典は [extension-compat.md](extension-compat.md) を参照。
