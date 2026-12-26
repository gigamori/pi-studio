// browser-chat.ts — Browser Access, Power access ("Open in Browser"): serves the chat panel's
// sessions to a browser on this PC from the extension host. The sessions stay VS Code's: a browser page is one more face of the
// chat panel provider, which shows the session of the VS Code tab it was opened for.
//
// This module is for the extension only (it uses vscode and the provider). What the extension and
// the separate web host share — the server, the page, the message rules — is in src/browser/.
//
// The server starts with the first "open" and stops with the extension, with `Pi: Browser Access:
// Stop Power Access in This Window`, or when the setting is turned off. Stopping closes the pages; it does not close sessions.
//
// Session list: while Power access is on, the server starts with the extension and also serves the
// window's session list, from which a browser opens a VS Code tab or a new one, so a session can
// begin without touching VS Code.
//
// Entry from a device. Each window's server takes a free port of the range POWER_PORT_RANGE_SETTING
// gives, the one this workspace used last first, and puts every path under
// "/p/<port>" (src/browser/server.ts), so a reverse proxy (Caddy) serves every window at one origin
// of POWER_ORIGINS_SETTING. A window that serves Power access records itself (port, run id, name)
// under the agent dir, and every such window's server lists them all on the entry page at "/". A
// device signs in once with the access key all windows share (browser-directory.ts), from the entry
// URL `Pi: Browser Access: Copy Power Access URL` copies, and keeps a device credential
// (src/browser/access.ts). `Pi: Browser Access: Reset Power Access` makes the access key again:
// every window's server reads it and shuts every device out. The proxy's configuration for both
// entries, the admin's (Power access) and the members' (Restricted access), is made from the shared
// settings and the front secret only (browser-caddyfile.ts) and kept as Caddyfile.generated in the
// Caddy directory (browser-caddy-files.ts): written at start and whenever a setting it copies
// changes, and by `Pi: Browser Access: Create Caddyfile`, which also opens a copy with the front
// secret hidden. Starting or stopping a window never writes it: its routes cover the port ranges.
// The bundled pi-studio-caddy skill (caddy-skill/) reads `caddySetup()` to have the agent run Caddy
// around it. `revealCaddyRootCertificate()` shows Caddy's root certificate in the OS's file manager,
// for the command `Pi: Browser Access: Reveal Caddy Root Certificate` and for the skill's tool.

import * as path from "node:path";
import * as vscode from "vscode";
import {
  CADDY_DIR_SETTINGS,
  POWER_ENABLED_SETTING,
  POWER_ENABLED_SETTINGS,
  POWER_ORIGINS_SETTING,
  POWER_ORIGINS_SETTINGS,
  POWER_PORT_RANGE_SETTINGS,
  RESTRICTED_ENTRY_SETTINGS,
  RESTRICTED_ORIGINS_SETTING,
  browserAccessPortConflict,
  resolvePowerAccess,
  resolveRestrictedEntry,
  type PortRange,
  type PowerAccessConfig,
} from "./browser-access-config.ts";
import {
  GENERATED_CADDYFILE_NAME,
  RESTRICTED_AUTH_FILE_NAME,
  ROOT_CERTIFICATE_USE_NOTE,
  ensureAuthFile,
  inputsFingerprint,
  locateRootCertificate,
  resolveCaddyDir,
  rootCertificateMissingText,
  writeGeneratedCaddyfile,
  type AuthFilePlacement,
  type GeneratedCaddyfileWrite,
  type RootCertificateLocation,
} from "./browser-caddy-files.ts";
import {
  authFileTemplate,
  buildCaddyfile,
  hideFrontSecret,
  type CaddyEntry,
  type CaddyfileOptions,
} from "./browser-caddyfile.ts";
import { ensureFrontSecret, frontSecretFileOf, renewFrontSecret } from "./web-host-directory.ts";
import type { OpenChatInBrowserArgs } from "./browser-chat-command.ts";
import {
  ensureAccessKey,
  liveWindows,
  makeAccessKeyAgain,
  readAccessKey,
  removeWindowRecord,
  writeWindowRecord,
} from "./browser-directory.ts";
import {
  CLOSE_ACCESS_RESET,
  CLOSE_SHUTDOWN,
  CLOSE_TAB_CLOSED,
  CLOSE_TAB_NOT_OPEN,
} from "./browser/close-codes.ts";
import type { PageTexts } from "./browser/page.ts";
import {
  DEFAULT_UNRESPONSIVE_TIMEOUT_MS,
  startWebServer,
  type AccessRoute,
  type FaceAcceptor,
  type FaceChannel,
  type StartRoute,
  type StartList,
  type StartOpenResult,
  type WebServer,
} from "./browser/server.ts";

/**
 * How long a one-time URL works. Fixed: it only has to outlast the browser starting up, and there
 * is no setting for it.
 */
export const URL_LIFETIME_MS = 60_000;

/** Where the workspace keeps the port its server took last (ExtensionContext.workspaceState). */
export const LAST_PORT_KEY = "pi.openInBrowser.lastPort";

/** The context key the palette's `when` clauses read: Power access is on for this profile. */
export const POWER_ENABLED_CONTEXT_KEY = "pi-studio.browserAccess.powerEnabled";

