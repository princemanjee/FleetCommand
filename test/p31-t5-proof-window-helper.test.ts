// Task P31.SS1.SH1.T5: a proof's Herdr window on a Mac is seen by nobody and is not held back in the middle of a draw. Its
// helper (dev/proof-window-helper.m) goes into that window alone, and a window it did not get into is ended. No window is
// opened here: the helper is loaded into a small program that makes a window object and never shows it.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  macHelper,
  openProofWindow,
  WINDOW_MARK,
} from "../dev/proof-window.ts";

const dir = mkdtempSync(join(tmpdir(), "pw-helper-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const APP = "/x/Herdr.app/Contents/MacOS/herdr-app";

/** Opens a made-up window; what `open` was given, and whether the program (42) was ended. */
function open(isIn: boolean) {
  let given: string[] = [];
  const ended: number[] = [];
  const kill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (signal !== 0) ended.push(pid);
    return true;
  }) as typeof process.kill;
  const run = (cmd: string, args: string[]) => {
    if (cmd === "open") given = args;
    const mark = given.find((a) => a.startsWith(`${WINDOW_MARK}=`));
    const stdout =
      cmd !== "ps" || !mark
        ? ""
        : args.includes("-axo")
          ? `42 ${APP}\n`
          : `${APP} ${mark}`;
    return { status: 0, stdout, stderr: "" };
  };
  let error = "";
  try {
    openProofWindow({
      app: APP,
      env: { FLEET_HOME: "/x/fleet", SECRET: "no" },
      name: "t5",
      platform: "darwin",
      spawnSync: run as unknown as typeof spawnSync,
      helper: { file: "/x/helper.dylib", isIn: () => isIn },
      appCopy: (b) => b,
    });
  } catch (e) {
    error = String(e);
  } finally {
    process.kill = kill;
  }
  return { given, ended, error };
}

describe("a hidden Mac window and its helper", () => {
  test("the helper goes into the window that is opened, by that window's own environment", () => {
    const { given, ended, error } = open(true);
    expect(error).toBe("");
    expect(given).toContain("DYLD_INSERT_LIBRARIES=/x/helper.dylib");
    expect(given.some((a) => a.startsWith("HERDR_PROOF_HELPER="))).toBe(true);
    expect(given.join(" ")).not.toContain("SECRET");
    expect(process.env.DYLD_INSERT_LIBRARIES).toBeUndefined();
    expect(ended).toEqual([]);
  });

  test("a window the helper did not get into would be on the screen: it is ended, and the proof stops", () => {
    const { ended, error } = open(false);
    expect(ended).toEqual([42]);
    expect(error).toContain("did not get into Herdr");
  });

  test("no clang, no window", () => {
    if (process.platform !== "darwin") return;
    const none = () => ({ status: 1, stdout: "", stderr: "no clang here" });
    const was = process.env.TMPDIR;
    process.env.TMPDIR = dir;
    try {
      expect(() => macHelper(none as unknown as typeof spawnSync)).toThrow(
        "no clang here",
      );
    } finally {
      process.env.TMPDIR = was;
    }
  });
});

describe.skipIf(process.platform !== "darwin")("the helper itself", () => {
  // Asks for what Herdr asks for (a full window, a place in the Dock) and says what it got.
  const PROGRAM = `#import <AppKit/AppKit.h>
int main(void) { @autoreleasepool {
  NSApplication *a = [NSApplication sharedApplication];
  [a setActivationPolicy:NSApplicationActivationPolicyRegular];
  NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 300, 200)
    styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
  w.alphaValue = 1;
  printf("alpha %g policy %ld inherited %s\\n", w.alphaValue, (long)a.activationPolicy, getenv("DYLD_INSERT_LIBRARIES") ? "yes" : "no");
} return 0; }`;
  const source = join(dir, "program.m");
  const tiny = join(dir, "program");
  const said = join(dir, "said");
  const run = (env: Record<string, string>) =>
    spawnSync(tiny, [], {
      env: { PATH: process.env.PATH ?? "", HOME: dir, ...env },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
    }).stdout.trim();

  test("a window's opacity stays 0 and the program out of the Dock; what it starts gets no helper", () => {
    writeFileSync(source, PROGRAM);
    const made = spawnSync(
      "clang",
      ["-framework", "AppKit", "-o", tiny, source],
      { encoding: "utf8", windowsHide: true },
    );
    expect(made.stderr).toBe("");
    const DYLD_INSERT_LIBRARIES = macHelper();
    expect(
      run({
        DYLD_INSERT_LIBRARIES,
        [WINDOW_MARK]: "t5",
        HERDR_PROOF_HELPER: said,
      }),
    ).toBe("alpha 0 policy 1 inherited no");
    expect(readFileSync(said, "utf8")).toBe("in");
    // In a program that is no proof's window it does nothing.
    expect(run({ DYLD_INSERT_LIBRARIES })).toBe(
      "alpha 1 policy 0 inherited no",
    );
    expect(run({})).toBe("alpha 1 policy 0 inherited no");
  }, 60_000);
});
