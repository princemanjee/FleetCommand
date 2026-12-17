// Task P10.SS1.SH1.T117: the watcher tells the owner chat when the Mac's security services stop
// answering, once an hour, and only after two probes in a row.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macSecurityTick } from "../src/mac-security-watch.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";

test("two stalled probes wake once an hour; an answer resets the count", async () => {
  const wakes = wakeQueuePaths(mkdtempSync(join(tmpdir(), "mw-")));
  const state = { stalled: 0 };
  const t0 = Date.UTC(2026, 11, 17, 10, 0, 0);
  const tick = (now: number, answers: boolean) =>
    macSecurityTick({ wakes, state, now, probe: async () => answers });
  expect(await tick(t0, false)).toBe(false);
  expect(await tick(t0 + 60_000, true)).toBe(false);
  expect(await tick(t0 + 120_000, false)).toBe(false);
  expect(await tick(t0 + 180_000, false)).toBe(true);
  expect(await tick(t0 + 240_000, false)).toBe(false);
  expect(await tick(t0 + 3_700_000, false)).toBe(true);
  const files = readdirSync(wakes.pending);
  expect(files).toHaveLength(2);
  const wake = JSON.parse(
    readFileSync(join(wakes.pending, files[0] as string), "utf8"),
  );
  expect(wake.reason).toBe("mac-security-stalled");
  expect(wake.line).toMatch(/security dialog/);
});
