# Web host

> 日本語版: [ja/web-host.md](../ja/web-host.md)

The web host is a process of its own that shows Pi Studio's chat in a browser on this PC, without VS Code. It is no longer part of the Pi Studio extension. It moved to the separate repository [`gigamori/pi-studio-web-host`](https://github.com/gigamori/pi-studio-web-host), which you use next to a checkout of the `pi-studio` repository. Its README on that page tells how to build it, how to start it (the workspace folder and the VS Code `settings.json` to follow are required arguments), how to stop it, what it supports, how it protects the chat, and the rules for running it beside VS Code and the pi CLI.

The separate host serves you alone. To let people other than you use the chat, use Restricted access of Browser Access ([browser-access.md](browser-access.md#restricted-access)): it is served by a process the extension starts, through your Caddy and your sign-in, with the sandbox and the audit that the separate host does not have.

What changed in the extension:

- The command **Pi: Open Web Host**, `pnpm web` and `dist/web-host.cjs` are gone.
- To see a chat session of VS Code in a browser from inside VS Code, use Browser Access ([browser-access.md](browser-access.md)).

The web host needs no switch to start: running it is what allows it.

When it starts, the web host prints a one-time URL on its standard output (`Open this URL in a browser on this PC (it works once)`), and you open that URL to get the chat. Unlike the one-time URLs of [Browser Access](browser-access.md#open-a-chat-in-the-browser), which work for 60 seconds, this one has no time limit: it stays valid for as long as the host runs, until the first browser opens it, and then it is used up. To open the chat in another browser, start the host again. The web host's README says the same.

The web host applies the workspace folder's [access rules](security.md#access-rules) (`.pi/access-rules.yaml`), but it cannot approve a change to them and keeps nothing it read after it stops: the rules it read first stay in effect, and a later change waits until the host starts again. Its README describes when it reads the file and what it shows.
