/**
 * Auth panel (P3 of the webview-entry.ts split, fix-design §6 Option A / 08-design §4.2).
 *
 * Provider authentication overlay (API key / OAuth). State (`curProviders`) is
 * encapsulated in the class; `postMsg` and an `onError` banner callback are
 * dependency-injected (finalizeOAuth's former showBanner dependency).
 */

import { openableExternalUrl } from "./external-url.ts";
import type { HostBoundMsg, ProviderInfo } from "./protocol.ts";

export interface AuthPanelDeps {
  postMsg(msg: HostBoundMsg): void;
  onError(text: string): void; // finalizeOAuth's showBanner dependency
}

/**
 * The actions of a device code's login: `url` is the verification URL, `userCode` the code to
 * enter there. A button is drawn for each action the host offers; none runs until it is pressed.
 */
export interface DeviceCodeActions {
  url: string;
  userCode: string;
  offerOpen: boolean;
  offerCopy: boolean;
}

/**
 * A sign-in URL offered to the device the chat view runs on: the URL as selectable text, and
 * Open and Copy URL buttons, for the caller to style and place. Neither runs until pressed.
 * Undefined when `raw` is not a URL that may be opened.
 */
export function openHereLink(
  raw: string,
  post: (message: { kind: "open_external"; url: string }) => void,
): { text: HTMLDivElement; open: HTMLButtonElement; copy: HTMLButtonElement } | undefined {
  const url = openableExternalUrl(raw);
  if (url === undefined) return undefined;
  const text = document.createElement("div");
  text.className = "pi-auth-oauth-url";
  text.style.wordBreak = "break-all";
  text.style.userSelect = "text";
  text.textContent = url;
  const open = document.createElement("button");
  open.textContent = "Open";
  open.addEventListener("click", () => post({ kind: "open_external", url }));
  const copy = document.createElement("button");
  copy.textContent = "Copy URL";
  copy.addEventListener("click", () => {
    // A page of an http origin has no clipboard.
    const write = navigator.clipboard
      ? navigator.clipboard.writeText(url)
      : Promise.reject(new Error("no clipboard"));
    write.then(
      () => {
        copy.textContent = "URL copied";
      },
      () => {
        copy.textContent = "Copy failed, select the URL";
      },
    );
  });
  return { text, open, copy };
}

/** A step of a browser page's login, as it is drawn: `openHereUrl` marks it as such. */
interface PageStep {
  text: string | undefined;
  device: DeviceCodeActions | undefined;
  openHereUrl: string;
}

export class AuthPanel {
  readonly el: HTMLDivElement;
  private curProviders: ProviderInfo[] = [];
  /**
   * The steps of a page's login, drawn again by every render until the login finishes: the panel
   * is the one place a page shows a device code, and a rows refresh rebuilds it.
   */
  private pageSteps: PageStep[] = [];
  /** The last and first element of the newest page step, as last drawn. */
  private pageStepEnds: Element[] = [];

