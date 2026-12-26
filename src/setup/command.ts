import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import * as vscode from "vscode";
import { getAgentDir, getShellConfig } from "@earendil-works/pi-coding-agent";
import { CADDY_SKILL_COMMAND, splitOrigins } from "../browser-chat.ts";
import { diffEditorOptions } from "../checkpoint-diff.ts";
import type { InstallPlan } from "../env-skill/install.ts";
import type { ReadonlyViewUri } from "../readonly-view.ts";
import { resolveConfiguredShellPath } from "../extensions/workspace-sandbox.ts";
import { createObserver, type FactsObserver } from "../env-skill/generate.ts";
import { applyInstall, planDigest, planInstall, planPolicyInstall } from "../env-skill/install.ts";
import { POLICY_TEMPLATES } from "../env-skill/policies.ts";
import {
  ENV_BLOCK_ID,
  type AgentsMdDeps,
  type AgentsMdItem,
  type AgentsMdTarget,
  type AgentsMdUi,
} from "./agents-md.ts";
import { describeChildModels, type ChildModelsUi, type ModelPick } from "./child-models.ts";
import { createGithubNet } from "./github.ts";
import type {
  NetworkAddress,
  OpenInBrowserDeps,
  OpenInBrowserUi,
  OriginsPick,
  OriginsRequest,
  ProfileChoice,
} from "./open-in-browser.ts";
import { runOrchestrator, type OrchestratorUi } from "./orchestrator.ts";
import {
  runSetup,
  type AgentsMdStage,
  type ChildModelsStage,
  type OpenInBrowserStage,
  type OrchestratorStage,
  type PrereqsStage,
  type ReviewModelStage,
  type WebSearchStage,
  type SetupHost,
  type SetupResult,
  type SetupUi,
} from "./flow.ts";
import { checkTools, type ToolCheck } from "./prereqs.ts";
import type { GuardLevel, SettingValue } from "./presets.ts";
import {
  RECOMMENDED_REVIEW_MODEL,
  describeReviewModel,
  type ReviewModelMode,
  type ReviewModelUi,
} from "./review-model.ts";
import { createSettingReader, scopesIgnoredInWorkspace, type SettingsSource } from "./reader.ts";

const SECTION = "pi";
const APPLY = "Apply";

interface GuardItem extends vscode.QuickPickItem {
  readonly level: GuardLevel;
}

interface ConvenienceItem extends vscode.QuickPickItem {
  readonly enable: boolean;
}

const GUARD_ITEMS: readonly GuardItem[] = [
  {
    level: "pi",
    label: "Same as pi",
    detail: "Remove every setting this setup writes, guards and convenience features included.",
  },
  {
    level: "recommended",
    label: "Recommended",
    detail:
      "Workspace Sandbox, Protected Paths, Permission Gate and shell timeout on; Shell Review off.",
  },
  {
    level: "strict",
    label: "Strict",
    detail: "The recommended guards plus Shell Review.",
  },
];

const CONVENIENCE_ITEMS: readonly ConvenienceItem[] = [
  {
    enable: true,
    label: "Enable convenience features",
    detail: "Subagents, taskflow, role mode and the other features the setup lists.",
  },
  {
    enable: false,
    label: "Do not enable",
    detail: "Remove these settings from your user settings.",
  },
];

/** A side of a diff: the document's name and its text. */
interface DiffSide {
  readonly name: string;
  readonly body: string;
}

/**
 * Opens a diff editor of two read-only documents, beside the chat when a chat editor tab is the
 * active editor, keeping the focus where it was.
 */
async function showDiff(
  deps: SetupCommandDeps,
  title: string,
  left: DiffSide,
  right: DiffSide,
): Promise<void> {
  await vscode.commands.executeCommand(
    "vscode.diff",
    deps.viewUri(left.name, left.body),
    deps.viewUri(right.name, right.body),
    title,
    diffEditorOptions(deps.isChatEditorActive() ? "beside-chat" : "active"),
  );
}