/** What the generated Caddyfile is made from, or why the settings make none. */
type CaddyfileInputs =
  | {
      readonly kind: "ready";
      /** The admin's entry, or undefined when it has no origin. */
      readonly power: CaddyEntry | undefined;
      /** The members' entry, or undefined when it has no origin. */
      readonly restricted: CaddyEntry | undefined;
    }
  | { readonly kind: "refused"; readonly level: "warning" | "error"; readonly message: string };

/** What the pi-studio-caddy skill is made from: the Caddy directory and the entries. */
export interface CaddySetup {
  /** The Caddy directory (CADDY_DIR_SETTING, else `<agentDir>/caddy`). */
  readonly dir: string;
  /** The generated Caddyfile in it. */
  readonly generatedFile: string;
  /** The admin's authentication file of the members' entry in it. */
  readonly authFile: string;
  /** The admin's entry (Power access), or undefined when it has no origin. */
  readonly power: CaddyEntry | undefined;
  /** The members' entry (Restricted access), or undefined when it has no origin. */
  readonly restricted: CaddyEntry | undefined;
}

/**
 * What `revealCaddyRootCertificate` did: `found` means the file manager was asked to show the
 * certificate; the other kinds say why nothing was shown.
 */
export type RootCertificateResult =
  | RootCertificateLocation
  | { readonly kind: "refused"; readonly level: "warning" | "error"; readonly message: string };

/** Why Browser Access has nothing in a remote window: a forwarded port does not reach the chat server. */
const REMOTE_WINDOW_REASON = "Browser Access does not work in a remote window";
const REMOTE_WINDOW_CAUSE = "a forwarded port does not reach the chat server.";

/** Who writes the generated Caddyfile: this editor and its profile's user settings file. */
export interface CaddyfileWriterIdentity {
  readonly editor: string;
  readonly settingsFile: string;
}

/** The skill the notices point at; caddy-skill/ offers it under this name. */
export const CADDY_SKILL_COMMAND = "/skill:pi-studio-caddy";

/** Whether `text` is an origin as POWER_ORIGINS_SETTING takes it: http(s), no path, no trailing "/". */
function isOrigin(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === text;
  } catch {
    return false;
  }
}

/** The entries of POWER_ORIGINS_SETTING that are origins, and the others as text. */
export function splitOrigins(raw: unknown): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry === "string" && isOrigin(entry)) valid.push(entry);
    else invalid.push(typeof entry === "string" ? entry : JSON.stringify(entry));
  }
  return { valid, invalid };
}

/** What the browser is told when the session list opened no tab; VS Code shows the reason. */
export const START_FAILED_MESSAGE =
  "Could not open a new chat in VS Code. VS Code shows the reason.";

/** The page does not reconnect after any of these: the server is gone, or the tab is. */
export const BROWSER_CHAT_PAGE: PageTexts = {
  closeBanners: {
    [CLOSE_SHUTDOWN]: "The chat in VS Code stopped.",
    [CLOSE_TAB_CLOSED]: "This chat was closed in VS Code.",
    [CLOSE_TAB_NOT_OPEN]: "This chat is not open in VS Code.",
    [CLOSE_ACCESS_RESET]:
      "Power access was reset. Open the Power access URL again (Pi: Browser Access: Copy Power Access URL in VS Code).",
  },
  stopCodes: [CLOSE_SHUTDOWN, CLOSE_TAB_CLOSED, CLOSE_TAB_NOT_OPEN, CLOSE_ACCESS_RESET],
  unreachableBanner:
    "This page can no longer reach the chat. Open it again from VS Code with Pi: Browser Access: Open This Chat in Browser.",
  notSignedInMessage:
    "This page needs the one-time URL that Pi: Browser Access: Open This Chat in Browser opens. A URL works once and for a short time: open the chat from VS Code again.",
};

/** What BrowserChat needs of the chat panel provider. */
export interface BrowserChatProvider {
  browserTabFor(sessionId?: string): { tabId: string; sessionId: string } | undefined;
  attachBrowserSurface(channel: FaceChannel, tabId: string): boolean;
  closeBrowserSurfaces(code: number, reason: string): void;
  refreshUiConfig(): void;
  /** Open a new tab for the start URL and return its id, or undefined when none was opened. */
  openBrowserStartTab(): Promise<string | undefined>;
  /** The start URL's list: VS Code's chat tabs and a page of the workspace's other sessions. */
  browserStartList(options: { all: boolean; page: number }): Promise<StartList>;
  /** Find session `sessionId` and make a tab ready for a page with it (see `StartRoute.openSession`). */
  openBrowserStartSession(sessionId: string): Promise<StartOpenResult>;
}

export interface BrowserChatOptions {
  readonly provider: BrowserChatProvider;
  /** The extension's install dir: the page's script and styles are served from its dist/. */
  readonly extensionPath: string;
  /** Replaceable in tests. */
  readonly startServer?: typeof startWebServer;
  /** The agent dir, under which the access key and the window records live. */
  readonly agentDir: string;
  /** Where the port the server took last is kept for this workspace. */
  readonly workspaceState?: Pick<vscode.Memento, "get" | "update">;
  /** Recorded in the generated Caddyfile; the editor's name and no settings file when absent. */
  readonly writer?: CaddyfileWriterIdentity;
}

