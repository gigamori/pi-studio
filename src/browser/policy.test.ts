import { describe, expect, it } from "vitest";
import { classifyCommandLabel } from "../core/command-policy.ts";
import type { CmdEntry } from "../webview/protocol.ts";
import {
  browserExecCommandAllowed,
  browserMenuEntries,
  browserPickerAllowed,
  browserRefusalText,
  browserRouteAllowed,
  browserSubmitAllowed,
  browserUserBashAllowed,
  stampInboundMessage,
  viewerMessageAllowed,
  type BrowserHost,
} from "./policy.ts";

const HOSTS: BrowserHost[] = ["extension", "webHost"];

function builtInOnly(...names: string[]): (text: string) => string | undefined {
  return (text) => {
    const token = text.trim().replace(/^\//, "").split(" ")[0] ?? "";
    return names.includes(token) ? token : undefined;
  };
}

const noBuiltInOnly = builtInOnly();
const allBuiltInOnly = builtInOnly(
  "new",
  "compact",
  "model",
  "session",
  "copy",
  "resume",
  "reload",
  "help",
  "name",
  "thinking",
  "settings",
  "tools",
  "providers",
  "export",
  "fork",
);

describe("stampInboundMessage", () => {
  it("replaces the origin the page wrote with the id of its connection", () => {
    const msg = stampInboundMessage({ kind: "stats", origin: "a-vscode-face" }, "connection-face");

    expect(msg).toEqual({ kind: "stats", origin: "connection-face" });
  });

  it.each([
    ["no origin", { kind: "stats" }],
    ["an empty origin", { kind: "stats", origin: "" }],
    ["an origin that is not a string", { kind: "stats", origin: 7 }],
  ])("gives the connection's id to a message with %s", (_label, raw) => {
    expect(stampInboundMessage(raw, "connection-face")?.origin).toBe("connection-face");
  });

  it("keeps the rest of the message as it was", () => {
    const msg = stampInboundMessage({ kind: "submit", text: "hello" }, "connection-face");

    expect(msg).toEqual({ kind: "submit", text: "hello", origin: "connection-face" });
  });

  it.each([
    ["a string", "not an object"],
    ["null", null],
    ["a number", 3],
    ["an array", [{ kind: "stats" }]],
    ["an object without a kind", { text: "x" }],
    ["an object whose kind is not a string", { kind: 3 }],
  ])("drops %s", (_label, raw) => {
    expect(stampInboundMessage(raw, "connection-face")).toBeUndefined();
  });

  it("does not change the object the page sent", () => {
    const raw = { kind: "stats", origin: "a-vscode-face" };

    stampInboundMessage(raw, "connection-face");

    expect(raw.origin).toBe("a-vscode-face");
  });
});

describe("browserRefusalText", () => {
  it("names what was refused", () => {
    expect(browserRefusalText("submit")).toBe("Browser Access では未対応: submit");
  });
});

describe("browserRouteAllowed", () => {
  const SHARED = [
    "init",
    "exec_command",
    "submit",
    "edit_and_resend",
    "branch_switch",
    "submit_rich",
    "cancel",
    "steer",
    "follow_up",
    "set_thinking",
    "choose_model",
    "apply_model",
    "model_picker_closed",
    "new_session",
    "compact",
    "resume",
    "run_cmd",
    "stats",
    "copy_last",
    "copy_messages",
    "rename",
    "pick_item",
    "cmd_arg_complete",
    "overlay_focus",
    "surface_focus",
    "confirm_result",
    "input_result",
    "ask_user_result",
    "ext_overlay_key",
    "ext_overlay_paste",
    "ext_overlay_text",
    "ext_overlay_click",
    "ext_custom_dismiss",
    "ext_viewport_width",
    "markdown_columns",
    "file_query",
  ] as const;

  it.each(HOSTS)("lets a page of the %s host send each kind both hosts serve", (host) => {
    expect(SHARED.filter((kind) => !browserRouteAllowed(host, kind))).toEqual([]);
  });

  it.each(["open_external", "compose_draft"] as const)(
    "serves %s in the web host and not in the extension",
    (kind) => {
      expect(browserRouteAllowed("webHost", kind)).toBe(true);
      expect(browserRouteAllowed("extension", kind)).toBe(false);
    },
  );

  it("serves reload in both hosts", () => {
    for (const host of HOSTS) expect(browserRouteAllowed(host, "reload")).toBe(true);
  });

  it.each([
    "debug",
    "trust_workspace",
    "share_session",
    "show_changelog",
    "checkpoint_create",
    "settings_open",
    "settings_write",
    "model_thinking_set",
    "model_thinking_clear",
    "decision_server_check",
    "tools_open",
    "apply_tool_changes",
    "enable_user_defined_tools",
    "fork",
    "fork_from",
    "tree_open",
    "tree_navigate",
    "tree_navigate_with_summary",
    "tree_abort_summary",
    "tree_label_edit",
    "tree_show_summary",
    "tree_closed",
    "project_create",
    "set_system_prompt",
    "tree_summarize_branch",
    "tree_detail",
    "open_file",
    "checkpoint_show_diff",
    "browser_close_tab",
    "open_waiting_session",
  ] as const)("serves %s in the extension and not in the web host", (kind) => {
    expect(browserRouteAllowed("extension", kind)).toBe(true);
    expect(browserRouteAllowed("webHost", kind)).toBe(false);
  });

  it.each(["auth_status", "auth_login", "remove_key", "oauth_stop"] as const)(
    "serves the provider-login route %s in the extension alone",
    (kind) => {
      expect(browserRouteAllowed("extension", kind)).toBe(true);
      expect(browserRouteAllowed("webHost", kind)).toBe(false);
      expect(browserRouteAllowed("restricted", kind)).toBe(false);
    },
  );

  it.each([
    "tab_switch",
    "tab_close",
    "tab_rename",
    "import_session",
    "export_html",
    "checkpoint_open_menu",
    "settings_open_vscode",
    "open_in_browser",
    "copy_browser_list_url",
    "open_in_editor",
    "pick_file",
    "session_dashboard",
    "providers_open",
    "apply_provider_changes",
    "providers_open_config",
    "models_dev_open",
    "models_dev_select",
    "models_dev_models_open",
    "models_dev_models_select",
    "models_dev_confirm",
    "models_dev_release",
    "decision_server_move",
    "close_session",
  ] as const)("refuses %s in both hosts", (kind) => {
    for (const host of HOSTS) expect(browserRouteAllowed(host, kind)).toBe(false);
  });
});

describe("browserExecCommandAllowed", () => {
  it.each(["/name", "/name Release notes", "/thinking", "/thinking high", "/subagent", "/@scout"])(
    "runs %j for a page",
    (label) => {
      for (const host of HOSTS) {
        expect(browserExecCommandAllowed(host, classifyCommandLabel(label), allBuiltInOnly)).toBe(
          true,
        );
      }
    },
  );

  it.each(["/new", "/compact", "/model", "/session", "/copy", "/resume", "/help"])(
    "runs the built-in %s for a page in both hosts",
    (label) => {
      for (const host of HOSTS) {
        expect(browserExecCommandAllowed(host, classifyCommandLabel(label), noBuiltInOnly)).toBe(
          true,
        );
      }
    },
  );

  it.each(["/model claude", "/models claude"])("runs %j, the model search", (label) => {
    for (const host of HOSTS) {
      expect(browserExecCommandAllowed(host, classifyCommandLabel(label), noBuiltInOnly)).toBe(
        true,
      );
    }
  });

  it("reloads in both hosts, the session the page shows", () => {
    for (const host of HOSTS) {
      expect(browserExecCommandAllowed(host, classifyCommandLabel("/reload"), noBuiltInOnly)).toBe(
        true,
      );
    }
  });

  it.each([
    "/debug",
    "/trust",
    "/fork",
    "/tree",
    "/checkpoint",
    "/checkpoint before refactor",
    "/share",
    "/changelog",
  ])("runs %j in the extension and not in the web host", (label) => {
    const command = classifyCommandLabel(label);

    expect(browserExecCommandAllowed("extension", command, noBuiltInOnly)).toBe(true);
    expect(browserExecCommandAllowed("webHost", command, noBuiltInOnly)).toBe(false);
  });

  it.each([
    "/bash ls",
    "/bash! git status",
    "/bash",
    "/export /path/to/out.html",
    "/import /path/to/session.jsonl",
    "/hotkeys",
    "role-pick",
    "/sessions",
  ])("refuses %j in both hosts", (label) => {
    for (const host of HOSTS) {
      expect(browserExecCommandAllowed(host, classifyCommandLabel(label), noBuiltInOnly)).toBe(
        false,
      );
    }
  });

  it.each(["/auth", "/login", "/logout", "/login anthropic"])(
    "runs the provider login %j in the extension alone, as a label and as a typed line",
    (label) => {
      const command = classifyCommandLabel(label);
      const loginBuiltIns = builtInOnly("auth", "login", "logout");

      expect(browserExecCommandAllowed("extension", command, loginBuiltIns)).toBe(true);
      expect(browserExecCommandAllowed("webHost", command, loginBuiltIns)).toBe(false);
      expect(browserExecCommandAllowed("restricted", command, loginBuiltIns)).toBe(false);
      expect(browserSubmitAllowed("extension", label, loginBuiltIns)).toBe(true);
      expect(browserSubmitAllowed("webHost", label, loginBuiltIns)).toBe(false);
      expect(browserSubmitAllowed("restricted", label, loginBuiltIns)).toBe(false);
    },
  );

  it.each(["/settings", "/tools"])(
    "runs %j in the extension and not in the web host when it reaches the default branch",
    (label) => {
      const command = classifyCommandLabel(label);

      expect(browserExecCommandAllowed("extension", command, allBuiltInOnly)).toBe(true);
      expect(browserExecCommandAllowed("webHost", command, allBuiltInOnly)).toBe(false);
    },
  );

  it.each(["/providers"])(
    "refuses %j, a built-in only pi-studio runs, when it reaches the default branch",
    (label) => {
      for (const host of HOSTS) {
        expect(browserExecCommandAllowed(host, classifyCommandLabel(label), allBuiltInOnly)).toBe(
          false,
        );
      }
    },
  );

  it("runs a command that is not a built-in of pi-studio", () => {
    for (const host of HOSTS) {
      expect(browserExecCommandAllowed(host, classifyCommandLabel("/review"), allBuiltInOnly)).toBe(
        true,
      );
    }
  });
});

describe("browserSubmitAllowed", () => {
  const ideographicSpace = String.fromCharCode(0x3000);

  it.each([
    "! ls",
    "!! ls",
    "!\tls",
    `!${ideographicSpace}ls`,
    " ! ls",
    "\t!! ls",
    `${ideographicSpace}! ls`,
    "  \n! ls",
  ])("refuses the shell line %j", (text) => {
    for (const host of HOSTS) {
      expect(browserSubmitAllowed(host, text, noBuiltInOnly)).toBe(false);
    }
  });

  it.each(["!ls", "![alt](https://example.com/a.png)", "!", "hello", "say ! now"])(
    "lets the line %j through, which is not a shell line",
    (text) => {
      for (const host of HOSTS) {
        expect(browserSubmitAllowed(host, text, noBuiltInOnly)).toBe(true);
      }
    },
  );

  it.each(["/new", "/new  ", "/resume", "/resume\t"])("lets %j through", (text) => {
    for (const host of HOSTS) {
      expect(browserSubmitAllowed(host, text, allBuiltInOnly)).toBe(true);
    }
  });

  it.each(["/fork", "/fork  "])(
    "lets %j through in the extension and not in the web host",
    (text) => {
      expect(browserSubmitAllowed("extension", text, noBuiltInOnly)).toBe(true);
      expect(browserSubmitAllowed("webHost", text, noBuiltInOnly)).toBe(false);
    },
  );

  it.each(["/settings", "/tools"])(
    "lets %j through in the extension and not in the web host",
    (text) => {
      expect(browserSubmitAllowed("extension", text, allBuiltInOnly)).toBe(true);
      expect(browserSubmitAllowed("webHost", text, allBuiltInOnly)).toBe(false);
    },
  );

  it.each(["/providers", "/export"])("refuses the built-in only pi-studio runs: %j", (text) => {
    for (const host of HOSTS) {
      expect(browserSubmitAllowed(host, text, allBuiltInOnly)).toBe(false);
    }
  });

  it.each(["/compact", "/model", "/session", "/copy", "/help", "/name x", "/thinking high"])(
    "lets the built-in %j through",
    (text) => {
      for (const host of HOSTS) {
        expect(browserSubmitAllowed(host, text, allBuiltInOnly)).toBe(true);
      }
    },
  );

  it("lets /reload through in both hosts", () => {
    for (const host of HOSTS) {
      expect(browserSubmitAllowed(host, "/reload", allBuiltInOnly)).toBe(true);
    }
  });

  it("passes the text it was given to the token reader", () => {
    const seen: string[] = [];

    browserSubmitAllowed("extension", "/review the diff", (text) => {
      seen.push(text);
      return undefined;
    });

    expect(seen).toEqual(["/review the diff"]);
  });
});

describe("browserUserBashAllowed", () => {
  it("is never", () => {
    expect(browserUserBashAllowed()).toBe(false);
  });
});

describe("browserPickerAllowed", () => {
  const offered = new Set(["/path/to/a.jsonl"]);

  it("never takes an answer to the tree picker", () => {
    expect(browserPickerAllowed("tree", "entry-1", new Set(["entry-1"]))).toBe(false);
  });

  it("takes a resume answer that is a row the picker was opened with", () => {
    expect(browserPickerAllowed("resume", "/path/to/a.jsonl", offered)).toBe(true);
  });

  it("refuses a resume answer that is not a row of the picker, which would be opened as a path", () => {
    expect(browserPickerAllowed("resume", "/path/to/other.jsonl", offered)).toBe(false);
  });

  it("refuses a resume answer when no picker was opened for the session", () => {
    expect(browserPickerAllowed("resume", "/path/to/a.jsonl", undefined)).toBe(false);
  });

  it("takes the cancel of the resume picker, which opens nothing", () => {
    expect(browserPickerAllowed("resume", "__cancel__", offered)).toBe(true);
    expect(browserPickerAllowed("resume", "__cancel__", undefined)).toBe(true);
  });

  it("takes an answer to any other picker", () => {
    expect(browserPickerAllowed("thinking-4", "high", undefined)).toBe(true);
    expect(browserPickerAllowed("copy-turn-2", "0", offered)).toBe(true);
  });
});

describe("browserMenuEntries", () => {
  const BUILT_INS = [
    "/new",
    "/compact",
    "/model",
    "/thinking",
    "/export",
    "/share",
    "/changelog",
    "/session",
    "/copy",
    "/fork",
    "/import",
    "/bash",
    "/bash!",
    "/resume",
    "/name",
    "/reload",
    "/debug",
    "/tree",
    "/trust",
    "/auth",
    "/tools",
    "/providers",
    "/settings",
    "/help",
    "/hotkeys",
    "/sessions",
    "/login",
    "/logout",
    "/checkpoint",
  ];
  const entries: CmdEntry[] = [
    ...BUILT_INS.map((label) => ({ label, description: label, category: "built-in" as const })),
    { label: "/handoff", description: "Hand off", category: "built-in", isExtension: true },
    { label: "/skill:lint", description: "Lint", category: "skill" },
    { label: "/release-notes", description: "Notes", category: "prompt" },
    { label: "/@scout", description: "Scout", category: "agent" },
  ];
  const labels = (list: CmdEntry[]) => list.map((entry) => entry.label);

  it("lists a page of the extension the built-ins it runs, and every other command", () => {
    expect(labels(browserMenuEntries("extension", entries))).toEqual([
      "/new",
      "/compact",
      "/model",
      "/thinking",
      "/share",
      "/changelog",
      "/session",
      "/copy",
      "/fork",
      "/resume",
      "/name",
      "/reload",
      "/debug",
      "/tree",
      "/trust",
      "/auth",
      "/tools",
      "/settings",
      "/help",
      "/login",
      "/logout",
      "/checkpoint",
      "/handoff",
      "/skill:lint",
      "/release-notes",
      "/@scout",
    ]);
  });

  it("lists a page of the web host the shared built-ins and /reload", () => {
    expect(labels(browserMenuEntries("webHost", entries))).toEqual([
      "/new",
      "/compact",
      "/model",
      "/thinking",
      "/session",
      "/copy",
      "/resume",
      "/name",
      "/reload",
      "/help",
      "/handoff",
      "/skill:lint",
      "/release-notes",
      "/@scout",
    ]);
  });

  it("does not change the list it was given", () => {
    const before = labels(entries);

    browserMenuEntries("extension", entries);

    expect(labels(entries)).toEqual(before);
  });
});

describe("a Restricted access host", () => {
  it("refuses the administrator's route that the web host serves", () => {
    expect(browserRouteAllowed("webHost", "reload")).toBe(true);
    expect(browserRouteAllowed("restricted", "reload")).toBe(false);
  });

  it("serves the shared kinds and the web host's page-side kinds", () => {
    for (const kind of [
      "init",
      "submit",
      "cancel",
      "resume",
      "new_session",
      "open_external",
      "compose_draft",
    ] as const) {
      expect(browserRouteAllowed("restricted", kind), kind).toBe(true);
    }
  });

  it("refuses what only the extension serves", () => {
    for (const kind of [
      "settings_write",
      "trust_workspace",
      "tools_open",
      "debug",
      "open_file",
    ] as const) {
      expect(browserRouteAllowed("restricted", kind), kind).toBe(false);
    }
  });

  it("serves the fork routes, which the web host does not", () => {
    for (const kind of ["fork", "fork_from"] as const) {
      expect(browserRouteAllowed("restricted", kind), kind).toBe(true);
      expect(browserRouteAllowed("webHost", kind), kind).toBe(false);
      expect(browserRouteAllowed("extension", kind), kind).toBe(true);
    }
  });

  it("refuses /reload by its label, as a typed line, and in the menu", () => {
    expect(
      browserExecCommandAllowed("restricted", classifyCommandLabel("/reload"), noBuiltInOnly),
    ).toBe(false);
    expect(
      browserExecCommandAllowed("webHost", classifyCommandLabel("/reload"), noBuiltInOnly),
    ).toBe(true);
    expect(browserSubmitAllowed("restricted", "/reload", allBuiltInOnly)).toBe(false);
    expect(browserSubmitAllowed("restricted", "/new", allBuiltInOnly)).toBe(true);
    const menu = browserMenuEntries("restricted", [
      { label: "/reload", description: "", category: "built-in" },
      { label: "/new", description: "", category: "built-in" },
      { label: "/skill:lint", description: "", category: "skill" },
    ]).map((entry) => entry.label);
    expect(menu).toEqual(["/new", "/skill:lint"]);
  });

  it("runs a typed /fork, by its label, as a typed line, and in the menu, where the web host does not", () => {
    expect(
      browserExecCommandAllowed("restricted", classifyCommandLabel("/fork"), noBuiltInOnly),
    ).toBe(true);
    expect(browserSubmitAllowed("restricted", "/fork", allBuiltInOnly)).toBe(true);
    expect(browserSubmitAllowed("restricted", "/fork  ", allBuiltInOnly)).toBe(true);
    expect(
      browserMenuEntries("restricted", [
        { label: "/fork", description: "", category: "built-in" },
      ]).map((entry) => entry.label),
    ).toEqual(["/fork"]);
    expect(browserExecCommandAllowed("webHost", classifyCommandLabel("/fork"), noBuiltInOnly)).toBe(
      false,
    );
    expect(browserSubmitAllowed("webHost", "/fork", allBuiltInOnly)).toBe(false);
  });
});

describe("viewerMessageAllowed", () => {
  it("lets a viewer send what acts on its own connection", () => {
    for (const kind of [
      "init",
      "stats",
      "copy_last",
      "resume",
      "new_session",
      "file_query",
      "fork",
      "fork_from",
    ] as const) {
      expect(viewerMessageAllowed(kind, {})).toBe(true);
    }
  });

  it("keeps what changes or answers the session for the writer", () => {
    for (const kind of [
      "submit",
      "cancel",
      "compact",
      "rename",
      "apply_model",
      "ask_user_result",
      "confirm_result",
      "ext_overlay_key",
      "reload",
    ] as const) {
      expect(viewerMessageAllowed(kind, {})).toBe(false);
    }
  });

  it("reads exec_command, submit and pick_item by what they carry", () => {
    expect(viewerMessageAllowed("exec_command", { label: "/resume" })).toBe(true);
    expect(viewerMessageAllowed("exec_command", { label: "/hotkeys" })).toBe(true);
    expect(viewerMessageAllowed("exec_command", { label: "/compact" })).toBe(false);
    expect(viewerMessageAllowed("exec_command", { label: "/model gpt" })).toBe(false);
    expect(viewerMessageAllowed("exec_command", {})).toBe(false);
    expect(viewerMessageAllowed("submit", { text: " /new " })).toBe(true);
    expect(viewerMessageAllowed("submit", { text: "/new now" })).toBe(false);
    expect(viewerMessageAllowed("submit", { text: "/fork" })).toBe(true);
    expect(viewerMessageAllowed("exec_command", { label: "/fork" })).toBe(true);
    expect(viewerMessageAllowed("pick_item", { pickerId: "resume" })).toBe(true);
    expect(viewerMessageAllowed("pick_item", { pickerId: "fork" })).toBe(true);
    expect(viewerMessageAllowed("pick_item", { pickerId: "select-1" })).toBe(false);
  });
});
