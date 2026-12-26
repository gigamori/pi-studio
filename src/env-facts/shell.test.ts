import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyShell, shellFactFor } from "./shell.ts";

describe("classifyShell", () => {
  beforeEach(() => {
    vi.stubEnv("SystemRoot", "C:\\Windows");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["C:\\Program Files\\Git\\bin\\bash.exe", "msys"],
    ["C:\\msys64\\usr\\bin\\bash.exe", "msys"],
    ["C:/mingw64/bin/bash.exe", "msys"],
    ["C:\\Windows\\System32\\bash.exe", "wsl"],
    ["C:\\Windows\\Sysnative\\bash.exe", "wsl"],
    ["C:\\cygwin64\\bin\\bash.exe", "cygwin"],
    ["C:\\tools\\digitalis\\bash.exe", "unknown"],
    ["C:\\legitimate\\bin\\bash.exe", "unknown"],
  ] as const)("%s is %s", (shellPath, kind) => {
    expect(classifyShell(shellPath)).toBe(kind);
  });

  it.each([
    ["D:\\Windows\\System32\\bash.exe", "wsl"],
    ["d:/windows/sysnative/BASH.EXE", "wsl"],
    ["C:\\Windows\\System32\\bash.exe", "unknown"],
    ["C:\\Windows\\Sysnative\\bash.exe", "unknown"],
  ] as const)("with SystemRoot on another drive, %s is %s", (shellPath, kind) => {
    vi.stubEnv("SystemRoot", "D:\\Windows");
    expect(classifyShell(shellPath)).toBe(kind);
  });

  it.each([
    ["C:\\Windows\\System32\\bash.exe", "wsl"],
    ["D:\\Windows\\Sysnative\\bash.exe", "wsl"],
    ["C:\\WinNT\\System32\\bash.exe", "unknown"],
  ] as const)("with SystemRoot unset, %s is %s", (shellPath, kind) => {
    vi.stubEnv("SystemRoot", undefined);
    expect(classifyShell(shellPath)).toBe(kind);
  });
});

describe("shellFactFor", () => {
  it("returns a fact on win32 with a path", () => {
    expect(shellFactFor("win32", "C:\\Program Files\\Git\\bin\\bash.exe")).toEqual({
      kind: "msys",
      path: "C:\\Program Files\\Git\\bin\\bash.exe",
    });
  });

  it("returns nothing on win32 without a path", () => {
    expect(shellFactFor("win32", undefined)).toBeUndefined();
    expect(shellFactFor("win32", "")).toBeUndefined();
  });

  it("returns nothing off win32 even with a path", () => {
    expect(shellFactFor("linux", "/bin/bash")).toBeUndefined();
    expect(shellFactFor("darwin", "/bin/bash")).toBeUndefined();
  });
});