  constructor(private readonly deps: AuthPanelDeps) {
    this.el = document.createElement("div");
    this.el.id = "sdk-auth-overlay";
    this.el.className = "pi-auth-overlay";
    this.el.style.display = "none";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });
  }

  open(providers: ProviderInfo[]): void {
    this.curProviders = providers;
    this.render();
    this.el.style.display = "flex";
    this.scrollToPageStep();
  }

  /**
   * Update the rows without changing visibility: a status push after a
   * login/remove finishes must re-classify a panel the user is looking at,
   * but never pop a closed panel back open (e.g. an OAuth flow completing
   * long after the user closed it).
   */
  refresh(providers: ProviderInfo[]): void {
    this.curProviders = providers;
    this.render();
  }

  close(): void {
    this.el.style.display = "none";
  }

  /**
   * design §6 (review P2): `render()` fully rebuilds the DOM, which
   * recreates `.pi-auth-panel` — the scroll container — and resets its
   * scrollTop to 0. A status push after any row action (Set Key, Remove, …)
   * used to jump the list back to the top; save/restore scrollTop around the
   * rebuild instead. AuthPanel has no persistent input fields to restore
   * focus into (the key-entry flow runs through the provider's own login
   * prompts, not an inline field here), so scroll position is the whole fix.
   */
  private render(): void {
    const prevScrollTop = this.el.querySelector(".pi-auth-panel")?.scrollTop ?? 0;
    this.renderInner();
    const nextPanel = this.el.querySelector(".pi-auth-panel");
    if (nextPanel) nextPanel.scrollTop = prevScrollTop;
  }

  private renderInner(): void {
    this.el.innerHTML = "";

    const panel = document.createElement("div");
    panel.className = "pi-auth-panel";

    // Header
    const header = document.createElement("div");
    header.className = "pi-auth-header";
    header.innerHTML = `<span class="pi-auth-title">Authentication</span><button class="pi-auth-close">×</button>`;
    header.querySelector(".pi-auth-close")!.addEventListener("click", () => this.close());
    panel.appendChild(header);

    // Provider list
    const list = document.createElement("div");
    list.className = "pi-auth-list";

    for (const p of this.curProviders) {
      const row = document.createElement("div");
      row.className = "pi-auth-row";

      const info = document.createElement("div");
      info.className = "pi-auth-info";
      const name = document.createElement("span");
      name.className = "pi-auth-provider-name";
      name.textContent = p.provider;
      const badge = document.createElement("span");
      badge.className = `pi-auth-badge pi-auth-badge--${p.authType}`;
      badge.textContent =
        p.authType === "api_key"
          ? "API Key"
          : p.authType === "oauth"
            ? "OAuth"
            : p.authType === "env"
              ? "Env"
              : p.authType === "config"
                ? "Config"
                : "Not set";
      // Where the credential actually lives (env var names, "models.json", …) —
      // the reason a config/env row has no key buttons.
      if (p.sourceLabel) badge.title = p.sourceLabel;
      info.append(name, badge);
      // A stored credential that does not resolve keeps its badge and buttons
      // (Update Key / Remove are the fix) and gets a warning beside them.
      if (p.unresolved) {
        const warning = document.createElement("span");
        warning.className = "pi-auth-badge pi-auth-badge--unresolved";
        warning.textContent = "Unresolved";
        warning.title =
          "The saved credential could not be resolved (for example, its command failed). Update the key or remove it.";
        info.appendChild(warning);
      }

      const actions = document.createElement("div");
      actions.className = "pi-auth-actions";

      // Q5 / review F8: the `config` row's only action — opens the Providers
      // panel (models.json editor) focused on this provider. Close this
      // overlay first so the two panels never show at once.
      if (p.configurable) {
        const configureBtn = document.createElement("button");
        configureBtn.className = "pi-auth-btn";
        configureBtn.textContent = "Configure…";
        configureBtn.addEventListener("click", () => {
          this.close();
          this.deps.postMsg({ kind: "providers_open", focus: p.provider });
        });
        actions.appendChild(configureBtn);
      }

      // Key buttons only where an api-key login exists AND writing to the auth
      // store is the right move: an already-stored key (Update), or nothing set
      // / an env var (Set). A `config` row is served by models.json, so writing
      // a key here would only shadow it; an `oauth` row is logged in via OAuth,
      // where "Update Key" is a misnomer and would replace the token (log out
      // first to switch to an API key).
      if (
        p.apiKeyAvailable &&
        p.authType !== "oauth" &&
        (p.removable || p.authType === "none" || p.authType === "env")
      ) {
        const btn = document.createElement("button");
        btn.className = "pi-auth-btn";
        btn.textContent = p.removable ? "Update Key" : "Set Key";
        // Run the provider's own api-key login: it asks for whatever it needs
        // (a key, or a method/key/project/location wizard). No key is collected
        // here, so nothing can be misfiled into a provider-env prompt.
        btn.addEventListener("click", () =>
          this.deps.postMsg({ kind: "auth_login", providerId: p.provider, type: "api_key" }),
        );
        actions.appendChild(btn);
      }
      if (p.oauthAvailable) {
        if (p.authType === "oauth") {
          const btn = document.createElement("button");
          btn.className = "pi-auth-btn pi-auth-btn--danger";
          btn.textContent = "Logout";
          btn.addEventListener("click", () =>
            this.deps.postMsg({ kind: "oauth_stop", provider: p.provider }),
          );
          actions.appendChild(btn);
        } else {
          const btn = document.createElement("button");
          btn.className = "pi-auth-btn pi-auth-btn--primary";
          btn.textContent = "Login";
          btn.addEventListener("click", () =>
            this.deps.postMsg({ kind: "auth_login", providerId: p.provider, type: "oauth" }),
          );
          actions.appendChild(btn);
        }
      }
      // `logout` only clears the auth store, so Remove is offered exactly where
      // a stored credential exists — except on an OAuth row, where Logout above
      // already is that operation (both go through rt.logout).
      if (p.removable && p.authType !== "oauth") {
        const btn = document.createElement("button");
        btn.className = "pi-auth-btn pi-auth-btn--danger";
        btn.textContent = "Remove";
        btn.addEventListener("click", () =>
          this.deps.postMsg({ kind: "remove_key", provider: p.provider }),
        );
        actions.appendChild(btn);
      }

      row.append(info, actions);
      list.appendChild(row);
    }
    panel.appendChild(list);
    for (const step of this.pageSteps)
      this.drawStep(panel, step.text, step.device, step.openHereUrl);

    // No "add provider" form: v0.81.1 authenticates registered providers only
    // (built-ins plus extension `registerProvider`), so an arbitrary name has no
    // login flow to run. Local/self-hosted endpoints are declared in
    // ~/.pi/agent/models.json (see pi's docs/models.md) and then show up here.

    this.el.appendChild(panel);
  }

  /**
   * A step of a login: the provider's instructions, or else a note that the browser opened. With
   * `notOpenedUrl` the host did not open the provider's URL: it is shown as plain text the user can
   * copy, marked as not opened, with no note that the browser opened, and the panel is brought up,
   * since the host's warning points here. With `device` the step gets a button for each action the
   * host offers (Open browser, Copy code), drawn under the instructions.
   *
   * With `openHereUrl` (a browser page's login) the host opened nothing either: the panel is
   * brought up with the URL as text and, unless `device` brings its own buttons, Open and Copy URL.
   * The step is scrolled into view, since the provider list can fill the panel, and it is kept
   * until the login finishes.
   */
  appendOAuthInfo(
    instructions?: string,
    notOpenedUrl?: string,
    device?: DeviceCodeActions,
    openHereUrl?: string,
  ): void {
    const bringUp = notOpenedUrl !== undefined || openHereUrl !== undefined;
    if (bringUp && !this.el.querySelector(".pi-auth-panel")) this.render();
    const target = this.el.querySelector(".pi-auth-panel");
    if (!target) return;
    const text =
      !bringUp || instructions
        ? (instructions ?? "Browser opened for authentication...")
        : undefined;
    this.drawStep(target, text, device, openHereUrl);
    if (openHereUrl !== undefined) {
      this.pageSteps.push({ text, device, openHereUrl });
      this.el.style.display = "flex";
      this.scrollToPageStep();
    }
    if (notOpenedUrl === undefined) return;
    const row = document.createElement("div");
    row.className = "pi-auth-oauth-info pi-auth-oauth-info--not-opened";
    row.textContent = "Not opened (not an http or https URL, or not safe to open):";
    const url = document.createElement("div");
    url.className = "pi-auth-oauth-url";
    url.style.wordBreak = "break-all";
    url.style.userSelect = "text";
    url.textContent = notOpenedUrl;
    row.appendChild(url);
    target.appendChild(row);
    this.el.style.display = "flex";
  }

  private drawStep(
    target: Element,
    text: string | undefined,
    device: DeviceCodeActions | undefined,
    openHereUrl: string | undefined,
  ): void {
    const start = target.childElementCount;
    if (text !== undefined) {
      const msg = document.createElement("div");
      msg.className = "pi-auth-oauth-info";
      msg.textContent = text;
      target.appendChild(msg);
    }
    if (openHereUrl !== undefined) this.appendOpenHere(target, openHereUrl, device === undefined);
    if (device && (device.offerOpen || device.offerCopy))
      target.appendChild(this.deviceActions(device));
    if (openHereUrl !== undefined && target.childElementCount > start)
      this.pageStepEnds = [target.lastElementChild!, target.children[start]!];
  }

  /** The step's end first, then its start, so a step taller than the panel shows its start. */
  private scrollToPageStep(): void {
    for (const el of this.pageStepEnds) el.scrollIntoView({ block: "nearest" });
  }

  private appendOpenHere(target: Element, url: string, withButtons: boolean): void {
    const link = openHereLink(url, (message) => this.deps.postMsg(message));
    if (!link) return;
    const row = document.createElement("div");
    row.className = "pi-auth-oauth-info";
    row.appendChild(link.text);
    target.appendChild(row);
    if (!withButtons) return;
    const actions = document.createElement("div");
    actions.className = "pi-auth-oauth-info pi-auth-oauth-actions";
    link.open.className = "pi-auth-btn pi-auth-btn--primary";
    link.copy.className = "pi-auth-btn";
    actions.append(link.open, link.copy);
    target.appendChild(actions);
  }

  private deviceActions(device: DeviceCodeActions): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "pi-auth-oauth-info pi-auth-oauth-actions";
    if (device.offerOpen) {
      const btn = document.createElement("button");
      btn.className = "pi-auth-btn pi-auth-btn--primary";
      btn.textContent = "Open browser";
      btn.addEventListener("click", () => {
        const url = openableExternalUrl(device.url);
        if (url !== undefined) this.deps.postMsg({ kind: "open_external", url });
      });
      row.appendChild(btn);
    }
    if (device.offerCopy) {
      const btn = document.createElement("button");
      btn.className = "pi-auth-btn";
      btn.textContent = "Copy code";
      btn.addEventListener("click", () => {
        const write = navigator.clipboard
          ? navigator.clipboard.writeText(device.userCode)
          : Promise.reject(new Error("no clipboard"));
        write.then(
          () => {
            btn.textContent = "Code copied";
          },
          () => {
            btn.textContent = "Copy failed, select the code";
          },
        );
      });
      row.appendChild(btn);
    }
    return row;
  }

  /**
   * A login finished (either auth type). `ok:false` with no `error` is a user
   * cancellation — clear the transient UI without an error banner.
   */
  finalizeLogin(data: { ok: boolean; error?: string }): void {
    this.pageSteps = [];
    this.pageStepEnds = [];
    this.el.querySelectorAll(".pi-auth-oauth-info").forEach((n) => n.remove());
    if (!data.ok && data.error) this.deps.onError(`Login failed: ${data.error}`);
  }
}
