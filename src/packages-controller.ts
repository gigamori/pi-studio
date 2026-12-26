import { join } from "node:path";
import * as vscode from "vscode";
import {
  CONFIG_DIR_NAME,
  DefaultPackageManager,
  type PackageManager,
  type ProgressEvent,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  checkPackageSource,
  isLocalConfiguredSource,
  PACKAGE_SOURCE_FORMS,
  packageDisplayName,
  sourceForSdkMatch,
  supportsIgnoreScripts,
  withIgnoreScripts,
  type PackageSourceKind,
} from "./packages-core.ts";
import type { OpenReadonlyView } from "./readonly-view.ts";

type ConfiguredPackage = ReturnType<PackageManager["listConfiguredPackages"]>[number];

/** What the package commands need from the chat host: the live settings and where they apply. */
export interface PackagesContext {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
}

export interface PackageManagerOptions {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
}

/** What stops a reload: a response still running, or a compaction. */
export type ReloadBlock = "response" | "compaction";

export interface PackagesControllerDeps {
  /** Make sure a session exists, then hand over its settings; undefined when there is none. */
  getContext(): Promise<PackagesContext | undefined>;
  /** Reload extensions and settings of the active session (`Pi: Reload Extensions & Settings`). */
  reloadSession(): void | Promise<void>;
  /** Open `body` as a read-only document named `title`: the Details of an update. */
  openReadonlyView: OpenReadonlyView;
  /** What stops a reload of the active session right now; asked when Reload is pressed. */
  reloadBlockedBy(): ReloadBlock | undefined;
  /** Tests inject a package manager that never runs npm or git. */
  createPackageManager?(options: PackageManagerOptions): PackageManager;
}

const RELOAD_LABEL = "Reload";
const DETAILS_LABEL = "Details";
const DETAILS_TITLE = "Package update details";
const INSTALL_LABEL = "Install";
const INSTALL_NO_SCRIPTS_LABEL = "Install without running scripts (--ignore-scripts)";
const REMOVE_LABEL = "Remove";
const UPDATE_LABEL = "Update";
const UPDATE_NO_SCRIPTS_LABEL = "Update without running scripts (--ignore-scripts)";
const ALL_PACKAGES = "All configured packages";

