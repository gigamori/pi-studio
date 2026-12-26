# AGENTS.md・rule などの context file

> English: [en/context-files.md](../en/context-files.md)

context file は、会話の始めにエージェントが受け取るテキストファイルです。同じ指示を何度も書かずに済みます。Pi Studio は 3 種類を扱います。

| 種類                                                                  | 置き場所                                                 | エージェントが受け取る時                     | 既定で on                           |
| --------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------- | ----------------------------------- |
| [`AGENTS.md` または `CLAUDE.md`](#agentsmd-と-claudemd)               | agent directory と、作業フォルダから上のすべてのフォルダ | 常に、システムプロンプトに入る               | はい                                |
| [サブフォルダの `AGENTS.md`](#サブフォルダの-agentsmdnested-agentsmd) | 作業フォルダより下のフォルダ                             | エージェントの作業がそのフォルダに届いた時   | いいえ。`pi.nestedAgentsMd.enabled` |
| [Rules directory](#rules-directorypirules-と-clauderules)             | `.pi/rules/` と `.claude/rules/`                         | 常に、必要な時に、または合うファイルを使う時 | いいえ。`pi.rulesDirectory.enabled` |

## AGENTS.md と CLAUDE.md

pi は、agent directory の `AGENTS.md`（`~/.pi/agent/AGENTS.md`。全プロジェクト共通）と、作業フォルダからファイルシステムのルートまでの各フォルダの `AGENTS.md` を読み、すべてシステムプロンプトに足します。1 つのフォルダでは 1 つのファイルだけを読みます。`AGENTS.override.md`・`AGENTS.md`・`AGENTS.MD`・`CLAUDE.md`・`CLAUDE.MD` のうち、最初に存在するものです。したがって `AGENTS.override.md` があるフォルダでは、その `AGENTS.md` は読まれず、`AGENTS.md` と `CLAUDE.md` の両方があるフォルダでは `AGENTS.md` だけが使われます。常に on で、設定はありません。pi CLI と同じ挙動です。

試すには:

1. ワークスペースフォルダに `AGENTS.md` を作ります。

   ```markdown
   # Project rules

   - Run `pnpm test` before you say a change is done.
   - Never edit files under `generated/`.
   ```

2. そのタブで `/reload` を実行するか、ウィンドウを再読み込みします。`/reload` は context file を読み直します。
3. 「このプロジェクトで守る規則は？」と尋ねます。エージェントが 2 つの規則を繰り返します。

これらのファイルは短く具体的に保ってください。1 行ごとに、すべてのリクエストと一緒に送られます。一部のファイルにだけ関わる規則は[rules directory](#rules-directorypirules-と-clauderules)へ、1 つのサブフォルダの規則は[そのサブフォルダの `AGENTS.md`](#サブフォルダの-agentsmdnested-agentsmd)へ置きます。

## サブフォルダの AGENTS.md（nested AGENTS.md）

pi は作業フォルダとその親の `AGENTS.md` は読みますが、サブフォルダのものは読みません。`pi.nestedAgentsMd.enabled` が on なら、Pi Studio は、エージェントの作業がサブフォルダに届いた時点で、そのフォルダの `AGENTS.md`（または上と同じ順で `CLAUDE.md`）をエージェントに知らせます。

**有効にする。** `pi.nestedAgentsMd.enabled` を `true` にして `/reload` を実行します。既定は off で、rules directory とは独立しています。

**例。**

```
repo/
  AGENTS.md                  (常に読まれる: 作業フォルダにある)
  packages/
    api/
      AGENTS.md              ("Use the http helper; never call fetch directly.")
      src/handler.ts
```

「`packages/api/src/handler.ts` に、リクエストのリトライを足して」と頼みます。エージェントが `handler.ts` を読みます。すると Pi Studio が、そのフォルダの未読の指示ファイルとして `packages/api/AGENTS.md` を名指しする、表示されないメッセージを会話に足します。エージェントはそれを読み、従います。

**見えるもの。** エージェントが、ファイルをまだ読んでいないフォルダで編集・書き込み・コマンド実行をしようとすると、その呼び出しは実行されません。ツールカードに `nested-agents-md: not run. Instructions that apply to this call have not been read:` に続けてパスと、`Read each with the read tool. Make this call again only in a later response, after you have seen their contents.` が出ます。エージェントはそのファイルを読み、呼び出しをやり直します。コマンドでは、`cd` と `git -C` で入るフォルダが対象です。

**子セッション。** サブエージェントと skill-fork の子も、`extensions:` の宣言が外していなければ受け取ります。taskflow の `Agent` ツールの子は常に受け取ります。`/btw` の side session は受け取りません。

## Rules directory（.pi/rules と .claude/rules）

rules directory は、小さな規則ファイルを多数置く場所です。各規則が、いつエージェントに届くかを自分で決めるので、テストファイルの規則は、テストに触れないセッションでは何も使いません。

**有効にする。** `pi.rulesDirectory.enabled` を `true`（既定は off）にして `/reload` を実行します。規則の置き場所:

- `<workspace>/.pi/rules/`。workspace が信頼されている間だけ読まれます（[Project Trust](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効)、`/trust`）。
- `<workspace>/.claude/rules/`。`pi.rulesDirectory.supportClaudeRules` が on（既定は off、`/reload` で反映）のときだけ読まれます。これらのファイルは、`CLAUDE.md` と同じく、プロジェクトの信頼に関わらず読まれます。clone したリポジトリの `.claude/rules/` は、`/trust` なしでシステムプロンプトに届きます。両方のフォルダに同じ相対パスのファイルがあれば、2 つの規則として数えます。

フォルダの中の `.md` ファイルはすべて規則です（サブフォルダも含みます）。追加・変更・削除したら `/reload` を実行します。

**書式。** 規則は Markdown で、2 本の `---` の間に任意の YAML ヘッダを置けます。ヘッダの後ろの文が規則そのものです。

| キー          | 意味                                                                   |
| ------------- | ---------------------------------------------------------------------- |
| `globs`       | パターン 1 つ、またはそのリスト。規則は、合うパスに適用されます        |
| `paths`       | `globs` と同じ（Claude Code の書き方）。両方あればパターンを合わせます |
| `description` | 規則が何についてかを書く 1 行                                          |

エージェントへ届き方は、規則が持つキーで決まります。

| 規則が持つもの                          | エージェントへの届き方                                                                                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `globs`/`paths` も `description` もない | 常に。本文がシステムプロンプトに足される                                                                                                                                                                                            |
| `description` だけ                      | システムプロンプトに 1 行の項目（description とファイルのパス）として載る。タスクが description に合うとき、エージェントがそのファイルを読む                                                                                        |
| `globs` または `paths`                  | あなたのメッセージが合うパスに触れたとき（`@src/app.ts` や `src/app.ts`）、システムプロンプトに入る。エージェントが合うファイルを読む・編集する・書いた後にも、表示されない文脈として入る（まだ文脈にある間は、もう一度は入らない） |

`globs` のある規則は `description` を使いません（globs が決めます）。パターンは、ワークスペースフォルダからの相対パスと照合します。`*` は `/` 以外の任意の文字、`**` は任意のフォルダ、`?` は 1 文字、`{a,b}` はどちらか、`[abc]` はそのうちの 1 文字です。`/` を含まないパターンはファイル名だけに合うので、`*.ts` はすべての `.ts` ファイルに合います。Windows では、エージェントがファイルを使った後の照合は大文字小文字を区別しません。形の壊れたパターンは、その規則だけが合わなくなります。

**例の 3 ファイル。**

`.pi/rules/style.md`。ヘッダなし。常に送られます。

```markdown
Write comments in English. Keep functions under 40 lines.
```

`.pi/rules/tests.md`。テストファイルが関わるときに送られます。

```markdown
---
globs:
  - "**/*.test.ts"
  - "tests/**"
---

Use the project's `fixture()` helper. Do not mock the database.
```

`.pi/rules/release.md`。必要なときに案内されます。

```markdown
---
description: Steps for cutting a release (version bump, changelog, tag)
---

1. Update `CHANGELOG.md`. 2. Bump the version. 3. Tag with `v<version>`.
```

**確かめる。** `style.md` を `.pi/rules/` に置き、設定を on にして `/reload` を実行し、「どの規則が見えますか？」と尋ねます。`tests.md` なら、`src/a.test.ts` に触れるメッセージを送って、同じ質問をします。

**子セッション。** 規則は、メインセッションと、サブエージェント・skill-fork・taskflow の `Agent` ツールの子で効きます。規則ファイルに書いた `<pi-studio-env>` のブロックは、環境の事実からは見えません（[トラブルシューティング](env-preamble.md#rules-directory-のファイルに置いた-pi-studio-env-のブロックが効かず既定の文面も届く)）。

## `AGENTS.md` 向けの規則の雛形

エージェントへの規則には、Pi Studio の作りから来るものがあります。同じ窓のチャットタブは 1 つの checkout を共有する、git worktree をどこに置くか、などです。長い command の流し方のように、エージェント一般の作業規則もあります。スキル `pi-studio-env` は、そのどちらの規則の雛形も持っています。雛形は既定ではなく例です。選ばない限り何も入りません。入れるファイルも自分で選びます。

`Pi: Setup` も、同じ雛形と環境ブロックを 1 つの一覧で勧めます。選んだものを、diff を見せたあと、グローバルかプロジェクトの `AGENTS.md` に書きます（[setup.md](setup.md#9-agentsmd-のルール)）。

雛形は `AGENTS.md` に入ります。pi は taskflow が on でも off でも `AGENTS.md` を読みます。taskflow の project の `rules.md` が注入されるのは taskflow が on の間だけで、`pi.taskflow.enabled` は既定で off です。そのため、どの設定でも効かせたい規則は `AGENTS.md` に、taskflow の project の管理に関わる規則は `rules.md` に置きます。雛形の対象は `AGENTS.md` だけです。

同梱の雛形と、`policy` が各雛形について出す 1 行の説明です。

| id                | 説明                                                                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-checkout` | Chat tabs and sessions share one checkout: keep others' changes, stage by path, no branch switching without a go-ahead                                   |
| `build-output`    | Do not write build output in the shared checkout: build in a git worktree under the workspace folder                                                     |
| `worktree`        | Create git worktrees in a git-ignored directory under the workspace folder                                                                               |
| `long-runs`       | Long-running commands: a deadline from the work (600 seconds foreground), background runs with a log and polling, delegation, short single-purpose tests |
| `line-endings`    | Keep each file's line endings; in Git Bash use sed -b -i                                                                                                 |

入れた雛形は、`id` が雛形の id の `<pi-studio-env>` ブロックで、文面は見出しと `- ` の箇条です。見出しは `## Pi Studio: …` ですが、Pi Studio に依らない `line-endings` だけは `## Line endings` です。

```
<pi-studio-env id="worktree">
## Pi Studio: git worktrees
- Create git worktrees under the workspace folder in a directory that `git check-ignore` reports as ignored (e.g. `.worktrees/`); if there is none, ask before adding one to `.git/info/exclude`.
</pi-studio-env>
```

- `policy` は使い方と雛形の一覧を出力し、終了コード 0 で終わります。`policy <id>` はその雛形をブロックの形で出力し、終了コード 0 で終わります。同梱に雛形のない id と `env` は、使い方と一覧を標準エラー出力に出し、終了コード 2 で終わります。`env` のときは、`env` は環境のブロックで雛形ではなく、`generate` と `install` で扱うと添えます。
- `install [global|project] --policy <id>` は、そのフォルダで pi が読むファイルに雛形を追加するか、`id="<id>"` とちょうどその綴りで書かれた最初のブロックを置き換えます。環境のブロックの `install` と同じ流れです。1 回目は何も書かず、diff と `Plan digest` を出力し、同じコマンドに `--yes <digest>` を付けると書きます。ファイルの選び方、改行コードと BOM、拒否、置き換えの警告、link の警告も同じです。1 回の実行で入れる雛形は 1 つです。`--policy` は `install` にしか使えません。
- `install project --policy <id>` は、この機械の事実についての警告を出しません。雛形にはそれがないためです。
- 入れた雛形の文面は、自分で書き換えてかまいません。雛形にはバージョン番号がないので、`check` は書き換えた行を毎回差として出します。
- 規則の雛形が、環境の事実を止めたり置き換えたりすることはありません。既定の文面、時刻、bash 行は、環境のブロックだけに従います。

`AGENTS.md` を設定するには、エージェントに普通の言葉で頼みます。たとえば「Pi Studio の規則で AGENTS.md を設定して」です。エージェントは `check` を実行し、`policy` の一覧と環境のブロックの 1 行の説明を見せて、どれをどこ（`global` か `project`）に入れるかを尋ねます。選ばれたものを 1 つずつ入れ、そのたびに diff を見せ、同意があってから書きます。雛形がファイルにすでにある文面と食い違うときは、先にその箇所を見せます。

repo の中に置いた git worktree は、repo のフォルダの下にあります。git が無視していても、テスト、lint、build、ファイル監視がそのファイルを拾うことがあります。フォルダの除外の仕組みはツールごとに違うので、雛形はこれを扱いません。使っているツールの除外を確認してください。

## 関連ページ

- [env-preamble.md](env-preamble.md): すべてのセッションが受け取る環境の事実
- [model-prompts.md](model-prompts.md): 1 つのモデルだけに足す文
- [security.md](security.md#project-trustpiprojecttrustrequireexplicittrustデフォルト-有効): プロジェクトの規則に信頼が要る理由
- [settings.md](settings.md#context-extensions): `pi.rulesDirectory.*` と `pi.nestedAgentsMd.enabled` の行
