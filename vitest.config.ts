import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const { llamaExtensionPath } = require("./scripts/llama-extension-path.cjs") as {
  llamaExtensionPath(piStudioRoot: string): string;
};

// See docs/dev/test-constraints.md, "Three environment variables relocate the config and session trees".
export default defineConfig({
  resolve: {
    alias: {
      "virtual:pi-coding-agent/llama-extension": llamaExtensionPath(
        path.dirname(fileURLToPath(import.meta.url)),
      ),
    },
  },
  test: {
    setupFiles: ["./src/test-setup.ts", "./src/test-setup-agent-dir.ts"],
    // See docs/dev/test-constraints.md, "At the default worker count the real-git test files slow each other past their limits".
    maxWorkers: 8,
  },
});
