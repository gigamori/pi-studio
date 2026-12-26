import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { compileAccessRoot, type AccessRuleFile } from "./access-rules.ts";
import {
  prepareSharedTaskflowView,
  readSharedTaskflowFile,
  sharedTaskflowReadPolicy,
} from "./shared-taskflow-view.ts";
import { isPathWithin } from "./worktree-binding-core.ts";

const FILES = ["index.md", "rules.md", "progress.md"] as const;

describe("shared taskflow read view", () => {
  let root: string;
  let ws: string;
  let project: string;
  let dataDir: string;
  const policy = (rules: AccessRuleFile["rules"]) => {
    const compiled = compileAccessRoot(ws, { version: 1, rules });
    if (!compiled.ok) throw new Error(compiled.reason);
    return sharedTaskflowReadPolicy(dataDir, join(root, "agent"), [compiled.root], (file) =>
      isPathWithin(file, ws),
    );
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-view-")));
    ws = join(root, "workspace");
    project = join(ws, "_projects", "example");
    dataDir = join(root, "host");
    mkdirSync(project, { recursive: true });
    mkdirSync(join(ws, "_projects", "_state"));
    mkdirSync(dataDir);
    for (const file of FILES) writeFileSync(join(project, file), `${file} — テスト`);
    return () => rmSync(root, { recursive: true, force: true });
  });

  it.each(FILES)(
    "omits denied %s even when the directory and sibling files are readable",
    (denied) => {
      const readPolicy = policy([
        { path: ".", access: "read" },
        { path: `_projects/example/${denied}`, access: "none" },
      ]);
      const view = prepareSharedTaskflowView(project, true, dataDir, readPolicy);
      try {
        expect(isPathWithin(view.cwd, dataDir)).toBe(true);
        expect(readSharedTaskflowFile(join(project, denied), readPolicy)).toBeUndefined();
        for (const file of FILES) {
          const projected = join(view.cwd, "_projects", "example", file);
          if (file === denied) expect(existsSync(projected)).toBe(false);
          else expect(readFileSync(projected, "utf8")).toBe(`${file} — テスト`);
          expect(readFileSync(join(project, file), "utf8")).toBe(`${file} — テスト`);
        }
      } finally {
        view.dispose();
      }
      expect(existsSync(view.cwd)).toBe(false);
    },
  );

  it("keeps the notes rows and anchors only for authorized, project-relative files", () => {
    const notes = join(project, "project-notes");
    mkdirSync(join(notes, "specs"), { recursive: true });
    writeFileSync(
      join(notes, "index.md"),
      [
        "| File | Description | Tags | Updated |",
        "| specs/allowed.md | allowed row | x | x |",
        "| specs/denied.md | denied row | x | x |",
        "| ../rules.md | non-note row | x | x |",
      ].join("\n"),
    );
    for (const file of ["allowed.md", "denied.md"])
      writeFileSync(join(notes, "specs", file), "---\nanchors: [source.ts]\n---\n");
    const view = prepareSharedTaskflowView(
      ws,
      true,
      dataDir,
      policy([
        { path: ".", access: "read" },
        { path: "_projects/example/project-notes/specs/denied.md", access: "none" },
      ]),
    );
    try {
      const dest = join(view.cwd, "_projects", "example", "project-notes");
      const index = readFileSync(join(dest, "index.md"), "utf8");
      expect(index).toContain("allowed row");
      expect(index).not.toContain("denied row");
      expect(index).not.toContain("non-note row");
      expect(readFileSync(join(dest, "specs", "allowed.md"), "utf8")).toContain("source.ts");
      expect(existsSync(join(dest, "specs", "denied.md"))).toBe(false);
    } finally {
      view.dispose();
    }
  });

  it("gives non-context hooks no project files", () => {
    const view = prepareSharedTaskflowView(
      ws,
      false,
      dataDir,
      policy([{ path: ".", access: "read" }]),
    );
    try {
      expect(existsSync(join(view.cwd, "_projects", "_state"))).toBe(true);
      expect(existsSync(join(view.cwd, "_projects", "example"))).toBe(false);
    } finally {
      view.dispose();
    }
  });
});
