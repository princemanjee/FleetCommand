// Task P2.SS1.SH1.T49 (decision D27): the Linux Berth sandbox's launcher,
// `fleetctl sandbox exec`, which applies a Landlock write boundary and then starts the harness.
// The kernel and libc are a stand-in that records every call: nothing is restricted and no
// program is started here. The real kernel is exercised by `bun run smoke:linux` (the sandbox
// step) in the Mac's Linux containers.
//   bun test test/berth-sandbox-linux.test.ts
import { describe, expect, test } from "bun:test";
import {
  fileRights,
  LL,
  type LandlockSys,
  landlockAbi,
  linuxReadiness,
  NOT_STARTED,
  parseExecArgs,
  REFUSED,
  runSandboxExec,
  writeRights,
} from "../src/berth-sandbox-linux.ts";

type Call = [string, ...unknown[]];

/** A stand-in kernel with this Landlock ABI; `fail` makes the named call fail. */
function standIn(abi: number, fail: Partial<Record<string, true>> = {}) {
  const calls: Call[] = [];
  let next = 10;
  /** Record a call and answer it, failing (-1) when `fail` names it. */
  const rec = (name: string, answer: number, ...args: unknown[]): number => {
    calls.push([name, ...args]);
    return fail[name] ? -1 : answer;
  };
  const sys: LandlockSys = {
    abi: () => rec("abi", abi),
    createRuleset: (h) => rec("createRuleset", 3, h),
    openPath: (p) => rec("openPath", next++, p),
    addRule: (rs, a, fd) => rec("addRule", 0, rs, a, fd),
    close: (fd) => {
      rec("close", 0, fd);
    },
    noNewPrivs: () => rec("noNewPrivs", 0),
    restrictSelf: (rs) => rec("restrictSelf", 0, rs),
    execvp: (argv) => {
      rec("execvp", 0, [...argv]);
      return -1;
    },
    errno: () => 13,
  };
  return { sys, calls };
}

const KINDS: Record<string, "dir" | "file"> = {
  "/dev": "dir",
  "/b/berth": "dir",
  "/h/.claude": "dir",
  "/h/.claude.json": "file",
};
const kind = (p: string) => KINDS[p] ?? null;

function exec(args: string[], sys: LandlockSys) {
  const err: string[] = [];
  const code = runSandboxExec(args, {
    err: (l) => err.push(l),
    platform: "linux",
    sys,
    kind,
  });
  return { code, err };
}

const ARGS = [
  "--write",
  "/b/berth",
  "--write",
  "/h/.codex", // optional and missing: skipped
  "--write",
  "/h/.claude",
  "--file",
  "/h/.claude.json",
  "--",
  "claude",
  "--resume",
];

describe("fleetctl sandbox exec (the Landlock launcher)", () => {
  test("adds one rule per existing path plus /dev, restricts itself, then starts the program", () => {
    const { sys, calls } = standIn(6);
    const r = exec(ARGS, sys);
    // execvp returned, so the stand-in reports the program as not started.
    expect(r.code).toBe(NOT_STARTED);
    const names = calls.map((c) => c[0]);
    expect(names.indexOf("noNewPrivs")).toBeLessThan(
      names.indexOf("restrictSelf"),
    );
    expect(names.indexOf("restrictSelf")).toBeLessThan(names.indexOf("execvp"));
    expect(calls.filter((c) => c[0] === "openPath").map((c) => c[1])).toEqual([
      "/dev",
      "/b/berth",
      "/h/.claude",
      "/h/.claude.json",
    ]);
    // Every rule's descriptor and the ruleset are closed before the program starts.
    const closed = calls.filter((c) => c[0] === "close").map((c) => c[1]);
    expect(closed).toEqual([10, 11, 12, 13, 3]);
    expect(calls.at(-1)).toEqual(["execvp", ["claude", "--resume"]]);
  });

  test("a folder gets every write right, a single file only write and truncate", () => {
    const { sys, calls } = standIn(6);
    exec(ARGS, sys);
    const rules = calls.filter((c) => c[0] === "addRule");
    expect(rules[0]?.[2]).toBe(writeRights(6));
    expect(rules[3]?.[2]).toBe(LL.WRITE_FILE | LL.TRUNCATE);
    expect(calls.find((c) => c[0] === "createRuleset")?.[1]).toBe(
      writeRights(6),
    );
  });

  test("handles only the rights the kernel's ABI knows", () => {
    expect(writeRights(2) & LL.REFER).toBe(LL.REFER);
    expect(writeRights(2) & LL.TRUNCATE).toBe(0n);
    expect(writeRights(3) & LL.TRUNCATE).toBe(LL.TRUNCATE);
    expect(fileRights(2)).toBe(LL.WRITE_FILE);
    // Never reading, executing or device ioctl: only writes are confined.
    for (const abi of [2, 3, 6]) expect(writeRights(abi) & 0b1101n).toBe(0n);
    expect(writeRights(6) >> 15n).toBe(0n);
  });

  for (const [what, abi, fail] of [
    ["no Landlock", 0, {}],
    ["Landlock ABI 1 (no renames across folders)", 1, {}],
    ["the ruleset cannot be made", 6, { createRuleset: true }],
    ["a rule cannot be added", 6, { addRule: true }],
    ["an existing path cannot be opened", 6, { openPath: true }],
    ["no_new_privs cannot be set", 6, { noNewPrivs: true }],
    ["the boundary cannot be applied", 6, { restrictSelf: true }],
  ] as const) {
    test(`fails closed when ${what}: nothing is started`, () => {
      const { sys, calls } = standIn(abi, fail);
      const r = exec(ARGS, sys);
      expect(r.code).toBe(REFUSED);
      expect(calls.some((c) => c[0] === "execvp")).toBe(false);
      expect(r.err.join("\n")).toContain("claude was not started");
    });
  }

  test("is refused off Linux and with bad arguments", () => {
    const { sys, calls } = standIn(6);
    const err: string[] = [];
    expect(
      runSandboxExec(ARGS, {
        err: (l) => err.push(l),
        platform: "darwin",
        sys,
      }),
    ).toBe(REFUSED);
    expect(calls).toEqual([]);
    expect(exec(["--write", "/b"], sys).code).toBe(2);
    expect(exec(["--bogus", "x", "--", "sh"], sys).code).toBe(2);
    expect(exec(["--write", "/b", "--"], sys).code).toBe(2);
  });

  test("parses its arguments", () => {
    expect(parseExecArgs(["--", "sh", "-c", "--write"])).toEqual({
      folders: [],
      files: [],
      argv: ["sh", "-c", "--write"],
    });
    expect(parseExecArgs(["--write", "--", "sh"])).toBeNull();
  });
});

describe("Linux readiness", () => {
  test("ready from Landlock ABI 2; plain reasons below it; never throws", () => {
    const at = (abi: number) => () => standIn(abi).sys;
    expect(linuxReadiness(at(2))).toBeNull();
    expect(linuxReadiness(at(6))).toBeNull();
    expect(linuxReadiness(at(1))).toContain("too old");
    expect(linuxReadiness(at(-1))).toContain("Landlock is not available");
    const broken = () => {
      throw new Error("libc.so.6: cannot open shared object file");
    };
    expect(landlockAbi(broken)).toBe(0);
    expect(linuxReadiness(broken)).toContain("Landlock is not available");
  });
});
