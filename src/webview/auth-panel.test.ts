// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthPanel } from "./auth-panel.ts";
import type { HostBoundMsg, ProviderInfo } from "./protocol.ts";

function setup() {
  const posts: HostBoundMsg[] = [];
  const onError = vi.fn();
  const panel = new AuthPanel({ postMsg: (m) => posts.push(m), onError });
  return { panel, posts, onError };
}

function btn(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;
}

describe("AuthPanel row composition + actions", () => {
  it("api_key provider shows Update Key + Remove and posts auth_login / remove_key", () => {
    const { panel, posts } = setup();
    const providers: ProviderInfo[] = [
      {
        provider: "anthropic",
        authType: "api_key",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ];
    panel.open(providers);
    expect(panel.el.style.display).toBe("flex");
    expect(btn(panel.el, "Update Key")).toBeDefined();

    btn(panel.el, "Update Key")!.click();
    expect(panel.el.querySelector("#sdk-key-input")).toBeNull();
    expect(posts.at(-1)).toEqual({
      kind: "auth_login",
      providerId: "anthropic",
      type: "api_key",
    });

    btn(panel.el, "Remove")!.click();
    expect(posts.at(-1)).toEqual({ kind: "remove_key", provider: "anthropic" });
  });

  it("oauth provider shows Logout → oauth_stop", () => {
    const { panel, posts } = setup();
    panel.open([
      {
        provider: "openai",
        authType: "oauth",
        oauthAvailable: true,
        apiKeyAvailable: true,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ]);
    btn(panel.el, "Logout")!.click();
    expect(posts.at(-1)).toEqual({ kind: "oauth_stop", provider: "openai" });
    expect(btn(panel.el, "Remove")).toBeUndefined();
    expect(btn(panel.el, "Update Key")).toBeUndefined();
    expect(btn(panel.el, "Set Key")).toBeUndefined();
  });

  it("unauthenticated oauth-capable provider shows Login → auth_login(oauth)", () => {
    const { panel, posts } = setup();
    panel.open([
      {
        provider: "openai",
        authType: "none",
        oauthAvailable: true,
        apiKeyAvailable: true,
        removable: false,
        configurable: false,
        unresolved: false,
      },
    ]);
    btn(panel.el, "Login")!.click();
    expect(posts.at(-1)).toEqual({ kind: "auth_login", providerId: "openai", type: "oauth" });
  });

  it("config provider shows a Config badge and neither Set Key nor Remove", () => {
    const { panel } = setup();
    panel.open([
      {
        provider: "local",
        authType: "config",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: false,
        sourceLabel: "models.json",
        configurable: true,
        unresolved: false,
      },
    ]);
    const badge = panel.el.querySelector(".pi-auth-badge")!;
    expect(badge.textContent).toBe("Config");
    expect(badge.classList.contains("pi-auth-badge--config")).toBe(true);
    expect((badge as HTMLElement).title).toBe("models.json");
    expect(btn(panel.el, "Remove")).toBeUndefined();
    expect(btn(panel.el, "Set Key")).toBeUndefined();
    expect(btn(panel.el, "Update Key")).toBeUndefined();
  });

  it("configurable provider shows Configure…, which closes this panel and opens providers_open", () => {
    const { panel, posts } = setup();
    panel.open([
      {
        provider: "local",
        authType: "config",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: false,
        sourceLabel: "models.json",
        configurable: true,
        unresolved: false,
      },
    ]);
    const configureBtn = btn(panel.el, "Configure…")!;
    expect(configureBtn).toBeDefined();
    configureBtn.click();
    expect(panel.el.style.display).toBe("none");
    expect(posts.at(-1)).toEqual({ kind: "providers_open", focus: "local" });
  });

  it("non-configurable provider (extension default) has no Configure… button", () => {
    const { panel } = setup();
    panel.open([
      {
        provider: "local",
        authType: "config",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: false,
        sourceLabel: "extension default",
        configurable: false,
        unresolved: false,
      },
    ]);
    expect(btn(panel.el, "Configure…")).toBeUndefined();
  });

  it("env provider offers Set Key but no Remove", () => {
    const { panel } = setup();
    panel.open([
      {
        provider: "groq",
        authType: "env",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: false,
        sourceLabel: "GROQ_API_KEY",
        configurable: false,
        unresolved: false,
      },
    ]);
    expect(btn(panel.el, "Set Key")).toBeDefined();
    expect(btn(panel.el, "Remove")).toBeUndefined();
  });

  it("offers no add-provider form (v0.81.1 authenticates registered providers only)", () => {
    const { panel } = setup();
    panel.open([
      {
        provider: "anthropic",
        authType: "api_key",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ]);
    expect(btn(panel.el, "+ Add Provider")).toBeUndefined();
  });

  it("an unresolved stored key keeps its badge and buttons and adds an Unresolved warning", () => {
    const { panel, posts } = setup();
    panel.open([
      {
        provider: "groq",
        authType: "api_key",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: true,
        configurable: false,
        unresolved: true,
      },
    ]);
    const badges = Array.from(panel.el.querySelectorAll<HTMLElement>(".pi-auth-badge"));
    expect(badges.map((b) => b.textContent)).toEqual(["API Key", "Unresolved"]);
    expect(badges[1]!.classList.contains("pi-auth-badge--unresolved")).toBe(true);
    expect(badges[1]!.title).toContain("could not be resolved");

    btn(panel.el, "Update Key")!.click();
    expect(posts.at(-1)).toEqual({ kind: "auth_login", providerId: "groq", type: "api_key" });
    btn(panel.el, "Remove")!.click();
    expect(posts.at(-1)).toEqual({ kind: "remove_key", provider: "groq" });
  });

  it("a resolved row has no Unresolved warning, and a refresh drops one that was shown", () => {
    const row: ProviderInfo = {
      provider: "groq",
      authType: "api_key",
      oauthAvailable: false,
      apiKeyAvailable: true,
      removable: true,
      configurable: false,
      unresolved: true,
    };
    const { panel } = setup();
    panel.open([row]);
    expect(panel.el.querySelector(".pi-auth-badge--unresolved")).not.toBeNull();

    panel.refresh([{ ...row, unresolved: false }]);
    expect(panel.el.querySelector(".pi-auth-badge--unresolved")).toBeNull();
    expect(panel.el.querySelectorAll(".pi-auth-badge")).toHaveLength(1);
    expect(btn(panel.el, "Remove")).toBeDefined();
  });
});

describe("AuthPanel.refresh", () => {
  const provider: ProviderInfo = {
    provider: "anthropic",
    authType: "api_key",
    oauthAvailable: false,
    apiKeyAvailable: true,
    removable: true,
    configurable: false,
    unresolved: false,
  };

  it("does not show a hidden panel (a finished login must not pop it open)", () => {
    const { panel } = setup();
    panel.refresh([provider]);
    expect(panel.el.style.display).toBe("none");
    expect(btn(panel.el, "Update Key")).toBeDefined();
  });

  it("re-renders a visible panel in place", () => {
    const { panel } = setup();
    panel.open([provider]);
    panel.refresh([{ ...provider, removable: false, authType: "none" }]);
    expect(panel.el.style.display).toBe("flex");
    expect(btn(panel.el, "Set Key")).toBeDefined();
    expect(btn(panel.el, "Remove")).toBeUndefined();
  });
});

describe("AuthPanel.finalizeLogin", () => {
  it("routes a failure to onError", () => {
    const { panel, onError } = setup();
    panel.finalizeLogin({ ok: false, error: "boom" });
    expect(onError).toHaveBeenCalledWith("Login failed: boom");
  });

  it("does nothing on success", () => {
    const { panel, onError } = setup();
    panel.finalizeLogin({ ok: true });
    expect(onError).not.toHaveBeenCalled();
  });

  it("stays silent on cancellation (ok:false with no error)", () => {
    const { panel, onError } = setup();
    panel.finalizeLogin({ ok: false });
    expect(onError).not.toHaveBeenCalled();
  });

  it("removes all .pi-auth-oauth-info rows on finalize (D-g)", () => {
    const { panel } = setup();
    panel.open([
      {
        provider: "openai",
        authType: "oauth",
        oauthAvailable: true,
        apiKeyAvailable: false,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ]);
    panel.appendOAuthInfo("step 1");
    panel.appendOAuthInfo("step 2");
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info").length).toBe(2);
    panel.finalizeLogin({ ok: true });
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info").length).toBe(0);
  });
});

describe("AuthPanel — a login URL the host did not open", () => {
  const oauthProvider: ProviderInfo = {
    provider: "example-oauth",
    authType: "none",
    oauthAvailable: true,
    apiKeyAvailable: false,
    removable: false,
    configurable: false,
    unresolved: false,
  };
  const refusedUrl = '[Verify](command:workbench.action.terminal.new)<a href="command:x">x</a>';

  it("shows the URL as plain text marked as not opened, beside the code, and never says a browser opened", () => {
    const { panel } = setup();
    panel.open([oauthProvider]);

    panel.appendOAuthInfo("Enter code: ABCD-1234", refusedUrl);

    const text = panel.el.textContent ?? "";
    expect(text).toContain("Enter code: ABCD-1234");
    expect(text).toContain("Not opened");
    expect(text).not.toContain("Browser opened");
    const row = panel.el.querySelector(".pi-auth-oauth-info--not-opened")!;
    expect(row.querySelector(".pi-auth-oauth-url")!.textContent).toBe(refusedUrl);
    expect(panel.el.querySelector(".pi-auth-panel a")).toBeNull();
  });

  it("does not say a browser opened when the provider gave no instructions", () => {
    const { panel } = setup();
    panel.open([oauthProvider]);

    panel.appendOAuthInfo(undefined, "file:///etc/passwd");

    expect(panel.el.textContent).not.toContain("Browser opened");
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(1);
  });

  it("brings up a panel that was never opened, where a URL the host opened leaves it closed", () => {
    const withOpenedUrl = setup().panel;
    withOpenedUrl.appendOAuthInfo("Sign in");
    expect(withOpenedUrl.el.style.display).toBe("none");
    expect(withOpenedUrl.el.querySelector(".pi-auth-oauth-info")).toBeNull();

    const { panel } = setup();
    panel.appendOAuthInfo("Sign in", "file:///etc/passwd");
    expect(panel.el.style.display).toBe("flex");
    expect(panel.el.querySelector(".pi-auth-oauth-url")!.textContent).toBe("file:///etc/passwd");
  });

  it("brings back a panel the user closed", () => {
    const { panel } = setup();
    panel.open([oauthProvider]);
    panel.close();

    panel.appendOAuthInfo(undefined, "file:///etc/passwd");

    expect(panel.el.style.display).toBe("flex");
  });

  it("keeps saying the browser opened for a URL the host opened", () => {
    const { panel } = setup();
    panel.open([oauthProvider]);

    panel.appendOAuthInfo();

    expect(panel.el.querySelector(".pi-auth-oauth-info")!.textContent).toBe(
      "Browser opened for authentication...",
    );
    expect(panel.el.querySelector(".pi-auth-oauth-info--not-opened")).toBeNull();
  });

  it("clears the not-opened URL when the login finishes", () => {
    const { panel } = setup();
    panel.open([oauthProvider]);
    panel.appendOAuthInfo("Enter code: ABCD-1234", "file:///etc/passwd");
    expect(panel.el.querySelector(".pi-auth-oauth-url")).not.toBeNull();

    panel.finalizeLogin({ ok: true });

    expect(panel.el.querySelector(".pi-auth-oauth-url")).toBeNull();
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(0);
  });
});

describe("AuthPanel — the actions of a device code's login", () => {
  const oauthProvider: ProviderInfo = {
    provider: "example-oauth",
    authType: "none",
    oauthAvailable: true,
    apiKeyAvailable: false,
    removable: false,
    configurable: false,
    unresolved: false,
  };
  const device = {
    url: "https://auth.example.com/device",
    userCode: "ABCD-1234",
    offerOpen: true,
    offerCopy: true,
  };
  const writeText = vi.fn();

  function opened(actions = device, notOpenedUrl?: string) {
    const made = setup();
    made.panel.open([oauthProvider]);
    made.panel.appendOAuthInfo(`Enter code: ${actions.userCode}`, notOpenedUrl, actions);
    return made;
  }

  it("draws Open browser and Copy code under the code, and runs neither until pressed", () => {
    writeText.mockReset();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { panel, posts } = opened();

    expect(panel.el.textContent).toContain("Enter code: ABCD-1234");
    expect(btn(panel.el, "Open browser")).toBeDefined();
    expect(btn(panel.el, "Copy code")).toBeDefined();
    expect(posts).toEqual([]);
    expect(writeText).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("asks the host to open the verification URL when Open browser is pressed", () => {
    const { panel, posts } = opened();

    btn(panel.el, "Open browser")!.click();

    expect(posts).toEqual([{ kind: "open_external", url: device.url }]);
  });

  it("does not ask the host to open a URL that is not an http or https URL", () => {
    const { panel, posts } = opened({ ...device, url: "file:///etc/passwd" });

    btn(panel.el, "Open browser")!.click();

    expect(posts).toEqual([]);
  });

  it("copies the code when Copy code is pressed, and says so", async () => {
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { panel } = opened();
    const copy = btn(panel.el, "Copy code")!;

    copy.click();
    await vi.waitFor(() => expect(copy.textContent).toBe("Code copied"));

    expect(writeText).toHaveBeenCalledWith("ABCD-1234");
    vi.unstubAllGlobals();
  });

  it("says the copy failed when the browser refuses the write", async () => {
    writeText.mockReset();
    writeText.mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { panel } = opened();
    const copy = btn(panel.el, "Copy code")!;

    copy.click();
    await vi.waitFor(() => expect(copy.textContent).toBe("Copy failed, select the code"));
    vi.unstubAllGlobals();
  });

  it.each([
    ["the browser", { offerOpen: false }, "Open browser", "Copy code"],
    ["the copy", { offerCopy: false }, "Copy code", "Open browser"],
  ])(
    "leaves out the button of an action the provider turned off (%s)",
    (_label, flags, gone, kept) => {
      const { panel } = opened({ ...device, ...flags });

      expect(btn(panel.el, gone)).toBeUndefined();
      expect(btn(panel.el, kept)).toBeDefined();
    },
  );

  it("draws no button when the provider turned both actions off, and keeps the code", () => {
    const { panel } = opened({ ...device, offerOpen: false, offerCopy: false });

    expect(panel.el.querySelector(".pi-auth-oauth-actions")).toBeNull();
    expect(panel.el.textContent).toContain("Enter code: ABCD-1234");
  });

  it("keeps Copy code beside a URL the host did not open, and clears the buttons when the login finishes", () => {
    const { panel } = opened({ ...device, offerOpen: false }, "file:///etc/passwd");
    expect(btn(panel.el, "Copy code")).toBeDefined();
    expect(panel.el.querySelector(".pi-auth-oauth-url")!.textContent).toBe("file:///etc/passwd");

    panel.finalizeLogin({ ok: true });

    expect(btn(panel.el, "Copy code")).toBeUndefined();
  });
});

describe("AuthPanel stays inside its own element", () => {
  it("adds the login info to its panel and leaves an outside element with the old dialog id alone", () => {
    document.body.innerHTML = "";
    const outside = document.createElement("div");
    outside.id = "sdk-oauth-dialog";
    document.body.appendChild(outside);
    const { panel } = setup();
    panel.open([
      {
        provider: "openai",
        authType: "oauth",
        oauthAvailable: true,
        apiKeyAvailable: false,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ]);
    panel.appendOAuthInfo("step 1");
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info").length).toBe(1);
    expect(outside.childElementCount).toBe(0);
    panel.finalizeLogin({ ok: true });
    expect(outside.isConnected).toBe(true);
    document.body.innerHTML = "";
  });
});

describe("AuthPanel — a browser page's login (openHere)", () => {
  const url = "https://provider.test/authorize?state=1";

  it("brings up a panel never opened, with the URL, Open and Copy URL", () => {
    const { panel, posts } = setup();

    panel.appendOAuthInfo("Sign in there", undefined, undefined, url);

    expect(panel.el.style.display).toBe("flex");
    expect(panel.el.textContent).toContain("Sign in there");
    expect(panel.el.querySelector(".pi-auth-oauth-url")!.textContent).toBe(url);
    expect(btn(panel.el, "Copy URL")).toBeDefined();
    expect(posts).toEqual([]);
    btn(panel.el, "Open")!.click();
    expect(posts).toEqual([{ kind: "open_external", url }]);
  });

  it("does not say a browser was opened when there are no instructions", () => {
    const { panel } = setup();
    panel.open([]);
    panel.close();

    panel.appendOAuthInfo(undefined, undefined, undefined, url);

    expect(panel.el.style.display).toBe("flex");
    expect(panel.el.textContent).not.toContain("Browser opened");
  });

  it("draws the device code's own buttons under the URL", () => {
    const { panel } = setup();

    panel.appendOAuthInfo(
      "Enter code: ABCD-1234",
      undefined,
      { url, userCode: "ABCD-1234", offerOpen: true, offerCopy: true },
      url,
    );

    expect(panel.el.querySelector(".pi-auth-oauth-url")!.textContent).toBe(url);
    expect(btn(panel.el, "Open browser")).toBeDefined();
    expect(btn(panel.el, "Copy code")).toBeDefined();
    expect(btn(panel.el, "Open")).toBeUndefined();
    expect(btn(panel.el, "Copy URL")).toBeUndefined();
  });

  it("drops the step when the login finishes", () => {
    const { panel } = setup();
    panel.appendOAuthInfo("Sign in there", undefined, undefined, url);

    panel.finalizeLogin({ ok: true });

    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(0);
  });
});

describe("AuthPanel — a browser page's step across redraws", () => {
  const url = "https://provider.test/device";
  const device = { url, userCode: "ABCD-1234", offerOpen: true, offerCopy: true };
  const row: ProviderInfo = {
    provider: "example-oauth",
    authType: "none",
    oauthAvailable: true,
    apiKeyAvailable: false,
    removable: false,
    configurable: false,
    unresolved: false,
  };

  function drawn() {
    const made = setup();
    made.panel.open([row]);
    made.panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device, url);
    return made;
  }

  function expectStepOnce(panel: AuthPanel) {
    expect(panel.el.querySelectorAll(".pi-auth-oauth-url")).toHaveLength(1);
    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(3);
    expect(panel.el.textContent).toContain("Enter code: ABCD-1234");
    expect(btn(panel.el, "Open browser")).toBeDefined();
    expect(btn(panel.el, "Copy code")).toBeDefined();
  }

  it("keeps the step through a rows refresh", () => {
    const { panel, posts } = drawn();

    panel.refresh([row]);
    panel.refresh([row]);

    expectStepOnce(panel);
    btn(panel.el, "Open browser")!.click();
    expect(posts).toEqual([{ kind: "open_external", url }]);
  });

  it("keeps the step through closing and opening the panel", () => {
    const { panel } = drawn();

    panel.close();
    panel.open([row]);

    expectStepOnce(panel);
  });

  it("does not show a closed panel on a rows refresh", () => {
    const { panel } = drawn();
    panel.close();

    panel.refresh([row]);

    expect(panel.el.style.display).toBe("none");
  });

  it("does not draw the step again once the login has finished", () => {
    const { panel } = drawn();

    panel.finalizeLogin({ ok: false });
    panel.refresh([row]);
    panel.open([row]);

    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(0);
  });

  it("does not keep a VS Code face's step", () => {
    const { panel } = setup();
    panel.open([row]);
    panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device);

    panel.refresh([row]);

    expect(panel.el.querySelectorAll(".pi-auth-oauth-info")).toHaveLength(0);
  });
});

describe("AuthPanel — scrolling to a browser page's step", () => {
  const url = "https://provider.test/device";
  const device = { url, userCode: "ABCD-1234", offerOpen: true, offerCopy: true };
  let scrolled: { text: string; display: string; options: unknown }[] = [];

  function watched() {
    const made = setup();
    scrolled = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      options?: unknown,
    ) {
      scrolled.push({
        text: this.textContent ?? "",
        display: made.panel.el.style.display,
        options,
      });
    });
    return made;
  }

  afterEach(() => vi.restoreAllMocks());

  it("scrolls to the step's end and then its start, once the panel is shown", () => {
    const { panel } = watched();

    panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device, url);

    expect(scrolled).toEqual([
      { text: "Open browserCopy code", display: "flex", options: { block: "nearest" } },
      { text: "Enter code: ABCD-1234", display: "flex", options: { block: "nearest" } },
    ]);
  });

  it("scrolls to the step again when the panel is opened, not on a rows refresh", () => {
    const { panel } = watched();
    panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device, url);
    panel.close();
    scrolled = [];

    panel.refresh([]);
    expect(scrolled).toEqual([]);
    panel.open([]);

    expect(scrolled.map((s) => [s.text, s.display])).toEqual([
      ["Open browserCopy code", "flex"],
      ["Enter code: ABCD-1234", "flex"],
    ]);
  });

  it("does not scroll after the login has finished", () => {
    const { panel } = watched();
    panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device, url);
    panel.finalizeLogin({ ok: true });
    scrolled = [];

    panel.open([]);

    expect(scrolled).toEqual([]);
  });

  it("does not scroll for a VS Code face's step", () => {
    const { panel } = watched();
    panel.open([]);

    panel.appendOAuthInfo("Enter code: ABCD-1234", undefined, device);
    panel.appendOAuthInfo(undefined, "file:///etc/passwd");
    panel.open([]);

    expect(scrolled).toEqual([]);
  });
});

describe("AuthPanel — backdrop click listener registration (D-f)", () => {
  it("registers the click-to-close listener once, not once per render()", () => {
    const { panel } = setup();
    const closeSpy = vi.spyOn(panel, "close");
    const providers: ProviderInfo[] = [
      {
        provider: "anthropic",
        authType: "api_key",
        oauthAvailable: false,
        apiKeyAvailable: true,
        removable: true,
        configurable: false,
        unresolved: false,
      },
    ];
    panel.open(providers);
    panel.open(providers);
    panel.open(providers);
    panel.el.dispatchEvent(new Event("click", { bubbles: true }));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
