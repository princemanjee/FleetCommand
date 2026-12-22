import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildsFor,
  coreStateDir,
  hostFor,
  machinesInRun,
  pathListSep,
  sessionCleanup,
  terminalAddress,
} from "../dev/teleport-hosts.ts";

describe("which machine runs the teleport proof", () => {
  test("the Mac and the PC are found by platform; others are refused", () => {
    expect(hostFor("darwin")).toBe("mac");
    expect(hostFor("win32")).toBe("pc");
    expect(hostFor("linux")).toBeNull();
  });
  test("--host overrides the platform, and only a known machine", () => {
    expect(hostFor("win32", "rog")).toBe("rog");
    expect(hostFor("darwin", "pc")).toBe("pc");
    expect(hostFor("darwin", "vps")).toBeNull();
  });
});

describe("a run with the Mac as the host", () => {
  test("Mac to ROG: the Mac is the orchestrator and the ROG is added to it", () => {
    expect(machinesInRun("mac", "mac", "rog")).toEqual(["mac", "rog"]);
  });
  test("Mac to PC needs no extra machine", () => {
    expect(machinesInRun("mac", "mac", "pc")).toEqual(["mac", "pc"]);
  });
  test("PC to ROG run from the Mac names three machines, host first", () => {
    expect(machinesInRun("mac", "pc", "rog")).toEqual(["mac", "pc", "rog"]);
  });
  test("a run from the PC is as before", () => {
    expect(machinesInRun("pc", "pc", "rog")).toEqual(["pc", "rog"]);
    expect(machinesInRun("pc", "mac", "pc")).toEqual(["pc", "mac"]);
  });
  test("terminals are bare on the host and prefixed elsewhere", () => {
    expect(terminalAddress("mac", "mac", "t1")).toBe("t1");
    expect(terminalAddress("mac", "rog", "t1")).toBe("rog/t1");
    expect(terminalAddress("pc", "pc", "t1")).toBe("t1");
    expect(terminalAddress("pc", "mac", "t1")).toBe("mac/t1");
  });
  test("PATH entries are joined the host's way", () => {
    expect(pathListSep("mac")).toBe(":");
    expect(pathListSep("pc")).toBe(";");
  });
});

const HOME = ["", "h", "ome"].join("/") + "/x";
describe("builds and private core folders", () => {
  test("a Windows build only when a Windows machine takes part", () => {
    expect(buildsFor(["mac", "rog"])).toEqual(["win", "mac"]);
    expect(buildsFor(["pc", "rog"])).toEqual(["win"]);
    expect(buildsFor(["mac"])).toEqual(["mac"]);
  });
  test("a private core's state folder, per system", () => {
    expect(coreStateDir("posix", {}, HOME, "p16tpx")).toBe(
      `${HOME}/.local/state/herdr-core/p16tpx`,
    );
    expect(
      coreStateDir("posix", { XDG_STATE_HOME: "/tmp/s" }, HOME, "p16tpx"),
    ).toBe("/tmp/s/herdr-core/p16tpx");
    expect(
      coreStateDir("win", { LOCALAPPDATA: "C:\\L" }, "C:\\U", "p16tpx"),
    ).toBe("C:\\L\\herdr-core\\p16tpx");
  });
});

// Task P10.SS1.SH1.T188: the Mac to PC run left the resumed agent's `remember` plugin cache
// (`%TEMP%\remember-env-<project folder>`) on the PC; the clean-up now removes it too.
describe("the clean-up of a run's native session files on a machine", () => {
  // Runs the clean-up through `sh`; skipped where `sh` is not on PATH (the PC's watcher, whose
  // landing check has no sh: spawnSync gave status undefined and ENOENT).
  test.skipIf(Bun.which("sh") === null)(
    "on a Unix machine it removes this run's files and nothing else",
    () => {
      const root = mkdtempSync(join(tmpdir(), "t188-"));
      const home = join(root, "home");
      const tmp = join(root, "tmp");
      const mine = [
        join(home, ".claude", "projects", "-tmp-p16tpabc-dock", "x.jsonl"),
        join(home, ".codex", "sessions", "2026", "mine.jsonl"),
        join(tmp, "remember-env--tmp-p16tpabc-dock"),
      ];
      const others = [
        join(home, ".claude", "projects", "-tmp-other-dock", "y.jsonl"),
        join(home, ".codex", "sessions", "2026", "other.jsonl"),
        join(tmp, "remember-env--tmp-other-dock"),
      ];
      for (const f of [...mine, ...others]) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(
          f,
          f.endsWith("mine.jsonl") ? "cwd /tmp/p16tpabc/dock" : "x",
        );
      }
      const r = spawnSync("sh", ["-c", sessionCleanup("posix", "p16tpabc")], {
        env: { ...process.env, HOME: home, TMPDIR: tmp },
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      for (const f of mine) expect(existsSync(f)).toBe(false);
      for (const f of others) expect(existsSync(f)).toBe(true);
      rmSync(root, { recursive: true, force: true });
    },
  );
  test("on Windows it also deletes the remember cache in the temporary folder", () => {
    const line = sessionCleanup("win", "p16tpabc");
    expect(line).toContain(
      'for %f in ("%TEMP%\\remember-*p16tpabc*") do @(del /q "%f" && echo removed %f)',
    );
    expect(line).toContain("%USERPROFILE%\\.claude\\projects\\*p16tpabc*");
    expect(line).toContain("%USERPROFILE%\\.codex\\sessions\\*.jsonl");
  });
  test("on Windows each loop stands alone, so one that matches nothing does not swallow the rest", () => {
    // cmd reads `for ... do (...) & next` as one loop whose body includes `next`: with no match,
    // nothing after the first loop ran (seen on the PC, 20 Dec 2026).
    const parts = sessionCleanup("win", "p16tpabc").split(" & ");
    expect(parts).toHaveLength(3);
    for (const p of parts) {
      expect(p.startsWith("(for ")).toBe(true);
      expect(p.endsWith(")")).toBe(true);
    }
  });
});