function createUi(deps: SetupCommandDeps): SetupUi {
  return {
    showSettingsDiff: (texts) =>
      showDiff(
        deps,
        "Pi setup: user settings (now \u2194 after)",
        { name: "settings now.json", body: texts.before },
        { name: "settings after.json", body: texts.after },
      ),
    async pickGuard() {
      const picked = await vscode.window.showQuickPick(GUARD_ITEMS, {
        title: "Pi setup (1/2): guards",
        placeHolder: "Choose the guard level; the choice replaces the current guard settings",
        ignoreFocusOut: true,
      });
      return picked?.level;
    },
    async pickConvenience() {
      const picked = await vscode.window.showQuickPick(CONVENIENCE_ITEMS, {
        title: "Pi setup (2/2): convenience features",
        placeHolder: "Choose whether to enable the convenience features",
        ignoreFocusOut: true,
      });
      return picked?.enable;
    },
    async confirm(detail) {
      const answer = await vscode.window.showInformationMessage(
        "Apply these changes to your user settings?",
        { modal: true, detail },
        APPLY,
      );
      return answer === APPLY;
    },
    info(message) {
      void vscode.window.showInformationMessage(message);
    },
    error(message) {
      void vscode.window.showErrorMessage(message);
    },
  };
}

function createSource(ignored: ReadonlySet<string>): SettingsSource {
  return {
    inspect: (key) => vscode.workspace.getConfiguration(SECTION).inspect(key),
    inspectInFolders: (key) =>
      (vscode.workspace.workspaceFolders ?? []).map((folder) =>
        vscode.workspace.getConfiguration(SECTION, folder.uri).inspect(key),
      ),
    isIgnoredInWorkspace: (key) => ignored.has(`${SECTION}.${key}`),
  };
}

function createHost(context: vscode.ExtensionContext): SetupHost {
  const ignored = scopesIgnoredInWorkspace(context.extension.packageJSON);
  return {
    read: createSettingReader(createSource(ignored)),
    write: (key: string, value: SettingValue | undefined) =>
      Promise.resolve(
        vscode.workspace
          .getConfiguration(SECTION)
          .update(key, value, vscode.ConfigurationTarget.Global),
      ),
    reload: async () => {
      await vscode.commands.executeCommand("pi-studio.reloadSession");
    },
  };
}

interface TemplateItem extends vscode.QuickPickItem {
  readonly id: string;
}

interface TargetItem extends vscode.QuickPickItem {
  readonly target: AgentsMdTarget;
}

const KEEP = "Keep";
const REPLACE = "Replace";
const SHARED_NOTE =
  "Other VS Code profiles and other tools that read this file see the change too.";

function itemName(item: AgentsMdItem): string {
  return item.id === ENV_BLOCK_ID ? "the environment block" : `the "${item.id}" rule`;
}

/** The file as it is now; empty when the plan creates it. */
function currentText(plan: InstallPlan): string {
  return plan.created ? "" : readFileSync(plan.targetPath, "utf-8");
}

