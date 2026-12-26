# Pi カスタムツール追加テンプレート

Pi（pi-coding-agent / pi-studio）に任意のツールを追加するためのテンプレートと配線手順。`ToolDefinition` の契約は pi-mono の CLI と pi-studio の VS Code 拡張で同一。

ベースとなる仕様は `node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts` の `ToolDefinition<TParams, TDetails, TState>` 型。

## ToolDefinition の契約（必須/任意）

| プロパティ         | 必須?            | 役割                                                                                                                                                |
| ------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`             | 必須             | LLM が tool_use で指定する識別子。lowercase 推奨（pi-mono 既存ツールに揃える: `read`, `bash` 等）                                                   |
| `label`            | 必須             | UI 表示用ラベル。日本語可                                                                                                                           |
| `description`      | 必須             | LLM 向けのツール説明（複数行可）。**API tools[] の description フィールドに入る**                                                                   |
| `parameters`       | 必須             | TypeBox スキーマ。`Type.Object({...})`                                                                                                              |
| `execute`          | 必須             | 実行関数。`(toolCallId, params, signal, onUpdate, ctx) => Promise<AgentToolResult>`                                                                 |
| `promptSnippet`    | 任意（強く推奨） | system prompt の `Available tools:` セクションに `- <name>: <snippet>` で出る 1 行。**未指定だと Available tools: に表示されず LLM の認知が下がる** |
| `promptGuidelines` | 任意             | system prompt の `Guidelines:` セクションに bullet で追加される。tool 固有の運用規則                                                                |
| `prepareArguments` | 任意             | スキーマ検証**前**に呼ばれる引数正規化シム。他処理系語彙（Claude Code の `subagent_type` 等）の互換に使う                                           |
| `renderCall`       | 任意             | tool 呼出表示のカスタムレンダラー（TUI 用）                                                                                                         |
| `renderResult`     | 任意             | tool 結果表示のカスタムレンダラー（TUI 用）                                                                                                         |

## テンプレート（コピペ可）

`pi-studio/src/<your-tool>.ts` に配置する想定。

```ts
/**
 * <Your Tool> — <one-line summary>.
 *
 * Add to the `customTools` list of ChatCore.createSessionFromServices in core/chat-core.ts
 */

import {
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type ToolDefinition,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Static } from "typebox";

// ============================================================================
// Parameters schema (TypeBox)
// ============================================================================

const MyToolParams = Type.Object({
  // 必須引数の例
  input: Type.String({ description: "What the agent provides as primary input" }),
  // 任意引数の例
  flag: Type.Optional(Type.Boolean({ description: "Optional toggle", default: false })),
});

// ============================================================================
// Result details (returned in AgentToolResult.details)
// ============================================================================

interface MyToolDetails {
  // tool 結果のカスタム構造。renderResult や後続 extension が使える
  durationMs?: number;
}

// ============================================================================
// Factory: 必要な依存（auth, registry など）を受け取り ToolDefinition を返す
// ============================================================================

