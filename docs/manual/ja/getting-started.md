# はじめに

> English: [en/getting-started.md](../en/getting-started.md)

インストールから最初のチャットメッセージ送信までを説明します。手順ごとに、画面に何が見えるはずかを書いたので、うまくいったかを確かめられます。VS Code 1.105 以降が必要です（Pi Studio は VS Code の[拡張ホスト](glossary.md#拡張ホスト)の中で動き、拡張ホストには Node.js 22.19 以降が要ります。VS Code がこの版の Node.js を同梱するのは 1.105 からです）。

## インストール

Pi Studio の拡張 ID は `gigamori.pi-studio` です。次のどちらの方法でも入れられます。

- **拡張機能のレジストリから。** 拡張機能ビュー（`Ctrl+Shift+X`）を開き、`Pi Studio` を検索して **Install** を押します。VS Code では Visual Studio Marketplace から、VSCodium など Open VSX を使うビルドでは Open VSX から入ります。ターミナルからは `code --install-extension gigamori.pi-studio`（`code` コマンドが `PATH` にあること）。
- **[VSIX](glossary.md#vsix) ファイルから。** 拡張機能ビューの **⋯** メニューから **Install from VSIX…** を選んでファイルを指定します（コマンドパレットの `Extensions: Install from VSIX…` でも同じです）。ターミナルからは `code --install-extension pi-studio-<version>.vsix`。

ソースから VSIX を自分でビルドするときは、[README](../../../README_ja.md) の開発セクションに従ってください。ビルドの詳細は [../../dev/architecture.md](../../dev/architecture.md) にあります。

画面に見えるもの: インストールが済むと、拡張機能ビューに **Pi Studio** が並び、アクティビティバーに **Pi** のアイコンが現れます。アイコンが出ないときは、VS Code をリロードします（`Developer: Reload Window`）。

## チャットパネルを開く

![新しく開いたサイドバーのチャット: 空の `Session 1` タブが 1 つ、空のタイムライン、ヒント `Type a message...` つきの入力欄。まだモデルを選んでいないので、モデルボタンは `unknown`](../images/getting-started-first-open.png)

- `Ctrl+Alt+3` を押す、または
- アクティビティバーの Pi アイコンをクリック、または
- VS Code のステータスバーの右側にある **Pi** をクリック

画面に見えるもの: サイドバーに **Chat** ビューが開きます。新しいチャットは空です。空のタイムラインの上に `Session 1` という名前の[タブ](glossary.md#タブ)が 1 つあり、下の入力欄には `Type a message...` というヒントが出ます。エディタタブでも開けます。両方に同時に表示されます。[chat.md](chat.md) を参照してください。

## 認証を設定する

[エージェント](glossary.md#エージェント)が答えるにはモデルが要り、モデルを使うには、その [provider](glossary.md#provider) へのサインインが要ります。どれから始めるか:

- **サインインできるサブスクリプションがある**（たとえば Anthropic、GitHub Copilot、ChatGPT アカウントでの OpenAI Codex、Google AI Ultra）: それでサインインします。`/auth` パネルで `Login` を押すと、ブラウザが開くので承認します。これが [OAuth](glossary.md#api-キーと-oauth) で、キーを持ち歩く必要がありません。
- **provider の [API キー](glossary.md#api-キーと-oauth)がある**: `Set Key` を押して貼り付けます。
- **どちらも無い、または自分の PC でモデルを動かしたい**（Ollama・LM Studio・vLLM・llama.cpp）: [providers.md](providers.md) を参照してください。ローカルのサーバにはアカウントが要りません。

![`/auth` パネル: provider ごとの行に認証元バッジ（Not set、API Key、OAuth）と、それに応じた操作ボタンが並ぶ](../images/auth-panel.png)

チャット入力欄に `/auth` と入力して `Enter` を押します（`/login`・`/logout` も同じパネルを開きます）。サインインできる provider が並びます。自分の provider を探して:

1. **Login**（ブラウザでサインイン）か **Set Key**（API キー）を押します。
2. パネルに出る指示に従います（**Login** ではブラウザで）。入力したキーは伏せ字になります。

画面に見えるもの: その provider の行のバッジが **Not set** から **OAuth** か **API Key** に変わります。Pi Studio は認証情報を [`~/.pi/agent/auth.json`](glossary.md#pi-の設定ファイル) に保存します。pi のコマンドラインツールと共有するファイルです。バッジとボタンの意味は [authentication.md](authentication.md) にあります。

## モデルを選ぶ

![モデルピッカー: 検索欄、カタログ鮮度の見出し、provider ごとにグループ化されたモデル行（コンテキストサイズと reasoning バッジ付き）](../images/chat-model-picker.png)

チャット入力欄で `/model` を実行します（入力行のモデルボタンを押してもかまいません）。モデルピッカーは**チャットパネルの中**に、タイムラインに重なる一覧として開きます。検索欄の下に、provider ごとにまとめたモデルが並び、各行にコンテキストサイズとバッジが付きます。入力で絞り込み、`↑` と `↓` で動かし、`Enter` で決めます。

画面に見えるもの: provider にサインインすると、その provider のモデルが一覧に現れます。1 つ選ぶと、入力行のモデルボタンにその名前が出ます。

**一覧が空のとき。** 認証情報が無いと、ピッカーにモデルは並ばず、更新の確認が終わると、見出しは `No selectable models · verify credentials` になります。ピッカーの故障ではありません。どの provider にもまだサインインしていないか、サインインがうまくいっていません。**認証を設定する**に戻り、自分の provider の行が **OAuth** か **API Key** になっていることを確かめてから、もう一度 `/model` を開いてください。

![認証情報が無いときのモデルピッカー: 見出しは「No selectable models · verify credentials」で、その下に「No matches」と出る](../images/getting-started-no-models.png)

reasoning に対応するモデルでは、入力行に [thinking level](glossary.md#thinking-level) のセレクタが出ます。選んだモデルが対応する段階が並びます: `off`・`minimal`・`low`・`medium`・`high`、対応するモデルでは `xhigh`・`max` も出ます（[chat.md](chat.md#thinking-レベル) を参照）。非対応のモデルでは表示されません。

デフォルトは設定パネル（`/settings`）の **Default model**・**Default thinking level** の行で指定できます — [settings.md](settings.md) を参照。

## 最初のメッセージを送る

![最初のメッセージと返答: 自分のメッセージ、エージェントが読んだファイルを示すツールカードとその下の使用量の行、答えとその使用量の行](../images/getting-started-first-message.png)

入力欄にメッセージを入力します。たとえば `Explain what this project does` です。`Enter` で送信します（`Shift+Enter` は改行です）。実行中の応答を止めるときは `Esc` を押します。

画面に見えるもの: あなたのメッセージがタイムラインに出て、エージェントが作業している間は `● Processing...` が表示されます。応答は、書かれるにつれてストリーミングで流れてきます。エージェントがファイルを読むなどのツールを使うと、タイムラインのその位置に[ツールカード](glossary.md#ツールカード)が出て、ツールが終わると出力が表示されます。応答が終わると、その下に使用量（トークンと費用）の小さな行が出ます。パネルは VS Code のダーク／ライトテーマに自動で合わせます。

## うまくいかないとき

- **インストールしても Pi のアイコンが出ない:** `Developer: Reload Window` を実行します。それでも出ないときは、VS Code が 1.105 以降か確かめます（`Help` > `About`）。
- **モデルの一覧が空:** 上の[モデルを選ぶ](#モデルを選ぶ)を参照してください。
- **メッセージが `No API key found for …` で失敗する:** 選んだモデルの provider にサインインしていません。`/auth` を実行してサインインするか、サインイン済みの provider のモデルを選んでください。
- **エージェントが答えない、または別のエラーが出る:** ログを見てください。[troubleshooting.md](troubleshooting.md#ログの場所) を参照。
- **ブラウザのサインインが終わらない:** [troubleshooting.md](troubleshooting.md#oauth-ログインが完了しないブラウザから戻っても反応がない) を参照してください。
- **Windows で、bash が見つからずシェルコマンドが失敗する:** エージェントのシェルツールには bash が要り、Pi Studio が使うのは Git Bash です。`Pi: Setup` が確認します（[setup.md](setup.md#1-ツールの確認)）。

## 次に読む

- [chat.md](chat.md) — 日常のチャットパネルの使い方: 添付、実行中の応答への追加、補完、コピー
- [sessions.md](sessions.md) — セッションの再開・フォーク・管理
- [authentication.md](authentication.md)、[providers.md](providers.md) — サインインの詳しい説明と、自分の PC のモデルのこと
- [security.md](security.md) — エージェントに触らせる範囲と、その制限の方法
- [setup.md](setup.md) — ガードを使う準備ができたら: `Pi: Setup` が案内に沿ってまとめて on にします
- [settings.md](settings.md) — 設定の全リファレンス
- [glossary.md](glossary.md) — このマニュアルで使う言葉