async function showPlanDiff(deps: SetupCommandDeps, plan: InstallPlan): Promise<void> {
  const name = basename(plan.targetPath);
  try {
    await showDiff(
      deps,
      `Pi setup: ${plan.targetPath} (now \u2194 after)`,
      { name: `now ${name}`, body: currentText(plan) },
      { name: `after ${name}`, body: plan.next ?? "" },
    );
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Could not open the diff of ${plan.targetPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function createAgentsMdUi(deps: SetupCommandDeps): AgentsMdUi {
  return {
    async pickTemplates(templates) {
      const items: TemplateItem[] = templates.map((template) => ({
        id: template.id,
        label: template.id,
        detail: template.description,
      }));
      const picked = await vscode.window.showQuickPick(items, {
        title: "Pi setup: AGENTS.md rules",
        placeHolder:
          "Select the rules to add; select none to skip. Rules you leave unselected stay as they are.",
        canPickMany: true,
        ignoreFocusOut: true,
      });
      return picked?.map((item) => item.id);
    },
    async pickTarget(projectAvailable) {
      const items: TargetItem[] = [
        {
          target: "global",
          label: "Global",
          detail: `Your agent directory's AGENTS.md. ${SHARED_NOTE}`,
        },
        ...(projectAvailable
          ? [
              {
                target: "project" as const,
                label: "Project",
                detail: "The AGENTS.md of the first workspace folder.",
              },
            ]
          : []),
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Pi setup: where to write the rules",
        ignoreFocusOut: true,
      });
      return picked?.target;
    },
    async confirmAppend(request) {
      await showPlanDiff(deps, request.plan);
      const answer = await vscode.window.showInformationMessage(
        `Add ${itemName(request.template)}?`,
        { modal: true, detail: request.detail },
        "Add",
      );
      return answer === "Add";
    },
    async confirmReplace(request) {
      await showPlanDiff(deps, request.plan);
      const answer = await vscode.window.showWarningMessage(
        request.template.id === ENV_BLOCK_ID
          ? "The environment block differs from the facts observed now. Keep it?"
          : `The "${request.template.id}" block differs from the template. Keep it?`,
        {
          modal: true,
          detail: `Replacing it removes any change you made by hand. ${SHARED_NOTE}\n\n${request.detail}`,
        },
        // VS Code focuses the first button, so Enter keeps the block; Cancel and Esc keep it too.
        KEEP,
        REPLACE,
      );
      return answer === REPLACE;
    },
  };
}

/** The bash the sessions use, as the Shell setting resolves it; undefined when it cannot be found. */
function resolveBashPath(): string | undefined {
  try {
    const configured = resolveConfiguredShellPath(vscode.workspace.getConfiguration(SECTION));
    return getShellConfig(configured).shell;
  } catch {
    return undefined;
  }
}

function createAgentsMdDeps(cwd: string | undefined): AgentsMdDeps {
  const agentDir = getAgentDir();
  // Made on first use: resolving the shell can run a synchronous lookup.
  let observe: FactsObserver | undefined;
  const observer = (): FactsObserver => {
    observe ??= createObserver({
      agentDir,
      shellPath: process.platform === "win32" ? resolveBashPath() : undefined,
    });
    return observe;
  };
  return {
    templates: POLICY_TEMPLATES,
    plan: (template, target) =>
      planPolicyInstall({ template, target, agentDir, cwd: cwd ?? agentDir }),
    planEnv: (target) =>
      planInstall({ target, agentDir, cwd: cwd ?? agentDir, observe: observer() }),
    apply: applyInstall,
    digest: planDigest,
  };
}

function createAgentsMdStage(deps: SetupCommandDeps): AgentsMdStage {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return {
    ui: createAgentsMdUi(deps),
    deps: createAgentsMdDeps(cwd),
    projectAvailable: cwd !== undefined,
  };
}

export interface SetupCommandDeps {
  pickModel(placeholder: string): Promise<ModelPick | "none" | undefined>;
  /** Whether the model is available with the current credentials. */
  isModelAvailable(provider: string, modelId: string): Promise<boolean>;
  /** A read-only document holding the text, for the sides of a diff editor. */
  viewUri: ReadonlyViewUri;
  /** Whether a chat editor tab is the active editor, which a diff must not cover. */
  isChatEditorActive(): boolean;
  /** Whether this window's settings make a Caddyfile, so the pi-studio-caddy skill is offered. */
  caddyReady(): boolean;
  /** Open a new chat with the skill call in its input. It is not sent. */
  startCaddySkill(): Promise<void>;
}

interface ModeItem extends vscode.QuickPickItem {
  readonly mode: "keep" | "one" | "each";
}

function createChildModelsUi(deps: SetupCommandDeps): ChildModelsUi {
  return {
    async pickMode(current) {
      const items: ModeItem[] = [
        ...(current
          ? [
              {
                mode: "keep" as const,
                label: "Keep the current models",
                detail: describeChildModels(current).replaceAll("\n", "  |  "),
              },
            ]
          : []),
        {
          mode: "one",
          label: "One model for all three levels",
          detail: "Thinking is set to low for basic, medium for pro and high for ultra.",
        },
        {
          mode: "each",
          label: "Choose each level",
          detail: "Pick the model and the thinking level for basic, pro and ultra in turn.",
        },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Pi setup: models for child sessions",
        placeHolder:
          "The orchestrator skill is installed, so all three levels need a model and a thinking level",
        ignoreFocusOut: true,
      });
      return picked?.mode;
    },
    pickModel: (prompt) => deps.pickModel(prompt),
    async pickThinking(level, supported) {
      const picked = await vscode.window.showQuickPick(
        ["inherit", ...supported].map((label) => ({ label })),
        {
          title: `Pi setup: thinking level for ${level}`,
          placeHolder: `Thinking level for the ${level} level`,
          ignoreFocusOut: true,
        },
      );
      return picked?.label;
    },
  };
}

interface ReviewModeItem extends vscode.QuickPickItem {
  readonly mode: ReviewModelMode;
}

function createReviewModelUi(deps: SetupCommandDeps): ReviewModelUi {
  return {
    async pickMode({ current, recommendedAvailable }) {
      const items: ReviewModeItem[] = [
        ...(current
          ? [
              {
                mode: "keep" as const,
                label: "Keep the current review model",
                detail: describeReviewModel(current),
              },
            ]
          : []),
        ...(recommendedAvailable
          ? [
              {
                mode: "recommended" as const,
                label: describeReviewModel(RECOMMENDED_REVIEW_MODEL),
                description: "Recommended",
                detail:
                  "The model measured for Shell Review: the most accurate and under a second.",
              },
            ]
          : []),
        {
          mode: "pick",
          label: "Choose a model",
          detail: "Pick any model your credentials can use.",
        },
        {
          mode: "session",
          label: "Use the session's model",
          detail:
            "Remove the review model settings. Review on the session's model has not been measured.",
        },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Pi setup: the model that reviews shell commands",
        placeHolder: "Shell Review asks this model about every shell command before it runs",
        ignoreFocusOut: true,
      });
      return picked?.mode;
    },
    pickModel: (prompt) => deps.pickModel(prompt),
  };
}

