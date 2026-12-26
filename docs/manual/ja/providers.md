# Providers

> English: [en/providers.md](../en/providers.md)

**`/providers`** を実行すると、[`~/.pi/agent/models.json`](glossary.md#pi-の設定ファイル) の [provider](glossary.md#provider) 定義を編集するパネルが開きます。ローカル/自己ホストの endpoint（Ollama・vLLM・LM Studio 等）やその他の独自 provider を、JSON を手編集せずに宣言できる場所です。[authentication.md](authentication.md) が扱う _認証情報_（API キー・OAuth）とは対になる関係で、こちらはその認証情報が紐づく _provider 定義_ を管理します。自分の PC で動かすモデルサーバを足すときは、[provider を追加する](#provider-を追加する)へ進んでください。

## 編集できる項目

![`/providers` パネル: 上に models.json のパス、**+ Add** と **Refresh**。**Config** の行（**Delete** 付き）と **Built-in** の行にモデル数が出る。下に **Cancel** と **Apply**](../images/providers-panel.png)

各 provider エントリについて、このパネルは **Base URL**・**API**・**API Key**・**model id の一覧** の 4 項目のみを編集します。models.json のそれ以外のフィールド（`name`・`oauth`・`headers`・`compat`・`authHeader`・`modelOverrides`）はそのまま保全され、Apply が触ることはありません。[models.dev 取り込み](#modelsdev-から-provider-を取り込む実験的機能)が書く場所は 2 つあります。1 つは `models.dev/…` という名前のエントリで、取り込みが管理し、更新するとエントリ全体が置き換わります。もう 1 つは `openai-codex` の `models` と `modelOverrides` で、[モデルの追加](#openai-codex-にモデルを追加する)が、選んだ id について書きます。

**API** は pi がその endpoint に対して話すリクエスト形式で、一覧から選びます。新規 provider は `openai-completions` が初期選択です。llama.cpp・Ollama・vLLM・LM Studio はいずれもこの形式なので、ローカル endpoint なら通常は変更不要です。拡張が登録した独自の api id を使う場合は `custom…` を選んで入力してください。

model を 1 件でも列挙する provider には **API** と **Base URL** の両方が必須です。どちらかが欠けると pi は model 定義を構築できないため、Apply は保存を拒否します。組み込み provider と同じ id で上書きする場合は両方を継承するため、空のままでも構いません。models.json にすでにその行がある場合も同じです（[モデルの追加](#openai-codex-にモデルを追加する)の後の `openai-codex` など）。

**decision model と image model は保たれます。** provider の `models` には、decision model（`"type": "classifier"`）と image model（`"type": "image"`）も入れられます。model の一覧に出るのは chat モデルだけです。ほかのものは一覧の下に、**Other model types (kept as written)** として読み取り専用で 1 行ずつ出ます（たとえば `decision model: gemma4 (typesafe-system-one)`）。行の件数は `1 model(s) + 1 typed` のように出ます。Apply はこれらを変更せず、chat モデルと id が同じ decision model でも変わりません。編集は models.json で行います（[decision サーバの宣言](security-shell-review.md#decider-サーバとモデル)）。次の 3 点があります。

- **Delete** は provider ごと消すので、これらも消えます。確認の表示がそれを示します: `Confirm delete (and 1 decision model)?`。
- そのような provider の **API キーを空にする**と、警告が出ます。保存は止まりません。decision model と image model も同じキーを使うので、キーが無いと、**Set Key** で保存したキーが無い限り使えません。
- **Base URL を空にする**ことは、ファイルの provider に base URL があり、decision model か image model が自分の base URL を持たないとき、断られます。base URL が無いと pi はそのモデルを読み込めないためです。メッセージにそのモデルの名前が出ます。

built-in provider・[拡張](glossary.md#拡張)が登録した provider・Radius OAuth を使う provider（`oauth: "radius"`）の行は読み取り専用で表示されます。models.json エントリが無い、またはこのパネルが安全に書き戻せないためです。

**model id の変更は再作成になります。** リネームという概念はなく、id の編集は「旧エントリの削除＋新エントリの追加」として保存されるため、その model に付いていた追加フィールド（`cost`・`compat`・`contextWindow` 等）は失われます。model 編集欄にはその旨の注意書きが表示されます。

provider も同様です。1 回の操作の中で削除してから同じ id で追加し直すと、新規エントリとして書き込まれるため、通常の編集では保全されるフィールド（`name`・`compat`・`headers` 等）は戻りません。まっさらにしたいときはこの手順、そうでないときは行をそのまま編集してください。

## provider を追加する

自分で動かしているモデルサーバ（Ollama・LM Studio・vLLM など、OpenAI の chat API に対応するサーバの大半）を足すときの手順です。（llama.cpp の router サーバなら、[組み込みの provider](#組み込みの-llamacpp-provider)のほうが簡単です。）次のものを用意します。

- サーバが動いていること。
- サーバのアドレス。これらのサーバでは `/v1` で終わります（Ollama は既定で `http://localhost:11434/v1` で待ち受けます）。
- モデルの id を 1 つ。サーバが呼ぶとおりの名前です（Ollama なら、pull したモデル。たとえば `qwen2.5-coder:7b`）。

1. チャット入力欄に `/providers` と入力します。パネルに、pi が知っている provider が並び、それぞれにバッジが付きます: **Built-in**、**Extension**、**Config**（`models.json` のエントリ）。ここで編集できるのは **Config** の行だけです。
2. 上の **+ Add** を押します。`provider id` というヒントの入力欄が出ます。短い名前（たとえば `ollama`）を入力して **Add** を押します。モデルピッカーには、この名前が provider として出ます。空の id や、一覧にすでにある id は、メッセージが出て受け付けられません。
3. 新しい行が開き、**Base URL** にカーソルが入ります。行を埋めます。
   - **Base URL**: サーバのアドレス。Ollama なら `http://localhost:11434/v1`。
   - **API**: `openai-completions` のままにします。これらのサーバはこの形式です。
   - **API Key**: キーが要らないサーバなら空のままにします。このとき、パネルはプレースホルダを保存し、provider がモデルピッカーに出るようにします（[キーが不要な provider](#キーが不要な-providerローカルサーバ)を参照）。サーバがキーを要求するときは、ここに入力します。
   - **Models**: **+ Add model** を押して、モデルの id を入力します。ピッカーに出したいモデルの数だけ行を足します。

   ![`/providers` パネルで開いた新しい `ollama` の行（**Apply** を押す前）: Base URL は `http://localhost:11434/v1`、API は `openai-completions`、API Key は空、モデル id は `qwen2.5-coder:7b`。下に「1 change(s) pending」と **Cancel**・**Apply** が出る](../images/providers-add-local.png)

4. 下の **Apply** を押します。パネルが `models.json` を書き、[`/auth` パネル](authentication.md)と、開いているモデルピッカーを更新します。モデルを列挙しているのに **Base URL** か **API** が空のときは、Apply は保存を拒否します。
5. `/model` を開きます。自分の provider のグループに、足したモデルが並ぶので、1 つ選んでメッセージを送ります（[getting-started.md](getting-started.md#モデルを選ぶ)）。

画面に見えるもの: **Apply** のあと、行に **Config** バッジと `1 model(s)` が出て、`/auth` にもその provider が **Config** バッジで並びます。Config の行にはキー操作のボタンはありません（[authentication.md](authentication.md#行の見かた)）。あとで変えるときは、`/providers` を開いて行を展開し、編集して、もう一度 **Apply** を押します。

## 組み込みの llama.cpp provider

Pi Studio は pi の llama.cpp 拡張を同梱しているので、llama.cpp の router サーバのために models.json に entry を書く必要はありません。[認証パネル](authentication.md)で `llama.cpp` の **Set Key** を押すと、サーバの URL と任意の API キーを尋ねます。どちらも空のままなら、URL は `LLAMA_BASE_URL`、無ければ `http://127.0.0.1:9931` で、キーは無しです。サインインすると、provider はサーバのモデルを並べ、モデルごとの [thinking level](glossary.md#thinking-level) と、モデルピッカーの label（たとえばモデルの出どころの preset や cache）を出します。`/llama` は、モデルの load・unload と Hugging Face からの download をする画面を開きます。provider と `/llama` は、このように保存した認証情報か、VS Code の process の環境変数 `LLAMA_BASE_URL` のどちらかで使えます。どちらも無いと、`/llama` は `/login llama.cpp` を促す警告を出し、画面を開きません。

同じサーバへの経路は、どちらか一方にしてください。

- 組み込みの provider はサーバにモデルを尋ねるので、一覧はサーバに従います。llama.cpp の router サーバに使います。
- models.json の entry（このパネル）は、endpoint と各モデルの id を手で書きます。それ以外の `openai-completions` サーバや、llama.cpp のサーバを固定の一覧に留めたいときに使います。

models.json の entry に id `llama.cpp` を付けないでください。組み込みの provider に重なり、重なったときの挙動は確かめていません。別の id にしてください。

組み込みの provider と `/llama` を外すには、[`settings.json`](glossary.md#pi-の設定ファイル) の `extensions` に `-builtin:llama.cpp` を足して `/reload` を実行します（[settings.md](settings.md)）。

## API キーの設定・削除

API キー欄はマスクされ、値が事前入力されることもありません。現在の値がパネルへ渡されることは無く、代わりに点だけの placeholder が表示され、その下の caption が意味を説明します（`set (literal)`・`set (command)`・`set (env: 変数名)`・`keyless (placeholder)` のいずれか。後者は下記参照）。この placeholder をクリックすると全選択されるので、そのままタイプすれば丸ごと置き換わります。一度編集した後は普通のカーソル操作で自由に編集できます。

- **placeholder をそのままにして保存** — キーは変更されません
- **新しい値を入力して保存** — その値がキーになります
- **欄を空にして保存** — キーが削除され、provider は下記の _keyless_ として保存されます。欄の状態が保存済みの状態と異なる間は ↺ ボタンが表示され、元に戻せます

### キーが不要な provider（ローカルサーバ）

pi は、認証を一切要求しないサーバ（llama.cpp や素の vLLM のような、ただの `openai-completions` endpoint）であっても、**何らかの**認証情報が設定されていない provider をモデルピッカーで選択可能にしません。以前表示されたモデルは、認証情報を削除した後も「利用不可」の行として残ることがあります。API Key 欄を空にして保存すると、pi が公式に案内する回避策である placeholder 値（`"none"`）が書き込まれ、provider がピッカーに現れるようになります。caption は保存前にこれを予告し（「空のまま保存すると keyless placeholder を書き込みます」）、保存済みの keyless provider を開き直すと欄は空のまま `keyless (placeholder)` という caption が表示されます。新規に追加した provider は既定で keyless です — endpoint が実際にキーを要求する場合のみ何か入力してください。

## 保存

**Apply** を押すとファイル全体を書き換えます（そのため models.json 内のコメントや末尾カンマは失われます — 検出した場合、セッション中最初の 1 回だけ警告します）。反映は 2 段階です。パネル自身の一覧はすぐに更新され、続けて pi が定義を再読み込みした後、`/auth` パネルと開いたままのモデルピッカーが更新されます。閉じたピッカーを再表示することはなく、次回開いた際に最新の利用可能な一覧を読みます。到達不能な endpoint があると反映に時間がかかることがあり、確認に失敗しても表示済みの行は消しません。現在選択中のモデルが属する provider を編集・削除した場合は再選択を促す通知が出ます。再選択するまで、実行中のセッションは古い provider 値を使い続けます。

Tools パネルと同様、応答のストリーミング中は Apply がブロックされます。

## 壊れた models.json からの復旧

models.json が全くパースできない状態（多くは手編集による無効な JSON）の場合、パネルは provider 行の代わりに **Open models.json** ボタン付きの警告帯を表示します。パースが通らない限り安全に編集できるものが無いためです。ボタンを押すとファイルがエディタタブで直接開きます。そこで修正して保存し、**Refresh**（または `/providers` を開き直す）で行を復帰させてください。

パネルを開かなくても通知で分かります。Pi Studio がセッションを始めるときに models.json を読めなかった場合（JSON が不正、または内容がスキーマに合わない場合）、`models.json error:` で始まる警告の通知に pi が伝える内容が表示され、直すまでそのファイルのモデルは使えません。拡張が provider を登録できなかった場合も、同じ形でエラーの通知が出ます。同じメッセージは、その後に開くセッションでは繰り返しません。`/reload` を実行すると、同じ問題が残っていれば、次に Pi Studio がセッションを始めるときにもう一度表示されます。別のエラーになったときは、`/reload` をしなくても、次に Pi Studio がセッションを始めるときに表示されます。

## `/auth` パネルから

**Config** バッジが付き、その出所が `models.json` のキー（拡張の既定値ではない）である行には **Configure…** ボタンが表示され、対応する provider を展開した状態でこのパネルを開きます。詳細は [authentication.md](authentication.md#行の見かた) を参照してください。

## models.dev から provider を取り込む（実験的機能）

[models.dev](https://models.dev) は AI provider とそのモデルのカタログを公開しています。**`pi.experimental.modelsDevImport`** を有効にすると、パネルからその provider を 1 つ models.json に写し、後で更新でき、削除は他の行と同じようにできます。設定は既定で off、かつ machine スコープなので、ユーザー設定で有効にしてください（ワークスペースの `.vscode/settings.json` では有効にできません）。Settings パネルでは読み取り専用で表示されます。off に戻すと取り込みの UI は隠れ、取り込み済みのエントリは普通の行として残ります。

これは同梱の `register-models-dev-providers` 拡張とは別の機能です。拡張は実行時に `models-dev/<id>` という名前の provider を登録するだけで、models.json には書きません。取り込みが書くのは `models.dev/<id>`（ハイフンではなくドット）です。拡張が同じ上流を登録している場合は、取り込みの一覧と確認で「モデルが二重に出る」と警告します。確認すれば取り込みは進みます。

### 取り込み

1. **Import from models.dev** を押します。押した時点でカタログを取得します（約 13 MB、通信では約 0.8 MB）。カタログは取り込みの画面を開いている間だけメモリに持ち、ファイルには保存しません。頼むまで取得はしません。
2. 一覧から上流を選び（名前か id で絞り込めます）、**Import** を押します。
3. 書き込む内容を、パネルの中で確認します。モデルと、**リクエストの送り先**（新しいものを先頭に `NEW` で表示）です。この時点ではまだ何も書かれていません。**Write to models.json** で書き込み、**Cancel** でやめます。

新しいエントリは `models.dev/<上流の id>`（例: `models.dev/lmstudio`）です。provider の `name`・`baseUrl`・`api` とモデルを持ちます。モデルが `api` や `baseUrl` を自分で持つのは、provider の値と違うときだけです。モデルと endpoint の選び方は次のとおりです。

- chat モデルで、tool call に対応し、deprecated でないものだけを残します。
- API は次の順に選びます: Chat Completions（`openai-completions`）、Messages（`anthropic-messages`）、Responses（`openai-responses`）、Generate Content（`google-generative-ai`）。モデルが使えるアドレスで提供している最初のものを使います。
- 使えるアドレスは、`https`、またはこのマシン上の `http`（`127.0.0.1`・`[::1]`・`localhost`）で、`${…}` が未解決で残っていないものだけです。使えるアドレスのモデルは落とされ、残るモデルが無い上流は取り込めません。
- 料金・上限・画像入力・models.dev が挙げる thinking level は引き継ぎます。
- Generate Content のモデルで、id に `gemini` か `gemma` を含むものは、`compat` に 3 つのキー（`thinkingConfig`・`requiresToolCallId`・`supportsStrictMode`）も持ちます。値は、モデルの id と、models.dev がそのモデルに thinking level を挙げているかから決めます。pi は、thinking を level と token 予算のどちらで送るか、tool call の ID を送るか、tool に strict mode を使うかを、これで決めます。Generate Content のほかのモデルには付きません。

**API キーは書き込まれません。** 取り込んだ後で、次のいずれかの方法でキーを与えてください。それまでモデルピッカーには出ません。

- `/auth` で保存する。キーは models.json の外に保存されるので、更新の影響を受けません。
- または行の **API Key** 欄に `$NAME` と書いて環境変数を読ませる。models.dev が想定する変数名はヒントとして表示しますが、書き込みはしません。環境変数は自動では使われません。
- このマシン上のサーバ（`127.0.0.1` を送り先とする LM Studio など）なら、行を展開して **Use keyless** を押し、Apply します。pi の keyless placeholder が保存されます（上記参照）。

`enabledModels` で取り込んだモデルをすべて選ぶには `models.dev/**` を使います。`*` 1 つは `/` を越えず、取り込んだ provider の id にもモデルの id にも `/` が含まれるので、`models.dev/*` は何にも一致しません。

### 更新

取り込み済みの行には **Update** ボタンがあり、一覧でも取り込み済みの上流は **Update** と表示されます。カタログをもう一度取得し、同じ確認を、何が変わるかとともに出します。

- **リクエストの送り先。** 新しいデータが加えた送り先は `NEW`、外れた送り先は「使われなくなる」として並びます。確認する前に必ず読んでください。更新は、API キーが送られる先を変えます。
- **エントリ全体が置き換わります。** `apiKey` は引き継がれます（パネルで書いた `$NAME` や `none` は残ります）。それ以外で models.dev が提供しないものは失われ、確認に一覧が出ます。`headers` や `modelOverrides` などのキー、モデルの追加フィールド、手で足したモデルが対象です。一覧に出ずに失われるものが 1 つあります。モデルの `compat` の中に自分で足したキーは、新しいモデルにも `compat` があるとき、置き換わり、確認ではそのモデルが変更ありと示されるだけです。Generate Content の Gemini・Gemma のモデルと、`maxTokensField` が付く Chat Completions のモデルが該当します。
- **以前に取り込んだエントリが Google の `compat` のキーを得るのは、ここだけです。** **Update** を押すまで、そのエントリは書いたときのままです。押した後は、Generate Content の Gemini・Gemma のモデルがすべて、リクエストが変わらないものも含めて、変更ありとして確認に並びます。
- 差が無ければ、確認は出ず、何も書きません。

取り込んだ行をパネルで編集することもできますが、更新は models.dev が提供するモデルとフィールドを上書きします。

### openai-codex にモデルを追加する

取り込みの一覧の `openai` の行には、もう 1 つのボタン **Add models to openai-codex…** があります。`models.dev/openai` という provider は作りません。models.dev の `openai` 上流のモデルを、pi がすでに持つ `openai-codex`（ChatGPT のサインインで使う Codex）へ写します。主な使い道は context window です。models.dev は、pi の組み込みの Codex が 272,000 や 500,000 としているモデルに、最大 1,050,000 トークンを載せています。

1. ボタンを押します。パネルに候補が並び、それぞれに pi が今使う [context window](glossary.md#コンテキストウィンドウ) と、models.dev の値が出ます。
2. 書き込むモデルにチェックを付けて **Review changes** を押します。確認に、id ごとに書く内容とリクエストの送り先が出ます。
3. **Write to models.json** で書き込み、**Cancel** でやめます。

候補になるのは、tool call に対応し、deprecated でなく、Responses protocol で提供されるチャットモデルです（Codex は `openai-codex-responses` で話します）。**`pi.experimental.modelsDevImportExclude`** の要素を含む id は候補から外れ、外した件数は picker に出ます。既定は `healthcare`・`cyber`・`audio` です。要素は大文字小文字を区別しない id の一部として一致し、ワイルドカードは使えません。空の配列なら何も除きません。この設定は候補を隠すだけで、models.json にすでにあるモデルには触れません。

最初からチェックが付くのは、models.json にエントリが無いモデルです。`models` のエントリか override がすでにあるモデルは付かないので、手で書いたモデルは、自分でチェックしたときだけ置き換わります。context window がすでに models.dev の値と同じモデルは選べません。

選んだ id ごとに、次を書きます（id ごとの `models` のエントリと override は 1 組として書き直し、merge しません）。

- **pi がすでに持つモデル:** `modelOverrides.<id> = { "contextWindow": <models.dev の値> }`。組み込みのモデルのそれ以外（`compat`・入力の上限・thinking level・料金）は pi の持つ値のままです。その id の `models` のエントリは、組み込みのモデルを丸ごと置き換えてしまうので消します。その id の既存の override は置き換わり、ほかのキーは失われます。消えるものは確認に並びます。
- **pi が持たないモデル:** models.dev の名前・料金・context window・最大出力・thinking level を持つ `models` のエントリ。`compat` と入力の上限は付きません。同じ id の既存のエントリはその位置で置き換わり、その id の override は消えます。
- `openai-codex` のそのほかのキーと、選ばなかった id には触れません。

**`api`・`baseUrl`・キーは書きません。** models.dev がこれらのモデルに挙げる送り先は `https://api.openai.com/v1` で、Codex の送り先ではありません。書くと ChatGPT のサインインがそこへ送られます。モデルは組み込みの Codex の API と送り先に解決されます。書く前に、Pi Studio は書くエントリを一時の pi runtime にかけ、pi が受け付け、選んだ id がすべて組み込みの Codex の API と送り先に解決され、context window が表示した値になるときだけ書きます。provider に別の場所を指す `baseUrl` があれば、書き込みは止まります。

context window は models.dev の値で、Codex に確かめずに書きます。Codex がそれだけ長い prompt を受け付けるか、一覧のモデルをすべて提供するかは確かめません。追加を取り消すには、パネルでそのモデルの行を消すか（`models` のモデル）、models.json を編集します（override）。

### 保存前の変更があるとき

パネルに保存前の変更（編集した行、誤りのある API Key 欄、入力中の **Add**）があるあいだは、取り込みも更新もモデルの追加も始められません。先に **Apply** か **Cancel** してください。確認が開いている間、行と **Apply** は入力を受け付けません。書き込んだ後は、パネルがすべての行をファイルから作り直すので、以前の編集が保存前の変更として残ることはありません。パネルは開いたままです。

**Apply** と同様に、応答のストリーミング中は取り込みも更新も実行されず、確認を出した後で models.json が変わっていた場合は、やり直しを求めます。書く前に、pi 自身の検証でそのエントリを確かめ、pi が受け付けないなら何も書きません。確かめるのは書くエントリだけで、ファイルのほかの部分は対象外です。

取り込みは、`/providers` のほかの機能と同じく、ブラウザのページ（[Browser Access](browser-access.md)）からは使えません。
