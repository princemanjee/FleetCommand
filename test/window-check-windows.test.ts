// Ticket G6 (task P30.SS2.SH1.T6): the window check and the proof scripts run on Windows.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProgram, gitShell, shellBesideGit } from "../dev/find-program.ts";
import { viaCommand } from "../dev/window-check-via.ts";
import { machineRunOn } from "../src/window-check.ts";

const dev = join(import.meta.dir, "..", "dev");

describe("finding programs", () => {
  test("a program is found as a path this computer can start", () => {
    const bun = findProgram("bun");
    expect(bun).toBeDefined();
    expect(existsSync(bun as string)).toBe(true);
    expect(findProgram("no-such-program-anywhere")).toBeUndefined();
  });

  test("Windows: sh is the one that comes with git, wherever git's own program stands", () => {
    const there = new Set(["C:\\Apps\\Git\\bin\\sh.exe"]);
    const has = (p: string) => there.has(p);
    for (const git of [
      "C:\\Apps\\Git\\cmd\\git.exe",
      "C:\\Apps\\Git\\mingw64\\bin\\git.exe",
    ])
      expect(shellBesideGit(git, has)).toBe("C:\\Apps\\Git\\bin\\sh.exe");
    expect(shellBesideGit("C:\\Other\\git.exe", has)).toBeUndefined();
  });

  test("no proof script looks a program up through sh alone, which Windows has not", () => {
    const alone = readdirSync(dev)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => {
        const text = readFileSync(join(dev, f), "utf8");
        // The line that asks sh, with no other way for Windows beside it.
        return (
          /spawnSync\(\s*"sh",\s*\["-c",\s*(`|")command -v (\$\{\w+\}|hc)/.test(
            text,
          ) && !/win32/.test(text.split("command -v")[0]?.slice(-200) ?? "")
        );
      });
    expect(alone).toEqual([]);
  });
});

describe("the second machine on Windows", () => {
  test("its --via command quotes every part, with forward slashes", () => {
    expect(
      viaCommand("C:\\Program Files\\bun\\bun.exe", "C:\\run\\env.json"),
    ).toMatch(
      /^"C:\/Program Files\/bun\/bun\.exe" "[^"\\]*\/dev\/window-check-via\.ts" "C:\/run\/env\.json"$/,
    );
  });

  test("the line hc gives it runs under sh with the second machine's own variables", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-via-"));
    try {
      const file = join(dir, "env.json");
      writeFileSync(file, JSON.stringify({ G6_SAYS: "from the second" }));
      expect(gitShell()).toBeDefined();
      const r = spawnSync(
        process.execPath,
        [join(dev, "window-check-via.ts"), file, `sh -c 'echo "$G6_SAYS"'`],
        {
          encoding: "utf8",
          env: { ...process.env, G6_SAYS: "from the first" },
        },
      );
      expect(r.stdout.trim()).toBe("from the second");
      expect(r.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A core that `herdr-core connect` starts on Windows gets no FLEET_HOME, so its programs read the real fleet.
test.skipIf(!findProgram("hc"))(
  "the way to the second machine never starts its core: with none running it refuses",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-via-"));
    try {
      const file = join(dir, "env.json");
      writeFileSync(
        file,
        JSON.stringify({
          HC_SESSION: `none${process.pid}`,
          LOCALAPPDATA: dir,
          XDG_STATE_HOME: dir,
        }),
      );
      const r = spawnSync(
        process.execPath,
        [join(dev, "window-check-via.ts"), file, "echo ran"],
        { encoding: "utf8" },
      );
      expect(r.stdout).toBe("");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("is not running");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("the report names the kind of machine it ran on, never the computer's own name", () => {
  expect(
    machineRunOn({
      system: "Windows 11 Pro",
      arch: "x64",
      cpu: "Sample CPU 9000 @ 3.00GHz ",
      cores: 32,
      bytes: 63.8 * 1024 ** 3,
    }),
  ).toBe("Windows 11 Pro, x64, Sample CPU 9000 @ 3.00GHz, 32 cores, 64 GB");
});
