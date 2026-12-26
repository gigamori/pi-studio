import { describe, expect, it, vi } from "vitest";
import "./vscode-platform.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const vscodeState = vi.hoisted(() => ({ gate: true }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => vscodeState.gate }),
  },
}));

const { getAgentDir, ProjectTrustStore } = await import("@earendil-works/pi-coding-agent");
const {
  driveLetterSpellings,
  getProjectTrust,
  getStoredProjectTrust,
  hasGatedProjectResources,
  pickEntry,
  setProjectTrust,
} = await import("./project-trust.ts");

describe("hasGatedProjectResources — .pi/agents/ (C9)", () => {
  function makeTempWorkspace(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "pi-trust-agents-"));
  }

  it("returns false for a workspace with no project-scope resources at all", () => {
    const cwd = makeTempWorkspace();
    try {
      expect(hasGatedProjectResources(cwd)).toBe(false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("returns true when `.pi/agents/` exists and no other gated resource is present", () => {
    const cwd = makeTempWorkspace();
    try {
      fs.mkdirSync(path.join(cwd, ".pi", "agents"), { recursive: true });
      expect(hasGatedProjectResources(cwd)).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("returns true when `.pi/rules/` exists and no other gated resource is present", () => {
    const cwd = makeTempWorkspace();
    try {
      fs.mkdirSync(path.join(cwd, ".pi", "rules"), { recursive: true });
      expect(hasGatedProjectResources(cwd)).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("returns false when only `.claude/rules/` exists (it is not gated)", () => {
    const cwd = makeTempWorkspace();
    try {
      fs.mkdirSync(path.join(cwd, ".claude", "rules"), { recursive: true });
      expect(hasGatedProjectResources(cwd)).toBe(false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("still returns true via the pre-existing tools.yaml check (non-regression)", () => {
    const cwd = makeTempWorkspace();
    try {
      fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
      fs.writeFileSync(path.join(cwd, ".pi", "tools.yaml"), "tools: []\n");
      expect(hasGatedProjectResources(cwd)).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("driveLetterSpellings", () => {
  it("adds the flipped drive-letter spelling on win32", () => {
    expect(driveLetterSpellings("C:\\Users\\a\\proj", "win32")).toEqual([
      "C:\\Users\\a\\proj",
      "c:\\Users\\a\\proj",
    ]);
    expect(driveLetterSpellings("d:/work/Proj", "win32")).toEqual(["d:/work/Proj", "D:/work/Proj"]);
  });

  it("keeps a single spelling for UNC paths, POSIX paths and other platforms", () => {
    expect(driveLetterSpellings("\\\\server\\share\\proj", "win32")).toEqual([
      "\\\\server\\share\\proj",
    ]);
    expect(driveLetterSpellings("/home/a/proj", "win32")).toEqual(["/home/a/proj"]);
    expect(driveLetterSpellings("/home/a/proj", "linux")).toEqual(["/home/a/proj"]);
    expect(driveLetterSpellings("C:\\Users\\a", "linux")).toEqual(["C:\\Users\\a"]);
  });
});

describe("pickEntry", () => {
  it("picks the deeper entry whatever its decision", () => {
    const parent = { path: "C:\\ws", decision: false };
    const child = { path: "c:\\ws\\proj", decision: true };
    expect(pickEntry([parent, child])).toBe(child);
    expect(pickEntry([child, parent])).toBe(child);
  });

  it("picks the untrust when both entries are at the same depth", () => {
    const trusted = { path: "C:\\ws\\proj", decision: true };
    const untrusted = { path: "c:\\ws\\proj", decision: false };
    expect(pickEntry([trusted, untrusted])).toBe(untrusted);
    expect(pickEntry([untrusted, trusted])).toBe(untrusted);
  });

  it("ignores missing entries", () => {
    const root = { path: "C:\\", decision: true };
    expect(pickEntry([null, root])).toBe(root);
    expect(pickEntry([null, null])).toBe(null);
  });

  it("does not count a trailing separator as extra depth", () => {
    const withSeparator = { path: "c:\\ws\\", decision: true };
    const without = { path: "C:\\ws", decision: false };
    expect(pickEntry([withSeparator, without])).toBe(without);
    expect(pickEntry([without, withSeparator])).toBe(without);
  });
});

interface TrustFixture {
  agentDir: string;
  store: InstanceType<typeof ProjectTrustStore>;
  upperParent: string;
  lowerParent: string;
  upperChild: string;
  lowerChild: string;
  readTrustFile: () => Record<string, boolean>;
  writeTrustFile: (entries: Array<[string, boolean]>) => void;
}

function withDriveLetter(first: string, p: string): string {
  return first + p.slice(1);
}

function withTrustFixture(run: (f: TrustFixture) => void): void {
  const saved = process.env.PI_CODING_AGENT_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-trust-drive-"));
  const agentDir = path.join(root, "agent");
  const parent = path.join(root, "ws");
  const child = path.join(parent, "proj");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(child, { recursive: true });
  vscodeState.gate = true;
  try {
    process.env.PI_CODING_AGENT_DIR = agentDir;
    expect(getAgentDir()).toBe(agentDir);
    expect(getAgentDir().startsWith(root)).toBe(true);
    const upper = parent[0]!.toUpperCase();
    const lower = parent[0]!.toLowerCase();
    const trustPath = path.join(agentDir, "trust.json");
    run({
      agentDir,
      store: new ProjectTrustStore(agentDir),
      upperParent: withDriveLetter(upper, parent),
      lowerParent: withDriveLetter(lower, parent),
      upperChild: withDriveLetter(upper, child),
      lowerChild: withDriveLetter(lower, child),
      readTrustFile: () =>
        fs.existsSync(trustPath) ? JSON.parse(fs.readFileSync(trustPath, "utf-8")) : {},
      writeTrustFile: (entries) =>
        fs.writeFileSync(trustPath, JSON.stringify(Object.fromEntries(entries), null, 2), "utf-8"),
    });
  } finally {
    vscodeState.gate = true;
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe.runIf(process.platform === "win32")("project trust across drive-letter case", () => {
  it("finds a trust saved with an uppercase drive letter from a lowercase cwd", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, true);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
      expect(getStoredProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("finds a trust saved with a lowercase drive letter from an uppercase cwd", () => {
    withTrustFixture((f) => {
      f.store.set(f.lowerChild, true);
      expect(getProjectTrust(f.upperChild)).toBe(true);
      expect(getStoredProjectTrust(f.upperChild)).toBe(true);
    });
  });

  it.each(["trust", "untrust"])(
    "treats the folder as untrusted when its two spellings disagree, from either spelling, %s first in the file",
    (first) => {
      withTrustFixture((f) => {
        const entries: Array<[string, boolean]> = [
          [f.upperChild, true],
          [f.lowerChild, false],
        ];
        f.writeTrustFile(first === "trust" ? entries : entries.reverse());
        expect(Object.values(f.readTrustFile())[0]).toBe(first === "trust");
        expect(getProjectTrust(f.upperChild)).toBe(false);
        expect(getProjectTrust(f.lowerChild)).toBe(false);
        expect(getStoredProjectTrust(f.upperChild)).toBe(false);
        expect(getStoredProjectTrust(f.lowerChild)).toBe(false);
      });
    },
  );

  it("reads a trust file that starts with a byte order mark", () => {
    withTrustFixture((f) => {
      fs.writeFileSync(
        path.join(f.agentDir, "trust.json"),
        `\uFEFF${JSON.stringify({ [f.upperChild]: true })}`,
        "utf-8",
      );
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("lets a child untrust saved under the other spelling beat a trusted parent", () => {
    withTrustFixture((f) => {
      f.store.setMany([
        { path: f.upperParent, decision: true },
        { path: f.lowerChild, decision: false },
      ]);
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(getStoredProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it("inherits a parent trust saved under the other spelling", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperParent, true);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("lets a deeper same-spelling entry win over a parent under the other spelling", () => {
    withTrustFixture((f) => {
      f.store.setMany([
        { path: f.upperParent, decision: false },
        { path: f.lowerChild, decision: true },
      ]);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
      expect(getProjectTrust(f.upperChild)).toBe(true);
    });
  });

  it("trusting removes an untrust of the same folder saved under the other spelling", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, false);
      setProjectTrust(f.lowerChild, true);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: true });
    });
  });

  it("untrusting removes a trust of the same folder saved under the other spelling", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, true);
      setProjectTrust(f.lowerChild, false);
      expect(getProjectTrust(f.lowerChild)).toBe(false);
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: false });
    });
  });

  it("replaces the same decision saved under the other spelling with the cwd spelling", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, false);
      setProjectTrust(f.lowerChild, false);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: false });
    });
  });

  it("leaves an ancestor entry under the other spelling untouched", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperParent, false);
      setProjectTrust(f.lowerChild, true);
      expect(f.readTrustFile()).toEqual({ [f.upperParent]: false, [f.lowerChild]: true });
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("replaces a trust saved under the other spelling with the cwd spelling when trusting", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, true);
      setProjectTrust(f.lowerChild, true);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: true });
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("leaves no disagreeing spelling behind when trusting a folder whose spellings disagree", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([
        [f.upperChild, true],
        [f.lowerChild, false],
      ]);
      setProjectTrust(f.upperChild, true);
      expect(f.readTrustFile()).toEqual({ [f.upperChild]: true });
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("writes only the cwd spelling when no other entry exists", () => {
    withTrustFixture((f) => {
      setProjectTrust(f.lowerChild, true);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: true });
    });
  });

  it("writes only the cwd spelling when untrusting with no other entry", () => {
    withTrustFixture((f) => {
      setProjectTrust(f.lowerChild, false);
      expect(f.readTrustFile()).toEqual({ [f.lowerChild]: false });
      expect(getProjectTrust(f.lowerChild)).toBe(false);
    });
  });

  it("is trusted after the CLI trusts the parent folder from the same spelling", () => {
    withTrustFixture((f) => {
      setProjectTrust(f.lowerChild, false);
      f.store.setMany([
        { path: f.lowerParent, decision: true },
        { path: f.lowerChild, decision: null },
      ]);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("is trusted after the CLI trusts the parent folder from the other spelling", () => {
    withTrustFixture((f) => {
      setProjectTrust(f.lowerChild, false);
      f.store.setMany([
        { path: f.upperParent, decision: true },
        { path: f.upperChild, decision: null },
      ]);
      expect(f.readTrustFile()).toEqual({ [f.upperParent]: true });
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("keeps an untrust saved under the other spelling with the gate off", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, false);
      vscodeState.gate = false;
      expect(getProjectTrust(f.lowerChild)).toBe(false);
    });
  });

  it.each(["trust", "untrust"])(
    "treats disagreeing spellings as untrusted with the gate off, from either spelling, %s first in the file",
    (first) => {
      withTrustFixture((f) => {
        const entries: Array<[string, boolean]> = [
          [f.upperChild, true],
          [f.lowerChild, false],
        ];
        f.writeTrustFile(first === "trust" ? entries : entries.reverse());
        expect(Object.values(f.readTrustFile())[0]).toBe(first === "trust");
        vscodeState.gate = false;
        expect(getProjectTrust(f.upperChild)).toBe(false);
        expect(getProjectTrust(f.lowerChild)).toBe(false);
      });
    },
  );

  it("fails closed when the trust file cannot be read", () => {
    withTrustFixture((f) => {
      fs.writeFileSync(path.join(f.agentDir, "trust.json"), "{not json", "utf-8");
      expect(getProjectTrust(f.lowerChild)).toBe(false);
      expect(getStoredProjectTrust(f.lowerChild)).toBe(null);
    });
  });
});

describe.runIf(process.platform === "win32")("project trust across folder-name case", () => {
  function childInOtherCase(f: TrustFixture): string {
    return path.join(path.dirname(f.upperChild), "PROJ");
  }

  function parentInOtherCase(f: TrustFixture): string {
    return path.join(path.dirname(f.upperParent), "WS");
  }

  it("does not apply a trust saved for the folder name in another case", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([[childInOtherCase(f), true]]);
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(getStoredProjectTrust(f.upperChild)).toBe(null);
    });
  });

  it("does not let a trust saved for the folder name in another case beat an untrusted parent, with the gate off", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([
        [f.upperParent, false],
        [childInOtherCase(f), true],
      ]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(getStoredProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it("keeps an untrust saved for the folder name in another case with the gate off", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([[childInOtherCase(f), false]]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(getProjectTrust(f.lowerChild)).toBe(false);
      expect(getStoredProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it.each(["trust", "untrust"])(
    "lets an untrust saved for the folder name in another case beat a trust of the same folder, %s first in the file",
    (first) => {
      withTrustFixture((f) => {
        const entries: Array<[string, boolean]> = [
          [f.upperChild, true],
          [childInOtherCase(f), false],
        ];
        f.writeTrustFile(first === "trust" ? entries : entries.reverse());
        expect(Object.values(f.readTrustFile())[0]).toBe(first === "trust");
        vscodeState.gate = false;
        expect(getProjectTrust(f.upperChild)).toBe(false);
        expect(getProjectTrust(f.lowerChild)).toBe(false);
        expect(getStoredProjectTrust(f.upperChild)).toBe(false);
      });
    },
  );

  it("keeps an untrust saved for the parent folder name in another case with the gate off", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([[parentInOtherCase(f), false]]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
      expect(getStoredProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it("lets a deeper trust beat an untrust saved for the parent folder name in another case", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([
        [parentInOtherCase(f), false],
        [f.upperChild, true],
      ]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(true);
      expect(getProjectTrust(f.lowerChild)).toBe(true);
    });
  });

  it("keeps an untrust saved with forward slashes and a trailing separator with the gate off", () => {
    withTrustFixture((f) => {
      f.writeTrustFile([[`${f.upperChild.replaceAll("\\", "/")}/`, false]]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.lowerChild)).toBe(false);
      expect(getStoredProjectTrust(f.lowerChild)).toBe(false);
    });
  });
});

describe.runIf(process.platform === "win32")(
  "project trust with the agent dir in the Git Bash form",
  () => {
    it("reads and writes the trust file the store uses", () => {
      withTrustFixture((f) => {
        expect(f.agentDir).toMatch(/^[A-Za-z]:\\/);
        const gitBashForm = `/${f.agentDir[0]!.toLowerCase()}/${f.agentDir.slice(3).replaceAll("\\", "/")}`;
        process.env.PI_CODING_AGENT_DIR = gitBashForm;
        expect(getAgentDir()).toBe(f.agentDir);
        new ProjectTrustStore(gitBashForm).set(f.upperChild, true);
        expect(f.readTrustFile()).toEqual({ [f.upperChild]: true });
        expect(getProjectTrust(f.lowerChild)).toBe(true);
        expect(getStoredProjectTrust(f.lowerChild)).toBe(true);
        setProjectTrust(f.lowerChild, false);
        expect(f.readTrustFile()).toEqual({ [f.lowerChild]: false });
        expect(getProjectTrust(f.upperChild)).toBe(false);
      });
    });
  },
);

describe("getProjectTrust with the gate off", () => {
  it("keeps a saved untrust of the folder", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, false);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it("keeps a saved untrust inherited from a parent folder", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperParent, false);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
    });
  });

  it("lets a deeper saved trust win over an untrusted parent", () => {
    withTrustFixture((f) => {
      f.store.setMany([
        { path: f.upperParent, decision: false },
        { path: f.upperChild, decision: true },
      ]);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(true);
    });
  });

  it("is trusted when the folder has a saved trust", () => {
    withTrustFixture((f) => {
      f.store.set(f.upperChild, true);
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(true);
    });
  });

  it("is trusted when nothing is saved", () => {
    withTrustFixture((f) => {
      vscodeState.gate = false;
      expect(f.readTrustFile()).toEqual({});
      expect(getProjectTrust(f.upperChild)).toBe(true);
    });
  });

  it("fails closed when the trust file cannot be read", () => {
    withTrustFixture((f) => {
      fs.writeFileSync(path.join(f.agentDir, "trust.json"), "{not json", "utf-8");
      vscodeState.gate = false;
      expect(getProjectTrust(f.upperChild)).toBe(false);
    });
  });
});

describe("getProjectTrust with the gate on", () => {
  it("is untrusted when nothing is saved", () => {
    withTrustFixture((f) => {
      expect(f.readTrustFile()).toEqual({});
      expect(getProjectTrust(f.upperChild)).toBe(false);
    });
  });
});
