# Role-mode

> English: [en/role-mode.md](../en/role-mode.md)

Role-mode は、エージェントに、1 ターンだけ、**どう**進めるか（**mode**。`plan` や `debug` など）と、**誰として**答えるか（**role**。`senior backend engineer` など）を伝える機能です。メッセージの先頭に `mode:plan` や `role:"senior backend engineer"` と書くか、入力欄の上の行で選びます。すると Pi Studio は、そのターンの system prompt にだけ、対応する指示を足します。メッセージにスラグが無ければ何も足されず、エージェントは role-mode が無いときと同じように動きます。

backtick で囲んだスラグ（`` `mode:execute` ``）は言及として扱われ、モードを呼び出さない — インラインコード span は検出対象から除外されるため、質問文中でモード名を引用してもそのターンのモードは切り替わらない。

ターンが provider の使用量制限で終わり、[使用量制限の自動再開](usage-limit-resume.md)が再開した場合、そのターンに role-mode が組んだ system prompt（mode と role）が、再開の run にも付け直される。再開のメッセージにスラグが無くても同じ。

## 有効にする

Role-mode は**既定では off** で、Pi Studio に同梱されています。`~/.pi/agent/extensions/` への別インストールは要りません。

1. `pi.roleMode.enabled` を on にします（VS Code の設定、または設定パネル `/settings` の **VS Code settings** セクション）。
2. すでに開いているチャットでは `/reload` を実行します。

