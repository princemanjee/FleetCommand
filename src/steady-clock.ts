// The time since this machine started, sleep included (task P27.SS1.SH2.T2).
//
// A promise that runs for so many seconds needs a clock that never jumps, goes on while the machine sleeps, and is the
// same in every process: the program that gives a vote is not the one that reads it. `performance.now()` is none of
// those: it starts at 0 in each process and stands still while a Mac sleeps.
import { readFileSync } from "node:fs";

let read: (() => number) | undefined;

function openClock(): () => number {
  if (process.platform === "linux")
    return () => {
      const up = readFileSync("/proc/uptime", "utf8").split(" ")[0];
      return Math.round(Number(up) * 1000);
    };
  // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only where it is used.
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  if (process.platform === "win32") {
    const k = dlopen("kernel32.dll", {
      GetTickCount64: { args: [], returns: FFIType.u64 },
    });
    return () => Number(k.symbols.GetTickCount64());
  }
  const c = dlopen("libSystem.B.dylib", {
    clock_gettime_nsec_np: { args: [FFIType.i32], returns: FFIType.u64 },
  });
  /** CLOCK_MONOTONIC_RAW, which goes on while the Mac sleeps. */
  const RAW = 4;
  return () => Math.floor(Number(c.symbols.clock_gettime_nsec_np(RAW)) / 1e6);
}

/** Milliseconds since this machine started, the time it slept included. */
export function steadyMs(): number {
  read ??= openClock();
  return read();
}
