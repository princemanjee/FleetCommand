// Task P10.SS1.SH1.T236: supervisor.ts, mailbox.ts and wake-queue.ts import each other in a cycle (through
// report.ts, inbox.ts, land.ts and director.ts). supervisor.ts read ADMIRAL and FIRST_MATE_ROLE at load,
// so a Bun process that loaded it first failed with "Cannot access ... before initialization", and
// orchestrator.test.ts and wake-queue.test.ts failed whenever they ran first in a process (alone, or
// first in a half after the test runner split a crashed group). Each module here must load first in a
// fresh process. The same command on macOS and Windows: bun test test/load-order.test.ts
import { expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SRC = join(import.meta.dir, "..", "src");

for (const name of [
  "supervisor.ts",
  "mailbox.ts",
  "wake-queue.ts",
  "inbox.ts",
  "report.ts",
]) {
  test(`${name} loads first in a fresh process`, () => {
    const url = pathToFileURL(join(SRC, name)).href;
    const r = Bun.spawnSync(
      [process.execPath, "-e", `await import(${JSON.stringify(url)});`],
      { stdout: "pipe", stderr: "pipe", env: process.env },
    );
    expect(r.stderr.toString()).not.toContain("before initialization");
    expect(r.exitCode).toBe(0);
  }, 60_000);
}
