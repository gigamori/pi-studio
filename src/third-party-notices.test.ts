import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import config, { THIRD_PARTY_NOTICES_BUNDLES } from "../rolldown.config.ts";

type Notices = { text: string; packages: string[]; withoutLicenseFile: string[] };
type RepositoryLicenseFiles = Map<string, string>;
type PackagedLicenseFiles = Map<string, string[]>;

const {
  packageRootOf,
  packageRootsOfModules,
  describePackage,
  renderNotices,
  thirdPartyNoticesCollector,
  findNoticesGaps,
  copiedPackageRoots,
  REPOSITORY_LICENSE_FILES,
  PACKAGED_LICENSE_FILES,
} = createRequire(import.meta.url)("../scripts/third-party-notices.cjs") as {
  packageRootOf(file: string): string | undefined;
  packageRootsOfModules(ids: string[]): Set<string>;
  describePackage(
    root: string,
    repositoryLicenseFiles?: RepositoryLicenseFiles,
    packagedLicenseFiles?: PackagedLicenseFiles,
  ): {
    name: string;
    version: string;
    license: string;
    repository: string;
    files: { name: string; text: string }[];
  };
  renderNotices(
    roots: Iterable<string>,
    selfRoot?: string,
    repositoryLicenseFiles?: RepositoryLicenseFiles,
    packagedLicenseFiles?: PackagedLicenseFiles,
  ): Notices;
  thirdPartyNoticesCollector(options: {
    bundles: string[];
    outFile: string;
    required: string[];
    extraRoots?: () => string[];
    repositoryLicenseFiles?: RepositoryLicenseFiles;
    packagedLicenseFiles?: PackagedLicenseFiles;
  }): { report(bundle: string, moduleIds: string[]): Notices | undefined };
  findNoticesGaps(
    text: string,
    repositoryLicenseFiles?: RepositoryLicenseFiles,
    packagedLicenseFiles?: PackagedLicenseFiles,
    packageRootOfName?: (name: string) => string | undefined,
  ): string[];
  copiedPackageRoots(): string[];
  REPOSITORY_LICENSE_FILES: RepositoryLicenseFiles;
  PACKAGED_LICENSE_FILES: PackagedLicenseFiles;
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function workDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "third-party-notices-")));
  roots.push(root);
  return root;
}

