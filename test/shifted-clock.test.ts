// Task P30.SS1.SH1.T57: the preload that moves the clock the tests see, so a test that compares a fixed
// date with the real clock fails now and not on the day the date expires.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const DAY = 86_400_000;
const SHIM = join(import.meta.dir, "shifted-clock.ts");

/** Run `code` in a child Bun with the preload; it prints one JSON value. */
function run(days: string, code: string): unknown {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_TEST_CLOCK_DAYS: days,
  };
  delete env.BUN_OPTIONS;
  const r = spawnSync(process.execPath, ["--preload", SHIM, "-e", code], {
    encoding: "utf8",
    env,
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

/** Days between the printed time and the real clock. */
const AHEAD = `const ahead = (ms) => Math.round((ms - (performance.timeOrigin + performance.now())) / ${DAY}) || 0;`;

describe("the shifted clock preload", () => {
  test("moves Date.now(), new Date() and Date() ahead, and leaves a given date alone", () => {
    expect(
      run(
        "60",
        `${AHEAD} console.log(JSON.stringify([ahead(Date.now()), ahead(new Date().getTime()),
          ahead(Date.parse(Date())), new Date("2026-01-02T03:04:05.000Z").toISOString(),
          new Date() instanceof Date]))`,
      ),
    ).toEqual([60, 60, 60, "2026-01-02T03:04:05.000Z", true]);
  });

  test("a child process of a shifted one is shifted too", () => {
    expect(
      run(
        "60",
        `${AHEAD} const r = require("node:child_process").spawnSync(process.execPath,
          ["-e", "console.log(Date.now())"], { encoding: "utf8" });
          console.log(ahead(Number(r.stdout)))`,
      ),
    ).toBe(60);
  });

  test("a test that stubs Date.now and puts it back still gets the moved clock", () => {
    expect(
      run(
        "60",
        `${AHEAD} const was = Date.now; Date.now = () => 0; const stubbed = Date.now();
          Date.now = was; console.log(JSON.stringify([stubbed, ahead(Date.now())]))`,
      ),
    ).toEqual([0, 60]);
  });

  test("file times move with the clock, and a time a test sets reads back as set", () => {
    expect(
      run(
        "60",
        `${AHEAD} const fs = require("node:fs"); const os = require("node:os");
          const f = os.tmpdir() + "/fc-shift-" + process.pid;
          fs.writeFileSync(f, "");
          const fresh = ahead(fs.statSync(f).mtimeMs);
          const at = new Date("2026-01-02T03:04:05.000Z");
          fs.utimesSync(f, at, at);
          fs.promises.stat(f).then((s) => {
            console.log(JSON.stringify([fresh, s.mtime.toISOString()]));
            fs.rmSync(f);
          })`,
      ),
    ).toEqual([60, "2026-01-02T03:04:05.000Z"]);
  });

  test("a file time set just after 1970, as a plain order number, is left alone", () => {
    expect(
      run(
        "60",
        `const fs = require("node:fs"); const f = require("node:os").tmpdir() + "/fc-epoch-" + process.pid;
          fs.writeFileSync(f, ""); fs.utimesSync(f, 5, 5);
          console.log(JSON.stringify(fs.statSync(f).mtimeMs)); fs.rmSync(f)`,
      ),
    ).toBe(5000);
  });

  test("a clock a test froze is not moved", () => {
    expect(
      run(
        "60",
        `require("bun:test").setSystemTime(new Date("2020-01-01T00:00:00.000Z"));
          console.log(JSON.stringify(new Date().toISOString()))`,
      ),
    ).toBe("2020-01-01T00:00:00.000Z");
  });

  test("changes nothing without FLEET_TEST_CLOCK_DAYS", () => {
    expect(run("", `${AHEAD} console.log(ahead(Date.now()))`)).toBe(0);
  });
});
