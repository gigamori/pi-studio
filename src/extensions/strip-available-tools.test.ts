import { afterEach, describe, expect, it, vi } from "vitest";

const TOOLS_SECTION = `<tools>
- read: Read file contents
- bash: Execute bash commands
- edit: Make precise file edits
- write: Create or overwrite files

Additional tools may be available.
</tools>`;

const PREAMBLE =
  "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

const REST = `<rules>
- Use bash for file operations like ls, rg, find
- Be concise in your responses
- Show file paths clearly when working with files
</rules>

<docs>
Pi documentation (read only when the user asks about the harness itself, its SDK, extensions, themes, skills, or TUI):
- Main documentation: /docs/README.md
- Before implementing harness changes, read the relevant docs and examples in full, following related cross-references.
</docs>

<cwd>
C:/work/proj
</cwd>`;

async function beforeAgentStart() {
  vi.resetModules();
  const { stripAvailableToolsExtension } = await import("./strip-available-tools.ts");
  let handler: any;
  stripAvailableToolsExtension({
    on: (evt: string, h: any) => {
      if (evt === "before_agent_start") handler = h;
    },
  } as any);
  return handler as (event: {
    messageType: "user" | "custom";
    systemPrompt: string;
  }) => { systemPrompt: string } | undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("stripAvailableToolsExtension — default prompt of pi 1.5", () => {
  it("removes the <tools> section and leaves the other sections joined by one blank line", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = await beforeAgentStart();
    expect(
      handler({ messageType: "user", systemPrompt: `${PREAMBLE}\n\n${TOOLS_SECTION}\n\n${REST}` }),
    ).toEqual({
      systemPrompt: `${PREAMBLE}\n\n${REST}`,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("removes the <tools> section in a run started by a custom message too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = await beforeAgentStart();
    expect(
      handler({
        messageType: "custom",
        systemPrompt: `${PREAMBLE}\n\n${TOOLS_SECTION}\n\n${REST}`,
      }),
    ).toEqual({
      systemPrompt: `${PREAMBLE}\n\n${REST}`,
    });
  });

  it("warns once and leaves the prompt alone when no <tools> section is present", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = await beforeAgentStart();
    const systemPrompt = `${PREAMBLE}\n\n${REST}`;
    expect(handler({ messageType: "user", systemPrompt })).toBeUndefined();
    expect(handler({ messageType: "user", systemPrompt })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns and leaves the prompt alone when the <tools> section ends with the pi 1.1 wording", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = await beforeAgentStart();
    const oldTools = TOOLS_SECTION.replace(
      "Additional tools may be available.",
      "In addition to the tools above, you may have access to other custom tools depending on the project.",
    );
    const systemPrompt = `${PREAMBLE}\n\n${oldTools}\n\n${REST}`;
    expect(handler({ messageType: "user", systemPrompt })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