/** The argument of the open command as it arrives from `executeCommand`: anything. */
export function readOpenArgs(raw: unknown): OpenChatInBrowserArgs {
  if (!raw || typeof raw !== "object") return {};
  const { sessionId, open } = raw as { sessionId?: unknown; open?: unknown };
  return {
    ...(typeof sessionId === "string" && sessionId.length > 0 ? { sessionId } : {}),
    ...(typeof open === "boolean" ? { open } : {}),
  };
}

export class BrowserChat implements FaceAcceptor, vscode.Disposable {
  private server: Promise<WebServer> | undefined;
  /** Whether the running server serves the start URL. */
  private serverHasStart = false;
  /** Start-URL syncs run one after another: each may stop and start the server. */
  private syncing: Promise<void> = Promise.resolve();
  /**
   * Start-URL visits that open or load a tab run one after another, so each New chat gets a tab of
   * its own and a tab is not loaded twice at once.
   */
  private starting: Promise<unknown> = Promise.resolve();
  private readonly watch: vscode.Disposable;
  private readonly startRoute: StartRoute = {
    list: (options) => this.options.provider.browserStartList(options),
    openSession: (sessionId) => this.openStartSession(sessionId),
    openTab: () => this.openStartTab(),
    failedMessage: START_FAILED_MESSAGE,
  };
  /** Power access: the shared access key and the live records, read at each request. */
  private readonly access: AccessRoute = {
    accessKey: () => readAccessKey(this.options.agentDir),
    windows: async () =>
      liveWindows(this.options.agentDir).map(({ port, runId, workspace }) => ({
        port,
        runId,
        ...(workspace !== undefined ? { workspace } : {}),
      })),
  };
  /** The server once it listens, until it stops. */
  private running: WebServer | undefined;
  /** Whether this window's record is on disk. */
  private recorded = false;
  /** The entries of POWER_ORIGINS_SETTING last warned about, so each set is warned about once. */
  private warnedOrigins = "";
  /** The same for RESTRICTED_ORIGINS_SETTING. */
  private warnedRestrictedOrigins = "";
  /** The last reason the generated Caddyfile was not written that was told, so it is told once. */
  private toldCaddyfileProblem = "";

  constructor(private readonly options: BrowserChatOptions) {
    // The faces learn whether to offer the button whenever the setting changes; turning it off
    // also takes the server away, so nothing stays reachable that the setting no longer allows.
    this.watch = vscode.workspace.onDidChangeConfiguration((event) => {
      const affects = (keys: readonly string[]) =>
        keys.some((key) => event.affectsConfiguration(key));
      // A running server keeps its port; the next one takes the new range.
      if (affects(POWER_PORT_RANGE_SETTINGS)) this.noticeRange();
      // Read at each request already; read now too, so a bad entry is reported at once.
      if (affects(POWER_ORIGINS_SETTINGS)) this.proxyOrigins();
      if (affects([RESTRICTED_ORIGINS_SETTING])) this.restrictedOrigins();
      if (
        affects([
          ...POWER_PORT_RANGE_SETTINGS,
          ...POWER_ORIGINS_SETTINGS,
          ...RESTRICTED_ENTRY_SETTINGS,
          ...CADDY_DIR_SETTINGS,
        ])
      ) {
        this.syncGeneratedCaddyfile();
      }
      if (!affects(POWER_ENABLED_SETTINGS)) return;
      this.syncContext();
      if (!this.settingOn()) void this.stop();
      else void this.syncStartUrl();
      // The switch decides which buttons the faces show (Browser Access, the list URL).
      this.options.provider.refreshUiConfig();
    });
    this.syncContext();
    void this.syncStartUrl();
    this.syncGeneratedCaddyfile();
  }

  /** The settings of Power access as they are now. */
  private config(): PowerAccessConfig {
    const config = vscode.workspace.getConfiguration("pi");
    return resolvePowerAccess((key) => config.inspect(key));
  }

  private settingOn(): boolean {
    return this.config().enabled;
  }

  /** Tell the palette whether Power access is on, for the `when` of its commands. */
  private syncContext(): void {
    void vscode.commands.executeCommand("setContext", POWER_ENABLED_CONTEXT_KEY, this.settingOn());
  }

  /**
   * Whether this window serves the start URL. It does while Power access is on and the window is
   * local.
   */
  private startUrlOn(): boolean {
    return this.isAvailable();
  }

  /**
   * How long a page may send nothing before the server cuts it, in milliseconds (the setting is in
   * seconds). The server asks at every check, so a change reaches pages that are already open.
   */
  private unresponsiveTimeoutMs(): number {
    const seconds = this.config().unresponsiveTimeoutSeconds;
    return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000
      : DEFAULT_UNRESPONSIVE_TIMEOUT_MS;
  }

  /**
   * Whether the chat page may show images from `https:` addresses (`pi.browserChat.allowRemoteImages`).
   * The server asks at every page response. Only an actual `false` turns it off; a missing or
   * invalid value is the default, on.
   */
  private allowRemoteImages(): boolean {
    return (
      vscode.workspace.getConfiguration("pi").get<boolean>("browserChat.allowRemoteImages") ?? true
    );
  }

  /** The range of ports from the settings, or why they do not make one (no port past 65535). */
  private portRange(): PortRange {
    return this.config().portRange;
  }

