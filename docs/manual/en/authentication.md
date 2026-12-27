# Authentication

> 日本語版: [ja/authentication.md](../ja/authentication.md)

Run `/auth` in the chat input to open the authentication panel (`/login` and `/logout` open it too). It lists every [provider](glossary.md#provider) that offers a way to sign in — pi's built-ins plus any registered by an [extension](glossary.md#extension) — and lets you set credentials without leaving the chat. A credential is either an [API key or an OAuth sign-in](glossary.md#api-key-and-oauth).

## Sign in: the basic flow

1. Type `/auth` in the chat input. The panel opens with one row for each provider you can sign in to.
2. Find your provider. The badge beside its name shows what is set now; **Not set** means nothing yet.
3. Choose how to sign in:
   - **Login** signs you in with your account in the browser (OAuth). Use it when you reach the provider with a subscription account. Your browser opens; approve there, and the panel finishes the sign-in. See [Signing in with OAuth](#signing-in-with-oauth). A Power access page works differently ([Signing in from a Power access page](#signing-in-from-a-power-access-page)).
   - **Set Key** saves an API key that you paste in (the key is masked as you type). Use it when the provider gave you a key. See [Setting an API key](#setting-an-api-key).

   A row shows only the buttons its provider supports; some providers offer both.

4. The row changes as soon as the credential is saved: the badge becomes **OAuth** or **API Key**, and the buttons become **Logout**, or **Update Key** and **Remove**.
5. Close the panel and choose a model with `/model` ([chat.md](chat.md#choosing-a-model)). A provider whose row says **Not set** has no models to choose from.

To sign out, press **Logout** on an OAuth row. To replace a saved key, press **Update Key**; to delete it, press **Remove**.

`/login <provider>` skips the panel for a provider that has only one way to sign in. Write the provider's id or its name as the panel shows it, for example `/login llama.cpp`. For a provider that has two ways to sign in (a row with both **Login** and **Set Key**), or a name that matches nothing, the panel opens.

## Reading a row

![The `/auth` panel: provider rows with credential badges — Not set / Set Key, OAuth / Logout, API Key / Update Key / Remove, Login — depending on where each credential comes from](../images/auth-panel.png)

Each row shows the provider and a badge saying **where its credential comes from**. That is what decides which buttons you get. There are six badges: **Not set**, **API Key**, **OAuth**, **Env**, **Config** and **Unresolved**.

| Badge          | Where the credential lives                                                                        | Buttons              |
| -------------- | ------------------------------------------------------------------------------------------------- | -------------------- |
| **API Key**    | [`~/.pi/agent/auth.json`](glossary.md#pis-configuration-files) (saved by Pi Studio or the pi CLI) | Update Key, Remove   |
| **OAuth**      | `auth.json`, obtained by signing in to the provider                                               | Logout               |
| **Env**        | An environment variable                                                                           | Set Key              |
| **Config**     | `~/.pi/agent/models.json`, or a default supplied by an extension                                  | — (see below)        |
| **Not set**    | Nothing configured yet                                                                            | Set Key and/or Login |
| **Unresolved** | A second badge beside **API Key**: the saved key cannot be used (see below)                       | Update Key, Remove   |

![Four rows of the `/auth` panel, one for each place a credential can come from: `meta` with **Config** (and **Configure…**), `minimax` with **Env**, `minimax-cn` with **API Key** (and **Update Key**, **Remove**), and `mistral` with **API Key** and the second badge **Unresolved**](../images/auth-panel-badges.png)

Hover a **Env** or **Config** badge to see the exact source (the variable name, or `models.json`).

A key saved in `auth.json` that cannot be resolved — for example a key that runs a command (a value starting with `!`) whose command fails — gets a second badge, **Unresolved**, beside the first, when nothing else supplies a key for that provider. Pi Studio then has no working key for that provider, so its requests fail. If the provider's environment variable is set, Pi Studio uses that variable's key instead and the row shows no **Unresolved**. The row keeps the buttons of a saved key, such as `Update Key` and `Remove`: save a working key, or remove the saved one, and the mark goes away. If you change the key outside Pi Studio (the pi CLI, another window), the mark can stay out of date until Pi Studio checks the credentials again; reloading the window always does.

**Config rows have no key buttons on purpose.** `Remove` only deletes from `auth.json`, so it cannot touch a key written in `models.json`; and saving a key here would take precedence over the one in `models.json`, leaving two places to maintain. A row backed directly by a `models.json` key instead gets a **Configure…** button, which opens the [Providers panel](providers.md) with that provider expanded.

An **OAuth** row has no `Update Key` either: you are signed in with a token. Log out first if you want to switch that provider to an API key.

## Setting an API key

`Set Key` (or `Update Key`) starts the provider's own sign-in flow and asks you its questions in the panel. Key input is masked.

Most providers ask a single question. Some need several — Google Vertex AI, for example, asks for the authentication method, then the key, the project ID, and the location. Answer each prompt in turn; nothing is saved until the flow finishes. A choice between several methods (Google Vertex AI's authentication method, for example) is a list that VS Code shows at the top of the window, not in the panel (a [Power access page](#signing-in-from-a-power-access-page) shows it itself). When the provider recommends one of the methods, that one is already selected, so Enter takes it.

`llama.cpp` asks for the server URL and then an API key, and either may be left empty: an empty URL means `LLAMA_BASE_URL` or `http://127.0.0.1:9931`, and an empty key means the server needs none. A decision server listed in the deprecated `pi.decisionModels.servers` asks for an optional key the same way. A decision server declared in `models.json` is a **Config** row like any provider declared there: a server that needs no key carries `"apiKey": "local"` in its entry instead of an empty answer here. No other provider accepts an empty answer: its prompt cannot be submitted until you type something, because most sign-ins would save the empty value over the key you already have.

Dismiss any prompt to abandon that sign-in. It stops silently and saves nothing — no error is shown, because cancelling is not a failure.

Starting another sign-in while one is still open cancels the earlier one, so a flow that is stuck (an OAuth callback that never arrives, say) never blocks you: just start the one you actually want. This also holds between VS Code and a Power access page: a sign-in started in one cancels the one open in the other.

The row updates as soon as the credential is written, without waiting for the rest of the sign-in to finish. Changes made elsewhere — the pi CLI, another window — are picked up the next time you open the panel.

## Signing in with OAuth

`Login` opens your browser. After you approve, the provider redirects back to a local callback server and the panel finishes the sign-in. What this section says about your browser and about VS Code notifications is about signing in from VS Code; for a browser page, see [Signing in from a Power access page](#signing-in-from-a-power-access-page).

Pi Studio opens the address the provider gives for the sign-in (the authorization page, or the page where you enter a device code) in your browser only when it is an `http` or `https` URL that is safe to open (no control characters, at most 8192 characters). Any other address is not opened and is not put in a VS Code notification; a warning says so, and the sign-in goes on. The panel shows the address as plain text, not a link, under "Not opened (not an http or https URL, or not safe to open):" (the panel opens if it is not shown). Copy it and open it yourself only if you trust it. For a device-code sign-in, the VS Code notification with the code and the address appears only when the address was acceptable; otherwise the panel shows the code above the address.

A provider can also show a notice while you sign in: Google AI Ultra says that Google may log and review prompts and responses, and Amazon Bedrock and Google Vertex AI point to their credential documentation. When the notice carries links, the VS Code notification lists each one after the message as `label: URL`. A link's address is shown only when it passes the same test as above (an `http` or `https` URL that is safe to open). It is shown as text, not opened. A link that fails the test is left out of the notification, and a warning says a link was not shown.

### Device-code sign-in

A device-code sign-in shows a code to enter on the provider's page. Like pi's interactive mode, Pi Studio opens that page and copies the code only when you choose it. The code and the address appear in a VS Code notification, and the code in the panel (select it to copy it by hand). Each place has a button for each action the provider allows:

| Button           | What it does                                           |
| ---------------- | ------------------------------------------------------ |
| **Open browser** | Opens the provider's page in your browser              |
| **Copy code**    | Puts the code on the clipboard, replacing what it held |

Nothing is opened or copied before you press a button. A provider can turn either action off, and then its button is not shown. **Open browser** is also not shown for an address that is not an `http` or `https` URL that is safe to open. The panel shows the buttons under the code only while the panel is open; the notification has them either way.

If the browser returns but nothing happens, the callback did not reach the server. The panel offers a fallback: paste the full redirect URL (or the code from it) into the prompt. The permanent fix, when you sign in on the PC itself, is the setting described next; the [troubleshooting entry](troubleshooting.md#oauth-login-never-completes-the-browser-returns-but-nothing-happens) walks through it.

During an OAuth sign-in, Pi Studio runs a small callback server on your PC. It listens on `127.0.0.1`, while the provider tells your browser to come back to `localhost`; on a PC where `localhost` resolves to `::1`, the return never arrives. **`pi.oauth.callbackHost`** ([settings.md](settings.md#core)) sets the interface that server listens on. It is empty by default, which keeps `127.0.0.1`. Set it to `::` to listen on both IPv4 and IPv6. It applies to the Anthropic, OpenAI (ChatGPT) and OpenRouter sign-ins; the Google AI Ultra sign-in always uses `127.0.0.1`. Set it in your user settings: it is machine-only, so a value in a workspace's `.vscode/settings.json` does not apply. A change applies to the next sign-in, with no reload. `::` and `0.0.0.0` also make the callback port reachable from your network while a sign-in is running, so keep them for as long as you need them. When it works, the sign-in finishes in the panel and the row changes to **OAuth**.

## Signing in from a Power access page

A [Power access](browser-access.md) page can sign in and out too: `/auth`, `/login`, `/logout`, `/login <provider>`, and the panel's **Login**, **Set Key**, **Update Key**, **Remove** and **Logout**. The panel and the sign-in's questions appear in the page. The panel's **Configure…** button is refused there. A Restricted access page and the separate web host refuse signing in and out.

**API key.** A choice between several methods is a list in the page, not at the top of the VS Code window. Its first row is selected, also when the provider recommends another one. From another device, use an `https` address when you type a key ([security-browser-access.md](security-browser-access.md#caddy-certificates-and-the-network)).

**OAuth.** Nothing opens by itself, and the browser of the PC is not opened. The panel, and the dialog that asks you to paste the address or code, show the sign-in URL with **Open**, which opens it in the browser of the device the page runs on, and **Copy URL**.

- On another device than this PC, the sign-in does not finish by itself: the provider sends the browser back to a `localhost` address, which there is the device itself. Copy the address the browser ended on (or the code) and paste it into the dialog, or use a device code where the provider offers one. `pi.oauth.callbackHost` does not help here.
- pi's built-in providers offer pasting, a device code or both. A provider registered by an extension that offers neither cannot be finished from another device.

**Device code.** The code is in the panel only, with no VS Code notification. The panel opens by itself and scrolls to the code, and keeps it until the sign-in ends, also when you close and reopen the panel. Reloading the page loses it. **Open browser** and **Copy code** act on the device.

**Notices.** Success (`Login succeeded for <provider>`), failure (`Login failed for <provider>: …`), the provider's notices and links, and the warning about an address that is not opened are notices in the page, not VS Code notifications or warnings.

**Other views of the session.** A VS Code chat view or another page that shows the same session also shows the sign-in's questions, including the dialog with the URL, **Open** and **Copy URL**. The first answer counts, and the other dialogs close. The panel, a device code and the result notice appear only in the page that started the sign-in.

**Reloading or losing the connection.** While the sign-in waits for an answer, a reload or a lost connection of the page cancels it when no other chat view is open (no chat panel of VS Code and no other page). While one is open, the sign-in keeps waiting, and the question comes back on a view that shows the session. A reloaded page does not get the result notice: run `/auth` to check the row.

## Where credentials are stored

Credentials go to `~/.pi/agent/auth.json`, the same store the pi CLI uses — sign in once and both see it.

Sign in with ChatGPT (the OpenAI subscription login) sends OpenAI a stable ID of this installation. Pi Studio takes it from `deviceId` in the global `~/.pi/agent/settings.json`, the ID the pi CLI uses for the same login; if the file has none yet, the first ChatGPT sign-in creates one there. pi's other built-in logins do not ask for it.

Provider definitions are separate. Built-in providers ship with pi, extensions can register more, and you can declare your own — including local or self-hosted endpoints such as Ollama, vLLM or LM Studio — in `~/.pi/agent/models.json`. Providers declared there appear in this panel as **Config** rows and in the model picker; edit them from the [Providers panel](providers.md) (`/providers`) instead of hand-editing the file.