export function createMyTool(): ToolDefinition<typeof MyToolParams, MyToolDetails> {
  // 例: deps: { authStorage: AuthStorage; modelRegistry: ModelRegistry }
  return {
    name: "mytool", // lowercase 推奨。LLM が emit する識別子
    label: "My Tool", // UI 表示用

    // ── description: LLM 向け（API tools[] の description フィールド）
    // 用途軸（"用途 → 結果"）で書く。他処理系の名前は出さない。
    // 必要なら ## Modes / ## Examples / ## When NOT to use 等を含める。
    description: [
      "Brief: <what this tool does, in one sentence>.",
      "",
      "## When to use",
      "- <case 1>",
      "- <case 2>",
      "",
      "## When NOT to use",
      "- <case where another tool is better>",
      "",
      "## Examples",
      '{ input: "..." }',
    ].join("\n"),

    // ── promptSnippet: system prompt の Available tools: セクションに出る 1 行
    // 用途軸で書く（"何をするツールか"）。10-15 語。
    // この 1 行が LLM のツール選択判断に効く。未指定だと Available tools: から消える。
    promptSnippet: "<Operation-axis description, e.g.: 'Do X. Use for Y.'>",

    // ── promptGuidelines: system prompt の Guidelines: に bullet で追加される
    // tool 固有の運用ルールを書く。1-3 bullet 程度。不要なら省略。
    promptGuidelines: [
      // "When <condition>, prefer <approach> over <alternative>.",
    ],

    // ── prepareArguments: schema validation の前に呼ばれる shim
    // 他処理系語彙との互換が要らない場合は省略可。
    // 例: Claude Code の `subagent_type` を `agent` にリネーム
    prepareArguments(args: unknown): Static<typeof MyToolParams> {
      const out: Record<string, unknown> = { ...(args as Record<string, unknown> | null) };
      // 例:
      // if (typeof out.foreign_name === "string" && typeof out.input !== "string") {
      //   out.input = out.foreign_name;
      // }
      // delete out.foreign_name;
      return out as Static<typeof MyToolParams>;
    },

    parameters: MyToolParams,

    async execute(
      _toolCallId: string,
      params: Static<typeof MyToolParams>,
      signal: AbortSignal | undefined,
      onUpdate: AgentToolUpdateCallback<MyToolDetails> | undefined,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<MyToolDetails>> {
      const started = Date.now();

      // 中間進捗を送りたい場合（streaming）:
      // onUpdate?.({ content: [{ type: "text", text: "running..." }], details: {} });

      // 中断対応:
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Aborted." }],
          details: {},
        };
      }
      // 長時間処理中は signal.addEventListener("abort", ...) で割込みハンドリング

      // ctx で利用できるもの（types.d.ts の ExtensionContext 参照）:
      //   ctx.cwd                 — 現在の working directory
      //   ctx.ui                  — UI ダイアログ（select / confirm / input / notify）
      //   ctx.hasUI               — UI context があるか（個別 API の対応は host に依存）
      //   ctx.sessionManager      — read-only session state
      //   ctx.modelRegistry       — 現在のモデルレジストリ
      //   ctx.signal              — 現在のセッション abort signal
      //   ctx.getSystemPrompt()   — 現在の system prompt 文字列

      // ── 実装本体 ──
      const result = `Processed: ${params.input}`;

      return {
        content: [{ type: "text", text: result }],
        details: { durationMs: Date.now() - started },
      };
    },

    // ── renderCall / renderResult はインタラクティブ TUI 向けカスタムレンダラー
    // 通常は省略（既定のテキスト表示で OK）。pi-studio WebView ではほぼ不要
  };
}
```

## 配線手順

### pi-studio（VS Code 拡張）

`src/core/chat-core.ts` の session 起動経路（`createSessionFromServices` が subagent tool を `customTools` に渡すのと同じパターン。`core/` は vscode を import しないので、設定は `platform().config` で読む）:

```ts
// 1. 設定で ON/OFF 切替（package.json contributes.configuration に対応設定追加が前提）
const myToolEnabled =
  platform().config.getConfiguration("pi").get<boolean>("myTool.enabled") ?? false;
const myTool = myToolEnabled ? createMyTool() : undefined;

// 2. customTools に渡す（`createSessionFromServices` の `customTools` 配列に足す）
return this.webTools.createSession({
  services: opts.services,
  sessionManager: opts.sessionManager,
  customTools: [
    createDelegationContractTool(this.delegationContract, "both"),
    ...(this.subagentTool ? [this.subagentTool as any] : []),
    ...(myTool ? [myTool] : []),
  ],
  create: async (customTools) => createAgentSessionFromServices({ ...opts, customTools }),
});
```

`package.json` に設定項目を追加（`contributes.configuration` の `Pi Coding Agent — Extensions` グループ配下）:

```json
"pi.myTool.enabled": {
  "type": "boolean",
  "default": false,
  "description": "Enable My Tool (<short description>)"
}
```

### pi-mono（CLI / SDK）

`~/.pi/agent/extensions/<your-extension>/index.ts` で extension factory として登録:

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createMyTool } from "./mytool.js";

export default function (pi: ExtensionAPI) {
  pi.registerTool(createMyTool());
}
```