見えるもの: 入力欄の上の行に **mode** のドロップダウンと **role** のボタンが出ます。mode を持つターンでは、答えが `[Mode: <name>]` の行で始まります。`/mode` や `/role` というスラッシュコマンドはありません。`/btw`（[sessions.md](sessions.md#横からの質問btw)）も `mode:` や `role:` を受け付け、同じ mode を使います。

## mode と role を選ぶ

mode と role は、メッセージの中の `mode:<name>` と `role:<value>` として書きます。自分で打ってもよく、入力欄に入れてくれる下の 2 つのコントロールを使ってもかまいません。

- `mode:<name>` は、[mode の一覧](#mode-の一覧)の mode の名前か別名です。名前は検索の前に小文字にされ、知らない名前では mode は適用されません。
- `role:<value>` は、1 語（`role:reviewer`）か、複数の語のときは二重引用符で囲んだ text（`role:"senior backend engineer"`）です。
- スラグは、メッセージのどこにあっても、ひとつの語として立っていれば有効で、最初の `mode:` と最初の `role:` だけが数えられます。どちらか一方だけでもかまいません: role だけならエージェントに role が渡り、mode だけなら mode が渡ります。
- mode を持つターンの答えは、`[Mode: <name>]` の行で始まります。
- コマンドパレットの **`Pi: Pick Role (role-mode)`** は、role のボタンと同じダイアログを開きます。いつも一覧に出ますが、`role:` のスラグが効くのは `pi.roleMode.enabled` が on の間だけです。

2 つのコントロールがコロン slug を入力欄に挿入する。どちらもツールバーではなく、入力欄の上の context row に、project セレクタの隣にある。`pi.roleMode.enabled` が on の間だけ表示される（既定は off）。同じ行の project セレクタ、`?`、`+` は `pi.taskflow.enabled` が on の間だけ表示され（こちらも既定は off）、両方の設定が off のときは行ごと隠れる:

| 起点                   | 挙動                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **context row `mode`** | 全 mode（ビルトイン + ユーザ override）のドロップダウン select。mode を選ぶと入力先頭 prefix に `mode:<name> ` を追加する。ただし入力が slash コマンドや `!` の shell コマンドのときは、select だけが変わり入力欄は変わらず、次の通常メッセージが mode を運ぶ。`(none)` を選ぶとその先頭 `mode:` prefix を除去する。本文中に literal として書かれた `mode:<name>` は変更しない。alias は元モード名と並べて表示。先頭に `mode:<name>` のある text が入力欄に入れられたとき（fork や `/tree` が戻すメッセージ、戻される待ち行列のメッセージ）は、select にその mode があれば select もその mode に変わる。select が隠れているときは空のまま |
| **context row `role`** | 人型アイコンのボタン。クリックでチャットパネル内に入力ダイアログ（「Role for next turn」）が開く。空白なしは `role:<value> `、空白ありは `role:"<value>" ` として挿入。ダイアログはボタンを押した画面に開き、role はその画面の入力欄に入る。サイドバーと別のセッションを表示するエディタタブでも同じ                                                                                                                                                                                                                                                                                                                                      |

![入力欄の上のコンテキストの行: プロジェクトのドロップダウン、? と + のボタン、mode のドロップダウン（plan）、role のボタン。入力欄には、これらが書いた `pj:` と `mode:` の接頭辞が入っている](../images/chat-context-row.png)

![チャットパネル上の「Role for next turn」ダイアログ: プレースホルダ「e.g. senior backend engineer」の入力欄と Submit / Cancel ボタン](../images/role-mode-role-input.png)

context row は入力欄の上にある独立した行で、ツールバーの一部ではありません。

## mode で何が変わるか

エージェントは、質問と作業の依頼を取り違えることがあります。「Can greet() end with a period instead of an exclamation mark?」（greet() を感嘆符ではなくピリオドで終えられる？）と聞くと、ファイルを編集して答えることがあります。`mode:ask` を付けると、同じ文に答えだけが返り、ファイルはそのままです。

![mode なし: エージェントが `src/greet.ts` を読んで編集し、「Updated greet() in src/greet.ts to end with a period.」と答える](../images/role-mode-no-mode.png)

![同じ文に `mode:ask` を付けたとき: エージェントはファイルを読むだけで、答えは `[Mode: ask]` で始まり、最後の "!" を "." に変えればよいと述べ、変更するなら execute mode に切り替えるよう勧める](../images/role-mode-ask.png)

`mode:discuss` では意見が返ります。立場をとり、理由を述べ、答えが変わる場合を挙げます。

![`mode:discuss` で、README はアプリの説明と導入手順のどちらから始めるべきかを聞いたとき: エージェントは、アプリの説明から始めてその直後に Quick start を置くよう勧め、社内チーム向けの README を例外に挙げる](../images/role-mode-discuss.png)

画像は、`openai-codex` / `gpt-6.1-terra`（thinking level `low`）での 1 回ずつの実行です。mode なしでの振る舞いは、モデルや回によって変わります。同じモデルに、同じファイルについて「なぜ〜なのか」とはっきり聞いたときは、8 回とも編集せずに答えました。

## mode の一覧

Pi Studio には 15 の mode が付いています。どれも、そのターンの進め方をエージェントに伝え、してはいけないことを 1 つずつ決めています。Pi Studio に同梱されたファイル `default-modes.yaml` が出どころで、表に各 mode の目的を示します。

| mode（別名）             | 使いどころ                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `ask`                    | 直接の質問に、推測なしで、短く根拠のある答えをもらう。頼んでいない意見は言わない。                                     |
| `discuss`                | 立場をとる専門家と、決めることを話し合う。前提を問い返し、選択肢を比べ、結論で終わる。                                 |
| `brainstorm`             | 早く評価せず、確かなものに限らずに、多様なアイデアを集める。                                                           |
| `organize`               | 質問されながら、散らばった考えを構造にまとめ、要約で終わる。エージェントは自分の内容を足さない。                       |
| `explain`                | 概念を自分のレベルで学ぶ。知っていることから積み上げ、概念ごとに具体例を 1 つ、最後に確認の質問を付ける。              |
| `survey`                 | 事実を集め、分からないことを挙げる。出典を付け、解決策は出さない。調査が及んでいない範囲で終わる。                     |
| `plan`                   | 事実を、基準とリスクのついた手順にする（計画の文書として）。エージェントはプロジェクトの実ファイルを作らず、変えない。 |
| `execute`（`implement`） | 合意した計画を、そのとおりに実行する。完全な成果物、範囲の拡大なし、最後に報告。                                       |
| `debug`（`verify`）      | 成果物を要件と照らし、直す前に根本原因を探す。直し方は示すが、適用しない。                                             |
| `review-process`         | 1 つの仕事全体を目標に照らして振り返り、次の周回のための教訓を引き出す。                                               |
| `review-dev`             | 開発の成果物（まず設計、次に実装）を品質の観点で見て、較正した評決を出す。                                             |
| `review-doc`             | 文書の成果物（報告・提案・仕様・ガイド・スライドの文）を、読み手と目的に照らして見て、較正した評決を出す。             |
| `auto-survey`            | `survey` と同じだが、情報源・順序・方法を、分かれ道のたびに尋ねず、エージェントが自分で選ぶ。                          |
| `auto-plan`              | `plan` と同じだが、要件の範囲で設計をエージェントが選び、理由を述べる。実装はしない。                                  |
| `auto-execute`           | `execute` と同じだが、未定の局所的な細部（インターフェースや作業の外への影響を除く）もエージェントが選ぶ。             |

`review-*` の mode は、見つけたことと評決を報告するだけで、見つけたものは直しません。`ask`・`plan`・`debug` とレビューは、その役割の外のことを頼まれると別の mode を勧めます（たとえば `plan` は「実装して」に計画で答え、`mode:execute` を勧めます）。

auto の mode は、分かれ道のたびに尋ねるのではなく、限られた範囲で自分で決める:

- `auto-plan` は、要件の範囲で設計を選び、理由を説明する。実装はしない。
- `auto-execute` は、確定した計画に従い、未定の局所的な細部を選ぶ。インターフェースや外部への影響は選ばない。
- `auto-survey` は、事実を集める情報源・順序・方法を選ぶ。結論は決めない。

適用される規則が承認を求めるとき、またはユーザーにしか出せない情報が要るときは、それでも尋ねる。mode を選ぶこと自体は承認ではない。

mode には接尾辞を付けられます: `mode:survey/subagent` は、そのターンの作業を子エージェントに任せるようエージェントに求め（[subagent.md](subagent.md)）、さらに続けてモデル名を書くと、その子のモデルを指定します。接尾辞を読むのはモデルで、Pi Studio ではなく、`pi.subagent.enabled` が on であることが要ります。

## 選択の寿命

通常の新規セッションはproject・modeともに`(none)`で始まり、別タブの選択を継承しない。未送信の選択と下書きは各チャット面のsessionごとに保持する。別タブへ移動して戻るとそのsessionの状態に戻り、同じsessionを開いた別の面の未送信選択は独立している。WebViewやwindowの再読込を越えて未送信選択は保持しない。保存済みsessionの再開では確定projectを復元するが、最後のmodeは復元しない。

通常メッセージ・添付付きメッセージを送ると、入力欄から`mode:`を消していても選択中のmodeを一緒に送り、一度だけ消費して`(none)`へ戻す。steer・follow-upはターンを始めないので消費せず、modeは次の通常メッセージ用に選択されたまま残る。`mode:`を付けずに出る行でも消費しない。ローカルcommand、`!`のshell command、prefixを除いて送るskill・prompt・agentのcommand、選択projectの`pj:`を補った`/progress`・`/pj-rules`の行がそれにあたる（[chat.md](chat.md#未知のコマンド)を参照）。prefixがなく`/`または`! `で始まる行は、パス風の文字列や複数行でも入力どおりに送り、projectとmodeを補わず、modeも消費しない。例外は1行の`/progress`・`/pj-rules`（`/skill:progress`・`/skill:pj-rules`の形も含む）で、taskflowが有効で、選択projectが確定値と違うか確定値がまだないときは`pj:<選択project>`を補う（`(none)`なら`pj:none`）。modeはこの場合も補わず、消費もしない（条件は[chat.md](chat.md#未知のコマンド)）。modeは送出した時点で消費するので、後からhostが送信を拒否しても選択は戻らない。Restore unsent messageは`mode:`の付いた文を入力欄へ戻す。ただし`pj:`を補った行は送った文（`pj:<選択project> <command>`、`mode:`なし）を戻すので、その間に選んだmodeは再送で付いて消費される。後からrun開始通知が届いても、次の入力用に選んだmodeは消えない。選択projectは、`pj:?`を送った場合も含めどの送信の後も残り、次の入力にも入る。projectの`(none)`を明示的に選んだ場合は、解除が確定してからも`pj:none`を残し、別の面で変更されたprojectの通知が遅れても解除意図を維持する。

手入力した完全な先頭prefixは、値がselectorに載っているか、projectの`none`であれば、タブ切替やproject更新の前に選択へ反映する。それ以外の値はそのメッセージにだけ使い、次の入力は選択の値に戻る。入力がslash command、`!`のshell command、または`pj:`や`role:"abc`のような未完成のprefixのときは、selectorを操作しても選択だけが変わり、入力欄は変わらない（引用符の場合は、閉じた後の送信文が選択に合い、入力欄は次に描き直されたときに合う）。値を短くするだけの編集（`pj:alpha hello`を`pj:alph hello`にするなど）は、prefix削除の途中かもしれないので選択を動かさない。送信するまで入力欄とselectorは食い違うことがあり、送信時に、短くした値を同じ規則で選択する。prefixを削除しても、どのdraftでも選択は変わらない。入力欄からそのキーが消えるだけで、通常メッセージには送信時に選択中の値が付く。選択を解除するにはselectorの`(none)`を使う。projectは`pj:none`と打つ方法もある。modeを解除できるのはselectorだけである。未完成prefixやIME入力中のtextはバックグラウンド更新で書き換えず、本文中の言及をselector変更として解析しない。ただし、書きかけのprefix（`pj:al`のように末尾に空白がない）は、selectorを操作したときと、その後ろへmentionやroleの選択などの本文を挿入したときに、選択から置き換える。打った値は失われ、`pj:al`の後にmodeを選ぶと`pj:alpha mode:ask `になる。引用符が閉じていない値はこのように置き換えない。mentionやroleの選択はその横に入り、引用符を閉じるまで入力は送れない。空白を含むパスのmentionはそれ自体が引用符で囲まれるので、その最初の引用符が開いた引用符を閉じ、その引用符までの文字を値として送れるようになる。

prefixだけが入力欄にあるときのEnterは、prefixが新しい内容を持つときだけ送る。selectorまたは手入力で選んだprojectがsessionの確定projectと違う場合（`pj:none`はprojectなしとみなし、sessionのprojectがまだ分からない間は選んだprojectを違うものとみなす）か、手入力の`mode:`がある場合である。選択しただけのmodeや、sessionがすでに持つprojectだけでは何も送らず、入力欄も変わらない。steer・follow-upはprefixだけでは送らない。未完成のprefix（`pj:`、`mode:`、`role:`、`pj:a mode:`、`role:"abc`）は、どのチャネルでも何も送らず入力欄に残る。先頭の`pj:"`、`mode:"`、`role:"`に閉じる引用符がないと、後ろの文やコマンド、添付を含む入力全体を送らず、引用符が閉じていないことをチャットの通知で知らせる。

taskflowが有効なとき、セッションのprojectを読めないと、通知が出て、このwindowでセッションを開いてから最後に読めたprojectが残る。直前の読み取りで保存済みのprojectがないと分かっていれば、projectのselectorは`(none)`になり、`pj:`は付かない。読み取りの結果がまだ一度も得られていなければ、projectのselectorは`(none)`になり、先にprojectを選ばない限り、次の通常メッセージには`pj:none`が付く。

## mode を定義・上書きする（`modes.yaml`）

`modes.yaml` という YAML ファイルで、自分の mode を足したり、組み込みの mode を変えたり、すべての mode を包む文面を変えたりできます。

### ファイルの場所

Pi Studio は 3 つの層を読み、あとの層が前の層を上書きします。

1. **組み込み**: Pi Studio に同梱の `default-modes.yaml`（上の 15 の mode）。
2. **自分の、すべての workspace 向け**: `~/.pi/agent/extensions/role-mode/modes.yaml`（`PI_CODING_AGENT_DIR` が設定されていればその下）。任意。
3. **このリポジトリの**: `<workspace>/.pi/extensions/role-mode/modes.yaml`。任意。workspace を信頼しているときだけ読みます（[security.md](security.md)）。信頼していない workspace では飛ばされ、通知がそう言います。

モデルに渡る文面は、セッションの開始時にファイルから読むので、編集は `/reload` か `/new` の後に反映されます。mode のドロップダウンには、ファイルが定義するすべての mode が、名前順に、別名を名前の後ろに付けて並びます。

role-mode の同梱の `dist/` を `~/.pi/agent/extensions/role-mode/` にコピーしないでください。Pi Studio はすでにそれを読み込んでいて、コピーがもう一度見つかり、毎ターン 2 回注入されます。そのフォルダに置くのは、自分の `modes.yaml` だけです。

### スキーマ

```yaml
modes:
  review-sql:
    aliases: [sql]
    body: |
      - Basic Behavior: Review a SQL change for correctness and cost
      - NEVER: rewrite-queries-unasked, guess-table-contents
      - DO: cite-the-query, explain-the-risk, propose-an-index-only-with-evidence
```

| キー                   | 内容                                                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modes`                | mode の名前から項目への map。名前は `^[A-Za-z][A-Za-z0-9_-]*$` に一致し、`mode:` の後ろに書くものです（小文字で書きます。打ったスラグは検索の前に小文字にされます）。         |
| `modes.<name>.body`    | 必須の text。この mode を名指しするターンの system prompt に入ります。組み込みの mode と同じ書き方で、`- Basic Behavior:`・`- NEVER:`・`- DO:` のような箇条書きの行にします。 |
| `modes.<name>.aliases` | 任意。mode の別名の一覧で、名前と同じ規則です。別名は、ほかの mode の名前や、ほかの mode の別名と同じにできません。                                                           |
| `meta`                 | 任意。role が無く mode のあるターンで、最初に置く text（ヘッダー）。`meta` だけを書くと、role のあるターンにも使われます。                                                    |
| `meta_role`            | 任意。role のあるターンのヘッダー。                                                                                                                                           |
| `common`               | 任意。mode のあるすべてのターンで、mode の本文の後ろに足す text。組み込みのものは、答えの先頭に `[Mode: <name>]` の行を求めます。                                             |
| `subagent`             | 任意。mode に `/subagent` のような接尾辞が付いたときに足す text。                                                                                                             |

変えたいキーだけを書けばよく、`modes:` と 1 つの mode だけのファイルでかまいません。

### 上書きは項目全体の置き換え

あとの層の mode は、同じ名前の**項目全体を置き換え**ます。2 つがマージされることはありません。したがって、`debug` を `body` だけで上書きすると、組み込みの `body` の文面と、組み込みの別名 `verify` も落ちます。`verify` を残すには、`aliases: [verify]` をもう一度書きます。

```yaml
modes:
  debug:
    aliases: [verify]
    body: |
      - Basic Behavior: Find the root cause first, in at most ten lines
      - NEVER: fix-before-diagnosis
      - DO: cite-the-evidence
```

### ファイルが誤っているとき

YAML として不正なファイルは、警告（`[role-mode] failed to parse … YAML — skipping`）を出して飛ばされます。マージした結果が検査に通らないとき（`body` が無いか空、名前が不正、別名の重複など）は、`[role-mode] schema validation failed: …` と報告され、Pi Studio は組み込みの mode だけに戻ります。警告は、セッションの開始時に通知として出ます。