  /** The ports to try, in order: the one this workspace's server took last, then the range. */
  private portCandidates(range: { readonly base: number; readonly count: number }): number[] {
    const ports = Array.from({ length: range.count }, (_, i) => range.base + i);
    const last = this.options.workspaceState?.get<number>(LAST_PORT_KEY);
    if (typeof last !== "number" || !ports.includes(last)) return ports;
    return [last, ...ports.filter((port) => port !== last)];
  }

  /**
   * The entries of POWER_ORIGINS_SETTING that are origins. The others are left out, and VS Code
   * says once which ones (again only when the set of them changes).
   */
  private proxyOrigins(): string[] {
    const { valid, invalid } = splitOrigins(this.config().origins);
    const warned = invalid.length > 0 ? JSON.stringify(invalid) : "";
    if (warned && warned !== this.warnedOrigins) {
      void vscode.window.showWarningMessage(
        `"${POWER_ORIGINS_SETTING}" has entries that are not origins, left out: ${invalid.join(", ")}. An origin is a scheme, a host and a port only when it is not the default, such as https://10.8.0.4, with no path and no trailing "/".`,
      );
    }
    this.warnedOrigins = warned;
    return valid;
  }

  /** The entries of RESTRICTED_ORIGINS_SETTING that are origins, warned about like proxyOrigins. */
  private restrictedOrigins(): string[] {
    const config = vscode.workspace.getConfiguration("pi");
    const { valid, invalid } = splitOrigins(
      resolveRestrictedEntry((key) => config.inspect(key)).origins,
    );
    const warned = invalid.length > 0 ? JSON.stringify(invalid) : "";
    if (warned && warned !== this.warnedRestrictedOrigins) {
      void vscode.window.showWarningMessage(
        `"${RESTRICTED_ORIGINS_SETTING}" has entries that are not origins, left out: ${invalid.join(", ")}. An origin is a scheme, a host and a port only when it is not the default, such as https://10.8.0.4:8444, with no path and no trailing "/".`,
      );
    }
    this.warnedRestrictedOrigins = warned;
    return valid;
  }

  /** Why the ports of Browser Access cannot be used together, or undefined. */
  private portConflict(): string | undefined {
    const config = vscode.workspace.getConfiguration("pi");
    return browserAccessPortConflict({
      power: { origins: this.proxyOrigins(), range: this.portRange() },
      restricted: {
        origins: this.restrictedOrigins(),
        range: resolveRestrictedEntry((key) => config.inspect(key)).portRange,
      },
    });
  }

  /** The members' entry origins that are valid, and why the ports cannot be used, if they cannot. */
  restrictedAccessEntry(): {
    readonly origins: readonly string[];
    readonly portConflict: string | undefined;
  } {
    return { origins: this.restrictedOrigins(), portConflict: this.portConflict() };
  }

  /** What `/browser` shows of Power access in this window. */
  powerAccessStatus(): {
    readonly enabled: boolean;
    readonly port: number | undefined;
    readonly origins: readonly string[];
  } {
    return {
      enabled: this.isAvailable(),
      port: this.running?.port,
      origins: this.proxyOrigins(),
    };
  }

  /**
   * Renew the front secret of Restricted access, once the user confirms, and write the generated
   * Caddyfile with the new value. Caddy sends the old value until it is restarted, so the members'
   * pages cannot connect until then.
   */
  async renewFrontSecret(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      "Renew the front secret of Restricted access?",
      {
        modal: true,
        detail:
          "Every member's page is disconnected, and none connects again until Caddy is restarted with the new Caddyfile.",
      },
      "Renew",
    );
    if (choice !== "Renew") return;
    try {
      renewFrontSecret(this.options.agentDir);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not renew the front secret: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    const made = this.writeCaddyfiles({ force: true });
    if (made.kind === "refused") {
      void vscode.window.showWarningMessage(
        `Renewed the front secret, but the Caddyfile was not written: ${made.message}`,
      );
      return;
    }
    void vscode.window.showWarningMessage(
      `Renewed the front secret and wrote ${made.written.kind === "failed" ? "no Caddyfile" : made.written.file}. Restart Caddy (ask the agent: ${CADDY_SKILL_COMMAND}): until then no member's page connects.`,
    );
  }

  /** After the range changed: say so when the running server's port is no longer in it. */
  private noticeRange(): void {
    const server = this.running;
    if (!server) return;
    const range = this.portRange();
    if ("error" in range) {
      void vscode.window.showWarningMessage(
        `${range.error} The running chat server keeps port ${server.port}.`,
      );
      return;
    }
    if (server.port >= range.base && server.port < range.base + range.count) return;
    void vscode.window.showInformationMessage(
      `The chat server keeps port ${server.port}, which is outside the new range ${range.base}-${range.base + range.count - 1}. The next server takes a port of the new range. If Caddy serves these windows, restart it so it reads the Caddyfile pi-studio writes for the new range (${CADDY_SKILL_COMMAND}).`,
    );
  }

