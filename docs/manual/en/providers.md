# Providers

> 日本語版: [ja/providers.md](../ja/providers.md)

Run **`/providers`** to open a panel for editing [provider](glossary.md#provider) definitions in [`~/.pi/agent/models.json`](glossary.md#pis-configuration-files) — the file where you declare local or self-hosted endpoints (Ollama, vLLM, LM Studio, and similar) and any other custom provider, without hand-editing JSON. It complements [authentication.md](authentication.md), which manages _credentials_ (API keys, OAuth); this panel manages the provider _definitions_ those credentials attach to. To add a model server that runs on your own PC, go to [Add a provider](#add-a-provider).

## What you can edit

![The `/providers` panel: the path of models.json, **+ Add** and **Refresh** at the top, **Config** rows (with **Delete**) and **Built-in** rows with their model counts, and **Cancel** and **Apply** at the bottom](../images/providers-panel.png)

For each provider entry, the panel edits four fields: **Base URL**, **API**, **API Key**, and the list of **model ids**. Everything else in a provider's models.json entry (`name`, `oauth`, `headers`, `compat`, `authHeader`, `modelOverrides`) is preserved as-is — Apply never touches it. Two things of the [models.dev import](#importing-providers-from-modelsdev-experimental) write there: an entry named `models.dev/…`, which it owns and an update replaces whole, and the `models` and `modelOverrides` of `openai-codex`, which [adding models](#adding-models-to-openai-codex) writes for the ids you choose.

**API** is the request format pi speaks to the endpoint, picked from a list. A new provider starts on `openai-completions`, which is what llama.cpp, Ollama, vLLM and LM Studio all serve — so a local endpoint usually needs no change here. Choose `custom…` to type an api id registered by an extension.

A provider that lists any models must have both an **API** and a **Base URL**; Apply refuses to save without them, because pi cannot build a model definition from an entry that is missing either. A provider that overlays a built-in one (same id) inherits both and may leave them blank, also when models.json already has a row for it (as `openai-codex` has after [adding models](#adding-models-to-openai-codex)).

**Decision and image models are kept.** A provider's `models` can also hold decision models (`"type": "classifier"`) and image models (`"type": "image"`). The model list shows only the chat models. The others appear under it as **Other model types (kept as written)**, read-only, one line each (for example `decision model: gemma4 (typesafe-system-one)`), and the row's count reads like `1 model(s) + 1 typed`. Apply never changes them, also when a decision model has the same id as a chat model. Edit them in models.json ([declaring a decision server](security-shell-review.md#the-decider-server-and-its-model)). Three things follow:

- **Delete** removes the whole provider, typed models included. The confirmation names them: `Confirm delete (and 1 decision model)?`.
- **Clearing the API key** of such a provider shows a warning and does not block the save: the decision and image models use the same key, so without one they are not available unless a key is stored with **Set Key**.
- **Clearing the Base URL** is refused when the provider in the file has one and a decision or image model has none of its own, because pi cannot load such a model without a base URL. The message names the model.

Rows for built-in providers, providers registered by an [extension](glossary.md#extension), or a provider using Radius OAuth (`oauth: "radius"`) are shown read-only: they have no models.json entry (or one this panel can't safely edit) to write back to.

**Changing a model id re-creates it.** There is no rename — editing an id is a delete of the old entry plus an add of the new one, so any extra fields on that model (`cost`, `compat`, `contextWindow`, …) are lost. The panel warns about this in the models editor.

The same holds for a provider: deleting one and adding it back under the same id in one session writes a fresh entry, so the fields the panel preserves on a normal edit (`name`, `compat`, `headers`, …) do not come back. Use that when you want a clean slate; edit the row in place when you do not.

## Add a provider

This is the path for a model server that you run yourself: Ollama, LM Studio, vLLM and most servers that speak the OpenAI chat API. (For a llama.cpp router server, [the built-in provider](#the-built-in-llamacpp-provider) is easier.) Have these ready:

- the server is running;
- its address, which for these servers ends in `/v1` (Ollama listens on `http://localhost:11434/v1` by default);
- the id of one model, as the server names it (for Ollama, a model you have pulled, for example `qwen2.5-coder:7b`).

1. Type `/providers` in the chat input. The panel lists the providers pi knows, each with a badge: **Built-in**, **Extension** or **Config** (an entry of `models.json`). Only **Config** rows can be edited here.
2. Click **+ Add** at the top. A box with the hint `provider id` appears. Type a short name, for example `ollama`, and click **Add**. The model picker shows this name as the provider. An empty id, or one that is already in the list, is refused with a message.
3. The new row opens, with the cursor in **Base URL**. Fill in the row:
   - **Base URL**: the server's address, `http://localhost:11434/v1` for Ollama.
   - **API**: leave `openai-completions`, which these servers speak.
   - **API Key**: leave it empty for a server that needs no key. The panel then saves a placeholder, so that the provider still shows in the model picker (see [Providers that need no key](#providers-that-need-no-key-local-servers)). If the server does need a key, type it here.
   - **Models**: click **+ Add model** and type the model id. Add a row for each model you want in the picker.

   ![The new `ollama` row open in the `/providers` panel before **Apply**: Base URL `http://localhost:11434/v1`, API `openai-completions`, an empty API Key and the model id `qwen2.5-coder:7b`; the footer reads “1 change(s) pending”, with **Cancel** and **Apply**](../images/providers-add-local.png)

4. Click **Apply** at the bottom. The panel writes `models.json`, then updates the [`/auth` panel](authentication.md) and any model picker that is open. Apply refuses to save while models are listed but the **Base URL** or **API** is empty.
5. Open `/model`. The group of your provider lists the models you added; choose one and send a message ([getting-started.md](getting-started.md#pick-a-model)).

What you should see: after **Apply**, the row shows the **Config** badge and `1 model(s)`, and `/auth` lists the provider with a **Config** badge, which has no key buttons ([authentication.md](authentication.md#reading-a-row)). To change the row later, open `/providers`, expand the row, edit it and **Apply** again.

## The built-in llama.cpp provider

Pi Studio ships pi's llama.cpp extension, so a llama.cpp router server needs no entry in models.json. In the [authentication panel](authentication.md), **Set Key** on `llama.cpp` asks for the server URL and an optional API key; with both left empty, the URL is `LLAMA_BASE_URL` or `http://127.0.0.1:9931` and there is no key. The provider then lists the server's models, with the [thinking levels](glossary.md#thinking-level) each model reports and a label in the model picker (for example the preset or cache a model comes from), and `/llama` opens a screen to load and unload models and to download them from Hugging Face. The provider and `/llama` work with either a credential saved this way or the environment variable `LLAMA_BASE_URL` of the VS Code process; with neither, `/llama` shows a warning that asks you to run `/login llama.cpp` and does not open its screen.

Reach a server one way, not both:

- The built-in provider asks the server which models it has, so the list follows the server. Use it for a llama.cpp router server.
- A models.json entry (this panel) names the endpoint and each model id by hand. Use it for any other `openai-completions` server, or for a llama.cpp server you want pinned to a fixed list.

Do not give a models.json entry the id `llama.cpp`: it would overlay the built-in provider, and how the two combine has not been verified. Pick another id.

To turn the built-in provider and `/llama` off, add `-builtin:llama.cpp` to the `extensions` list of [`settings.json`](glossary.md#pis-configuration-files) and run `/reload` ([settings.md](settings.md)).

## Setting or removing an API key

The API key field is masked and never pre-filled — the current value is never sent to the panel. It shows a placeholder of dots instead, with a caption underneath telling you what that placeholder represents (`set (literal)`, `set (command)`, `set (env: VAR_NAME)`, or `keyless (placeholder)` — see below). Clicking into that placeholder selects it entirely, so typing replaces it outright; once you've typed something, you can edit freely.

- **Leave the placeholder untouched** and save — the key doesn't change.
- **Type a new value** and save — that becomes the key.
- **Clear the field to empty** and save — the key is removed, and the provider is saved as _keyless_ (see below). A ↺ button appears whenever the field differs from its saved state, to undo back to it.

### Providers that need no key (local servers)

pi does not make a provider selectable in the model picker unless it has _some_ credential configured, even for a server that ignores authentication entirely — a plain `openai-completions` endpoint like llama.cpp or a bare vLLM instance. A previously displayed model can remain visible but marked unavailable after its credential is removed. Saving the API Key field empty writes pi's documented workaround, a placeholder value (`"none"`), so the provider still shows up. The caption calls this out before you save ("saving will write a keyless placeholder…"), and a saved keyless provider shows the field empty with a `keyless (placeholder)` caption on reopen. A brand-new provider you add is keyless by default — you only need to type something if the endpoint does require a key.

## Saving

**Apply** writes the whole file (so comments and trailing commas in models.json are lost — the panel warns once per session if it finds any) and reflects the change in two steps: the panel's own list updates immediately, then pi reloads the definitions and updates the `/auth` panel and any model picker that is still open. A closed picker is not reopened; it reads the latest available snapshot the next time you open it. Reflection can take time when an endpoint is unreachable, and a failed check does not remove rows already shown. If you edited or removed the provider behind your currently-selected model, a notification tells you to reselect it — the running session keeps using the old provider values until you do.

Apply is blocked while a response is streaming, same as the Tools panel.

## Recovering from a broken models.json

If models.json can't be parsed at all (invalid JSON, usually from a hand edit), the panel shows a warning banner with an **Open models.json** button instead of any provider rows — there's nothing safe to edit until the file parses again. The button opens the file directly in an editor tab; fix it there, save, then use **Refresh** (or reopen `/providers`) to pick the rows back up.

You are also told without opening the panel. When models.json can't be read as Pi Studio starts a session (invalid JSON, or content that doesn't match the schema), a warning notification starting with `models.json error:` shows what pi reports, and the models from that file are missing until you fix it. A provider that an extension fails to register is reported the same way, as an error notification. A message is shown once, not again for the sessions you open afterwards; running `/reload` lets it be shown again the next time Pi Studio starts a session and the problem is still there. A different error is shown the next time Pi Studio starts a session, without a `/reload`.

## From the `/auth` panel

A row with a **Config** badge backed by a `models.json` key (not an extension default) gets a **Configure…** button that opens this panel with that provider expanded — see [authentication.md](authentication.md#reading-a-row).

## Importing providers from models.dev (experimental)

[models.dev](https://models.dev) publishes a catalog of AI providers and their models. With **`pi.experimental.modelsDevImport`** turned on, the panel can copy one of them into models.json, update it later, and you can delete it like any other row. The setting is off by default and machine-scoped, so set it in your user settings (a workspace's `.vscode/settings.json` cannot turn it on). It is shown read-only in the Settings panel. Turning it off hides the import UI and leaves the imported entries as ordinary rows.

This is separate from the bundled `register-models-dev-providers` extension. That one registers providers named `models-dev/<id>` at runtime and never writes models.json. The import writes `models.dev/<id>` (a dot, not a hyphen). If an extension also registers the same upstream, the import list and the confirmation warn you that its models would appear twice; the import goes ahead if you confirm.

### Import

1. Click **Import from models.dev**. Pi Studio fetches the catalog (about 13 MB, about 0.8 MB on the wire) when you click, and keeps it in memory only while the import view is open. Nothing is stored in a file, and nothing is fetched until you ask.
2. Pick an upstream from the list (filter by name or id) and click **Import**.
3. The panel shows what would be written, in the panel itself: the models, and **the addresses requests would be sent to** (new ones first, marked `NEW`). Nothing is written yet. Click **Write to models.json** to write it, or **Cancel**.

A new entry is `models.dev/<upstream id>`, for example `models.dev/lmstudio`. It holds the provider `name`, `baseUrl` and `api`, and its models. A model carries its own `api` or `baseUrl` only where it differs from the provider's. Which models and which endpoint:

- Only chat models that support tool calls and are not deprecated are kept.
- The API is chosen in this order: Chat Completions (`openai-completions`), Messages (`anthropic-messages`), Responses (`openai-responses`), Generate Content (`google-generative-ai`). The first one the model offers on a usable address is used.
- An address is usable only if it is `https`, or `http` on this machine (`127.0.0.1`, `[::1]`, `localhost`), and has no unresolved `${…}` placeholder. A model with no usable address is left out; an upstream with no model left cannot be imported.
- Prices, limits, image input and the thinking levels models.dev lists are carried over.
- A model on Generate Content whose ID contains `gemini` or `gemma` also gets three keys in its `compat`: `thinkingConfig`, `requiresToolCallId` and `supportsStrictMode`. They are worked out from the model ID and from whether models.dev lists thinking levels for it. They tell pi whether to send a thinking level or a token budget, whether to send tool call IDs, and whether to use strict mode for tools. Other models on Generate Content get none.

**No API key is written.** Give the provider a key afterwards, in any of these ways. Until then it does not appear in the model picker.

- Save one with `/auth`. It is stored outside models.json, so an update never touches it.
- Or type `$NAME` in the row's **API Key** field to read an environment variable. models.dev lists the variable it expects, and the panel shows that name as a hint, but never writes it; environment variables are not used automatically.
- For a server on this machine (an upstream whose address is `127.0.0.1`, such as LM Studio), expand its row, click **Use keyless**, and Apply. That saves pi's keyless placeholder (see above).

To choose all imported models in `enabledModels`, use `models.dev/**`. A single `*` stops at a `/`, and imported provider and model ids both contain one, so `models.dev/*` matches nothing.

### Update

An imported row has an **Update** button, and the import list marks an imported upstream **Update**. It fetches the catalog again and shows the same confirmation, with what changes:

- **Where requests go.** A destination the new data adds is marked `NEW`; one it drops is listed as no longer used. Read this before you confirm: the update changes where your API key is sent.
- **The whole entry is replaced.** Your `apiKey` is carried over (a `$NAME` or `none` you set in the panel stays). Anything else in the entry that models.dev does not provide is lost, and the confirmation lists it: keys such as `headers` or `modelOverrides`, extra fields on models, and models you added by hand. One case is lost without being listed: a key you put inside a model's `compat` is replaced, and the confirmation only marks the model as changed, whenever the new model also has `compat`. That is the case for Gemini and Gemma models on Generate Content, and for Chat Completions models that get `maxTokensField`.
- **Entries imported earlier get the Google `compat` keys only here.** Until you click **Update**, such an entry stays as it was written. After it, the confirmation lists each Gemini or Gemma model on Generate Content as changed, even when its requests stay the same.
- If nothing differs, no confirmation is shown and nothing is written.

Edit an imported row in the panel if you must, but an update overwrites the models and fields models.dev provides.

### Adding models to openai-codex

The `openai` row of the import list has a second button, **Add models to openai-codex…**. It does not make a `models.dev/openai` provider. It copies models of models.dev's `openai` upstream into the `openai-codex` provider that pi already has (Codex through a ChatGPT sign-in). The main use is the [context window](glossary.md#context-window): models.dev lists up to 1,050,000 tokens for models that pi's built-in Codex lists with 272,000 or 500,000.

1. Click the button. The panel lists the candidates, each with the context window pi uses now and the one models.dev lists.
2. Tick the models to write, then click **Review changes**. The confirmation shows what is written for each id and where requests go.
3. Click **Write to models.json**, or **Cancel**.

Which models are offered: chat models with tool calls that are not deprecated and are served on the Responses protocol (Codex speaks `openai-codex-responses`). An id that contains an entry of **`pi.experimental.modelsDevImportExclude`** is left out, and the picker says how many; the default is `healthcare`, `cyber` and `audio`. An entry matches as a case-insensitive part of the id, with no wildcard, and an empty list excludes nothing. The setting only hides candidates; models already in models.json are not touched.

Which are ticked: a model with no entry in models.json is ticked; a model that already has a `models` entry or an override in models.json is not, so a model you wrote by hand is replaced only when you tick it. A model whose context window already is models.dev's cannot be chosen.

What is written, per chosen id (each id's `models` entry and override are rewritten as a pair, never merged):

- **A model pi already has:** `modelOverrides.<id> = { "contextWindow": <models.dev's value> }`. The rest of the built-in model (`compat`, input limits, thinking levels, prices) stays as pi has it. A `models` entry with that id is removed, because it would replace the built-in model whole; an existing override of the id is replaced, so its other keys are lost. The confirmation lists what is removed.
- **A model pi does not have:** a `models` entry with models.dev's name, prices, context window, maximum output and thinking levels. It has no `compat` and no input limits. An existing entry with that id is replaced in place, and an override for it is removed.
- Other keys of `openai-codex`, and ids you did not choose, are left alone.

**No `api`, `baseUrl` or key is written.** models.dev lists `https://api.openai.com/v1` for these models, which is not where Codex goes; writing it would send your ChatGPT sign-in there. The models resolve to the built-in Codex's API and destination. Before the write, Pi Studio starts a temporary pi runtime on the entry it is about to write and refuses to write unless pi accepts it, every chosen id resolves to the built-in Codex's API and destination, and the context window is the one shown. A provider entry with a `baseUrl` that points elsewhere therefore stops the write.

The context window is models.dev's value, written without asking Codex. Whether Codex accepts a prompt that long, and whether it serves every listed model, is not checked. To undo an addition, remove the model's row in the panel (a model of `models`), or edit models.json (an override).

### Unsaved changes

Import, Update and Add models cannot start while the panel has unsaved changes: an edited row, a wrong API Key field, or an **Add** in progress. **Apply** or **Cancel** first. While a confirmation is open, rows and **Apply** take no input. After a write, the panel rebuilds every row from the file, so nothing from before it is left as an unsaved change. The panel stays open.

Like **Apply**, an import or update does not run while a response is streaming, and it asks you to start again if models.json changed after the confirmation was shown. It also checks the entry with pi's own validation first and writes nothing if pi would reject it. The check covers the entry being written, not the rest of the file.

The import is not available from a browser page ([Browser Access](browser-access.md)), as with the rest of `/providers`.
