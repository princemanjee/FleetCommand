import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fsIsFile,
  isAbsolutePath,
  joinPath,
  needsShell,
  normalizePath,
  resolveProgram,
  toForwardSlashes,
  toGitBashPath,
  toLongPath,
  whichAll,
} from "../src/paths.ts";

const win = { platform: "win32", home: "C:\\Users\\captain" } as const;
const mac = { platform: "darwin", home: "/Users/captain" } as const;

describe("normalizePath on win32", () => {
  const table: Array<[string, string, string]> = [
    ["drive, forward slash", "W:/x", "W:\\x"],
    ["drive, backslash", "W:\\x", "W:\\x"],
    ["lowercase drive", "w:/x/y", "W:\\x\\y"],
    ["Git Bash form", "/w/x", "W:\\x"],
    ["Git Bash drive root", "/c", "C:\\"],
    ["Git Bash with subfolders", "/c/Users/a/b", "C:\\Users\\a\\b"],
    ["home", "~/x", "C:\\Users\\captain\\x"],
    ["bare home", "~", "C:\\Users\\captain"],
    ["home, backslash", "~\\x", "C:\\Users\\captain\\x"],
    ["spaces", "W:/My Files/a b.txt", "W:\\My Files\\a b.txt"],
    ["quoted spaces", '"W:\\My Files\\a b.txt"', "W:\\My Files\\a b.txt"],
    ["mixed and doubled slashes", "W:/a\\\\b//c", "W:\\a\\b\\c"],
    ["dot segments", "W:/a/./b/../c", "W:\\a\\c"],
    ["extended prefix untouched", "\\\\?\\W:\\x", "\\\\?\\W:\\x"],
    ["relative stays relative", "a/b", "a\\b"],
  ];
  for (const [name, input, want] of table) {
    test(name, () => expect(normalizePath(input, win)).toBe(want));
  }
  test("~ without a home throws", () => {
    expect(() => normalizePath("~/x", { platform: "win32" })).toThrow();
  });
});

describe("normalizePath on macOS", () => {
  const table: Array<[string, string, string]> = [
    ["plain", "/w/x", "/w/x"],
    ["home", "~/x", "/Users/captain/x"],
    ["spaces", "/Users/a b/c d", "/Users/a b/c d"],
    ["doubled slashes", "/a//b/", "/a/b/"],
    ["backslash is a filename character", "/a/b\\c", "/a/b\\c"],
    ["drive-looking path is left alone", "W:/x", "W:/x"],
  ];
  for (const [name, input, want] of table) {
    test(name, () => expect(normalizePath(input, mac)).toBe(want));
  }
});

describe("other helpers", () => {
  test("toGitBashPath", () => {
    expect(toGitBashPath("W:\\x\\y", win)).toBe("/w/x/y");
    expect(toGitBashPath("W:/x", win)).toBe("/w/x");
    expect(toGitBashPath("/w/x", win)).toBe("/w/x");
    expect(toGitBashPath("/w/x", mac)).toBe("/w/x");
  });
  test("toForwardSlashes", () => {
    expect(toForwardSlashes("W:\\a\\b")).toBe("W:/a/b");
  });
  test("joinPath uses the platform separator", () => {
    expect(joinPath(win, "W:\\a", "b", "c.txt")).toBe("W:\\a\\b\\c.txt");
    expect(joinPath(mac, "/a", "b", "c.txt")).toBe("/a/b/c.txt");
  });
  test("isAbsolutePath", () => {
    expect(isAbsolutePath("W:/x", win)).toBe(true);
    expect(isAbsolutePath("/w/x", win)).toBe(true);
    expect(isAbsolutePath("~/x", win)).toBe(true);
    expect(isAbsolutePath("x/y", win)).toBe(false);
    expect(isAbsolutePath("/x", mac)).toBe(true);
    expect(isAbsolutePath("x", mac)).toBe(false);
  });
});

describe("long paths", () => {
  const long = `W:\\${Array.from({ length: 30 }, (_, i) => `folder-number-${i}`).join("\\")}\\file.txt`;
  test("fixture is past MAX_PATH", () =>
    expect(long.length).toBeGreaterThan(260));
  test("long drive path gets the extended prefix", () => {
    expect(toLongPath(long, win)).toBe(`\\\\?\\${long}`);
  });
  test("forward-slash long path is normalised then prefixed", () => {
    expect(toLongPath(toForwardSlashes(long), win)).toBe(`\\\\?\\${long}`);
  });
  test("long UNC path", () => {
    const unc = `\\\\server\\share\\${"d".repeat(260)}`;
    expect(toLongPath(unc, win)).toBe(
      `\\\\?\\UNC\\server\\share\\${"d".repeat(260)}`,
    );
  });
  test("short path is unchanged, force prefixes it", () => {
    expect(toLongPath("W:/x", win)).toBe("W:\\x");
    expect(toLongPath("W:/x", win, true)).toBe("\\\\?\\W:\\x");
  });
  test("already prefixed and relative paths are unchanged", () => {
    expect(toLongPath(`\\\\?\\${long}`, win)).toBe(`\\\\?\\${long}`);
    expect(toLongPath("a\\b", win, true)).toBe("a\\b");
  });
  test("never prefixes on macOS", () => {
    expect(toLongPath(`/${"a".repeat(300)}`, mac)).toBe(`/${"a".repeat(300)}`);
  });
});

