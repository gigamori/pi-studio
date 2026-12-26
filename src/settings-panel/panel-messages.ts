/**
 * Settings panel, message layer: turns the panel's WebView messages into controller calls and
 * answers the requesting surface.
 *
 * - Every answer goes to the surface that asked (`{ to: "surface", surfaceId: origin }`), never
 *   to whichever surface is active.
 * - A write is answered with its result, then with a fresh state read back from the files, so the
 *   panel always shows what settings.json holds, also after a failed write.
 * - Operations run one at a time: the setter sequence reloads and drains the shared
 *   SettingsManager, so two overlapping writes would read each other's errors.
 * - Per-model thinking levels use their own messages. A model pick (`apply_model`) switches the
 *   session's model and is never used for this.
 * - Payloads come from the WebView and are checked here before they reach the controller.
 * - The kind of surface that asked (`surfaceKind`, asked once for each operation) goes to the
 *   controller with a write, so it refuses a VS Code row that surface may not edit, and into the
 *   state the surface is sent, so its rows say what it may edit and open. `settings_open_vscode`
 *   is checked against the same kind: only a face of VS Code opens a setting it does not edit.
 */

import type { PostTarget } from "../chat-host.ts";
import type {
  ModelThinkingListInfo,
  SettingsSnapshotInfo,
  SettingsWriteOutcomeInfo,
  SurfaceId,
  ViewBoundMsg,
} from "../webview/protocol.ts";
import type {
  SettingsPanelController,
  SettingsSurface,
  SettingsWriteOutcome,
  SettingsWriteRequest,
  ToolListEdit,
} from "./controller.ts";
import {
  checkDecisionServerByName,
  moveDecisionServerToModelsJson,
} from "./decision-models-controller.ts";
import {
  listModelThinking,
  type ModelThinkingModelSource,
  type ModelThinkingOrigin,
} from "./model-thinking.ts";

const MODEL_MAP_KEY = "modelThinkingLevels";

