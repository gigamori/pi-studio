/**
 * Imports one entry file of the Claude Agent SDK package and reports every module resolution that
 * starts inside the package: what it names, and whether it lands inside the package. A resolution
 * that lands outside, or that fails, is a package the SDK expects its host to provide (a peer
 * dependency), and so a package the fetched copy would need next to it.
 *
 * Usage: node scripts/sdk-import-probe.mjs <sdk dir> [<zod dir> [<entry file>]]
 *
 * An empty `<zod dir>` names none.
 *
 * `<sdk dir>` is the package copied into a directory that has no `node_modules` above it. The
 * entry file defaults to `sdk.mjs`. With a zod directory (zod 4, the host's own copy) the probe
 * builds an in-process MCP server with the SDK's `createSdkMcpServer`, the call the provider makes.
 * It prints one JSON object: { imported, exports, mcp, violations, resolutions, error }.
 *
 * test: src/sdk-isolated-import.test.ts
 */
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [, , sdkDirArg, zodDirArg, entryArg = "sdk.mjs"] = process.argv;
if (sdkDirArg === undefined) {
  console.error("usage: node scripts/sdk-import-probe.mjs <sdk dir> [<zod dir> [<entry file>]]");
  process.exit(2);
}

const foldCase = (text) => (process.platform === "win32" ? text.toLowerCase() : text);
const boundary = foldCase(`${pathToFileURL(realpathSync(sdkDirArg)).href}/`);

function inside(url) {
  if (!url || !url.startsWith("file:")) return false;
  let resolved = url;
  try {
    resolved = pathToFileURL(realpathSync(fileURLToPath(url))).href;
  } catch {
    // not on disk: compare the url as it is
  }
  return foldCase(resolved).startsWith(boundary);
}

const resolutions = [];
const violations = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromSdk = inside(context.parentURL);
    let result;
    try {
      result = nextResolve(specifier, context);
    } catch (error) {
      if (fromSdk) {
        violations.push({
          specifier,
          from: context.parentURL,
          error: String((error && error.code) || error),
        });
      }
      throw error;
    }
    if (fromSdk && !/^(node|data):/.test(result.url)) {
      resolutions.push(specifier);
      if (!inside(result.url))
        violations.push({ specifier, from: context.parentURL, to: result.url });
    }
    return result;
  },
});

const out = { imported: false, exports: [], mcp: null, violations, resolutions, error: null };
try {
  const sdk = await import(pathToFileURL(path.join(sdkDirArg, entryArg)).href);
  out.imported = true;
  out.exports = ["query", "createSdkMcpServer", "tool"].map((key) => `${key}:${typeof sdk[key]}`);
  if (zodDirArg) {
    const { z } = await import(pathToFileURL(path.join(zodDirArg, "index.js")).href);
    const server = sdk.createSdkMcpServer({
      name: "cc",
      version: "1.0.0",
      tools: [
        {
          name: "t",
          description: "d",
          inputSchema: { a: z.string() },
          handler: async () => ({ content: [{ type: "text", text: "x" }] }),
        },
      ],
    });
    out.mcp = {
      type: server && server.type,
      name: server && server.name,
      hasInstance: Boolean(server && server.instance),
    };
  }
} catch (error) {
  out.error = String((error && error.stack) || error)
    .split("\n")
    .slice(0, 4)
    .join(" | ");
}
process.stdout.write(`${JSON.stringify(out)}\n`);
