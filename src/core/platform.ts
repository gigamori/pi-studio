// platform.ts — the host services chat logic needs, behind one module-level registry.
//
// The VS Code extension and the web host (specs/web-host-chat-v1-design.md, 2.2) run the
// same chat code. That code must not import `vscode`, so every editor service it uses —
// configuration, notifications, dialogs, clipboard, external links, workspace folders —
// is reached through `platform()`. A registry rather than per-call injection, because
// several readers take no argument a host could pass: `getBundledPackageIds()` is called
// from inside pi's resource loader, for example.
//
// There is no default implementation: a default would make this module depend on a host.
// Each host registers its implementation once at start-up (`vscode-platform.ts` for the
// extension); `platform()` throws until one is registered.

export type NotifyLevel = "info" | "warning" | "error";

export interface PlatformConfiguration {
  get<T>(key: string): T | undefined;
}

export interface PlatformWorkspaceFolder {
  readonly name: string;
  readonly fsPath: string;
}

export interface PlatformSaveDialogOptions {
  readonly defaultPath: string;
  readonly filters?: Record<string, string[]>;
  readonly saveLabel?: string;
}

export interface Platform {
  readonly config: {
    /** Same shape as `vscode.workspace.getConfiguration(section)`, so call sites keep `.get<T>("key") ?? literal`. */
    getConfiguration(section?: string): PlatformConfiguration;
  };
  readonly workspace: {
    folders(): readonly PlatformWorkspaceFolder[];
    readFile(fsPath: string): Promise<Uint8Array>;
  };
  readonly ui: {
    notify(level: NotifyLevel, message: string): void;
    /** Resolves to the chosen item, or undefined when dismissed. */
    ask(
      level: NotifyLevel,
      message: string,
      options: { readonly modal: boolean },
      items: readonly string[],
    ): Promise<string | undefined>;
    setStatusMessage(text: string, timeoutMs: number): void;
    /** Runs `task` under a cancellable progress indicator; cancelling aborts `signal`. */
    withProgress<T>(title: string, task: (signal: AbortSignal) => Promise<T>): Promise<T>;
    /** Resolves to the chosen path, or undefined when cancelled. */
    showSaveDialog(options: PlatformSaveDialogOptions): Promise<string | undefined>;
  };
  readonly env: {
    /**
     * Resolves to false when the text did not go to a clipboard here: it was handed to the page
     * that asked, which copies it on its own device, or dropped because that page has gone. The
     * caller then does not say "Copied". Any other result means the text was written.
     */
    clipboardWrite(text: string): Promise<boolean | void>;
    openExternal(url: string): Promise<void>;
    readonly extensionPath: string;
    readonly globalStoragePath: string;
  };
  readonly commands: {
    execute(id: string, ...args: unknown[]): Promise<unknown>;
  };
}

let registered: Platform | undefined;

/** Install the host's implementation. A later call replaces the earlier one. */
export function registerPlatform(impl: Platform): void {
  registered = impl;
}

/** The registered implementation. Throws when no host has registered one. */
export function platform(): Platform {
  if (!registered) {
    throw new Error(
      "pi-studio platform is not registered: the host must call registerPlatform first",
    );
  }
  return registered;
}