function writeFile(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function fixturePackage(
  root: string,
  dir: string,
  pkg: Record<string, unknown>,
  files: Record<string, string> = {},
): string {
  const pkgDir = join(root, dir);
  writeFile(join(pkgDir, "package.json"), JSON.stringify(pkg));
  for (const [name, text] of Object.entries(files)) {
    writeFile(join(pkgDir, name), text);
  }
  return pkgDir;
}

describe("packageRootOf", () => {
  it("skips a nested package.json that has no name and version", () => {
    const root = workDir();
    const pkgDir = fixturePackage(root, "node_modules/dep", { name: "dep", version: "1.0.0" });
    writeFile(join(pkgDir, "dist", "esm", "package.json"), '{"type":"module"}');
    const file = writeFile(join(pkgDir, "dist", "esm", "index.js"), "");

    expect(packageRootOf(file)).toBe(pkgDir);
  });

  it("returns undefined when no ancestor names a package", () => {
    const root = workDir();
    expect(packageRootOf(writeFile(join(root, "loose.js"), ""))).toBeUndefined();
  });
});

describe("packageRootsOfModules", () => {
  it("maps module files to their packages and skips virtual ids and query suffixes", () => {
    const root = workDir();
    const a = fixturePackage(root, "node_modules/a", { name: "a", version: "1.0.0" });
    const b = fixturePackage(root, "node_modules/b", { name: "b", version: "2.0.0" });
    const ids = [
      writeFile(join(a, "index.js"), ""),
      writeFile(join(a, "lib", "x.js"), ""),
      `${writeFile(join(b, "index.js"), "")}?commonjs-entry`,
      "\0rolldown/runtime.js",
      "virtual:entry",
    ];

    expect([...packageRootsOfModules(ids)].sort()).toEqual([a, b].sort());
  });
});

describe("describePackage", () => {
  it("collects the license and notice files and reads each license field shape", () => {
    const root = workDir();
    const plain = fixturePackage(
      root,
      "plain",
      {
        name: "plain",
        version: "1.0.0",
        license: "MIT",
        repository: "git+https://example.test/plain.git",
      },
      { LICENSE: "MIT text\r\n", "NOTICE.md": "notice text", "README.md": "not a license" },
    );
    const legacy = fixturePackage(root, "legacy", {
      name: "legacy",
      version: "1.0.0",
      licenses: [{ type: "MIT" }, { type: "Apache-2.0" }],
      repository: { url: "https://example.test/legacy" },
    });

    expect({ plain: describePackage(plain), legacy: describePackage(legacy) }).toEqual({
      plain: {
        name: "plain",
        version: "1.0.0",
        license: "MIT",
        repository: "https://example.test/plain.git",
        files: [
          { name: "LICENSE", text: "MIT text" },
          { name: "NOTICE.md", text: "notice text" },
        ],
      },
      legacy: {
        name: "legacy",
        version: "1.0.0",
        license: "MIT OR Apache-2.0",
        repository: "https://example.test/legacy",
        files: [],
      },
    });
  });
});

describe("renderNotices", () => {
  it("lists each package once, sorted, without the extension itself or any local path", () => {
    const root = workDir();
    const self = fixturePackage(root, "self", { name: "pi-studio", version: "0.1.0" });
    const zed = fixturePackage(
      root,
      "copy1/zed",
      { name: "zed", version: "1.0.0", license: "MIT" },
      {
        LICENSE: "zed license",
      },
    );
    const zedAgain = fixturePackage(
      root,
      "copy2/zed",
      { name: "zed", version: "1.0.0", license: "MIT" },
      {
        LICENSE: "zed license",
      },
    );
    const alpha = fixturePackage(root, "alpha", {
      name: "@scope/alpha",
      version: "2.0.0",
      license: "ISC",
    });

    const notices = renderNotices([zed, self, alpha, zedAgain], self);

    expect({
      packages: notices.packages,
      withoutLicenseFile: notices.withoutLicenseFile,
      carriesLicense: notices.text.includes("zed license"),
      marksMissing: notices.text.includes("@scope/alpha@2.0.0\nLicense: ISC\n\n(no license file)"),
      carriesSelf: notices.text.includes("pi-studio@"),
      carriesLocalPath:
        notices.text.toLowerCase().includes(root.toLowerCase().replaceAll("\\", "/")) ||
        notices.text.toLowerCase().includes(root.toLowerCase()),
    }).toEqual({
      packages: ["@scope/alpha@2.0.0", "zed@1.0.0"],
      withoutLicenseFile: ["@scope/alpha@2.0.0"],
      carriesLicense: true,
      marksMissing: true,
      carriesSelf: false,
      carriesLocalPath: false,
    });
  });

  it("carries the repository license file the table names for a package that ships none", () => {
    const root = workDir();
    const self = fixturePackage(root, "self", { name: "pi-studio", version: "0.1.0" });
    const repoLicense = writeFile(join(root, "mono", "LICENSE"), "mono license\r\n");
    const mapped = fixturePackage(root, "mono/packages/core", {
      name: "@mono/core",
      version: "1.0.0",
      license: "MIT",
    });
    const unmapped = fixturePackage(root, "loose", {
      name: "loose",
      version: "1.0.0",
      license: "MIT",
    });

    const notices = renderNotices([mapped, unmapped], self, new Map([["@mono/core", repoLicense]]));

    expect({
      withoutLicenseFile: notices.withoutLicenseFile,
      mappedEntry: notices.text.includes(
        "@mono/core@1.0.0\nLicense: MIT\n\n--- LICENSE (repository root) ---\n\nmono license\n",
      ),
      unmappedEntry: notices.text.includes("loose@1.0.0\nLicense: MIT\n\n(no license file)"),
      carriesLocalPath: notices.text.toLowerCase().includes(root.toLowerCase()),
    }).toEqual({
      withoutLicenseFile: ["loose@1.0.0"],
      mappedEntry: true,
      unmappedEntry: true,
      carriesLocalPath: false,
    });
  });

  it("fails when the repository license file the table names does not exist", () => {
    const root = workDir();
    const mapped = fixturePackage(root, "mono/packages/core", {
      name: "@mono/core",
      version: "1.0.0",
      license: "MIT",
    });

    expect(() =>
      renderNotices([mapped], root, new Map([["@mono/core", join(root, "mono", "LICENSE")]])),
    ).toThrow("@mono/core: repository license file not found");
  });

  it("carries the license files the table names inside a package, before the repository license", () => {
    const root = workDir();
    const repoLicense = writeFile(join(root, "mono", "LICENSE"), "mono license\n");
    const mapped = fixturePackage(
      root,
      "inject/mcp",
      { name: "@mono/mcp", version: "1.0.0", license: "MIT" },
      { "LICENSES/sdk.txt": "sdk license\r\n", "LICENSES/other.txt": "not in the table" },
    );

    const notices = renderNotices(
      [mapped],
      root,
      new Map([["@mono/mcp", repoLicense]]),
      new Map([["@mono/mcp", ["LICENSES/sdk.txt"]]]),
    );

    expect({
      entry: notices.text.includes(
        "@mono/mcp@1.0.0\nLicense: MIT\n\n--- LICENSES/sdk.txt ---\n\nsdk license\n\n--- LICENSE (repository root) ---\n\nmono license\n",
      ),
      unnamedFile: notices.text.includes("not in the table"),
      withoutLicenseFile: notices.withoutLicenseFile,
      carriesLocalPath: notices.text.toLowerCase().includes(root.toLowerCase()),
    }).toEqual({
      entry: true,
      unnamedFile: false,
      withoutLicenseFile: [],
      carriesLocalPath: false,
    });
  });

  it("fails when a license file the table names inside a package does not exist", () => {
    const root = workDir();
    const mapped = fixturePackage(root, "inject/mcp", {
      name: "@mono/mcp",
      version: "1.0.0",
      license: "MIT",
    });

    expect(() =>
      renderNotices([mapped], root, new Map(), new Map([["@mono/mcp", ["LICENSES/sdk.txt"]]])),
    ).toThrow("@mono/mcp: license file LICENSES/sdk.txt not found or empty");
  });
});

describe("REPOSITORY_LICENSE_FILES", () => {
  it("maps the eight pi monorepo packages to the copy of the pi LICENSE kept in scripts/pi-license", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const piLicense = resolve(repoRoot, "scripts", "pi-license", "LICENSE");

    expect({
      names: [...REPOSITORY_LICENSE_FILES.keys()].sort(),
      files: [...new Set(REPOSITORY_LICENSE_FILES.values())],
      exists: existsSync(piLicense),
      empty: existsSync(piLicense) && readFileSync(piLicense, "utf8").trim() === "",
    }).toEqual({
      names: [
        "@earendil-works/pi-agent-core",
        "@earendil-works/pi-ai",
        "@earendil-works/pi-codemode",
        "@earendil-works/pi-coding-agent",
        "@earendil-works/pi-mcp",
        "@earendil-works/pi-schema",
        "@earendil-works/pi-telemetry",
        "@earendil-works/pi-tui",
      ],
      files: [piLicense],
      exists: true,
      empty: false,
    });
  });
});