  /** The server listens: keep its port for this workspace, and record the window for the list. */
  private afterStart(server: WebServer, withStart: boolean): void {
    this.running = server;
    void this.options.workspaceState?.update(LAST_PORT_KEY, server.port);
    if (!withStart) return;
    try {
      const workspace = vscode.workspace.name;
      const editor = vscode.env.appName;
      writeWindowRecord(this.options.agentDir, {
        pid: process.pid,
        port: server.port,
        runId: server.runId,
        ...(workspace ? { workspace } : {}),
        ...(editor ? { editor } : {}),
      });
      this.recorded = true;
    } catch (error) {
      console.warn("[pi-studio] could not record this window for the list of windows:", error);
    }
  }

  /** Take this window out of the list. */
  private removeRecord(): void {
    if (!this.recorded) return;
    this.recorded = false;
    removeWindowRecord(this.options.agentDir, process.pid);
  }

  /**
   * Bring the server in line with the start-URL setting: running with the start URL while it is
   * on, and not serving it once it is off (the next open starts the server again without it).
   * A server that has to change is restarted, which closes its pages.
   */
  private syncStartUrl(): Promise<void> {
    this.syncing = this.syncing.then(async () => {
      const wanted = this.startUrlOn();
      if (this.server && this.serverHasStart === wanted) return;
      if (this.server) await this.stop();
      if (!wanted) return;
      try {
        await this.ensureServer();
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Could not start the chat server: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
    return this.syncing;
  }

  /**
   * A new tab for a visit of the start URL. Why none was opened is shown in VS Code; the browser
   * only learns that it failed.
   */
  private openStartTab(): Promise<string | undefined> {
    const run = async (): Promise<string | undefined> => {
      try {
        const tabId = await this.options.provider.openBrowserStartTab();
        if (tabId === undefined) {
          void vscode.window.showWarningMessage(
            "The browser asked for a new chat, but none was opened: the new session was cancelled.",
          );
        }
        return tabId;
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Could not open a new chat for the browser: ${error instanceof Error ? error.message : String(error)}`,
        );
        return undefined;
      }
    };
    const next = this.starting.then(run, run);
    this.starting = next;
    return next;
  }

  /**
   * A session of the start URL's list, found and made ready for its page. Why it could not be
   * opened is shown in VS Code; the browser only learns that it failed. A session the workspace no
   * longer has is the browser's to tell.
   */
  private openStartSession(sessionId: string): Promise<StartOpenResult> {
    const run = async (): Promise<StartOpenResult> => {
      try {
        const found = await this.options.provider.openBrowserStartSession(sessionId);
        if (found.kind === "failed") {
          void vscode.window.showWarningMessage(
            "The browser asked for a chat that could not be opened: its session file may be missing.",
          );
        }
        return found;
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Could not open a chat for the browser: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { kind: "failed" };
      }
    };
    const next = this.starting.then(run, run);
    this.starting = next;
    return next;
  }

  /**
   * Copy the Power access URL (the entry URL, `<origin>/#k=<access key>`): the direct form on this
   * window's port, or a form through one of the proxy origins, which the user picks when there is
   * more than one. With pick:false, use the first proxy origin, or the direct form when there is
   * none. Returns it, or undefined when there is none (the reason is shown) or the pick was
   * dismissed. The key is never shown in a notice.
   */
  async copyPowerAccessUrl(options: { readonly pick?: boolean } = {}): Promise<string | undefined> {
    const refusal = this.refusal();
    if (refusal) {
      void vscode.window.showWarningMessage(refusal);
      return undefined;
    }
    await this.syncStartUrl();
    const server = await this.server?.catch(() => undefined);
    if (!server) return undefined;
    // The servers check the key file, so the URL carries what it holds now: a window that made the
    // file at the same moment as this one may have written its key over the one returned here.
    let key: string;
    try {
      const made = ensureAccessKey(this.options.agentDir);
      key = readAccessKey(this.options.agentDir) ?? made;
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not make the access key of Power access: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
    const forms = [
      { label: "Direct", description: `http://127.0.0.1:${server.port}/` },
      ...this.proxyOrigins().map((origin) => ({
        label: "Through the proxy",
        description: `${origin}/`,
      })),
    ];
    const picked =
      options.pick === false
        ? (forms[1] ?? forms[0])
        : forms.length === 1
          ? forms[0]
          : await vscode.window.showQuickPick(forms, {
              placeHolder: "The form of the Power access URL to copy",
            });
    if (!picked) return undefined;
    const url = `${picked.description}#k=${key}`;
    await vscode.env.clipboard.writeText(url);
    void vscode.window.showInformationMessage(
      `Copied the Power access URL (${picked.label.toLowerCase()}: ${picked.description}). Open it once in each browser you use: the browser stays signed in until it goes 30 days without use. Whoever opens the URL can use the agent on this PC, so keep it to yourself and do not give it to members. If it leaks, run Pi: Browser Access: Reset Power Access.`,
    );
    return url;
  }

  /**
   * Write the generated Caddyfile from the settings as they are now, even over one another editor or
   * profile wrote, and open a copy of it in a new editor with the front secret hidden (an untitled
   * editor is kept in VS Code's backups, and the copy is for reading the routes).
   */
  async createCaddyfile(): Promise<void> {
    const made = this.writeCaddyfiles({ force: true });
    if (made.kind === "refused") {
      if (made.level === "error") void vscode.window.showErrorMessage(made.message);
      else void vscode.window.showWarningMessage(made.message);
      return;
    }
    const doc = await vscode.workspace.openTextDocument({
      content: hideFrontSecret(made.body, made.frontSecret),
    });
    await vscode.window.showTextDocument(doc);
    this.reportCaddyfileWrite(made.written, made.auth, { unchanged: true });
  }

  /**
   * Show Caddy's root certificate (`tls internal`) where it is, in the OS's file manager. No copy is
   * made, and the file is not read. Needs only the Caddy directory: it works before there is an
   * origin, and while Power access is off. Says nothing to the user; the caller does.
   */
  async revealCaddyRootCertificate(): Promise<RootCertificateResult> {
    if (vscode.env.remoteName !== undefined) {
      return {
        kind: "refused",
        level: "warning",
        message: `${REMOTE_WINDOW_REASON}, so it has no Caddy root certificate to show there: ${REMOTE_WINDOW_CAUSE}`,
      };
    }
    const dir = this.caddyDir();
    if ("error" in dir) return { kind: "refused", level: "error", message: dir.error };
    const located = locateRootCertificate(dir.dir);
    if (located.kind !== "found") return located;
    try {
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(located.file));
    } catch (err) {
      return { kind: "failed", file: located.file, reason: (err as Error).message };
    }
    return located;
  }

  /** The command `Pi: Browser Access: Reveal Caddy Root Certificate`: reveal it, and say what happened. */
  async revealCaddyRootCertificateCommand(): Promise<void> {
    const result = await this.revealCaddyRootCertificate();
    switch (result.kind) {
      case "found":
        void vscode.window.showInformationMessage(
          `Showed ${result.file} in the file manager. ${ROOT_CERTIFICATE_USE_NOTE}`,
        );
        return;
      case "missing":
        void vscode.window.showWarningMessage(
          `${rootCertificateMissingText(result.file)} Run ${CADDY_SKILL_COMMAND} in a chat to start Caddy.`,
        );
        return;
      case "failed":
        void vscode.window.showErrorMessage(
          `Could not show Caddy's root certificate ${result.file}: ${result.reason}`,
        );
        return;
      case "refused":
        if (result.level === "error") void vscode.window.showErrorMessage(result.message);
        else void vscode.window.showWarningMessage(result.message);
        return;
    }
  }

  /**
   * The Caddy directory and the entries the generated Caddyfile is made from, or undefined while the
   * settings make none (a remote window, no origin, a bad port range or Caddy directory, ports that
   * overlap). The pi-studio-caddy skill is offered only while this is defined.
   */
  caddySetup(): CaddySetup | undefined {
    const inputs = this.caddyfileInputs();
    if (inputs.kind === "refused") return undefined;
    const dir = this.caddyDir();
    if ("error" in dir) return undefined;
    return {
      dir: dir.dir,
      generatedFile: path.join(dir.dir, GENERATED_CADDYFILE_NAME),
      authFile: path.join(dir.dir, RESTRICTED_AUTH_FILE_NAME),
      power: inputs.power,
      restricted: inputs.restricted,
    };
  }

  /**
   * The entries the generated Caddyfile is made from, or why there is none. Only the shared
   * settings count, not whether Power access is on in this profile: every profile's window makes the
   * same file from the same settings.
   */
  private caddyfileInputs(): CaddyfileInputs {
    if (vscode.env.remoteName !== undefined) {
      return {
        kind: "refused",
        level: "warning",
        message: `${REMOTE_WINDOW_REASON}, so it makes no Caddyfile there: ${REMOTE_WINDOW_CAUSE}`,
      };
    }
    const powerOrigins = this.proxyOrigins();
    const restrictedOrigins = this.restrictedOrigins();
    if (powerOrigins.length === 0 && restrictedOrigins.length === 0) {
      return {
        kind: "refused",
        level: "warning",
        message: `Neither "${POWER_ORIGINS_SETTING}" nor "${RESTRICTED_ORIGINS_SETTING}" lists an origin, so a Caddyfile would serve nothing. Add the origin Caddy serves the pages at, such as https://10.8.0.4:8443.`,
      };
    }
    const powerRange = this.portRange();
    const config = vscode.workspace.getConfiguration("pi");
    const restrictedRange = resolveRestrictedEntry((key) => config.inspect(key)).portRange;
    for (const [origins, range] of [
      [powerOrigins, powerRange],
      [restrictedOrigins, restrictedRange],
    ] as const) {
      if (origins.length > 0 && "error" in range) {
        return { kind: "refused", level: "error", message: range.error };
      }
    }
    const conflict = this.portConflict();
    if (conflict) {
      return {
        kind: "refused",
        level: "error",
        message: `${conflict} pi-studio writes no Caddyfile, and starts no chat server of Browser Access, until then.`,
      };
    }
    const entry = (origins: string[], range: PortRange): CaddyEntry | undefined =>
      origins.length > 0 && !("error" in range)
        ? { origins, portBase: range.base, portCount: range.count }
        : undefined;
    return {
      kind: "ready",
      power: entry(powerOrigins, powerRange),
      restricted: entry(restrictedOrigins, restrictedRange),
    };
  }

  private caddyDir(): { readonly dir: string } | { readonly error: string } {
    return resolveCaddyDir(this.config().caddyDir, this.options.agentDir);
  }

  /**
   * Write the generated Caddyfile, and the template of the authentication file while there is none,
   * when the settings make one. With a members' entry, the front secret is made first if there is
   * none. Without `force`, a file another editor or profile made from other inputs is held.
   */
  private writeCaddyfiles(options: { readonly force: boolean }):
    | { readonly kind: "refused"; readonly level: "warning" | "error"; readonly message: string }
    | {
        readonly kind: "made";
        readonly body: string;
        readonly frontSecret: string | undefined;
        readonly written: GeneratedCaddyfileWrite;
        readonly auth: AuthFilePlacement | undefined;
      } {
    const inputs = this.caddyfileInputs();
    if (inputs.kind === "refused") return inputs;
    const dir = this.caddyDir();
    if ("error" in dir) {
      return {
        kind: "refused",
        level: "error",
        message: `${dir.error} The Caddyfile was not written.`,
      };
    }
    const agentDir = this.options.agentDir;
    let frontSecret: string | undefined;
    if (inputs.restricted) {
      try {
        frontSecret = ensureFrontSecret(agentDir);
      } catch (error) {
        return {
          kind: "refused",
          level: "error",
          message: `Could not make the front secret of Restricted access, so the Caddyfile was not written: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const authFile = path.join(dir.dir, RESTRICTED_AUTH_FILE_NAME);
    const caddyfile: CaddyfileOptions = {
      power: inputs.power,
      restricted:
        inputs.restricted && frontSecret !== undefined
          ? {
              ...inputs.restricted,
              frontSecret,
              frontSecretFile: frontSecretFileOf(agentDir),
              authFile,
            }
          : undefined,
    };
    const body = buildCaddyfile(caddyfile);
    const identity = this.options.writer ?? { editor: vscode.env.appName, settingsFile: "" };
    const writer = {
      inputs: inputsFingerprint({
        power: inputs.power,
        restricted: inputs.restricted,
        dir: dir.dir,
        frontSecret,
      }),
      editor: identity.editor,
      settingsFile: identity.settingsFile,
    };
    const written = writeGeneratedCaddyfile(dir.dir, body, writer, { force: options.force });
    const auth = inputs.restricted ? ensureAuthFile(dir.dir, authFileTemplate()) : undefined;
    return { kind: "made", body, frontSecret, written, auth };
  }

  /**
   * Keep the generated Caddyfile in step with the settings, at start and when a setting it copies
   * changes. While the settings make no Caddyfile nothing is written and a file written before stays
   * as it was; why is said once when the settings are wrong (not when there is just no origin).
   */
  private syncGeneratedCaddyfile(): void {
    const made = this.writeCaddyfiles({ force: false });
    if (made.kind === "refused") {
      if (made.level === "error" && made.message !== this.toldCaddyfileProblem) {
        void vscode.window.showWarningMessage(made.message);
      }
      this.toldCaddyfileProblem = made.level === "error" ? made.message : "";
      return;
    }
    const held = made.written.kind === "held" ? JSON.stringify(made.written.writer) : "";
    if (held !== "" && held === this.toldCaddyfileProblem) return;
    this.toldCaddyfileProblem = held;
    this.reportCaddyfileWrite(made.written, made.auth, { unchanged: false });
  }

  /** Say what writing the Caddy files did; an unchanged generated file only when asked for. */
  private reportCaddyfileWrite(
    written: GeneratedCaddyfileWrite,
    auth: AuthFilePlacement | undefined,
    options: { readonly unchanged: boolean },
  ): void {
    if (auth?.kind === "created") {
      void vscode.window.showInformationMessage(
        `Put ${auth.file}, the sign-in of the members' entry (Restricted access). As it is, it lets nobody in: edit it to sign members in, then restart Caddy.`,
      );
    } else if (auth?.kind === "failed") {
      void vscode.window.showWarningMessage(
        `Could not put ${auth.file}: ${auth.reason}. The members' entry lets nobody in without it.`,
      );
    }
    switch (written.kind) {
      case "created":
        void vscode.window.showInformationMessage(
          `Wrote the Caddyfile for Browser Access to ${written.file}. To serve it with Caddy, run ${CADDY_SKILL_COMMAND} in a chat (after /reload in a chat that was open before).`,
        );
        return;
      case "updated":
        void vscode.window.showInformationMessage(
          `Updated ${written.file} for the changed Browser Access settings. A running Caddy keeps the routes it started with: restart it (ask the agent: ${CADDY_SKILL_COMMAND}).`,
        );
        return;
      case "unchanged":
        if (options.unchanged) {
          void vscode.window.showInformationMessage(
            `The Caddyfile for Browser Access at ${written.file} is up to date.`,
          );
        }
        return;
      case "held":
        void vscode.window.showWarningMessage(
          `Did not write ${written.file}: ${written.writer.editor || "another editor"} wrote it from other Browser Access settings${written.writer.settingsFile ? ` (${written.writer.settingsFile})` : ""}. Make the settings of both the same, or run Pi: Browser Access: Create Caddyfile to write it from this window's settings.`,
        );
        return;
      case "failed":
        void vscode.window.showWarningMessage(
          `Could not write the Caddyfile for Browser Access to ${written.file}: ${written.reason}`,
        );
        return;
    }
  }

  /**
   * Reset Power access, once the user confirms: make the access key again. Every Power access URL
   * and every browser's sign-in stops working, in every VS Code window: this window's server at
   * once, the others' at their next request or within 30 seconds. Their pages are closed.
   */
  async resetPowerAccess(): Promise<void> {
    const answer = await vscode.window.showWarningMessage(
      "Reset Power access? Every browser signed in to Power access is signed out and its open chat pages close, in every VS Code window. The Power access URLs copied so far stop working.",
      { modal: true },
      "Reset",
    );
    if (answer !== "Reset") return;
    try {
      makeAccessKeyAgain(this.options.agentDir);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not reset Power access: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    this.running?.checkAccess();
    void vscode.window.showInformationMessage(
      "Reset Power access. To sign a browser in again, copy the Power access URL again with Pi: Browser Access: Copy Power Access URL.",
    );
  }

  /** Whether the chat panel offers Browser Access: the setting is on and the window is local. */
  isAvailable(): boolean {
    return this.settingOn() && vscode.env.remoteName === undefined;
  }

  /** Whether this window serves Power access: also the gate for the faces' Power access URL button. */
  isPowerAccessUrlAvailable(): boolean {
    return this.startUrlOn();
  }

  /** Why the command cannot run now, or undefined. Asked at each call: a `when` only hides it. */
  private refusal(): string | undefined {
    if (!this.settingOn()) {
      return `Browser Access (Power access) is off. Turn on "${POWER_ENABLED_SETTING}" (Pi Coding Agent — Browser Access) in your user settings.`;
    }
    if (vscode.env.remoteName !== undefined) {
      return "Browser Access (Power access) does not work in a remote window: a forwarded port does not reach the chat server.";
    }
    return undefined;
  }

  /**
   * Open a tab's session in the browser: a one-time URL, opened in the system browser unless
   * `args.open` is false. Returns the URL, or undefined when nothing was opened (the reason is
   * shown).
   */
  async open(args: OpenChatInBrowserArgs = {}): Promise<string | undefined> {
    const refusal = this.refusal();
    if (refusal) {
      void vscode.window.showWarningMessage(refusal);
      return undefined;
    }
    const tab = this.options.provider.browserTabFor(args.sessionId);
    if (!tab) {
      void vscode.window.showInformationMessage(
        "There is no open chat tab to show in a browser. Open the chat in VS Code first.",
      );
      return undefined;
    }
    let server: WebServer;
    try {
      server = await this.ensureServer();
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not start the chat server: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
    const url = server.issueUrl({ tabId: tab.tabId, ttlMs: URL_LIFETIME_MS });
    if (args.open !== false) await vscode.env.openExternal(vscode.Uri.parse(url, true));
    return url;
  }

  private ensureServer(): Promise<WebServer> {
    if (!this.server) {
      const range = this.portRange();
      if ("error" in range) return Promise.reject(new Error(range.error));
      const conflict = this.portConflict();
      if (conflict) return Promise.reject(new Error(conflict));
      const start = this.options.startServer ?? startWebServer;
      const withStart = this.startUrlOn();
      // Made before the server starts, so the server's first check reads it.
      try {
        ensureAccessKey(this.options.agentDir);
      } catch (error) {
        console.warn("[pi-studio] could not make the access key of Power access:", error);
      }
      const pending: Promise<WebServer> = start({
        port: this.portCandidates(range),
        distDir: path.join(this.options.extensionPath, "dist"),
        acceptor: this,
        layout: "tabs",
        page: BROWSER_CHAT_PAGE,
        unresponsiveTimeoutMs: () => this.unresponsiveTimeoutMs(),
        allowRemoteImages: () => this.allowRemoteImages(),
        proxyOrigins: () => this.proxyOrigins(),
        // Every server serves the entry level: Caddy sends it to the first server that passes its
        // check, whether or not that window serves the session list. Only windows that do are on the
        // list.
        access: this.access,
        ...(withStart ? { start: this.startRoute } : {}),
      }).then((server) => {
        // A server stopped while it was starting is not this window's any more.
        if (this.server === pending) this.afterStart(server, withStart);
        return server;
      });
      this.server = pending;
      this.serverHasStart = withStart;
      // A failed start must not be remembered: the next open tries again.
      pending.catch(() => {
        if (this.server === pending) this.server = undefined;
      });
    }
    return this.server;
  }

  /** A page connected for `tabId`. The tab must be open in VS Code; if not, the page is told. */
  attachFace(channel: FaceChannel, tabId: string): void {
    if (this.options.provider.attachBrowserSurface(channel, tabId)) return;
    channel.close(CLOSE_TAB_NOT_OPEN, "This chat is not open in VS Code.");
  }

  /** Close the pages and the server. The sessions stay open in VS Code. */
  async stop(): Promise<void> {
    const pending = this.server;
    this.server = undefined;
    this.serverHasStart = false;
    this.running = undefined;
    this.removeRecord();
    this.options.provider.closeBrowserSurfaces(CLOSE_SHUTDOWN, "The chat in VS Code stopped.");
    if (!pending) return;
    try {
      await (await pending).close();
    } catch (error) {
      console.warn("[pi-studio] stopping the chat server failed:", error);
    }
  }

  dispose(): void {
    this.watch.dispose();
    void this.stop();
  }
}