function defaultCreatePackageManager(options: PackageManagerOptions): PackageManager {
  return new DefaultPackageManager(options);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a package command tells the user once it has ended, after the operation released `busy`.
 * `reload` stops in a modal that asks whether to reload, with `details` as its detail. Without
 * `reload`, `details` is the text the notification's Details button opens.
 */
interface PackagesNotice {
  message: string;
  reload: boolean;
  details?: string;
}

/** What an update did, from the progress events of `PackageManager.update`. */
interface UpdateOutcome {
  updated: string[];
  warnings: string[];
}

/**
 * PARITY SOURCE: pi coding-agent `package-manager-cli.ts` (v1.5.2), the progress callback of the
 * `update` command (`:1047-1057`). A `result` event of the `update` action carries one changed
 * package (`npm:foo 1.2.0 -> 1.3.0`), and every `progress` message is a warning.
 */
function collectUpdateEvent(outcome: UpdateOutcome, event: ProgressEvent): void {
  if (event.type === "result" && event.action === "update" && event.message) {
    outcome.updated.push(event.message);
  } else if (event.type === "progress" && event.message) {
    outcome.warnings.push(event.message);
  }
}

/**
 * PARITY SOURCE: pi coding-agent `package-manager-cli.ts` (v1.5.2), the summary of the `update`
 * command (`:1123-1145`): changed packages, else "see the warnings" when something warned, else
 * "already up to date". Left out: the offline-mode line (`isOfflineModeEnabled` is not exported).
 */
export function updateNotice(info: {
  outcome: UpdateOutcome;
  /** The package that was updated, or undefined for all of them. */
  name?: string;
  ignoreScripts: boolean;
}): PackagesNotice {
  const { updated, warnings } = info.outcome;
  const lines: string[] = [];
  if (updated.length > 0) {
    lines.push(`Updated ${updated.length} package${updated.length === 1 ? "" : "s"}:`);
    for (const message of updated) lines.push(`  ${message}`);
  }
  if (warnings.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("Warnings:");
    for (const message of warnings) lines.push(`  ${message}`);
  }
  const details = lines.length > 0 ? lines.join("\n") : undefined;
  if (updated.length > 0) {
    return {
      message: `Updated ${updated.length} package${updated.length === 1 ? "" : "s"}${
        info.ignoreScripts ? " without running install scripts" : ""
      }.`,
      reload: true,
      ...(details === undefined ? {} : { details }),
    };
  }
  if (warnings.length > 0) {
    return {
      message: info.name
        ? `"${info.name}" was not updated, see the warnings.`
        : "No packages were updated, see the warnings.",
      reload: false,
      ...(details === undefined ? {} : { details }),
    };
  }
  return {
    message: info.name
      ? `"${info.name}" is already up to date.`
      : "Packages are already up to date.",
    reload: false,
  };
}

function scopeLabel(local: boolean): string {
  return local ? "project (this workspace)" : "user (all projects)";
}

const CODE_WARNING =
  "Its extensions run with full access to your machine. Install only packages you trust.";

/** The text of the modal that asks before an install. */
export function installModal(info: {
  name: string;
  source: string;
  kind: PackageSourceKind;
  local: boolean;
  canSkipScripts: boolean;
}): { message: string; detail: string; buttons: string[] } {
  const lines = [
    `Package: ${info.name}`,
    `Source: ${info.source}`,
    `Scope: ${scopeLabel(info.local)}`,
    "",
  ];
  if (info.local) {
    lines.push(
      "Project scope writes this workspace's .pi/settings.json. Anyone who trusts this workspace has the package installed and loaded.",
      "",
    );
  }
  if (info.kind === "local") {
    lines.push(
      "Pi loads this package from the folder. Nothing is downloaded or built.",
      CODE_WARNING,
    );
  } else {
    lines.push(
      "Installing downloads this package, and its install scripts run during the installation unless you skip them.",
      CODE_WARNING,
    );
    if (!info.canSkipScripts) {
      lines.push(
        "",
        "Installing without scripts is not offered because your npmCommand setting is not plain npm.",
      );
    }
  }
  return {
    message: `Install "${info.name}"?`,
    detail: lines.join("\n"),
    buttons:
      info.kind !== "local" && info.canSkipScripts
        ? [INSTALL_LABEL, INSTALL_NO_SCRIPTS_LABEL]
        : [INSTALL_LABEL],
  };
}

/** The text of the modal that asks before a removal. */
export function removeModal(info: { name: string; source: string; local: boolean }): {
  message: string;
  detail: string;
  buttons: string[];
} {
  const isLocal = isLocalConfiguredSource(info.source);
  return {
    message: `Remove "${info.name}"?`,
    detail: [
      `Package: ${info.name}`,
      `Source: ${info.source}`,
      `Scope: ${scopeLabel(info.local)}`,
      "",
      isLocal
        ? "The package is taken out of settings.json. The folder is left as it is."
        : "The package is taken out of settings.json and the files pi installed for it are deleted.",
    ].join("\n"),
    buttons: [REMOVE_LABEL],
  };
}

/** The text of the modal that asks before an update. */
export function updateModal(info: {
  target: string;
  source?: string;
  local?: boolean;
  canSkipScripts: boolean;
}): { message: string; detail: string; buttons: string[] } {
  const lines = [
    info.source ? `Source: ${info.source}` : `${ALL_PACKAGES} will be updated.`,
    ...(info.source ? [`Scope: ${scopeLabel(info.local === true)}`] : []),
    "",
    "Updating downloads newer versions, and install scripts of npm and git packages run unless you skip them.",
    CODE_WARNING,
  ];
  if (!info.canSkipScripts) {
    lines.push(
      "",
      "Updating without scripts is not offered because your npmCommand setting is not plain npm.",
    );
  }
  return {
    message: `Update ${info.target}?`,
    detail: lines.join("\n"),
    buttons: info.canSkipScripts ? [UPDATE_LABEL, UPDATE_NO_SCRIPTS_LABEL] : [UPDATE_LABEL],
  };
}

/**
 * The package UI: `Pi: List/Install/Remove/Update Packages`. It does what `pi install|list|remove|update`
 * does, through the SDK's `DefaultPackageManager`, with VS Code's own dialogs. Installing downloads and
 * runs third-party code, so every install, removal and update asks first in a modal that names the
 * package and its source, and an npm or git install can be run without the package's install scripts.
 * A package is loaded by the next reload, which the result message offers.
 */
export class PackagesController {
  private busy = false;

  constructor(private readonly deps: PackagesControllerDeps) {}

  list(): Promise<void> {
    return this.guarded(async (ctx) => {
      const packages = this.manager(ctx, false).listConfiguredPackages();
      if (packages.length === 0) {
        void vscode.window.showInformationMessage("No Pi packages are configured.");
        return;
      }
      await vscode.window.showQuickPick(
        packages.map((pkg) => ({
          label: pkg.source,
          description: `${pkg.scope}${pkg.filtered ? ", filtered" : ""}`,
          detail: pkg.installedPath ?? "Not installed",
        })),
        { title: "Pi packages", placeHolder: "Configured packages" },
      );
    });
  }

  install(): Promise<void> {
    return this.guarded(async (ctx) => {
      const input = await vscode.window.showInputBox({
        title: "Install Pi package",
        prompt: `Package source: ${PACKAGE_SOURCE_FORMS}`,
        placeHolder: "npm:@scope/name@1.2.3",
        ignoreFocusOut: true,
        validateInput: (value) => {
          const checked = checkPackageSource(value);
          return checked.ok ? undefined : checked.reason;
        },
      });
      if (input === undefined) return;
      const checked = checkPackageSource(input);
      if (!checked.ok) {
        void vscode.window.showErrorMessage(`Pi packages: ${checked.reason}`);
        return;
      }
      const scope = await this.chooseScope(ctx);
      if (!scope) return;
      const local = scope === "project";
      const canSkipScripts = supportsIgnoreScripts(ctx.settingsManager.getNpmCommand());
      const modal = installModal({
        name: checked.name,
        source: checked.source,
        kind: checked.kind,
        local,
        canSkipScripts,
      });
      const choice = await vscode.window.showWarningMessage(
        modal.message,
        { modal: true, detail: modal.detail },
        ...modal.buttons,
      );
      if (choice !== INSTALL_LABEL && choice !== INSTALL_NO_SCRIPTS_LABEL) return;
      const ignoreScripts = choice === INSTALL_NO_SCRIPTS_LABEL;
      await this.execute(ctx, { ignoreScripts, local }, (manager) =>
        manager.installAndPersist(checked.source, { local }),
      );
      return `Installed "${checked.name}"${ignoreScripts ? " without running its install scripts" : ""}.`;
    });
  }

  remove(): Promise<void> {
    return this.guarded(async (ctx) => {
      const picked = await this.pickPackage(ctx, "Remove Pi package", "Choose a package to remove");
      if (!picked) return;
      const local = picked.scope === "project";
      const name = packageDisplayName(picked.source);
      const modal = removeModal({ name, source: picked.source, local });
      const choice = await vscode.window.showWarningMessage(
        modal.message,
        { modal: true, detail: modal.detail },
        ...modal.buttons,
      );
      if (choice !== REMOVE_LABEL) return;
      const baseDir = local ? join(ctx.cwd, CONFIG_DIR_NAME) : ctx.agentDir;
      const removed = await this.execute(ctx, { ignoreScripts: false, local }, (manager) =>
        manager.removeAndPersist(sourceForSdkMatch(picked, baseDir), { local }),
      );
      if (!removed) {
        void vscode.window.showWarningMessage(
          `No matching package was found for ${picked.source}.`,
        );
        return;
      }
      return `Removed "${name}".`;
    });
  }

  update(): Promise<void> {
    return this.guarded(async (ctx) => {
      const packages = this.actionablePackages(ctx);
      if (packages.length === 0) {
        void vscode.window.showInformationMessage("No Pi packages are configured.");
        return;
      }
      const items = [
        {
          label: ALL_PACKAGES,
          description: `${packages.length} packages`,
          source: undefined,
          scope: undefined,
          pkg: undefined,
        },
        ...packages.map((pkg) => ({
          label: pkg.source,
          description: pkg.scope,
          source: pkg.source as string | undefined,
          scope: pkg.scope as "user" | "project" | undefined,
          pkg: pkg as ConfiguredPackage | undefined,
        })),
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Update Pi packages",
        placeHolder: "Choose what to update",
      });
      if (!picked) return;
      const canSkipScripts = supportsIgnoreScripts(ctx.settingsManager.getNpmCommand());
      const modal = updateModal({
        target: picked.source ? `"${packageDisplayName(picked.source)}"` : "all packages",
        ...(picked.source ? { source: picked.source, local: picked.scope === "project" } : {}),
        canSkipScripts,
      });
      const choice = await vscode.window.showWarningMessage(
        modal.message,
        { modal: true, detail: modal.detail },
        ...modal.buttons,
      );
      if (choice !== UPDATE_LABEL && choice !== UPDATE_NO_SCRIPTS_LABEL) return;
      const ignoreScripts = choice === UPDATE_NO_SCRIPTS_LABEL;
      const target = picked.pkg
        ? sourceForSdkMatch(
            picked.pkg,
            picked.pkg.scope === "project" ? join(ctx.cwd, CONFIG_DIR_NAME) : ctx.agentDir,
          )
        : undefined;
      const outcome: UpdateOutcome = { updated: [], warnings: [] };
      await this.execute(
        ctx,
        {
          ignoreScripts,
          local: false,
          onEvent: (event) => collectUpdateEvent(outcome, event),
        },
        (manager) => manager.update(target),
      );
      return updateNotice({
        outcome,
        ...(picked.source ? { name: packageDisplayName(picked.source) } : {}),
        ignoreScripts,
      });
    });
  }

  private manager(ctx: PackagesContext, ignoreScripts: boolean): PackageManager {
    const settingsManager = ignoreScripts
      ? withIgnoreScripts(ctx.settingsManager)
      : ctx.settingsManager;
    return (this.deps.createPackageManager ?? defaultCreatePackageManager)({
      cwd: ctx.cwd,
      agentDir: ctx.agentDir,
      settingsManager,
    });
  }

  /**
   * The configured packages a remove or an update can act on: the user's, and the workspace's only
   * when the workspace is trusted. The SDK refuses project package storage in an untrusted
   * workspace, so offering such a package would only end in an error.
   */
  private actionablePackages(ctx: PackagesContext): ConfiguredPackage[] {
    const projectAllowed = ctx.settingsManager.isProjectTrusted();
    return this.manager(ctx, false)
      .listConfiguredPackages()
      .filter((pkg) => pkg.scope === "user" || projectAllowed);
  }

  /** Where to install: the user's settings, and the workspace's too when the workspace is trusted. */
  private async chooseScope(ctx: PackagesContext): Promise<"user" | "project" | undefined> {
    if (!ctx.settingsManager.isProjectTrusted()) return "user";
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: "User",
          description: "All projects (the pi CLI shares this)",
          scope: "user" as const,
        },
        {
          label: "Project",
          description: "This workspace only (.pi/settings.json)",
          scope: "project" as const,
        },
      ],
      { title: "Install Pi package", placeHolder: "Where should the package be installed?" },
    );
    return picked?.scope;
  }

  private async pickPackage(
    ctx: PackagesContext,
    title: string,
    placeHolder: string,
  ): Promise<ConfiguredPackage | undefined> {
    const packages = this.actionablePackages(ctx);
    if (packages.length === 0) {
      void vscode.window.showInformationMessage("No Pi packages are configured.");
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      packages.map((pkg) => ({
        label: pkg.source,
        description: pkg.scope,
        detail: pkg.installedPath ?? "Not installed",
        pkg,
      })),
      { title, placeHolder },
    );
    return picked?.pkg;
  }

  /**
   * Run `task` against a package manager under a progress notification, then write settings.json. With
   * `ignoreScripts` the manager is built over a view of the settings whose npm command carries
   * `--ignore-scripts`, for this one operation only. `onEvent` sees every progress event of the manager.
   */
  private execute<T>(
    ctx: PackagesContext,
    options: {
      ignoreScripts: boolean;
      local: boolean;
      onEvent?: (event: ProgressEvent) => void;
    },
    task: (manager: PackageManager) => Promise<T>,
  ): Promise<T> {
    if (options.local && !ctx.settingsManager.isProjectTrusted()) {
      return Promise.reject(
        new Error("This workspace is not trusted, so its project packages cannot be changed."),
      );
    }
    return Promise.resolve(
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Pi packages",
          cancellable: false,
        },
        async (progress) => {
          const manager = this.manager(ctx, options.ignoreScripts);
          manager.setProgressCallback((event) => {
            options.onEvent?.(event);
            if (event.message) progress.report({ message: event.message });
          });
          try {
            const result = await task(manager);
            await ctx.settingsManager.flush();
            const failed = ctx.settingsManager
              .drainErrors()
              .filter(
                (error) => error.scope === "global" || (options.local && error.scope === "project"),
              );
            if (failed.length > 0) {
              throw new Error(
                `settings.json was not written: ${failed.map((error) => error.error.message).join("; ")}`,
              );
            }
            return result;
          } finally {
            manager.setProgressCallback(undefined);
          }
        },
      ),
    );
  }

  /**
   * The notice after an operation. A change that needs a reload stops in a modal, with the result
   * as its detail, so it can be read before deciding to reload. Any other notice is a
   * notification, with a Details button that opens the text when there is some.
   */
  private async offerNotice(notice: PackagesNotice): Promise<void> {
    try {
      if (notice.reload) {
        const choice = await vscode.window.showInformationMessage(
          `${notice.message} Reload extensions and settings to apply it.`,
          notice.details === undefined ? { modal: true } : { modal: true, detail: notice.details },
          RELOAD_LABEL,
        );
        if (choice === RELOAD_LABEL) await this.reload();
      } else if (notice.details === undefined) {
        await vscode.window.showInformationMessage(notice.message);
      } else {
        const choice = await vscode.window.showInformationMessage(notice.message, DETAILS_LABEL);
        if (choice === DETAILS_LABEL) {
          await this.deps.openReadonlyView(DETAILS_TITLE, notice.details);
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Pi packages: ${messageOf(error)}`);
    }
  }

  /**
   * Reload once Reload is pressed, unless a response or a compaction is running: then it only says
   * how to apply the change later. The wait for the answer to the modal is as long as the user takes,
   * so the state is read here and not when the modal opens.
   */
  private async reload(): Promise<void> {
    const blocked = this.deps.reloadBlockedBy();
    if (blocked) {
      void vscode.window.showWarningMessage(
        `The package change is not applied yet. When the ${blocked} finishes, run /reload or "Pi: Reload Extensions & Settings".`,
      );
      return;
    }
    await this.deps.reloadSession();
  }

  /**
   * One operation at a time; settings are re-read first and an unreadable settings.json stops the command.
   * `task` returns the message of the reload offer, a notice, or nothing. The notice is shown after the
   * operation has ended and `busy` is released: a notification without Reload stays open until the user
   * answers it and must not hold the next package command off. The modal that asks to reload holds the
   * window itself until it is answered.
   */
  private async guarded(
    task: (ctx: PackagesContext) => Promise<string | PackagesNotice | void>,
  ): Promise<void> {
    if (this.busy) {
      void vscode.window.showWarningMessage("Another Pi package operation is still running.");
      return;
    }
    this.busy = true;
    let notice: PackagesNotice | undefined;
    try {
      const ctx = await this.deps.getContext();
      if (!ctx) {
        void vscode.window.showErrorMessage("Pi packages: no Pi session is available yet.");
        return;
      }
      await ctx.settingsManager.reload();
      const unreadable = ctx.settingsManager
        .drainErrors()
        .filter((error) => error.scope === "global");
      if (unreadable.length > 0) {
        throw new Error(
          `settings.json could not be read: ${unreadable.map((error) => error.error.message).join("; ")}`,
        );
      }
      const offer = await task(ctx);
      notice = typeof offer === "string" ? { message: offer, reload: true } : (offer ?? undefined);
    } catch (error) {
      void vscode.window.showErrorMessage(`Pi packages: ${messageOf(error)}`);
    } finally {
      this.busy = false;
    }
    if (notice) await this.offerNotice(notice);
  }
}