describe("PACKAGED_LICENSE_FILES", () => {
  it("maps pi-mcp to every file in the THIRD_PARTY_NOTICES directory its installed copy ships", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const mcpRoot = realpathSync(join(repoRoot, "node_modules", "@earendil-works", "pi-mcp"));
    const files = PACKAGED_LICENSE_FILES.get("@earendil-works/pi-mcp") ?? [];

    expect({
      names: [...PACKAGED_LICENSE_FILES.keys()],
      files: [...files].sort(),
      shipped: readdirSync(join(mcpRoot, "THIRD_PARTY_NOTICES"))
        .sort()
        .map((name) => `THIRD_PARTY_NOTICES/${name}`),
      empty: files.filter(
        (file) =>
          !existsSync(join(mcpRoot, file)) ||
          readFileSync(join(mcpRoot, file), "utf8").trim() === "",
      ),
    }).toEqual({
      names: ["@earendil-works/pi-mcp"],
      files: ["THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt"],
      shipped: ["THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt"],
      empty: [],
    });
  });
});

describe("findNoticesGaps", () => {
  it("names each mapped package whose entry is missing or lacks the repository license text", () => {
    const root = workDir();
    const repoLicense = writeFile(join(root, "mono", "LICENSE"), "mono license\n");
    const table = new Map([
      ["@mono/core", repoLicense],
      ["@mono/absent", repoLicense],
    ]);
    const core = fixturePackage(root, "mono/packages/core", {
      name: "@mono/core",
      version: "1.0.0",
      license: "MIT",
    });

    expect({
      withText: findNoticesGaps(renderNotices([core], root, table).text, table, new Map()),
      withoutText: findNoticesGaps(renderNotices([core], root, new Map()).text, table, new Map()),
    }).toEqual({
      withText: ["@mono/absent: no entry in the notices"],
      withoutText: [
        "@mono/core: the repository license text is missing",
        "@mono/absent: no entry in the notices",
      ],
    });
  });

  it("names each package whose entry lacks a license file the table names inside the package", () => {
    const root = workDir();
    const mcp = fixturePackage(
      root,
      "inject/mcp",
      { name: "@mono/mcp", version: "1.0.0", license: "MIT" },
      { "LICENSES/sdk.txt": "sdk license\n" },
    );
    const table = new Map([
      ["@mono/mcp", ["LICENSES/sdk.txt"]],
      ["@mono/absent", ["LICENSES/sdk.txt"]],
    ]);
    const rootOf = (name: string) => (name === "@mono/mcp" ? mcp : undefined);

    expect({
      withText: findNoticesGaps(
        renderNotices([mcp], root, new Map(), table).text,
        new Map(),
        table,
        rootOf,
      ),
      withoutText: findNoticesGaps(
        renderNotices([mcp], root, new Map(), new Map()).text,
        new Map(),
        table,
        rootOf,
      ),
    }).toEqual({
      withText: ["@mono/absent: no entry in the notices"],
      withoutText: [
        "@mono/mcp: the LICENSES/sdk.txt text is missing",
        "@mono/absent: no entry in the notices",
      ],
    });
  });
});

