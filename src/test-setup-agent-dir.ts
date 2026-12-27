import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, expect } from "vitest";

// See docs/dev/test-constraints.md, "The default suite gives each test file its own agent directory".
const testAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-test-agent-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;
afterAll(() => {
  fs.rmSync(testAgentDir, { recursive: true, force: true, maxRetries: 3 });
  expect(
    process.env.PI_CODING_AGENT_DIR,
    "a test file must put PI_CODING_AGENT_DIR back to the value it found",
  ).toBe(testAgentDir);
});
