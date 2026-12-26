# サブエージェント

> English: [en/subagent.md](../en/subagent.md)

サブエージェントは、メインのセッションが 1 つの仕事のために起こす別のセッションです。独自のコンテキスト窓を持ち、その仕事だけを行って、結果を起こしたセッションへ返します。長い検索や横道の作業でメインの会話が埋まりません。`/@エージェント名 タスク` で自分で起こすことも、モデルに任せて委譲させることもできます。既定では無効です。

## 有効にする

1. VS Code 設定で `pi.subagent.enabled` を `true` にします（`/settings` の **VS Code settings** にも行があります）。
2. 使いたいタブで **Pi: Reload Extensions & Settings**（`/reload`）を実行します。この設定は `subagent` ツールを作り直すたびに読まれ、`/reload` がそれを行います。
3. 入力欄で `/@` と打ちます。コマンドメニューに、起こせるエージェントが並びます。自分のエージェントファイルがなければ、[`general-purpose`](#組み込みの-general-purpose-エージェント) だけが出ます。

有効の間は次のとおりです。

- `subagent` ツールが全セッションに登録され、モデルが自分で委譲できます。
- 各エージェント定義が、コマンドメニューに `/@エージェント名` として出ます。`/subagent <エージェント> <タスク>` も使えます。
- 無効なら `subagent` ツールも `/@` コマンドもなく、モデルは委譲できません（読み取り専用の `delegation_contract` ツールは、有効・無効に関わらず登録されます。[委譲契約の観測](#委譲契約の観測)を参照）。

見えるもの: メインの会話には、`subagent` の呼び出しと、子が返した結果が出ます。子自身の作業の途中経過は出ず、別のセッションファイルに保存されます（[呼び出しモード](#呼び出しモード)を参照）。あとで終わるバックグラウンドの実行は、「Subagent result」のカードとして届きます（[停止確認と結果](#停止確認と結果)を参照）。

## エージェント定義

エージェント定義は Markdown ファイルです。フロントマターがエージェントの性格を決め、その下の本文がエージェントの system prompt になります。コマンドを使う前に 1 つ書いておくと、`/@` に組み込みエージェント以外の候補が並びます。次の手順で 1 つ作れます。

### 最初のエージェントを作る

1. ワークスペースに `.pi/agents/` フォルダを作ります（プロジェクトのエージェント）。全ワークスペースで使うなら `~/.pi/agent/agents/` に作ります（ユーザーのエージェント）。`~/.pi/agent` は `PI_CODING_AGENT_DIR` があればそれに従います。
2. そこに `scout.md` を作ります。フォルダ直下の `.md` ファイルだけが読まれます。

   ```markdown
   ---
   name: scout
   description: Fast codebase reconnaissance
   tools: read, grep, find, ls
   model: claude-haiku-4-5
   ---

   You are a fast reconnaissance agent. Read files and report structure.
   ```

   `tools:` はエージェントが使えるツールの一覧、`model:` は実行に使うモデルです。どちらも省略できます。`tools:` を省くと、呼べる全ツールを使えます（[frontmatter によるツール／拡張の制御](#frontmatter-によるツール拡張の制御)を参照）。

3. `name` と `description` は必須です。どちらかが欠けたファイルは、警告なしに読み飛ばされ、そのエージェントは現れません。
4. 新しいタブを開きます（またはタブを離れて戻ります）。`/@エージェント名` のメニューにはすぐ出ますが、すでに開いていたタブは作られた時点の `subagent` ツールを持ち続けるため、モデルに新しいエージェントが見えるのは新しいタブからです。
5. `/@scout find all API endpoints` と入力して送ります。モデルは、あなたのエージェントとタスクで `subagent` ツールを呼ぶよう指示されます。

プロジェクトのエージェントは、作業フォルダから上へたどって最初に見つかる `.pi/agents/` から読まれます。両方の場所に同名のエージェントがあり、両方のスコープを読む場合は、プロジェクト側が優先されます。プロジェクトのエージェントは、信頼された workspace でだけ使われます（[スコープの既定値と Project Trust](#スコープの既定値と-project-trust)を参照）。

エージェントを読む 2 つの場所:

- `~/.pi/agent/agents/*.md` — ユーザーレベルのエージェント（`agentScope: "user"`（既定）と `"both"` で読み込み。`agentScope: "project"` の場合は読み込まれない）
- `.pi/agents/*.md` — プロジェクトレベルのエージェント（`agentScope: "both"` または `"project"` が必要）

### スコープの既定値と Project Trust

`agentScope` は、2 つのエージェントフォルダのどちらを読むかを決めます（`user`・`project`・`both`）。解決順は `params.agentScope ?? <host既定> ?? "user"`。Pi Studio には（CLI と異なり）独立した `/subagent` コマンドハンドラが無く、LLM によるツール呼び出しと人間による `/subagent` コマンド・`/@エージェント名` メニュー選択とを呼び出し元で区別できない。そのため Pi Studio は呼び出し方に関わらず同一の host 既定 `agentScope: "both"` をすべての呼び出しに注入する。LLM は `agentScope: "user"` を明示的に渡してこれを狭めることもできる。

プロジェクトレベルのエージェントはさらに [Project Trust](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効) によってゲートされる: 未信頼 workspace では、上記いずれの経路であっても有効スコープ `project`／`both` が `user` へ降格され、結果の先頭に警告が付く:

```
[subagent] warning: agentScope '<scope>' requested but the project is not trusted — downgraded to 'user' (project-local .pi/agents/ excluded)
```

コマンドメニュー自体も、workspace が信頼されている場合のみプロジェクトレベルのエージェントを `/@エージェント名` として列挙する。そのため未信頼 workspace では、選んでも即座に降格されるようなエージェントはそもそもメニューに出ない。

### frontmatter によるツール／拡張の制御

- `tools:` — 子セッションのツール registry 全体（拡張ツール含む）に対する許可リスト。未指定＝呼べる全ツールを継承（exposure が `codemode`・`deferred`・`hidden` の tool は継承しない）、`tools: []`＝ツールなし。Claude Code の記法をそのまま受け付ける: 区切りはカンマと括弧外の空白の両方、組み込み名と alias（`Read` → `read`、`glob` → `find`）は大文字小文字を区別せず照合し、拡張が登録したツール名は記述どおりに照合する。引数 specifier は先頭名に解決され `Bash(git:*)` は `bash` の許可になる。pi には引数単位のツール制限が無いため許可は宣言より広くなり、サブエージェント結果に `permission WIDENED: …` の警告が出る。`NotebookEdit` は pi に等価物が無く、他のツールに読み替えず警告つきで落とす。`WebFetch` / `WebSearch` は Claude Agent SDK 拡張のツール名（`claude_web_fetch` / `claude_web_search`）に写される。`pi.claudeAgentSdk.enabled` が on なら、この拡張は既定ですべての子に読み込まれる。`extensions:` で外した子でも、`tools:` に `WebFetch` / `WebSearch` を書けば足し戻される（`pi.claudeAgentSdk.webTools` が `off` のときを除く）。ツールは、子が `pi-claude-agent-sdk` のモデルで動いている間に使える（[claude-agent-provider.md](claude-agent-provider.md#web-ツール) 参照）。provider が off なら、`unresolved tool names: claude_web_… — ignored` の警告で落ちる。CLI の `pi` での挙動は [subagent の README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md) を参照。組み込み名は `read`・`bash`・`powershell`・`edit`・`write`・`grep`・`find`・`ls`（Claude Code 記法の `PowerShell` もこれに解決される）。MCP の direct tool には `pi.childSession.mcp.declaredChildren` が先に効く: `exclude`（既定）では `tools:` を宣言した子に MCP は無く、`include` では一覧が MCP の direct tool を制限しない（[mcp.md](mcp.md#子セッション)）。
- `disallowedTools:` — 許可リスト適用後に差し引く拒否リスト。`tools:` と同じく大文字小文字と組み込み alias は正規化されるため `disallowedTools: Read` は `read` を拒否する。ただし拒否側では引数 specifier は解決しない——`Bash(git:*)` を拒否に落とすと bash 全体を拒否することになり宣言より広く拒否してしまうため。そのようなエントリは拒否リストから除外され、`denial NOT applied: …` として報告される（無言で何も起きないままにはしない）。
- `extensions:` — 子にロードする拡張パッケージを npm パッケージ名で指定（スコープ付き id は要クォート: `extensions: "@scope/pkg"`）。未指定＝ホストセッションで有効な拡張と同じセット（子安全なサブセット。todolist / kanban 等の UI 依存拡張は常に除外）に、セッション自身が読む第三者拡張（settings の `packages` のパッケージとローカル拡張。パッケージ名または `local:<ファイル名またはフォルダ名>` で指定）を加えたもの。untrusted な workspace では、プロジェクトの `.pi/settings.json` のパッケージは継承されない。明示指定はそのセットの絞り込み、`extensions: []`＝host がすべての子に足す拡張だけを持つ子（[security.md](security.md) 参照）。不明な名前はサブエージェント結果に警告として表示される（silent drop しない）。

**`tools:` の省略は「自分のセッションと同じツールセットを子に渡す」ことではない。** 継承されるのは呼べる全ツール（exposure が `codemode`・`deferred`・`hidden` の tool は継承しない）であり、通常セッションの既定セットに無い `powershell` も含まれる。どちらの場合もシェル系ガードは効く（[security.md](security.md) 参照）が、そもそもシェルを使わせる必要がない子には `tools:` を明示して列挙すること。

**`extensions:` を宣言した子は、一覧にその id を書かない限り、Tool Loop Guard の対象外である。** [security.md](security.md) の「subagent / skill-fork の子セッションでは常に有効」にあるガードは、`extensions:` に何を書いても子に残るが、[Tool Loop Guard](chat.md#tool-loop-guard) はその中に入っていない。定義に `extensions:` を宣言した子（`extensions: []` を含む）がこれを持つのは、一覧にその id の `@gigamori/pi-tool-loop-guard` を（スコープ付き id なので引用符で囲んで）書いたときだけである。

## 組み込みの general-purpose エージェント

ファイルが要らないエージェントが 1 つあります。**`general-purpose`** は組み込みです。独自の system prompt を持たず、子が呼べるツールをすべて使え、一覧では source が `built-in` と出ます。`agentScope` に関わらず追加され、同名の定義ファイルがあればそちらに置き換えられます。エージェントを指定せずタスクだけを渡した呼び出しで使われ、`--` を付けない `/subagent <task>` も同じです。`GeneralPurpose` や `generalpurpose` と書いても、Claude Code の名前 `worker`・`general`・`default` で指定しても、このエージェントに対応付けられます。

自分の定義に合うエージェントがなく、新しいコンテキストで作業させたいときに使います。例: `/@general-purpose list the files in src/ and say what each one does`。

## 使い方

![入力欄で `/@` を打つとエージェントカタログがインライン候補として出る。エージェントのファイルが無いときの候補は、同梱の `/@general-purpose` だけ](../images/subagent-at-completion.png)

- スラッシュコマンド: チャット入力欄に `/@scout find all API endpoints` または `/subagent scout find all API endpoints` と入力
- コマンドメニュー: チャット入力欄で `/` を開きメニューから `/subagent` または `/@エージェント名` を選ぶと、送信はされず入力欄にラベルが挿入される——タスク文を続けて入力してから送信する
- LLM 起動: LLM が委譲が適切と判断したとき、自動的に `subagent` ツールを呼び出す

![`/@general-purpose list the files here` を送った後の `subagent` のカード: 呼び出しの入力（`agent`・`task`、子の終了を待つ `operation` の `run`）、子の出力、その下にアシスタントの返答](../images/subagent-result-card.png)

## 呼び出しモード

LLM が `subagent` ツールを以下のいずれかで呼び出す:

| モード   | パラメータ                                             | 動作                                                      |
| -------- | ------------------------------------------------------ | --------------------------------------------------------- |
| Single   | `{ agent, task, effort?, timeout? }`                   | 1エージェント、1タスク                                    |
| Parallel | `{ tasks: [{ agent, task, effort? }, ...], timeout? }` | 最大8エージェントを並列実行（同時実行数最大4）            |
| Chain    | `{ chain: [{ agent, task, effort? }, ...], timeout? }` | 逐次実行。`{previous}` プレースホルダで前の出力を引き継ぐ |

`effort` はタスクの難度の水準で、`basic`・`pro`・`ultra` のいずれかです（[タスク難度モデルの設定](#タスク難度モデルの設定)）。水準が、子がどのモデルで動くかを決めます。`pi.subagent.explicitModels` を設定している場合、呼び出しは `model` も持てる（[呼び出しごとのモデル指定](#呼び出しごとのモデル指定)）。設定していなければ、ツールに `model` 引数はない。

各サブエージェントは独立した `AgentSession` として実行され、独自の LLM コンテキスト、ツールセット、任意の実行effort profileを持つ。子セッションはホストのセッションファイルと同じ場所の `subagents/` サブディレクトリに永続化される（`/resume` 一覧には出ない。ログ解析用に系譜が記録される）。出力を一度も出さなかった子はファイルを残さない。taskflow が有効なら、子のプロンプトの先頭近くの `pj:<project>` で、その project の index と rules が子に入る（[subagent の子への project context](taskflow.md#subagent-の子への-project-context) を参照）。

`timeout` はツール呼び出し開始からの期限を秒単位で指定する任意の正の有限数（最大は委譲の上限 `pi.childSession.timeoutSeconds`、既定 3300）。parallel / chain では top-level の値が準備・待機・全ステップを含む呼び出し全体に適用され、`tasks[].timeout` / `chain[].timeout` は拒否される。省略すれば呼び出しは委譲の上限の期限で動く。上限より長い値は `outcome=error` で拒否され、子は起動しない。Pi Studio の `/subagent` と `/@agent-name` は CLI の直接コマンドハンドラと異なり、LLM にツール呼び出しを促す文へ書き換えられる。Studio のスラッシュ構文には `timeout` フラグはなく、LLM のツール呼び出しでは top-level 引数を指定できる。

## 停止確認と結果

`pi.childSession.stopGraceSeconds`（machine-only、既定 30）は、期限到達や期限なしのキャンセルを含む停止要求後に確認を待つ秒数。未指定なら 30、無効値なら値ごとに一度警告して 30 に戻す。変更後の子に適用するには `/reload` を実行する。実行中の子には遡及しない。

`pi.childSession.timeoutSeconds`（machine-only、既定 3300）は、委譲 1 回の期限であり、`timeout` の上限でもある。skill-fork の 1 回の実行も同じ期限を持つ。未指定なら 3300、無効値（0 以下、2147483 超、数値でない）なら値ごとに一度警告して 3300 に戻す。委譲契約は `defaultTimeoutSeconds` と `maxTimeoutSeconds` としてこの値を報告する。変更後の子に適用するには `/reload` を実行する。

`operation` を省いた `subagent` の呼び出しは、子を background で起動してすぐ `runId` を返す。モデルはその後 `operation: "wait"`・`status`・`steer`・`stop` で子を追い、`operation: "run"` は子が終わるまでブロックする（詳細は subagent README の [Background runs](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#background-runs)）。background の run が、`wait` の最中でないときに終わると、結果は「Subagent result」カードとしてチャットに follow-up メッセージで届き、ターンが始まる。タブを閉じる・`/new`・`/reload`・終了では、そのセッションの background の run が止まり、結果は配信されない。

子が使った分は、その子を起動したセッションに加算され、`/session`（[sessions.md](sessions.md)）の合計とモデル別の行に数えられる。記録するのは子の run が終わったときで、モデルごとに 1 件。run が成功・失敗・停止・タイムアウトのどれで終わっても記録する。parallel と chain の呼び出しは子ごとに記録し、自分で subagent を起動した子の分には、その孫の分も入る。自分の model が付かない usage（子の中の compaction・branch summary・tool result）は、子の最後の応答の model に寄せて数える。background の run を記録するのは、結果がチャットに届くときだけ。自分のセッションが無くなった後に終わった run（上の、何も届かない場合）は記録されないので、その分はそのセッションの合計から抜ける。入力欄の下の数字には子の分は入らない（[sessions.md](sessions.md) 参照）。

ほかの子も同じ形で、その子を起動したセッションに、モデルごとに 1 件記録する。skill-fork の実行（`/skill:<name>`、または fork が答える `SKILL.md` の read）は、完了・失敗・停止のどれで終わっても、終わったときに、結果がチャットに届くより前に記録する。taskflow の `Agent` の呼び出しは、動いた試行をすべて記録するので、失敗のあとに別の候補へ進んだ呼び出しには、試行ごとに 1 件ずつ入る。`/btw` のサイド質問は、どの終わり方でも、尋ねたセッションに記録する。[settings.md](settings.md) の `pi.btw.enabled` を参照。どの子も、まだ動いている間に、その子を起動したセッションが入れ替わる（`/new`・`/reload`・タブを閉じる）と記録されず、その分はそのセッションの合計から抜ける。

subagent・skill-fork・taskflow の `Agent` ツールが起動する子セッションは、子が実行するコマンドにも期限を付ける。子の `bash`・PowerShell の呼び出しで期限のないものには 600 秒が入り、それより長い期限は 600 秒に切り詰められる。`pi.shellTimeout.enabled` の値にかかわらない（[settings.md](settings.md) 参照）。600 秒を超える処理は background で走らせて poll する。

解決参照を使わない呼び出しでは、有効な期限指定、停止要求、引数検証後のツール内エラー、登録済み子孫の停止未確認がある場合、結果の先頭行は `[subagent] outcome=…`（存在する `cause`、`run`、時刻、エラーを伴う）となる。範囲外の top-level `timeout`（例 `0`）はツールに届かない。pi の引数検証が汎用の `Validation failed for tool "subagent"` エラーで拒否し、`outcome=` 行は付かず、子も起動しない。詳細は [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#deadline-stop-confirmation-and-outcome)。parallel / chain では続けてタスク別の outcome 行が出る。`timeout` を渡さずに成功した呼び出しは、先頭行を追加せず従来の内容を保つ。`stopped` は最初の子の prompt と登録済み子孫が grace 内に決着したことを示す。`stop_unconfirmed` は確認できず処理が継続中の可能性があることを示す。いずれも既存の書き込み・外部送信を取り消さず、切り離された OS 子孫や拡張の背景処理の終了、呼び出し全体の厳密な実時間上限は保証しない。

skill-fork も `SKILL.md` の read 経路のキャンセルに同じ grace を使う。非完了の read 差替え結果には存在する場合 `outcome`、`cause`、`run` 属性が付く。`/skill:` の非完了結果は `[skill-fork] outcome=…` で始まる。ただし `/skill:` 入力経路自体はキャンセルできない。

同じ存在しないツールの名前を 3 回続けて呼んだ子は、[Tool Loop Guard](chat.md#tool-loop-guard) に止められる。このとき `subagent` の呼び出しは、先頭行が `[subagent] outcome=error` で返り、その行には `error=This operation was aborted`（または似た汎用の中断メッセージ）も含まれ、結果の本文も同じメッセージになる。結果は、Tool Loop Guard が原因だとは示さない。`[tool-loop-guard] aborting:` の行は、ウィンドウの開発者コンソールにある（詳しくは Tool Loop Guard の節）。定義に `extensions:` を宣言した子は、一覧にその id を書かない限り対象外である（下の「frontmatter によるツール／拡張の制御」を参照）。

## タスク難度モデルの設定

9 つの `pi.childSession.model.*` 設定を構成して、LLM が選択可能なタスク難度を公開します。難度レベルは `basic`（機械的作業）/ `pro`（通常の分析・実装）/ `ultra`（設計・診断・批判的レビュー）で、設定上の名称と LLM へ渡す値は同一です（名称が辞書昇順なので、キー辞書順の設定 UI でも難度昇順に並びます）。各レベルについて、provider とモデル ID をペアで設定します（例: `pi.childSession.model.ultraProvider` = `anthropic`、`pi.childSession.model.ultraModel` = `claude-sonnet-5`）。thinking レベルは `inherit`（親セッションの thinking を使用）または特定のレベル（`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`）に設定できます。

9 つの設定:

- basic: `pi.childSession.model.basicProvider`、`pi.childSession.model.basicModel`、`pi.childSession.model.basicThinking`
- pro: `pi.childSession.model.proProvider`、`pi.childSession.model.proModel`、`pi.childSession.model.proThinking`
- ultra: `pi.childSession.model.ultraProvider`、`pi.childSession.model.ultraModel`、`pi.childSession.model.ultraThinking`

設定パネル（`/settings`）では、各レベルが 1 行（**Subagent model (basic)**、**(pro)**、**(ultra)**）で、今使えるモデルからモデルと thinking レベルを選び、まとめて保存します。そのためパネルからレベルを半端な状態にすることはありません。[settings.md](settings.md#モデルの行) を参照してください。

LLM はタスク難度レベルのみを選択し、具体的なモデルと thinking 深度は設定で決定されます。レベルに provider またはモデルが設定されていない場合、そのレベルは LLM から利用できません。あるレベルに provider/model の一方だけが設定されている場合、サブエージェント設定全体が無効と見なされ、ペアが完了するかレベルがクリアされるまですべてのレベルが利用できなくなります。

レベルをクリアするには、その provider と model の**両方**を空にします（設定 UI からリセットしても同じです）。設定パネルのそのレベルの行の **Clear** は、これを 1 回で行います。片方だけを空にすると上記の half-set 状態になります。thinking は変更不要です——provider と model が空のレベルでは読まれません。

これらの設定は machine-scoped であり（workspace 設定では上書きできません）、**Pi: Reload Extensions & Settings**（`/reload`）を実行した後に開いているすべてのタブへ適用されます。処理中のタブには、処理が終わってから適用されます。

これらはサブエージェント専用ではありません。fork されるスキル（`pi.skillFork.enabled`）が frontmatter に `effort:` を宣言した場合、同じ 9 つの設定に対して解決されるため、ここで 1 レベル設定すれば両方で使われます。解決は `pi.subagent.enabled` に依存しません — skill fork だけを有効にしている場合でもレベルは適用され、ペアの設定ミスも報告されます。報告は、読み取る機能ごとにではなく、異なるミスごとに 1 回だけ表示されます。

## 呼び出しごとのモデル指定

既定では、LLM がサブエージェントに具体的なモデルを指定することはできません。LLM が選ぶのは `effort` のレベルで、モデルはエージェント定義の `model:` が決めます。`pi.subagent.explicitModels`（machine-only、既定は空）を設定すると、LLM が `subagent` ツールの `model` 引数でモデルを指名できる別の経路が開きます。

- `"registry"`: 子セッションが実行できるすべてのモデル。単一マシンでの利用に向きます。
- `{ "model": "<id>", "provider": "<provider>" }` オブジェクトの配列（`provider` は省略可）: ホストがモデル項目を指定します。非固定呼び出しでは項目の旧来の model-spec 展開が残ります。厳密な ID 認可が必要な場合は v2 を使ってください。
- 空（既定）: 経路は閉じています。ツールに `model` 引数はなく、それでも `model` が届いた場合は、エージェント定義や親のモデルへ黙って切り替わらず、"Explicit model channel is not configured." で拒否されます。

挙動:

- 実行ツールは `pi.subagent.enabled` が有効なときに読みます。読取専用の委譲契約は実行が無効でも観測します。skill-fork にこの経路はありません。変更後は **Pi: Reload Extensions & Settings**（`/reload`）を実行してください。
- 無効な値（`"registry"` でも、オブジェクトの配列でもないもの）は、問題を示すエラーメッセージを、異なるエラーごとに 1 回表示し、経路を閉じたままにします。その値は何も適用されません。
- LLM が `model` を渡すのは、利用者がモデルを指名したときだけで、指名のとおりに渡します。正確な id（id にはスラッシュを含みうる）か `provider/id` です。照合は大文字小文字を区別し、`sonnet` や `opus` のような alias は適用されません。未知または曖昧な名前は、選ばずに候補を列挙したエラーを返します。
- `model` と `effort` は同時に指定できません。single モードでも、`tasks[]` / `chain[]` の各項目でも同じです。
- 同じ経路が、委譲契約の resolve に `request.thinking`（利用者が指定した、または LLM が従う指示が model や effort と対にした thinking level）を載せることも許可します（[委譲契約の観測](#委譲契約の観測)を参照）。専用の設定はなく、`subagent` ツールに `thinking` 引数も増えません。経路を開くと、この要求は `pi.childSession.model.<level>Thinking` の値を置き換えられます。

解決規則、結果のフィールド、CLI での設定は [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#explicit-per-call-model-channel) を参照してください。

## 委譲契約の観測

`delegation_contract` ツールは、手順を子に渡すスキルやエージェント、つまりオーケストレーター向けです。サブエージェントを使うだけなら要りません。

- 読み取り専用で、子を起こさず、メインのセッションすべてに登録されます（`pi.subagent.enabled` が off のときも同じです）。
- `observe` は、サブエージェントの経路が `available` か `unavailable` か（理由つき: 設定が off、子のモデル設定が不正、またはセッションに呼べる `subagent` ツールがない）、有効な子のモデル設定、子が受ける制限を返します。
- `resolve` は、モデルまたは effort の 1 つの水準を確かめ、`subagent` の呼び出しが `expectedResolution` として渡す参照を返します。これで子は、その同じモデルで動きます。参照は `/reload` や再起動をまたいで有効で、モデルが使えなくなる・許可されなくなると `stale` になります。
- thinking の水準を `resolve` で固定できるのは、`pi.subagent.explicitModels` を設定している間だけです（[呼び出しごとのモデル指定](#呼び出しごとのモデル指定)を参照）。
- 許可の状態は公開されません。拒否は呼び出しごとに決まります。
- 規則の全文（参照が `stale` になる条件、固定した呼び出し、request の項目）は、[child-sessions.md](../../dev/child-sessions.md#delegation_contract観測用の-tool) と [subagent の README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#published-delegation-v2-contract) にあります。

## トラブルシューティング

### そのツールを有効にした覚えがないのに subagent が PowerShell を実行する

仕様どおりの挙動である。自分のセッションの既定 tool セットに `powershell` は含まれないが、`tools:` を宣言していない subagent／skill-fork の子セッションは既定セットではなく呼べる**全ての** tool を継承するため、そこでは active になる。[security.md](security.md) に挙げたガードはこの子セッションにも効き、agent 単位で無効化することはできない。特定の子から外したい場合は、その agent の `tools:` 宣言で使用可能な tool を列挙する — [エージェント定義](#エージェント定義)を参照。

### 追加したエージェントが subagent のカタログに出てこない

trust の変更（`/trust`）・primary root の切替・拡張トグルの変更は、いずれも `subagent` ツールの作り直し**と開いているタブの再生成**を伴うため（処理中のタブは処理が終わってから再生成される）、モデルが見るエージェントカタログは即座に更新される（ウィンドウ再読み込みは不要）。

例外はエージェント定義ファイル（`.pi/agents/*.md`、`~/.pi/agent/agents/*.md`）の追加・削除で、この場合はセッションが再生成されない。`/reload` でカタログ自体は作り直されるが、今開いているタブは作成時のツールインスタンスを持ち続ける。新しいタブを開く（またはタブを切り替えて戻る）と反映される。`/@エージェント名` のコマンドメニューはどちらの場合も即座に更新される。

## 関連設定

下の設定はどれも `subagent` ツールを作り直すときに読まれます。変えたら `/reload` を実行してください。設定パネル（`/settings`）では **VS Code settings**（**Child sessions**）に出ます。モデルの設定は 3 つの **Subagent model** 行にもあります（[settings.md](settings.md#モデルの行)）。

| 設定                                                                   | 既定           | 内容                                                                                                    |
| ---------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `pi.subagent.enabled`                                                  | off            | `subagent` ツールと `/@エージェント名` コマンドを有効にする                                             |
| `pi.subagent.contextMode`                                              | `none`         | 子が何を持って始まるか: `none` は新しいコンテキスト、`inherit` は親の履歴、`handoff` は引き継ぎテキスト |
| `pi.subagent.nested`                                                   | off            | サブエージェントが自分のサブエージェントを起こせるようにする                                            |
| `pi.subagent.depthLimit`                                               | 2              | ネストの最大の深さ                                                                                      |
| `pi.subagent.explicitModels`                                           | 空             | 呼び出しごとのモデル指定の経路（[上記](#呼び出しごとのモデル指定)）。machine スコープ                   |
| `pi.childSession.model.{basic\|pro\|ultra}{Provider\|Model\|Thinking}` | 空 / `inherit` | 3 つの難度の水準を決める 9 つの設定（[上記](#タスク難度モデルの設定)）。machine スコープ                |
| `pi.childSession.stopGraceSeconds`                                     | 30             | 停止要求のあと、確認を待つ時間（[上記](#停止確認と結果)）。machine スコープ                             |
| `pi.childSession.timeoutSeconds`                                       | 3300           | 1 回の委譲の期限。machine スコープ                                                                      |
| `pi.childSession.mcp.declaredChildren`                                 | `exclude`      | `tools:` を宣言した子に MCP を渡すか（[mcp.md](mcp.md#子セッション)）。machine スコープ                 |

`pi.skillFork.enabled` は別の機能（[skills.md](skills.md#別のセッションで動く-skillcontext-fork)）で、同じ子セッションと同じ難度の水準を使います。
