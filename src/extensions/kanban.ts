// kanban.ts — Register /kanban slash command as a pi extension
//
// Opens the kanban Webview panel via a host command.

import { platform, type PlatformConfiguration } from "../core/platform.ts";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/**
 * Whether the board is offered: it is a taskflow board, so `pi.taskflow.enabled` must be on as
 * well as its own toggle. `config` is the `pi` section. Both the `/kanban` extension and the
 * `Pi: Open Kanban Board` command ask this.
 */
export function kanbanEnabled(config: Pick<PlatformConfiguration, "get">): boolean {
  return (
    (config.get<boolean>("taskflow.enabled") ?? false) &&
    (config.get<boolean>("taskflow.kanban.enabled") ?? false)
  );
}

export const KANBAN_DISABLED_MESSAGE =
  "The kanban board needs pi.taskflow.enabled and pi.taskflow.kanban.enabled turned on.";

export const kanbanExtension: ExtensionFactory = (pi) => {
  pi.registerCommand("kanban", {
    description: "Open the taskflow kanban board",
    handler: async () => {
      await platform().commands.execute("pi-studio.openKanban");
    },
  });
};
