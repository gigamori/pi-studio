import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeGroup {
  viewColumn: number;
  tabs: string[];
}

const editor = vi.hoisted(() => ({
  groups: [] as FakeGroup[],
  active: 0,
  newGroupActivates: true,
  changesAvailable: true,
  changesThrows: false,
  executeCommand: vi.fn(),
  getCommands: vi.fn(),
  showQuickPick: vi.fn(),
  close: vi.fn(),
}));

function activeGroup(): FakeGroup {
  return editor.groups[editor.active]!;
}

function groupRightOfActive(): FakeGroup | undefined {
  const column = activeGroup().viewColumn;
  return editor.groups.find((g) => g.viewColumn > column);
}

function addGroupRight(): FakeGroup {
  const group = { viewColumn: Math.max(...editor.groups.map((g) => g.viewColumn)) + 1, tabs: [] };
  editor.groups.push(group);
  return group;
}

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showQuickPick: editor.showQuickPick,
    tabGroups: {
      get all() {
        return editor.groups;
      },
      get activeTabGroup() {
        return activeGroup();
      },
      close: editor.close,
    },
  },
  Uri: { from: (parts: object) => parts, file: (fsPath: string) => ({ fsPath }) },
  ViewColumn: { Active: -1, Beside: -2 },
  commands: { executeCommand: editor.executeCommand, getCommands: editor.getCommands },
}));

await import("./vscode-platform.ts");
const { diffEditorOptions, openMultiFileDiff, openSingleFileDiff } =
  await import("./checkpoint-diff.ts");

const entry = (name: string): any => ({
  path: name,
  status: "M",
  leftUri: { id: `left-${name}` },
  rightUri: { id: `right-${name}` },
});
const entriesOf = (count: number) => Array.from({ length: count }, (_, i) => entry(`f${i}.txt`));

const ids = () => editor.executeCommand.mock.calls.map(([id]) => id as string);
const diffCalls = () => editor.executeCommand.mock.calls.filter(([id]) => id === "vscode.diff");
const GROUP_COMMANDS = ["workbench.action.newGroupRight", "workbench.action.focusRightGroup"];

beforeEach(() => {
  editor.groups = [{ viewColumn: 1, tabs: ["chat"] }];
  editor.active = 0;
  editor.newGroupActivates = true;
  editor.changesAvailable = true;
  editor.changesThrows = false;
  editor.executeCommand.mockReset();
  editor.getCommands.mockReset();
  editor.showQuickPick.mockReset();
  editor.close.mockReset();
  editor.getCommands.mockImplementation(async () =>
    editor.changesAvailable ? ["vscode.changes"] : [],
  );
  editor.close.mockImplementation(async (group: FakeGroup) => {
    const index = editor.groups.indexOf(group);
    if (index < 0) return false;
    editor.groups.splice(index, 1);
    editor.active = Math.min(editor.active, editor.groups.length - 1);
    return true;
  });
  editor.executeCommand.mockImplementation(async (id: string, ...args: any[]) => {
    if (id === "workbench.action.newGroupRight") {
      addGroupRight();
      if (editor.newGroupActivates) editor.active = editor.groups.length - 1;
    } else if (id === "workbench.action.focusRightGroup") {
      const right = groupRightOfActive();
      if (right) editor.active = editor.groups.indexOf(right);
    } else if (id === "vscode.changes") {
      if (editor.changesThrows) throw new Error("no multi diff");
      activeGroup().tabs.push(`changes: ${args[0]}`);
    } else if (id === "vscode.diff") {
      const options = args[3] as { viewColumn?: number } | undefined;
      const target =
        options?.viewColumn === -2 ? (groupRightOfActive() ?? addGroupRight()) : activeGroup();
      target.tabs.push(`diff: ${args[2]}`);
    }
    return undefined;
  });
});

describe("the options of a diff editor", () => {
  it("are none where the placement is unchanged", () => {
    expect(diffEditorOptions("unchanged")).toBeUndefined();
    expect(diffEditorOptions("unchanged", { preview: false })).toEqual({ preview: false });
  });

  it("open beside the chat and keep the focus where the placement is beside-chat", () => {
    expect(diffEditorOptions("beside-chat")).toEqual({ viewColumn: -2, preserveFocus: true });
  });

  it("open in the active group and keep the focus where the placement is active", () => {
    expect(diffEditorOptions("active", { preview: false })).toEqual({
      preview: false,
      viewColumn: -1,
      preserveFocus: true,
    });
  });
});

describe("the diff of one file", () => {
  it("is opened with no fourth argument where the placement is unchanged", async () => {
    await openSingleFileDiff(entry("a.txt"), "T");

    expect(diffCalls()).toHaveLength(1);
    expect(diffCalls()[0]).toHaveLength(4);
  });

  it("is opened beside the chat, keeping the focus, where a chat editor tab is active", async () => {
    await openSingleFileDiff(entry("a.txt"), "T", "beside-chat");

    expect(diffCalls()[0]![4]).toEqual({ viewColumn: -2, preserveFocus: true });
    expect(editor.groups.map((g) => g.tabs)).toEqual([["chat"], ["diff: T"]]);
  });

  it("is opened in the active group, keeping the focus, where the chat is not an editor tab", async () => {
    await openSingleFileDiff(entry("a.txt"), "T", "active");

    expect(diffCalls()[0]![4]).toEqual({ viewColumn: -1, preserveFocus: true });
  });

  it("makes no group by itself", async () => {
    await openSingleFileDiff(entry("a.txt"), "T", "active");

    expect(ids().filter((id) => GROUP_COMMANDS.includes(id))).toEqual([]);
  });
});

