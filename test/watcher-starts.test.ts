// P8.SS1.SH1.T19: process starts per Vice Admiral check. git writes one "start" event to
// GIT_TRACE2_EVENT per process it runs, so the count is git's own, not ours.
// bun test test/watcher-starts.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { addItem } from "../src/plan-store.ts";
import { monitorSpacedock } from "../src/vice-admiral.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-starts-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const SHIPS = 6;

async function sample(): Promise<string> {
  const dir = join(base, "repo");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  for (let i = 1; i <= SHIPS; i += 1) {
    await addItem(dir, {
      level: "sprint",
      id: `s${i}`,
      parent: "SS1",
      title: `s${i}`,
    });
    git(dir, "branch", `fleet/ship/sprint-s${i}`);
  }
  // main moves on so every Ship is behind and drift has real work to do.
  writeFileSync(join(dir, "a.txt"), "b\n");
  git(dir, "commit", "-q", "-am", "two");
  return dir;
}

function gitStarts(trace: string): number {
  try {
    return readFileSync(trace, "utf8")
      .split("\n")
      .filter((l) => l.includes('"event":"start"')).length;
  } catch {
    return 0;
  }
}

describe("a Vice Admiral check", () => {
  test("an unchanged fleet costs no git process after the first check", async () => {
    const dir = await sample();
    const trace = join(base, "trace.json");
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      writeFileSync(trace, "");
      await monitorSpacedock(dir);
      const first = gitStarts(trace);
      writeFileSync(trace, "");
      await monitorSpacedock(dir);
      const second = gitStarts(trace);
      console.log(`git starts per check: first ${first}, repeat ${second}`);
      expect(second).toBe(0);
      // Only the merge-tree and rev-list for each Ship's drift may run the first time.
      expect(first).toBeLessThanOrEqual(SHIPS * 2);
    } finally {
      delete process.env.GIT_TRACE2_EVENT;
    }
  });

  test("a moved branch is noticed", async () => {
    const dir = join(base, "repo");
    const trace = join(base, "trace2.json");
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      await monitorSpacedock(dir);
      git(dir, "checkout", "-q", "fleet/ship/sprint-s1");
      writeFileSync(join(dir, "a.txt"), "c\n");
      git(dir, "commit", "-q", "-am", "ship work");
      git(dir, "checkout", "-q", "main");
      writeFileSync(trace, "");
      await monitorSpacedock(dir);
      // Only Ship s1 changed: its drift is recomputed, the other five are not.
      expect(gitStarts(trace)).toBeGreaterThan(0);
      expect(gitStarts(trace)).toBeLessThanOrEqual(2);
    } finally {
      delete process.env.GIT_TRACE2_EVENT;
    }
  });
});

import { MONITOR_EVERY_MS } from "../src/watcher.ts";

test("the check that reads git runs about once a minute", () => {
  expect(MONITOR_EVERY_MS).toBe(60_000);
});