describe("thirdPartyNoticesCollector", () => {
  function setup(required: string[]) {
    const root = workDir();
    const a = fixturePackage(root, "node_modules/a", {
      name: "a",
      version: "1.0.0",
      license: "MIT",
    });
    const b = fixturePackage(root, "node_modules/b", {
      name: "b",
      version: "1.0.0",
      license: "MIT",
    });
    const copied = fixturePackage(root, "node_modules/copied", {
      name: "copied",
      version: "1.0.0",
    });
    const outFile = join(root, "dist", "THIRD-PARTY-NOTICES.txt");
    const collector = thirdPartyNoticesCollector({
      bundles: ["host", "view"],
      outFile,
      required,
      extraRoots: () => [copied],
    });
    return {
      outFile,
      collector,
      aId: writeFile(join(a, "index.js"), ""),
      bId: writeFile(join(b, "index.js"), ""),
    };
  }

  it("writes the notices only once every bundle has reported, with the copied packages", () => {
    const { outFile, collector, aId, bId } = setup(["a", "b", "copied"]);

    expect(collector.report("host", [aId])).toBeUndefined();
    expect(existsSync(outFile)).toBe(false);

    const notices = collector.report("view", [bId]);

    expect(notices?.packages).toEqual(["a@1.0.0", "b@1.0.0", "copied@1.0.0"]);
    expect(readFileSync(outFile, "utf8")).toBe(notices?.text);
  });

  it("rewrites the notices from the latest report of a bundle", () => {
    const { collector, aId, bId } = setup([]);
    collector.report("host", [aId]);
    collector.report("view", [bId]);

    expect(
      collector.report("host", [])?.packages,
      "a rebuild in watch mode replaces that bundle's modules",
    ).toEqual(["b@1.0.0", "copied@1.0.0"]);
  });

  it("fails the build when a required package is missing", () => {
    const { outFile, collector, aId } = setup(["a", "b"]);
    collector.report("host", [aId]);

    expect(() => collector.report("view", [])).toThrow(
      "expected packages missing from the notices: b",
    );
    expect(existsSync(outFile)).toBe(false);
  });

  it("rejects a bundle it was not told about", () => {
    const { collector } = setup([]);
    expect(() => collector.report("other", [])).toThrow("unknown bundle other");
  });
});

describe("the packages the build copies", () => {
  const SDK = "@anthropic-ai/claude-agent-sdk";
  const nameOf = (root: string) =>
    (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string }).name;

  it("list the runtime packages the package ships and not the Claude Agent SDK", () => {
    const names = copiedPackageRoots().map(nameOf);
    expect(names).toEqual(expect.arrayContaining(["quickjs-wasi", "@sinclair/typebox", "typebox"]));
    expect(names).not.toContain(SDK);
  });

  it("render notices that carry no text of the SDK", () => {
    const { packages, text } = renderNotices(copiedPackageRoots());
    expect(packages.filter((entry) => entry.startsWith(`${SDK}@`))).toEqual([]);
    expect(text).not.toContain("Use is subject to the Legal Agreements outlined here");
  });
});

describe("third-party notices in the build config", () => {
  it("gives every bundle of the build the notices plugin under its own name", () => {
    const entries = [config].flat();
    const names = entries.map(
      (entry) =>
        ([entry.plugins] as unknown[])
          .flat(4)
          .filter(
            (plugin) =>
              typeof plugin === "object" &&
              plugin !== null &&
              (plugin as { name?: unknown }).name === "third-party-notices",
          ).length,
    );

    expect(
      { entries: entries.length, pluginsPerEntry: names },
      "the notices file is written only after every listed bundle reports, so a bundle without the plugin leaves the package without notices",
    ).toEqual({
      entries: THIRD_PARTY_NOTICES_BUNDLES.length,
      pluginsPerEntry: THIRD_PARTY_NOTICES_BUNDLES.map(() => 1),
    });
  });
});
