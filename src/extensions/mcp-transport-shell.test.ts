import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfigValueOrThrow } from "./mcp-transport.ts";

type ShellConfig = {
  shell: string;
  args: string[];
  commandTransport?: "argv" | "stdin" | "env";
};

const state = vi.hoisted(() => ({
  config: undefined as ShellConfig | undefined,
  calls: 0,
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getShellConfig: () => {
    state.calls += 1;
    return state.config;
  },
}));

const ARGV_ECHO = ["-e", "process.stdout.write('argv:' + process.argv.slice(1).join('|'))", "--"];
const STDIN_ECHO = [
  "-e",
  "let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>{d+=c}).on('end',()=>process.stdout.write('stdin:'+d+'|argv:'+process.argv.slice(1).join('|')))",
];
const ENV_ECHO = [
  "-e",
  "process.stdout.write('env:' + process.env.PI_BASH_COMMAND + '|argv:' + process.argv.slice(1).join('|'))",
];

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function resolveCommand(command: string): string {
  return resolveConfigValueOrThrow(`!${command}`, "test value");
}

describe("shell command resolution on Windows, shell chosen by getShellConfig()", () => {
  beforeEach(() => {
    state.config = undefined;
    state.calls = 0;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  });

  afterEach(() => {
    if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
  });

  it("appends the command to the shell arguments when the config names no transport", () => {
    state.config = { shell: process.execPath, args: ARGV_ECHO };
    expect(resolveCommand("echo hi")).toBe("argv:echo hi");
    expect(state.calls).toBe(1);
  });

  it("appends the command to the shell arguments for the argv transport", () => {
    state.config = { shell: process.execPath, args: ARGV_ECHO, commandTransport: "argv" };
    expect(resolveCommand("echo hi")).toBe("argv:echo hi");
  });

  it("sends the command on stdin and not in the arguments for the stdin transport", () => {
    state.config = { shell: process.execPath, args: STDIN_ECHO, commandTransport: "stdin" };
    expect(resolveCommand("echo hi")).toBe("stdin:echo hi|argv:");
  });

  it("passes the command in PI_BASH_COMMAND and not in the arguments for the env transport", () => {
    state.config = { shell: process.execPath, args: ENV_ECHO, commandTransport: "env" };
    expect(resolveCommand("echo hi")).toBe("env:echo hi|argv:");
  });
});