export interface SettingsPanelMessagesHost {
  postEvent(target: PostTarget, event: ViewBoundMsg): void;
  /** Make sure services (and so the SettingsManager) exist. */
  ensureSession(): Promise<void>;
  /** The session-side port for writes sent from `origin`. */
  originPort(origin: SurfaceId): ModelThinkingOrigin;
  /** The kind of surface `origin` is. An origin that is not a known face of VS Code is a `page`. */
  surfaceKind(origin: SurfaceId): SettingsSurface;
  /** Open the VS Code settings UI on a setting id. */
  openVscodeSetting(key: string): void;
  /** Show a message to the user in VS Code; a host without VS Code leaves it out. */
  notify?(level: "info" | "warning" | "error", message: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseToolListEdit(raw: unknown): ToolListEdit | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw.op) {
    case "add":
    case "remove":
      return typeof raw.entry === "string" ? { op: raw.op, entry: raw.entry } : undefined;
    case "reset":
      return { op: "reset" };
    case "replace":
      return Array.isArray(raw.entries) && raw.entries.every((entry) => typeof entry === "string")
        ? { op: "replace", entries: raw.entries as string[] }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The request a `settings_write` may carry; `model-map` has its own messages. A `model-pair` or
 * `decision-role` set needs a string provider and model id (whether they are non-empty and
 * available is the controller's check); a `thinking` that is present must be a string.
 */
export function parseSettingsWriteRequest(raw: unknown): SettingsWriteRequest | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw.kind) {
    case "value":
      return { kind: "value", value: raw.value };
    case "reset":
      return { kind: "reset" };
    case "toggle":
      return typeof raw.enabled === "boolean"
        ? { kind: "toggle", enabled: raw.enabled }
        : undefined;
    case "tool-list": {
      const edit = parseToolListEdit(raw.edit);
      return edit ? { kind: "tool-list", edit } : undefined;
    }
    case "model-pair":
      if (raw.verb === "clear") return { kind: "model-pair", verb: "clear" };
      if (raw.verb !== "set") return undefined;
      if (typeof raw.provider !== "string" || typeof raw.modelId !== "string") return undefined;
      if (raw.thinking !== undefined && typeof raw.thinking !== "string") return undefined;
      return {
        kind: "model-pair",
        verb: "set",
        provider: raw.provider,
        modelId: raw.modelId,
        ...(raw.thinking === undefined ? {} : { thinking: raw.thinking }),
      };
    case "decision-role":
      if (raw.verb === "clear") return { kind: "decision-role", verb: "clear" };
      if (raw.verb !== "set") return undefined;
      if (typeof raw.provider !== "string" || typeof raw.modelId !== "string") return undefined;
      return {
        kind: "decision-role",
        verb: "set",
        provider: raw.provider,
        modelId: raw.modelId,
      };
    default:
      return undefined;
  }
}

function invalidOutcome(key: string, message: string): SettingsWriteOutcomeInfo {
  return { ok: false, key, reason: "invalid", message, errors: [] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failureOutcome(key: string, error: unknown): SettingsWriteOutcomeInfo {
  return { ok: false, key, reason: "write-failed", message: errorMessage(error), errors: [] };
}

export class SettingsPanelMessages {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly controller: SettingsPanelController,
    private readonly models: ModelThinkingModelSource,
    private readonly host: SettingsPanelMessagesHost,
  ) {}

  /** Run `task` after every earlier operation has finished; a failure does not block the next. */
  private serial(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private post(origin: SurfaceId, event: ViewBoundMsg): void {
    this.host.postEvent({ to: "surface", surfaceId: origin }, event);
  }

  /** `settings_open`: show the panel with fresh rows and the model list. */
  open(origin: SurfaceId): Promise<void> {
    return this.serial(async () => {
      await this.pushState(origin, this.host.surfaceKind(origin), true);
      await this.pushModels(origin);
    });
  }

  /** `settings_write`: write one row, answer, then send the state read back from the files. */
  write(origin: SurfaceId, key: unknown, rawRequest: unknown): Promise<void> {
    return this.serial(async () => {
      const surface = this.host.surfaceKind(origin);
      const rowKey = typeof key === "string" ? key : "";
      const request = parseSettingsWriteRequest(rawRequest);
      let outcome: SettingsWriteOutcomeInfo;
      if (rowKey === "") {
        outcome = invalidOutcome(rowKey, "The settings key is missing.");
      } else if (!request) {
        outcome = invalidOutcome(rowKey, "The settings write request is not valid.");
      } else {
        outcome = await this.runWrite(rowKey, request, origin, surface);
      }
      this.post(origin, { kind: "settings_write_result", key: rowKey, outcome });
      await this.pushState(origin, surface);
    });
  }

  /**
   * `decision_server_check`: ask the decision server named `name` (models.json or `pi.decisionModels.servers`) what it
   * serves, and answer the asking surface. It does not wait in the queue: a server that does not
   * answer takes up to the check's own limit, and no write waits for that.
   */
  async checkDecisionServer(origin: SurfaceId, name: unknown): Promise<void> {
    const serverName = typeof name === "string" ? name : "";
    const result = await checkDecisionServerByName(this.controller.host, serverName);
    this.post(origin, { kind: "decision_server_check_result", name: serverName, result });
  }

  /**
   * `decision_server_move`: move the server of `pi.decisionModels.servers` named `name` to
   * models.json (the host asks the user first), tell the user the outcome, and send the asking
   * surface a fresh snapshot. A page never gets here: every page host refuses the kind.
   */
  async moveDecisionServer(origin: SurfaceId, name: unknown): Promise<void> {
    const surface = this.host.surfaceKind(origin);
    const serverName = typeof name === "string" ? name : "";
    const result = await moveDecisionServerToModelsJson(this.controller, surface, serverName);
    if (result.ok) {
      this.host.notify?.(
        result.warnings.length > 0 ? "warning" : "info",
        [result.message, ...result.warnings].join(" "),
      );
    } else if (result.message !== "Cancelled.") {
      this.host.notify?.("error", result.message);
    }
    await this.pushState(origin, surface);
  }

  /** `model_thinking_set` / `model_thinking_clear`. */
  writeModelThinking(
    origin: SurfaceId,
    verb: "set" | "clear",
    provider: unknown,
    modelId: unknown,
    level?: unknown,
  ): Promise<void> {
    return this.serial(async () => {
      const providerName = typeof provider === "string" ? provider : "";
      const modelName = typeof modelId === "string" ? modelId : "";
      let outcome: SettingsWriteOutcomeInfo;
      if (providerName === "" || modelName === "") {
        outcome = invalidOutcome(MODEL_MAP_KEY, "A provider and a model id are required.");
      } else if (verb === "set" && typeof level !== "string") {
        outcome = invalidOutcome(MODEL_MAP_KEY, "A thinking level is required.");
      } else {
        const request: SettingsWriteRequest = {
          kind: "model-map",
          verb,
          provider: providerName,
          modelId: modelName,
          ...(verb === "set" ? { level: level as string } : {}),
        };
        outcome = await this.runWrite(
          MODEL_MAP_KEY,
          request,
          origin,
          this.host.surfaceKind(origin),
        );
      }
      this.post(origin, {
        kind: "model_thinking_result",
        verb,
        provider: providerName,
        modelId: modelName,
        outcome,
      });
      await this.pushModels(origin);
    });
  }

  /**
   * `settings_open_vscode`: open the VS Code settings UI on a VS Code setting the panel shows
   * read-only to the surface that asked, when that surface is a face of VS Code. A page opens
   * nothing, and neither does a face for a row it edits, a key that is no row, or a key that is not
   * a string. Returns whether the setting was opened. The check is the one that decides whether the
   * state sent to that surface carries the button, so a request no button could send is refused.
   */
  openVscodeSetting(origin: SurfaceId, key: unknown): boolean {
    if (typeof key !== "string") return false;
    if (!this.controller.canOpenVscodeSetting(key, this.host.surfaceKind(origin))) return false;
    this.host.openVscodeSetting(key);
    return true;
  }

  private async runWrite(
    key: string,
    request: SettingsWriteRequest,
    origin: SurfaceId,
    surface: SettingsSurface,
  ): Promise<SettingsWriteOutcomeInfo> {
    try {
      await this.host.ensureSession();
      const outcome: SettingsWriteOutcome = await this.controller.write(key, request, {
        origin: this.host.originPort(origin),
        surface,
      });
      return outcome;
    } catch (error) {
      return failureOutcome(key, error);
    }
  }

  private async pushState(
    origin: SurfaceId,
    surface: SettingsSurface,
    open = false,
  ): Promise<void> {
    let snapshot: SettingsSnapshotInfo | null = null;
    let error: string | undefined;
    try {
      await this.host.ensureSession();
      snapshot = (await this.controller.snapshot(surface)) ?? null;
    } catch (caught) {
      error = errorMessage(caught);
    }
    this.post(origin, {
      kind: "settings_state",
      ...(open ? { open: true } : {}),
      snapshot,
      ...(error !== undefined ? { error } : {}),
    });
  }

  private async pushModels(origin: SurfaceId): Promise<void> {
    let list: ModelThinkingListInfo | null = null;
    let error: string | undefined;
    try {
      await this.host.ensureSession();
      list =
        (await listModelThinking(
          this.controller.host,
          this.models,
          this.host.originPort(origin),
        )) ?? null;
    } catch (caught) {
      error = errorMessage(caught);
    }
    this.post(origin, {
      kind: "model_thinking_state",
      list,
      ...(error !== undefined ? { error } : {}),
    });
  }
}
