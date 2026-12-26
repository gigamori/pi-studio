import { defineConfig } from "vitest/config";

// See docs/dev/test-constraints.md, "The sampling eval harness makes real, billed API calls".
// See docs/dev/test-constraints.md, "`*.eval.ts` is outside the default test glob".
export default defineConfig({
  test: {
    include: ["**/*.eval.ts"],
    setupFiles: ["./src/test-setup.ts"],
    testTimeout: 600_000,
  },
});