function createReviewModelStage(deps: SetupCommandDeps): ReviewModelStage {
  return {
    ui: createReviewModelUi(deps),
    recommendedAvailable: () =>
      deps.isModelAvailable(RECOMMENDED_REVIEW_MODEL.provider, RECOMMENDED_REVIEW_MODEL.modelId),
  };
}

function orchestratorDir(): string {
  return join(getAgentDir(), "skills", "orchestrator");
}

function createChildModelsStage(deps: SetupCommandDeps): ChildModelsStage {
  return {
    ui: createChildModelsUi(deps),
    isOrchestratorPlaced: () => existsSync(orchestratorDir()),
  };
}

function createOrchestratorUi(): OrchestratorUi {
  return {
    async askToCheck(state) {
      const answer = await vscode.window.showInformationMessage(
        "Install or update the orchestrator skill?",
        { modal: true, detail: `${state} Nothing is downloaded until you confirm the details.` },
        "Check GitHub",
      );
      return answer === "Check GitHub";
    },
    async confirm(title, detail) {
      const answer = await vscode.window.showWarningMessage(
        title,
        { modal: true, detail },
        "Continue",
      );
      return answer === "Continue";
    },
    withProgress: (title, task) =>
      Promise.resolve(
        vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, () =>
          task(),
        ),
      ),
  };
}

function createOrchestratorStage(): OrchestratorStage {
  const ui = createOrchestratorUi();
  const net = createGithubNet();
  return {
    run: () => runOrchestrator(ui, { dest: orchestratorDir(), net, now: () => new Date() }),
  };
}

const CHECK_AGAIN = "Check again";
const CONTINUE_WITHOUT = "Continue without";

function isRunnableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function createPrereqsStage(): PrereqsStage {
  const platform = process.platform;
  const check = (): ToolCheck[] =>
    checkTools({
      env: process.env,
      platform,
      isRunnable: isRunnableFile,
      resolveBash: resolveBashPath,
    });
  return {
    platform,
    check,
    ui: {
      async pickAction(detail, missing) {
        const answer = await vscode.window.showWarningMessage(
          `Missing: ${missing.map((m) => m.label).join(", ")}`,
          { modal: true, detail },
          CHECK_AGAIN,
          CONTINUE_WITHOUT,
        );
        if (answer === CHECK_AGAIN) return "again";
        if (answer === CONTINUE_WITHOUT) return "continue";
        return undefined;
      },
    },
  };
}

const OPEN_PAGE = "Open the page";

function createWebSearchStage(): WebSearchStage {
  return {
    ui: {
      async show(title, detail) {
        const answer = await vscode.window.showInformationMessage(
          title,
          { modal: true, detail },
          OPEN_PAGE,
        );
        return answer === OPEN_PAGE;
      },
    },
    deps: {
      open: async (url) => {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      },
    },
  };
}

interface ProfileItem extends vscode.QuickPickItem {
  readonly choice: ProfileChoice;
}

interface OriginItem extends vscode.QuickPickItem {
  readonly origin?: string;
  readonly typeMore?: boolean;
}

