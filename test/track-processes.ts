// The background processes a test starts must not outlive the test run (B26). Every
// test that starts one records it here, and at the end of the whole run, on either
// system, the suite fails if any of them is still alive. `bun test` runs every file
// in one process, so the registry is run-wide and the check in test/preload.ts is
// the one end-of-run gate. Each is known by its number and its start time, so a number
// the operating system gives out again cannot fail a run the tests did not break.
import { type Noted, noteProcess, stillRuns } from "./same-process.ts";

interface Tracked {
  pid: number;
  label: string;
}

const tracked = new Map<number, { label: string; noted: Noted }>();

/** Record a background process the test has started. */
export function trackBackground(pid: number, label: string): void {
  tracked.set(pid, { label, noted: noteProcess(pid) });
}

/** Forget a tracked process the test has confirmed dead. */
export function forgetBackground(pid: number): void {
  tracked.delete(pid);
}

/** The tracked processes that are still alive. */
export function liveTrackedBackground(): Tracked[] {
  const out: Tracked[] = [];
  for (const [pid, { label, noted }] of tracked)
    if (stillRuns(noted)) out.push({ pid, label });
  return out;
}

/** Throw when a tracked background process outlived the run that started it. */
export function failIfBackgroundAlive(): void {
  const live = liveTrackedBackground();
  if (live.length === 0) return;
  const lines = live.map((t) => `  pid ${t.pid}: ${t.label}`).join("\n");
  throw new Error(`the test run left a background process alive:\n${lines}`);
}
