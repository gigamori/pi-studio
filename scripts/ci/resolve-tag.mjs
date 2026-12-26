#!/usr/bin/env node
// Resolve a release tag of the form `pi-studio@<version>` to a version of this extension.
//
// Reads the tag from argv[2] (falls back to $GITHUB_REF_NAME) and fails unless the `version` of
// the package.json in the current directory equals the tag version. With $GITHUB_OUTPUT set,
// writes `version` there.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "";
const match = /^pi-studio@(\d+\.\d+\.\d+)$/.exec(tag);
if (!match) {
  console.error(`tag "${tag}" does not match pi-studio@<major>.<minor>.<patch>`);
  process.exit(1);
}
const version = match[1];

const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
if (pkg.name !== "pi-studio") {
  console.error(`package.json in ${process.cwd()} is "${pkg.name}", not "pi-studio"`);
  process.exit(1);
}
if (pkg.version !== version) {
  console.error(`tag version ${version} differs from package.json version ${pkg.version}`);
  process.exit(1);
}

console.log(`tag ${tag} -> pi-studio@${version}`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
}