describe("resolveProgram with an injected probe (no disk)", () => {
  const files = new Set([
    "c:\\bin\\tool.cmd",
    "c:\\bin\\tool.exe",
    "d:\\other\\tool.exe",
    "c:\\bin\\plain",
  ]);
  // Windows file names are case-insensitive, so the fake disk is too.
  const isFile = (p: string) => files.has(p.toLowerCase());
  const base = {
    platform: "win32",
    pathEnv: "C:\\bin;D:\\other",
    isFile,
  } as const;

  test("PATHEXT order decides between .exe and .cmd", () => {
    expect(resolveProgram("tool", { ...base, pathExt: ".exe;.cmd" })).toBe(
      "C:\\bin\\tool.exe",
    );
    expect(resolveProgram("tool", { ...base, pathExt: ".cmd;.exe" })).toBe(
      "C:\\bin\\tool.cmd",
    );
  });
  test("whichAll lists every match in PATH order", () => {
    expect(whichAll("tool", { ...base, pathExt: ".exe;.cmd" })).toEqual([
      "C:\\bin\\tool.exe",
      "C:\\bin\\tool.cmd",
      "D:\\other\\tool.exe",
    ]);
  });
  test("an extensionless file is not a program on Windows", () => {
    expect(resolveProgram("plain", base)).toBeUndefined();
  });
  test("a name that already has an extension resolves as given", () => {
    expect(resolveProgram("tool.cmd", base)).toBe("C:\\bin\\tool.cmd");
  });
  test("a name with a directory skips PATH", () => {
    expect(resolveProgram("D:\\other\\tool", { ...base, pathEnv: "" })).toBe(
      "D:\\other\\tool.EXE",
    );
  });
  test("missing program", () =>
    expect(resolveProgram("nope", base)).toBeUndefined());
  test("empty and quoted PATH entries", () => {
    expect(resolveProgram("tool", { ...base, pathEnv: ';"C:\\bin";' })).toBe(
      "C:\\bin\\tool.EXE",
    );
  });
  test("default PATHEXT when none given", () => {
    expect(resolveProgram("tool", base)).toBe("C:\\bin\\tool.EXE");
  });
  test("posix search uses : and the bare name", () => {
    const p = new Set(["/opt/b/tool", "/usr/bin/tool"]);
    const opts = {
      platform: "darwin",
      pathEnv: "/nope:/opt/b:/usr/bin",
      isFile: (x: string) => p.has(x),
    } as const;
    expect(resolveProgram("tool", opts)).toBe("/opt/b/tool");
    expect(whichAll("tool", opts)).toEqual(["/opt/b/tool", "/usr/bin/tool"]);
  });
  test("needsShell flags .cmd and .bat shims only on Windows", () => {
    expect(needsShell("C:\\bin\\tool.cmd", "win32")).toBe(true);
    expect(needsShell("C:\\bin\\tool.EXE", "win32")).toBe(false);
    expect(needsShell("/bin/tool.cmd", "darwin")).toBe(false);
  });
});

describe("resolveProgram against a temporary directory", () => {
  let root: string;
  let binA: string;
  let binB: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "fleetctl-paths-"));
    binA = join(root, "bin a"); // a folder name with a space
    binB = join(root, "bin-b");
    mkdirSync(binA);
    mkdirSync(binB);
    writeFileSync(join(binA, "shim.cmd"), "@echo off\r\n");
    writeFileSync(join(binA, "real.exe"), "");
    writeFileSync(join(binB, "real.exe"), "");
    writeFileSync(join(binB, "real"), "#!/bin/sh\n");
    chmodSync(join(binB, "real"), 0o755);
    writeFileSync(join(binB, "run.cmd"), "#!/bin/sh\n");
    chmodSync(join(binB, "run.cmd"), 0o755);
    writeFileSync(join(binB, "noexec"), "#!/bin/sh\n");
    chmodSync(join(binB, "noexec"), 0o644);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("windows host: a .cmd shim and a .exe resolve through PATHEXT", () => {
    if (process.platform !== "win32") return; // the injected-probe tests cover the rules elsewhere
    const opts = {
      platform: "win32",
      pathEnv: `${binA};${binB}`,
      pathExt: ".exe;.cmd",
      isFile: fsIsFile("win32"),
    } as const;
    expect(resolveProgram("shim", opts)).toBe(join(binA, "shim.cmd"));
    expect(resolveProgram("real", opts)).toBe(join(binA, "real.exe"));
    expect(whichAll("real", opts)).toHaveLength(2);
    expect(
      resolveProgram("shim", { ...opts, pathExt: ".EXE" }),
    ).toBeUndefined();
  });

  test("posix rules: only files with the execute bit resolve", () => {
    if (process.platform === "win32") return; // modes do not exist on Windows
    const opts = {
      platform: "darwin",
      pathEnv: `${binA}:${binB}`,
      isFile: fsIsFile("darwin"),
    } as const;
    expect(resolveProgram("real", opts)).toBe(join(binB, "real"));
    expect(resolveProgram("noexec", opts)).toBeUndefined();
    expect(resolveProgram("shim.cmd", opts)).toBeUndefined(); // no execute bit
    expect(resolveProgram("run.cmd", opts)).toBe(join(binB, "run.cmd"));
  });
});
