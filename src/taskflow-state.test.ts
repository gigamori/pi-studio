import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { findStateRoot, readStateProject } from "./taskflow-state.ts";

let made: string[];

beforeEach(() => {
  made = [];
});

afterEach(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taskflow-state-"));
  made.push(dir);
  return dir;
}

function withStateDir(dir: string): string {
  const state = path.join(dir, "_projects", "_state");
  fs.mkdirSync(state, { recursive: true });
  return state;
}

describe("findStateRoot", () => {
  it("finds the directory it starts in when that holds _projects/_state", () => {
    const dir = fixture();
    withStateDir(dir);

    expect(findStateRoot(dir)).toBe(path.resolve(dir));
  });

  it("finds the nearest ancestor, and does not go on to a farther one", () => {
    const outer = fixture();
    withStateDir(outer);
    const inner = path.join(outer, "pkg");
    withStateDir(inner);

    expect(findStateRoot(path.join(inner, "src", "deep"))).toBe(path.resolve(inner));
    expect(findStateRoot(path.join(outer, "other", "deep"))).toBe(path.resolve(outer));
  });

  it("finds nothing when no ancestor holds it, and finds the root once one does", () => {
    const parsedRoot = path.parse(os.tmpdir()).root;
    const orphan = path.join(parsedRoot, `no-state-${process.pid}-${Date.now()}`, "work");
    expect(fs.existsSync(path.join(parsedRoot, "_projects", "_state"))).toBe(false);

    expect(findStateRoot(orphan)).toBeUndefined();

    const dir = fixture();
    withStateDir(dir);
    expect(findStateRoot(path.join(dir, "work"))).toBe(path.resolve(dir));
  });
});

describe("readStateProject", () => {
  function stateFile(root: string, sessionId: string, text: string): void {
    fs.writeFileSync(path.join(withStateDir(root), `${sessionId}.json`), text);
  }

  it("reads the project of the session's state file", () => {
    const root = fixture();
    stateFile(root, "s-1", JSON.stringify({ project: "docs-site", other: 1 }));

    expect(readStateProject(root, "s-1")).toBe("docs-site");
  });

  it.each([
    ["is missing", undefined],
    ["is not JSON", "not json"],
    ["is a JSON array", "[]"],
    ["is a JSON string", '"docs-site"'],
    ["has no project", "{}"],
    ["has a project that is not a string", '{"project": 3}'],
    ["has a null project", '{"project": null}'],
    ["has an empty project", '{"project": ""}'],
  ])("reads no project when the file %s", (_name, text) => {
    const root = fixture();
    stateFile(root, "s-ok", '{"project": "control"}');
    if (text !== undefined) stateFile(root, "s-1", text);

    expect(readStateProject(root, "s-ok")).toBe("control");
    expect(readStateProject(root, "s-1")).toBeUndefined();
  });
});