describe("the diff of several files beside the chat", () => {
  it("makes the group to the right, makes it the active one, and then opens the multi-file diff in it", async () => {
    await openMultiFileDiff(entriesOf(2), "T", "beside-chat");

    expect(ids()).toEqual([
      "workbench.action.newGroupRight",
      "workbench.action.focusRightGroup",
      "vscode.changes",
    ]);
    expect(editor.groups.map((g) => g.tabs)).toEqual([["chat"], ["changes: T"]]);
    expect(editor.active).toBe(1);
  });

  it("makes the group the active one where the group that was made was not activated", async () => {
    editor.newGroupActivates = false;

    await openMultiFileDiff(entriesOf(2), "T", "beside-chat");

    expect(editor.groups.map((g) => g.tabs)).toEqual([["chat"], ["changes: T"]]);
    expect(editor.active).toBe(1);
  });

  it("uses the group to the right where there is one, and makes none", async () => {
    editor.groups.push({ viewColumn: 2, tabs: ["earlier"] });

    await openMultiFileDiff(entriesOf(2), "T", "beside-chat");

    expect(ids()).toEqual(["workbench.action.focusRightGroup", "vscode.changes"]);
    expect(editor.groups.map((g) => g.tabs)).toEqual([["chat"], ["earlier", "changes: T"]]);
  });

  it("adds no group when it is asked for again from the chat", async () => {
    await openMultiFileDiff(entriesOf(2), "T", "beside-chat");
    editor.active = 0;
    await openMultiFileDiff(entriesOf(2), "T2", "beside-chat");

    expect(editor.groups).toHaveLength(2);
    expect(ids().filter((id) => id === "workbench.action.newGroupRight")).toHaveLength(1);
    expect(ids().filter((id) => id === "vscode.changes")).toHaveLength(2);
  });

  it("makes the group only after it has found that the multi-file diff is available", async () => {
    editor.changesAvailable = false;

    await openMultiFileDiff(entriesOf(2), "T", "beside-chat");

    expect(ids().filter((id) => id === "workbench.action.newGroupRight")).toEqual([]);
    expect(diffCalls()).toHaveLength(2);
    for (const call of diffCalls()) {
      expect(call[4]).toEqual({ viewColumn: -2, preview: false, preserveFocus: true });
    }
  });

  it("opens each file in the group it made, as separate tabs, where the multi-file diff fails", async () => {
    editor.changesThrows = true;

    await openMultiFileDiff(entriesOf(3), "T", "beside-chat");

    expect(diffCalls()).toHaveLength(3);
    for (const call of diffCalls()) {
      expect(call[4]).toEqual({ viewColumn: -1, preview: false, preserveFocus: true });
    }
    expect(editor.groups).toHaveLength(2);
    expect(editor.groups[1]!.tabs).toHaveLength(3);
    expect(editor.close).not.toHaveBeenCalled();
  });

  it("closes the group it made where the file picker is dismissed", async () => {
    editor.changesThrows = true;
    editor.showQuickPick.mockResolvedValue(undefined);

    await openMultiFileDiff(entriesOf(9), "T", "beside-chat");

    expect(editor.close).toHaveBeenCalledTimes(1);
    expect(editor.groups.map((g) => g.tabs)).toEqual([["chat"]]);
  });

  it("keeps the group it made, and opens the picked file in it, where a file is picked", async () => {
    editor.changesThrows = true;
    const files = entriesOf(9);
    editor.showQuickPick.mockImplementation(async (items: any[]) => items[2]);

    await openMultiFileDiff(files, "T", "beside-chat");

    expect(diffCalls()).toHaveLength(1);
    expect(diffCalls()[0]![4]).toEqual({ viewColumn: -1, preserveFocus: true });
    expect(editor.close).not.toHaveBeenCalled();
    expect(editor.groups[1]!.tabs).toHaveLength(1);
  });

  it("does not close a group that was there before", async () => {
    editor.groups.push({ viewColumn: 2, tabs: [] });
    editor.changesThrows = true;
    editor.showQuickPick.mockResolvedValue(undefined);

    await openMultiFileDiff(entriesOf(9), "T", "beside-chat");

    expect(editor.close).not.toHaveBeenCalled();
    expect(editor.groups).toHaveLength(2);
  });
});

describe("the diff of several files elsewhere", () => {
  it.each(["unchanged", "active"] as const)(
    "prepares no group and passes no position where the placement is %s",
    async (placement) => {
      await openMultiFileDiff(entriesOf(2), "T", placement);

      expect(ids()).toEqual(["vscode.changes"]);
      expect(editor.groups).toHaveLength(1);
    },
  );

  it("opens each file with no fourth argument but the tab setting where the placement is unchanged and the multi-file diff fails", async () => {
    editor.changesThrows = true;

    await openMultiFileDiff(entriesOf(2), "T", "unchanged");

    for (const call of diffCalls()) expect(call[4]).toEqual({ preview: false });
  });

  it("opens each file in the active group, keeping the focus, where the placement is active and the multi-file diff fails", async () => {
    editor.changesThrows = true;

    await openMultiFileDiff(entriesOf(2), "T", "active");

    for (const call of diffCalls()) {
      expect(call[4]).toEqual({ viewColumn: -1, preview: false, preserveFocus: true });
    }
    expect(editor.close).not.toHaveBeenCalled();
  });
});