const ORIGIN_HINT =
  "An origin is a scheme, a host, and a port only when it is not the default, with no path and no trailing slash, such as https://10.8.0.4:8443.";

const ORIGINS_ENTRY: Record<
  OriginsRequest["role"],
  { readonly title: string; readonly entry: string }
> = {
  power: { title: "Power access origins", entry: "The admin's entry" },
  restricted: { title: "Restricted access origins", entry: "The members' entry" },
};

function createOpenInBrowserUi(): OpenInBrowserUi {
  return {
    async pickProfile(state) {
      const items: ProfileItem[] = [
        { choice: "keep", label: "Leave as is", detail: state },
        {
          choice: "on",
          label: "Turn on Power access (this profile)",
          detail:
            "Show the chat in a browser on this PC. You choose next the origins of Power access and Restricted access.",
        },
        {
          choice: "off",
          label: "Turn off Power access (this profile)",
          detail:
            "Stop Power access in this profile. The origins, shared by every profile, stay as they are.",
        },
        {
          choice: "origins",
          label: "Change the origins only",
          detail:
            "Leave the Power access switch as it is, and add or remove origins of Power access and Restricted access.",
        },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Pi setup: Browser Access",
        placeHolder: "pi.browserAccess.power.enabled belongs to this VS Code profile",
        ignoreFocusOut: true,
      });
      return picked?.choice;
    },
    async pickOrigins(request) {
      const { title, entry } = ORIGINS_ENTRY[request.role];
      const items: OriginItem[] = [
        ...request.current.map((origin) => ({
          origin,
          label: origin,
          description: "listed now",
          picked: true,
        })),
        ...request.suggestions.map((suggestion) => ({
          origin: suggestion.origin,
          label: suggestion.origin,
          description: suggestion.adapter?.name ?? "localhost",
          picked: false,
        })),
        {
          typeMore: true,
          label: "Type another origin",
          detail: "For an address or host name that is not listed.",
          picked: false,
        },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: `Pi setup: ${title}`,
        placeHolder: `${entry}. Checked origins stay, unchecking removes one, checking a suggestion adds it. Shared by every VS Code profile`,
        canPickMany: true,
        ignoreFocusOut: true,
      });
      if (picked === undefined) return undefined;
      const result: OriginsPick = {
        selected: picked.flatMap((item) => (item.origin === undefined ? [] : [item.origin])),
        typeMore: picked.some((item) => item.typeMore === true),
      };
      return result;
    },
    askOrigin: (initial, validate) =>
      Promise.resolve(
        vscode.window.showInputBox({
          title: "Pi setup: another origin for Browser Access",
          prompt: ORIGIN_HINT,
          value: initial,
          ignoreFocusOut: true,
          validateInput: (text) => validate(text.trim()),
        }),
      ),
  };
}

function listAddresses(): NetworkAddress[] {
  const found: NetworkAddress[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) found.push({ name, address: entry.address });
    }
  }
  return found;
}

function createOpenInBrowserStage(deps: SetupCommandDeps): OpenInBrowserStage {
  const stageDeps: OpenInBrowserDeps = {
    agentDir: getAgentDir(),
    home: homedir(),
    listAddresses,
    validateOrigin: (text) => (splitOrigins([text]).valid.length === 1 ? undefined : ORIGIN_HINT),
    exists: existsSync,
  };
  return {
    ui: createOpenInBrowserUi(),
    deps: stageDeps,
    async offerCaddySkill() {
      if (!deps.caddyReady()) {
        void vscode.window.showInformationMessage(
          `Browser Access makes no Caddyfile in this window yet, so the Caddy skill is not offered. Once it does, run ${CADDY_SKILL_COMMAND} in a chat.`,
        );
        return;
      }
      await deps.startCaddySkill();
    },
  };
}

export function runSetupCommand(
  context: vscode.ExtensionContext,
  deps: SetupCommandDeps,
): Promise<SetupResult> {
  return runSetup(createUi(deps), createHost(context), {
    prereqs: createPrereqsStage(),
    webSearch: createWebSearchStage(),
    orchestrator: createOrchestratorStage(),
    agentsMd: createAgentsMdStage(deps),
    childModels: createChildModelsStage(deps),
    reviewModel: createReviewModelStage(deps),
    openInBrowser: createOpenInBrowserStage(deps),
  });
}