詳細は `pi-coding-agent/docs/extensions.md` 参照。

## 設計上の注意（hardening の観点）

[`design-notes.md`](design-notes.md) の「tool call の互換 hardening」節と整合させる。要点:

1. **`promptSnippet` を省略しない**
   - 省略すると Available tools: セクションに出ず、LLM のツール認知が落ちる
   - 用途軸で書く（"What this tool does for the user"）。実装名や ecosystem 派生名は書かない

2. **`description` も用途軸**
   - 「他処理系では X と呼ばれている」という出自付き翻訳ではなく、「何をするか」で書く
   - LLM の訓練分布に依存しない記述になる

3. **存在しない機能を仄めかさない**
   - 例: 「Web を検索」は curl でも厳しい → 書かない。tool が実際にできることだけ列挙
   - 該当しない用途は description の `When NOT to use` に列挙して LLM に明示拒否させる

4. **`prepareArguments` は本当に必要な時だけ**
   - 他処理系の流通呼出形式（CC の `subagent_type/prompt`、OpenAI の引数名など）と互換を取りたい場合に限る
   - 機能等価でない alias は入れない（例: `webfetch → bash` のような「bash + curl で頑張れ」mapping は混乱の元）

5. **`signal` は honor する**
   - 長時間処理は abort 対応必須。`signal?.aborted` の早期 return + `signal.addEventListener("abort", ...)` で割込み

6. **`onUpdate` は使えるなら使う**
   - 中間結果のストリーミングで UX が大幅に良くなる
   - `details` も毎回更新（renderer がそれを見る）

7. **`ctx.ui` を使う場合は `ctx.hasUI` をチェック**
   - `ctx.hasUI` が true でも、使う UI API がその host で対応しているか確認する

## 受入チェックリスト（新規 tool 追加時）

- [ ] `name` が lowercase で既存ツール（read/bash/powershell/edit/write/grep/find/ls/subagent）と衝突しない
- [ ] `promptSnippet` が用途軸の 1 行で書かれている
- [ ] `description` が用途軸の複数行で書かれている（出自付き翻訳になっていない）
- [ ] `parameters` が TypeBox `Type.Object` で定義され、各フィールドに `description` が付いている
- [ ] `execute` が `signal` を honor する（中断応答する）
- [ ] 該当する `package.json` の `contributes.configuration` 設定が追加されている（条件付き enable する場合）
- [ ] `core/chat-core.ts` の `customTools` に追加されている
- [ ] `pnpm build && pnpm typecheck && pnpm lint && pnpm package` 完走
- [ ] 実機で `myTool.enabled: true` にして tool 呼出が機能することを確認
- [ ] 実機で `myTool.enabled: false` にして tool が Available tools: から消えることを確認
- [ ] `docs/manual/en/settings.md` / `docs/manual/ja/settings.md` の Settings テーブルに新設定を追加
- [ ] `docs/dev/architecture.md` のプロジェクト構造に新規ファイルを追加（必要なら）

## 参考実装

- `pi-extensions/packages/subagent/src/subagent.ts` — `createSubagentTool`。`promptSnippet` / `prepareArguments` / `description` の実例。3 モード（single / parallel / chain）の execute、外部リソース（agent definition file）の discovery 統合
- `pi-coding-agent/dist/core/tools/*.js` — pi-mono ビルトインツール（read/bash/powershell/edit/write/grep/find/ls）の参照実装

## 関連

- [`architecture.md`](architecture.md) の「SDK 統合パターン」 — セッション作成の全体経路
- [`design-notes.md`](design-notes.md) の「tool call の互換 hardening」 — promptSnippet / prepareArguments / 他処理系互換の設計指針
